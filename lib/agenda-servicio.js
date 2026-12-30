// /lib/agenda-servicio.js
// ══════════════════════════════════════════════════════════════════════
// Agenda de Servicio Técnico: el cliente avisa qué día y en qué rango de horas viene (public/agendar-servicio.html),
// los técnicos reciben el aviso al instante y administran las visitas en public/agenda-servicio.html.
// No reserva una hora exacta ni limita cupos: es un aviso de visita.
//   ?recurso=agenda-servicio-publico  (sin sesión: origen propio, campo trampa, tiempo mínimo y tope por IP)
//   ?recurso=agenda-servicio          (con sesión)
// ══════════════════════════════════════════════════════════════════════
import { randomBytes } from 'node:crypto';
import { unaVez } from './una-vez.js';
import { limitarMemoria, ipCliente } from './seguridad.js';
import { HORARIO_TIENDA, DIAS_ESPECIALES } from './whatsapp-bot.js';
import { chileAUtc, fechaChile, horaChile, diaSemana } from './reclutamiento.js';
import { armarCorreo, datos as tablaDatos, boton, esc } from './correo-base.js';
import { crearTicket, asegurarTablasTickets, normalizarTelefono, normalizarEmail } from './tickets.js';

export const TIPO_NOTIFICACION = 'agenda-servicio-nueva';
export const DIRECCION = 'La Concepción 81, oficina 1904, Providencia';
export const MAPA = 'https://maps.app.goo.gl/nRMK1CyRYjwgDWMv9';
export const WHATSAPP = 'https://wa.me/56993155114';

const COMUNES = ['Muy lento', 'Se apaga solo', 'No enciende', 'Solo mantención'];
export const SERVICIOS = [
  { clave: 'diagnostico', nombre: 'Diagnóstico de notebook o PC', sintomas: ['No enciende', 'Se apaga solo', 'Muy lento', 'No carga', 'Pantalla en negro', 'Le cayó líquido'] },
  { clave: 'limpieza', nombre: 'Limpieza estándar de notebook', sintomas: ['Se calienta', 'Ventilador ruidoso', ...COMUNES] },
  { clave: 'limpieza-alta-gama', nombre: 'Limpieza de notebook alta gama', sintomas: ['Se calienta', 'Ventilador ruidoso', ...COMUNES] },
  { clave: 'limpieza-pc', nombre: 'Limpieza de PC escritorio o gamer', sintomas: ['Se calienta', 'Ventilador ruidoso', 'Se apaga solo', 'Solo mantención'] },
  { clave: 'limpieza-gpu', nombre: 'Limpieza de tarjeta de video', sintomas: ['Se calienta', 'Ventilador ruidoso', 'Cortes de imagen', 'Solo mantención'] },
  { clave: 'bisagra', nombre: 'Reparación de bisagra', sintomas: ['Bisagra suelta', 'Carcasa rota', 'No cierra bien', 'La pantalla se mueve'] },
  { clave: 'placa', nombre: 'Electrónica de placa madre', sintomas: ['No enciende', 'No carga', 'Le cayó líquido', 'Ya lo revisaron en otro lado'] },
  { clave: 'pantalla', nombre: 'Cambio de pantalla', sintomas: ['Pantalla rota', 'Con líneas o manchas', 'Sin imagen', 'Ya compré la pantalla'] },
  { clave: 'bateria', nombre: 'Cambio de batería', sintomas: ['Dura muy poco', 'No carga', 'Está inflada', 'Ya compré la batería'] },
  { clave: 'hardware', nombre: 'Instalación de hardware', sintomas: ['Agregar memoria RAM', 'Cambiar a disco SSD', 'Cambiar teclado', 'Ya tengo el repuesto'] },
  { clave: 'windows', nombre: 'Formateo e instalación de sistema', sintomas: ['Necesito respaldar datos', 'Tiene virus', 'Muy lento', 'Equipo nuevo'] },
  { clave: 'otro', nombre: 'Otro servicio', sintomas: ['No enciende', 'Muy lento', 'Quiero una cotización'] },
];
export const EQUIPOS = ['Notebook', 'PC de escritorio', 'All in One', 'MacBook', 'Otro'];
export const ESTADOS = ['nueva', 'confirmada', 'llego', 'no_llego', 'cancelada'];
const DIAS_OFRECIDOS = 6;
const BLOQUE_MIN = 120;

