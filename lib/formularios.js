// /lib/formularios.js
// Formularios del ERP (reemplazo básico de Zoho Forms): constructor simple, formularios públicos para insertar en Shopify, respuestas y analítica.
//
// Tres tipos de formulario conviven en la misma lista:
//   - 'erp'      : se arma en el ERP (campos, textos) y se dibuja en la tienda con erp-formularios.js. Guarda las respuestas aquí y, si se quiere, crea un ticket.
//   - 'tickets'  : los formularios HTML de las landings (pantallas, cargadores, ...) que ya crean tickets con tickets-formulario.js. Solo se miden.
//   - 'externo'  : formularios que no son nuestros (Zoho Forms incrustado, formulario de contacto del tema de Shopify). Se detectan solos y se miden.
// La medición (vistas, inicios, envíos, abandonos) vive en fm_eventos y es la misma para los tres tipos.
//
// Seguridad de lo público: origen permitido (mismos sitios que Tickets + el propio ERP), campo trampa, tiempo mínimo, tope por IP.
// Todo el HTML lo dibuja erp-formularios.js con textContent (nunca innerHTML con datos del formulario).

import { unaVez } from './una-vez.js';
import { limitarMemoria, ipCliente } from './seguridad.js';
import { crearTicket, asegurarTablasTickets, normalizarTelefono, normalizarEmail, registrarEvento, agregarAdjunto, listarServicios, ORIGENES, DIRECCION_SERVICIO } from './tickets.js';
import { verificarPedidoShopify, descripcionLead } from './tickets-entrada.js';
import { armarCorreoAcusePostventa, armarCorreoOrdenExpress } from './formularios-correo.js';

export const ESTADOS = ['borrador', 'activo', 'pausado', 'archivado'];
export const TIPOS_CAMPO = ['texto', 'parrafo', 'email', 'telefono', 'numero', 'fecha', 'seleccion', 'opcion', 'casillas', 'casilla', 'aceptacion', 'archivo', 'info'];
// 'casilla' = una sola casilla (se puede dejar sin marcar). 'info' = texto que solo se lee (términos y condiciones): no es una respuesta.
// Las dos casillas admiten frases largas como etiqueta.
const MAX_ETIQUETA_CASILLA = 600, MAX_TEXTO_INFO = 4000;
// Fotos: el navegador las reduce antes de enviarlas (Vercel limita el cuerpo a 4,5 MB y viaja en base64, +33 %), así que 2 MB reales por foto y máximo 2 campos de foto por formulario.
export const MAX_FOTO_BYTES = 2 * 1024 * 1024;
export const MAX_CAMPOS_FOTO = 2;
// 'pedido' y 'motivo' solo se usan cuando la respuesta crea un ticket de postventa (N° de pedido, boleta o factura, y motivo del contacto).
export const MAPAS_TICKET = ['nombre', 'telefono', 'email', 'rut', 'producto', 'mensaje', 'empresa', 'pedido', 'motivo'];
// 'orden_express' = ingreso al taller con retiro en el día: ticket de Servicio técnico con N° de orden y correo al cliente con lo que aceptó.
export const DESTINOS = ['erp', 'ticket', 'postventa', 'orden_express'];
// 'error' = un aviso que vio quien llenaba el formulario (campo vacío, dato no válido, rechazo del servidor). Va con campo = "<id del campo>:<motivo>" (ver RE_ERROR_CAMPO).
export const TIPOS_EVENTO = ['vista', 'inicio', 'envio', 'abandono', 'error'];
const RE_ERROR_CAMPO = /^[a-z0-9_]{1,40}:[a-z_]{1,20}$/i;
export const ORIGEN_TICKET = 'formulario_web';

// Formularios que ya existen en las landings (ver lib/tickets-entrada.js FORMULARIOS): se siembran para que aparezcan desde el primer día.
export const FORMULARIOS_TICKETS = {
  pantallas: 'Landing de pantallas',
  cargadores: 'Landing de cargadores',
  baterias: 'Landing de baterías',
  bisagras: 'Landing de bisagras',
  limpieza: 'Landing de limpieza de notebook',
  servicio: 'Landing de servicio técnico de notebook',
  nas: 'Formulario NAS',
  postventa: 'Formulario de postventa',
};

// Claves que un navegador puede registrar por su cuenta (formularios que no son del ERP). Quedan marcados como "detectados" y el admin puede renombrarlos o archivarlos.
const RE_CLAVE_DETECTADA = /^(zoho|shopify|web)-[a-z0-9_-]{2,60}$/;
const MAX_DETECTADOS = 60;
const RE_CLAVE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

