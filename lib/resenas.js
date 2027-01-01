// /lib/resenas.js
// Reseñas y puntos después de la compra (Comercial > Reseñas y puntos).
// Compra en Bsale -> (días de espera) correo con estrellas -> el cliente reseña en /resena.html -> se suman puntos en Bsale y llega el correo de premio.
// La reseña se publica en la tienda (Judge.me) solo cuando un administrador toca «Publicar»: la API de Judge.me no permite borrarla después.
// Reglas: el envío arranca APAGADO; el premio es el mismo con cualquier nota; no se escribe a correos propios, dados de baja o suprimidos (mk_suppressions);
// una invitación por documento y como máximo una por persona cada `diasEntreCorreos`. Nada de esto guarda montos ni costos.

import { randomBytes } from 'node:crypto';
import { unaVez } from './una-vez.js';
import { clasificarDocumentoCliente, correoUtil } from './mailing/bsale-clientes.js';

const BSALE = 'https://api.bsale.io/v1';
const DIA = 86400000;
const RE_NO_PRODUCTO = /env[ií]o|despacho|flete|delivery|instalaci[oó]n|mano de obra/i;
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;

export const CONFIG_INICIAL = {
  activo: false,            // interruptor de envío: nada sale mientras esté apagado
  desde: '',                // solo compras desde esta fecha (se fija al activar)
  diasEspera: 7,
  diasEntreCorreos: 90,
  topeDiario: 30,
  puntos: 0,                // puntos por reseña (0 = no se ofrece premio)
  sumarPuntos: false,       // sumar en Bsale automáticamente
  avisoCorreo: '',          // a quién avisar si la nota es 3 o menos
  remitenteCorreo: 'tienda@news.indexstore.cl',
  whatsapp: 'https://wa.me/56993155114',
};

const entero = (v, def, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, n)) : def; };
const correoSimple = v => { const s = String(v || '').trim().toLowerCase(); return /^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/.test(s) ? s : ''; };

export function normalizarConfig(c = {}) {
  const D = CONFIG_INICIAL;
  return {
    activo: c.activo === true,
    desde: RE_FECHA.test(String(c.desde || '')) ? c.desde : '',
    diasEspera: entero(c.diasEspera, D.diasEspera, 1, 60),
    diasEntreCorreos: entero(c.diasEntreCorreos, D.diasEntreCorreos, 7, 365),
    topeDiario: entero(c.topeDiario, D.topeDiario, 1, 200),
    puntos: entero(c.puntos, D.puntos, 0, 1000000),
    sumarPuntos: c.sumarPuntos === true,
    avisoCorreo: correoSimple(c.avisoCorreo),
    remitenteCorreo: correoSimple(c.remitenteCorreo) || D.remitenteCorreo,
    whatsapp: /^https:\/\/wa\.me\/\d{8,15}$/.test(String(c.whatsapp || '')) ? c.whatsapp : D.whatsapp,
  };
}

export function asegurarTablasResenas(sql) {
  return unaVez('asegurarTablasResenas', async () => {
    await sql`CREATE TABLE IF NOT EXISTS resena_config (id INTEGER PRIMARY KEY, config JSONB NOT NULL, actualizado TIMESTAMPTZ DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS resena_invitaciones (
      id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, doc_id BIGINT UNIQUE NOT NULL, cliente_id BIGINT, nombre TEXT, email TEXT NOT NULL,
      sku TEXT, producto TEXT, producto_id TEXT, imagen TEXT, fecha_compra DATE,
      estado TEXT NOT NULL DEFAULT 'pendiente', enviada_at TIMESTAMPTZ, respondida_at TIMESTAMPTZ,
      nota INTEGER, comentario TEXT, nombre_publico TEXT, puntos INTEGER NOT NULL DEFAULT 0, puntos_estado TEXT, publicada_at TIMESTAMPTZ, detalle TEXT,
      creada_at TIMESTAMPTZ DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS resena_invitaciones_email ON resena_invitaciones (email)`;
  });
}

