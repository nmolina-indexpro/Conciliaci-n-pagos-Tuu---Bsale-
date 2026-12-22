// /lib/chat.js
// Chat en vivo propio del ERP (reemplazo de Zoho SalesIQ, fase 1). Ver el plan en la conversación del proyecto.
// - El visitante (widget del sitio) habla SIEMPRE primero con el asistente guiado (lib/chat-bot.js), que averigua la necesidad.
// - Si hay un ejecutivo en línea, el chat pasa a la cola y alguien lo toma (la conversación sigue "natural": el ejecutivo ve lo que ya contó el cliente).
// - Si no hay nadie (o nadie lo toma a tiempo), se pide un contacto y el lead queda en Tickets (origen "chat").
// Tablas con prefijo ch_. Sin imports de red ni de @vercel/postgres: recibe `sql` ya resuelto (patrón de lib/tickets.js).
// Tiempo real SIN websockets (plan Hobby de Vercel): el widget y la bandeja consultan cada pocos segundos (ver los intervalos en cada cliente).

import { createHash, randomBytes } from 'node:crypto';
import { unaVez } from './una-vez.js';
import { asegurarTablasTickets, crearTicket, normalizarTelefono, normalizarEmail } from './tickets.js';
import { cabecerasCors } from './tickets-entrada.js';
import { ipCliente, limitarMemoria } from './seguridad.js';
import { NOMBRE_ASISTENTE, TIPOS, etiquetaTipo, primerNombre, mensajeInicial, siguientePaso, sinAtender, derivar, pideEjecutivo, extraerContacto, extraerNombre, saludoContextual, TIPOS_CTX } from './chat-bot.js';
import { AJUSTES_IA_DEFECTO, MAX_MENSAJES_IA, MAX_IMAGENES_IA, MENSAJE_REVISION, datosDesdeIA, generarRespuestaIA } from './chat-ia.js';
import { elegirPreguntasModelo } from './whatsapp-bot.js';
import { MAX_PEDIDOS_POR_CONVERSACION, identidadDeConversacion, hayIdentidad, detectarNumeroPedido, textoPedirIdentidad, textoNoValidado, textoNoValidadoDerivar, textoSinSeguimiento, textoRevisarPedido, textoNoDisponible, textoTopePedidos, textoSeguimiento } from './chat-pedidos.js';

// ---------------- Constantes ----------------
export const ESTADOS_AGENTE = [
  { clave: 'disponible', etiqueta: 'Disponible' },
  { clave: 'ocupado', etiqueta: 'Ocupado' },
  { clave: 'descanso', etiqueta: 'Descanso' },
  { clave: 'desconectado', etiqueta: 'Desconectado' },
];
export const LATIDO_VIGENTE_SEG = 90;        // un ejecutivo cuenta como "en línea" si su bandeja avisó hace menos que esto
export const MAX_CHATS_POR_AGENTE = 3;       // con más chats activos que esto, no se le deriva otro
export const COLA_MAX_SEG = 120;             // tiempo que espera un chat en cola antes de pasar a "dejar contacto"
export const AVISO_COLA_SEG = 45;            // a los 45 s en cola sin que nadie lo tome, un correo avisa al equipo (queda tiempo para tomarlo antes de los 120 s)
export const TRANSCRIPCION_REPETIR_MIN = 10; // la conversación no se manda dos veces al mismo cliente dentro de este lapso
export const INACTIVO_BOT_MIN = 10;          // el visitante dejó de consultar mientras hablaba con el asistente o esperaba
export const INACTIVO_ACTIVO_MIN = 20;       // ídem con un ejecutivo ya atendiendo
export const MAX_MENSAJE = 1000;
export const MAX_MENSAJES_VISITANTE = 150;   // por sesión
export const MAX_ADJUNTOS_SESION = 5;
export const MAX_ADJUNTO_BYTES = 3 * 1024 * 1024; // Vercel limita el cuerpo a 4,5 MB y el archivo viaja en base64 (+33%)
const ABIERTOS = ['bot', 'cola', 'activo'];
const CERRADOS = ['cerrado', 'perdido'];

