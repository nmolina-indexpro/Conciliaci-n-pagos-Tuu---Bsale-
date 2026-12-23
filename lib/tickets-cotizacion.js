// /lib/tickets-cotizacion.js
// Cotización de Bsale creada desde un ticket (?recurso=tickets-cotizacion): el ejecutivo arma las líneas (vienen precargadas en Servicio técnico), ve la vista previa y al
// confirmar se crea la cotización real en Bsale (sin efecto tributario), queda anotada en el ticket y su PDF se adjunta a él. No envía nada al cliente: eso se hace
// respondiendo por correo desde el ticket.
import { unaVez } from './una-vez.js';
import { asegurarTablasTickets, leerTicket, agregarAdjunto, registrarEvento, listarServicios, normalizarEmail, MAX_ADJUNTO_BYTES } from './tickets.js';
import { rutValido, rutConGuion } from './bsale-emision.js';

export const DIAS_VIGENCIA = [3, 7, 15, 30];
export const MAX_LINEAS = 30;
const IVA = 0.19;
const txt = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const neto = (bruto) => Math.round((bruto / (1 + IVA)) * 100) / 100;
const esCorreo = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

export async function asegurarTablaTicketCotizaciones(sql) {
  return unaVez('asegurarTablaTicketCotizaciones', async () => {
    await sql`CREATE TABLE IF NOT EXISTS tk_cotizaciones (
      id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, clave TEXT NOT NULL,
      bsale_id BIGINT, numero TEXT, url TEXT, url_pdf TEXT, total INTEGER, lineas JSONB NOT NULL, adjunto_id INTEGER, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (ticket_id, clave));`;
  });
}

// Líneas que se proponen según el ticket (precios con IVA). Solo Servicio técnico trae algo: el servicio del catálogo y/o el presupuesto del diagnóstico.
export function lineasSugeridas(t) {
  const o = t?.orden;
  if (!o) return [];
  const precio = Number(o.presupuesto_clp ?? o.servicio_precio_clp) || 0;
  const equipo = txt([o.equipo_tipo, o.marca, o.modelo].filter(Boolean).join(' '), 120);
  if (o.servicio_codigo) return [{ sku: o.servicio_codigo, descripcion: txt(o.servicio_nombre || o.servicio_codigo), cantidad: 1, precio }];
  return precio ? [{ sku: '', descripcion: txt('Servicio técnico' + (equipo ? ': ' + equipo : '')), cantidad: 1, precio }] : [];
}

// Devuelve { datos } o { error }.
export function validarCotizacion(b) {
  const c = b?.cliente || {};
  if (!rutValido(c.rut)) return { error: 'Escribe un RUT válido (con su dígito verificador)' };
  const nombre = txt(c.nombre, 120);
  if (nombre.length < 2) return { error: 'Falta el nombre del cliente' };
  const email = normalizarEmail(c.email) || '';
  if (txt(c.email) && !esCorreo(email)) return { error: 'El correo del cliente no es válido' };
  if (!Array.isArray(b.lineas) || !b.lineas.length) return { error: 'Agrega al menos un producto o servicio' };
  if (b.lineas.length > MAX_LINEAS) return { error: `Máximo ${MAX_LINEAS} líneas por cotización` };
  const lineas = [];
  for (const [i, l] of b.lineas.entries()) {
    const descripcion = txt(l.descripcion, 200), sku = txt(l.sku, 60), cantidad = Number(l.cantidad), precio = Math.round(Number(l.precio));
    if (!descripcion) return { error: `Línea ${i + 1}: falta la descripción` };
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999) return { error: `Línea ${i + 1}: la cantidad debe ser un número entero entre 1 y 999` };
    if (!Number.isFinite(precio) || precio < 1 || precio > 100000000) return { error: `Línea ${i + 1}: falta el precio (con IVA)` };
    lineas.push({ sku, descripcion, cantidad, precio, subtotal: precio * cantidad });
  }
  const dias = DIAS_VIGENCIA.includes(Number(b.dias)) ? Number(b.dias) : 7;
  return { datos: { cliente: { rut: rutConGuion(c.rut), nombre, email, telefono: txt(c.telefono, 40) }, lineas, dias, nota: txt(b.nota, 150), total: lineas.reduce((s, l) => s + l.subtotal, 0) } };
}

