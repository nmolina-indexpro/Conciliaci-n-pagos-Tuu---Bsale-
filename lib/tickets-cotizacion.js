// /lib/tickets-cotizacion.js
// Cotización de Bsale creada desde un ticket (?recurso=tickets-cotizacion): el ejecutivo arma las líneas (vienen precargadas en Servicio técnico), ve la vista previa y al
// confirmar se crea la cotización real en Bsale (sin efecto tributario), queda anotada en el ticket y se le adjunta el PDF que arma el ERP (mismo diseño que el de Bsale,
// ver tickets-cotizacion-pdf.js). No envía nada al cliente: eso se hace respondiendo por correo desde el ticket.
import { unaVez } from './una-vez.js';
import { asegurarTablasTickets, leerTicket, agregarAdjunto, registrarEvento, listarServicios, normalizarEmail, MAX_ADJUNTO_BYTES } from './tickets.js';
import { rutValido, rutConGuion } from './bsale-emision.js';
import { esRutGenerico, idCliente, clientesPorRut, clientePorId } from './bsale-clientes.js';
import { EMPRESA, formatearRut, netoUnitario, generarPdfCotizacion, logoComoImagen } from './tickets-cotizacion-pdf.js';

export const DIAS_VIGENCIA = [3, 7, 15, 30];
export const MAX_LINEAS = 30;
const txt = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// Día calendario en Chile (AAAA-MM-DD): Bsale guarda las fechas a medianoche UTC de ese día.
const diaChile = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
const esCorreo = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