function limpio(v, max) { const t = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').trim(); return t ? t.slice(0, max) : ''; }
function entero(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; }
function contarEnlaces(t) { return (String(t).match(/https?:\/\/|www\./gi) || []).length; }
function nombreCorto(n) { return primerNombre(n) || 'Ejecutivo'; }

// ---------------- Migraciones ----------------
export async function asegurarTablasChat(sql) { return unaVez('asegurarTablasChat', () => _asegurarTablasChat(sql)); }
async function _asegurarTablasChat(sql) {
  await asegurarTablasTickets(sql); // ch_sesiones.ticket_id apunta a tickets (y esto asegura también la tabla usuarios)
  await sql.query(`CREATE TABLE IF NOT EXISTS ch_sesiones (
    id SERIAL PRIMARY KEY, token TEXT NOT NULL UNIQUE, huella TEXT,
    nombre TEXT, email TEXT, telefono TEXT,
    estado TEXT NOT NULL DEFAULT 'bot', paso TEXT NOT NULL DEFAULT 'tipo', datos JSONB NOT NULL DEFAULT '{}'::jsonb,
    agente_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
    pagina_inicial TEXT, pagina_actual TEXT, paginas JSONB NOT NULL DEFAULT '[]'::jsonb, producto_titulo TEXT, producto_url TEXT, referrer TEXT,
    atribucion JSONB, dispositivo TEXT, etiquetas JSONB NOT NULL DEFAULT '[]'::jsonb,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), ultimo_visitante_en TIMESTAMPTZ NOT NULL DEFAULT now(), ultimo_mensaje_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    cola_desde TIMESTAMPTZ, tomado_en TIMESTAMPTZ, primera_respuesta_seg INTEGER, cerrado_en TIMESTAMPTZ, motivo_cierre TEXT,
    ultimo_leido_agente INTEGER NOT NULL DEFAULT 0, avisado_cola_en TIMESTAMPTZ)`);
  await sql`CREATE INDEX IF NOT EXISTS ch_sesiones_estado_idx ON ch_sesiones (estado);`;
  await sql`CREATE INDEX IF NOT EXISTS ch_sesiones_agente_idx ON ch_sesiones (agente_id, estado);`;
  await sql`CREATE INDEX IF NOT EXISTS ch_sesiones_creado_idx ON ch_sesiones (creado_en DESC);`;
  await sql.query(`CREATE TABLE IF NOT EXISTS ch_mensajes (
    id SERIAL PRIMARY KEY, sesion_id INTEGER NOT NULL REFERENCES ch_sesiones(id) ON DELETE CASCADE,
    autor TEXT NOT NULL, usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, autor_nombre TEXT,
    texto TEXT, tipo TEXT NOT NULL DEFAULT 'texto', opciones JSONB, adjunto_id INTEGER, imagen_url TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql`CREATE INDEX IF NOT EXISTS ch_mensajes_sesion_idx ON ch_mensajes (sesion_id, id);`;
  // Fotos que manda el cliente (o el ejecutivo): guardadas en la propia base, como los adjuntos de Tickets.
  await sql.query(`CREATE TABLE IF NOT EXISTS ch_adjuntos (
    id SERIAL PRIMARY KEY, sesion_id INTEGER NOT NULL REFERENCES ch_sesiones(id) ON DELETE CASCADE,
    nombre TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, contenido BYTEA NOT NULL, autor TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql`CREATE INDEX IF NOT EXISTS ch_adjuntos_sesion_idx ON ch_adjuntos (sesion_id);`;
  await sql`CREATE TABLE IF NOT EXISTS ch_respuestas_rapidas (
    id SERIAL PRIMARY KEY, titulo TEXT NOT NULL, texto TEXT NOT NULL, activo BOOLEAN NOT NULL DEFAULT true, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS ch_agentes_estado (
    usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE, estado TEXT NOT NULL DEFAULT 'desconectado',
    latido_en TIMESTAMPTZ NOT NULL DEFAULT now(), desde TIMESTAMPTZ NOT NULL DEFAULT now());`;
  // Cada cambio de estado de un ejecutivo (sirve más adelante para el informe de disponibilidad).
  await sql`CREATE TABLE IF NOT EXISTS ch_agentes_historial (
    id SERIAL PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, estado TEXT NOT NULL, desde TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE INDEX IF NOT EXISTS ch_agentes_historial_idx ON ch_agentes_historial (usuario_id, desde);`;
  // Asistente con IA: ajustes (interruptor y topes), candado para no responder dos veces a la vez y registro de cada respuesta (auditoría, costo y métricas).
  await sql`ALTER TABLE ch_sesiones ADD COLUMN IF NOT EXISTS ia_ocupada_hasta TIMESTAMPTZ;`;
  await sql`ALTER TABLE ch_sesiones ADD COLUMN IF NOT EXISTS transcripcion_enviada_en TIMESTAMPTZ;`;
  await sql`CREATE TABLE IF NOT EXISTS ch_ajustes (
    clave TEXT PRIMARY KEY, valor JSONB NOT NULL DEFAULT '{}'::jsonb, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql.query(`CREATE TABLE IF NOT EXISTS ch_ia_registro (
    id SERIAL PRIMARY KEY, sesion_id INTEGER REFERENCES ch_sesiones(id) ON DELETE CASCADE, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), modelo TEXT,
    tokens_in INTEGER, tokens_out INTEGER, ms INTEGER, confianza TEXT, escalar BOOLEAN, decision TEXT, motivo TEXT, alertas JSONB, productos JSONB, etapa TEXT,
    error TEXT, prueba BOOLEAN NOT NULL DEFAULT false)`);
  // Consultas de pedidos de la tienda hechas por la IA: contador por conversación (tope) y auditoría por respuesta (número consultado, si se verificó y si tenía seguimiento; sin datos personales).
  await sql`ALTER TABLE ch_sesiones ADD COLUMN IF NOT EXISTS pedidos_consultados INTEGER NOT NULL DEFAULT 0;`;
  await sql`ALTER TABLE ch_ia_registro ADD COLUMN IF NOT EXISTS pedidos JSONB;`;
  await sql`CREATE INDEX IF NOT EXISTS ch_ia_registro_creado_idx ON ch_ia_registro (creado_en DESC);`;
  await sql`CREATE INDEX IF NOT EXISTS ch_ia_registro_sesion_idx ON ch_ia_registro (sesion_id);`;
  // Prueba A/B del aviso automático del widget: una fila por visitante, día, tipo de página y evento (visita / visto / clic).
  await sql.query(`CREATE TABLE IF NOT EXISTS ch_disparador_eventos (
    id SERIAL PRIMARY KEY, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), dia DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Santiago')::date),
    visitante TEXT NOT NULL, variante TEXT NOT NULL, tipo_pagina TEXT NOT NULL, evento TEXT NOT NULL, pagina TEXT)`);
  await sql`ALTER TABLE ch_disparador_eventos ADD COLUMN IF NOT EXISTS verificado BOOLEAN NOT NULL DEFAULT false;`; // true = el widget vio interacción de una persona (los anteriores incluían robots)
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ch_disparador_unico_idx ON ch_disparador_eventos (visitante, dia, tipo_pagina, evento);`;
  const { rows } = await sql`SELECT count(*)::int AS n FROM ch_respuestas_rapidas;`;
  if (!rows[0].n) {
    await sql`INSERT INTO ch_respuestas_rapidas (titulo, texto) VALUES
      ('Un momento', 'Un momento por favor, estoy revisando 🙏'),
      ('Pedir modelo', '¿Me confirmas el modelo exacto de tu equipo? Está en la etiqueta de la parte trasera, donde dice "model".')`;
  }
}

// ---------------- Mensajes ----------------
export async function agregarMensaje(sql, sesionId, m) {
  const { rows } = await sql.query(
    `INSERT INTO ch_mensajes (sesion_id, autor, usuario_id, autor_nombre, texto, tipo, opciones, adjunto_id, imagen_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9) RETURNING *`,
    [sesionId, m.autor, m.usuario_id ?? null, m.autor_nombre ?? null, m.texto ?? null, m.tipo || 'texto', m.opciones ? JSON.stringify(m.opciones) : null, m.adjunto_id ?? null, m.imagen_url ?? null]);
  if (m.autor !== 'nota') await sql.query('UPDATE ch_sesiones SET ultimo_mensaje_en = now() WHERE id = $1', [sesionId]);
  return rows[0];
}

function mensajePublico(m) {
  return {
    id: m.id, autor: m.autor, tipo: m.tipo,
    nombre: m.autor === 'agente' ? nombreCorto(m.autor_nombre) : m.autor === 'bot' ? NOMBRE_ASISTENTE : null,
    texto: m.texto, opciones: m.opciones || null, adjunto: m.adjunto_id || null, imagen_url: m.imagen_url || null, en: m.creado_en,
  };
}

// ---------------- Ejecutivos ----------------
// Hay alguien a quien derivar: disponible, con la bandeja abierta (latido reciente) y con cupo.
export async function ejecutivosDisponibles(sql) {
  const { rows } = await sql.query(
    `SELECT e.usuario_id, (SELECT count(*) FROM ch_sesiones s WHERE s.agente_id = e.usuario_id AND s.estado = 'activo')::int AS activos
       FROM ch_agentes_estado e JOIN usuarios u ON u.id = e.usuario_id
      WHERE e.estado = 'disponible' AND u.activo = true AND e.latido_en > now() - ($1 || ' seconds')::interval`, [String(LATIDO_VIGENTE_SEG)]);
  return rows.filter((r) => r.activos < MAX_CHATS_POR_AGENTE).length;
}

export async function latidoAgente(sql, usuarioId) {
  await sql.query(
    `INSERT INTO ch_agentes_estado (usuario_id, estado, latido_en) VALUES ($1, 'desconectado', now())
     ON CONFLICT (usuario_id) DO UPDATE SET latido_en = now()`, [usuarioId]);
}
export async function cambiarEstadoAgente(sql, usuarioId, estado) {
  if (!ESTADOS_AGENTE.some((e) => e.clave === estado)) return { error: 'Estado no válido', status: 400 };
  const { rows } = await sql.query('SELECT estado FROM ch_agentes_estado WHERE usuario_id = $1', [usuarioId]);
  if (rows[0] && rows[0].estado === estado) { await latidoAgente(sql, usuarioId); return { ok: true, sinCambio: true }; }
  await sql.query(
    `INSERT INTO ch_agentes_estado (usuario_id, estado, latido_en, desde) VALUES ($1, $2, now(), now())
     ON CONFLICT (usuario_id) DO UPDATE SET estado = $2, latido_en = now(), desde = now()`, [usuarioId, estado]);
  await sql.query('INSERT INTO ch_agentes_historial (usuario_id, estado) VALUES ($1, $2)', [usuarioId, estado]);
  return { ok: true };
}
async function listarAgentes(sql) {
  const { rows } = await sql.query(
    `SELECT u.id, COALESCE(NULLIF(u.nombre, ''), u.email) AS nombre, e.estado, (e.latido_en > now() - ($1 || ' seconds')::interval) AS en_linea,
            (SELECT count(*) FROM ch_sesiones s WHERE s.agente_id = u.id AND s.estado = 'activo')::int AS activos
       FROM ch_agentes_estado e JOIN usuarios u ON u.id = e.usuario_id
      WHERE u.activo = true AND e.latido_en > now() - interval '12 hours' ORDER BY nombre`, [String(LATIDO_VIGENTE_SEG)]);
  return rows;
}

// Equipo del chat: TODOS los usuarios activos con acceso a la bandeja (sin perfil = sin restricción, o perfil con chat-en-vivo.html), conectados o no.
// "Conectado" = tiene la bandeja abierta (latido reciente) y su estado no es Desconectado. Sirve para ver de un vistazo quién está.
// Solo se muestran estos cuatro (pedido del usuario, 7-dic-2026), por el primer nombre sin tildes ni mayúsculas. Para sumar o quitar a alguien, editar esta lista.
const EQUIPO_VISIBLE = /^(david|steph[a-z]*|nat[h]?alia|nicolas)$/;
export function esEquipoVisible(nombre) {
  const primero = String(nombre || '').split('@')[0].trim().split(/[\s._-]+/)[0] || '';
  return EQUIPO_VISIBLE.test(primero.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase());
}
export async function listarEquipo(sql) {
  return (await listarEquipoTodos(sql)).filter((r) => esEquipoVisible(r.nombre));
}
async function listarEquipoTodos(sql) {
  try {
    const { rows } = await sql.query(
      `SELECT u.id, COALESCE(NULLIF(u.nombre, ''), u.email) AS nombre, COALESCE(e.estado, 'desconectado') AS estado,
              COALESCE(e.latido_en > now() - ($1 || ' seconds')::interval, false) AS en_linea,
              (SELECT count(*) FROM ch_sesiones s WHERE s.agente_id = u.id AND s.estado = 'activo')::int AS activos
         FROM usuarios u
         LEFT JOIN perfiles p ON p.id = u.perfil_id
         LEFT JOIN ch_agentes_estado e ON e.usuario_id = u.id
        WHERE u.activo = true AND (u.perfil_id IS NULL OR p.paginas @> '["chat-en-vivo.html"]'::jsonb)
        ORDER BY nombre`, [String(LATIDO_VIGENTE_SEG)]);
    return rows.map((r) => ({ ...r, estado: r.en_linea ? r.estado : 'desconectado' }));
  } catch (e) {
    // Sin perfiles (instalación nueva): cae a quienes han abierto la bandeja
    return (await listarAgentes(sql)).map((r) => ({ ...r, estado: r.en_linea ? r.estado : 'desconectado' }));
  }
}

// ---------------- Sesiones ----------------
const COLS_ADMIN = `s.id, s.nombre, s.email, s.telefono, s.estado, s.paso, s.datos, s.agente_id, s.ticket_id, s.pagina_inicial, s.pagina_actual, s.paginas,
  s.producto_titulo, s.producto_url, s.referrer, s.atribucion, s.dispositivo, s.etiquetas, s.creado_en, s.ultimo_visitante_en, s.ultimo_mensaje_en, s.cola_desde,
  s.tomado_en, s.primera_respuesta_seg, s.cerrado_en, s.motivo_cierre, s.ultimo_leido_agente, s.transcripcion_enviada_en`;

export function huellaVisitante(req) {
  const h = req.headers || {};
  const sal = process.env.VISITOR_SALT || process.env.AUTH_SECRET || 'chat';
  const dia = new Date().toISOString().slice(0, 10);
  return createHash('sha256').update([ipCliente(req), String(h['user-agent'] || ''), dia, sal].join('|')).digest('hex').slice(0, 32);
}
function dispositivoDe(b, req) {
  const d = limpio(b.dispositivo, 12).toLowerCase();
  if (d === 'movil' || d === 'escritorio') return d;
  return /Mobi|Android|iPhone|iPad/i.test(String(req?.headers?.['user-agent'] || '')) ? 'movil' : 'escritorio';
}

export async function sesionPorToken(sql, token) {
  const t = limpio(token, 64);
  if (!/^[0-9a-f]{32}$/.test(t)) return null;
  const { rows } = await sql.query(
    `SELECT s.*, COALESCE(NULLIF(u.nombre, ''), u.email) AS agente_nombre FROM ch_sesiones s LEFT JOIN usuarios u ON u.id = s.agente_id WHERE s.token = $1`, [t]);
  return rows[0] || null;
}

// Valida los datos del formulario previo del widget. Devuelve { descartar } (robot), { error } o { datos }.
export function validarInicio(b, { ahora = Date.now() } = {}) {
  b = b || {};
  if (limpio(b.web, 200)) return { descartar: 'honeypot' };
  const t = Number(b.t);
  if (Number.isFinite(t) && t >= 0 && t < 1200) return { descartar: 'demasiado_rapido' };
  // El nombre es opcional (el chat parte directo con el asistente): se pide más adelante, al derivar o dejar el contacto.
  let nombre = limpio(b.nombre, 80);
  if (nombre && (contarEnlaces(nombre) || /[<>]/.test(nombre))) return { descartar: 'nombre_sospechoso' };
  if (nombre.length < 2) nombre = null;
  const email = b.email ? normalizarEmail(b.email) : null;
  if (b.email && !email) return { error: 'El correo no parece válido' };
  if (b.telefono && String(b.telefono).replace(/\D/g, '').length < 8) return { error: 'El teléfono no parece válido' };
  const telefono = b.telefono ? normalizarTelefono(b.telefono) : null;
  const atribucion = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'gclid']) { const v = limpio(b[k], 300); if (v) atribucion[k] = v; }
  if (['A', 'B'].includes(b.ab_variante) && TIPOS_PAGINA_AB.includes(b.ab_tipo)) { atribucion.ab_variante = b.ab_variante; atribucion.ab_tipo = b.ab_tipo; } // prueba A/B del aviso automático
  if (TIPOS_PAGINA_EVENTO.includes(b.pag_tipo)) atribucion.pag_tipo = b.pag_tipo; // tipo de página donde empezó el chat (para medir el aviso automático en todo el sitio)
  if (b.desde_aviso === 'si') atribucion.desde_aviso = 'si'; // abrió el chat haciendo clic en el aviso automático
  const ctx_tipo = TIPOS_CTX.includes(b.ctx_tipo) ? b.ctx_tipo : null; // tipo de página donde está (el saludo y la primera pregunta siguen esa línea)
  return { datos: { nombre, email, telefono, atribucion, ctx_tipo, pagina: limpio(b.pagina, 500), referrer: limpio(b.referrer, 300), producto_titulo: limpio(b.producto_titulo, 200), producto_url: limpio(b.producto_url, 500) } };
}

export async function iniciarSesion(sql, d, { huella = null, dispositivo = 'escritorio' } = {}) {
  const token = randomBytes(16).toString('hex');
  const ctx = saludoContextual(d.ctx_tipo); // si viene de una página de pantallas, baterías, cargadores… el saludo y el paso inicial siguen esa línea
  const { rows } = await sql.query(
    `INSERT INTO ch_sesiones (token, huella, nombre, email, telefono, estado, paso, datos, pagina_inicial, pagina_actual, paginas, producto_titulo, producto_url, referrer, atribucion, dispositivo)
     VALUES ($1, $2, $3, $4, $5, 'bot', $13, $14::jsonb, $6, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12) RETURNING *`,
    [token, huella, d.nombre, d.email, d.telefono, d.pagina || null, JSON.stringify(d.pagina ? [d.pagina] : []), d.producto_titulo || null, d.producto_url || null, d.referrer || null,
      Object.keys(d.atribucion || {}).length ? JSON.stringify(d.atribucion) : null, dispositivo, ctx ? ctx.paso : 'tipo', JSON.stringify(ctx ? ctx.datos : {})]);
  const s = rows[0];
  const ini = ctx || mensajeInicial(s.nombre);
  await agregarMensaje(sql, s.id, { autor: 'bot', autor_nombre: NOMBRE_ASISTENTE, texto: ini.texto, opciones: ini.opciones });
  return s;
}