// ---------------- Utilidades ----------------
function limpio(v, max) {
  const t = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').trim();
  return t ? t.slice(0, max) : '';
}
function largo(v, max) { const t = String(v ?? '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim(); return t ? t.slice(0, max) : ''; }
export function slug(v) {
  return String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
export function claveValida(c) { return RE_CLAVE.test(String(c || '')); }
function contarEnlaces(t) { return (String(t).match(/https?:\/\/|www\./gi) || []).length; }
function entero(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; }
function emailValido(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '')) && String(v).length <= 200; }
function urlHttps(v) { const t = limpio(v, 500); return /^https:\/\/[^\s]+$/i.test(t) ? t : ''; }
function colorHex(v) { const t = limpio(v, 9); return /^#[0-9a-f]{6}$/i.test(t) ? t : ''; }
function paginaSinQuery(v) {
  const t = limpio(v, 500); if (!t) return '';
  try { const u = new URL(t); return (u.origin + u.pathname).slice(0, 300); } catch { return t.split(/[?#]/)[0].slice(0, 300); }
}

// ---------------- Tablas ----------------
export async function asegurarTablasFormularios(sql) { return unaVez('asegurarTablasFormularios', () => _asegurar(sql)); }
async function _asegurar(sql) {
  await asegurarTablasTickets(sql);
  await sql.query(`CREATE TABLE IF NOT EXISTS fm_formularios (
    id SERIAL PRIMARY KEY, clave TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, descripcion TEXT,
    tipo TEXT NOT NULL DEFAULT 'erp', estado TEXT NOT NULL DEFAULT 'borrador',
    campos JSONB NOT NULL DEFAULT '[]'::jsonb, config JSONB NOT NULL DEFAULT '{}'::jsonb,
    url_externa TEXT, detectado BOOLEAN NOT NULL DEFAULT false, creado_por TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql.query(`CREATE TABLE IF NOT EXISTS fm_eventos (
    id BIGSERIAL PRIMARY KEY, clave TEXT NOT NULL, tipo TEXT NOT NULL, visitante TEXT, pagina TEXT,
    utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, dispositivo TEXT, campo TEXT, duracion_ms INTEGER,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql.query('CREATE INDEX IF NOT EXISTS fm_eventos_clave_idx ON fm_eventos (clave, creado_en)');
  await sql.query('CREATE INDEX IF NOT EXISTS fm_eventos_creado_idx ON fm_eventos (creado_en)');
  await sql.query(`CREATE TABLE IF NOT EXISTS fm_respuestas (
    id BIGSERIAL PRIMARY KEY, formulario_id INTEGER NOT NULL REFERENCES fm_formularios(id) ON DELETE CASCADE, clave TEXT NOT NULL,
    datos JSONB NOT NULL DEFAULT '[]'::jsonb, pagina TEXT, atribucion JSONB, dispositivo TEXT,
    ticket_id INTEGER, ticket_numero INTEGER, nota TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql.query('CREATE INDEX IF NOT EXISTS fm_respuestas_form_idx ON fm_respuestas (formulario_id, id DESC)');
  await sql.query('ALTER TABLE fm_respuestas ADD COLUMN IF NOT EXISTS terminos TEXT'); // copia de los textos 'info' que se mostraban al enviar
  // Fotos que adjunta quien llena el formulario: en la propia base (como los adjuntos de Tickets). Se borran con su respuesta.
  await sql.query(`CREATE TABLE IF NOT EXISTS fm_adjuntos (
    id BIGSERIAL PRIMARY KEY, respuesta_id BIGINT NOT NULL REFERENCES fm_respuestas(id) ON DELETE CASCADE, campo_id TEXT,
    nombre TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, contenido BYTEA NOT NULL, creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await sql.query('CREATE INDEX IF NOT EXISTS fm_adjuntos_resp_idx ON fm_adjuntos (respuesta_id)');
  for (const [clave, nombre] of Object.entries(FORMULARIOS_TICKETS)) {
    await sql.query(`INSERT INTO fm_formularios (clave, nombre, tipo, estado, descripcion) VALUES ($1, $2, 'tickets', 'activo', 'Crea un ticket en Tickets. Se mide con tickets-formulario.js.') ON CONFLICT (clave) DO NOTHING`, [clave, nombre]);
  }
}

// ---------------- Definición de los campos ----------------
export function campos_por_defecto() {
  return [
    { id: 'nombre', etiqueta: 'Nombre', tipo: 'texto', requerido: true, ayuda: '', opciones: [], mapa: 'nombre' },
    { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', requerido: false, ayuda: '', opciones: [], mapa: 'telefono' },
    { id: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, ayuda: '', opciones: [], mapa: 'email' },
    { id: 'mensaje', etiqueta: 'Mensaje', tipo: 'parrafo', requerido: false, ayuda: '', opciones: [], mapa: 'mensaje' },
  ];
}

export function normalizarCampos(entrada) {
  const lista = Array.isArray(entrada) ? entrada.slice(0, 40) : [];
  const usados = new Set();
  const salida = [];
  for (let i = 0; i < lista.length; i++) {
    const c = lista[i] || {};
    const tipo = TIPOS_CAMPO.includes(c.tipo) ? c.tipo : 'texto';
    const etiqueta = limpio(c.etiqueta, tipo === 'casilla' || tipo === 'aceptacion' ? MAX_ETIQUETA_CASILLA : 120);
    if (!etiqueta) return { error: `El campo ${i + 1} necesita una etiqueta` };
    let id = slug(c.id).replace(/-/g, '_') || ('c' + (i + 1));
    if (id.startsWith('_')) id = 'c' + id;
    let base = id, n = 2;
    while (usados.has(id)) id = `${base}_${n++}`;
    usados.add(id);
    let opciones = [];
    if (['seleccion', 'opcion', 'casillas'].includes(tipo)) {
      opciones = [...new Set((Array.isArray(c.opciones) ? c.opciones : String(c.opciones || '').split('\n')).map((o) => limpio(o, 100)).filter(Boolean))].slice(0, 30);
      if (!opciones.length) return { error: `El campo "${etiqueta}" necesita al menos una opción` };
    }
    if (tipo === 'info') {
      const contenido = largo(c.texto, MAX_TEXTO_INFO);
      if (!contenido) return { error: `El texto informativo "${etiqueta}" está vacío` };
      salida.push({ id, etiqueta, tipo, requerido: false, ayuda: '', opciones: [], mapa: '', texto: contenido });
      continue;
    }
    const mapa = MAPAS_TICKET.includes(c.mapa) ? c.mapa : '';
    salida.push({ id, etiqueta, tipo, requerido: tipo === 'aceptacion' ? true : !!c.requerido, ayuda: limpio(c.ayuda, 200), opciones, mapa });
  }
  if (salida.filter((c) => c.tipo === 'archivo').length > MAX_CAMPOS_FOTO) return { error: `Un formulario admite como máximo ${MAX_CAMPOS_FOTO} campos de foto` };
  return { campos: salida };
}

export function normalizarConfig(entrada) {
  const c = entrada && typeof entrada === 'object' ? entrada : {};
  const avisar = (Array.isArray(c.avisar_a) ? c.avisar_a : String(c.avisar_a || '').split(/[\s,;]+/)).map((e) => limpio(e, 200).toLowerCase()).filter(Boolean);
  if (avisar.some((e) => !emailValido(e))) return { error: 'Hay un correo de aviso que no parece válido' };
  const destino = DESTINOS.includes(c.destino) ? c.destino : 'erp';
  return {
    config: {
      texto_boton: limpio(c.texto_boton, 40) || 'Enviar',
      titulo: limpio(c.titulo, 120),
      texto_intro: largo(c.texto_intro, 400),
      mensaje_exito: largo(c.mensaje_exito, 300) || '¡Gracias! Recibimos tu mensaje y te responderemos pronto.',
      redirigir_url: urlHttps(c.redirigir_url),
      color: colorHex(c.color) || '#0F766E',
      destino,
      origen_ticket: ORIGENES.includes(c.origen_ticket) && !['carrito_abandonado', 'migracion_zoho', 'zohobot', 'chat'].includes(c.origen_ticket) ? c.origen_ticket : ORIGEN_TICKET,
      avisar_a: [...new Set(avisar)].slice(0, 5),
    },
  };
}

// Lo único que ve el visitante (sin destino ni correos de aviso).
export function definicionPublica(f) {
  const cfg = f.config || {};
  return {
    clave: f.clave, nombre: f.nombre, estado: f.estado,
    campos: (f.campos || []).map((c) => ({ id: c.id, etiqueta: c.etiqueta, tipo: c.tipo, requerido: !!c.requerido, ayuda: c.ayuda || '', opciones: c.opciones || [], ...(c.tipo === 'info' ? { texto: c.texto || '' } : {}) })),
    config: { texto_boton: cfg.texto_boton || 'Enviar', titulo: cfg.titulo || '', texto_intro: cfg.texto_intro || '', mensaje_exito: cfg.mensaje_exito || '', redirigir_url: cfg.redirigir_url || '', color: cfg.color || '#0F766E' },
  };
}

// ---------------- Rango de fechas (días de Chile) ----------------
export function hoyChile(ahora = Date.now()) { return new Date(ahora).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' }); }
function sumarDias(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function rangoFechas(q = {}, ahora = Date.now()) {
  const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
  let hasta = ok(q.hasta) ? q.hasta : hoyChile(ahora);
  let desde = ok(q.desde) ? q.desde : sumarDias(hasta, -29);
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  if (sumarDias(desde, 400) < hasta) desde = sumarDias(hasta, -400);
  return { desde, hasta };
}
// Inicio del día `desde` y fin (exclusivo) del día `hasta`, en hora de Chile.
const D0 = `($1::date)::timestamp AT TIME ZONE 'America/Santiago'`;
const D1 = `($2::date + 1)::timestamp AT TIME ZONE 'America/Santiago'`;

// ---------------- Lectura ----------------
const COLS = 'id, clave, nombre, descripcion, tipo, estado, campos, config, url_externa, detectado, creado_por, creado_en, actualizado_en';
export async function obtenerPorId(sql, id) { const { rows } = await sql.query(`SELECT ${COLS} FROM fm_formularios WHERE id = $1`, [id]); return rows[0] || null; }
export async function obtenerPorClave(sql, clave) { const { rows } = await sql.query(`SELECT ${COLS} FROM fm_formularios WHERE clave = $1`, [clave]); return rows[0] || null; }

const AGREGADOS = `
  count(*) FILTER (WHERE tipo = 'vista')::int AS vistas,
  count(DISTINCT visitante) FILTER (WHERE tipo = 'vista')::int AS visitantes,
  count(*) FILTER (WHERE tipo = 'inicio')::int AS inicios,
  count(*) FILTER (WHERE tipo = 'envio')::int AS envios,
  count(*) FILTER (WHERE tipo = 'abandono')::int AS abandonos,
  count(*) FILTER (WHERE tipo = 'error')::int AS errores,
  max(creado_en) FILTER (WHERE tipo = 'vista') AS ultima_vista,
  max(creado_en) FILTER (WHERE tipo = 'envio') AS ultimo_envio`;

export async function listarFormularios(sql, { desde, hasta, estado = 'todos' } = {}) {
  const r = rangoFechas({ desde, hasta });
  const [forms, ev, lugares, resp, paginasRows] = await Promise.all([
    sql.query(`SELECT ${COLS} FROM fm_formularios ORDER BY creado_en DESC, id DESC`),
    sql.query(`SELECT clave, ${AGREGADOS} FROM fm_eventos WHERE creado_en >= ${D0} AND creado_en < ${D1} GROUP BY clave`, [r.desde, r.hasta]),
    sql.query(`SELECT clave, count(DISTINCT pagina)::int AS lugares FROM fm_eventos WHERE tipo = 'vista' AND creado_en > now() - interval '14 days' AND pagina IS NOT NULL GROUP BY clave`),
    sql.query(`SELECT clave, count(*)::int AS total, max(creado_en) AS ultima FROM fm_respuestas GROUP BY clave`),
    // Las URLs donde el formulario se vio en los últimos 14 días (las mismas que cuenta "Lugares"): así se sabe dónde está puesto hoy.
    sql.query(`SELECT clave, pagina, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios, max(creado_en) AS ultima
      FROM fm_eventos WHERE creado_en > now() - interval '14 days' AND pagina IS NOT NULL AND tipo IN ('vista', 'inicio', 'envio')
      GROUP BY clave, pagina HAVING count(*) FILTER (WHERE tipo = 'vista') > 0 ORDER BY clave, vistas DESC, ultima DESC`),
  ]);
  const porClave = (rows) => Object.fromEntries(rows.map((x) => [x.clave, x]));
  const E = porClave(ev.rows), L = porClave(lugares.rows), R = porClave(resp.rows);
  const P = {};
  for (const x of paginasRows.rows) { const l = (P[x.clave] = P[x.clave] || []); if (l.length < 12) l.push({ pagina: x.pagina, vistas: x.vistas, envios: x.envios, ultima: x.ultima }); }
  let lista = forms.rows.map((f) => {
    const e = E[f.clave] || {};
    const vistas = e.vistas || 0, envios = e.envios || 0;
    return {
      id: f.id, clave: f.clave, nombre: f.nombre, descripcion: f.descripcion, tipo: f.tipo, estado: f.estado, detectado: f.detectado, url_externa: f.url_externa,
      campos: (f.campos || []).length, creado_en: f.creado_en, actualizado_en: f.actualizado_en,
      vistas, visitantes: e.visitantes || 0, inicios: e.inicios || 0, envios, abandonos: e.abandonos || 0, errores: e.errores || 0,
      conversion: vistas > 0 ? Math.round((envios / vistas) * 1000) / 10 : null,
      ultima_vista: e.ultima_vista || null, ultimo_envio: e.ultimo_envio || null,
      lugares_14d: (L[f.clave] || {}).lugares || 0, paginas: P[f.clave] || [],
      respuestas: (R[f.clave] || {}).total || 0, ultima_respuesta: (R[f.clave] || {}).ultima || null,
    };
  });
  if (estado !== 'todos') lista = lista.filter((f) => f.estado === estado);
  else lista = lista.filter((f) => f.estado !== 'archivado');
  const activos = lista.filter((f) => f.estado === 'activo');
  const tot = activos.reduce((a, f) => ({ vistas: a.vistas + f.vistas, inicios: a.inicios + f.inicios, envios: a.envios + f.envios }), { vistas: 0, inicios: 0, envios: 0 });
  return { desde: r.desde, hasta: r.hasta, formularios: lista, resumen: { activos: activos.length, ...tot, conversion: tot.vistas > 0 ? Math.round((tot.envios / tot.vistas) * 1000) / 10 : null } };
}

export async function metricasFormulario(sql, clave, { desde, hasta } = {}) {
  const r = rangoFechas({ desde, hasta });
  const p = [r.desde, r.hasta, clave];
  const base = `FROM fm_eventos WHERE clave = $3 AND creado_en >= ${D0} AND creado_en < ${D1}`;
  const [tot, dur, serie, pag, fuente, camp, disp, aband, errs] = await Promise.all([
    sql.query(`SELECT ${AGREGADOS} ${base}`, p),
    sql.query(`SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY duracion_ms))::int AS mediana_ms ${base} AND tipo = 'envio' AND duracion_ms > 0`, p),
    sql.query(`SELECT to_char(creado_en AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD') AS dia,
      count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios ${base} GROUP BY 1 ORDER BY 1`, p),
    sql.query(`SELECT pagina, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'inicio')::int AS inicios,
      count(*) FILTER (WHERE tipo = 'envio')::int AS envios, max(creado_en) AS ultima ${base} AND pagina IS NOT NULL GROUP BY pagina ORDER BY vistas DESC, envios DESC LIMIT 50`, p),
    sql.query(`SELECT coalesce(utm_source, '(directo / sin dato)') AS fuente, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios ${base} GROUP BY 1 ORDER BY vistas DESC, envios DESC LIMIT 20`, p),
    sql.query(`SELECT utm_campaign AS campana, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios ${base} AND utm_campaign IS NOT NULL GROUP BY 1 ORDER BY vistas DESC, envios DESC LIMIT 20`, p),
    sql.query(`SELECT coalesce(dispositivo, '(sin dato)') AS dispositivo, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios ${base} GROUP BY 1 ORDER BY vistas DESC`, p),
    sql.query(`SELECT campo, count(*)::int AS abandonos ${base} AND tipo = 'abandono' GROUP BY campo ORDER BY abandonos DESC LIMIT 15`, p),
    sql.query(`SELECT campo, count(*)::int AS veces, count(DISTINCT visitante)::int AS personas ${base} AND tipo = 'error' AND campo IS NOT NULL GROUP BY campo ORDER BY veces DESC LIMIT 15`, p),
  ]);
  // Días sin eventos van en cero para que el gráfico no salte.
  const mapa = Object.fromEntries(serie.rows.map((x) => [x.dia, x]));
  const dias = [];
  for (let d = r.desde; d <= r.hasta; d = sumarDias(d, 1)) dias.push({ dia: d, vistas: (mapa[d] || {}).vistas || 0, envios: (mapa[d] || {}).envios || 0 });
  const t = tot.rows[0] || {};
  const conv = (v, e) => (v > 0 ? Math.round((e / v) * 1000) / 10 : null);
  return {
    desde: r.desde, hasta: r.hasta,
    resumen: { ...t, conversion: conv(t.vistas || 0, t.envios || 0), tasa_inicio: conv(t.vistas || 0, t.inicios || 0), mediana_seg: dur.rows[0]?.mediana_ms ? Math.round(dur.rows[0].mediana_ms / 1000) : null },
    serie: dias,
    por_pagina: pag.rows.map((x) => ({ ...x, conversion: conv(x.vistas, x.envios) })),
    por_fuente: fuente.rows.map((x) => ({ ...x, conversion: conv(x.vistas, x.envios) })),
    por_campana: camp.rows.map((x) => ({ ...x, conversion: conv(x.vistas, x.envios) })),
    por_dispositivo: disp.rows.map((x) => ({ ...x, conversion: conv(x.vistas, x.envios) })),
    abandono_por_campo: aband.rows,
    // Avisos de error que vio la gente al llenarlo: campo "<id>:<motivo>" con cuántas veces y a cuántas personas distintas.
    errores_por_campo: errs.rows.map((x) => { const [campo, motivo] = String(x.campo).split(':'); return { campo, motivo: motivo || '', veces: x.veces, personas: x.personas }; }),
  };
}

// ---------------- Resumen semanal (correo de los viernes) ----------------
// Zoho Forms incrustado solo permite medir vistas e inicios: sus envíos no existen y no deben bajar la conversión.
const mideEnvios = (f) => !(f.tipo === 'externo' && String(f.clave).startsWith('zoho-'));
const conversion = (v, e) => (v > 0 ? Math.round((e / v) * 1000) / 10 : null);

// Últimos 7 días hasta `hasta` (hoy, en Chile) frente a los 7 anteriores. Devuelve lo que necesita armarCorreoFormularios (lib/formularios-correo.js).
export async function resumenSemanalFormularios(sql, { hasta, ahora = Date.now() } = {}) {
  await asegurarTablasFormularios(sql);
  const fin = /^\d{4}-\d{2}-\d{2}$/.test(String(hasta || '')) ? hasta : hoyChile(ahora);
  const desde = sumarDias(fin, -6), finAnt = sumarDias(fin, -7), desdeAnt = sumarDias(fin, -13);
  const [act, ant] = await Promise.all([listarFormularios(sql, { desde, hasta: fin, estado: 'todos' }), listarFormularios(sql, { desde: desdeAnt, hasta: finAnt, estado: 'todos' })]);
  const antPor = Object.fromEntries(ant.formularios.map((f) => [f.clave, f]));
  const formularios = act.formularios.map((f) => {
    const p = antPor[f.clave] || {};
    return { ...f, mide_envios: mideEnvios(f), anterior: { vistas: p.vistas || 0, inicios: p.inicios || 0, envios: p.envios || 0 } };
  });
  const suma = (lista, clave) => lista.filter((f) => f.estado !== 'borrador').reduce((s, f) => s + (f[clave] || 0), 0);
  const medibles = formularios.filter((f) => f.mide_envios && f.estado !== 'borrador');
  const mediblesAnt = ant.formularios.filter((f) => mideEnvios(f) && f.estado !== 'borrador');
  const tot = { vistas: suma(formularios, 'vistas'), inicios: suma(formularios, 'inicios'), envios: suma(formularios, 'envios') };
  const totAnt = { vistas: suma(ant.formularios, 'vistas'), inicios: suma(ant.formularios, 'inicios'), envios: suma(ant.formularios, 'envios') };
  const sumaM = (lista, k) => lista.reduce((s, f) => s + (f[k] || 0), 0);
  tot.conversion = conversion(sumaM(medibles, 'vistas'), sumaM(medibles, 'envios'));
  totAnt.conversion = conversion(sumaM(mediblesAnt, 'vistas'), sumaM(mediblesAnt, 'envios'));

  const p = [desde, fin];
  const rango = `creado_en >= ${D0} AND creado_en < ${D1}`;
  const [pag, fue, nue, sinT] = await Promise.all([
    sql.query(`SELECT pagina, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios FROM fm_eventos WHERE ${rango} AND pagina IS NOT NULL
      GROUP BY pagina HAVING count(*) FILTER (WHERE tipo = 'envio') > 0 ORDER BY envios DESC, vistas DESC LIMIT 5`, p),
    sql.query(`SELECT coalesce(utm_source, '(directo / sin dato)') AS fuente, count(*) FILTER (WHERE tipo = 'vista')::int AS vistas, count(*) FILTER (WHERE tipo = 'envio')::int AS envios FROM fm_eventos WHERE ${rango}
      GROUP BY 1 HAVING count(*) FILTER (WHERE tipo = 'envio') > 0 ORDER BY envios DESC, vistas DESC LIMIT 5`, p),
    // Los formularios de las landings se siembran solos al crear las tablas: no cuentan como "agregados" por alguien.
    sql.query(`SELECT nombre, tipo, detectado FROM fm_formularios WHERE ${rango} AND tipo <> 'tickets' AND estado <> 'archivado' ORDER BY creado_en`, p),
    sql.query(`SELECT count(*)::int AS n FROM fm_respuestas WHERE ${rango} AND nota IS NOT NULL`, p),
  ]);
  return { desde, hasta: fin, formularios, totales: tot, anteriores: totAnt, paginas: pag.rows, fuentes: fue.rows, nuevos: nue.rows, sin_ticket: sinT.rows[0].n };
}

export async function listarRespuestas(sql, { clave, desde, hasta, q, limite = 100, offset = 0 } = {}) {
  const r = rangoFechas({ desde, hasta });
  const where = [`r.creado_en >= ${D0}`, `r.creado_en < ${D1}`];
  const p = [r.desde, r.hasta];
  if (clave) { p.push(clave); where.push(`r.clave = $${p.length}`); }
  const busca = limpio(q, 80);
  if (busca) { p.push('%' + busca.replace(/[%_\\]/g, '\\$&') + '%'); where.push(`r.datos::text ILIKE $${p.length}`); }
  const lim = Math.min(Math.max(entero(limite) || 100, 1), 2000), off = Math.max(Number(offset) || 0, 0);
  const [tot, lista] = await Promise.all([
    sql.query(`SELECT count(*)::int AS n FROM fm_respuestas r WHERE ${where.join(' AND ')}`, p),
    sql.query(`SELECT r.id, r.clave, f.nombre AS formulario, r.datos, r.pagina, r.atribucion, r.dispositivo, r.ticket_id, r.ticket_numero, r.nota, r.creado_en
      FROM fm_respuestas r JOIN fm_formularios f ON f.id = r.formulario_id WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT ${lim} OFFSET ${off}`, p),
  ]);
  // Fotos de cada respuesta (solo los datos; los bytes se piden aparte con ?adjunto=ID).
  const ids = lista.rows.map((x) => Number(x.id)).filter((n) => Number.isSafeInteger(n));
  const porResp = {};
  if (ids.length) {
    const { rows: adj } = await sql.query(`SELECT id, respuesta_id, campo_id, nombre, mime, bytes FROM fm_adjuntos WHERE respuesta_id IN (${ids.join(',')}) ORDER BY id`);
    for (const a of adj) (porResp[a.respuesta_id] = porResp[a.respuesta_id] || []).push({ id: a.id, campo_id: a.campo_id, nombre: a.nombre, mime: a.mime, bytes: a.bytes });
  }
  return { desde: r.desde, hasta: r.hasta, total: tot.rows[0].n, respuestas: lista.rows.map((x) => ({ ...x, adjuntos: porResp[x.id] || [] })) };
}

// Bytes de una foto adjunta (con sesión). nosniff + tipo guardado (validado por los bytes al recibirla): nunca se sirve como HTML.
export async function leerAdjuntoRespuesta(sql, id) {
  const { rows } = await sql.query('SELECT nombre, mime, contenido FROM fm_adjuntos WHERE id = $1', [id]);
  return rows[0] || null;
}

// ---------------- Escritura (administración) ----------------
export async function crearFormulario(sql, b, autor) {
  const nombre = limpio(b.nombre, 120);
  if (!nombre) return { error: 'Falta el nombre del formulario', status: 400 };
  const tipo = b.tipo === 'externo' ? 'externo' : 'erp';
  const clave = slug(b.clave || nombre);
  if (!claveValida(clave)) return { error: 'El identificador debe tener entre 3 y 40 letras, números o guiones', status: 400 };
  if (await obtenerPorClave(sql, clave)) return { error: `Ya existe un formulario con el identificador "${clave}"`, status: 409 };
  const cfg = normalizarConfig({}).config;
  const { rows } = await sql.query(
    `INSERT INTO fm_formularios (clave, nombre, descripcion, tipo, estado, campos, config, url_externa, creado_por)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9) RETURNING ${COLS}`,
    [clave, nombre, limpio(b.descripcion, 400) || null, tipo, tipo === 'erp' ? 'borrador' : 'activo', JSON.stringify(tipo === 'erp' ? campos_por_defecto() : []), JSON.stringify(cfg), urlHttps(b.url_externa) || null, autor || null]);
  return { ok: true, formulario: rows[0] };
}

export async function guardarFormulario(sql, b) {
  const f = await obtenerPorId(sql, entero(b.id));
  if (!f) return { error: 'Formulario no encontrado', status: 404 };
  const nombre = limpio(b.nombre ?? f.nombre, 120);
  if (!nombre) return { error: 'Falta el nombre del formulario', status: 400 };
  let campos = f.campos, config = f.config;
  if (f.tipo === 'erp') {
    if (b.campos !== undefined) { const n = normalizarCampos(b.campos); if (n.error) return { error: n.error, status: 400 }; campos = n.campos; }
    if (b.config !== undefined) { const n = normalizarConfig({ ...f.config, ...b.config }); if (n.error) return { error: n.error, status: 400 }; config = n.config; }
    if (config.destino !== 'erp' && !campos.some((c) => c.mapa === 'email' || c.mapa === 'telefono')) {
      return { error: 'Para crear tickets, un campo debe indicar que es el correo o el teléfono del cliente', status: 400 };
    }
    if (config.destino === 'postventa' && !campos.some((c) => c.mapa === 'pedido')) {
      return { error: 'Para crear tickets de postventa, un campo debe indicar que es el N° de pedido, boleta o factura', status: 400 };
    }
    if (f.estado === 'activo' && !campos.length) return { error: 'Un formulario activo necesita al menos un campo', status: 400 };
  }
  const { rows } = await sql.query(
    `UPDATE fm_formularios SET nombre = $2, descripcion = $3, campos = $4::jsonb, config = $5::jsonb, url_externa = $6, actualizado_en = now() WHERE id = $1 RETURNING ${COLS}`,
    [f.id, nombre, b.descripcion !== undefined ? (limpio(b.descripcion, 400) || null) : f.descripcion, JSON.stringify(campos), JSON.stringify(config),
      b.url_externa !== undefined ? (urlHttps(b.url_externa) || null) : f.url_externa]);
  return { ok: true, formulario: rows[0] };
}

export async function cambiarEstado(sql, id, estado) {
  const f = await obtenerPorId(sql, entero(id));
  if (!f) return { error: 'Formulario no encontrado', status: 404 };
  if (!ESTADOS.includes(estado)) return { error: 'Estado no válido', status: 400 };
  if (f.tipo !== 'erp' && !['activo', 'archivado'].includes(estado)) return { error: 'Este formulario solo se mide: puede estar activo o archivado', status: 400 };
  if (f.tipo === 'erp' && estado === 'activo' && !(f.campos || []).length) return { error: 'Agrega al menos un campo antes de activar el formulario', status: 400 };
  const { rows } = await sql.query(`UPDATE fm_formularios SET estado = $2, actualizado_en = now() WHERE id = $1 RETURNING ${COLS}`, [f.id, estado]);
  return { ok: true, formulario: rows[0] };
}

export async function duplicarFormulario(sql, id, autor) {
  const f = await obtenerPorId(sql, entero(id));
  if (!f || f.tipo !== 'erp') return { error: 'Solo se pueden duplicar formularios del ERP', status: 400 };
  let clave = slug(f.clave + '-copia'), n = 2;
  while (await obtenerPorClave(sql, clave)) clave = slug(f.clave + '-copia-' + n++);
  const { rows } = await sql.query(
    `INSERT INTO fm_formularios (clave, nombre, descripcion, tipo, estado, campos, config, creado_por) VALUES ($1, $2, $3, 'erp', 'borrador', $4::jsonb, $5::jsonb, $6) RETURNING ${COLS}`,
    [clave, limpio(f.nombre + ' (copia)', 120), f.descripcion, JSON.stringify(f.campos), JSON.stringify(f.config), autor || null]);
  return { ok: true, formulario: rows[0] };
}

// Solo formularios archivados y que no son de las landings (esos los usa el sitio). Borra también sus respuestas y su medición.
export async function eliminarFormulario(sql, id) {
  const f = await obtenerPorId(sql, entero(id));
  if (!f) return { error: 'Formulario no encontrado', status: 404 };
  if (f.tipo === 'tickets') return { error: 'Los formularios de las landings no se eliminan (solo se archivan)', status: 400 };
  if (f.estado !== 'archivado') return { error: 'Primero archiva el formulario', status: 400 };
  await sql.query('DELETE FROM fm_eventos WHERE clave = $1', [f.clave]);
  await sql.query('DELETE FROM fm_formularios WHERE id = $1', [f.id]);
  return { ok: true };
}

// ---------------- Medición (público) ----------------
function atribucionDe(b) {
  const a = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) { const v = limpio(b[k], 100); if (v) a[k] = v; }
  const g = limpio(b.gclid, 200); if (g) a.gclid = g;
  return a;
}
const DISPOSITIVOS = ['movil', 'tablet', 'escritorio'];

async function insertarEvento(sql, clave, tipo, b) {
  const dur = Number(b.t);
  await sql.query(
    `INSERT INTO fm_eventos (clave, tipo, visitante, pagina, utm_source, utm_medium, utm_campaign, dispositivo, campo, duracion_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [clave, tipo, limpio(b.vid, 40) || null, paginaSinQuery(b.pagina) || null, limpio(b.utm_source, 100) || null, limpio(b.utm_medium, 100) || null, limpio(b.utm_campaign, 100) || null,
      DISPOSITIVOS.includes(b.dispositivo) ? b.dispositivo : null, limpio(b.campo, 80) || null, Number.isFinite(dur) && dur > 0 && dur < 86400000 ? Math.round(dur) : null]);
  if (Math.random() < 0.005) await sql.query(`DELETE FROM fm_eventos WHERE creado_en < now() - interval '450 days'`);
}

// Evento que manda el navegador (vista / inicio / abandono, y envio de formularios que no son nuestros).
export async function registrarEventoPublico(sql, b) {
  const clave = limpio(b.clave, 70).toLowerCase();
  const tipo = String(b.tipo || '');
  if (!clave || !TIPOS_EVENTO.includes(tipo)) return { error: 'Evento no válido', status: 400 };
  let f = await obtenerPorClave(sql, clave);
  if (!f) {
    // Solo se registran solos los formularios de otros (Zoho, Shopify): una clave inventada cualquiera se ignora.
    if (!RE_CLAVE_DETECTADA.test(clave)) return { ok: true, ignorado: true };
    const { rows } = await sql.query(`SELECT count(*)::int AS n FROM fm_formularios WHERE detectado`);
    if (rows[0].n >= MAX_DETECTADOS) return { ok: true, ignorado: true };
    await sql.query(
      `INSERT INTO fm_formularios (clave, nombre, tipo, estado, detectado, descripcion) VALUES ($1, $2, 'externo', 'activo', true, 'Detectado automáticamente en la página.') ON CONFLICT (clave) DO NOTHING`,
      [clave, limpio(b.nombre, 100) || clave]);
    f = await obtenerPorClave(sql, clave);
    if (!f) return { ok: true, ignorado: true };
  }
  if (f.estado === 'archivado') return { ok: true, ignorado: true };
  if (tipo === 'error' && !RE_ERROR_CAMPO.test(String(b.campo || ''))) return { ok: true, ignorado: true };
  // El envío de un formulario del ERP o de las landings lo registra el servidor al guardar: aquí no se acepta (evita inflar la conversión).
  if (tipo === 'envio' && f.tipo !== 'externo') return { ok: true, ignorado: true };
  await insertarEvento(sql, clave, tipo, b);
  return { ok: true };
}

// Lo llama manejarTicketsPublico cuando un formulario de landing se envió bien.
export async function registrarEnvioTicket(sql, body) {
  const clave = String(body?.formulario || '').toLowerCase();
  if (!FORMULARIOS_TICKETS[clave]) return;
  await asegurarTablasFormularios(sql);
  await insertarEvento(sql, clave, 'envio', { vid: body.vid, pagina: body.pagina, utm_source: body.utm_source || (body.gclid ? 'google-ads' : ''), utm_medium: body.utm_medium, utm_campaign: body.utm_campaign, dispositivo: body.dispositivo, t: body.t });
}

// ---------------- Envío de un formulario del ERP ----------------
const MAX_TEXTO = 300, MAX_PARRAFO = 3000;
// Tipo real de la imagen por sus primeros bytes (no se confía en lo que diga el navegador).
export function tipoImagen(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
// Devuelve { descartar } si parece un robot, { error } si falta algo o { respuesta: [{id, etiqueta, valor}], archivos: [{campo, nombre, mime, buf}] }.
export function validarEnvio(def, body, { ahora = Date.now() } = {}) {
  const b = body || {};
  if (limpio(b.web, 200)) return { descartar: 'honeypot' };
  const t = Number(b.t);
  if (Number.isFinite(t) && t >= 0 && t < 1500) return { descartar: 'demasiado_rapido' };
  const datos = b.datos && typeof b.datos === 'object' ? b.datos : {};
  const respuesta = [];
  const archivos = [];
  for (const c of def.campos || []) {
    if (c.tipo === 'info') continue;
    const crudo = datos[c.id];
    let valor = '';
    if (c.tipo === 'archivo') {
      const b64 = crudo && typeof crudo === 'object' ? String(crudo.datos || '').replace(/^data:[^,]*,/, '') : '';
      if (!b64) {
        if (c.requerido) return { error: `Adjunta una imagen en "${c.etiqueta}"` };
        respuesta.push({ id: c.id, etiqueta: c.etiqueta, valor: '' });
        continue;
      }
      if (b64.length > MAX_FOTO_BYTES * 1.4) return { error: `La imagen de "${c.etiqueta}" pesa demasiado (máximo 2 MB)` };
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > MAX_FOTO_BYTES) return { error: `La imagen de "${c.etiqueta}" pesa demasiado (máximo 2 MB)` };
      const mime = tipoImagen(buf);
      if (!mime) return { error: `En "${c.etiqueta}" solo se aceptan imágenes (JPG, PNG, WebP o GIF)` };
      const nombre = limpio(String(crudo.nombre || 'foto').replace(/[\\/\r\n"]/g, '_'), 80) || 'foto';
      archivos.push({ campo: c.id, nombre, mime, buf });
      // El tamaño va en el texto para que dos fotos distintas con el mismo nombre ("image.jpg") no se confundan con un doble envío.
      respuesta.push({ id: c.id, etiqueta: c.etiqueta, valor: `${nombre} (${Math.max(1, Math.round(buf.length / 1024))} KB)` });
      continue;
    }
    if (c.tipo === 'casillas') {
      const lista = (Array.isArray(crudo) ? crudo : crudo ? [crudo] : []).map((x) => limpio(x, 100));
      if (lista.some((x) => !c.opciones.includes(x))) return { error: `Elige solo opciones válidas en "${c.etiqueta}"` };
      valor = [...new Set(lista)].join(', ');
    } else if (c.tipo === 'aceptacion' || c.tipo === 'casilla') {
      valor = crudo === true || crudo === 'true' || crudo === 'on' || crudo === 'Sí' ? 'Sí' : '';
    } else if (c.tipo === 'parrafo') {
      valor = largo(crudo, MAX_PARRAFO);
      if (contarEnlaces(valor) > 2) return { descartar: 'enlaces' };
    } else {
      valor = limpio(crudo, MAX_TEXTO);
    }
    if (!valor) {
      if (c.requerido) return { error: c.tipo === 'aceptacion' ? `Debes aceptar: ${c.etiqueta}` : `Completa el campo "${c.etiqueta}"` };
      respuesta.push({ id: c.id, etiqueta: c.etiqueta, valor: '' });
      continue;
    }
    if (c.tipo === 'email' && !emailValido(valor)) return { error: `El correo de "${c.etiqueta}" no parece válido` };
    if (c.tipo === 'telefono' && valor.replace(/\D/g, '').length < 8) return { error: `El teléfono de "${c.etiqueta}" no parece válido` };
    if (c.tipo === 'numero' && !Number.isFinite(Number(valor.replace(',', '.')))) return { error: `"${c.etiqueta}" debe ser un número` };
    if (c.tipo === 'fecha' && !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return { error: `La fecha de "${c.etiqueta}" no es válida` };
    if ((c.tipo === 'seleccion' || c.tipo === 'opcion') && !c.opciones.includes(valor)) return { error: `Elige una opción válida en "${c.etiqueta}"` };
    respuesta.push({ id: c.id, etiqueta: c.etiqueta, valor });
  }
  return { respuesta, archivos };
}

// El motivo del formulario viaja como texto de la opción elegida ("Quiero saber mi n° de seguimiento"): se lleva a la lista de motivos de postventa.
export function motivoPostventa(texto) {
  const t = String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (/seguim/.test(t)) return 'seguimiento';
  if (/cancel/.test(t)) return 'cancelacion';
  if (/direcci/.test(t)) return 'cambio_direccion';
  if (/problema|pedido|producto/.test(t)) return 'problema_pedido_producto';
  return 'otra';
}

// Las casillas con frases largas (constancias, términos) se recortan en el ticket y en el aviso al equipo.
const corta = (etiqueta) => (etiqueta.length > 90 ? etiqueta.slice(0, 89).trim() + '…' : etiqueta);

function datosTicket(def, respuesta, b) {
  const porMapa = {};
  const campos = [];
  for (const c of def.campos) {
    const v = (respuesta.find((r) => r.id === c.id) || {}).valor;
    if (!v) continue;
    if (c.mapa && !porMapa[c.mapa]) porMapa[c.mapa] = v;
    // Todo lo respondido queda escrito en el mensaje del ticket (menos los datos de contacto, que van en su propio bloque). El N° de pedido y el motivo de postventa
    // además tienen su campo propio en el ticket, pero igual se dejan a la vista aquí.
    if (!['nombre', 'telefono', 'email', 'rut'].includes(c.mapa)) campos.push([corta(c.etiqueta), v]);
  }
  const nombre = porMapa.nombre || '';
  const cliente = { nombre, telefono: normalizarTelefono(porMapa.telefono), email: normalizarEmail(porMapa.email), rut: porMapa.rut || '' };
  const origen = def.config?.origen_ticket || ORIGEN_TICKET;
  const descripcion = descripcionLead({ formulario: def.nombre, campos, cliente, origen: { ...atribucionDe(b), pagina: b.pagina, referrer: b.referrer, dispositivo: DISPOSITIVOS.includes(b.dispositivo) ? b.dispositivo : '' } });
  if (def.config?.destino === 'orden_express') {
    return {
      tipo: 'servicio_tecnico', origen: ORIGEN_TICKET, descripcion, cliente,
      servicio: porMapa.producto || '',
      orden: { retiro_inmediato: true, motivo_ingreso: [porMapa.producto, porMapa.mensaje].filter(Boolean).join(' — ') },
    };
  }
  if (def.config?.destino === 'postventa') {
    const pedido = String(porMapa.pedido || '').replace(/^#/, '').slice(0, 40);
    return {
      tipo: 'postventa', origen: 'sitio_postventa',
      asunto: `Postventa pedido ${pedido}${nombre ? ' — ' + nombre : ''}`.slice(0, 200),
      descripcion, cliente,
      postventa: { motivo: motivoPostventa(porMapa.motivo), numero_pedido: pedido, tipo_producto: porMapa.producto || '' },
    };
  }
  return {
    tipo: 'lead', origen,
    asunto: `${porMapa.producto ? porMapa.producto.slice(0, 120) + ' — ' + (nombre || def.nombre) : def.nombre + (nombre ? ' — ' + nombre : '')}`.slice(0, 200),
    descripcion, cliente,
    lead: { producto_interes: porMapa.producto || '', origen_detalle: origen, atribucion: { formulario: def.clave, pagina: paginaSinQuery(b.pagina), ...atribucionDe(b) } },
  };
}

function correoAviso(def, respuesta, b, numeroTicket, numeroOs = null) {
  const conValor = respuesta.filter((r) => r.valor);
  const filas = conValor.map((r) => `${corta(r.etiqueta)}: ${r.valor}`);
  const creado = !numeroTicket ? '' : numeroOs ? `Orden de Servicio N°${numeroOs} (ticket #${numeroTicket})` : `Ticket creado: N° ${numeroTicket}`;
  const texto = [`Nueva respuesta en el formulario "${def.nombre}".`, '', ...filas, '', b.pagina ? `Enviado desde: ${paginaSinQuery(b.pagina)}` : '', creado, 'Puedes verla en el ERP: Soporte > Formularios.'].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><p>Nueva respuesta en el formulario <b>${esc(def.nombre)}</b>.</p><table cellpadding="6" style="border-collapse:collapse">${conValor.map((r) => `<tr><td style="color:#666;vertical-align:top">${esc(corta(r.etiqueta))}</td><td>${esc(r.valor).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>${creado ? `<p>${esc(creado)}</p>` : ''}<p style="color:#666;font-size:12px">Notificación del sistema ERP · IndexStore (Soporte > Formularios)</p></div>`;
  return { asunto: numeroOs ? `Nuevo ingreso express: Orden de Servicio N°${numeroOs}` : `Nueva respuesta: ${def.nombre}`, texto, html };
}

// El formulario es público: el acuse sale como máximo 3 veces al día a la misma dirección, para que no sirva para llenarle el buzón a un tercero.
const MAX_ACUSES_DIA = 3;
// Correo al cliente del formulario, con el tope diario. Anota en el ticket si salió o no. `armar` devuelve { asunto, html, texto }.
async function enviarAlCliente(sql, def, respuesta, { ticketId, enviarCorreo, remitente, armar }) {
  const campoEmail = def.campos.find((c) => c.mapa === 'email');
  const email = normalizarEmail(valorDe(respuesta, campoEmail));
  if (!email) return;
  const { rows } = await sql.query(
    `SELECT count(DISTINCT r.id)::int AS n FROM fm_respuestas r CROSS JOIN LATERAL jsonb_array_elements(r.datos) d
     WHERE r.formulario_id = $1 AND r.creado_en > now() - interval '24 hours' AND d->>'id' = $2 AND lower(d->>'valor') = $3`, [def.id, campoEmail.id, email.toLowerCase()]);
  const autor = { id: null, nombre: 'Formulario web' };
  if (rows[0].n > MAX_ACUSES_DIA) {
    await registrarEvento(sql, ticketId, { tipo: 'actualizacion', autor, contenido: `Sin correo de confirmación: ${email} ya envió más de ${MAX_ACUSES_DIA} solicitudes en 24 horas` });
    return;
  }
  const correo = armar();
  let r;
  try { r = await enviarCorreo({ para: email, asunto: correo.asunto, html: correo.html, texto: correo.texto, responderA: DIRECCION_SERVICIO, nombreRemitente: remitente }); }
  catch (e) { r = { enviado: false, motivo: String(e.message || e) }; }
  await registrarEvento(sql, ticketId, { tipo: 'actualizacion', autor, contenido: r && r.enviado === false ? `No se pudo enviar el correo de confirmación al cliente (${String(r.motivo || '').slice(0, 150)})` : `Correo de confirmación enviado al cliente (${email})` });
}
const valorDe = (respuesta, c) => (c && (respuesta.find((r) => r.id === c.id) || {}).valor) || '';
// Filas "dato: valor" del correo: sin nombre, correo, mensaje ni RUT (van aparte o no hace falta repetirlos).
const filasCorreo = (def, respuesta, omitir = []) => def.campos.filter((c) => !['nombre', 'email', 'mensaje', 'rut'].includes(c.mapa) && !['archivo', 'info', ...omitir].includes(c.tipo))
  .map((c) => [c.mapa === 'telefono' ? 'Teléfono de contacto' : c.etiqueta, valorDe(respuesta, c)]);

async function enviarAcusePostventa(sql, def, { respuesta, archivos }, { ticketId, numero, enviarCorreo }) {
  await enviarAlCliente(sql, def, respuesta, { ticketId, enviarCorreo, remitente: 'Postventa · IndexStore', armar: () => armarCorreoAcusePostventa({
    numero, nombre: valorDe(respuesta, def.campos.find((c) => c.mapa === 'nombre')), filas: filasCorreo(def, respuesta),
    descripcion: valorDe(respuesta, def.campos.find((c) => c.mapa === 'mensaje')), conFoto: !!(archivos && archivos.length),
  }) });
}

async function enviarConfirmacionOrden(sql, def, { respuesta }, { ticketId, numero, numeroOs, enviarCorreo }) {
  await enviarAlCliente(sql, def, respuesta, { ticketId, enviarCorreo, remitente: 'Servicio Técnico · IndexStore', armar: () => armarCorreoOrdenExpress({
    numero, numeroOs, nombre: valorDe(respuesta, def.campos.find((c) => c.mapa === 'nombre')), filas: filasCorreo(def, respuesta, ['casilla', 'aceptacion']),
    comentarios: valorDe(respuesta, def.campos.find((c) => c.mapa === 'mensaje')),
    // Lo que marcó (se le devuelve la frase completa) y los textos que tenía a la vista.
    constancias: def.campos.filter((c) => ['casilla', 'aceptacion'].includes(c.tipo) && valorDe(respuesta, c)).map((c) => c.etiqueta),
    terminos: def.campos.filter((c) => c.tipo === 'info').map((c) => ({ titulo: c.etiqueta, texto: c.texto })),
  }) });
}

// El N° de orden se arma con el equipo que no tenemos: el asunto dice el tipo de servicio pedido.
async function prepararOrdenExpress(sql, d) {
  const sinTildes = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const servicios = await listarServicios(sql, { soloActivos: true });
  const s = servicios.find((x) => sinTildes(x.nombre) === sinTildes(d.servicio));
  if (s) d.orden.servicio_codigo = s.codigo;
}

// `obtenerGql`: función async que devuelve el cliente GraphQL de Shopify (solo se pide en postventa, para verificar el pedido).
export async function procesarEnvio(sql, body, { enviarCorreo = null, obtenerGql = null } = {}) {
  const clave = limpio(body?.clave, 70).toLowerCase();
  const f = clave ? await obtenerPorClave(sql, clave) : null;
  if (!f || f.tipo !== 'erp') return { error: 'Formulario no encontrado', status: 404 };
  if (f.estado !== 'activo') return { error: 'Este formulario no está recibiendo respuestas por ahora.', status: 409 };
  const v = validarEnvio(f, body);
  if (v.descartar) return { ok: true, descartado: v.descartar, status: 200 };
  if (v.error) return { error: v.error, status: 400 };
  const cfg = f.config || {};

  // Doble clic o doble envío: la misma respuesta en los últimos 2 minutos no se guarda otra vez.
  const json = JSON.stringify(v.respuesta);
  const { rows: dup } = await sql.query(`SELECT id FROM fm_respuestas WHERE formulario_id = $1 AND datos = $2::jsonb AND creado_en > now() - interval '2 minutes' LIMIT 1`, [f.id, json]);
  if (dup[0]) return { ok: true, duplicado: true, status: 200 };

  const at = { pagina: paginaSinQuery(body.pagina), referrer: limpio(body.referrer, 300), ...atribucionDe(body) };
  const { rows } = await sql.query(
    `INSERT INTO fm_respuestas (formulario_id, clave, datos, pagina, atribucion, dispositivo) VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6) RETURNING id`,
    [f.id, f.clave, json, at.pagina || null, JSON.stringify(at), DISPOSITIVOS.includes(body.dispositivo) ? body.dispositivo : null]);
  const respuestaId = rows[0].id;
  await insertarEvento(sql, f.clave, 'envio', body);
  for (const a of v.archivos || []) {
    await sql.query('INSERT INTO fm_adjuntos (respuesta_id, campo_id, nombre, mime, bytes, contenido) VALUES ($1, $2, $3, $4, $5, $6)', [respuestaId, a.campo, a.nombre, a.mime, a.buf.length, a.buf]);
  }

  // Ticket (opcional): si falla, la respuesta ya quedó guardada y se anota el motivo.
  let ticketNumero = null;
  let ticketId = null;
  let numeroOs = null;
  const terminos = f.campos.filter((c) => c.tipo === 'info').map((c) => `${c.etiqueta}\n${c.texto}`).join('\n\n');
  if (terminos) await sql.query('UPDATE fm_respuestas SET terminos = $2 WHERE id = $1', [respuestaId, terminos]);
  if (['ticket', 'postventa', 'orden_express'].includes(cfg.destino)) {
    try {
      const d = datosTicket(f, v.respuesta, body);
      if (!d.cliente.telefono && !d.cliente.email) throw new Error('la respuesta no trae teléfono ni correo del cliente');
      if (d.tipo === 'postventa' && !d.postventa.numero_pedido) throw new Error('la respuesta no trae el N° de pedido, boleta o factura');
      // Postventa: se verifica el pedido en Shopify igual que en el formulario de postventa de siempre (solo para avisar al equipo; nada de eso vuelve al público).
      let verificacion = null;
      if (d.tipo === 'postventa' && obtenerGql) {
        try {
          const g = await obtenerGql();
          if (g) verificacion = await verificarPedidoShopify(g, d.postventa.numero_pedido, { telefono: d.cliente.telefono, email: normalizarEmail(d.cliente.email) });
        } catch (e) { verificacion = { error: String(e.message || e).slice(0, 150) }; }
        if (verificacion && verificacion.coincide) d.postventa.shopify_order_id = verificacion.shopify_order_id;
      }
      if (d.tipo === 'servicio_tecnico') await prepararOrdenExpress(sql, d);
      const r = await crearTicket(sql, d, { id: null, nombre: 'Formulario web' });
      if (r.error) throw new Error(r.error);
      ticketNumero = r.ticket.numero;
      ticketId = r.ticket.id;
      if (d.tipo === 'servicio_tecnico') {
        numeroOs = r.ticket.numero_os;
        await sql.query('UPDATE tickets SET asunto = $2 WHERE id = $1', [ticketId, `Orden de Servicio N°${numeroOs} — Express${d.servicio ? ': ' + d.servicio : ''}`.slice(0, 200)]);
      }
      if (d.tipo === 'postventa' && verificacion) {
        const nota = verificacion.error ? 'No se pudo verificar el pedido en Shopify (' + verificacion.error + ')'
          : !verificacion.encontrado ? `El pedido ${d.postventa.numero_pedido} no se encontró en Shopify: revisar el número con el cliente`
          : verificacion.coincide ? `Pedido ${verificacion.nombre_pedido} verificado en Shopify (el contacto coincide)`
          : `Pedido ${verificacion.nombre_pedido} encontrado en Shopify, pero el teléfono o el correo no coincide con el del pedido: confirmar la identidad antes de dar datos`;
        await registrarEvento(sql, r.ticket.id, { tipo: 'actualizacion', autor: { id: null, nombre: 'Formulario web' }, contenido: nota });
      }
      await sql.query('UPDATE fm_respuestas SET ticket_id = $2, ticket_numero = $3 WHERE id = $1', [respuestaId, r.ticket.id, ticketNumero]);
      // Las fotos quedan también en el ticket, para que quien lo atiende las vea sin salir de Tickets.
      for (const a of v.archivos || []) {
        try { await agregarAdjunto(sql, r.ticket.id, { nombre: a.nombre, mime: a.mime, datos: a.buf.toString('base64') }, { id: null, nombre: 'Formulario web' }); } catch { /* la foto igual queda en la respuesta */ }
      }
    } catch (e) {
      await sql.query('UPDATE fm_respuestas SET nota = $2 WHERE id = $1', [respuestaId, ('No se creó el ticket: ' + String(e.message || e)).slice(0, 300)]);
    }
  }
  // Postventa: el cliente recibe un correo con su solicitud y el N° de ticket (si falla, la solicitud ya quedó registrada).
  if (enviarCorreo && ticketId && cfg.destino === 'postventa') {
    try { await enviarAcusePostventa(sql, f, v, { ticketId, numero: ticketNumero, enviarCorreo }); }
    catch (e) { console.error('formularios: no se pudo enviar el acuse de postventa', e); }
  }
  if (enviarCorreo && ticketId && cfg.destino === 'orden_express') {
    try { await enviarConfirmacionOrden(sql, f, v, { ticketId, numero: ticketNumero, numeroOs, enviarCorreo }); }
    catch (e) { console.error('formularios: no se pudo enviar la confirmación de la orden express', e); }
  }
  // Aviso por correo (opcional, sin bloquear la respuesta al visitante si falla).
  if (enviarCorreo && Array.isArray(cfg.avisar_a) && cfg.avisar_a.length) {
    const c = correoAviso(f, v.respuesta, body, ticketNumero, numeroOs);
    for (const para of cfg.avisar_a) { try { await enviarCorreo({ para, asunto: c.asunto, html: c.html, texto: c.texto }); } catch { /* el aviso es secundario */ } }
  }
  return { ok: true, id: respuestaId, ...(numeroOs ? { numero_os: numeroOs } : {}), status: 200 };
}

// ---------------- HTTP: recurso público (el script de la tienda) ----------------
function origenPropio(req, origin) {
  try { return new URL(origin).host === String(req.headers?.host || ''); } catch { return false; }
}
const ORIGENES_BASE = ['https://indexstore.cl', 'https://www.indexstore.cl', 'https://indexpro.cl', 'https://www.indexpro.cl'];
export function origenPermitidoFormularios(req, origin, extra = process.env.TICKETS_ORIGENES_EXTRA) {
  if (!origin) return false;
  const o = String(origin).trim().replace(/\/+$/, '').toLowerCase();
  if (ORIGENES_BASE.includes(o) || /^https:\/\/[a-z0-9-]+\.myshopify\.com$/.test(o) || origenPropio(req, o)) return true;
  return String(extra || '').split(',').map((s) => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean).includes(o);
}

export async function manejarFormulariosPublico(req, res, { getSql, enviarCorreo = null, gql = null }) {
  const origin = req.headers?.origin;
  const permitido = origenPermitidoFormularios(req, origin);
  if (permitido) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') return res.status(permitido ? 204 : 403).end();
  if (origin && !permitido) return res.status(403).json({ error: 'Origen no permitido' });
  try {
    if (req.method === 'GET') {
      const lim = limitarMemoria(`fm-def:${ipCliente(req)}`, 600, 3600000);
      if (!lim.permitido) return res.status(429).json({ error: 'Demasiadas solicitudes' });
      const sql = await getSql(); await asegurarTablasFormularios(sql);
      const f = await obtenerPorClave(sql, limpio(req.query.clave, 70).toLowerCase());
      const previa = req.query.previa === '1';
      if (!f || f.tipo !== 'erp' || f.estado === 'archivado' || (f.estado === 'borrador' && !previa)) return res.status(404).json({ error: 'Formulario no encontrado' });
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=30');
      if (f.estado === 'pausado' && !previa) return res.status(200).json({ clave: f.clave, nombre: f.nombre, estado: 'pausado' });
      return res.status(200).json(definicionPublica(f));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    // sendBeacon manda texto plano (evita la consulta previa de CORS): se lee igual como JSON.
    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
    if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Solicitud no válida' });
    const accion = String(b.accion || '');
    if (accion === 'evento') {
      const lim = limitarMemoria(`fm-ev:${ipCliente(req)}`, 400, 3600000);
      if (!lim.permitido) return res.status(204).end();
      const sql = await getSql(); await asegurarTablasFormularios(sql);
      const r = await registrarEventoPublico(sql, b);
      return r.error ? res.status(r.status || 400).json({ error: r.error }) : res.status(204).end();
    }
    if (accion === 'enviar') {
      const lim = limitarMemoria(`fm-env:${ipCliente(req)}`, 15, 10 * 60000);
      if (!lim.permitido) return res.status(429).json({ error: 'Hiciste varios envíos seguidos. Intenta de nuevo en unos minutos o escríbenos por WhatsApp.' });
      const sql = await getSql(); await asegurarTablasFormularios(sql);
      const r = await procesarEnvio(sql, b, { enviarCorreo, obtenerGql: gql });
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      return res.status(200).json({ ok: true, ...(r.numero_os ? { numero_os: r.numero_os } : {}) });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (err) {
    console.error('formularios-publico error', err);
    return res.status(500).json({ error: 'No pudimos enviar tu mensaje. Intenta de nuevo en unos minutos o escríbenos por WhatsApp.' });
  }
}

// ---------------- HTTP: recurso del ERP (con sesión) ----------------
// Lectura: cualquiera con acceso a la página. Escritura: solo admin (lo exige controlarAcceso con ESCRITURA_SOLO_ADMIN).
export async function manejarFormulariosAdmin(req, res, sesion, { getSql }) {
  try {
    const sql = await getSql();
    await asegurarTablasFormularios(sql);
    if (req.method === 'GET') {
      if (req.query.adjunto !== undefined) {
        const id = entero(req.query.adjunto);
        const a = id ? await leerAdjuntoRespuesta(sql, id) : null;
        if (!a) return res.status(404).json({ error: 'Adjunto no encontrado' });
        res.setHeader('Content-Type', a.mime);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; sandbox");
        res.setHeader('Content-Disposition', `inline; filename="${String(a.nombre).replace(/[^\w.\- ]/g, '_')}"`);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.status(200).send(Buffer.isBuffer(a.contenido) ? a.contenido : Buffer.from(a.contenido));
      }
      if (req.query.respuestas !== undefined) {
        return res.status(200).json(await listarRespuestas(sql, { clave: req.query.clave ? String(req.query.clave) : null, desde: req.query.desde, hasta: req.query.hasta, q: req.query.q, limite: req.query.limite, offset: req.query.offset }));
      }
      if (req.query.id !== undefined) {
        const f = await obtenerPorId(sql, entero(req.query.id));
        if (!f) return res.status(404).json({ error: 'Formulario no encontrado' });
        const m = await metricasFormulario(sql, f.clave, { desde: req.query.desde, hasta: req.query.hasta });
        return res.status(200).json({ formulario: f, metricas: m });
      }
      return res.status(200).json(await listarFormularios(sql, { desde: req.query.desde, hasta: req.query.hasta, estado: String(req.query.estado || 'todos') }));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const autor = sesion.nombre || sesion.email || null;
    let r;
    switch (String(b.accion || '')) {
      case 'crear': r = await crearFormulario(sql, b, autor); break;
      case 'guardar': r = await guardarFormulario(sql, b); break;
      case 'estado': r = await cambiarEstado(sql, b.id, b.estado); break;
      case 'duplicar': r = await duplicarFormulario(sql, b.id, autor); break;
      case 'eliminar': r = await eliminarFormulario(sql, b.id); break;
      default: return res.status(400).json({ error: 'Acción no válida' });
    }
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    return res.status(200).json(r);
  } catch (err) {
    console.error('formularios error', err);
    return res.status(500).json({ error: 'No se pudo completar la operación', detail: String(err.message || err).slice(0, 200) });
  }
}