const leerJson = async (r) => { try { return await r.json(); } catch { return {}; } };

export async function clienteBsale(bsale, rut) {
  const r = await bsale('/clients.json?code=' + encodeURIComponent(rutConGuion(rut)) + '&limit=1');
  if (!r.ok) throw new Error('Bsale respondió ' + r.status + ' al buscar el cliente');
  return ((await leerJson(r)).items || [])[0] || null;
}

// Crea el documento "cotización" en Bsale. `bsale(ruta, init)` devuelve una Response.
export async function crearEnBsale(bsale, { datos, glosa, ahora = Date.now() }) {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  const tipos = (await leerJson(await bsale('/document_types.json?limit=50'))).items || [];
  const tipo = tipos.find((t) => /COTIZ/.test(norm(t.name)) && t.state === 0) || tipos.find((t) => /COTIZ/.test(norm(t.name)));
  if (!tipo) return { error: 'No encuentro el tipo de documento "cotización" en Bsale' };
  let officeId = Number(process.env.BSALE_OFFICE_ID) || null;
  if (!officeId) officeId = ((await leerJson(await bsale('/offices.json?limit=10'))).items || []).find((o) => o.state === 0)?.id || null;
  const existente = await clienteBsale(bsale, datos.cliente.rut); // un cliente que ya existe en Bsale no se modifica

  const details = [];
  for (const l of datos.lineas) {
    const variante = l.sku ? ((await leerJson(await bsale('/variants.json?code=' + encodeURIComponent(l.sku) + '&limit=1'))).items || [])[0] : null;
    details.push(variante?.id
      ? { variantId: variante.id, netUnitValue: neto(l.precio), quantity: l.cantidad, taxId: '[1]' }
      : { netUnitValue: neto(l.precio), quantity: l.cantidad, taxId: '[1]', comment: ((l.sku ? l.sku + ' - ' : '') + l.descripcion).slice(0, 200) });
  }
  const dia = Math.floor(ahora / 86400000) * 86400; // Bsale guarda la fecha a medianoche UTC
  const [primero, ...resto] = datos.cliente.nombre.split(' ');
  const base = {
    documentTypeId: tipo.id, ...(officeId ? { officeId } : {}), emissionDate: dia, expirationDate: dia + datos.dias * 86400, declareSii: 0, sendEmail: 0, details,
    ...(existente ? { clientId: existente.id } : {
      client: { code: datos.cliente.rut, firstName: primero.slice(0, 60), lastName: resto.join(' ').slice(0, 60) || '.', ...(datos.cliente.email ? { email: datos.cliente.email } : {}), ...(datos.cliente.telefono ? { phone: datos.cliente.telefono } : {}) },
    }),
  };
  const publicar = async (cuerpo) => {
    const r = await bsale('/documents.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    const texto = await r.text();
    let d = null; try { d = JSON.parse(texto); } catch { /* respuesta no JSON */ }
    return { ok: !!(r.ok && d && d.id), rechazado: r.status >= 400 && r.status < 500, d, status: r.status, texto };
  };
  let r = await publicar(glosa ? { ...base, observation: glosa.slice(0, 250) } : base);
  if (!r.ok && r.rechazado && glosa) r = await publicar(base); // solo tras un rechazo explícito (4xx) se reintenta: así no quedan dos cotizaciones
  if (!r.ok) return { error: 'Bsale rechazó la cotización (HTTP ' + r.status + '): ' + String(r.texto).slice(0, 200) };
  return { id: r.d.id, numero: String(r.d.number || ''), url: r.d.urlPublicView || r.d.urlPdf || '', urlPdf: r.d.urlPdf || '', total: Math.round(Number(r.d.totalAmount) || datos.total) };
}

// Baja el PDF de Bsale y lo deja como adjunto del ticket. -> { adjuntoId } | { error }
async function adjuntarPdf(sql, fila, autor, descargar) {
  if (fila.adjunto_id) {
    const { rows } = await sql.query('SELECT id FROM tk_adjuntos WHERE id = $1', [fila.adjunto_id]);
    if (rows[0]) return { adjuntoId: rows[0].id };
  }
  if (!fila.url_pdf) return { error: 'Bsale no entregó el PDF' };
  try {
    const r = await descargar(fila.url_pdf);
    if (!r.ok) return { error: 'No se pudo bajar el PDF de Bsale (HTTP ' + r.status + ')' };
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_ADJUNTO_BYTES || buf.subarray(0, 4).toString() !== '%PDF') return { error: 'El PDF de Bsale no se pudo adjuntar' };
    const a = await agregarAdjunto(sql, fila.ticket_id, { nombre: `Cotización N°${fila.numero}.pdf`, mime: 'application/pdf', datos: buf.toString('base64') }, autor);
    if (a.error) return { error: a.error };
    await sql.query('UPDATE tk_cotizaciones SET adjunto_id = $2 WHERE id = $1', [fila.id, a.adjuntoId]);
    return { adjuntoId: a.adjuntoId };
  } catch (e) {
    return { error: 'No se pudo bajar el PDF de Bsale: ' + String(e.message || e).slice(0, 120) };
  }
}