// Aplica lo que decidió el asistente: guarda sus mensajes, el nuevo paso, y deriva / deja el lead / cierra. El UPDATE lleva la condición del estado
// con que se leyó la sesión: si un ejecutivo la tomó mientras tanto, no se pisa su cambio.
async function aplicarResultadoBot(sql, s, r) {
  const c = r.contacto || {};
  const email = normalizarEmail(c.email) || s.email;
  const telefono = c.telefono ? normalizarTelefono(c.telefono) : s.telefono;
  const sinAtenderCola = !!(r.datos && r.datos.desde_cola);
  const nombre = s.nombre || limpio(c.nombre, 80) || null; // si el visitante lo dio junto con su contacto
  let estado = 'bot'; let motivo = null;
  if (r.accion === 'derivar') estado = 'cola';
  else if (r.accion === 'crear_lead_y_cerrar') { estado = sinAtenderCola ? 'perdido' : 'cerrado'; motivo = sinAtenderCola ? 'sin_atender' : 'sin_ejecutivos'; }
  else if (r.accion === 'cerrar_sin_lead') { estado = sinAtenderCola ? 'perdido' : 'cerrado'; motivo = 'sin_contacto'; }
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET paso = $2, datos = $3::jsonb, email = $4, telefono = $5, estado = $6, motivo_cierre = COALESCE($7::text, motivo_cierre),
            cola_desde = CASE WHEN $6 = 'cola' AND cola_desde IS NULL THEN now() ELSE cola_desde END,
            cerrado_en = CASE WHEN $7::text IS NOT NULL THEN now() ELSE cerrado_en END, ultimo_mensaje_en = now(), nombre = $9
      WHERE id = $1 AND estado = $8 RETURNING *`,
    [s.id, r.paso, JSON.stringify(r.datos || {}), email, telefono, estado, motivo, s.estado, nombre]);
  if (!rows[0]) return (await sesionPorToken(sql, s.token)) || s; // otro proceso la cambió primero
  for (const m of r.mensajes || []) await agregarMensaje(sql, s.id, { autor: 'bot', autor_nombre: NOMBRE_ASISTENTE, texto: m.texto, opciones: m.opciones || null, imagen_url: m.imagen_url || null });
  const nueva = rows[0];
  if (r.accion === 'crear_lead_y_cerrar') await crearLeadDeChat(sql, nueva);
  return nueva;
}

// ---------------- Lead en Tickets ----------------
export async function crearLeadDeChat(sql, s, { autor = { id: null, nombre: 'Chat web' } } = {}) {
  if (s.ticket_id) return { omitido: 'ya_existe', ticketId: s.ticket_id };
  const email = normalizarEmail(s.email); const telefono = s.telefono ? normalizarTelefono(s.telefono) : null;
  if (!email && !telefono) return { omitido: 'sin_contacto' };
  const d = s.datos || {};
  const tipoEt = etiquetaTipo(d.tipo) || 'Consulta por chat';
  const producto = [d.tipo && d.tipo !== 'otra' && d.tipo !== 'postventa' ? tipoEt : null, d.modelo].filter(Boolean).join(' ') || (d.detalle ? String(d.detalle).slice(0, 80) : tipoEt);
  const { rows: ms } = await sql.query(`SELECT autor, texto, tipo FROM ch_mensajes WHERE sesion_id = $1 AND autor IN ('visitante', 'agente', 'bot') ORDER BY id`, [s.id]);
  const conv = ms.map((m) => `${m.autor === 'visitante' ? 'Cliente' : m.autor === 'agente' ? 'Ejecutivo' : 'Asistente'}: ${m.tipo === 'imagen' ? '[foto]' : String(m.texto || '').replace(/\s+/g, ' ')}`).join('\n');
  const necesidad = [tipoEt && d.tipo ? `Necesita: ${tipoEt}` : null, d.modelo ? `Modelo: ${d.modelo}` : null, d.pedido ? `Pedido: ${d.pedido}` : null, d.detalle ? `Detalle: ${d.detalle}` : null, d.foto ? 'Envió una foto (ver el chat)' : null].filter(Boolean).join('\n');
  const descripcion = [`Chat web #${s.id}${s.pagina_inicial ? ' — empezó en ' + s.pagina_inicial : ''}`, necesidad, 'Conversación:', conv].filter(Boolean).join('\n').slice(0, 3900);
  const nombre = s.nombre || '';
  const postventa = d.tipo === 'postventa' && d.pedido;
  const datos = postventa
    ? { tipo: 'postventa', origen: 'chat', asunto: `Postventa pedido ${d.pedido}${nombre ? ' — ' + nombre : ''}`, descripcion, cliente: { nombre, email, telefono }, postventa: { motivo: 'otra', numero_pedido: String(d.pedido) } }
    : { tipo: 'lead', origen: 'chat', asunto: `${producto}${nombre ? ' — ' + nombre : ''}`, descripcion, cliente: { nombre, email, telefono },
        lead: { producto_interes: producto, origen_detalle: 'chat', atribucion: { ...(s.atribucion || {}), pagina: s.pagina_inicial || undefined, referrer: s.referrer || undefined } } };
  const r = await crearTicket(sql, datos, autor);
  if (r.error) return { error: r.error };
  await sql.query('UPDATE ch_sesiones SET ticket_id = $2 WHERE id = $1 AND ticket_id IS NULL', [s.id, r.ticket.id]);
  return { creado: r.ticket.numero, ticketId: r.ticket.id };
}