export async function leerConfig(sql) {
  const { rows } = await sql`SELECT config FROM resena_config WHERE id = 1`;
  return normalizarConfig(rows[0]?.config || {});
}
export async function guardarConfig(sql, cambios, hoy) {
  const previa = await leerConfig(sql);
  const nueva = normalizarConfig({ ...previa, ...cambios });
  // Al encender por primera vez no se escribe a compras antiguas: se parte desde las de hace `diasEspera` días.
  if (nueva.activo && !previa.activo) nueva.desde = restarDias(hoy, nueva.diasEspera);
  await sql`INSERT INTO resena_config (id, config) VALUES (1, ${JSON.stringify(nueva)}::jsonb) ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, actualizado = now()`;
  return nueva;
}

export const hoyChile = (ahora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(ahora));
export const restarDias = (dia, n) => new Date(Date.parse(dia + 'T00:00:00Z') - n * DIA).toISOString().slice(0, 10);

// ---------- Compras de Bsale ----------

// De un documento de venta: quién compró y sus líneas con SKU, de mayor a menor monto. Función pura; null si no sirve para invitar.
export function compraDeDocumento(doc) {
  const r = clasificarDocumentoCliente(doc);
  if (r.accion !== 'incluir') return null;
  const lineas = (doc.details?.items || [])
    .map(d => ({ sku: String(d.variant?.code || '').trim(), monto: Number(d.totalAmount) || 0, texto: String(d.variant?.description || '') }))
    .filter(l => l.sku && l.monto > 0 && !RE_NO_PRODUCTO.test(l.texto))
    .sort((a, b) => b.monto - a.monto);
  if (!lineas.length) return null;
  return {
    doc_id: Number(doc.id), cliente_id: Number(doc.client.id) || null, email: r.email,
    nombre: r.contacto.first_name || '', fecha: new Date(Number(doc.emissionDate) * 1000).toISOString().slice(0, 10), lineas,
  };
}

