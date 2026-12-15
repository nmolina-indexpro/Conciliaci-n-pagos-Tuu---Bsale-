// /lib/mailing/manejar.js
// Puertas de entrada del módulo de Mailing dentro de api/negocio.js (no se crean funciones nuevas: el plan Hobby permite 12 y ya están usadas).
//   Públicas (sin sesión; cada una se autentica sola):  mk-webhook-ses (firma SNS) · mk-worker-enviar-lote (firma QStash) · mk-baja (token HMAC)
//   Con sesión (administradores o perfiles que incluyan mailing.html, ver tieneAccesoMailing):  mk-panel · mk-listas · mk-plantillas · mk-campanas · mk-campana-* · mk-contactos*

import { verificarMensajeSns, urlSuscripcionValida } from './firma-sns.js';
import { verificarFirmaQstash } from './firma-qstash.js';
import { normalizarEventoSes, aplicarEventoSes } from './eventos-ses.js';
import { importarCsv } from './importar.js';
import { lanzarCampana, urlWorker } from './lanzar.js';
import { despachar } from './admin.js';
import { procesarLote, crearRepoSql, programarSeguimiento } from './worker.js';
import { manejarBaja } from './baja.js';
import { sincronizarFieles } from './fieles.js';
import { ejecutarFlujosPendientes } from './flujos.js';
import { asegurarTablasMailing } from '../db.js';
import { paginasEfectivas } from '../paginas-perfil.js';
import { leerLogo, leerNombreArchivoLogo } from './marca.js';

export const RECURSOS_MAILING_PUBLICOS = ['mk-webhook-ses', 'mk-worker-enviar-lote', 'mk-baja', 'mk-programadas-cron', 'mk-logo'];
export const esRecursoMailing = r => typeof r === 'string' && r.startsWith('mk-');

export async function manejarMailingPublico(req, res, { getSql }) {
  const recurso = req.query.recurso;
  if (recurso === 'mk-programadas-cron') return programadasCron(req, res, getSql);
  if (recurso === 'mk-logo') return servirLogo(req, res, getSql);
  if (recurso === 'mk-baja') return manejarBaja(req, res, { getSql: async () => { const s = await getSql(); await asegurarTablasMailing(s); return s; } });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    if (recurso === 'mk-webhook-ses') return await webhookSes(req, res, getSql);
    if (recurso === 'mk-worker-enviar-lote') return await workerEnviarLote(req, res, getSql);
  } catch (e) {
    console.error(`[${recurso}] error`, e.message);
    return res.status(500).json({ error: 'Error interno' }); // 5xx: SNS y QStash reintentan
  }
  return res.status(404).json({ error: 'Recurso no encontrado' });
}

// Logo de la biblioteca de Mailing: lo piden los programas de correo de quien recibe la campaña (sin sesión). Solo se entrega por id (UUID) y extensión coherente; el id no se puede adivinar.
async function servirLogo(req, res, getSql) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).json({ error: 'Method not allowed' });
  const a = leerNombreArchivoLogo(req.query.archivo);
  if (!a) return res.status(404).json({ error: 'No encontrado' });
  try {
    const sql = await getSql();
    await asegurarTablasMailing(sql);
    const l = await leerLogo(sql, a.id);
    if (!l || l.mime !== a.mime) return res.status(404).json({ error: 'No encontrado' });
    res.setHeader('Content-Type', l.mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(Buffer.from(l.data));
  } catch (e) {
    console.error('[mk-logo] error', e.message);
    return res.status(500).json({ error: 'Error interno' });
  }
}

async function webhookSes(req, res, getSql) {
  const msg = req.body;
  if (!(await verificarMensajeSns(msg))) {
    console.warn('[mk-webhook-ses] rechazado: firma SNS inválida');
    return res.status(403).json({ error: 'Firma inválida' });
  }
  if (msg.Type === 'SubscriptionConfirmation') {
    if (!urlSuscripcionValida(msg.SubscribeURL)) return res.status(400).json({ error: 'SubscribeURL no válida' });
    const r = await fetch(msg.SubscribeURL);
    return res.status(r.ok ? 200 : 502).json({ ok: r.ok, suscripcion: 'confirmada' });
  }
  if (msg.Type !== 'Notification') return res.status(200).json({ ok: true, ignorado: msg.Type });

  let contenido;
  try { contenido = JSON.parse(msg.Message); } catch { return res.status(200).json({ ok: true, ignorado: 'mensaje no JSON' }); }
  const ev = normalizarEventoSes(contenido);
  if (!ev) return res.status(200).json({ ok: true, ignorado: 'evento no reconocido' });
  const sql = await getSql();
  await asegurarTablasMailing(sql);
  const r = await aplicarEventoSes(sql, ev);
  return res.status(200).json({ ok: true, tipo: ev.tipo, ...r });
}

async function workerEnviarLote(req, res, getSql) {
  const url = urlWorker();
  const valida = verificarFirmaQstash({ firma: req.headers['upstash-signature'], cuerpo: req.rawBody ?? '', url });
  if (!valida) {
    console.warn('[mk-worker-enviar-lote] rechazado: firma QStash inválida');
    return res.status(401).json({ error: 'Firma inválida' });
  }
  const campaignId = req.body?.campaign_id;
  if (!campaignId) return res.status(400).json({ error: 'Falta campaign_id' });
  const sql = await getSql();
  await asegurarTablasMailing(sql);
  const r = await procesarLote(crearRepoSql(sql), { campaignId });
  if (r.seguimiento) await programarSeguimiento(campaignId).catch(e => console.error('[mk-worker] no se pudo programar seguimiento', e.message));
  return res.status(200).json({ ok: true, ...r });
}