// ---------------- Asistente con IA ----------------
// Mientras la conversación está con el asistente (estado "bot"), cada mensaje del visitante lo responde Gemini con lo mismo que usa el bot de WhatsApp
// (lib/chat-ia.js). Si la IA está apagada, sin clave, sin cupo o falla, se usa el flujo guiado de siempre (lib/chat-bot.js): el chat nunca queda mudo.
let cacheAjustes = { en: 0, v: null };
export function reiniciarCacheAjustes() { cacheAjustes = { en: 0, v: null }; }
const acotar = (v, min, max, def) => { const n = Number(v); return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def; };
export async function leerAjustesIA(sql, { fresco = false } = {}) {
  if (!fresco && cacheAjustes.v && Date.now() - cacheAjustes.en < 20000) return cacheAjustes.v;
  const { rows } = await sql.query(`SELECT valor FROM ch_ajustes WHERE clave = 'ia'`);
  const g = rows[0]?.valor || {};
  const v = { activa: g.activa === true, tope_diario: acotar(g.tope_diario, 0, 5000, AJUSTES_IA_DEFECTO.tope_diario), tope_por_sesion: acotar(g.tope_por_sesion, 1, 100, AJUSTES_IA_DEFECTO.tope_por_sesion) };
  cacheAjustes = { en: Date.now(), v };
  return v;
}
export async function guardarAjustesIA(sql, b, usuario) {
  const actual = await leerAjustesIA(sql, { fresco: true });
  const nuevo = {
    activa: b.activa === undefined ? actual.activa : b.activa === true,
    tope_diario: b.tope_diario === undefined ? actual.tope_diario : acotar(b.tope_diario, 0, 5000, actual.tope_diario),
    tope_por_sesion: b.tope_por_sesion === undefined ? actual.tope_por_sesion : acotar(b.tope_por_sesion, 1, 100, actual.tope_por_sesion),
  };
  await sql.query(
    `INSERT INTO ch_ajustes (clave, valor, actualizado_por, actualizado_en) VALUES ('ia', $1::jsonb, $2, now())
     ON CONFLICT (clave) DO UPDATE SET valor = $1::jsonb, actualizado_por = $2, actualizado_en = now()`, [JSON.stringify(nuevo), limpio(usuario, 120) || null]);
  reiniciarCacheAjustes();
  return { ok: true, ajustes: nuevo };
}
async function usosIA(sql, sesionId) {
  const { rows } = await sql.query(
    `SELECT (SELECT count(*) FROM ch_ia_registro WHERE NOT prueba AND creado_en > now() - interval '24 hours')::int AS dia,
            (SELECT count(*) FROM ch_ia_registro WHERE sesion_id = $1)::int AS sesion`, [sesionId || 0]);
  return rows[0];
}
// Estado del asistente para la bandeja. La bandeja lo pide en cada consulta (usa la caché de ajustes); el detalle con el uso de las últimas 24 h solo cuando se abre el panel.
export async function resumenIA(sql, ia, { completo = false } = {}) {
  const aj = await leerAjustesIA(sql, { fresco: completo });
  const r = { ...aj, disponible: !!(ia && ia.disponible()), modelo: ia && ia.modelo ? ia.modelo() : null };
  if (completo) r.usos_24h = (await usosIA(sql, 0)).dia;
  return r;
}
// Probador del panel: el equipo escribe como cliente y ve qué haría el asistente (misma IA, catálogo, reglas y revisión que en el chat real). No toca ninguna conversación.
export async function probarIA(sql, ia, b) {
  if (!ia || !ia.disponible()) return { error: 'Falta la GEMINI_API_KEY en el servidor.', status: 400 };
  const mensajes = (Array.isArray(b.mensajes) ? b.mensajes : []).slice(-16).map((m, i) => ({ id: i + 1, autor: m?.rol === 'asistente' ? 'bot' : 'visitante', texto: limpio(m?.texto, 1500), tipo: 'texto' })).filter((m) => m.texto);
  if (!mensajes.length || mensajes[mensajes.length - 1].autor !== 'visitante') return { error: 'El último mensaje de la prueba debe ser del cliente.', status: 400 };
  const ahora = b.ahora && !Number.isNaN(Date.parse(b.ahora)) ? new Date(b.ahora) : new Date();
  const hayEjecutivos = typeof b.hay_ejecutivos === 'boolean' ? b.hay_ejecutivos : (await ejecutivosDisponibles(sql)) > 0;
  try {
    const cfg = await ia.leerConfig(sql);
    const lista = await ia.ejemplos(sql).catch(() => []);
    const reciente = mensajes.filter((m) => m.autor === 'visitante').slice(-3).map((m) => m.texto).join(' ');
    // Para probar pedidos de verdad: el correo o teléfono del cliente simulado (el pedido solo se entrega si calza con el de la compra), igual que en el chat real.
    const contacto = { email: normalizarEmail(b.correo) || null, telefono: b.telefono ? normalizarTelefono(b.telefono) : null };
    const g = await generarRespuestaIA({ ia, cfg, preguntasModelo: elegirPreguntasModelo(lista, reciente), nombre: limpio(b.nombre, 80), mensajes, solicitudPrevia: b.solicitud || null, hayEjecutivos, ahora, prueba: true, limiteMs: 45000, contacto });
    await registrarIA(sql, { modelo: ia.modelo ? ia.modelo() : null, g, prueba: true });
    return { ok: true, propuesta: g.p, decision: g.decision, mostrado: g.decision.mostrar ? g.p.texto : MENSAJE_REVISION, productos: g.productos.slice(0, 10), pedidos: g.pedidos, tokens_entrada: g.tokensIn, tokens_salida: g.tokensOut, ms: g.ms,
      modelo: ia.modelo ? ia.modelo() : null, simulacion: { ahora: ahora.toISOString(), hay_ejecutivos: hayEjecutivos } };
  } catch (e) { return { error: 'La IA no pudo responder: ' + String(e?.message || e).slice(0, 300), status: 502 }; }
}
// ¿Este mensaje lo responde la IA? Necesita clave, interruptor encendido y no haber pasado los topes (por conversación y diario: protegen el gasto).
async function iaHabilitada(sql, s, ia) {
  if (!ia || !ia.disponible()) return false;
  const aj = await leerAjustesIA(sql);
  if (!aj.activa) return false;
  const u = await usosIA(sql, s.id);
  return u.sesion < aj.tope_por_sesion && u.dia < aj.tope_diario;
}
async function registrarIA(sql, { sesionId = null, modelo = null, g = null, error = null, prueba = false }) {
  try {
    const compactos = (g?.productos || []).slice(0, 8).map((p) => ({ titulo: p.titulo ?? p.title ?? null, precio: p.precio ?? null, stock: p.stock ?? null }));
    const decision = error ? 'error' : g.decision.accion === 'responder' ? 'responder' : g.decision.mostrar ? 'escalar' : 'escalar_sin_mostrar';
    await sql.query(
      `INSERT INTO ch_ia_registro (sesion_id, modelo, tokens_in, tokens_out, ms, confianza, escalar, decision, motivo, alertas, productos, etapa, error, prueba, pedidos)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14, $15::jsonb)`,
      [sesionId, modelo, g?.tokensIn ?? null, g?.tokensOut ?? null, g?.ms ?? null, g?.p?.confianza ?? null, g ? g.p.escalar === true : null, decision, limpio(g?.decision?.motivo, 500) || null,
        JSON.stringify(g?.p?.alertas || []), JSON.stringify(compactos), g?.p?.etapa || null, error ? limpio(error, 300) : null, prueba, JSON.stringify(g?.pedidos || [])]);
  } catch (e) { console.error('chat: no se pudo registrar la respuesta de la IA', e); }
}
async function cargarConversacionIA(sql, sesionId) {
  const { rows } = await sql.query(
    `SELECT id, autor, texto, tipo, adjunto_id FROM (SELECT id, autor, texto, tipo, adjunto_id FROM ch_mensajes WHERE sesion_id = $1 AND autor IN ('visitante', 'bot', 'agente') ORDER BY id DESC LIMIT $2) x ORDER BY id`,
    [sesionId, MAX_MENSAJES_IA]);
  const imagenes = new Map();
  const ids = rows.filter((m) => m.tipo === 'imagen' && m.adjunto_id).slice(-MAX_IMAGENES_IA).map((m) => m.adjunto_id);
  if (ids.length) {
    const { rows: adj } = await sql.query('SELECT id, mime, contenido FROM ch_adjuntos WHERE id = ANY($1::int[])', [ids]);
    for (const a of adj) imagenes.set(a.id, { mediaType: a.mime, base64: Buffer.from(a.contenido).toString('base64') });
  }
  return { mensajes: rows, imagenes };
}
function notaEscalamiento(g) {
  const d = g.decision;
  return [`El asistente con IA pasó esta conversación a una persona. Motivo: ${d.motivo}.`, g.p.resumen ? `Resumen: ${g.p.resumen}` : '',
    d.mostrar ? '' : `Lo que la IA quiso responder y NO se mostró al cliente: «${String(g.p.texto || '').slice(0, 900)}»`].filter(Boolean).join('\n');
}
// Lo que se le dice al visitante y a dónde va la conversación después de la decisión de la IA.
export function resultadoDesdeIA({ s, g, datos, hayEjecutivos }) {
  const { decision: d, p } = g;
  if (d.accion === 'responder') return { mensajes: [{ texto: p.texto }], paso: 'ia', datos, accion: null };
  const texto = d.mostrar ? p.texto : MENSAJE_REVISION;
  if (hayEjecutivos) return { mensajes: [{ texto }], paso: 'cola', datos, accion: 'derivar' };
  const x = derivar(s, datos, { hayEjecutivos: false }); // sin ejecutivos: pide el contacto o, si ya lo tiene, deja el lead y cierra
  return { ...x, mensajes: [{ texto }, ...x.mensajes] };
}
async function ultimoIdVisitante(sql, sesionId) {
  const { rows } = await sql.query(`SELECT COALESCE(max(id), 0)::int AS id FROM ch_mensajes WHERE sesion_id = $1 AND autor = 'visitante'`, [sesionId]);
  return rows[0].id;
}
// ¿Ya es momento de ofrecer el contacto? Sin contacto guardado, sin haberlo ofrecido antes y con la conversación avanzada: 3 mensajes del cliente, o 2 si ya recibió productos o se está despidiendo.
const CIERRE_RE = /\b(gracias|muchas gracias|chao|chau|adios|listo|perfecto|genial|ok gracias|eso era todo|nada m[aá]s)\b/i;
export function debePedirContactoSuave(s, mensajes, g) {
  if (s.email || s.telefono || (s.datos && s.datos.contacto_suave)) return false;
  const textos = (mensajes || []).filter((m) => m.autor === 'visitante' && (m.tipo === 'texto' || !m.tipo) && m.texto);
  const n = textos.length;
  const ultimo = n ? String(textos[n - 1].texto) : '';
  const conProductos = !!(g && g.productos && g.productos.length);
  return n >= 3 || (n >= 2 && (conProductos || CIERRE_RE.test(ultimo)));
}
export function textoContactoSuave(s) {
  return s && s.nombre ? 'Si quieres, déjame tu *WhatsApp* y te envío esta información completa también por ese canal 📲 (es opcional; seguimos conversando por aquí).'
    : 'Si quieres, déjame tu *nombre y WhatsApp* y te envío esta información completa también por ese canal 📲 (es opcional; seguimos conversando por aquí).';
}
async function unaVueltaIA(sql, s, ia) {
  const cfg = await ia.leerConfig(sql);
  const lista = await ia.ejemplos(sql).catch(() => []);
  const { mensajes, imagenes } = await cargarConversacionIA(sql, s.id);
  const reciente = mensajes.filter((m) => m.autor === 'visitante').slice(-3).map((m) => m.texto || '').join(' ');
  const hayEjecutivos = (await ejecutivosDisponibles(sql)) > 0;
  let g;
  try {
    g = await generarRespuestaIA({ ia, cfg, preguntasModelo: elegirPreguntasModelo(lista, reciente), nombre: s.nombre, mensajes, imagenes, solicitudPrevia: s.datos?.solicitud, hayEjecutivos,
      contacto: { email: s.email, telefono: s.telefono }, pedidosRestantes: MAX_PEDIDOS_POR_CONVERSACION - (s.pedidos_consultados || 0), pagina: { titulo: s.producto_titulo, url: s.pagina_actual } });
    // Las consultas reales a Shopify cuentan para el tope de la conversación (pedir primero el correo no cuenta: ahí no se consulta nada).
    const consultadas = (g.pedidos || []).filter((p) => !p.falta_identidad).length;
    if (consultadas) await sql.query('UPDATE ch_sesiones SET pedidos_consultados = pedidos_consultados + $2 WHERE id = $1', [s.id, consultadas]);
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 300);
    await registrarIA(sql, { sesionId: s.id, modelo: ia.modelo ? ia.modelo() : null, error: msg });
    return { fallo: msg };
  }
  await registrarIA(sql, { sesionId: s.id, modelo: ia.modelo ? ia.modelo() : null, g });
  if (g.decision.accion === 'escalar') await agregarMensaje(sql, s.id, { autor: 'nota', autor_nombre: NOMBRE_ASISTENTE, texto: notaEscalamiento(g) });
  const r = resultadoDesdeIA({ s, g, datos: datosDesdeIA(s.datos, g.p), hayEjecutivos });
  // Hacia el final de la conversación (ya hubo un intercambio sustancial) se ofrece, una sola vez, mandar la información completa también por WhatsApp. Es opcional.
  if (!r.accion && r.paso === 'ia' && debePedirContactoSuave(s, mensajes, g)) {
    r.mensajes.push({ texto: textoContactoSuave(s) });
    r.datos = { ...r.datos, contacto_suave: 'pedido' };
  }
  return { r };
}
// Responde con la IA. Un candado por conversación evita dos respuestas a la vez; si el visitante escribió otra cosa mientras la IA pensaba, se responde de nuevo (máx. 2 vueltas).
export async function atenderConIA(sql, s0, ia) {
  const lock = await sql.query(`UPDATE ch_sesiones SET ia_ocupada_hasta = now() + interval '45 seconds' WHERE id = $1 AND (ia_ocupada_hasta IS NULL OR ia_ocupada_hasta < now()) RETURNING id`, [s0.id]);
  if (!lock.rows[0]) return { sesion: s0, omitido: true };
  let s = s0;
  try {
    for (let vuelta = 0; vuelta < 2; vuelta++) {
      const base = await ultimoIdVisitante(sql, s.id);
      const v = await unaVueltaIA(sql, s, ia);
      if (v.fallo) return { sesion: s, fallo: v.fallo, primera: vuelta === 0 };
      s = await aplicarResultadoBot(sql, s, v.r);
      if (s.estado !== 'bot' || (await ultimoIdVisitante(sql, s.id)) <= base) break;
    }
    return { sesion: s };
  } finally { await sql.query('UPDATE ch_sesiones SET ia_ocupada_hasta = NULL WHERE id = $1', [s0.id]); }
}
// ---------------- Estado de un pedido (flujo determinista, antes de la IA y del flujo guiado) ----------------
// Cuando el cliente escribe un número de pedido, el SERVIDOR pide el correo o WhatsApp de la compra, consulta Shopify (ia.consultarPedido) y responde con el seguimiento tal como viene.
// No depende del modelo (en producción respondió «revisaremos internamente» sin pedir el correo) y funciona aunque la IA esté apagada. Reglas: lib/chat-pedidos.js.
async function responderYSeguir(sql, s, mensajes, datos, paso = s.paso) {
  for (const m of mensajes) await agregarMensaje(sql, s.id, { autor: 'bot', autor_nombre: NOMBRE_ASISTENTE, texto: m.texto, opciones: m.opciones || null });
  const { rows } = await sql.query(`UPDATE ch_sesiones SET datos = $2::jsonb, paso = $3, ultimo_mensaje_en = now() WHERE id = $1 AND estado = 'bot' RETURNING *`, [s.id, JSON.stringify(datos), paso]);
  return rows[0] || s;
}
async function atenderPedido(sql, s, ia, { texto, hayEj }) {
  if (!ia || typeof ia.consultarPedido !== 'function' || !texto) return null;
  if (s.estado !== 'bot' || ['contacto', 'fin', 'cola'].includes(s.paso)) return null;
  const d0 = s.datos || {};
  const nuevo = detectarNumeroPedido(texto, { soloDigitos: s.paso === 'pedido' });
  const c = extraerContacto(texto);
  const pendiente = nuevo || (c.email || c.telefono ? d0.pedido_pendiente : null); // sin número nuevo, solo sigue si el cliente acaba de dar su correo o teléfono
  if (!pendiente) return null;
  const { rows: ms } = await sql.query(`SELECT texto FROM ch_mensajes WHERE sesion_id = $1 AND autor = 'visitante' AND tipo = 'texto' ORDER BY id`, [s.id]);
  const identidad = identidadDeConversacion({ email: s.email, telefono: s.telefono, mensajesVisitante: ms.map((m) => m.texto) });
  const datos = { ...d0, pedido_pendiente: pendiente, pedido: pendiente, tipo: d0.tipo || 'postventa', etapa: d0.etapa || 'posventa' };
  const derivarCon = async (mensaje, datosFinal = datos) => { const r = derivar({ ...s, datos: datosFinal }, datosFinal, { hayEjecutivos: hayEj }); r.mensajes.unshift({ texto: mensaje }); return await aplicarResultadoBot(sql, s, r); };
  const nota = (t) => agregarMensaje(sql, s.id, { autor: 'nota', autor_nombre: NOMBRE_ASISTENTE, texto: t });

  if (!hayIdentidad(identidad)) return await responderYSeguir(sql, s, [{ texto: textoPedirIdentidad(pendiente) }], datos);
  if ((s.pedidos_consultados || 0) >= MAX_PEDIDOS_POR_CONVERSACION) { await nota(`Consulta de pedido N° ${pendiente}: no se consultó (tope de consultas de la conversación). Se pasó a una persona.`); return await derivarCon(textoTopePedidos()); }

  const out = await ia.consultarPedido(pendiente, identidad);
  await sql.query('UPDATE ch_sesiones SET pedidos_consultados = pedidos_consultados + 1 WHERE id = $1', [s.id]);
  if (out.no_disponible) { await nota(`Consulta de pedido N° ${pendiente}: Shopify no respondió. Se pasó a una persona.`); return await derivarCon(textoNoDisponible(pendiente)); }
  if (!out.verificado) {
    const fallos = (d0.pedido_fallos || 0) + 1;
    await nota(`Consulta de pedido N° ${pendiente}: NO se pudo validar con el correo o teléfono que dio el cliente (intento ${fallos}). No se entregó ningún dato.`);
    if (fallos >= 2) return await derivarCon(textoNoValidadoDerivar(pendiente), { ...datos, pedido_fallos: fallos });
    return await responderYSeguir(sql, s, [{ texto: textoNoValidado(pendiente) }], { ...datos, pedido_fallos: fallos });
  }
  const hecho = { ...datos, pedido_pendiente: null, pedido_fallos: 0 };
  if (out.envios && out.envios.length) {
    await nota(`Consulta de pedido N° ${pendiente}: validado y con número de seguimiento. Se le entregó el courier y el enlace.`);
    const mensajes = [{ texto: textoSeguimiento(out) }];
    const paso = s.paso === 'pedido' ? 'tipo' : s.paso; // terminó el paso «pedido» del flujo guiado: vuelve a las opciones
    if (s.paso === 'pedido') mensajes.push({ texto: 'Si necesitas algo más, elige una opción.', opciones: TIPOS.map((t) => ({ id: t.id, etiqueta: t.etiqueta })) });
    return await responderYSeguir(sql, s, mensajes, hecho, paso);
  }
  await nota(`Consulta de pedido N° ${pendiente}: validado, pero sin número de seguimiento visible${out.cancelado ? ' (figura cancelado)' : ''}. Se pasó a una persona.`);
  return await derivarCon(out.cancelado || !out.tiene_seguimiento && out.pago && out.pago !== 'pagado' ? textoRevisarPedido(pendiente) : textoSinSeguimiento(pendiente), hecho);
}

