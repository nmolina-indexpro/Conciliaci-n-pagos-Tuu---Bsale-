// Genera docs/mailing/plantilla-soluciones-notebook.html (correo «Soluciones notebook», 600 px, tablas con estilos en línea).
// Uso: node docs/mailing/generar-plantilla-soluciones-notebook.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const CDN = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/';
const SITIO = 'https://www.indexstore.cl';
const LOGO = CDN + 'logo_y_slogan_-_bco_Mesa_de_trabajo_2.png?v=1768595366';
const WA = 'https://wa.me/56993155114?utm_source=ERP&utm_medium=erp-mailing';
const AZUL = '#0B2A4A', AZUL_BTN = '#1D6FD8', CELESTE = '#EAF2FC', TEXTO = '#1F2933', APAGADO = '#5B6673';
const F = 'font-family:Arial,Helvetica,sans-serif;';
const jpg = (archivo, ancho) => `${CDN}${archivo}?format=jpg&width=${ancho}`;

const tarjetas = [
  { img: jpg('Cargador-para-Notebook-Asus-19V-3.42A-Plug-4.5X3.0MM-Original_CARAS19-1.webp', 520), alt: 'Cargador original para notebook Asus', titulo: 'Cargadores', texto: 'Originales y Daxis para HP, Lenovo, Dell, Asus y Acer.', url: SITIO + '/pages/cargadores-notebook-originales-daxis', cta: 'Ver cargadores' },
  { img: jpg('Pantalla-Slim-14.0_-40p-Hd-B_Up-Down_PSLIM09-01.webp', 520), alt: 'Cambio de pantalla de notebook', titulo: 'Pantallas', texto: 'Cambio de pantalla con 24 meses de garantía.', url: SITIO + '/pages/pantallas-notebook-chile', cta: 'Ver pantallas' },
  { img: jpg('Bateria-HP_Modelo-HT03XL_Original_BATHP12-01.webp', 520), alt: 'Batería original para notebook HP', titulo: 'Baterías', texto: 'Baterías por modelo exacto de tu equipo.', url: SITIO + '/pages/baterias-notebook-chile', cta: 'Ver baterías' },
  { img: jpg('reparacion-bisagra-notebook-indexstore.webp', 520), alt: 'Reparación de bisagras de notebook', titulo: 'Servicio técnico', texto: 'Bisagras, limpieza y mantenimiento en Providencia.', url: SITIO + '/collections/servicio-tecnico-para-notebook', cta: 'Ver servicios' },
];

const boton = (t, u, fondo = AZUL_BTN) => `<a href="${u}" style="${F}display:inline-block;background:${fondo};color:#FFFFFF;text-decoration:none;font-weight:bold;font-size:15px;padding:13px 28px;border-radius:6px;">${t}</a>`;
const celda = t => `<td width="50%" valign="top" style="padding:6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #DDE5EF;border-radius:10px;"><tr><td style="padding:0;"><a href="${t.url}"><img src="${t.img}" width="262" alt="${t.alt}" style="display:block;border:0;width:100%;height:auto;border-radius:10px 10px 0 0;"></a></td></tr><tr><td style="${F}padding:12px 14px 16px;"><div style="font-size:17px;font-weight:bold;color:${AZUL};">${t.titulo}</div><div style="font-size:13px;line-height:1.5;color:${APAGADO};margin:4px 0 8px;">${t.texto}</div><a href="${t.url}" style="font-size:14px;font-weight:bold;color:${AZUL_BTN};text-decoration:none;">${t.cta} &rarr;</a></td></tr></table></td>`;
const beneficio = (t, d) => `<td width="33%" valign="top" align="center" style="${F}padding:4px 6px;"><div style="font-size:14px;font-weight:bold;color:${AZUL};">${t}</div><div style="font-size:12px;line-height:1.4;color:${APAGADO};margin-top:3px;">${d}</div></td>`;

