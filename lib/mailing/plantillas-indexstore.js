// /lib/mailing/plantillas-indexstore.js
// Diseño y mensajes de los correos que IndexStore enviaba desde Zoho Campaigns (extraídos el 1-dic-2026 de las campañas de noviembre de 2026).
// Estructura estándar de todos los correos (600 px, Arial, tablas con estilos en línea para que funcione en Gmail/Outlook):
//   logo IndexStore (180 px) -> título (Arial 22 px negrita) -> «Hola,» + 1 o 2 párrafos -> bloque «DESTACADO» en verde claro con botón -> tarjetas de productos
//   o servicios (nombre, detalle, precio, botón) -> «¿Quieres…?» con botón de WhatsApp -> «Saludos, Equipo IndexStore» -> pie legal con dirección y baja.
// Los precios y condiciones son los de noviembre de 2026: son ejemplos de redacción, hay que actualizarlos antes de enviar.

import { normalizarMarca, renderCabecera, renderPie, FUENTES } from './marca.js';
import { datosParaCorreo, descripcionCupon, condicionesCupon } from './cupon-datos.js';

export const DISEÑO = {
  contenedor: '600px', fuente: 'Arial, Helvetica, sans-serif',
  colores: { fondo: '#F3F4F6', tarjeta: '#FFFFFF', verde: '#0B6B47', verdeClaro: '#ECF5F0', titulo: '#111827', texto: '#1F2933', apagado: '#4B5563', alerta: '#C81E1E' },
  boton: { fondo: '#0B6B47', texto: '#FFFFFF', radio: '6px', relleno: '12px 24px' },
  logo: { url: 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/logo_y_slogan_-_bco_Mesa_de_trabajo_2.png?v=1768595366', ancho: 180 },
  remitente: { nombre: 'IndexStore', correo: 'tienda@indexstore.cl' },
  direccion: 'INDEXSTORE | Casa Matriz: La Concepción 81, Oficina 1904, Piso 19, Providencia - Santiago',
};

// Enlace permanente de WhatsApp de TODAS las campañas de mailing (definido por el usuario el 5-dic-2026, vale hasta que diga lo contrario).
// Se usa cuando el bloque «whatsapp» no trae enlace o trae el genérico https://wa.me/; si en el panel se escribe otro enlace de WhatsApp, se respeta.
// «Cómo llegar» a la oficina (La Concepción 81, oficina 1904, Providencia): enlace único que usan todos los correos (decisión del usuario, 15-dic-2026).
export const MAPS_OFICINA = 'https://maps.app.goo.gl/nRMK1CyRYjwgDWMv9';
export const WHATSAPP_MAILING ='https://wa.me/56993155114?utm_source=ERP&utm_medium=erp-mailing';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Los bloques se dibujan con la marca (colores, botón, tipografía, WhatsApp) de la configuración general: ver lib/mailing/marca.js. Sin marca se usa la de por defecto.
function crearBloques(marca, cuponCampana = null) {
  const m = normalizarMarca(marca);
  const C = { ...m.colores, verde: m.colores.acento, verdeClaro: m.colores.acentoClaro, alerta: '#C81E1E' };
  const F = `font-family:${FUENTES[m.fuente]};`;
  const boton = (texto, url, { ancho = false, fondo = C.boton, grande = false } = {}) =>
    `<a href="${esc(url)}" style="${F}display:${ancho ? 'block' : 'inline-block'};background:${fondo};color:${C.textoBoton};text-decoration:none;font-weight:bold;font-size:${grande ? 15 : 14}px;padding:${grande ? '13px 28px' : '12px 24px'};border-radius:${m.radioBoton}px;text-align:center;">${esc(texto)}</a>`;
  const esWhatsapp = url => /^https:\/\/(wa\.me|api\.whatsapp\.com)\b/i.test(String(url || ''));

  // Foto cuadrada a la izquierda y el texto a la derecha (como en los correos de Zoho: miniaturas de 120 px). Sin foto, solo el texto.
  const conFoto = (imagen, lado, contenido) => (imagen
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="${lado}" valign="top" style="padding-right:14px;"><img src="${esc(imagen)}" width="${lado}" height="${lado}" alt="" style="display:block;border:0;border-radius:8px;width:${lado}px;height:${lado}px;"></td><td valign="top" style="${F}">${contenido}</td></tr></table>`
    : contenido);
  const precioHtml = (precio, antes, margen) => (precio
    ? `<div style="${F}font-size:16px;font-weight:bold;color:${C.verde};${margen}">${antes ? `<span style="font-size:13px;font-weight:normal;color:${C.apagado};text-decoration:line-through;margin-right:8px;">${esc(antes)}</span>` : ''}${esc(precio)}</div>`
    : '');
  const fila = (contenido, relleno = '8px 28px') => `<tr><td style="${F}padding:${relleno};font-size:15px;line-height:1.6;color:${C.texto};">${contenido}</td></tr>`;
  // El enlace de WhatsApp de un bloque que trae el permanente de siempre (o ninguno) toma el de la configuración.
  const wa = url => (!url || url === WHATSAPP_MAILING ? m.enlaces.whatsapp : url);

  return {
    titulo: b => `<tr><td style="${F}padding:8px 28px 4px;font-size:22px;line-height:1.3;font-weight:bold;color:${C.titulo};">${esc(b.texto)}</td></tr>`,
    parrafo: b => fila(esc(b.texto)),
    nota: b => fila(`<span style="font-size:12px;color:${C.apagado};">${esc(b.texto)}</span>`),
    pasos: b => fila(`<p style="margin:0 0 6px;font-weight:bold;">${esc(b.titulo)}</p>` + b.items.map((t, i) => `<p style="margin:0 0 6px;">${i + 1}. ${esc(t)}</p>`).join('')),
    destacado: b => `<tr><td style="padding:8px 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.verdeClaro};border-radius:8px;"><tr><td style="${F}padding:18px 20px;">` +
      conFoto(b.imagen, 140,
        `<div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:${C.verde};">${esc(b.etiqueta || 'DESTACADO')}</div>` +
        `<div style="font-size:18px;font-weight:bold;color:${C.titulo};margin:4px 0 8px;line-height:1.3;">${esc(b.titulo)}</div>` +
        `<div style="font-size:14px;line-height:1.6;color:${C.texto};">${esc(b.texto)}</div>` +
        (b.nota ? `<div style="font-size:12px;color:${C.apagado};margin-top:8px;">${esc(b.nota)}</div>` : '') +
        precioHtml(b.precio, b.precioAntes, 'margin:10px 0 0;') +
        (b.cta ? `<div style="margin-top:14px;">${boton(b.cta.texto, b.cta.url)}</div>` : '')) +
      `</td></tr></table></td></tr>`,
    tarjetas: b => (b.titulo ? `<tr><td style="${F}padding:14px 28px 2px;font-size:18px;font-weight:bold;color:${C.titulo};">${esc(b.titulo)}${b.subtitulo ? `<div style="font-size:13px;font-weight:normal;color:${C.apagado};margin-top:2px;">${esc(b.subtitulo)}</div>` : ''}</td></tr>` : '') +
      b.items.map(it => `<tr><td style="padding:6px 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;"><tr><td style="${F}padding:14px 16px;">` +
        conFoto(it.imagen, 120,
          `<div style="font-size:15px;font-weight:bold;color:${C.titulo};">${esc(it.nombre)}</div>` +
          (it.detalle ? `<div style="font-size:13px;line-height:1.5;color:${C.apagado};margin-top:3px;">${esc(it.detalle)}</div>` : '') +
          precioHtml(it.precio, it.precioAntes, 'margin-top:8px;') +
          (it.cta ? `<div style="margin-top:10px;">${boton(it.cta.texto, it.cta.url)}</div>` : '')) +
        `</td></tr></table></td></tr>`).join('') +
      (b.cta ? `<tr><td align="center" style="padding:10px 28px 4px;">${boton(b.cta.texto, b.cta.url)}</td></tr>` : ''),
    whatsapp: b => `<tr><td style="padding:14px 28px 4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #E5E7EB;"><tr><td style="${F}padding-top:16px;">` +
      `<div style="font-size:16px;font-weight:bold;color:${C.titulo};">${esc(b.titulo)}</div>` +
      `<div style="font-size:14px;line-height:1.6;color:${C.texto};margin:4px 0 12px;">${esc(b.texto)}</div>${boton('Escribir por WhatsApp', wa(b.url))}</td></tr></table></td></tr>`,
    aviso: b => `<tr><td style="padding:8px 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.alerta};border-radius:8px;"><tr><td align="center" style="${F}padding:16px 20px;color:#FFFFFF;">` +
      `<div style="font-size:12px;letter-spacing:1px;font-weight:bold;">${esc(b.superior)}</div><div style="font-size:26px;line-height:1.2;font-weight:bold;margin:6px 0;">${esc(b.titulo)}</div><div style="font-size:13px;font-weight:bold;">${esc(b.inferior)}</div></td></tr></table></td></tr>`,
    lista: b => fila(b.items.map(t => `<p style="margin:0 0 6px;">${esc(t)}</p>`).join('')),
    boton: b => `<tr><td align="center" style="padding:12px 28px;">${boton(b.texto, b.url)}</td></tr>`,
    // Diseño «Soluciones notebook»: foto grande a todo el ancho, etiqueta, título, texto y botón centrados.
    portada: b => (b.imagen
      ? `<tr><td style="padding:0;">${b.url ? `<a href="${esc(b.url)}">` : ''}<img src="${esc(b.imagen)}" width="600" alt="${esc(b.alt)}" style="display:block;border:0;width:100%;height:auto;">${b.url ? '</a>' : ''}</td></tr>`
      : '') +
      ((b.etiqueta || b.titulo || b.texto)
        ? `<tr><td align="center" style="${F}padding:26px 28px 6px;">` +
          (b.etiqueta ? `<span style="display:inline-block;background:${C.verdeClaro};color:${C.verde};font-size:11px;font-weight:bold;letter-spacing:1.5px;padding:5px 12px;border-radius:20px;">${esc(b.etiqueta)}</span>` : '') +
          (b.titulo ? `<div style="font-size:26px;line-height:1.25;font-weight:bold;color:${C.titulo};margin:14px 0 8px;">${esc(b.titulo)}</div>` : '') +
          (b.texto ? `<div style="font-size:15px;line-height:1.6;color:${C.texto};">${esc(b.texto)}</div>` : '') + `</td></tr>`
        : '') +
      (b.cta ? `<tr><td align="center" style="padding:16px 28px 22px;">${boton(b.cta.texto, b.cta.url, { grande: true })}</td></tr>` : ''),
    // Rejilla de 2 columnas: foto cuadrada, nombre, texto y enlace «Ver … →» de cada tarjeta.
    cuadricula: b => {
      const celda = it => `<td width="50%" valign="top" style="padding:6px;"><table role="presentation" width="100%" height="100%" cellpadding="0" cellspacing="0" style="height:100%;border:1px solid #DDE5EF;border-radius:10px;">` +
        (it.imagen ? `<tr><td style="padding:0;">${it.cta ? `<a href="${esc(it.cta.url)}">` : ''}<img src="${esc(it.imagen)}" width="262" alt="${esc(it.alt || it.nombre)}" style="display:block;border:0;width:100%;height:auto;border-radius:10px 10px 0 0;">${it.cta ? '</a>' : ''}</td></tr>` : '') +
        `<tr><td height="100%" valign="top" style="${F}padding:12px 14px 16px;"><div style="font-size:17px;font-weight:bold;color:${C.titulo};">${esc(it.nombre)}</div>` +
        (it.detalle ? `<div style="font-size:13px;line-height:1.5;color:${C.apagado};margin:4px 0 8px;">${esc(it.detalle)}</div>` : '') +
        precioHtml(it.precio, it.precioAntes, 'margin:0 0 8px;') +
        (it.cta ? `<a href="${esc(it.cta.url)}" style="font-size:14px;font-weight:bold;color:${C.verde};text-decoration:none;">${esc(it.cta.texto)}</a>` : '') +
        `</td></tr></table></td>`;
      const filas = [];
      for (let k = 0; k < b.items.length; k += 2) filas.push(`<tr>${celda(b.items[k])}${b.items[k + 1] ? celda(b.items[k + 1]) : '<td width="50%"></td>'}</tr>`);
      return `<tr><td style="padding:0 22px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${filas.join('')}</table></td></tr>`;
    },
    // Banner oscuro (color del título) con texto claro y un botón; si el botón apunta a WhatsApp sale verde con el enlace de la configuración.
    banner: b => `<tr><td style="padding:18px 28px 6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.titulo};border-radius:10px;"><tr><td align="center" style="${F}padding:24px 24px 26px;">` +
      (b.titulo ? `<div style="font-size:20px;font-weight:bold;color:#FFFFFF;">${esc(b.titulo)}</div>` : '') +
      (b.texto ? `<div style="font-size:14px;line-height:1.6;color:#D6E4F5;margin:8px 0 ${b.cta ? 16 : 0}px;">${esc(b.texto)}</div>` : '') +
      (b.cta ? (esWhatsapp(b.cta.url) ? boton(b.cta.texto, wa(b.cta.url), { fondo: '#1FA855', grande: true }) : boton(b.cta.texto, b.cta.url, { grande: true })) : '') +
      `</td></tr></table></td></tr>`,
    // Fila de 2 a 4 ventajas cortas (título + línea de apoyo), centradas.
    beneficios: b => {
      const ancho = Math.floor(100 / b.items.length);
      return `<tr><td style="padding:18px 22px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>` +
        b.items.map(it => `<td width="${ancho}%" valign="top" align="center" style="${F}padding:4px 6px;"><div style="font-size:14px;font-weight:bold;color:${C.titulo};">${esc(it.nombre)}</div>` +
          (it.detalle ? `<div style="font-size:12px;line-height:1.4;color:${C.apagado};margin-top:3px;">${esc(it.detalle)}</div>` : '') + `</td>`).join('') + `</tr></table></td></tr>`;
    },
    // Cupón: caja con borde punteado, descuento, código grande, condiciones y botón. El código y la fecha son los de la campaña (cuponCampana); sin campaña sale un ejemplo.
    cupon: b => {
      const c = datosParaCorreo(cuponCampana, b);
      return `<tr><td style="padding:14px 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.verdeClaro};border:2px dashed ${C.verde};border-radius:10px;"><tr><td align="center" style="${F}padding:20px 18px;">` +
        `<div style="font-size:11px;font-weight:bold;letter-spacing:1.5px;color:${C.verde};">${esc(b.etiqueta || 'TU CUPÓN')}</div>` +
        `<div style="font-size:20px;line-height:1.3;font-weight:bold;color:${C.titulo};margin:6px 0 12px;">${esc(b.titulo || descripcionCupon(c))}</div>` +
        `<div style="display:inline-block;background:#FFFFFF;border:1px solid ${C.verde};border-radius:8px;padding:10px 24px;font-family:'Courier New',Courier,monospace;font-size:26px;font-weight:bold;letter-spacing:3px;color:${C.titulo};">${esc(c.codigo)}</div>` +
        (b.texto ? `<div style="font-size:14px;line-height:1.6;color:${C.texto};margin-top:12px;">${esc(b.texto)}</div>` : '') +
        `<div style="font-size:12px;line-height:1.5;color:${C.apagado};margin-top:10px;">${esc(condicionesCupon(c))}</div>` +
        (b.cta ? `<div style="margin-top:14px;">${boton(b.cta.texto, b.cta.url)}</div>` : '') + `</td></tr></table></td></tr>`;
    },
    cierre: () => fila(`Saludos,<br>Equipo ${esc(m.nombre)}`, '18px 28px 8px'),
  };
}