// Un mensaje (o foto) del visitante mientras habla con el asistente: IA si corresponde, flujo guiado si no.
async function responderVisitante(sql, s, ia, { texto = '', opcion = '', imagen = false }) {
  if (s.estado !== 'bot') return s;
  if (texto) { // si dejó un teléfono o correo escribiendo, se guarda para el lead
    const c = extraerContacto(texto);
    if ((c.email && !s.email) || (c.telefono && !s.telefono)) {
      const { rows } = await sql.query('UPDATE ch_sesiones SET email = COALESCE(email, $2), telefono = COALESCE(telefono, $3) WHERE id = $1 RETURNING email, telefono', [s.id, c.email, c.telefono]);
      if (rows[0]) s = { ...s, email: rows[0].email, telefono: rows[0].telefono };
    }
  }
  const hayEj = (await ejecutivosDisponibles(sql)) > 0;
  // Dejó su contacto después de que se le ofreció mandar la información por WhatsApp: se anota (con su nombre si lo dio), cuenta como lead y la conversación sigue.
  const cDado = texto ? extraerContacto(texto) : {};
  if (s.datos && s.datos.contacto_suave === 'pedido' && (cDado.email || cDado.telefono) && (s.email || s.telefono)) {
    const nombre = s.nombre || extraerNombre(texto) || null;
    const datos = { ...s.datos, contacto_suave: 'ok', tipo: s.datos.tipo || 'otra' }; // con «tipo» el chat queda como lead al terminar aunque nadie lo atienda
    const { rows } = await sql.query(`UPDATE ch_sesiones SET nombre = COALESCE(nombre, $2), datos = $3::jsonb WHERE id = $1 AND estado = 'bot' RETURNING *`, [s.id, nombre, JSON.stringify(datos)]);
    if (rows[0]) {
      s = { ...s, ...rows[0] };
      const n = primerNombre(s.nombre);
      await agregarMensaje(sql, s.id, { autor: 'bot', autor_nombre: NOMBRE_ASISTENTE, texto: `Gracias${n ? ', ' + n : ''} 🙌 Dejo tus datos anotados para que un ejecutivo te escriba con la información completa por ${s.telefono ? 'WhatsApp' : 'correo'}. ¿Hay algo más en lo que te pueda ayudar?` });
      return s;
    }
  }
  const pideEj = opcion === 'ejecutivo' || (!opcion && pideEjecutivo(texto)); // pedir una persona se resuelve sin gastar IA
  if (!pideEj) { const conPedido = await atenderPedido(sql, s, ia, { texto, hayEj }); if (conPedido) return conPedido; } // estado de un pedido: lo resuelve el servidor, no el modelo
  const usarIA = s.paso !== 'contacto' && s.paso !== 'fin' && !pideEj && await iaHabilitada(sql, s, ia);
  let notaFallo = null;
  if (usarIA) {
    const v = await atenderConIA(sql, s, ia);
    if (!v.fallo) return v.sesion;
    if (!v.primera) return v.sesion;
    s = v.sesion; notaFallo = v.fallo;
  }
  let r;
  if (!pideEj && s.paso === 'ia') { // venía conversando con la IA y ya no puede (apagada, sin cupo o con error): pasa a una persona en vez de quedarse muda
    if (notaFallo) await agregarMensaje(sql, s.id, { autor: 'nota', autor_nombre: NOMBRE_ASISTENTE, texto: `La IA no pudo responder (${notaFallo}). Se pasó la conversación a una persona.` });
    r = derivar(s, s.datos, { hayEjecutivos: hayEj });
  } else r = siguientePaso(s, { texto: opcion ? '' : texto, opcion: opcion || null, imagen }, { hayEjecutivos: hayEj });
  if (r.mensajes.length || r.accion || r.paso !== s.paso) s = await aplicarResultadoBot(sql, s, r);
  return s;
}

// ---------------- Lado visitante ----------------
async function estadoPublico(sql, s, desde = 0) {
  const { rows } = await sql.query(
    `SELECT id, autor, autor_nombre, texto, tipo, opciones, adjunto_id, imagen_url, creado_en FROM ch_mensajes WHERE sesion_id = $1 AND id > $2 AND autor <> 'nota' ORDER BY id LIMIT 100`,
    [s.id, Number(desde) || 0]);
  const cerrado = CERRADOS.includes(s.estado);
  return {
    ok: true, estado: s.estado, paso: s.paso, cerrado, mensajes: rows.map(mensajePublico), ultimo_id: rows.length ? rows[rows.length - 1].id : Number(desde) || 0,
    agente: s.estado === 'activo' && s.agente_nombre ? { nombre: nombreCorto(s.agente_nombre) } : null,
  };
}

// Si el chat lleva demasiado en cola sin que nadie lo tome, el propio sondeo del visitante hace de reloj: se pide el contacto o se deja el lead.
async function revisarCola(sql, s) {
  if (s.estado !== 'cola' || !s.cola_desde) return s;
  if ((Date.now() - new Date(s.cola_desde).getTime()) / 1000 < COLA_MAX_SEG) return s;
  return aplicarResultadoBot(sql, s, sinAtender(s));
}

// Actualiza la página actual, el producto que mira y las últimas 5 páginas visitadas. Usa los parámetros $2 (página), $3 (título) y $4 (enlace del producto).
function actualizarPaginaSql() { return `pagina_actual = COALESCE(NULLIF($2::text, ''), pagina_actual), producto_titulo = COALESCE(NULLIF($3::text, ''), producto_titulo), producto_url = COALESCE(NULLIF($4::text, ''), producto_url),
  paginas = CASE WHEN NULLIF($2::text, '') IS NOT NULL AND NOT (paginas ? $2::text) THEN (CASE WHEN jsonb_array_length(paginas) >= 5 THEN paginas - 0 ELSE paginas END) || to_jsonb($2::text) ELSE paginas END`; }

// Un chat solo se vuelve lead si la persona alcanzó a contar qué necesita (no si solo abrió la ventana y se fue).
function tieneNecesidad(s) { return !!(s && s.datos && s.datos.tipo); }

// ---------------- Prueba A/B del aviso automático (widget) ----------------
export const TIPOS_PAGINA_AB = ['bateria'];
// El aviso automático se mide en todas las páginas con aviso; solo las de baterías participan de la prueba A/B (en el resto la variante es «-»).
export const TIPOS_PAGINA_EVENTO = ['cargador', 'bateria', 'pantalla', 'servicio', 'repuesto', 'producto', 'general'];
const EVENTOS_AB = ['visita', 'visto', 'clic'];
// El widget avisa qué vio cada visitante: entró a una página de baterías (visita), le salió el aviso (visto) o lo abrió (clic). Se guarda como máximo una vez por visitante, día y evento.
export async function accionEvento(sql, b) {
  const visitante = limpio(b.visitante, 40);
  if (!/^[0-9a-f]{12,40}$/.test(visitante) || !['A', 'B', '-'].includes(b.variante) || !TIPOS_PAGINA_EVENTO.includes(b.tipo_pagina) || !EVENTOS_AB.includes(b.evento)) return { ok: true, ignorado: true };
  if (b.variante !== '-' && !TIPOS_PAGINA_AB.includes(b.tipo_pagina)) return { ok: true, ignorado: true }; // A/B solo en baterías
  if (b.humano !== '1') return { ok: true, ignorado: true }; // sin señal de una persona (robots, o un widget antiguo en caché): no se cuenta
  await sql.query(`INSERT INTO ch_disparador_eventos (visitante, variante, tipo_pagina, evento, pagina, verificado) VALUES ($1, $2, $3, $4, $5, true) ON CONFLICT (visitante, dia, tipo_pagina, evento) DO UPDATE SET verificado = true`,
    [visitante, b.variante, b.tipo_pagina, b.evento, limpio(b.pagina, 300) || null]);
  return { ok: true };
}
// Compara dos proporciones (x1 de n1 contra x2 de n2) con la prueba z de dos colas. concluyente = p < 0,05 y al menos 30 visitantes por lado.
export function compararProporciones(x1, n1, x2, n2) {
  if (!(n1 > 0) || !(n2 > 0)) return { p1: null, p2: null, p: null, concluyente: false };
  const p1 = x1 / n1, p2 = x2 / n2, pp = (x1 + x2) / (n1 + n2), ee = Math.sqrt(pp * (1 - pp) * (1 / n1 + 1 / n2));
  if (!ee) return { p1, p2, p: null, concluyente: false };
  const z = (p1 - p2) / ee;
  const cdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2); const q = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - q : q; };
  const p = 2 * (1 - cdf(Math.abs(z)));
  return { p1, p2, z, p, concluyente: p < 0.05 && n1 >= 30 && n2 >= 30 };
}
export async function resultadosAB(sql, d1, d2) {
  const ev = await sql.query(`SELECT variante, count(DISTINCT visitante) FILTER (WHERE evento = 'visita')::int AS visitantes, count(DISTINCT visitante) FILTER (WHERE evento = 'visto')::int AS avisos,
      count(DISTINCT visitante) FILTER (WHERE evento = 'clic')::int AS clics
    FROM ch_disparador_eventos WHERE tipo_pagina = 'bateria' AND dia >= $1::date AND dia <= $2::date GROUP BY variante`, [d1, d2]);
  const ch = await sql.query(`SELECT s.atribucion->>'ab_variante' AS variante, count(*)::int AS chats,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor = 'visitante'))::int AS con_mensaje,
      count(*) FILTER (WHERE s.ticket_id IS NOT NULL OR s.email IS NOT NULL OR s.telefono IS NOT NULL)::int AS con_contacto
    FROM ch_sesiones s WHERE s.atribucion->>'ab_tipo' = 'bateria' AND s.creado_en >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago' AND s.creado_en < (($2::date) + 1)::timestamp AT TIME ZONE 'America/Santiago'
    GROUP BY 1`, [d1, d2]);
  const por = (rows, v) => rows.find((r) => r.variante === v) || {};
  const filas = ['A', 'B'].map((v) => ({ variante: v, segundos: v === 'A' ? 10 : 5, visitantes: por(ev.rows, v).visitantes || 0, avisos: por(ev.rows, v).avisos || 0, clics: por(ev.rows, v).clics || 0,
    chats: por(ch.rows, v).chats || 0, con_mensaje: por(ch.rows, v).con_mensaje || 0, con_contacto: por(ch.rows, v).con_contacto || 0 }));
  return { filas, comparacion: compararProporciones(filas[1].con_mensaje, filas[1].visitantes, filas[0].con_mensaje, filas[0].visitantes) };
}

// Aviso automático por tipo de página (todas las variantes juntas): personas que entraron, a las que les salió el aviso, que lo abrieron y chats que empezaron ahí (y cuántos desde el aviso).
export async function resultadosAvisoPorPagina(sql, d1, d2) {
  const ev = await sql.query(`SELECT tipo_pagina AS tipo, count(DISTINCT visitante) FILTER (WHERE evento = 'visita')::int AS visitantes, count(DISTINCT visitante) FILTER (WHERE evento = 'visto')::int AS avisos,
      count(DISTINCT visitante) FILTER (WHERE evento = 'clic')::int AS clics
    FROM ch_disparador_eventos WHERE verificado AND dia >= $1::date AND dia <= $2::date GROUP BY 1`, [d1, d2]);
  const ch = await sql.query(`SELECT COALESCE(s.atribucion->>'pag_tipo', s.atribucion->>'ab_tipo') AS tipo, count(*)::int AS chats, count(*) FILTER (WHERE s.atribucion->>'desde_aviso' = 'si')::int AS chats_aviso
    FROM ch_sesiones s WHERE COALESCE(s.atribucion->>'pag_tipo', s.atribucion->>'ab_tipo') IS NOT NULL
      AND s.creado_en >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago' AND s.creado_en < (($2::date) + 1)::timestamp AT TIME ZONE 'America/Santiago' GROUP BY 1`, [d1, d2]);
  return TIPOS_PAGINA_EVENTO.map((t) => { const e = ev.rows.find((r) => r.tipo === t) || {}, c = ch.rows.find((r) => r.tipo === t) || {};
    return { tipo: t, visitantes: e.visitantes || 0, avisos: e.avisos || 0, clics: e.clics || 0, chats: c.chats || 0, chats_aviso: c.chats_aviso || 0 }; })
    .filter((f) => f.visitantes || f.avisos || f.clics || f.chats);
}

export async function accionIniciar(sql, b, req) {
  const existente = b.token ? await sesionPorToken(sql, b.token) : null;
  if (existente && ABIERTOS.includes(existente.estado)) return { ...(await estadoPublico(sql, existente, 0)), token: existente.token, reanudada: true };
  const v = validarInicio(b);
  if (v.descartar) return { ok: true, descartado: true };
  if (v.error) return { error: v.error, status: 400 };
  const s = await iniciarSesion(sql, v.datos, { huella: huellaVisitante(req), dispositivo: dispositivoDe(b, req) });
  return { ...(await estadoPublico(sql, s, 0)), token: s.token, ejecutivos_en_linea: (await ejecutivosDisponibles(sql)) > 0 };
}

// Aviso por correo al equipo: el chat lleva AVISO_COLA_SEG en la cola y nadie lo tomó. Una sola vez por conversación (se reclama con un UPDATE condicional, así dos consultas
// del visitante a la vez no mandan dos correos). El sondeo del visitante hace de reloj; si el correo falla, el chat sigue igual.
async function avisarSiNadieTomo(sql, s, avisos) {
  if (!avisos || !avisos.sinTomar || s.estado !== 'cola' || !s.cola_desde) return;
  const espera = (Date.now() - new Date(s.cola_desde).getTime()) / 1000;
  if (espera < AVISO_COLA_SEG || espera >= COLA_MAX_SEG) return; // pasado el tope, el chat ya pasa a "dejar contacto" y el aviso llegaría tarde
  const { rows } = await sql.query(`UPDATE ch_sesiones SET avisado_cola_en = now() WHERE id = $1 AND estado = 'cola' AND avisado_cola_en IS NULL RETURNING *`, [s.id]);
  if (!rows[0]) return;
  try { await avisos.sinTomar(sql, rows[0]); } catch (e) { console.error('chat: no se pudo avisar que nadie tomó el chat', e); }
}