async function documentosEntre(desde, hasta, { env, fetchFn }) {
  const token = String(env.BSALE_ACCESS_TOKEN || '').trim();
  if (!token) throw new Error('BSALE_ACCESS_TOKEN no está configurada en el servidor');
  const rango = `[${Date.parse(desde + 'T00:00:00Z') / 1000},${Date.parse(hasta + 'T23:59:59Z') / 1000}]`;
  const docs = [];
  for (let offset = 0; offset < 2000; offset += 50) {
    const r = await fetchFn(`${BSALE}/documents.json?emissiondaterange=${rango}&expand=[client,document_type,details]&limit=50&offset=${offset}`, { headers: { access_token: token }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Bsale respondió ' + r.status);
    const j = await r.json();
    docs.push(...(j.items || []));
    if ((j.items || []).length < 50 || docs.length >= Number(j.count || 0)) break;
  }
  return docs;
}

// Busca en la tienda el producto de un SKU. Devuelve { producto_id, producto, imagen } o null.
export async function productoPorSku(gql, sku) {
  if (!gql || !/^[\w.\-\/]{2,60}$/.test(sku)) return null;
  const d = await gql(`query($q: String!) { productVariants(first: 1, query: $q) { nodes { product { id title status featuredImage { url } } } } }`, { q: `sku:"${sku}"` });
  const p = d?.productVariants?.nodes?.[0]?.product;
  if (!p || RE_NO_PRODUCTO.test(p.title)) return null;
  return { producto_id: String(p.id).split('/').pop(), producto: p.title, imagen: p.featuredImage?.url || '' };
}

// Crea las invitaciones (sin enviar) de las compras que ya cumplieron los días de espera. Mira una ventana de 3 días para no perder ninguna si un día falla el cron.
export async function prepararInvitaciones(sql, cfg, { env = process.env, fetchFn = fetch, gql, ahora = Date.now() } = {}) {
  const hoy = hoyChile(ahora);
  const hasta = restarDias(hoy, cfg.diasEspera);
  let desde = restarDias(hasta, 2);
  if (cfg.desde && cfg.desde > desde) desde = cfg.desde;
  const cifras = { desde, hasta, documentos: 0, nuevas: 0, sin_producto: 0, repetidas: 0, excluidas: 0 };
  if (desde > hasta) return cifras;
  const docs = await documentosEntre(desde, hasta, { env, fetchFn });
  cifras.documentos = docs.length;
  // Correos con nota de crédito en la misma ventana (o ya suprimidos): no se les pide reseña.
  const conNc = new Set(docs.map(clasificarDocumentoCliente).filter(r => r.motivo === 'nota_de_credito' && r.email).map(r => r.email));
  const inicio = Date.now();
  for (const doc of docs) {
    if (Date.now() - inicio > 35000) break;
    const c = compraDeDocumento(doc);
    if (!c || !correoUtil(c.email)) continue;
    const { rows: [x] } = await sql`
      SELECT (SELECT 1 FROM mk_suppressions WHERE email = ${c.email} LIMIT 1) AS suprimido,
             (SELECT 1 FROM resena_invitaciones WHERE doc_id = ${c.doc_id} OR (email = ${c.email} AND creada_at > ${new Date(ahora - cfg.diasEntreCorreos * DIA).toISOString()}) LIMIT 1) AS repetido`;
    if (x.suprimido || conNc.has(c.email)) { cifras.excluidas++; continue; }
    if (x.repetido) { cifras.repetidas++; continue; }
    let p = null;
    for (const l of c.lineas.slice(0, 3)) { p = await productoPorSku(gql, l.sku).then(v => v && { ...v, sku: l.sku }).catch(() => null); if (p) break; }
    if (!p) { cifras.sin_producto++; continue; }
    const ins = await sql`INSERT INTO resena_invitaciones (token, doc_id, cliente_id, nombre, email, sku, producto, producto_id, imagen, fecha_compra, creada_at)
      VALUES (${randomBytes(18).toString('base64url')}, ${c.doc_id}, ${c.cliente_id}, ${c.nombre}, ${c.email}, ${p.sku}, ${p.producto}, ${p.producto_id}, ${p.imagen}, ${c.fecha}, ${new Date(ahora).toISOString()})
      ON CONFLICT (doc_id) DO NOTHING`;
    if (ins.rowCount !== 0) cifras.nuevas++;
  }
  return cifras;
}

// ---------- Correos ----------

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const miles = n => Number(n || 0).toLocaleString('es-CL');
const LOGO = 'https://www.indexstore.cl/cdn/shop/files/logo_indexstore_2026-02_34769b59-10ae-4632-ba81-95b23b661c6d.png?width=340';

function marco(cuerpo, urlBaja) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#eef1f6;font-family:Arial,Helvetica,sans-serif;color:#15233b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td align="center" style="background:#0b2a4a;padding:16px"><img src="${LOGO}" width="170" alt="IndexStore" style="display:block;border:0"></td></tr>
<tr><td style="padding:22px;font-size:15px;line-height:1.5">${cuerpo}</td></tr>
<tr><td align="center" style="background:#0b2a4a;color:#c9d6ea;font-size:12px;padding:14px">IndexStore · Providencia<br><a href="${esc(urlBaja)}" style="color:#c9d6ea">No quiero más correos</a></td></tr>
</table></td></tr></table></body></html>`;
}

const producto = i => `<table role="presentation" width="100%" style="border:1px solid #dde3ec;border-radius:10px;margin:16px 0"><tr>
${i.imagen ? `<td width="84" style="padding:10px"><img src="${esc(i.imagen)}" width="64" alt="" style="display:block;border:0"></td>` : ''}<td style="padding:10px;font-weight:bold;font-size:14px">${esc(i.producto)}</td></tr></table>`;

export function correoInvitacion(i, cfg, base) {
  const url = `${base}/resena.html?t=${encodeURIComponent(i.token)}`;
  const nombre = String(i.nombre || '').split(' ')[0];
  const estrellas = [1, 2, 3, 4, 5].map(n => `<td align="center" style="padding:0 4px"><a href="${url}&n=${n}" style="text-decoration:none;color:#f5a800;font-size:40px;line-height:1" title="${n} de 5">&#9733;</a><br><span style="font-size:11px;color:#5b6779">${n}</span></td>`).join('');
  const premio = cfg.puntos ? `<p style="font-size:13px;color:#5b6779;text-align:center">Por tu reseña, sea cual sea la nota, ganas ${miles(cfg.puntos)} puntos.</p>` : '';
  const html = marco(`<h1 style="font-size:21px;margin:0 0 8px">${nombre ? esc(nombre) + ', ¿cómo' : '¿Cómo'} te fue con tu compra?</h1>Toca una estrella. Te toma menos de un minuto.${producto(i)}
<table role="presentation" align="center" cellpadding="0" cellspacing="0"><tr>${estrellas}</tr></table>${premio}
<p style="font-size:13px;color:#5b6779;text-align:center">¿Algo no funciona? <a href="${esc(cfg.whatsapp)}" style="color:#1d6fd8">Escríbenos por WhatsApp</a>.</p>`, `${url}&baja=1`);
  return { asunto: `${nombre ? nombre + ', ' : ''}¿cómo te fue con tu compra en IndexStore?`, html, urlBaja: `${base}/api/negocio?recurso=resenas-publico&t=${encodeURIComponent(i.token)}&baja=1` };
}

export function correoPremio(i, cfg, base) {
  const url = `${base}/resena.html?t=${encodeURIComponent(i.token)}`;
  const html = marco(`<h1 style="font-size:22px;margin:0 0 8px">Ganaste ${miles(i.puntos)} puntos</h1>Gracias${i.nombre ? ', ' + esc(String(i.nombre).split(' ')[0]) : ''}. Ya sumamos tus puntos por la reseña de:${producto(i)}
Para usarlos en tu próxima compra en la tienda, da tu RUT al pagar.<p style="font-size:13px;color:#5b6779">¿Dudas? <a href="${esc(cfg.whatsapp)}" style="color:#1d6fd8">Escríbenos por WhatsApp</a>.</p>`, `${url}&baja=1`);
  return { asunto: `Ganaste ${miles(i.puntos)} puntos en IndexStore`, html, urlBaja: `${base}/api/negocio?recurso=resenas-publico&t=${encodeURIComponent(i.token)}&baja=1` };
}

const mandar = (enviar, cfg, para, c) => enviar({ para, nombreRemitente: 'IndexStore', correoRemitente: cfg.remitenteCorreo, asunto: c.asunto, html: c.html, urlBaja: c.urlBaja });

export async function enviarPendientes(sql, cfg, { enviar, base, ahora = Date.now() }) {
  const cifras = { enviadas: 0, errores: 0 };
  if (!cfg.activo) return cifras;
  const { rows: [h] } = await sql`SELECT count(*)::int AS n FROM resena_invitaciones WHERE enviada_at > ${new Date(ahora - DIA + 3600000).toISOString()}`;
  const cupo = Math.max(0, cfg.topeDiario - h.n);
  const { rows } = await sql`SELECT * FROM resena_invitaciones i WHERE estado = 'pendiente' AND NOT EXISTS (SELECT 1 FROM mk_suppressions s WHERE s.email = i.email)
    AND creada_at > ${new Date(ahora - 10 * DIA).toISOString()} ORDER BY id LIMIT ${cupo}`;
  const inicio = Date.now();
  for (const i of rows) {
    if (Date.now() - inicio > 15000) break;
    try {
      await mandar(enviar, cfg, i.email, correoInvitacion(i, cfg, base));
      await sql`UPDATE resena_invitaciones SET estado = 'enviada', enviada_at = ${new Date(ahora).toISOString()}, puntos = ${cfg.puntos}, detalle = NULL WHERE id = ${i.id}`;
      cifras.enviadas++;
    } catch (e) {
      cifras.errores++;
      await sql`UPDATE resena_invitaciones SET detalle = ${String(e.message).slice(0, 200)} WHERE id = ${i.id}`;
      if (e.tipo === 'config' || e.tipo === 'throttle') break;
    }
  }
  return cifras;
}

// ---------- Puntos ----------

// Suma los puntos en Bsale (PUT /clients/points.json, type 0 = aumenta). Solo si están «pendiente» o «error»: la marca se toma antes de llamar para no sumar dos veces.
export async function sumarPuntos(sql, id, { env = process.env, fetchFn = fetch } = {}) {
  const { rows: [i] } = await sql`UPDATE resena_invitaciones SET puntos_estado = 'sumando' WHERE id = ${id} AND puntos > 0 AND cliente_id IS NOT NULL AND puntos_estado IN ('pendiente', 'error') RETURNING *`;
  if (!i) return { ok: false, error: 'No hay puntos pendientes para esta reseña' };
  try {
    const r = await fetchFn(`${BSALE}/clients/points.json`, { method: 'PUT', headers: { access_token: String(env.BSALE_ACCESS_TOKEN || '').trim(), 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 0, clientId: Number(i.cliente_id), points: i.puntos, description: 'Reseña de producto (ERP)', orderId: 'resena-' + i.id }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Bsale respondió ' + r.status + ' ' + String(await r.text().catch(() => '')).slice(0, 120));
    await sql`UPDATE resena_invitaciones SET puntos_estado = 'sumados', detalle = NULL WHERE id = ${id}`;
    return { ok: true, invitacion: i };
  } catch (e) {
    // Un corte de red no dice si Bsale alcanzó a sumar: queda «revisar» y no se reintenta solo.
    const estado = /^Bsale respondió/.test(e.message) ? 'error' : 'revisar';
    await sql`UPDATE resena_invitaciones SET puntos_estado = ${estado}, detalle = ${String(e.message).slice(0, 200)} WHERE id = ${id}`;
    return { ok: false, error: e.message };
  }
}

// ---------- Página pública ----------

export async function darDeBaja(sql, i) {
  await sql`INSERT INTO mk_suppressions (email, reason, detail) VALUES (${i.email}, 'unsubscribe', 'correo de reseñas') ON CONFLICT (email) DO NOTHING`;
  await sql`UPDATE mk_contacts SET status = 'unsubscribed', unsubscribed_at = COALESCE(unsubscribed_at, now()) WHERE email = ${i.email} AND status IN ('subscribed', 'pending')`;
  await sql`UPDATE resena_invitaciones SET estado = 'omitida' WHERE email = ${i.email} AND estado = 'pendiente'`;
}

async function invitacionDe(sql, token) {
  if (!/^[\w-]{16,40}$/.test(String(token || ''))) return null;
  const { rows: [i] } = await sql`SELECT * FROM resena_invitaciones WHERE token = ${token}`;
  return i || null;
}

export async function responderResena(sql, cuerpo, deps) {
  const i = await invitacionDe(sql, cuerpo?.t);
  if (!i) return { status: 404, cuerpo: { error: 'Este enlace no es válido' } };
  const nota = Number(cuerpo.nota);
  const comentario = String(cuerpo.comentario || '').trim().slice(0, 2000);
  const nombre = String(cuerpo.nombre || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  if (![1, 2, 3, 4, 5].includes(nota)) return { status: 400, cuerpo: { error: 'Elige de 1 a 5 estrellas' } };
  if (comentario.length < 3) return { status: 400, cuerpo: { error: 'Cuéntanos en una frase cómo te fue' } };
  if (!nombre) return { status: 400, cuerpo: { error: 'Escribe tu nombre' } };
  const { rows: [r] } = await sql`UPDATE resena_invitaciones SET estado = 'respondida', respondida_at = now(), nota = ${nota}, comentario = ${comentario}, nombre_publico = ${nombre},
      puntos_estado = CASE WHEN puntos > 0 THEN 'pendiente' ELSE NULL END
    WHERE id = ${i.id} AND estado IN ('enviada', 'pendiente') RETURNING *`;
  if (!r) return { status: 409, cuerpo: { error: 'Esta reseña ya fue enviada. Gracias.' } };
  const cfg = await leerConfig(sql);
  let sumados = false;
  if (cfg.sumarPuntos && r.puntos > 0) {
    const s = await sumarPuntos(sql, r.id, deps);
    sumados = s.ok;
    if (s.ok) await mandar(deps.enviar, cfg, r.email, correoPremio(r, cfg, deps.base)).catch(e => console.error('[resenas] premio', e.message));
  }
  if (nota <= 3 && cfg.avisoCorreo && deps.avisar) {
    await deps.avisar({ to: cfg.avisoCorreo, subject: `Reseña con nota ${nota} de 5: revisar`, html: `<p><b>${esc(nombre)}</b> calificó con ${nota} de 5 «${esc(r.producto)}».</p><p>${esc(comentario)}</p><p><a href="${deps.base}/resenas-clientes.html">Ver en el ERP</a></p>` }).catch(e => console.error('[resenas] aviso', e.message));
  }
  return { status: 200, cuerpo: { ok: true, puntos: r.puntos, sumados } };
}

export async function manejarResenasPublico(req, res, deps) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const sql = await deps.getSql();
    await deps.asegurarMailing(sql);
    await asegurarTablasResenas(sql);
    const baja = req.query.baja === '1';
    if (req.method === 'GET') {
      const i = await invitacionDe(sql, req.query.t);
      // Un GET nunca cambia nada: los escáneres de correo abren los enlaces solos.
      if (!i) return res.status(404).json({ error: 'Este enlace no es válido' });
      return res.status(200).json({ producto: i.producto, imagen: i.imagen, nombre: String(i.nombre || '').split(' ')[0], respondida: i.estado === 'respondida', puntos: i.puntos, whatsapp: (await leerConfig(sql)).whatsapp });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (baja || req.body?.baja) {
      const i = await invitacionDe(sql, req.query.t || req.body?.t);
      if (!i) return res.status(404).json({ error: 'Este enlace no es válido' });
      await darDeBaja(sql, i);
      return res.status(200).json({ ok: true, baja: true });
    }
    const r = await responderResena(sql, req.body || {}, deps);
    return res.status(r.status).json(r.cuerpo);
  } catch (e) {
    console.error('[resenas-publico]', e.message);
    return res.status(500).json({ error: 'No pudimos guardar tu respuesta. Intenta de nuevo en unos minutos.' });
  }
}

// ---------- Judge.me ----------

export async function publicarEnJudgeMe(sql, id, { env = process.env, fetchFn = fetch } = {}) {
  const token = String(env.JUDGEME_PRIVATE_TOKEN || '').trim();
  const tienda = String(env.SHOPIFY_STORE_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!token || !tienda) return { ok: false, error: 'Falta JUDGEME_PRIVATE_TOKEN en Vercel (Judge.me > Settings > Integrations > View API token)' };
  const { rows: [i] } = await sql`UPDATE resena_invitaciones SET publicada_at = now() WHERE id = ${id} AND estado = 'respondida' AND publicada_at IS NULL RETURNING *`;
  if (!i) return { ok: false, error: 'Esta reseña no está pendiente de publicar' };
  try {
    const r = await fetchFn(`https://judge.me/api/v1/reviews?api_token=${encodeURIComponent(token)}&shop_domain=${encodeURIComponent(tienda)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shop_domain: tienda, platform: 'shopify', id: Number(i.producto_id), name: i.nombre_publico, email: i.email, rating: i.nota, body: i.comentario }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Judge.me respondió ' + r.status);
    return { ok: true };
  } catch (e) {
    await sql`UPDATE resena_invitaciones SET publicada_at = NULL, detalle = ${String(e.message).slice(0, 200)} WHERE id = ${id}`;
    return { ok: false, error: e.message };
  }
}

// ---------- Cron y pantalla ----------

export async function correrCron(sql, deps) {
  const cfg = await leerConfig(sql);
  if (!cfg.activo) return { ok: true, apagado: true };
  const preparadas = await prepararInvitaciones(sql, cfg, deps);
  return { ok: true, preparadas, envio: await enviarPendientes(sql, cfg, deps) };
}

export async function manejarResenasAdmin(req, res, sesion, deps) {
  try {
    const sql = await deps.getSql();
    await deps.asegurarMailing(sql);
    await asegurarTablasResenas(sql);
    const accion = String(req.query.accion || '');
    const esAdmin = sesion?.rol === 'admin';
    if (req.method === 'GET') {
      const cfg = await leerConfig(sql);
      const { rows } = await sql`SELECT id, nombre, email, producto, fecha_compra, estado, enviada_at, nota, comentario, puntos, puntos_estado, publicada_at, detalle FROM resena_invitaciones ORDER BY id DESC LIMIT 300`;
      const { rows: [r] } = await sql`SELECT count(*) FILTER (WHERE enviada_at IS NOT NULL)::int AS enviadas, count(*) FILTER (WHERE estado = 'respondida')::int AS respondidas,
        round(avg(nota), 1) AS promedio, count(*) FILTER (WHERE estado = 'respondida' AND publicada_at IS NULL)::int AS por_publicar, count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes FROM resena_invitaciones`;
      return res.status(200).json({ config: cfg, resumen: r, filas: rows, admin: esAdmin, judgeme: !!(process.env.JUDGEME_PRIVATE_TOKEN || '').trim() });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (!esAdmin) return res.status(403).json({ error: 'Esta acción requiere rol de administrador' });
    const b = req.body || {};
    if (accion === 'config') return res.status(200).json({ config: await guardarConfig(sql, b, hoyChile()) });
    const cfg = await leerConfig(sql);
    // Prepara la lista de a quién se le escribiría. NO envía nada.
    if (accion === 'preparar') return res.status(200).json(await prepararInvitaciones(sql, cfg, deps));
    if (accion === 'omitir') {
      await sql`UPDATE resena_invitaciones SET estado = 'omitida' WHERE id = ${Number(b.id) || 0} AND estado = 'pendiente'`;
      return res.status(200).json({ ok: true });
    }
    if (accion === 'prueba') {
      const para = correoSimple(sesion.email);
      if (!para) return res.status(400).json({ error: 'Tu usuario no tiene correo' });
      const ejemplo = { token: 'prueba-no-valida-000000', nombre: 'Camila', producto: 'Cargador de ejemplo para notebook', imagen: '', puntos: cfg.puntos };
      const c = correoInvitacion(ejemplo, cfg, deps.base);
      await mandar(deps.enviar, cfg, para, { ...c, asunto: '[Prueba] ' + c.asunto });
      return res.status(200).json({ ok: true, para });
    }
    if (accion === 'puntos') {
      const r = await sumarPuntos(sql, Number(b.id) || 0, deps);
      if (r.ok) await mandar(deps.enviar, cfg, r.invitacion.email, correoPremio(r.invitacion, cfg, deps.base)).catch(e => console.error('[resenas] premio', e.message));
      return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : { error: r.error });
    }
    if (accion === 'publicar') {
      const r = await publicarEnJudgeMe(sql, Number(b.id) || 0, deps);
      return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : { error: r.error });
    }
    return res.status(400).json({ error: 'Acción desconocida' });
  } catch (e) {
    console.error('[resenas]', e.message);
    return res.status(500).json({ error: e.message });
  }
}