const limpio = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const aMin = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
const deMin = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// ---------------- Horarios ----------------
export function horarioDelDia(fecha, especiales = DIAS_ESPECIALES) {
  const e = especiales[fecha];
  if (e) return e.feriado ? null : e;
  const d = diaSemana(fecha);
  return HORARIO_TIENDA.find((h) => h.dias.includes(d)) || null;
}
// Bloques de 2 horas desde la apertura; el último se corta en el cierre. Hoy solo se ofrecen los que terminan al menos 1 hora después de ahora.
export function rangosDelDia(fecha, ahora = Date.now(), especiales = DIAS_ESPECIALES) {
  const h = horarioDelDia(fecha, especiales);
  if (!h) return [];
  const out = [];
  for (let t = aMin(h.desde); t < aMin(h.hasta); t += BLOQUE_MIN) {
    const r = { desde: deMin(t), hasta: deMin(Math.min(t + BLOQUE_MIN, aMin(h.hasta))) };
    if (chileAUtc(fecha, r.hasta).getTime() >= ahora + 3600000) out.push(r);
  }
  return out;
}
export function diasDisponibles(ahora = Date.now(), especiales = DIAS_ESPECIALES) {
  const hoy = fechaChile(ahora), out = [];
  for (let i = 0; i < 20 && out.length < DIAS_OFRECIDOS; i++) {
    const fecha = sumarDias(hoy, i), rangos = rangosDelDia(fecha, ahora, especiales);
    if (rangos.length) out.push({ fecha, rangos });
  }
  return out;
}
export const fechaTexto = (iso) => new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso + 'T12:00:00Z')).replace(',', '');

// ---------------- Validación ----------------
export function validarCuando(fecha, desde, ahora = Date.now()) {
  const d = diasDisponibles(ahora).find((x) => x.fecha === fecha);
  const r = d && d.rangos.find((x) => x.desde === desde);
  return r ? { fecha, desde: r.desde, hasta: r.hasta } : null;
}
export function validarVisita(b, ahora = Date.now()) {
  if (limpio(b.web, 200)) return { descartar: true };
  const t = Number(b.t);
  if (Number.isFinite(t) && t >= 0 && t < 2000) return { descartar: true };
  const serv = SERVICIOS.find((s) => s.clave === b.servicio);
  if (!serv) return { error: 'Elige el servicio que necesitas' };
  const cuando = validarCuando(String(b.fecha || ''), String(b.desde || ''), ahora);
  if (!cuando) return { error: 'Ese día u hora ya no está disponible. Elige otro, por favor.' };
  const nombre = limpio(b.nombre, 120);
  if (nombre.length < 2) return { error: 'Escribe tu nombre' };
  const telefono = normalizarTelefono(b.telefono);
  if (!telefono || String(b.telefono).replace(/\D/g, '').length < 8) return { error: 'Escribe un celular válido' };
  const email = normalizarEmail(b.email);
  if (!email) return { error: 'Escribe un correo válido' };
  const detalle = limpio(b.detalle_servicio, 120);
  return {
    datos: {
      servicio: serv.clave, servicio_nombre: detalle ? `${serv.nombre}: ${detalle}` : serv.nombre, ...cuando, nombre, telefono, email,
      equipo: EQUIPOS.includes(b.equipo) ? b.equipo : 'Notebook', modelo: limpio(b.modelo, 100),
      sintomas: (Array.isArray(b.sintomas) ? b.sintomas : []).filter((s) => serv.sintomas.includes(s)),
      nota: limpio(b.nota, 800),
    },
  };
}

