// /lib/cupon-web.js
// Cupón de envío gratis de la ventana de la tienda (indexstore.cl).
//   ?recurso=cupon-web-publico  POST {correo} → crea un código único en Shopify que dura 24 horas y lo envía por correo.
//                               GET ?baja=TOKEN → la persona pide no recibir el recordatorio.
//   ?recurso=cupon-web-cron     (CRON_SECRET) a las 12 horas, si no lo usó, envía un único recordatorio.
// Un cupón por correo. Los correos se guardan solo para esto: no se suman a ninguna lista de marketing.

import crypto from 'node:crypto';
import { obtenerAcceso, graphql } from './mailing/shopify-clientes.js';
import { generarCodigo } from './mailing/cupon-datos.js';
import { origenPermitidoFormularios } from './formularios.js';
import { limitarDb, ipCliente } from './seguridad.js';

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
const LOGO = 'https://indexstore.cl/cdn/shop/files/logo_indexstore_2026-02_34769b59-10ae-4632-ba81-95b23b661c6d.png?v=1774564456&width=500';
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

export async function enviarRecordatorios(sql, { enviarCorreo, shopify = SHOPIFY, ahora = Date.now() }) {
  const limiteCreado = new Date(ahora - HORAS_RECORDATORIO * HORA_MS).toISOString();
  const minimoVence = new Date(ahora + HORA_MS).toISOString();
  const { rows } = await sql`
    SELECT id, correo, codigo, shopify_id, token, vence_en FROM cupon_web
    WHERE recordatorio_en IS NULL AND usado_en IS NULL AND NOT sin_recordatorio AND correo_enviado_en IS NOT NULL
      AND creado_en <= ${limiteCreado} AND vence_en > ${minimoVence}
    ORDER BY creado_en LIMIT 30`;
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

// ── HTTP ──
export async function manejarCuponWebPublico(req, res, { getSql, enviarCorreo }) {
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
    return res.status(200).json({ ok: true, ...(await enviarRecordatorios(sql, { enviarCorreo })) });
  } catch (err) {
    return res.status(200).json({ error: 'Error enviando recordatorios', detail: String(err.message || err).slice(0, 300) });
  }
}
