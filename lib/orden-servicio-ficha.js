// /lib/orden-servicio-ficha.js
// Orden de servicio técnico con ficha de ingreso (reemplaza el formulario de Zoho Forms indexstore.cl/pages/orden-de-servicio).
// La página pública public/orden-servicio.html manda la ficha completa; aquí se valida y se crea el ticket de la tiquetera "Servicio técnico"
// con todo adjunto: la ficha (tk_ordenes_servicio.ficha), la firma del cliente y las fotos del equipo (adjuntos del ticket).
// Seguridad de lo público (mismo criterio que Formularios): origen permitido, campo trampa, tiempo mínimo y tope por IP.

import { limitarMemoria, ipCliente } from './seguridad.js';
import { crearTicket, asegurarTablasTickets, agregarAdjunto, adjuntarPdfOrden, registrarEvento, DIRECCION_SERVICIO, listarServicios, leerCondicionesOS, normalizarRut, normalizarTelefono, normalizarEmail } from './tickets.js';
import { origenPermitidoFormularios, tipoImagen } from './formularios.js';
import { ESQUEMA_FICHA, ESQUEMA_FICHA_VERSION, bloquesFicha } from './orden-servicio-esquema.js';

const MAX_FOTO = 2 * 1024 * 1024;
const MAX_FIRMA = 400 * 1024;
const MS_MINIMO = 8000; // llenar 6 pasos toma mucho más: menos que esto es un robot
const AUTOR = { id: null, nombre: 'Formulario de orden de servicio' };

const limpio = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const RE_FECHA_HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// Fecha y hora de Chile (YYYY-MM-DDTHH:mm) para los campos que llena el sistema, como la fecha de ingreso.
function ahoraChile(ms) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)).replace(' ', 'T');
}

function bufDeBase64(v, max) {
  const b64 = String(v || '').replace(/^data:[^,]*,/, '');
  if (!b64 || b64.length > Math.ceil(max * 1.4)) return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length && buf.length <= max ? buf : null;
}

