// /lib/atencion-correo.js
// Correo para el cliente con lo compatible con su equipo, para que lo guarde (Atención en mesón). Se arma entero en el servidor con la misma hoja que ve en
// el mesón (public/atencion-hoja.js): del navegador solo llega el modelo, la dirección y qué se eligió. Puro (se prueba en Node).
import HOJA from '../public/atencion-hoja.js';
import ATENCION from '../public/atencion-calculo.js';

const LOGO = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/logo_indexstore_2026-02_34769b59-10ae-4632-ba81-95b23b661c6d.png?width=400';
const WHATSAPP = '56993155114';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const segura = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);

function fila(o) {
  const url = segura(o.url), imagen = segura(o.imagen);
  return `<tr>
    <td width="84" style="padding:10px 12px 10px 0;border-bottom:1px solid #e6ebf2;vertical-align:top;">${imagen ? `<img src="${esc(imagen)}" alt="" width="72" height="72" style="display:block;width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid #e0e5ea;">` : ''}</td>
    <td style="padding:10px 0;border-bottom:1px solid #e6ebf2;vertical-align:top;font-size:14px;line-height:1.4;color:#1b2a41;">
      <b>${esc(o.nombre)}</b>${o.elegido ? ' <span style="font-size:11px;font-weight:700;color:#0b57d0;">· Elegido</span>' : ''}
      ${o.detalle ? `<div style="font-size:12px;color:#5b6b86;">${esc(o.detalle)}</div>` : ''}
      <div style="font-size:12px;color:#5b6b86;">Código ${esc(o.sku)}${url ? ` · <a href="${esc(url)}" style="color:#0b57d0;">Ver en la tienda</a>` : ''}</div></td>
    <td style="padding:10px 0 10px 12px;border-bottom:1px solid #e6ebf2;vertical-align:top;text-align:right;white-space:nowrap;font-size:16px;font-weight:700;color:#1b2a41;">${ATENCION.pesos(o.precio)}</td></tr>`;
}

// hoja = HOJA.armar(equipo, elegidos); fecha = 'DD-MM-AAAA'.
export function correoEquipo({ hoja, fecha }) {
  const modelo = hoja.modelo;
  const wa = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(`Hola, tengo un ${modelo} y quiero consultar por un repuesto o mantención.`)}`;
  const secciones = hoja.secciones.map((s) => `
    <h2 style="margin:26px 0 2px;font-size:17px;color:#0b2a6b;border-bottom:2px solid #dbe7fb;padding-bottom:5px;">${esc(s.titulo)}</h2>
    <p style="margin:6px 0 2px;font-size:13px;color:#5b6b86;">${esc(s.porque)}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">${s.opciones.map(fila).join('')}</table>
    ${s.nota ? `<p style="margin:6px 0 0;font-size:12px;color:#5b6b86;">${esc(s.nota)}</p>` : ''}`).join('');
  const html = `<div style="margin:0;padding:20px 10px;background:#eef2f9;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;font-family:'DM Sans','Segoe UI',Helvetica,Arial,sans-serif;"><tr><td style="padding:22px 22px 24px;">
    <img src="${LOGO}" alt="IndexStore" width="190" style="display:block;width:190px;max-width:70%;height:auto;">
    <h1 style="margin:18px 0 4px;font-size:23px;color:#0b2a6b;">Para tu ${esc(modelo)}</h1>
    <p style="margin:0;font-size:14px;line-height:1.5;color:#4a5a75;">Guarda este correo. Trabajamos los repuestos de tu equipo y también su mantención: aquí está lo que calza con tu modelo.</p>
    ${secciones}
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:26px 0 0;"><tr><td style="background:#0b57d0;border-radius:10px;">
      <a href="${esc(wa)}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">Escríbenos por WhatsApp</a></td></tr></table>
    <p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:#5b6b86;">${HOJA.CONTACTO.map(esc).join('<br>')}<br>Precios con IVA al ${esc(fecha)}, sujetos a stock.<br>Recibes este correo porque lo pediste en nuestra tienda.</p>
  </td></tr></table></div>`;
  const texto = [`Para tu ${modelo}`, '', ...hoja.secciones.flatMap((s) => [s.titulo.toUpperCase(), ...s.opciones.map((o) => `- ${o.nombre}: ${ATENCION.pesos(o.precio)} (código ${o.sku})${segura(o.url) ? ' ' + o.url : ''}`), '']),
    ...HOJA.CONTACTO, `Precios con IVA al ${fecha}, sujetos a stock.`].join('\n');
  return { asunto: `Tu ${modelo}: repuestos compatibles y mantención · IndexStore`, html, texto };
}