const vista = (f) => ({ id: f.id, numero: f.numero, url: f.url, url_pdf: f.url_pdf, total: f.total, adjunto_id: f.adjunto_id, creado_por: f.creado_por, creado_en: f.creado_en });

export async function crearCotizacionTicket(sql, ticketId, b, autor, { bsale, descargar, ahora = Date.now() }) {
  const clave = txt(b.clave, 60);
  if (clave.length < 8) return { error: 'Falta la clave de la solicitud: vuelve a abrir el formulario', status: 400 };
  const t = await leerTicket(sql, ticketId);
  if (!t) return { error: 'Ticket no encontrado', status: 404 };
  const v = validarCotizacion(b);
  if (v.error) return { error: v.error, status: 400 };
  const { datos } = v;

  // La fila se reserva ANTES de llamar a Bsale: un doble clic o un reintento con la misma clave no crea otra cotización.
  const { rows: nueva } = await sql.query(
    `INSERT INTO tk_cotizaciones (ticket_id, clave, lineas, creado_por) VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT (ticket_id, clave) DO NOTHING RETURNING id`,
    [ticketId, clave, JSON.stringify(datos.lineas), autor?.nombre ?? null]);
  if (!nueva[0]) {
    const { rows: [previa] } = await sql.query('SELECT * FROM tk_cotizaciones WHERE ticket_id = $1 AND clave = $2', [ticketId, clave]);
    if (previa?.bsale_id) return { ok: true, cotizacion: vista(previa) };
    return { error: 'Esta cotización ya se está creando. Espera un momento y revisa en Bsale antes de crear otra.', status: 409 };
  }

  const equipo = t.orden ? txt([t.orden.equipo_tipo, t.orden.marca, t.orden.modelo].filter(Boolean).join(' '), 80) : '';
  const glosa = [`Ticket #${t.numero}`, t.orden?.numero_os ? `OS N° ${t.orden.numero_os}` : '', equipo, datos.nota].filter(Boolean).join(' · ');
  let doc;
  try { doc = await crearEnBsale(bsale, { datos, glosa, ahora }); }
  catch (e) {
    // Sin respuesta de Bsale no se sabe si alcanzó a crearse: la reserva queda, para que el mismo formulario no la duplique.
    return { error: 'No hubo respuesta de Bsale. Revisa en Bsale si la cotización quedó creada antes de intentar de nuevo.', status: 502 };
  }
  if (doc.error) { await sql.query('DELETE FROM tk_cotizaciones WHERE id = $1', [nueva[0].id]); return { error: doc.error, status: 502 }; }

  const { rows: [fila] } = await sql.query(
    'UPDATE tk_cotizaciones SET bsale_id = $2, numero = $3, url = $4, url_pdf = $5, total = $6 WHERE id = $1 RETURNING *',
    [nueva[0].id, doc.id, doc.numero, doc.url, doc.urlPdf, doc.total]);
  // El RUT (y el correo, si faltaba) quedan en la ficha del cliente para la próxima vez
  if (t.cliente?.id) {
    await sql.query(`UPDATE tk_clientes SET rut = COALESCE(NULLIF(rut, ''), $2), email = COALESCE(NULLIF(email, ''), NULLIF($3, '')) WHERE id = $1`, [t.cliente.id, datos.cliente.rut, datos.cliente.email]);
  }
  await registrarEvento(sql, ticketId, { tipo: 'actualizacion', autor, contenido: `Cotización N° ${doc.numero} creada en Bsale por $${doc.total.toLocaleString('es-CL')}` });
  const pdf = await adjuntarPdf(sql, fila, autor, descargar);
  return { ok: true, cotizacion: vista({ ...fila, adjunto_id: pdf.adjuntoId || null }), aviso: pdf.error || undefined };
}