// Campañas programadas: Vercel Cron llama cada hora (ver vercel.json) con CRON_SECRET; lanza las que ya cumplieron su hora. Máximo 3 por pasada (cada lanzamiento arma audiencia y encola).
async function programadasCron(req, res, getSql) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || (req.headers.authorization || '') !== `Bearer ${secreto}`) return res.status(401).json({ error: 'No autorizado' });
  try {
    const sql = await getSql();
    await asegurarTablasMailing(sql);
    const { rows } = await sql`SELECT id FROM mk_campaigns WHERE status = 'scheduled' AND scheduled_at <= now() ORDER BY scheduled_at LIMIT 3`;
    const lanzadas = [];
    for (const { id } of rows) {
      const { status, ...cuerpo } = await lanzarCampana(sql, id);
      lanzadas.push({ id, status, ...cuerpo });
    }
    // «Clientes fieles»: cada hora suma a quienes hicieron un clic válido en las campañas de los últimos 30 días (un fallo aquí no afecta el lanzamiento).
    let fieles = null;
    try { fieles = await sincronizarFieles(sql); } catch (e) { console.error('[mk-programadas-cron] clientes fieles', e.message); }
    // Flujos de seguimiento (pestaña Flow): arma la lista y la campaña de los flujos activos cuya hora llegó (un fallo aquí no afecta lo demás).
    let flujos = null;
    try { flujos = await ejecutarFlujosPendientes(sql); } catch (e) { console.error('[mk-programadas-cron] flujos', e.message); }
    return res.status(200).json({ ok: true, revisadas: rows.length, lanzadas, fieles, flujos });
  } catch (e) {
    console.error('[mk-programadas-cron] error', e.message);
    return res.status(500).json({ error: e.message });
  }
}

export const PAGINA_MAILING = 'mailing.html';

// Quién puede usar Mailing: un administrador, o un usuario cuyo perfil de acceso incluya EXPLÍCITAMENTE mailing.html (Usuarios > Perfiles > Soporte).
// Un usuario sin perfil no entra aunque otras páginas queden «sin restricción»: enviar correo masivo es una acción que se da a propósito.
// El perfil se consulta en vivo (no el del token) para que quitar el permiso surta efecto de inmediato.
export async function tieneAccesoMailing(sql, sesion) {
  if (!sesion) return false;
  if (sesion.rol === 'admin') return true;
  if (!sesion.uid) return false;
  const { rows: [f] } = await sql`SELECT p.paginas FROM usuarios u LEFT JOIN perfiles p ON p.id = u.perfil_id WHERE u.id = ${sesion.uid}`;
  return Array.isArray(f?.paginas) && paginasEfectivas(f.paginas).includes(PAGINA_MAILING);
}

export async function manejarMailingAdmin(req, res, sesion, { getSql }) {
  const recurso = req.query.recurso;
  if (!sesion) return res.status(403).json({ error: 'No tienes acceso a Mailing' });
  try {
    const sql = await getSql();
    if (!(await tieneAccesoMailing(sql, sesion))) return res.status(403).json({ error: 'No tienes acceso a Mailing. Pide a un administrador que agregue «Mailing (ex Zoho Campaigns)» a tu perfil.' });
    await asegurarTablasMailing(sql);
    const r = await despachar(recurso, { metodo: req.method, query: req.query, body: req.body || {}, sql });
    if (r) return res.status(r.status).json(r.cuerpo);
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (recurso === 'mk-contactos-importar') {
      // Acepta JSON { csv, tipo, categoria, origen } o el CSV directo (Content-Type: text/csv). Partir archivos grandes en tandas de ≤ 5000 filas (límite de 4,5 MB por petición en Vercel).
      const crudo = String(req.headers['content-type'] || '').includes('text/csv');
      const texto = crudo ? req.rawBody : req.body?.csv;
      if (!texto || typeof texto !== 'string') return res.status(400).json({ error: 'Falta el CSV' });
      const tipo = (crudo ? req.query.tipo : req.body.tipo) === 'supresiones' ? 'supresiones' : 'contactos';
      const categoria = ['unsubscribe', 'hard_bounce', 'complaint'].includes(crudo ? req.query.categoria : req.body.categoria) ? (crudo ? req.query.categoria : req.body.categoria) : null;
      const origen = /^[a-z_]{2,30}$/.test(String((crudo ? req.query.origen : req.body.origen) || '')) ? (crudo ? req.query.origen : req.body.origen) : 'zoho_import';
      const listaId = String((crudo ? req.query.lista_id : req.body.lista_id) || '');
      if (listaId && !/^[0-9a-f-]{36}$/i.test(listaId)) return res.status(400).json({ error: 'Lista inválida' });
      const imp = await importarCsv(sql, texto, { tipo, categoria, origen, listaId: listaId || null });
      return res.status(imp.ok ? 200 : 400).json(imp);
    }
    if (recurso === 'mk-campana-lanzar') {
      const id = req.query.id || req.body?.id;
      const { status, ...cuerpo } = await lanzarCampana(sql, id);
      return res.status(status).json(cuerpo);
    }
  } catch (e) {
    console.error(`[${recurso}] error`, e);
    return res.status(500).json({ error: e.message });
  }
  return res.status(404).json({ error: 'Recurso no encontrado' });
}