// ---------------- Calendario ----------------
const sello = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export function enlaceGoogleCalendar(v, titulo = `Visita a IndexStore: ${v.servicio_nombre}`, detalle = 'Trae el equipo y su cargador. La hora es aproximada.') {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: titulo, dates: `${sello(chileAUtc(v.fecha, v.desde))}/${sello(chileAUtc(v.fecha, v.hasta))}`, location: DIRECCION, details: detalle });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}
const ics = (t) => String(t).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => '\\' + c);
export function archivoIcs(v, ahora = new Date()) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//IndexStore//Agenda//ES', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:visita-${v.id}@indexstore.cl`, `DTSTAMP:${sello(ahora)}`, `DTSTART:${sello(chileAUtc(v.fecha, v.desde))}`, `DTEND:${sello(chileAUtc(v.fecha, v.hasta))}`,
    `SUMMARY:${ics('Visita a IndexStore: ' + v.servicio_nombre)}`, `LOCATION:${ics(DIRECCION)}`, `DESCRIPTION:${ics('Trae el equipo y su cargador. La hora es aproximada.')}`,
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

// ---------------- Correos ----------------
const cuandoTexto = (v) => `${fechaTexto(v.fecha)}, entre ${v.desde} y ${v.hasta}`;
export function correoCliente(v, { urlBase, tipo = 'nueva' }) {
  const cancelada = tipo === 'cancelada';
  const nombre = v.nombre.split(' ')[0];
  const pares = [['Servicio', v.servicio_nombre], ['Cuándo', cuandoTexto(v)], ['Equipo', [v.equipo, v.modelo].filter(Boolean).join(' ')], ['Dónde', DIRECCION]];
  const gestionar = `${urlBase}/agendar-servicio.html?c=${v.token}`;
  const cuerpo = cancelada
    ? `<p>Anulamos tu aviso de visita del ${esc(cuandoTexto(v))}. Cuando quieras, puedes agendar de nuevo.</p>${boton(`${urlBase}/agendar-servicio.html`, 'Agendar otra visita')}`
    : `<p>Este es el detalle de tu visita. La hora es aproximada: te atendemos dentro de ese rango.</p>${tablaDatos(pares.map(([a, b]) => [a, esc(b)]))}
       <p style="margin-top:14px;"><b>Trae:</b> el equipo, su cargador y, si puedes, respalda tus archivos antes.</p>
       ${boton(enlaceGoogleCalendar(v), 'Agregar a Google Calendar')}${boton(MAPA, 'Cómo llegar')}
       <p style="margin-top:16px;"><a href="${esc(gestionar)}" style="color:#0b57d0;font-weight:600;">Cambiar el día o anular mi visita</a></p>`;
  return {
    asunto: cancelada ? 'Anulamos tu visita — IndexStore' : `${tipo === 'cambio' ? 'Nueva hora de tu visita' : 'Te esperamos'}: ${fechaTexto(v.fecha)} — IndexStore`,
    html: armarCorreo({
      etiqueta: 'IndexStore · Servicio técnico', titulo: cancelada ? `${esc(nombre)}, anulamos tu visita` : `Hola ${esc(nombre)}, te esperamos`, cuerpo,
      pie: `<b style="color:#0b2a5b;">IndexStore</b><br>${DIRECCION} · <a href="${WHATSAPP}" style="color:#0b57d0;">WhatsApp</a>`,
    }),
  };
}
export function correoTecnicos(v, { urlBase, tipo = 'nueva' }) {
  const titulo = tipo === 'cancelada' ? 'Visita anulada' : tipo === 'cambio' ? 'Visita cambiada de hora' : 'Nueva visita agendada';
  const pares = [['Servicio', v.servicio_nombre], ['Cuándo', cuandoTexto(v)], ['Cliente', v.nombre], ['Teléfono', v.telefono], ['Equipo', [v.equipo, v.modelo].filter(Boolean).join(' ')], ['Qué le pasa', (v.sintomas || []).join(', ')], ['Comentario', v.nota]].filter(([, b]) => b);
  const botones = [{ url: `${urlBase}/agenda-servicio.html`, texto: 'Abrir la agenda en el ERP' }];
  if (tipo !== 'cancelada') botones.push({ url: enlaceGoogleCalendar(v, `Visita: ${v.nombre} · ${v.servicio_nombre}`, `${v.equipo} ${v.modelo} · ${v.telefono}`), texto: 'Agregar a mi calendario' });
  return {
    asunto: `${titulo}: ${v.servicio_nombre} · ${fechaTexto(v.fecha)} ${v.desde}`,
    html: armarCorreo({ etiqueta: 'IndexStore · Servicio Técnico', titulo, subtitulo: esc(cuandoTexto(v)), cuerpo: tablaDatos(pares.map(([a, b]) => [a, esc(b)])), botones }),
  };
}