// Devuelve { descartar } si parece un robot, { error } si falta algo o { ficha, cliente, orden, firma, fotos, vence }.
export function validarOrden(body, { servicios = [], ahora = Date.now() } = {}) {
  const b = body || {};
  if (limpio(b.web, 200)) return { descartar: 'honeypot' };
  const t = Number(b.t);
  if (Number.isFinite(t) && t >= 0 && t < MS_MINIMO) return { descartar: 'demasiado_rapido' };
  const r = b.ficha && typeof b.ficha === 'object' ? b.ficha : {};
  const out = {}; let firma = null; const fotos = [];
  for (const bl of bloquesFicha()) {
    const falta = (m) => ({ error: m || `Falta completar: ${bl.etiqueta}` });
    const v = r[bl.id];
    if (bl.automatico) { out[bl.id] = ahoraChile(ahora); continue; } // la pone el sistema: no se confía en lo que mande el navegador
    if (bl.tipo === 'texto') {
      const s = limpio(v, bl.multilinea ? 3000 : 300);
      if (bl.requerido && !s) return falta();
      if (s) out[bl.id] = s;
    } else if (bl.tipo === 'servicio') {
      const s = limpio(v, 20);
      if (s && !servicios.some((x) => x.codigo === s)) return { error: 'El servicio elegido no existe' };
      if (bl.requerido && !s) return falta();
      if (s) out[bl.id] = s;
    } else if (bl.tipo === 'casillas') {
      const lista = (Array.isArray(v) ? v : []).map((x) => String(x)).filter((x) => bl.opciones.includes(x));
      if (bl.requerido && !lista.length) return falta();
      if (lista.length) out[bl.id] = [...new Set(lista)];
    } else if (bl.tipo === 'seleccion') {
      let s = limpio(v, 200);
      if (s === 'Otro' && bl.otro) s = 'Otro: ' + limpio(r[bl.id + '_otro'], 200);
      else if (s && !bl.opciones.includes(s)) return falta();
      if (bl.requerido && !s) return falta();
      if (s) out[bl.id] = s;
    } else if (bl.tipo === 'matriz') {
      const m = {};
      for (const fila of bl.filas) for (const col of bl.columnas) { const s = limpio(v?.[fila]?.[col], 100); if (s) { m[fila] = m[fila] || {}; m[fila][col] = s; } }
      if (Object.keys(m).length) out[bl.id] = m;
    } else if (bl.tipo === 'fecha') {
      const s = limpio(v, 20);
      const ok = bl.hora ? RE_FECHA_HORA.test(s) : RE_FECHA.test(s);
      if (s && !ok) return falta(`Fecha no válida: ${bl.etiqueta}`);
      if (bl.requerido && !s) return falta();
      if (s) out[bl.id] = s;
    } else if (bl.tipo === 'aceptacion') {
      const ok = v === true || v === 'true';
      if (bl.requerido && !ok) return falta(bl.terminos ? 'Falta aceptar los términos y condiciones' : undefined);
      if (ok) out[bl.id] = true;
    } else if (bl.tipo === 'firma') {
      const buf = bufDeBase64(v, MAX_FIRMA);
      if (buf && !(buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG')) return { error: 'La firma no es válida' };
      if (bl.requerido && !buf) return falta('Falta la firma del cliente');
      if (buf) firma = buf;
    } else if (bl.tipo === 'fotos') {
      for (const f of (Array.isArray(v) ? v : []).slice(0, bl.max)) {
        const buf = bufDeBase64(f?.datos, MAX_FOTO);
        const mime = buf ? tipoImagen(buf) : null;
        if (!mime) return { error: 'Una de las fotos no es una imagen válida o pesa más de 2 MB' };
        fotos.push({ nombre: limpio(f?.nombre, 80).replace(/[^\w.\- ]+/g, '_') || 'foto', mime, buf });
      }
    }
  }
  const telefono = normalizarTelefono(out.telefono);
  const email = normalizarEmail(out.email);
  if (out.email && !email) return { error: 'El correo no parece válido' };
  if (!telefono && !email) return { error: 'Falta un teléfono o un correo para avisar al cliente' };
  const cliente = { nombre: `${out.nombre} ${out.apellido}`.trim(), email, telefono, rut: out.rut ? normalizarRut(out.rut) : null };
  const orden = {
    servicio_codigo: out.servicio || null,
    modelo: out.equipo.slice(0, 100),
    motivo_ingreso: out.motivo_diagnostico,
    // Lo que el cliente deja: cargadores y mochila (se marcan en "Estado del equipo") más los accesorios de la etapa 4.
    accesorios_recibidos: [...(out.estado_equipo || []).filter((o) => /^Deja /.test(o)), ...(out.accesorios || [])].join(', ') || null,
    fecha_entrega_estimada: out.fecha_entrega,
  };
  // El vencimiento del ticket es la fecha estimada de entrega (hasta las 18:00, hora de Chile).
  const vence = out.fecha_entrega ? `${out.fecha_entrega}T18:00` : null;
  const ficha = { version: ESQUEMA_FICHA_VERSION, respuestas: out, fotos: fotos.length, firmada: !!firma, enviada_en: new Date(ahora).toISOString() };
  return { ficha, cliente, orden, firma, fotos, vence };
}

function fechaLarga(f) {
  if (!f) return '';
  const [d, h] = String(f).split('T'); const [y, m, dd] = d.split('-');
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${dd}-${meses[Number(m) - 1]}-${y}${h ? ' ' + h : ''}`;
}

// Resumen de datos del cliente para la descripción del ticket. Los términos y condiciones no van aquí (ensuciaban la lectura): quedan en el PDF firmado, en el
// correo al cliente y guardados en la ficha.
export function descripcionOrden({ ficha, cliente }) {
  const r = ficha.respuestas;
  return [
    'Ficha de ingreso completada por el cliente en el formulario web (la ficha completa está en la pestaña "Ficha de ingreso" de este ticket).',
    '',
    'Datos del cliente:',
    `- Nombre y apellido: ${cliente.nombre}`,
    cliente.rut && `- RUT: ${cliente.rut}`,
    cliente.telefono && `- Teléfono: ${cliente.telefono}`,
    cliente.email && `- Correo: ${cliente.email}`,
    r.fecha_ingreso && `- Fecha de ingreso: ${fechaLarga(r.fecha_ingreso)}`,
    r.fecha_entrega && `- Fecha estimada de entrega: ${fechaLarga(r.fecha_entrega)}`,
    r.como_nos_conocio && `- Cómo nos conoció: ${r.como_nos_conocio}`,
  ].filter((x) => x !== undefined && x !== null && x !== false).join('\n');
}

// Dirección a la que llegan las respuestas del cliente (el buzón que el ERP lee: la respuesta se suma al ticket por el [#N] del asunto).
export const CORREO_RESPUESTAS = DIRECCION_SERVICIO;
export function correoConfirmacion({ numeroOs, numero, cliente, orden, servicioNombre, condiciones, conPdf = false }) {
  const asunto = `Orden de Servicio N°${numeroOs} — IndexStore${numero ? ` [#${numero}]` : ''}`;
  const filas = [['Equipo', orden.modelo], ['Servicio', servicioNombre], ['Fecha estimada de entrega', fechaLarga(orden.fecha_entrega_estimada)]].filter((f) => f[1]);
  const html = `<div style="font-family:Arial,sans-serif;color:#1F2A24;max-width:620px;margin:0 auto">
  <div style="background:#0F766E;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0;font-weight:700">IndexStore · Servicio Técnico</div>
  <div style="border:1px solid #E3E7DC;border-top:none;padding:18px;border-radius:0 0 8px 8px">
    <p>Hola ${esc(cliente.nombre)},</p>
    <p>Recibimos tu equipo con la <b>Orden de Servicio N°${esc(numeroOs)}</b>. La ficha de ingreso con la revisión física que hicimos junto a ti respalda el estado en que ingresó.</p>
    ${conPdf ? `<p>Adjuntamos tu orden de servicio en PDF, con la ficha de ingreso y tu firma. Si tienes dudas, <b>responde este correo</b> y te contestaremos por aquí mismo.</p>` : '<p>Si tienes dudas, <b>responde este correo</b> y te contestaremos por aquí mismo.</p>'}
    <table style="border-collapse:collapse;margin:10px 0">${filas.map((f) => `<tr><td style="padding:4px 14px 4px 0;color:#6B7568">${esc(f[0])}</td><td style="padding:4px 0"><b>${esc(f[1])}</b></td></tr>`).join('')}</table>
    <p><b>Estos son los términos y condiciones que aceptaste al firmar tu orden de servicio:</b></p>
    <div style="background:#F7F8F3;border:1px solid #E3E7DC;border-radius:8px;padding:12px;font-size:12.5px;white-space:pre-line">${esc(condiciones)}</div>
    <p style="color:#6B7568;font-size:12px;margin-top:14px">IndexStore Servicio Técnico · Sucursal Providencia</p>
  </div></div>`;
  const texto = `Hola ${cliente.nombre},\n\nRecibimos tu equipo con la Orden de Servicio N°${numeroOs}.${conPdf ? ' Adjuntamos tu orden en PDF.' : ''} Si tienes dudas, responde este correo.\n${filas.map((f) => `${f[0]}: ${f[1]}`).join('\n')}\n\nEstos son los términos y condiciones que aceptaste al firmar tu orden de servicio:\n\n${condiciones}\n`;
  return { asunto, html, texto };
}

export async function procesarOrdenServicio(sql, body, { enviarCorreo = null, ahora = Date.now() } = {}) {
  await asegurarTablasTickets(sql);
  const servicios = await listarServicios(sql, { soloActivos: true });
  const v = validarOrden(body, { servicios, ahora });
  if (v.descartar) return { ok: true, descartado: v.descartar, status: 200 };
  if (v.error) return { error: v.error, status: 400 };
  // Doble clic o doble envío: la misma orden (cliente + equipo) en los últimos 3 minutos no se crea otra vez.
  const { rows: dup } = await sql.query(
    `SELECT t.numero, o.numero_os FROM tickets t JOIN tk_ordenes_servicio o ON o.ticket_id = t.id JOIN tk_clientes c ON c.id = t.cliente_id
     WHERE t.origen = 'formulario_web' AND t.creado_en > now() - interval '3 minutes' AND o.modelo = $1 AND (c.email = $2 OR ($3::text IS NOT NULL AND c.telefono = $3)) LIMIT 1`,
    [v.orden.modelo, v.cliente.email, v.cliente.telefono]);
  if (dup[0]) return { ok: true, duplicado: true, numero_os: dup[0].numero_os, status: 200 };

  const condiciones = await leerCondicionesOS(sql);
  v.ficha.condiciones = condiciones; // constancia del texto que se aceptó al firmar
  const r = await crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'formulario_web', cliente: v.cliente, orden: v.orden, descripcion: descripcionOrden({ ficha: v.ficha, cliente: v.cliente }) }, AUTOR);
  if (r.error) return { error: r.error, status: r.status || 400 };
  const t = r.ticket;
  // Igual que en Zoho: la descripción del ticket parte explicando que la ficha adjunta respalda el estado en que ingresó el equipo.
  const aviso = `Este ticket contiene una ficha adjunta con la revisión física realizada por el técnico junto al cliente. Dicha ficha respalda el estado en que ingresó el equipo a nuestro servicio técnico bajo la Orden de Servicio N°${t.numero_os}.`;
  await sql.query(`UPDATE tickets SET asunto = $2, descripcion = $3 || E'\\n\\n' || COALESCE(descripcion, '') WHERE id = $1`, [t.id, `Orden de Servicio N°${t.numero_os}`, aviso]);
  if (v.vence) await sql.query(`UPDATE tickets SET vencimiento_en = ($2::timestamp AT TIME ZONE 'America/Santiago') WHERE id = $1`, [t.id, v.vence]);

  // Adjuntos: firma y fotos del equipo. Si uno falla la orden igual queda creada (se avisa en la Historia).
  const fallos = [];
  if (v.firma) {
    const a = await agregarAdjunto(sql, t.id, { nombre: 'Firma del cliente.png', mime: 'image/png', datos: v.firma.toString('base64') }, AUTOR);
    if (a.error) fallos.push('firma');
    else { const { rows } = await sql.query(`SELECT id FROM tk_adjuntos WHERE ticket_id = $1 AND nombre = 'Firma del cliente.png' ORDER BY id DESC LIMIT 1`, [t.id]); if (rows[0]) v.ficha.firma_adjunto_id = rows[0].id; }
  }
  let n = 0;
  for (const f of v.fotos) { n++; const ext = f.mime.split('/')[1].replace('jpeg', 'jpg'); const a = await agregarAdjunto(sql, t.id, { nombre: `Equipo ${n}.${ext}`, mime: f.mime, datos: f.buf.toString('base64') }, AUTOR); if (a.error) fallos.push('foto ' + n); }
  await sql.query('UPDATE tk_ordenes_servicio SET ficha = $2::jsonb WHERE ticket_id = $1', [t.id, JSON.stringify(v.ficha)]);
  await registrarEvento(sql, t.id, { tipo: 'actualizacion', autor: AUTOR, contenido: `Ficha de ingreso recibida desde el formulario web${v.fotos.length ? ` con ${v.fotos.length} foto(s) del equipo` : ''}${fallos.length ? `. No se pudo adjuntar: ${fallos.join(', ')}` : ''}` });

  // PDF de la orden adjunto al ticket (igual a la ficha que generaba Zoho).
  let pdf = null; // { nombre, base64 } para el correo al cliente
  try {
    const p = await adjuntarPdfOrden(sql, t.id, AUTOR);
    if (p.error) await registrarEvento(sql, t.id, { tipo: 'actualizacion', autor: AUTOR, contenido: 'No se pudo generar el PDF de la orden: ' + p.error });
    else {
      const { rows } = await sql.query('SELECT contenido FROM tk_adjuntos WHERE ticket_id = $1 AND nombre = $2 ORDER BY id DESC LIMIT 1', [t.id, p.nombre]);
      if (rows[0] && Buffer.from(rows[0].contenido).length <= 2.5 * 1024 * 1024) pdf = { nombre: p.nombre, base64: Buffer.from(rows[0].contenido).toString('base64'), tipo: 'application/pdf' };
    }
  } catch (e) { await registrarEvento(sql, t.id, { tipo: 'actualizacion', autor: AUTOR, contenido: 'No se pudo generar el PDF de la orden' }); }

  // Copia para el cliente (como el correo automático de Zoho). Es secundario: si falla la orden igual queda creada.
  let correo = null, motivoCorreo = '';
  if (enviarCorreo && v.cliente.email) {
    try {
      const nombre = v.orden.servicio_codigo ? (servicios.find((s) => s.codigo === v.orden.servicio_codigo)?.nombre || '') : '';
      const c = correoConfirmacion({ numeroOs: t.numero_os, numero: t.numero, cliente: v.cliente, orden: v.orden, servicioNombre: nombre, condiciones, conPdf: !!pdf });
      const e = await enviarCorreo({ para: v.cliente.email, asunto: c.asunto, html: c.html, texto: c.texto, responderA: CORREO_RESPUESTAS, nombreRemitente: 'Servicio Técnico · IndexStore', adjuntos: pdf ? [pdf] : undefined });
      correo = e && e.enviado === false ? 'no_enviado' : 'enviado';
      motivoCorreo = e && e.enviado === false ? String(e.motivo || '').slice(0, 150) : '';
    } catch (err) { correo = 'no_enviado'; motivoCorreo = String(err.message || err).slice(0, 150); }
    await registrarEvento(sql, t.id, { tipo: 'actualizacion', autor: AUTOR, contenido: correo === 'enviado'
      ? `Se envió al cliente (${v.cliente.email}) el correo de confirmación con los términos y condiciones aceptados al firmar${pdf ? ' y la orden en PDF adjunta' : ' (sin el PDF adjunto: no se pudo generar o pesa demasiado; queda en el ticket)'}`
      : `No se pudo enviar el correo de confirmación a ${v.cliente.email}${motivoCorreo ? ': ' + motivoCorreo : ''}` });
  }
  return { ok: true, numero_os: t.numero_os, numero: t.numero, status: 200 };
}

// ---------------- HTTP: recurso público (la página orden-servicio.html) ----------------
export async function manejarOrdenServicioPublico(req, res, { getSql, enviarCorreo = null }) {
  const origin = req.headers?.origin;
  const permitido = origenPermitidoFormularios(req, origin);
  if (permitido) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.status(permitido ? 204 : 403).end();
  if (origin && !permitido) return res.status(403).json({ error: 'Origen no permitido' });
  try {
    if (req.method === 'GET') {
      const lim = limitarMemoria(`os-def:${ipCliente(req)}`, 300, 3600000);
      if (!lim.permitido) return res.status(429).json({ error: 'Demasiadas solicitudes' });
      const sql = await getSql(); await asegurarTablasTickets(sql);
      const servicios = (await listarServicios(sql, { soloActivos: true })).map((s) => ({ codigo: s.codigo, nombre: s.nombre }));
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
      return res.status(200).json({ esquema: ESQUEMA_FICHA, servicios, condiciones: await leerCondicionesOS(sql) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
    if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Solicitud no válida' });
    const lim = limitarMemoria(`os-env:${ipCliente(req)}`, 12, 10 * 60000);
    if (!lim.permitido) return res.status(429).json({ error: 'Hiciste varios envíos seguidos. Intenta de nuevo en unos minutos.' });
    const sql = await getSql();
    const r = await procesarOrdenServicio(sql, b, { enviarCorreo });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    return res.status(200).json({ ok: true, numero_os: r.numero_os || null });
  } catch (err) {
    console.error('orden-servicio-publico error', err);
    return res.status(500).json({ error: 'No pudimos registrar la orden. Intenta de nuevo en unos minutos o escríbenos por WhatsApp.' });
  }
}
