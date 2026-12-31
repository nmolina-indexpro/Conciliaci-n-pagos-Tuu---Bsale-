// /lib/cupon-web.js
// Cupón de envío gratis de la ventana de la tienda (indexstore.cl).
//   ?recurso=cupon-web-publico  POST {correo} → crea un código único en Shopify que dura 24 horas y lo envía por correo.
//                               GET ?baja=TOKEN → la persona pide no recibir el recordatorio. POST {evento:'vista'} → la ventana se mostró.
//                               GET ?admin=1 (sesión con la página cupon-web.html) → resultados para Sitio Web > Cupón de envío.
//   ?recurso=cupon-web-cron     (CRON_SECRET) si no lo usó, envía un único recordatorio: a las 12 horas, o movido para no llegar de noche.
// Un cupón por correo. Los correos se guardan solo para esto: no se suman a ninguna lista de marketing.

import crypto from 'node:crypto';
import { obtenerAcceso, graphql } from './mailing/shopify-clientes.js';
import { generarCodigo } from './mailing/cupon-datos.js';
import { origenPermitidoFormularios } from './formularios.js';
import { limitarDb, limitarMemoria, ipCliente } from './seguridad.js';
import { usuarioDesdeRequest } from './auth-node.js';
import { paginasEfectivas } from './paginas-perfil.js';

export const HORAS_VIGENCIA = 24;
export const HORAS_RECORDATORIO = 12;
export const TARIFA_MAXIMA = 2490; // el envío en la Región Metropolitana; en regiones parte más caro, así el código solo sirve en la RM
const TIENDA = 'https://indexstore.cl';
const URL_ERP = 'https://erp.indexstore.cl';
const RESPONDER_A = 'soporteapp@indexstore.cl';
const HORA_MS = 3600_000;

let tablaLista = false;
export async function asegurarTablaCuponWeb(sql) {
  if (tablaLista) return;
  await sql`CREATE TABLE IF NOT EXISTS cupon_web (
    id SERIAL PRIMARY KEY, correo TEXT NOT NULL UNIQUE, codigo TEXT, shopify_id TEXT, token TEXT NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL, vence_en TIMESTAMPTZ NOT NULL, correo_enviado_en TIMESTAMPTZ,
    recordatorio_en TIMESTAMPTZ, usado_en TIMESTAMPTZ, sin_recordatorio BOOLEAN NOT NULL DEFAULT false
  )`;
  await sql`ALTER TABLE cupon_web ADD COLUMN IF NOT EXISTS pedido TEXT, ADD COLUMN IF NOT EXISTS pedido_monto NUMERIC, ADD COLUMN IF NOT EXISTS pedido_en TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS pedido_sin_cupon TEXT`;
  await sql`CREATE TABLE IF NOT EXISTS cupon_web_vistas (dia DATE PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)`;
  tablaLista = true;
}

export function normalizarCorreo(v) {
  const c = String(v ?? '').trim().toLowerCase();
  return c.length <= 254 && /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/.test(c) ? c : null;
}

export function fechaHora(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month} a las ${p.hour}:${p.minute}`;
}

// Cabecera del correo, en este orden: foto del técnico, tres características y logo. Pensada para Outlook de escritorio:
// anchos en atributos, <br> bajo cada icono (ignora display:block) y botón dentro de una celda (ignora el padding de los enlaces).
const FOTO_TECNICO = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/home-tecnico-indexstore.jpg?v=1798401332';
const LOGO = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/logo_indexstore_2026-02_34769b59-10ae-4632-ba81-95b23b661c6d.png?v=1774564456&width=500';
const CARACTERISTICAS = [['stock', 'Stock en todo Chile'], ['garantia', 'Garantía y respaldo'], ['soporte', 'Soporte experto']];
function cabecera() {
  const celdas = CARACTERISTICAS.map(([icono, texto]) => `<td width="33%" align="center" valign="top" style="padding:0 4px;text-align:center;font-size:13px;line-height:1.4;color:#14213d"><img src="${URL_ERP}/correo/${icono}.png" width="32" height="32" alt="" style="border:0"><br>${texto}</td>`).join('');
  return `<tr><td style="font-size:0;line-height:0"><img src="${FOTO_TECNICO}" width="480" alt="Técnico de IndexStore reparando un notebook" style="display:block;width:100%;height:auto;border:0"></td></tr>