// ---------------- Base de datos ----------------
export const asegurarTablasAgenda = (sql) => unaVez('agenda-servicio', async () => {
  await sql.query(`CREATE TABLE IF NOT EXISTS agenda_servicio_visitas (
    id SERIAL PRIMARY KEY, token TEXT NOT NULL UNIQUE, servicio TEXT NOT NULL, servicio_nombre TEXT NOT NULL,
    fecha TEXT NOT NULL, desde TEXT NOT NULL, hasta TEXT NOT NULL, nombre TEXT NOT NULL, telefono TEXT NOT NULL, email TEXT NOT NULL,
    equipo TEXT, modelo TEXT, sintomas JSONB NOT NULL DEFAULT '[]'::jsonb, nota TEXT, estado TEXT NOT NULL DEFAULT 'nueva',
    tecnico_id INTEGER, tecnico_nombre TEXT, ticket_id INTEGER, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql.query('ALTER TABLE agenda_servicio_visitas ADD COLUMN IF NOT EXISTS vinculo TEXT');
  await sql.query(`ALTER TABLE agenda_servicio_visitas ADD COLUMN IF NOT EXISTS tickets_descartados JSONB NOT NULL DEFAULT '[]'::jsonb`);
});
const porToken = async (sql, token) => (await sql.query('SELECT * FROM agenda_servicio_visitas WHERE token = $1', [token])).rows[0] || null;
const porId = async (sql, id) => (await sql.query('SELECT * FROM agenda_servicio_visitas WHERE id = $1', [id])).rows[0] || null;
const abierta = (v) => v.estado === 'nueva' || v.estado === 'confirmada';

// ---------------- Vínculo con la ticketera ----------------
// Una orden de Servicio Técnico creada en la ticketera (por cualquier vía) después de que el cliente avisó su visita, y hasta
// 14 días después del día avisado, cierra la visita como «llegó». Calce por correo, teléfono o nombre completo (mínimo nombre y apellido).
const nombreComparable = (n) => {
  const t = String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]/g, ' ').trim().split(/\s+/);
  return t.length >= 2 ? t.join(' ') : null;
};
export function calceCliente(v, t) {
  if (v.email && normalizarEmail(t.email) === v.email) return 'correo';
  const tel = String(v.telefono || '').replace(/\D/g, '').slice(-9);
  if (tel.length === 9 && !/^9?0+$/.test(tel) && String(t.telefono || '').replace(/\D/g, '').slice(-9) === tel) return 'teléfono';
  const nombre = nombreComparable(v.nombre);
  if (nombre && nombreComparable(t.nombre) === nombre) return 'nombre';
  return null;
}
export async function vincularTickets(sql) {
  const { rows: pendientes } = await sql.query(
    `SELECT * FROM agenda_servicio_visitas WHERE ticket_id IS NULL AND estado IN ('nueva','confirmada','no_llego') AND creado_en > now() - interval '45 days' ORDER BY creado_en`);
  if (!pendientes.length) return 0;
  await asegurarTablasTickets(sql);
  const { rows: tickets } = await sql.query(
    `SELECT t.id, t.creado_en, c.nombre, c.email, c.telefono FROM tickets t JOIN tk_clientes c ON c.id = t.cliente_id
     WHERE t.tipo = 'servicio_tecnico' AND t.creado_en >= $1 AND NOT EXISTS (SELECT 1 FROM agenda_servicio_visitas a WHERE a.ticket_id = t.id) ORDER BY t.creado_en, t.id`,
    [pendientes[0].creado_en]);
  const usados = new Set();
  for (const v of pendientes) {
    const limite = chileAUtc(sumarDias(v.fecha, 14), '23:59').getTime();
    let elegido = null;
    // El correo y el teléfono mandan sobre el nombre.
    for (const clase of [['correo', 'teléfono'], ['nombre']]) {
      for (const t of tickets) {
        const creado = new Date(t.creado_en).getTime();
        if (usados.has(t.id) || (v.tickets_descartados || []).includes(t.id) || creado < new Date(v.creado_en).getTime() || creado > limite) continue;
        const calce = calceCliente(v, t);
        if (clase.includes(calce)) { elegido = { id: t.id, calce }; break; }
      }
      if (elegido) break;
    }
    if (!elegido) continue;
    usados.add(elegido.id);
    await sql.query(`UPDATE agenda_servicio_visitas SET estado = 'llego', ticket_id = $2, vinculo = $3, actualizado_en = now() WHERE id = $1 AND ticket_id IS NULL`, [v.id, elegido.id, elegido.calce]);
  }
  return usados.size;
}
// Si falla el cruce, la agenda se muestra igual.
const vincularSinFallar = (sql) => vincularTickets(sql).catch((e) => console.error('agenda-servicio: vínculo con tickets', e));

// Los correos nunca hacen fallar la reserva: si no salen, la visita igual queda en la agenda.
async function avisar(v, tipo, { urlBase, enviarCorreo, destinatarios }) {
  if (!enviarCorreo) return;
  try {
    const c = correoCliente(v, { urlBase, tipo });
    await enviarCorreo({ para: v.email, ...c, nombreRemitente: 'Servicio Técnico · IndexStore', ...(tipo === 'cancelada' ? {} : { adjuntos: [{ nombre: 'visita-indexstore.ics', tipo: 'text/calendar', base64: Buffer.from(archivoIcs(v)).toString('base64') }] }) });
  } catch (e) { console.error('agenda-servicio: correo al cliente', e); }
  try {
    if (destinatarios) await destinatarios(correoTecnicos(v, { urlBase, tipo }));
  } catch (e) { console.error('agenda-servicio: aviso a técnicos', e); }
}

// ---------------- HTTP público ----------------
const vistaCliente = (v) => ({ servicio_nombre: v.servicio_nombre, fecha: v.fecha, desde: v.desde, hasta: v.hasta, nombre: v.nombre.split(' ')[0], equipo: v.equipo, modelo: v.modelo, estado: v.estado, abierta: abierta(v), calendario: enlaceGoogleCalendar(v) });

// deps: { getSql, enviarCorreo, urlBase, avisarTecnicos(sql, correo) }
export async function manejarAgendaServicioPublico(req, res, deps) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const ip = ipCliente(req);
    if (req.method === 'GET') {
      if (!limitarMemoria(`ag-ver:${ip}`, 300, 3600000).permitido) return res.status(429).json({ error: 'Demasiadas solicitudes' });
      const base = { servicios: SERVICIOS, equipos: EQUIPOS, dias: diasDisponibles(), direccion: DIRECCION, mapa: MAPA, whatsapp: WHATSAPP };
      const token = limpio(req.query.c, 60);
      if (!token) return res.status(200).json(base);
      const sql = await deps.getSql(); await asegurarTablasAgenda(sql);
      const v = await porToken(sql, token);
      if (!v) return res.status(404).json({ error: 'No encontramos esa visita' });
      return res.status(200).json({ ...base, visita: vistaCliente(v) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (!limitarMemoria(`ag-env:${ip}`, 8, 10 * 60000).permitido) return res.status(429).json({ error: 'Hiciste varios envíos seguidos. Intenta en unos minutos o escríbenos por WhatsApp.' });
    const sql = await deps.getSql(); await asegurarTablasAgenda(sql);
    const avisos = { urlBase: deps.urlBase, enviarCorreo: deps.enviarCorreo, destinatarios: deps.avisarTecnicos ? (c) => deps.avisarTecnicos(sql, c) : null };

    if (b.accion === 'agendar') {
      const v = validarVisita(b);
      if (v.descartar) return res.status(200).json({ ok: true });
      if (v.error) return res.status(400).json({ error: v.error });
      const d = v.datos;
      const { rows: previas } = await sql.query(`SELECT * FROM agenda_servicio_visitas WHERE email = $1 AND creado_en > now() - interval '24 hours'`, [d.email]);
      const igual = previas.find((p) => p.fecha === d.fecha && p.desde === d.desde && p.servicio === d.servicio && abierta(p));
      if (igual) return res.status(200).json({ ok: true, token: igual.token, visita: vistaCliente(igual) });
      // Tope por dirección: el correo de confirmación no debe servir para molestar a un tercero.
      if (previas.length >= 3) return res.status(429).json({ error: 'Ya registraste varias visitas hoy. Escríbenos por WhatsApp para cambiarlas.' });
      const { rows } = await sql.query(
        `INSERT INTO agenda_servicio_visitas (token, servicio, servicio_nombre, fecha, desde, hasta, nombre, telefono, email, equipo, modelo, sintomas, nota)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13) RETURNING *`,
        [randomBytes(18).toString('base64url'), d.servicio, d.servicio_nombre, d.fecha, d.desde, d.hasta, d.nombre, d.telefono, d.email, d.equipo, d.modelo, JSON.stringify(d.sintomas), d.nota]);
      await avisar(rows[0], 'nueva', avisos);
      return res.status(200).json({ ok: true, token: rows[0].token, visita: vistaCliente(rows[0]) });
    }

    const actual = await porToken(sql, limpio(b.c, 60));
    if (!actual) return res.status(404).json({ error: 'No encontramos esa visita' });
    if (!abierta(actual)) return res.status(409).json({ error: 'Esa visita ya está cerrada. Puedes agendar una nueva.' });
    if (b.accion === 'cambiar') {
      const cuando = validarCuando(String(b.fecha || ''), String(b.desde || ''));
      if (!cuando) return res.status(400).json({ error: 'Ese día u hora ya no está disponible. Elige otro, por favor.' });
      const { rows } = await sql.query(`UPDATE agenda_servicio_visitas SET fecha = $2, desde = $3, hasta = $4, actualizado_en = now() WHERE id = $1 RETURNING *`, [actual.id, cuando.fecha, cuando.desde, cuando.hasta]);
      await avisar(rows[0], 'cambio', avisos);
      return res.status(200).json({ ok: true, visita: vistaCliente(rows[0]) });
    }
    if (b.accion === 'cancelar') {
      const { rows } = await sql.query(`UPDATE agenda_servicio_visitas SET estado = 'cancelada', actualizado_en = now() WHERE id = $1 RETURNING *`, [actual.id]);
      await avisar(rows[0], 'cancelada', avisos);
      return res.status(200).json({ ok: true, visita: vistaCliente(rows[0]) });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (err) {
    console.error('agenda-servicio-publico error', err);
    return res.status(500).json({ error: 'No pudimos registrar tu visita. Intenta en unos minutos o escríbenos por WhatsApp.' });
  }
}

// ---------------- HTTP del ERP (con sesión) ----------------
export async function manejarAgendaServicio(req, res, sesion, { getSql }) {
  try {
    const sql = await getSql(); await asegurarTablasAgenda(sql);
    const hoy = fechaChile(Date.now());
    await vincularSinFallar(sql);
    if (req.method === 'GET') {
      const { rows: n } = await sql.query(`SELECT count(*)::int AS n FROM agenda_servicio_visitas WHERE estado = 'nueva' AND fecha >= $1`, [hoy]);
      if (req.query.conteo) return res.status(200).json({ nuevas: n[0].n });
      const historial = req.query.vista === 'historial';
      await asegurarTablasTickets(sql);
      // "Por atender" incluye las de días anteriores que nadie cerró y, durante un día, las que ya llegaron (para ver su ticket).
      const reciente = `(v.estado = 'llego' AND v.ticket_id IS NOT NULL AND v.actualizado_en > now() - interval '24 hours')`;
      const { rows } = await sql.query(`SELECT v.*, t.numero AS ticket_numero, o.numero_os FROM agenda_servicio_visitas v
         LEFT JOIN tickets t ON t.id = v.ticket_id LEFT JOIN tk_ordenes_servicio o ON o.ticket_id = v.ticket_id
         WHERE ${historial ? "v.estado NOT IN ('nueva','confirmada') ORDER BY v.fecha DESC, v.desde DESC" : `v.estado IN ('nueva','confirmada') OR ${reciente} ORDER BY v.fecha, v.desde, v.id`} LIMIT 200`);
      return res.status(200).json({ hoy, ahora: horaChile(Date.now()), nuevas: n[0].n, visitas: rows.map(({ token, tickets_descartados, ...v }) => v) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};
    const v = await porId(sql, Number(b.id) || 0);
    if (!v) return res.status(404).json({ error: 'No existe esa visita' });
    if (b.accion === 'desvincular') {
      if (!v.ticket_id || !v.vinculo || v.vinculo === 'boton') return res.status(409).json({ error: 'Esta visita no tiene un vínculo automático' });
      await sql.query(`UPDATE agenda_servicio_visitas SET estado = CASE WHEN tecnico_id IS NULL THEN 'nueva' ELSE 'confirmada' END, ticket_id = NULL, vinculo = NULL,
        tickets_descartados = tickets_descartados || to_jsonb($2::int), actualizado_en = now() WHERE id = $1`, [v.id, v.ticket_id]);
      return res.status(200).json({ ok: true });
    }
    if (!abierta(v)) return res.status(409).json({ error: 'La visita ya está cerrada' });
    const yo = { id: Number(sesion.uid) || null, nombre: sesion.nombre || 'Técnico' };
    const cambiar = async (estado, extra = {}) => sql.query(
      `UPDATE agenda_servicio_visitas SET estado = $2, tecnico_id = $3, tecnico_nombre = $4, ticket_id = COALESCE($5, ticket_id), actualizado_en = now() WHERE id = $1`,
      [v.id, estado, extra.tecnico_id ?? yo.id, extra.tecnico_nombre ?? yo.nombre, extra.ticket_id ?? null]);
    if (b.accion === 'tomar') { await cambiar('confirmada'); return res.status(200).json({ ok: true }); }
    if (b.accion === 'no_llego') { await cambiar('no_llego'); return res.status(200).json({ ok: true }); }
    if (b.accion === 'cancelar') { await cambiar('cancelada'); return res.status(200).json({ ok: true }); }
    if (b.accion === 'llego') {
      await asegurarTablasTickets(sql);
      // Se marca antes de crear la orden: un doble clic no debe generar dos órdenes.
      const { rows: tomada } = await sql.query(`UPDATE agenda_servicio_visitas SET estado = 'llego' WHERE id = $1 AND estado IN ('nueva','confirmada') RETURNING id`, [v.id]);
      if (!tomada[0]) return res.status(409).json({ error: 'La visita ya está cerrada' });
      let r;
      try {
        r = await crearTicket(sql, {
          tipo: 'servicio_tecnico', origen: 'meson', agente_id: yo.id,
          cliente: { nombre: v.nombre, telefono: v.telefono, email: v.email },
          descripcion: [`Visita agendada en la web: ${v.servicio_nombre}`, (v.sintomas || []).join(', '), v.nota].filter(Boolean).join('\n'),
          orden: { equipo_tipo: v.equipo, modelo: v.modelo, motivo_ingreso: [v.servicio_nombre, (v.sintomas || []).join(', '), v.nota].filter(Boolean).join('. ') },
        }, yo);
      } catch (e) { r = { error: String(e.message || e) }; }
      if (r.error) {
        await sql.query('UPDATE agenda_servicio_visitas SET estado = $2 WHERE id = $1', [v.id, v.estado]);
        return res.status(r.status || 500).json({ error: r.error });
      }
      await cambiar('llego', { ticket_id: r.ticket.id });
      await sql.query(`UPDATE agenda_servicio_visitas SET vinculo = 'boton' WHERE id = $1`, [v.id]);
      return res.status(200).json({ ok: true, ticket_id: r.ticket.id, numero_os: r.ticket.numero_os });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (err) {
    console.error('agenda-servicio error', err);
    return res.status(500).json({ error: 'No se pudo completar la operación' });
  }
}