export async function accionLeer(sql, b, avisos = null) {
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET ultimo_visitante_en = now(), ${actualizarPaginaSql()} WHERE token = $1 RETURNING id`,
    [limpio(b.token, 64), limpio(b.pagina, 500), limpio(b.producto_titulo, 200), limpio(b.producto_url, 500)]);
  if (!rows[0]) return { error: 'Sesión no encontrada', status: 404 };
  let s = await sesionPorToken(sql, b.token);
  await avisarSiNadieTomo(sql, s, avisos);
  s = await revisarCola(sql, s);
  const out = await estadoPublico(sql, s, b.desde);
  if (s.estado === 'activo' && !out.agente) out.agente = { nombre: 'Ejecutivo' };
  return out;
}

export async function accionEnviar(sql, b, req, ia = null) {
  let s = await sesionPorToken(sql, b.token);
  if (!s) return { error: 'Sesión no encontrada', status: 404 };
  if (CERRADOS.includes(s.estado)) return { ...(await estadoPublico(sql, s, b.desde)), cerrado: true };
  const { rows: cuenta } = await sql.query(`SELECT count(*)::int AS n FROM ch_mensajes WHERE sesion_id = $1 AND autor = 'visitante'`, [s.id]);
  if (cuenta[0].n >= MAX_MENSAJES_VISITANTE) return { error: 'Llegaste al máximo de mensajes de esta conversación. Escríbenos por WhatsApp para seguir.', status: 429 };
  // Un botón del asistente (tipo de producto o "hablar con un ejecutivo") llega como `opcion`; lo demás es texto escrito.
  const opcionPedida = limpio(b.opcion, 30);
  const etiquetaOpcion = opcionPedida === 'ejecutivo' ? 'Quiero hablar con un ejecutivo' : etiquetaTipo(opcionPedida);
  const opcion = etiquetaOpcion ? opcionPedida : '';
  const texto = opcion ? etiquetaOpcion : limpio(String(b.texto ?? '').replace(/\r/g, ''), MAX_MENSAJE);
  if (!texto) return { error: 'Escribe un mensaje', status: 400 };
  if (contarEnlaces(texto) > 3) return { error: 'Tu mensaje tiene demasiados enlaces', status: 400 };
  await agregarMensaje(sql, s.id, { autor: 'visitante', autor_nombre: s.nombre, texto });
  await sql.query(`UPDATE ch_sesiones SET ultimo_visitante_en = now(), ${actualizarPaginaSql()} WHERE id = $1`, [s.id, limpio(b.pagina, 500), limpio(b.producto_titulo, 200), limpio(b.producto_url, 500)]);
  s = await responderVisitante(sql, s, ia, { texto: opcion ? '' : texto, opcion, imagen: false });
  const fresca = (await sesionPorToken(sql, s.token)) || s;
  return await estadoPublico(sql, fresca, b.desde);
}

// Tipo real de la imagen por sus primeros bytes (no se confía en lo que diga el navegador).
export function tipoImagen(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
async function guardarAdjunto(sql, sesionId, { nombre, datos }, autor) {
  const b64 = String(datos || '').replace(/^data:[^,]*,/, '');
  if (!b64) return { error: 'Falta la imagen', status: 400 };
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return { error: 'La imagen está vacía', status: 400 };
  if (buf.length > MAX_ADJUNTO_BYTES) return { error: 'La imagen pesa más de 3 MB', status: 413 };
  const mime = tipoImagen(buf);
  if (!mime) return { error: 'Solo se pueden enviar fotos (JPG, PNG, WebP o GIF)', status: 400 };
  const n = limpio(String(nombre || 'foto').replace(/[\\/"]/g, '_'), 120) || 'foto';
  const { rows } = await sql.query('INSERT INTO ch_adjuntos (sesion_id, nombre, mime, bytes, contenido, autor) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [sesionId, n, mime, buf.length, buf, autor]);
  return { id: rows[0].id, nombre: n };
}

export async function accionAdjuntoVisitante(sql, b, ia = null) {
  let s = await sesionPorToken(sql, b.token);
  if (!s) return { error: 'Sesión no encontrada', status: 404 };
  if (CERRADOS.includes(s.estado)) return { ...(await estadoPublico(sql, s, b.desde)), cerrado: true };
  const { rows } = await sql.query('SELECT count(*)::int AS n FROM ch_adjuntos WHERE sesion_id = $1', [s.id]);
  if (rows[0].n >= MAX_ADJUNTOS_SESION) return { error: 'Ya enviaste varias fotos. Si necesitas mandar más, escríbenos por WhatsApp.', status: 429 };
  const a = await guardarAdjunto(sql, s.id, b, 'visitante');
  if (a.error) return a;
  await agregarMensaje(sql, s.id, { autor: 'visitante', autor_nombre: s.nombre, texto: a.nombre, tipo: 'imagen', adjunto_id: a.id });
  await sql.query('UPDATE ch_sesiones SET ultimo_visitante_en = now() WHERE id = $1', [s.id]);
  s = await responderVisitante(sql, s, ia, { texto: '', imagen: true });
  return await estadoPublico(sql, (await sesionPorToken(sql, s.token)) || s, b.desde);
}

// El visitante cierra el chat. Si ya había dejado su contacto y nadie lo atendió, igual queda el lead.
export async function accionCerrarVisitante(sql, b) {
  const s = await sesionPorToken(sql, b.token);
  if (!s) return { error: 'Sesión no encontrada', status: 404 };
  if (!CERRADOS.includes(s.estado)) {
    const { rows } = await sql.query(
      `UPDATE ch_sesiones SET estado = $2, motivo_cierre = 'visitante', cerrado_en = now() WHERE id = $1 AND estado = $3 RETURNING *`,
      [s.id, s.estado === 'cola' ? 'perdido' : 'cerrado', s.estado]);
    if (rows[0] && s.estado !== 'activo' && tieneNecesidad(rows[0])) await crearLeadDeChat(sql, rows[0]);
  }
  return { ok: true, cerrado: true };
}

// ---------------- La conversación por correo (transcripción) ----------------
// Se manda al correo que dejó el cliente, nunca a otro. Sin las notas internas del equipo (lib/correo-chat.js solo arma con lo que dijeron cliente, asistente y ejecutivo).
// El UPDATE condicional impide enviarla dos veces seguidas; si el envío falla se libera para poder reintentar.
export function correoEnmascarado(e) { const [u, d] = String(e).split('@'); return `${u.slice(0, 2)}***@${d}`; }
export async function enviarTranscripcion(sql, sesionId, avisos) {
  if (!avisos || !avisos.transcripcion) return { error: 'El envío de correos no está disponible.', status: 503 };
  const { rows: [s] } = await sql.query('SELECT * FROM ch_sesiones WHERE id = $1', [sesionId]);
  if (!s) return { error: 'Chat no encontrado', status: 404 };
  const para = normalizarEmail(s.email);
  if (!para) return { error: 'El cliente no dejó un correo.', status: 400 };
  const { rows: mensajes } = await sql.query(`SELECT autor, autor_nombre, texto, tipo, creado_en FROM ch_mensajes WHERE sesion_id = $1 AND autor IN ('visitante', 'bot', 'agente') ORDER BY id`, [s.id]);
  if (!mensajes.some((m) => m.autor === 'visitante')) return { error: 'La conversación aún no tiene mensajes del cliente.', status: 400 };
  const claim = await sql.query(
    `UPDATE ch_sesiones SET transcripcion_enviada_en = now() WHERE id = $1 AND (transcripcion_enviada_en IS NULL OR transcripcion_enviada_en < now() - ($2 || ' minutes')::interval) RETURNING id`, [s.id, String(TRANSCRIPCION_REPETIR_MIN)]);
  if (!claim.rows[0]) return { error: 'La conversación ya se envió hace poco.', status: 429, yaEnviada: true };
  let r;
  try { r = await avisos.transcripcion(sql, { sesion: s, mensajes, para }); } catch (e) { r = { enviado: false, motivo: String(e?.message || e) }; }
  if (!r || !r.enviado) {
    await sql.query('UPDATE ch_sesiones SET transcripcion_enviada_en = NULL WHERE id = $1', [s.id]);
    return { error: 'No se pudo enviar el correo. Intenta de nuevo en un momento.', status: 502, detalle: String(r?.motivo || '').slice(0, 200) };
  }
  return { ok: true, enviado: true, para: correoEnmascarado(para) };
}
// El visitante la pide desde el widget cuando el chat terminó (solo si dejó su correo).
export async function accionTranscripcion(sql, b, avisos) {
  const s = await sesionPorToken(sql, b.token);
  if (!s) return { error: 'Sesión no encontrada', status: 404 };
  if (!CERRADOS.includes(s.estado)) return { error: 'Primero termina el chat para recibir la conversación.', status: 400 };
  return await enviarTranscripcion(sql, s.id, avisos);
}

// Adjunto visto desde el widget: solo con el token de la sesión a la que pertenece.
async function servirAdjunto(sql, res, adjuntoId, sesionId) {
  const { rows } = await sql.query('SELECT nombre, mime, contenido FROM ch_adjuntos WHERE id = $1' + (sesionId ? ' AND sesion_id = $2' : ''), sesionId ? [adjuntoId, sesionId] : [adjuntoId]);
  const a = rows[0];
  if (!a) return res.status(404).json({ error: 'Adjunto no encontrado' });
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.nombre)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.status(200).send(a.contenido);
}

// ---------------- Cierre por inactividad ----------------
let ultimoBarrido = 0;
export async function cerrarInactivas(sql, { forzar = false } = {}) {
  if (!forzar && Date.now() - ultimoBarrido < 30000) return 0;
  ultimoBarrido = Date.now();
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET estado = CASE WHEN estado = 'cola' THEN 'perdido' ELSE 'cerrado' END, motivo_cierre = 'inactivo', cerrado_en = now()
      WHERE (estado IN ('bot', 'cola') AND ultimo_visitante_en < now() - ($1 || ' minutes')::interval)
         OR (estado = 'activo' AND ultimo_visitante_en < now() - ($2 || ' minutes')::interval)
      RETURNING *`, [String(INACTIVO_BOT_MIN), String(INACTIVO_ACTIVO_MIN)]);
  // Quien alcanzó a dejar su contacto y nadie atendió, no se pierde: queda como lead.
  for (const s of rows) if (!s.agente_id && (s.email || s.telefono) && tieneNecesidad(s)) { try { await crearLeadDeChat(sql, s); } catch (e) { console.error('chat lead inactivo', e); } }
  return rows.length;
}