export async function manejarTicketsCotizacion(req, res, sesion, { getSql, bsale, buscarProductos, descargar = (url) => fetch(url, { signal: AbortSignal.timeout(15000) }) }) {
  try {
    const sql = await getSql();
    await asegurarTablasTickets(sql);
    await asegurarTablaTicketCotizaciones(sql);
    const autor = { id: sesion.uid ? Number(sesion.uid) : null, nombre: sesion.nombre || sesion.email };

    if (req.method === 'GET') {
      if (req.query.buscar !== undefined) {
        const q = txt(req.query.buscar, 100);
        if (q.length < 2) return res.status(200).json({ productos: [] });
        const r = await buscarProductos(q);
        const productos = (r.productos || []).flatMap((p) => (p.opciones?.length
          ? p.opciones.map((o) => ({ sku: o.sku || '', descripcion: `${p.titulo} - ${o.nombre}`, precio: o.precio || 0 }))
          : [{ sku: p.sku || '', descripcion: p.titulo, precio: p.precio || 0 }])).slice(0, 20);
        return res.status(200).json({ productos, aviso: r.aviso || undefined });
      }
      if (req.query.rut !== undefined) {
        if (!rutValido(req.query.rut)) return res.status(200).json({ valido: false });
        const c = await clienteBsale(bsale, req.query.rut);
        return res.status(200).json({ valido: true, existe: !!c, nombre: c ? txt(c.company || [c.firstName, c.lastName].filter((x) => x && x !== '.').join(' '), 120) : '' });
      }
      const t = await leerTicket(sql, Number(req.query.id) || 0);
      if (!t) return res.status(404).json({ error: 'Ticket no encontrado' });
      const { rows } = await sql.query('SELECT * FROM tk_cotizaciones WHERE ticket_id = $1 AND bsale_id IS NOT NULL ORDER BY id DESC', [t.id]);
      const c = t.cliente || {};
      return res.status(200).json({
        cotizaciones: rows.map(vista),
        cliente: { rut: c.rut || '', nombre: c.nombre || '', email: c.email || '', telefono: c.telefono || '' },
        lineas: lineasSugeridas(t),
        servicios: (await listarServicios(sql)).filter((s) => s.precio_clp).map((s) => ({ codigo: s.codigo, nombre: s.nombre, precio: s.precio_clp })),
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};
    const id = Number(b.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Ticket no válido' });
    if (b.accion === 'crear') {
      const r = await crearCotizacionTicket(sql, id, b, autor, { bsale, descargar });
      return res.status(r.status || 200).json(r.error ? { error: r.error } : r);
    }
    if (b.accion === 'adjuntar') {
      const { rows: [fila] } = await sql.query('SELECT * FROM tk_cotizaciones WHERE id = $1 AND ticket_id = $2 AND bsale_id IS NOT NULL', [Number(b.cotizacion_id) || 0, id]);
      if (!fila) return res.status(404).json({ error: 'Cotización no encontrada' });
      const r = await adjuntarPdf(sql, fila, autor, descargar);
      return res.status(r.error ? 502 : 200).json(r.error ? { error: r.error } : { ok: true, adjunto_id: r.adjuntoId });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (err) {
    return res.status(200).json({ error: 'Error al cotizar', detail: String(err.message || err).slice(0, 300) });
  }
}