<tr><td style="padding:16px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${celdas}</tr></table></td></tr>
<tr><td align="center" style="padding:16px 24px;border-top:1px solid #e3e7f1"><img src="${LOGO}" width="230" height="52" alt="IndexStore" style="border:0"></td></tr>`;
}

export function correoCupon({ codigo, vence, token, recordatorio = false, ahora = Date.now() }) {
  const horas = Math.max(1, Math.round((vence - ahora) / HORA_MS));
  const asunto = recordatorio ? `Te quedan ${horas} horas de envío gratis` : 'Tu envío gratis en la Región Metropolitana (24 horas)';
  const titulo = recordatorio ? 'Todavía puedes usar tu envío gratis' : 'Aquí está tu envío gratis';
  const bajada = recordatorio ? `Te quedan cerca de ${horas} horas: vence el ${fechaHora(vence)}.` : `Dura 24 horas: úsalo hasta el ${fechaHora(vence)}.`;
  const enlace = `${TIENDA}/discount/${encodeURIComponent(codigo)}?redirect=/collections/all`;
  const baja = `${URL_ERP}/api/negocio?recurso=cupon-web-publico&baja=${token}`;
  const condiciones = 'Solo despacho en la Región Metropolitana. Un cupón por cliente. Sirve para cualquier producto de la tienda.';
  const html = `<div style="background:#eef1f8;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="480" align="center" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:480px;margin:0 auto;background:#ffffff">