const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F3F4F6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Cargadores, pantallas, baterías y servicio técnico para tu notebook, con garantía y atención por WhatsApp.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F4F6;"><tr><td align="center" style="padding:20px 10px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:12px;">
<tr><td align="center" style="background:${AZUL};border-radius:12px 12px 0 0;padding:22px 28px;"><a href="${SITIO}"><img src="${LOGO}" width="200" alt="IndexStore" style="display:block;border:0;height:auto;"></a><div style="${F}font-size:13px;color:#BFD3EA;margin-top:8px;">Repuestos y servicio técnico para tu notebook</div></td></tr>
<tr><td style="padding:0;"><a href="${SITIO}"><img src="${jpg('Limpieza_Dell.webp', 1200)}" width="600" alt="Técnico de IndexStore limpiando la placa de un notebook Dell abierto" style="display:block;border:0;width:100%;height:auto;"></a></td></tr>
<tr><td align="center" style="${F}padding:26px 28px 6px;"><span style="display:inline-block;background:${CELESTE};color:${AZUL_BTN};font-size:11px;font-weight:bold;letter-spacing:1.5px;padding:5px 12px;border-radius:20px;">SOLUCIONES NOTEBOOK</span>
<div style="font-size:26px;line-height:1.25;font-weight:bold;color:${AZUL};margin:14px 0 8px;">Todo lo que tu notebook necesita, en un solo lugar</div>
<div style="font-size:15px;line-height:1.6;color:${TEXTO};">Repuestos originales y servicio técnico propio en Providencia. Encuentra la pieza exacta para tu equipo o pide ayuda a un técnico.</div></td></tr>
<tr><td align="center" style="padding:16px 28px 22px;">${boton('Explorar soluciones &rarr;', SITIO)}</td></tr>
<tr><td style="padding:0 22px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${celda(tarjetas[0])}${celda(tarjetas[1])}</tr><tr>${celda(tarjetas[2])}${celda(tarjetas[3])}</tr></table></td></tr>
<tr><td style="padding:18px 28px 6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${AZUL};border-radius:10px;"><tr><td align="center" style="${F}padding:24px 24px 26px;"><div style="font-size:20px;font-weight:bold;color:#FFFFFF;">¿No sabes qué repuesto necesitas?</div><div style="font-size:14px;line-height:1.6;color:#D6E4F5;margin:8px 0 16px;">Cuéntanos la marca y el modelo de tu notebook y te ayudamos a encontrar la pieza correcta.</div>${boton('Escribir por WhatsApp', WA, '#1FA855')}</td></tr></table></td></tr>
<tr><td style="padding:18px 22px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${beneficio('Garantía real', 'En repuestos y servicios')}${beneficio('Servicio técnico propio', 'En Providencia, Santiago')}${beneficio('Atención por WhatsApp', 'Respuesta de un ejecutivo')}</tr></table></td></tr>
<tr><td align="center" style="background:${AZUL};border-radius:0 0 12px 12px;padding:24px 28px;"><a href="${SITIO}"><img src="${LOGO}" width="150" alt="IndexStore" style="display:block;border:0;height:auto;"></a><div style="${F}font-size:14px;font-weight:bold;color:#FFFFFF;margin-top:10px;">Amamos lo que hacemos.</div>
<div style="${F}font-size:11px;line-height:1.6;color:#9FB6D1;margin-top:12px;">Este es un correo publicitario enviado por IndexStore (tienda@indexstore.cl). ¿No está interesado? <a href="{{unsubscribe_url}}" style="color:#9FB6D1;">Cancelar suscripción</a><br>INDEXSTORE | Casa Matriz: La Concepción 81, Oficina 1904, Piso 19, Providencia - Santiago</div></td></tr>
</table></td></tr></table></body></html>`;

const salida = join(dirname(fileURLToPath(import.meta.url)), 'plantilla-soluciones-notebook.html');
writeFileSync(salida, html);
console.log(salida, html.length, 'caracteres');