// ---------------- Lado ejecutivo ----------------
export async function tomarChat(sql, id, agente) {
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET estado = 'activo', agente_id = $2, tomado_en = COALESCE(tomado_en, now()) WHERE id = $1 AND (estado IN ('bot', 'cola') OR (estado = 'activo' AND agente_id = $2)) RETURNING *, (SELECT estado FROM ch_sesiones WHERE id = $1) AS estado_previo`,
    [id, agente.id]);
  if (!rows[0]) {
    const { rows: x } = await sql.query('SELECT estado, agente_id FROM ch_sesiones WHERE id = $1', [id]);
    if (!x[0]) return { error: 'Chat no encontrado', status: 404 };
    if (x[0].estado === 'activo') return { error: 'Otro ejecutivo ya tomó este chat', status: 409 };
    return { error: 'Este chat ya terminó', status: 409 };
  }
  // Al tomarlo ve todo lo que ya se habló con el asistente: desde ahí solo cuentan como "sin leer" los mensajes nuevos.
  await sql.query('UPDATE ch_sesiones SET ultimo_leido_agente = GREATEST(ultimo_leido_agente, COALESCE((SELECT max(id) FROM ch_mensajes WHERE sesion_id = $1), 0)) WHERE id = $1', [id]);
  if (rows[0].estado_previo !== 'activo') await agregarMensaje(sql, id, { autor: 'sistema', usuario_id: agente.id, autor_nombre: agente.nombre, texto: `${nombreCorto(agente.nombre)} se unió al chat` });
  return { ok: true };
}

export async function responderChat(sql, id, texto, agente) {
  const t = limpio(String(texto ?? '').replace(/\r/g, ''), MAX_MENSAJE * 2);
  if (!t) return { error: 'Escribe un mensaje', status: 400 };
  const { rows } = await sql.query('SELECT estado, agente_id, cola_desde, creado_en, primera_respuesta_seg FROM ch_sesiones WHERE id = $1', [id]);
  const s = rows[0];
  if (!s) return { error: 'Chat no encontrado', status: 404 };
  if (s.estado !== 'activo') return { error: CERRADOS.includes(s.estado) ? 'Este chat ya terminó' : 'Toma el chat antes de responder', status: 409 };
  if (s.agente_id !== agente.id) return { error: 'Este chat lo atiende otro ejecutivo', status: 403 };
  const m = await agregarMensaje(sql, id, { autor: 'agente', usuario_id: agente.id, autor_nombre: agente.nombre, texto: t });
  await sql.query('UPDATE ch_sesiones SET ultimo_leido_agente = GREATEST(ultimo_leido_agente, $2) WHERE id = $1', [id, m.id]); // si respondió, leyó todo lo anterior
  if (s.primera_respuesta_seg == null) {
    await sql.query(`UPDATE ch_sesiones SET primera_respuesta_seg = GREATEST(0, extract(epoch FROM (now() - COALESCE(cola_desde, creado_en)))::int) WHERE id = $1 AND primera_respuesta_seg IS NULL`, [id]);
  }
  return { ok: true, mensaje: m };
}

export async function notaInterna(sql, id, texto, agente) {
  const t = limpio(texto, 2000);
  if (!t) return { error: 'Escribe la nota', status: 400 };
  const { rows } = await sql.query('SELECT 1 FROM ch_sesiones WHERE id = $1', [id]);
  if (!rows[0]) return { error: 'Chat no encontrado', status: 404 };
  await agregarMensaje(sql, id, { autor: 'nota', usuario_id: agente.id, autor_nombre: agente.nombre, texto: t });
  return { ok: true };
}

export async function transferirChat(sql, id, agenteDestino, agente) {
  const { rows } = await sql.query(`SELECT estado, agente_id FROM ch_sesiones WHERE id = $1`, [id]);
  const s = rows[0];
  if (!s) return { error: 'Chat no encontrado', status: 404 };
  if (s.estado !== 'activo') return { error: 'Solo se puede transferir un chat en atención', status: 409 };
  if (s.agente_id !== agente.id) return { error: 'Este chat lo atiende otro ejecutivo', status: 403 };
  const { rows: u } = await sql.query(`SELECT id, COALESCE(NULLIF(nombre, ''), email) AS nombre FROM usuarios WHERE id = $1 AND activo = true`, [agenteDestino]);
  if (!u[0]) return { error: 'Ejecutivo no válido', status: 400 };
  if (u[0].id === agente.id) return { error: 'El chat ya es tuyo', status: 400 };
  await sql.query('UPDATE ch_sesiones SET agente_id = $2 WHERE id = $1', [id, u[0].id]);
  await agregarMensaje(sql, id, { autor: 'nota', usuario_id: agente.id, autor_nombre: agente.nombre, texto: `Transferido de ${agente.nombre} a ${u[0].nombre}` });
  await agregarMensaje(sql, id, { autor: 'sistema', usuario_id: u[0].id, autor_nombre: u[0].nombre, texto: `${nombreCorto(u[0].nombre)} se unió al chat` });
  return { ok: true };
}

export async function cerrarChat(sql, id, agente, { crearTicketSiHayContacto = false } = {}) {
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET estado = 'cerrado', motivo_cierre = 'ejecutivo', cerrado_en = now() WHERE id = $1 AND estado IN ('bot', 'cola', 'activo') RETURNING *`, [id]);
  if (!rows[0]) return { error: 'Este chat ya terminó o no existe', status: 409 };
  await agregarMensaje(sql, id, { autor: 'sistema', usuario_id: agente.id, autor_nombre: agente.nombre, texto: 'El chat finalizó. ¡Gracias por escribirnos!' });
  let ticket = null;
  if (crearTicketSiHayContacto) ticket = await crearLeadDeChat(sql, rows[0], { autor: { id: agente.id, nombre: agente.nombre } });
  return { ok: true, ticket };
}

export async function actualizarContacto(sql, id, b) {
  const email = b.email ? normalizarEmail(b.email) : null;
  if (b.email && !email) return { error: 'El correo no parece válido', status: 400 };
  if (b.telefono && String(b.telefono).replace(/\D/g, '').length < 8) return { error: 'El teléfono no parece válido', status: 400 };
  const telefono = b.telefono ? normalizarTelefono(b.telefono) : null;
  const nombre = limpio(b.nombre, 80) || null;
  const { rows } = await sql.query(
    `UPDATE ch_sesiones SET nombre = COALESCE($2, nombre), email = COALESCE($3, email), telefono = COALESCE($4, telefono) WHERE id = $1 RETURNING id`, [id, nombre, email, telefono]);
  return rows[0] ? { ok: true } : { error: 'Chat no encontrado', status: 404 };
}

export async function ponerEtiquetas(sql, id, etiquetas) {
  const lista = [...new Set((Array.isArray(etiquetas) ? etiquetas : []).map((e) => limpio(e, 30)).filter(Boolean))].slice(0, 8);
  const { rows } = await sql.query('UPDATE ch_sesiones SET etiquetas = $2::jsonb WHERE id = $1 RETURNING id', [id, JSON.stringify(lista)]);
  return rows[0] ? { ok: true, etiquetas: lista } : { error: 'Chat no encontrado', status: 404 };
}

export async function enviarImagenEjecutivo(sql, id, b, agente) {
  const { rows } = await sql.query('SELECT estado, agente_id FROM ch_sesiones WHERE id = $1', [id]);
  const s = rows[0];
  if (!s) return { error: 'Chat no encontrado', status: 404 };
  if (s.estado !== 'activo' || s.agente_id !== agente.id) return { error: 'Toma el chat antes de enviar una imagen', status: 409 };
  const a = await guardarAdjunto(sql, id, b, 'agente');
  if (a.error) return a;
  await agregarMensaje(sql, id, { autor: 'agente', usuario_id: agente.id, autor_nombre: agente.nombre, texto: a.nombre, tipo: 'imagen', adjunto_id: a.id });
  return { ok: true };
}

export async function guardarRespuestaRapida(sql, b) {
  const titulo = limpio(b.titulo, 60); const texto = limpio(b.texto, 1000);
  if (!titulo || !texto) return { error: 'Falta el título o el texto', status: 400 };
  const id = entero(b.id);
  if (id) { const { rows } = await sql.query('UPDATE ch_respuestas_rapidas SET titulo = $2, texto = $3 WHERE id = $1 RETURNING id', [id, titulo, texto]); return rows[0] ? { ok: true } : { error: 'No encontrada', status: 404 }; }
  await sql.query('INSERT INTO ch_respuestas_rapidas (titulo, texto) VALUES ($1, $2)', [titulo, texto]);
  return { ok: true };
}

// ---------------- Lecturas de la bandeja ----------------
const VISTAS = {
  cola: { where: `s.estado = 'cola'`, orden: 's.cola_desde ASC' },
  mios: { where: `s.estado = 'activo' AND s.agente_id = $1`, orden: 's.ultimo_mensaje_en DESC' },
  activos: { where: `s.estado IN ('bot', 'cola', 'activo')`, orden: `CASE s.estado WHEN 'cola' THEN 0 WHEN 'activo' THEN 1 ELSE 2 END, s.ultimo_mensaje_en DESC` },
  cerrados: { where: `s.estado IN ('cerrado', 'perdido')`, orden: 's.cerrado_en DESC NULLS LAST' },
};
export async function listarSesiones(sql, yoId, { vista = 'activos', q = '' } = {}) {
  const v = VISTAS[vista] || VISTAS.activos;
  const params = [yoId];
  let filtro = '';
  const busca = limpio(q, 60);
  if (busca) { params.push('%' + busca.toLowerCase() + '%'); filtro = ` AND (lower(coalesce(s.nombre, '')) LIKE $2 OR lower(coalesce(s.email, '')) LIKE $2 OR coalesce(s.telefono, '') LIKE $2 OR lower(coalesce(s.datos->>'modelo', '')) LIKE $2)`; }
  const { rows } = await sql.query(
    `SELECT ${COLS_ADMIN}, COALESCE(NULLIF(u.nombre, ''), u.email) AS agente_nombre, (s.agente_id = $1::int) AS mio,
            (SELECT texto FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor IN ('visitante', 'agente', 'bot') ORDER BY m.id DESC LIMIT 1) AS ultimo_texto,
            (SELECT autor FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor IN ('visitante', 'agente', 'bot') ORDER BY m.id DESC LIMIT 1) AS ultimo_autor,
            (SELECT count(*) FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor = 'visitante' AND m.id > s.ultimo_leido_agente)::int AS sin_leer
       FROM ch_sesiones s LEFT JOIN usuarios u ON u.id = s.agente_id
      WHERE ${v.where}${filtro} ORDER BY ${v.orden} LIMIT ${vista === 'cerrados' ? 100 : 200}`, params);
  return rows;
}
export async function contadores(sql, yoId) {
  const { rows } = await sql.query(
    `SELECT count(*) FILTER (WHERE estado = 'cola')::int AS cola,
            count(*) FILTER (WHERE estado = 'activo' AND agente_id = $1)::int AS mios,
            count(*) FILTER (WHERE estado IN ('bot', 'cola', 'activo'))::int AS activos,
            count(*) FILTER (WHERE estado IN ('cerrado', 'perdido'))::int AS cerrados,
            count(*) FILTER (WHERE estado = 'perdido' AND cerrado_en > now() - interval '24 hours')::int AS perdidos_24h
       FROM ch_sesiones`, [yoId]);
  return rows[0];
}
// Chats en atención cuyo último mensaje (sin contar notas internas) es del cliente y lleva más de SIN_RESPUESTA_SEG sin que nadie responda.
// La bandeja lo usa para sonar de nuevo y que los ejecutivos retomen el chat (pedido del usuario, 10-dic-2026: un cliente quedó esperando).
export const SIN_RESPUESTA_SEG = 180;
export async function chatsSinRespuesta(sql, yoId) {
  const { rows } = await sql.query(
    `SELECT s.id, s.nombre, s.agente_id, (s.agente_id = $1::int) AS mio, u.msg_id, u.autor,
            extract(epoch FROM (now() - u.creado_en))::int AS seg
       FROM ch_sesiones s
       JOIN LATERAL (SELECT m.id AS msg_id, m.autor, m.creado_en FROM ch_mensajes m
                      WHERE m.sesion_id = s.id AND m.autor IN ('visitante', 'agente', 'bot') ORDER BY m.id DESC LIMIT 1) u ON true
      WHERE s.estado = 'activo' AND u.autor = 'visitante' AND u.creado_en < now() - ($2 || ' seconds')::interval
      ORDER BY u.creado_en`, [yoId, String(SIN_RESPUESTA_SEG)]);
  return rows.map((r) => ({ id: r.id, nombre: r.nombre, mio: !!r.mio, msg_id: Number(r.msg_id), seg: r.seg }));
}
export async function leerSesionAdmin(sql, id, desde = 0) {
  const { rows } = await sql.query(
    `SELECT ${COLS_ADMIN}, COALESCE(NULLIF(u.nombre, ''), u.email) AS agente_nombre, t.numero AS ticket_numero
       FROM ch_sesiones s LEFT JOIN usuarios u ON u.id = s.agente_id LEFT JOIN tickets t ON t.id = s.ticket_id WHERE s.id = $1`, [id]);
  const s = rows[0];
  if (!s) return null;
  const { rows: ms } = await sql.query(
    `SELECT id, autor, usuario_id, autor_nombre, texto, tipo, opciones, adjunto_id, imagen_url, creado_en FROM ch_mensajes WHERE sesion_id = $1 AND id > $2 ORDER BY id LIMIT 500`, [id, Number(desde) || 0]);
  const ultimo = ms.length ? ms[ms.length - 1].id : null;
  if (ultimo) await sql.query('UPDATE ch_sesiones SET ultimo_leido_agente = GREATEST(ultimo_leido_agente, $2) WHERE id = $1', [id, ultimo]);
  return { sesion: s, mensajes: ms, ultimo_id: ultimo ?? Number(desde) ?? 0 };
}