${cabecera()}
<tr><td align="center" bgcolor="#0b1020" style="padding:32px 24px;background:#0b1020;color:#ffffff;text-align:center">
<h1 style="margin:0 0 10px;font-size:26px;line-height:1.2;color:#ffffff">${titulo}</h1>
<p style="margin:0 0 20px;font-size:15px;color:#c3cbe4">${bajada}</p>
<p style="margin:0 0 20px;padding:14px;border:1px dashed #5b668f;font-size:22px;font-weight:bold;letter-spacing:2px;color:#ffffff">${codigo}</p>
<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td bgcolor="#8cc63f" style="padding:14px 26px;border-radius:10px;background:#8cc63f"><a href="${enlace}" style="color:#0b1020;text-decoration:none;font-weight:bold;font-size:16px">Comprar con envío gratis</a></td></tr></table>
<p style="margin:20px 0 0;font-size:12px;color:#8e98bd">${condiciones}</p>
</td></tr></table>
<p style="max-width:480px;margin:12px auto 0;font-size:11px;color:#6b7280;text-align:center">Recibes este correo porque pediste el cupón en indexstore.cl.${recordatorio ? '' : ` <a href="${baja}" style="color:#6b7280">No quiero recordatorio</a>.`}</p>
</div>`;
  const texto = `${titulo}\n${bajada}\nCódigo: ${codigo}\nComprar: ${enlace}\n${condiciones}${recordatorio ? '' : `\nNo quiero recordatorio: ${baja}`}`;
  return { asunto, html, texto };
}

// ── Shopify ──
async function conShopify(consulta, variables) {
  const acceso = await obtenerAcceso(process.env, fetch);
  if (!acceso) throw new Error('Shopify no está configurado');
  return graphql(acceso, consulta, variables, fetch, (ms) => new Promise((r) => setTimeout(r, ms)));
}

export function datosCodigo({ codigo, desde, vence }) {
  return {
    title: `Cupón web 24h: ${codigo}`, code: codigo, startsAt: new Date(desde).toISOString(), endsAt: new Date(vence).toISOString(),
    usageLimit: 1, appliesOncePerCustomer: true, customerSelection: { all: true },
    destination: { countries: { add: ['CL'] } }, maximumShippingPrice: String(TARIFA_MAXIMA),
    combinesWith: { productDiscounts: true, orderDiscounts: false, shippingDiscounts: false },
  };
}

export const SHOPIFY = {
  async crear(datos) {
    const r = await conShopify(`mutation($d: DiscountCodeFreeShippingInput!) { discountCodeFreeShippingCreate(freeShippingCodeDiscount: $d) { codeDiscountNode { id } userErrors { message } } }`, { d: datosCodigo(datos) });
    const nodo = r?.discountCodeFreeShippingCreate;
    if (!nodo?.codeDiscountNode?.id) throw new Error('Shopify rechazó el cupón: ' + (nodo?.userErrors || []).map((e) => e.message).join(' · '));
    return nodo.codeDiscountNode.id;
  },
  async usado(shopifyId) {
    const r = await conShopify(`query($id: ID!) { codeDiscountNode(id: $id) { codeDiscount { ... on DiscountCodeFreeShipping { asyncUsageCount } } } }`, { id: shopifyId });
    return (r?.codeDiscountNode?.codeDiscount?.asyncUsageCount || 0) > 0;
  },
};

// ── Lógica ──
export async function pedirCupon(sql, correo, { enviarCorreo, shopify = SHOPIFY, ahora = Date.now() }) {
  const token = crypto.randomBytes(16).toString('hex');
  const vence = ahora + HORAS_VIGENCIA * HORA_MS;
  const creado = new Date(ahora).toISOString();
  const venceIso = new Date(vence).toISOString();
  const alta = await sql`INSERT INTO cupon_web (correo, token, creado_en, vence_en) VALUES (${correo}, ${token}, ${creado}, ${venceIso}) ON CONFLICT (correo) DO NOTHING RETURNING id`;
  if (!alta.rows.length) {
    const { rows } = await sql`SELECT vence_en, usado_en FROM cupon_web WHERE correo = ${correo}`;
    const previo = rows[0];
    // Sin devolver el código: cualquiera puede escribir un correo ajeno.
    return previo && !previo.usado_en && new Date(previo.vence_en).getTime() > ahora
      ? { estado: 'ya_enviado', vence: new Date(previo.vence_en).getTime() }
      : { estado: 'ya_usado' };
  }
  const id = alta.rows[0].id;
  const codigo = generarCodigo('ENVIO');
  try {
    const shopifyId = await shopify.crear({ codigo, desde: ahora, vence });
    await sql`UPDATE cupon_web SET codigo = ${codigo}, shopify_id = ${shopifyId} WHERE id = ${id}`;
  } catch (err) {
    await sql`DELETE FROM cupon_web WHERE id = ${id}`; // para que pueda volver a intentarlo
    throw err;
  }
  const correoArmado = correoCupon({ codigo, vence, token, ahora });
  const envio = await enviarCorreo({ para: correo, ...correoArmado, responderA: RESPONDER_A, nombreRemitente: 'IndexStore' });
  if (envio?.enviado) await sql`UPDATE cupon_web SET correo_enviado_en = ${creado} WHERE id = ${id}`;
  else console.error('cupon-web: no se pudo enviar el correo:', String(envio?.motivo || '').slice(0, 200));
  return { estado: 'ok', codigo, vence, correo: !!envio?.enviado };
}

// El recordatorio solo sale entre las 9:00 y las 22:00 de Chile. Si las 12 horas caen de noche, espera a las 9:00; si a esa
// hora quedarían menos de 3 horas de cupón, se adelanta a las 21:00 de la noche anterior.
function minutosChile(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
const deDia = (ms) => minutosChile(ms) >= 9 * 60 && minutosChile(ms) < 22 * 60;

export function momentoRecordatorio(creado) {
  const base = creado + HORAS_RECORDATORIO * HORA_MS;
  const min = minutosChile(base);
  if (min >= 9 * 60 && min <= 21 * 60 + 45) return base; // 21:45 es la última pasada del cron antes de las 22:00
  const manana = base + (min > 12 * 60 ? 33 * 60 - min : 9 * 60 - min) * 60_000;
  return creado + HORAS_VIGENCIA * HORA_MS - manana >= 3 * HORA_MS ? manana : manana - 12 * HORA_MS;
}

export async function enviarRecordatorios(sql, { enviarCorreo, shopify = SHOPIFY, ahora = Date.now() }) {
  if (!deDia(ahora)) return { revisados: 0, enviados: 0, usados: 0, errores: 0 };
  const limiteCreado = new Date(ahora - 8 * HORA_MS).toISOString(); // lo más temprano que puede adelantarse
  const minimoVence = new Date(ahora + HORA_MS).toISOString();
  const { rows: candidatos } = await sql`
    SELECT id, correo, codigo, shopify_id, token, creado_en, vence_en FROM cupon_web
    WHERE recordatorio_en IS NULL AND usado_en IS NULL AND NOT sin_recordatorio AND correo_enviado_en IS NOT NULL
      AND creado_en <= ${limiteCreado} AND vence_en > ${minimoVence}
    ORDER BY creado_en LIMIT 500`;
  const rows = candidatos.filter((f) => momentoRecordatorio(new Date(f.creado_en).getTime()) <= ahora).slice(0, 30);
  const resultado = { revisados: rows.length, enviados: 0, usados: 0, errores: 0 };
  for (const f of rows) {
    try {
      if (await shopify.usado(f.shopify_id)) {
        await sql`UPDATE cupon_web SET usado_en = ${new Date(ahora).toISOString()} WHERE id = ${f.id}`;
        resultado.usados++;
        continue;
      }
      // Se marca ANTES de enviar: dos ejecuciones a la vez no mandan dos correos.
      const toma = await sql`UPDATE cupon_web SET recordatorio_en = ${new Date(ahora).toISOString()} WHERE id = ${f.id} AND recordatorio_en IS NULL RETURNING id`;
      if (!toma.rows.length) continue;
      const armado = correoCupon({ codigo: f.codigo, vence: new Date(f.vence_en).getTime(), token: f.token, recordatorio: true, ahora });
      const envio = await enviarCorreo({ para: f.correo, ...armado, responderA: RESPONDER_A, nombreRemitente: 'IndexStore' });
      if (envio?.enviado) resultado.enviados++; else resultado.errores++;
    } catch (err) {
      resultado.errores++; // si no se puede saber si lo usó, no se envía: se reintenta en la próxima pasada
      console.error('cupon-web recordatorio:', String(err.message || err).slice(0, 200));
    }
  }
  return resultado;
}

// ── Medición (Sitio Web > Cupón de envío) ──
const INTERNOS = /@(indexstore\.cl|indexpro\.cl|daxis\.cl)$/; // pruebas del equipo: se muestran, pero no suman

export async function contarVista(sql, ahora = Date.now()) {
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(ahora));
  await sql`INSERT INTO cupon_web_vistas (dia, n) VALUES (${dia}, 1) ON CONFLICT (dia) DO UPDATE SET n = cupon_web_vistas.n + 1`;
}

export async function pedidosDesde(desde) {
  const consulta = `query($q: String!, $c: String) { orders(first: 100, after: $c, query: $q, sortKey: CREATED_AT) { pageInfo { hasNextPage endCursor } nodes { name createdAt cancelledAt email discountCodes currentTotalPriceSet { shopMoney { amount } } } } }`;
  const lista = [];
  let cursor = null;
  for (let pagina = 0; pagina < 15; pagina++) {
    const r = await conShopify(consulta, { q: `created_at:>='${new Date(desde).toISOString()}'`, c: cursor });
    lista.push(...(r?.orders?.nodes || []));
    if (!r?.orders?.pageInfo?.hasNextPage) break;
    cursor = r.orders.pageInfo.endCursor;
  }
  return lista;
}

// Anota en cada correo el pedido donde usó su código o, si compró sin usarlo, ese otro pedido.
export async function cruzarPedidos(sql, pedidos) {
  const { rows } = await sql`SELECT id, correo, codigo, creado_en, pedido FROM cupon_web WHERE codigo IS NOT NULL`;
  for (const f of rows) {
    if (f.pedido) continue;
    const validos = pedidos.filter((p) => !p.cancelledAt && new Date(p.createdAt) >= new Date(f.creado_en));
    const con = validos.find((p) => (p.discountCodes || []).some((c) => String(c).toUpperCase() === f.codigo));
    if (con) {
      await sql`UPDATE cupon_web SET pedido = ${con.name}, pedido_monto = ${Number(con.currentTotalPriceSet?.shopMoney?.amount) || 0}, pedido_en = ${con.createdAt}, usado_en = COALESCE(usado_en, ${con.createdAt}), pedido_sin_cupon = NULL WHERE id = ${f.id}`;
      continue;
    }
    const sin = validos.find((p) => String(p.email || '').toLowerCase() === f.correo);
    if (sin) await sql`UPDATE cupon_web SET pedido_sin_cupon = ${sin.name} WHERE id = ${f.id}`;
  }
}

export async function informeCupon(sql, ahora = Date.now()) {
  const { rows } = await sql`SELECT correo, codigo, creado_en, vence_en, correo_enviado_en, recordatorio_en, sin_recordatorio, usado_en, pedido, pedido_monto, pedido_en, pedido_sin_cupon FROM cupon_web ORDER BY creado_en DESC LIMIT 1000`;
  const { rows: vistas } = await sql`SELECT COALESCE(SUM(n), 0)::int AS n FROM cupon_web_vistas`;
  const filas = rows.map((f) => ({
    ...f, prueba: INTERNOS.test(f.correo),
    estado: f.usado_en ? 'usado' : new Date(f.vence_en).getTime() > ahora ? 'vigente' : 'vencido',
  }));
  const reales = filas.filter((f) => !f.prueba);
  const usados = reales.filter((f) => f.usado_en);
  const trasRecordatorio = usados.filter((f) => f.recordatorio_en && new Date(f.pedido_en || f.usado_en) > new Date(f.recordatorio_en));
  return {
    resumen: {
      vistas: vistas[0]?.n || 0, correos: reales.length, usados: usados.length, antesRecordatorio: usados.length - trasRecordatorio.length,
      trasRecordatorio: trasRecordatorio.length, recordatorios: reales.filter((f) => f.recordatorio_en).length,
      sinCupon: reales.filter((f) => !f.usado_en && f.pedido_sin_cupon).length,
      venta: usados.reduce((t, f) => t + Number(f.pedido_monto || 0), 0), costoEnvios: usados.length * TARIFA_MAXIMA,
      pruebas: filas.length - reales.length,
    },
    filas,
  };
}

async function puedeVer(sql, sesion) {
  if (sesion.rol === 'admin') return true;
  const { rows } = await sql`SELECT p.paginas FROM usuarios u LEFT JOIN perfiles p ON p.id = u.perfil_id WHERE u.id = ${sesion.uid}`;
  const paginas = rows[0] && Array.isArray(rows[0].paginas) ? paginasEfectivas(rows[0].paginas) : null;
  return !Array.isArray(paginas) || paginas.includes('cupon-web.html'); // mismo criterio que middleware.ts
}

async function manejarInforme(req, res, { getSql }) {
  res.setHeader('Cache-Control', 'no-store');
  const sesion = usuarioDesdeRequest(req);
  if (!sesion) return res.status(401).json({ error: 'No hay sesión activa' });
  try {
    const sql = await getSql(); await asegurarTablaCuponWeb(sql);
    if (!(await puedeVer(sql, sesion))) return res.status(403).json({ error: 'Sin permiso' });
    let aviso = null;
    try {
      const { rows } = await sql`SELECT MIN(creado_en) AS desde FROM cupon_web WHERE pedido IS NULL`;
      if (rows[0]?.desde) await cruzarPedidos(sql, await pedidosDesde(rows[0].desde));
    } catch (err) {
      aviso = 'No se pudieron leer los pedidos de Shopify: se muestra lo último guardado.';
      console.error('cupon-web informe:', String(err.message || err).slice(0, 200));
    }
    const ahora = Date.now();
    const ejemplo = { codigo: 'ENVIO-EJEMP', token: '0'.repeat(32), ahora };
    return res.status(200).json({
      ...(await informeCupon(sql, ahora)), aviso,
      correos: {
        primero: correoCupon({ ...ejemplo, vence: ahora + HORAS_VIGENCIA * HORA_MS }),
        recordatorio: correoCupon({ ...ejemplo, vence: ahora + HORAS_RECORDATORIO * HORA_MS, recordatorio: true }),
      },
    });
  } catch (err) {
    console.error('cupon-web informe:', String(err.message || err).slice(0, 300));
    return res.status(200).json({ error: 'No se pudo armar el informe' });
  }
}

// ── HTTP ──
export async function manejarCuponWebPublico(req, res, { getSql, enviarCorreo }) {
  if (req.method === 'GET' && req.query.admin) return manejarInforme(req, res, { getSql });
  const baja = req.query.baja;
  if (req.method === 'GET' && baja) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!/^[a-f0-9]{32}$/.test(baja)) return res.status(400).send('Enlace no válido');
    const sql = await getSql(); await asegurarTablaCuponWeb(sql);
    await sql`UPDATE cupon_web SET sin_recordatorio = true WHERE token = ${baja}`;
    return res.status(200).send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>IndexStore</title><p style="font-family:sans-serif;padding:24px">Listo: no te enviaremos el recordatorio. Tu cupón sigue vigente hasta su vencimiento.</p>');
  }

  const origin = req.headers?.origin;
  const permitido = origenPermitidoFormularios(req, origin);
  if (permitido) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.status(permitido ? 204 : 403).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });
  if (!permitido) return res.status(403).json({ error: 'Origen no permitido' });
  if (req.body?.sitio) return res.status(200).json({ estado: 'ya_enviado' }); // campo trampa: solo lo llena un robot
  if (req.body?.evento === 'vista') {
    if (limitarMemoria(`cupon-web-vista:${ipCliente(req)}`, 20, 3600000).permitido) {
      try { const sql = await getSql(); await asegurarTablaCuponWeb(sql); await contarVista(sql); } catch (err) { console.error('cupon-web vista:', String(err.message || err).slice(0, 200)); }
    }
    return res.status(200).json({ ok: true });
  }
  const correo = normalizarCorreo(req.body?.correo);
  if (!correo) return res.status(400).json({ error: 'Revisa tu correo' });
  try {
    const sql = await getSql(); await asegurarTablaCuponWeb(sql);
    const porIp = await limitarDb(sql, `cupon-web:${ipCliente(req)}`, 5, 3600);
    const delDia = await limitarDb(sql, 'cupon-web:total', 150, 86400); // tope de correos diarios ante abuso
    if (!porIp.permitido || !delDia.permitido) return res.status(429).json({ error: 'Demasiados intentos. Prueba más tarde.' });
    return res.status(200).json(await pedirCupon(sql, correo, { enviarCorreo }));
  } catch (err) {
    console.error('cupon-web:', String(err.message || err).slice(0, 300));
    return res.status(502).json({ error: 'No pudimos crear tu cupón. Intenta de nuevo en unos minutos.' });
  }
}

export async function manejarCuponWebCron(req, res, { getSql, enviarCorreo }) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || (req.headers.authorization || '') !== `Bearer ${secreto}`) return res.status(401).json({ error: 'No autorizado' });
  try {
    const sql = await getSql(); await asegurarTablaCuponWeb(sql);
    const recordatorios = await enviarRecordatorios(sql, { enviarCorreo });
    // Resumen semanal de los lunes a las 14:00 (lib/cupon-web-resumen.js). Si falla, no afecta a los recordatorios.
    let resumen = null;
    try {
      const { resumenSiToca } = await import('./cupon-web-resumen.js');
      resumen = await resumenSiToca(sql, { enviarCorreo });
    } catch (err) {
      console.error('cupon-web resumen semanal:', String(err.message || err).slice(0, 200));
    }
    return res.status(200).json({ ok: true, ...recordatorios, resumen });
  } catch (err) {
    return res.status(200).json({ error: 'Error enviando recordatorios', detail: String(err.message || err).slice(0, 300) });
  }
}