// marca/logos/base son opcionales: sin ellos sale el diseño de siempre. La cabecera y el pie llevan marcas para que aplicarMarca() (marca.js) los reemplace por la configuración vigente.
export function armarCorreoIndexstore({ preheader = '', bloques, marca, logos, base, cupon } = {}) {
  const m = normalizarMarca(marca);
  const B = crearBloques(m, cupon);
  const cuerpo = bloques.map(b => B[b.tipo](b)).join('');
  const ctx = { logos, base };
  return `<!DOCTYPE html>\n<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;padding:0;background:${m.colores.fondoPagina};">` +
    (preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>` : '') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${m.colores.fondoPagina};"><tr><td align="center" style="padding:20px 10px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${m.colores.fondoCorreo};border-radius:12px;">` +
    renderCabecera(m, ctx) + cuerpo + renderPie(m, ctx) + `</table></td></tr></table></body></html>`;
}

const SITIO = 'https://indexstore.cl';

export const PLANTILLAS_INDEXSTORE = [
  {
    nombre: 'IndexStore · Servicio técnico: reparación de bisagras',
    asunto: 'Reparación de bisagras con 12 meses de garantía',
    preheader: 'Bisagras de pantalla, teclado, carcasa e instalación de hardware en Providencia. Bisagras con 12 meses de garantía.',
    bloques: [
      { tipo: 'titulo', texto: 'Tu notebook tiene arreglo' },
      { tipo: 'parrafo', texto: 'Hola,' },
      { tipo: 'parrafo', texto: 'Una bisagra suelta, un teclado que no marca o una carcasa quebrada no significan que tengas que cambiar de notebook. En nuestro servicio técnico de Providencia reparamos estas fallas en pocos días.' },
      { tipo: 'destacado', titulo: 'Reparación de bisagras de pantalla con 12 meses de garantía', texto: '¿La pantalla de tu notebook está suelta, le cuesta cerrar o la tapa se separa al abrirla? Forzarlo puede trizar la pantalla o cortar los cables de video. Reconstruimos los soportes de las bisagras en la tapa de la pantalla con resinas de alta resistencia, en 1 a 3 días.', nota: 'Reparamos los soportes de la tapa de la pantalla, no los de la base del teclado.', precio: '$55.000 por soporte · $80.000 el par', cta: { texto: 'Ver reparación de bisagras', url: `${SITIO}/` } },
      { tipo: 'tarjetas', titulo: 'Otras reparaciones', cta: { texto: 'Ver todos los servicios', url: `${SITIO}/` }, items: [
        { nombre: 'Cambio de teclado', detalle: 'Para teclados integrados en la carcasa (con remaches). Mano de obra; tú traes el teclado. Listo en 1 a 3 días.', precio: '$55.000', cta: { texto: 'Ver servicio', url: `${SITIO}/` } },
        { nombre: 'Cambio de carcasa', detalle: '¿La bisagra ya no tiene reparación porque la carcasa está muy dañada? Cambiamos la carcasa y traspasamos todos los componentes con cuidado. Mano de obra; tú traes la carcasa. Listo en 1 a 3 días.', precio: '$45.000', cta: { texto: 'Ver servicio', url: `${SITIO}/` } },
        { nombre: 'Instalación de hardware', detalle: 'Disco SSD, memoria RAM, batería integrada y otros componentes. Mismo precio si compras la pieza con nosotros o la traes tú. Listo en 15 a 20 minutos.', precio: '$15.000', cta: { texto: 'Ver servicio', url: `${SITIO}/` } },
      ] },
      { tipo: 'whatsapp', titulo: '¿Quieres una evaluación previa?', texto: 'Mándanos fotos de tu equipo y cuéntanos qué le pasa. Te orientamos antes de que vengas.' },
      { tipo: 'cierre' },
    ],
  },
  {
    nombre: 'IndexStore · Promoción: pantalla con instalación gratis',
    asunto: 'Tu pantalla nueva, instalada gratis mientras esperas',
    preheader: 'Compra tu pantalla en IndexStore y la instalamos gratis en Providencia en 15 a 20 minutos.',
    bloques: [
      { tipo: 'titulo', texto: 'Tu pantalla nueva, instalada gratis mientras esperas' },
      { tipo: 'parrafo', texto: 'Hola,' },
      { tipo: 'parrafo', texto: 'Si la pantalla de tu notebook se rompió, tiene líneas o manchas, no tienes que buscar quién te la cambie. Compra la pantalla en IndexStore y te la instalamos sin costo en nuestra sucursal de Providencia.' },
      { tipo: 'pasos', titulo: 'Así funciona:', items: ['Compra tu pantalla en indexstore.cl o en la tienda.', 'Trae tu notebook a nuestra sucursal de Providencia.', 'La instalamos y la probamos en 15 a 20 minutos, según la carga del momento.', 'Te vas con tu equipo funcionando. Mientras esperas, te ofrecemos agua, café o té.'] },
      { tipo: 'nota', texto: 'Válido solo para pantallas compradas en IndexStore, en la sucursal de Providencia y por orden de llegada. El equipo debe venir armado, sin intervenciones de terceros. Ver condiciones.' },
      { tipo: 'destacado', etiqueta: 'REGIONES', titulo: '¿Eres de regiones o prefieres que la instale tu técnico?', texto: 'También despachamos las pantallas a todo Chile. ¿No sabes cuál es la tuya? Escribe el modelo de tu notebook en el buscador de indexstore.cl.', cta: { texto: 'Pantallas disponibles', url: `${SITIO}/` } },
      { tipo: 'tarjetas', items: [
        { nombre: 'Thin Bezel 15.6" Full HD 144Hz', detalle: '40 pines · Sin soportes · Para notebooks gamer', precio: '$109.900', cta: { texto: 'Ver pantalla', url: `${SITIO}/` } },
        { nombre: 'Thin Bezel PLI 14" Full HD', detalle: '30 pines · Sin soportes', precio: '$86.900', cta: { texto: 'Ver pantalla', url: `${SITIO}/` } },
        { nombre: 'Thin Bezel 15.6" Full HD, placa de 26 cm', detalle: '30 pines · Sin soportes', precio: '$119.900', cta: { texto: 'Ver pantalla', url: `${SITIO}/` } },
      ], cta: { texto: 'Ver todas las pantallas', url: `${SITIO}/` } },
      { tipo: 'whatsapp', titulo: '¿No sabes qué pantalla lleva tu notebook?', texto: 'Mándanos el modelo de tu notebook o una foto de la etiqueta y te confirmamos la pantalla compatible.' },
      { tipo: 'cierre' },
    ],
  },
  {
    nombre: 'IndexStore · Producto: baterías originales',
    asunto: 'Baterías originales Dell y HP desde $42.900',
    preheader: 'Nuevas, probadas y con 6 meses de garantía.',
    bloques: [
      { tipo: 'titulo', texto: 'La batería de tu notebook está muriendo' },
      { tipo: 'parrafo', texto: 'Hola,' },
      { tipo: 'parrafo', texto: 'Las baterías se desgastan con el uso. Si tu notebook tiene alguno de estos síntomas, es momento de cambiarla:' },
      { tipo: 'lista', items: ['1. Dura mucho menos que antes. Lo que antes era una tarde, ahora es menos de 15 minutos.', '2. Se apaga de golpe, aunque todavía marque carga.', '3. Solo funciona enchufado. Si lo desconectas, se apaga.', '4. El sistema te avisa con un mensaje como "Considere reemplazar la batería".', '5. Está hinchada: el touchpad se levanta o la carcasa se abre.'] },
      { tipo: 'nota', texto: 'Importante: si la batería está hinchada, deja de usar y de cargar el notebook. Una batería en ese estado puede ser peligrosa.' },
      { tipo: 'parrafo', texto: '¿Cómo saber cuál necesitas? Busca el código impreso en la etiqueta de la batería (por ejemplo, HT03XL o M5Y1K) o el modelo completo de tu notebook, y escríbelo en el buscador de indexstore.cl.' },
      { tipo: 'tarjetas', titulo: 'Baterías originales más pedidas', subtitulo: 'Nuevas, probadas y con 6 meses de garantía.', items: [
        { nombre: 'HP HT03XL Original', detalle: '3 celdas · Interna', precio: '$69.900', cta: { texto: 'Ver batería', url: `${SITIO}/` } },
        { nombre: 'Dell M5Y1K Original', detalle: '4 celdas · 40Wh · Extraíble', precio: '$64.900', cta: { texto: 'Ver batería', url: `${SITIO}/` } },
        { nombre: 'HP JC04 Original', detalle: '4 celdas · 33Wh · Extraíble', precio: '$42.900', cta: { texto: 'Ver batería', url: `${SITIO}/` } },
      ], cta: { texto: 'Ver todas las baterías', url: `${SITIO}/` } },
      { tipo: 'parrafo', texto: '¿Buscas algo más económico? Revisa las baterías Daxis.' },
      { tipo: 'whatsapp', titulo: '¿No encuentras el código?', texto: 'Mándanos el modelo de tu notebook o una foto de la batería y te decimos cuál le sirve.' },
      { tipo: 'cierre' },
    ],
  },
  {
    nombre: 'IndexStore · Anuncio: envío gratis este domingo (RM)',
    asunto: '¡Envío gratis este domingo en toda la RM!',
    preheader: 'Compra este domingo en indexstore.cl y el despacho a toda la Región Metropolitana te sale gratis.',
    bloques: [
      { tipo: 'aviso', superior: 'SOLO EN RM · TARIFA $0', titulo: '¡ENVÍO GRATIS ESTE DOMINGO!', inferior: 'Compra este DOMINGO en indexstore.cl' },
      { tipo: 'parrafo', texto: 'Compra este domingo en indexstore.cl y el despacho a toda la Región Metropolitana te sale ¡GRATIS!' },
      { tipo: 'lista', items: ['✅ Válido solo comprando el domingo de 00:00 a 23:59 hrs', '📍 Despacho a TODAS las comunas de la RM', '⚡ Aplica automático en el checkout, sin cupón'] },
      { tipo: 'boton', texto: 'Comprar con Envío Gratis →', url: `${SITIO}/` },
      { tipo: 'parrafo', texto: '🗓️ Despachamos tu pedido desde el lunes. La entrega puede ser entre lunes y miércoles según tu comuna.' },
      { tipo: 'nota', texto: '*Envío gratis válido solo para compras realizadas el día domingo. Solo Región Metropolitana. No acumulable con otras promociones de envío.' },
      { tipo: 'whatsapp', titulo: '¿Dudas con tu compra?', texto: 'Escríbenos por WhatsApp y te ayudamos a elegir.' },
      { tipo: 'cierre' },
    ],
  },
].map(p => ({ nombre: p.nombre, asunto: p.asunto, preheader: p.preheader, bloques: p.bloques, html: armarCorreoIndexstore({ preheader: p.preheader, bloques: p.bloques }) }));

// Diseño «Soluciones notebook» (logo arriba, foto grande, etiqueta + título + botón, rejilla de 4 tarjetas con foto, banner oscuro con WhatsApp y 3 beneficios).
// Es el diseño de referencia para correos de marca: «Editar» y «Reestructurar con IA» deben dejar cualquier correo con esta misma estructura de bloques.
// Sus colores salen de la configuración general de la marca (título/banner = color del título, etiqueta y enlaces = acento, botón = botón).
const IMG = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/';
const SN = 'https://www.indexstore.cl';
export const PLANTILLA_SOLUCIONES_NOTEBOOK = (() => {
  const p = {
    nombre: 'IndexStore · Soluciones notebook (cargadores, pantallas, baterías y servicio)',
    asunto: 'Todo lo que tu notebook necesita, en un solo lugar',
    preheader: 'Cargadores, pantallas, baterías y servicio técnico para tu notebook, con garantía y atención por WhatsApp.',
    bloques: [
      { tipo: 'portada', imagen: `${IMG}Limpieza_Dell.webp?format=jpg&width=1200`, alt: 'Técnico de IndexStore limpiando la placa de un notebook Dell abierto', url: `${SN}/`,
        etiqueta: 'SOLUCIONES NOTEBOOK', titulo: 'Todo lo que tu notebook necesita, en un solo lugar',
        texto: 'Repuestos originales y servicio técnico propio en Providencia. Encuentra la pieza exacta para tu equipo o pide ayuda a un técnico.', cta: { texto: 'Explorar soluciones →', url: `${SN}/` } },
      { tipo: 'cuadricula', items: [
        { nombre: 'Cargadores', detalle: 'Originales y Daxis para HP, Lenovo, Dell, Asus y Acer.', imagen: `${IMG}Cargador-para-Notebook-Asus-19V-3.42A-Plug-4.5X3.0MM-Original_CARAS19-1.webp?format=jpg&width=520`, alt: 'Cargador original para notebook Asus', cta: { texto: 'Ver cargadores →', url: `${SN}/pages/cargadores-notebook-originales-daxis` } },
        { nombre: 'Pantallas', detalle: 'Cambio de pantalla con 24 meses de garantía.', imagen: `${IMG}Pantalla-Slim-14.0_-40p-Hd-B_Up-Down_PSLIM09-01.webp?format=jpg&width=520`, alt: 'Cambio de pantalla de notebook', cta: { texto: 'Ver pantallas →', url: `${SN}/pages/pantallas-notebook-chile` } },
        { nombre: 'Baterías', detalle: 'Baterías por modelo exacto de tu equipo.', imagen: `${IMG}Bateria-HP_Modelo-HT03XL_Original_BATHP12-01.webp?format=jpg&width=520`, alt: 'Batería original para notebook HP', cta: { texto: 'Ver baterías →', url: `${SN}/pages/baterias-notebook-chile` } },
        { nombre: 'Servicio técnico', detalle: 'Bisagras, limpieza y mantenimiento en Providencia.', imagen: `${IMG}reparacion-bisagra-notebook-indexstore.webp?format=jpg&width=520`, alt: 'Reparación de bisagras de notebook', cta: { texto: 'Ver servicios →', url: `${SN}/collections/servicio-tecnico-para-notebook` } },
      ] },
      { tipo: 'banner', titulo: '¿No sabes qué repuesto necesitas?', texto: 'Cuéntanos la marca y el modelo de tu notebook y te ayudamos a encontrar la pieza correcta.', cta: { texto: 'Escribir por WhatsApp', url: WHATSAPP_MAILING } },
      { tipo: 'beneficios', items: [
        { nombre: 'Garantía real', detalle: 'En repuestos y servicios' },
        { nombre: 'Servicio técnico propio', detalle: 'En Providencia, Santiago' },
        { nombre: 'Atención por WhatsApp', detalle: 'Respuesta de un ejecutivo' },
      ] },
    ],
  };
  return { ...p, html: armarCorreoIndexstore({ preheader: p.preheader, bloques: p.bloques }) };
})();