export async function asegurarTablaTicketCotizaciones(sql) {
  return unaVez('asegurarTablaTicketCotizaciones', async () => {
    await sql`CREATE TABLE IF NOT EXISTS tk_cotizaciones (
      id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, clave TEXT NOT NULL,
      bsale_id BIGINT, numero TEXT, url TEXT, url_pdf TEXT, total INTEGER, lineas JSONB NOT NULL, adjunto_id INTEGER, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (ticket_id, clave));`;
    await sql`ALTER TABLE tk_cotizaciones ADD COLUMN IF NOT EXISTS cliente JSONB`;
    await sql`ALTER TABLE tk_cotizaciones ADD COLUMN IF NOT EXISTS documento JSONB`;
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
  return { datos: { cliente: { rut: rutConGuion(c.rut), id: idCliente(c.id), nombre, email, telefono: txt(c.telefono, 40), contacto: txt(c.contacto, 120), giro: txt(c.giro, 120), direccion: txt(c.direccion, 150), comuna: txt(c.comuna, 60) }, lineas, dias, nota: txt(b.nota, 150), total: lineas.reduce((s, l) => s + l.subtotal, 0) } };
}

const leerJson = async (r) => { try { return await r.json(); } catch { return {}; } };

const datosClienteBsale = (c) => ({
  nombre: txt(c.company || [c.firstName, c.lastName].filter((x) => x && x !== '.').join(' '), 120), giro: txt(c.activity, 120),
  direccion: txt(c.address, 150), comuna: txt(c.municipality, 60), email: txt(c.email, 120), telefono: txt(c.phone, 40),
});

// A qué cliente de Bsale va la cotización: el elegido o el único con ese RUT; sin ninguno, Bsale lo crea. Con un RUT genérico sin elegir queda sin cliente
// (el PDF lleva igual los datos escritos). -> { cliente, sinCliente? } | { error }
async function clienteDeLaCotizacion(bsale, { rut, id }) {
  if (id) {
    const c = await clientePorId(bsale, id, rut);
    return c ? { cliente: c } : { error: 'El cliente elegido cambió en Bsale: vuelve a escribir el RUT y elígelo.' };
  }
  if (esRutGenerico(rut)) return { cliente: null, sinCliente: true };
  const lista = await clientesPorRut(bsale, rut);
  return lista.length > 1 ? { error: 'Hay varios clientes en Bsale con ese RUT: elige cuál es.' } : { cliente: lista[0] || null };
}

// Crea el documento "cotización" en Bsale. `bsale(ruta, init)` devuelve una Response.
export async function crearEnBsale(bsale, { datos, glosa, ahora = Date.now() }) {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  const tipos = (await leerJson(await bsale('/document_types.json?limit=50'))).items || [];
  const tipo = tipos.find((t) => /COTIZ/.test(norm(t.name)) && t.state === 0) || tipos.find((t) => /COTIZ/.test(norm(t.name)));
  if (!tipo) return { error: 'No encuentro el tipo de documento "cotización" en Bsale' };
  let officeId = Number(process.env.BSALE_OFFICE_ID) || null;
  if (!officeId) officeId = ((await leerJson(await bsale('/offices.json?limit=10'))).items || []).find((o) => o.state === 0)?.id || null;
  const quien = await clienteDeLaCotizacion(bsale, datos.cliente);
  if (quien.error) return { error: quien.error, status: 400 };
  const existente = quien.cliente; // un cliente que ya existe en Bsale no se modifica

  const details = [];
  for (const l of datos.lineas) {
    const variante = l.sku ? ((await leerJson(await bsale('/variants.json?code=' + encodeURIComponent(l.sku) + '&limit=1'))).items || [])[0] : null;
    details.push(variante?.id
      ? { variantId: variante.id, netUnitValue: netoUnitario(l.precio), quantity: l.cantidad, taxId: '[1]' }
      : { netUnitValue: netoUnitario(l.precio), quantity: l.cantidad, taxId: '[1]', comment: ((l.sku ? l.sku + ' - ' : '') + l.descripcion).slice(0, 200) });
  }
  const dia = Date.parse(diaChile(ahora)) / 1000;
  const [primero, ...resto] = datos.cliente.nombre.split(' ');
  const { email, telefono, giro, direccion, comuna } = datos.cliente;
  const base = {
    documentTypeId: tipo.id, ...(officeId ? { officeId } : {}), emissionDate: dia, expirationDate: dia + datos.dias * 86400, declareSii: 0, sendEmail: 0, details,
    ...(existente ? { clientId: existente.id } : quien.sinCliente ? {} : {
      client: {
        code: datos.cliente.rut, firstName: primero.slice(0, 60), lastName: resto.join(' ').slice(0, 60) || '.',
        ...(giro ? { company: datos.cliente.nombre, activity: giro } : {}), ...(direccion ? { address: direccion } : {}), ...(comuna ? { municipality: comuna, city: comuna } : {}),
        ...(email ? { email } : {}), ...(telefono ? { phone: telefono } : {}),
      },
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
  const total = Math.round(Number(r.d.totalAmount) || datos.total);
  const netoDoc = Math.round(Number(r.d.netAmount) || total / 1.19);
  return {
    enBsale: existente ? datosClienteBsale(existente) : null,
    id: r.d.id, numero: String(r.d.number || ''), url: r.d.urlPublicView || r.d.urlPdf || '', urlPdf: r.d.urlPdf || '', total,
    neto: netoDoc, iva: Math.round(Number(r.d.taxAmount) || total - netoDoc), emision: diaChile(ahora), vence: new Date(Date.parse(diaChile(ahora)) + datos.dias * 86400000).toISOString().slice(0, 10),
  };
}

// Lo que va en "Observaciones": ticket, orden de servicio y equipo (más la nota que escriba la persona).
export function referenciaTicket(t) {
  const equipo = t.orden ? txt([t.orden.equipo_tipo, t.orden.marca, t.orden.modelo].filter(Boolean).join(' '), 80) : '';
  return [`Ticket #${t.numero}`, t.orden?.numero_os ? `OS N° ${t.orden.numero_os}` : '', equipo].filter(Boolean).join(' · ');
}

async function bajarPdf(url, descargar) {
  if (!url) return null;
  try {
    const r = await descargar(url);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.subarray(0, 4).toString() === '%PDF' ? buf : null;
  } catch { return null; }
}

// Arma el PDF de la cotización y lo deja como adjunto del ticket. -> { adjuntoId } | { error }
async function adjuntarPdf(sql, fila, autor, descargar) {
  if (fila.adjunto_id) {
    const { rows } = await sql.query('SELECT id FROM tk_adjuntos WHERE id = $1', [fila.adjunto_id]);
    if (rows[0]) return { adjuntoId: rows[0].id };
  }
  try {
    const logoPdf = await bajarPdf(fila.url_pdf, descargar); // solo para tomar el logo vigente; sin él el PDF sale igual
    let buf = logoPdf; // cotizaciones antiguas sin datos guardados: se adjunta la de Bsale
    if (fila.cliente && fila.documento) {
      buf = await generarPdfCotizacion({ ...fila.documento, numero: fila.numero, total: fila.total, cliente: fila.cliente, lineas: fila.lineas, vendedor: fila.creado_por, logoPdf });
    }
    if (!buf) return { error: 'No se pudo armar el PDF de la cotización' };
    if (buf.length > MAX_ADJUNTO_BYTES) return { error: 'El PDF pesa demasiado para adjuntarlo' };
    const a = await agregarAdjunto(sql, fila.ticket_id, { nombre: `Cotización N°${fila.numero}.pdf`, mime: 'application/pdf', datos: buf.toString('base64') }, autor);
    if (a.error) return { error: a.error };
    await sql.query('UPDATE tk_cotizaciones SET adjunto_id = $2 WHERE id = $1', [fila.id, a.adjuntoId]);
    return { adjuntoId: a.adjuntoId };
  } catch (e) {
    return { error: 'No se pudo armar el PDF: ' + String(e.message || e).slice(0, 120) };
  }
}

// Logo para la vista previa: sale del PDF de la última cotización y se guarda en memoria.
let logoEnMemoria = null;
async function logoVista(sql, descargar) {
  if (logoEnMemoria) return logoEnMemoria;
  const { rows: [f] } = await sql.query("SELECT url_pdf FROM tk_cotizaciones WHERE url_pdf <> '' ORDER BY id DESC LIMIT 1");
  const pdf = await bajarPdf(f?.url_pdf, descargar);
  logoEnMemoria = pdf ? await logoComoImagen(pdf) : null;
  return logoEnMemoria;
}

const vista = (f) => ({ id: f.id, numero: f.numero, total: f.total, adjunto_id: f.adjunto_id, creado_por: f.creado_por, creado_en: f.creado_en });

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

  const glosa = [referenciaTicket(t), datos.nota].filter(Boolean).join(' · ');
  // En el PDF van los datos que el cliente ya tiene en Bsale cuando el formulario los deja vacíos.
  let doc;
  try {
    doc = await crearEnBsale(bsale, { datos, glosa, ahora });
  }
  catch (e) {
    // Sin respuesta de Bsale no se sabe si alcanzó a crearse: la reserva queda, para que el mismo formulario no la duplique.
    return { error: 'No hubo respuesta de Bsale. Revisa en Bsale si la cotización quedó creada antes de intentar de nuevo.', status: 502 };
  }
  if (doc.error) { await sql.query('DELETE FROM tk_cotizaciones WHERE id = $1', [nueva[0].id]); return { error: doc.error, status: doc.status || 502 }; }
  const enBsale = doc.enBsale;

  const { rows: [fila] } = await sql.query(
    'UPDATE tk_cotizaciones SET bsale_id = $2, numero = $3, url = $4, url_pdf = $5, total = $6, cliente = $7::jsonb, documento = $8::jsonb WHERE id = $1 RETURNING *',
    [nueva[0].id, doc.id, doc.numero, doc.url, doc.urlPdf, doc.total,
      JSON.stringify({ ...datos.cliente, giro: datos.cliente.giro || enBsale?.giro || '', direccion: datos.cliente.direccion || enBsale?.direccion || '', comuna: datos.cliente.comuna || enBsale?.comuna || '' }),
      JSON.stringify({ neto: doc.neto, iva: doc.iva, emision: doc.emision, vence: doc.vence, observacion: glosa })]);
  // El RUT (y el correo, si faltaba) quedan en la ficha del cliente para la próxima vez
  if (t.cliente?.id) {
    await sql.query(`UPDATE tk_clientes SET rut = COALESCE(NULLIF(rut, ''), $2, rut), email = COALESCE(NULLIF(email, ''), NULLIF($3, '')) WHERE id = $1`, [t.cliente.id, esRutGenerico(datos.cliente.rut) ? null : datos.cliente.rut, datos.cliente.email]);
  }
  await registrarEvento(sql, ticketId, { tipo: 'actualizacion', autor, contenido: `Cotización N° ${doc.numero} creada en Bsale por $${doc.total.toLocaleString('es-CL')}` });
  const pdf = await adjuntarPdf(sql, fila, autor, descargar);
  return { ok: true, cotizacion: vista({ ...fila, adjunto_id: pdf.adjuntoId || null }), aviso: pdf.error || undefined };
}

// Búsqueda por código en la tienda (nodos de Shopify): las versiones cuyo SKU empieza por lo escrito, con el código exacto primero.
export function productosPorSku(nodos, codigo) {
  const c = String(codigo || '').trim().toUpperCase();
  if (!c) return [];
  return (nodos || []).flatMap((n) => (n?.variants?.edges || []).map((e) => e.node)
    .filter((v) => String(v?.sku || '').toUpperCase().startsWith(c))
    .map((v) => ({ sku: v.sku, titulo: v.title && v.title !== 'Default Title' ? `${n.title} - ${v.title}` : n.title, precio: Math.round(Number(v.price) || 0) })))
    .sort((a, b) => (b.sku.toUpperCase() === c) - (a.sku.toUpperCase() === c) || a.sku.localeCompare(b.sku));
}
// Un código que la tienda no publica puede existir igual en Bsale (sin precio de tienda: lo escribe quien cotiza).
async function productoBsalePorCodigo(bsale, codigo) {
  try {
    const v = ((await leerJson(await bsale('/variants.json?code=' + encodeURIComponent(codigo) + '&expand=[product]&limit=1'))).items || [])[0];
    const nombre = v && [v.product?.name, v.description].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
    return nombre ? [{ sku: v.code || codigo, descripcion: nombre, precio: 0 }] : [];
  } catch { return []; }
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
        if (/^[A-Za-z0-9._-]{3,60}$/.test(q) && /\d/.test(q) && !productos.some((p) => p.sku.toUpperCase().startsWith(q.toUpperCase()))) {
          const enBsale = await productoBsalePorCodigo(bsale, q);
          if (enBsale.length) return res.status(200).json({ productos: enBsale });
        }
        return res.status(200).json({ productos, aviso: r.aviso || undefined });
      }
      if (req.query.rut !== undefined) {
        if (!rutValido(req.query.rut)) return res.status(200).json({ valido: false });
        const elegido = idCliente(req.query.cliente), generico = esRutGenerico(req.query.rut);
        const lista = elegido ? [await clientePorId(bsale, elegido, req.query.rut)].filter(Boolean) : await clientesPorRut(bsale, req.query.rut);
        if (!elegido && (generico || lista.length > 1)) {
          return res.status(200).json({ valido: true, existe: false, generico, varios: lista.map((c) => ({ id: c.id, nombre: datosClienteBsale(c).nombre || `Cliente ${c.id}`, email: datosClienteBsale(c).email })) });
        }
        const c = lista[0];
        return res.status(200).json({ valido: true, existe: !!c, generico, ...(c ? { id: c.id, ...datosClienteBsale(c) } : {}) });
      }
      if (req.query.logo !== undefined) {
        const logo = await logoVista(sql, descargar);
        if (!logo) return res.status(404).json({ error: 'Sin logo todavía' });
        res.setHeader('Content-Type', logo.mime);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        return res.status(200).send(logo.datos);
      }
      const t = await leerTicket(sql, Number(req.query.id) || 0);
      if (!t) return res.status(404).json({ error: 'Ticket no encontrado' });
      const { rows } = await sql.query('SELECT * FROM tk_cotizaciones WHERE ticket_id = $1 AND bsale_id IS NOT NULL ORDER BY id DESC', [t.id]);
      const c = t.cliente || {};
      return res.status(200).json({
        cotizaciones: rows.map(vista),
        cliente: { rut: c.rut ? formatearRut(c.rut) : '', nombre: c.nombre || '', contacto: c.nombre || '', giro: '', direccion: '', comuna: '', email: c.email || '', telefono: c.telefono || '' },
        empresa: EMPRESA, vendedor: autor.nombre, referencia: referenciaTicket(t),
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