// Métricas por rango de fechas (día de Chile). Todo desde ch_sesiones: una consulta por tabla.
export async function metricas(sql, { desde, hasta } = {}) {
  const hoy = new Date();
  const fmt = (d) => d.toISOString().slice(0, 10);
  const d2 = /^\d{4}-\d{2}-\d{2}$/.test(String(hasta || '')) ? hasta : fmt(hoy);
  const d1 = /^\d{4}-\d{2}-\d{2}$/.test(String(desde || '')) ? desde : fmt(new Date(hoy.getTime() - 29 * 86400000));
  const rango = `s.creado_en >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago' AND s.creado_en < (($2::date) + 1)::timestamp AT TIME ZONE 'America/Santiago'`;
  const p = [d1, d2];
  const [tot, hora, agente, pagina, tipo, disp] = await Promise.all([
    sql.query(`SELECT count(*)::int AS chats,
        count(*) FILTER (WHERE s.estado = 'perdido')::int AS perdidos,
        count(*) FILTER (WHERE s.tomado_en IS NOT NULL)::int AS atendidos,
        count(*) FILTER (WHERE s.tomado_en IS NULL AND s.estado IN ('cerrado', 'perdido'))::int AS solo_asistente,
        count(*) FILTER (WHERE s.ticket_id IS NOT NULL)::int AS con_lead,
        count(*) FILTER (WHERE s.estado IN ('bot', 'cola', 'activo'))::int AS abiertos,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.primera_respuesta_seg))::numeric)::int AS primera_respuesta_mediana_seg,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (s.cerrado_en - s.creado_en))) FILTER (WHERE s.tomado_en IS NOT NULL AND s.cerrado_en IS NOT NULL))::numeric)::int AS duracion_mediana_seg
      FROM ch_sesiones s WHERE ${rango}`, p),
    sql.query(`SELECT extract(hour FROM s.creado_en AT TIME ZONE 'America/Santiago')::int AS hora, count(*)::int AS chats, count(*) FILTER (WHERE s.estado = 'perdido')::int AS perdidos
      FROM ch_sesiones s WHERE ${rango} GROUP BY 1 ORDER BY 1`, p),
    sql.query(`SELECT u.id, COALESCE(NULLIF(u.nombre, ''), u.email) AS nombre, count(*)::int AS chats,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.primera_respuesta_seg))::numeric)::int AS primera_respuesta_mediana_seg
      FROM ch_sesiones s JOIN usuarios u ON u.id = s.agente_id WHERE ${rango} AND s.tomado_en IS NOT NULL GROUP BY u.id, 2 ORDER BY chats DESC`, p),
    sql.query(`SELECT split_part(coalesce(s.pagina_inicial, '(sin dato)'), '?', 1) AS pagina, count(*)::int AS chats, count(*) FILTER (WHERE s.tomado_en IS NOT NULL)::int AS atendidos
      FROM ch_sesiones s WHERE ${rango} GROUP BY 1 ORDER BY chats DESC LIMIT 15`, p),
    sql.query(`SELECT coalesce(s.datos->>'tipo', '(sin elegir)') AS tipo, count(*)::int AS chats FROM ch_sesiones s WHERE ${rango} GROUP BY 1 ORDER BY chats DESC`, p),
    sql.query(`SELECT coalesce(s.dispositivo, '(sin dato)') AS dispositivo, count(*)::int AS chats FROM ch_sesiones s WHERE ${rango} GROUP BY 1 ORDER BY chats DESC`, p),
  ]);
  // Asistente con IA: qué respondió solo, qué pasó a una persona y qué descartó la revisión automática (no cuenta el probador).
  const iaR = await sql.query(
    `SELECT count(*) FILTER (WHERE r.decision <> 'error')::int AS respuestas, count(*) FILTER (WHERE r.decision = 'responder')::int AS respondidas,
            count(*) FILTER (WHERE r.decision IN ('escalar', 'escalar_sin_mostrar'))::int AS escaladas, count(*) FILTER (WHERE r.decision = 'escalar_sin_mostrar')::int AS descartadas,
            count(*) FILTER (WHERE r.decision = 'error')::int AS errores, COALESCE(sum(r.tokens_in), 0)::int AS tokens_entrada, COALESCE(sum(r.tokens_out), 0)::int AS tokens_salida,
            round((percentile_cont(0.5) WITHIN GROUP (ORDER BY r.ms))::numeric)::int AS ms_mediana,
            (SELECT count(*) FROM ch_sesiones s WHERE ${rango} AND s.datos->>'ia' = 'true')::int AS chats_con_ia,
            (SELECT count(*) FROM ch_sesiones s WHERE ${rango} AND s.datos->>'ia' = 'true' AND s.tomado_en IS NULL AND s.estado IN ('cerrado', 'perdido'))::int AS chats_solo_ia
       FROM ch_ia_registro r WHERE NOT r.prueba AND r.creado_en >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago' AND r.creado_en < (($2::date) + 1)::timestamp AT TIME ZONE 'America/Santiago'`, p);
  const ab = await resultadosAB(sql, d1, d2).catch(() => null);
  const aviso = await resultadosAvisoPorPagina(sql, d1, d2).catch(() => null);
  return { desde: d1, hasta: d2, ab, aviso, resumen: tot.rows[0], ia: iaR.rows[0], por_hora: hora.rows, por_agente: agente.rows, por_pagina: pagina.rows,
    por_tipo: tipo.rows.map((r) => ({ ...r, etiqueta: etiquetaTipo(r.tipo) || r.tipo })), por_dispositivo: disp.rows };
}

// ---------------- HTTP: recurso público (el widget del sitio) ----------------
export async function manejarChatPublico(req, res, { getSql, ia = null, avisos = null }) {
  try {
    if (req.method === 'GET' && req.query.adjunto !== undefined) {
      const sql = await getSql(); await asegurarTablasChat(sql);
      const s = await sesionPorToken(sql, req.query.token);
      const id = entero(req.query.adjunto);
      if (!s || !id) return res.status(404).json({ error: 'Adjunto no encontrado' });
      return await servirAdjunto(sql, res, id, s.id);
    }
    const permitido = cabecerasCors(req, res);
    if (req.method === 'OPTIONS') return res.status(permitido ? 204 : 403).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (req.headers?.origin && !permitido) return res.status(403).json({ error: 'Origen no permitido' });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const accion = String(b.accion || '');
    if (accion === 'iniciar') {
      const lim = limitarMemoria(`chat-iniciar:${ipCliente(req)}`, 10, 3600000);
      if (!lim.permitido) return res.status(429).json({ error: 'Hiciste varios intentos seguidos. Escríbenos por WhatsApp o prueba de nuevo en un rato.' });
    }
    if (accion === 'evento') {
      const lim = limitarMemoria(`chat-evento:${ipCliente(req)}`, 600, 3600000);
      if (!lim.permitido) return res.status(204).end();
    }
    if (accion === 'transcripcion') {
      const lim = limitarMemoria(`chat-transcripcion:${ipCliente(req)}`, 5, 3600000);
      if (!lim.permitido) return res.status(429).json({ error: 'Ya pediste varias conversaciones seguidas. Prueba de nuevo en un rato.' });
    }
    const sql = await getSql();
    await asegurarTablasChat(sql);
    let r;
    if (accion === 'iniciar') { await cerrarInactivas(sql); r = await accionIniciar(sql, b, req); }
    else if (accion === 'evento') r = await accionEvento(sql, b);
    else if (accion === 'transcripcion') r = await accionTranscripcion(sql, b, avisos);
    else if (accion === 'leer') r = await accionLeer(sql, b, avisos);
    else if (accion === 'enviar') r = await accionEnviar(sql, b, req, ia);
    else if (accion === 'adjunto') r = await accionAdjuntoVisitante(sql, b, ia);
    else if (accion === 'cerrar') r = await accionCerrarVisitante(sql, b);
    else if (accion === 'estado') r = { ok: true, ejecutivos_en_linea: (await ejecutivosDisponibles(sql)) > 0 };
    else return res.status(400).json({ error: 'Acción no válida' });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    return res.status(200).json(r);
  } catch (err) {
    console.error('chat-publico error', err);
    return res.status(500).json({ error: 'No pudimos conectar el chat. Escríbenos por WhatsApp o intenta de nuevo en unos minutos.' });
  }
}

// ---------------- HTTP: recurso del ERP (la bandeja, con sesión) ----------------
export function configuracionPublica() {
  return { estados_agente: ESTADOS_AGENTE, tipos: TIPOS, max_chats_por_agente: MAX_CHATS_POR_AGENTE, cola_max_seg: COLA_MAX_SEG, asistente: NOMBRE_ASISTENTE };
}

export async function manejarChatAdmin(req, res, sesion, getSql, ia = null, avisos = null) {
  try {
    const sql = await getSql();
    await asegurarTablasChat(sql);
    const yo = { id: sesion.uid ? Number(sesion.uid) : null, nombre: sesion.nombre || sesion.email };
    if (!yo.id) return res.status(400).json({ error: 'Usuario no válido' });

    if (req.method === 'GET') {
      if (req.query.adjunto !== undefined) {
        const id = entero(req.query.adjunto);
        if (!id) return res.status(404).json({ error: 'Adjunto no encontrado' });
        return await servirAdjunto(sql, res, id, null);
      }
      if (req.query.metricas !== undefined) return res.status(200).json(await metricas(sql, { desde: req.query.desde, hasta: req.query.hasta }));
      if (req.query.ia !== undefined) return res.status(200).json(await resumenIA(sql, ia, { completo: true }));
      if (req.query.id !== undefined) {
        const id = entero(req.query.id);
        if (!id) return res.status(400).json({ error: 'Chat no válido' });
        const r = await leerSesionAdmin(sql, id, req.query.desde);
        return r ? res.status(200).json(r) : res.status(404).json({ error: 'Chat no encontrado' });
      }
      // Bandeja: una sola llamada que también hace de "latido" (avisa que este ejecutivo tiene la bandeja abierta).
      await latidoAgente(sql, yo.id);
      await cerrarInactivas(sql);
      const [sesiones, cont, agentes, equipo, sinRespuesta, miEstado, { rows: rapidas }, iaEstado] = await Promise.all([
        listarSesiones(sql, yo.id, { vista: String(req.query.vista || 'activos'), q: req.query.q }),
        contadores(sql, yo.id), listarAgentes(sql), listarEquipo(sql), chatsSinRespuesta(sql, yo.id),
        sql.query('SELECT estado FROM ch_agentes_estado WHERE usuario_id = $1', [yo.id]),
        sql.query('SELECT id, titulo, texto FROM ch_respuestas_rapidas WHERE activo = true ORDER BY id'),
        resumenIA(sql, ia),
      ]);
      return res.status(200).json({ ahora: new Date().toISOString(), yo: { ...yo, estado: miEstado.rows[0]?.estado || 'desconectado' }, contadores: cont, sesiones, agentes, equipo, sin_respuesta: sinRespuesta, rapidas, ia: iaEstado, config: configuracionPublica() });
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      const accion = String(b.accion || '');
      const id = entero(b.id);
      let r;
      if (accion === 'estado') r = await cambiarEstadoAgente(sql, yo.id, String(b.estado || ''));
      else if (accion === 'rapida_guardar') r = await guardarRespuestaRapida(sql, b);
      else if (accion === 'rapida_borrar') { await sql.query('UPDATE ch_respuestas_rapidas SET activo = false WHERE id = $1', [entero(b.id) || 0]); r = { ok: true }; }
      else if (accion === 'ia_probar') r = await probarIA(sql, ia, b);
      else if (accion === 'ia_config') {
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede encender o apagar el asistente con IA.' });
        r = await guardarAjustesIA(sql, b, yo.nombre);
      } else if (!id) return res.status(400).json({ error: 'Falta el chat' });
      else if (accion === 'tomar') r = await tomarChat(sql, id, yo);
      else if (accion === 'responder') r = await responderChat(sql, id, b.texto, yo);
      else if (accion === 'nota') r = await notaInterna(sql, id, b.texto, yo);
      else if (accion === 'transferir') r = await transferirChat(sql, id, entero(b.agente_id), yo);
      else if (accion === 'cerrar') {
        r = await cerrarChat(sql, id, yo, { crearTicketSiHayContacto: !!b.crear_ticket });
        if (!r.error && b.transcripcion) r.transcripcion = await enviarTranscripcion(sql, id, avisos); // si el correo falla, el chat igual quedó cerrado: el resultado va aparte
      } else if (accion === 'transcripcion') r = await enviarTranscripcion(sql, id, avisos);
      else if (accion === 'contacto') r = await actualizarContacto(sql, id, b);
      else if (accion === 'etiquetas') r = await ponerEtiquetas(sql, id, b.etiquetas);
      else if (accion === 'adjunto') r = await enviarImagenEjecutivo(sql, id, b, yo);
      else if (accion === 'crear_ticket') {
        const { rows } = await sql.query('SELECT * FROM ch_sesiones WHERE id = $1', [id]);
        if (!rows[0]) return res.status(404).json({ error: 'Chat no encontrado' });
        const t = await crearLeadDeChat(sql, rows[0], { autor: { id: yo.id, nombre: yo.nombre } });
        r = t.error ? t : t.omitido === 'sin_contacto' ? { error: 'Falta un teléfono o un correo del cliente para crear el ticket', status: 400 }
          : { ok: true, ticket: t, yaExistia: t.omitido === 'ya_existe' };
      } else return res.status(400).json({ error: 'Acción no válida' });
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      return res.status(200).json({ ok: true, ...r });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('chat error', err);
    return res.status(200).json({ error: 'Error en el Chat en vivo', detail: String(err.message || err).slice(0, 300) });
  }
}
