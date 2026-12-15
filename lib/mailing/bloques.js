// /lib/mailing/bloques.js
// Un correo del panel de diseño es una lista de BLOQUES (título, párrafo, destacado, tarjetas, WhatsApp…) que se dibuja con el diseño de IndexStore
// (armarCorreoIndexstore). La IA solo propone bloques: nunca escribe HTML, así el correo siempre sale con la marca y sin código ajeno.
//  - validarBloques: deja solo tipos y campos conocidos, recorta largos y acepta enlaces solo de dominios de la empresa.
//  - revisarDatos: marca precios y cifras que la IA puso y que NO están en lo que la persona entregó (evita precios inventados).

import { armarCorreoIndexstore, WHATSAPP_MAILING, MAPS_OFICINA } from './plantillas-indexstore.js';

export const SITIO = 'https://indexstore.cl';
// portada / cuadricula / banner / beneficios: el diseño «Soluciones notebook» (foto grande + título + botón, rejilla de 2 columnas con foto, banner oscuro con botón y fila de beneficios).
export const TIPOS = ['titulo', 'parrafo', 'nota', 'pasos', 'destacado', 'tarjetas', 'whatsapp', 'aviso', 'lista', 'boton', 'portada', 'cuadricula', 'banner', 'beneficios', 'cupon', 'cierre'];
export const MAX_BLOQUES = 20;
export const MAX_ITEMS = 6;
export const MAX_CUADRICULA = 8;
export const MAX_BENEFICIOS = 4;
const DOMINIOS = ['indexstore.cl', 'www.indexstore.cl', 'indexpro.cl', 'www.indexpro.cl', 'wa.me', 'api.whatsapp.com'];

const t = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

// Solo https hacia dominios de la empresa o WhatsApp (o el enlace de baja). Cualquier otra cosa vuelve al sitio: nunca javascript:, datos ni dominios ajenos.
export function urlSegura(valor, porDefecto = SITIO + '/') {
  const s = String(valor ?? '').trim();
  if (/^\{\{\s*unsubscribe_url\s*\}\}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && DOMINIOS.includes(u.hostname.toLowerCase()) && !u.username && !u.password) return u.toString();
    // Único enlace externo permitido además de WhatsApp: «Cómo llegar» en Google Maps (solo https://www.google.com/maps/…).
    if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'www.google.com' && /^\/maps(\/|$)/.test(u.pathname) && !u.username && !u.password) return u.toString();
    // y el enlace corto de Google Maps de la oficina (maps.app.goo.gl/…).
    if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'maps.app.goo.gl' && /^\/\w+\/?$/.test(u.pathname) && !u.username && !u.password) return u.toString();
  } catch { /* no es una URL */ }
  return porDefecto;
}

// Enlace de WhatsApp de un correo: por defecto el permanente de las campañas (WHATSAPP_MAILING). Vacío, inválido o el genérico «https://wa.me/» vuelven a él;
// un enlace específico de WhatsApp válido que alguien escriba a propósito en el panel se respeta.
export function urlWhatsapp(valor) {
  const u = urlSegura(valor, WHATSAPP_MAILING);
  try { const x = new URL(u); if (x.hostname.toLowerCase() === 'wa.me' && x.pathname.replace(/\//g, '') === '') return WHATSAPP_MAILING; } catch { /* sin URL */ }
  return /^https:\/\/(wa\.me|api\.whatsapp\.com)\b/i.test(u) ? u : WHATSAPP_MAILING;
}

// Fotos: solo https desde el CDN de Shopify o el sitio de la tienda. Cualquier otra dirección se descarta (queda sin foto).
const HOSTS_IMAGEN = ['cdn.shopify.com', 'indexstore.cl', 'www.indexstore.cl'];
export function imagenSegura(valor) {
  try {
    const u = new URL(String(valor ?? '').trim());
    if (u.protocol === 'https:' && HOSTS_IMAGEN.includes(u.hostname.toLowerCase()) && !u.username && !u.password) return u.toString();
  } catch { /* no es una URL */ }
  return '';
}

// Un botón «Cómo llegar» siempre lleva al mapa de la oficina (MAPS_OFICINA), sin importar el enlace que traiga.
const cta = (c, max = 40) => (c && t(c.texto, max) ? { texto: t(c.texto, max), url: /c[oó]mo llegar/i.test(c.texto) ? MAPS_OFICINA : urlSegura(c.url) } : undefined);
const quitarVacios = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

const LIMPIADORES = {
  titulo: b => ({ texto: t(b.texto, 120) }),
  parrafo: b => ({ texto: t(b.texto, 700) }),
  nota: b => ({ texto: t(b.texto, 500) }),
  pasos: b => ({ titulo: t(b.titulo, 80), items: (b.items || []).slice(0, MAX_ITEMS).map(x => t(typeof x === 'string' ? x : x?.texto, 220)).filter(Boolean) }),
  destacado: b => quitarVacios({ etiqueta: t(b.etiqueta, 24), titulo: t(b.titulo, 120), texto: t(b.texto, 600), nota: t(b.nota, 240), precio: t(b.precio, 60), precioAntes: t(b.precioAntes, 40), imagen: imagenSegura(b.imagen), cta: cta(b.cta) }),
  tarjetas: b => quitarVacios({
    titulo: t(b.titulo, 100), subtitulo: t(b.subtitulo, 140), cta: cta(b.cta),
    items: (b.items || []).slice(0, MAX_ITEMS).map(i => quitarVacios({ nombre: t(i.nombre, 160), detalle: t(i.detalle, 300), precio: t(i.precio, 60), precioAntes: t(i.precioAntes, 40), imagen: imagenSegura(i.imagen), cta: cta(i.cta) })).filter(i => i.nombre),
  }),
  whatsapp: b => ({ titulo: t(b.titulo, 100), texto: t(b.texto, 300), url: urlWhatsapp(b.url) }),
  aviso: b => ({ superior: t(b.superior, 60), titulo: t(b.titulo, 80), inferior: t(b.inferior, 80) }),
  lista: b => ({ items: (b.items || []).slice(0, MAX_ITEMS).map(x => t(typeof x === 'string' ? x : x?.texto, 220)).filter(Boolean) }),
  boton: b => ({ texto: t(b.texto, 40), url: urlSegura(b.url) }),
  portada: b => quitarVacios({ imagen: imagenSegura(b.imagen), alt: t(b.alt, 160), url: cta(b.cta)?.url === MAPS_OFICINA ? MAPS_OFICINA : (b.url ? urlSegura(b.url) : ''), etiqueta: t(b.etiqueta, 40), titulo: t(b.titulo, 120), texto: t(b.texto, 600), cta: cta(b.cta) }),
  cuadricula: b => quitarVacios({
    items: (b.items || []).slice(0, MAX_CUADRICULA).map(i => quitarVacios({ nombre: t(i.nombre, 120), detalle: t(i.detalle, 200), precio: t(i.precio, 60), precioAntes: t(i.precioAntes, 40), imagen: imagenSegura(i.imagen), alt: t(i.alt, 160), cta: cta(i.cta) })).filter(i => i.nombre),
  }),
  banner: b => quitarVacios({ titulo: t(b.titulo, 100), texto: t(b.texto, 300), cta: cta(b.cta) }),
  beneficios: b => quitarVacios({ items: (b.items || []).slice(0, MAX_BENEFICIOS).map(i => quitarVacios({ nombre: t(i.nombre, 60), detalle: t(i.detalle, 100) })).filter(i => i.nombre) }),
  // Cupón: la plantilla guarda la configuración por defecto (descuento, valor, vigencia, compra mínima); el código real lo pone cada campaña (cupones.js).
  cupon: b => {
    const descuento = ['porcentaje', 'monto', 'envio'].includes(b.descuento) ? b.descuento : 'porcentaje';
    const n = (v, max) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? Math.min(x, max) : undefined; };
    return quitarVacios({ etiqueta: t(b.etiqueta, 24), titulo: t(b.titulo, 120), texto: t(b.texto, 300), descuento, valor: descuento === 'envio' ? undefined : n(b.valor, descuento === 'porcentaje' ? 90 : 10_000_000),
      dias: n(b.dias, 365), minimo: n(b.minimo, 100_000_000), cta: cta(b.cta) });
  },
  cierre: () => ({}),
};

// Devuelve { bloques, descartados } (descartados: cuántos bloques se eliminaron por tipo desconocido o vacíos).
export function validarBloques(entrada) {
  const lista = Array.isArray(entrada) ? entrada : [];
  const bloques = []; let descartados = 0;
  for (const b of lista.slice(0, MAX_BLOQUES)) {
    if (!b || !TIPOS.includes(b.tipo)) { descartados++; continue; }
    const limpio = LIMPIADORES[b.tipo](b);
    const vacio = b.tipo !== 'cierre' && Object.values(limpio).every(v => v === '' || v === undefined || (Array.isArray(v) && !v.length));
    if (vacio) { descartados++; continue; }
    bloques.push({ tipo: b.tipo, ...limpio });
  }
  descartados += Math.max(0, lista.length - MAX_BLOQUES);
  if (!bloques.some(b => b.tipo === 'cierre')) bloques.push({ tipo: 'cierre' });
  return { bloques, descartados };
}

// Todo el texto visible de los bloques (para revisar y para entregarlo a la IA como base).
export function textoDeBloques(bloques) {
  const salida = [];
  const visitar = v => { if (typeof v === 'string') salida.push(v); else if (Array.isArray(v)) v.forEach(visitar); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== 'url' && k !== 'tipo') visitar(x); }); };
  visitar(bloques);
  return salida.join('\n');
}

const cifras = s => [...String(s).matchAll(/\$\s?\d[\d.,]*|\b\d{1,3}(?:[.,]\d{3})+\b|\b\d+\s?%/g)].map(m => m[0].replace(/[\s$.]/g, '').replace(/,/g, ''));

// Precios, porcentajes y montos de los bloques que no aparecen en lo que la persona entregó (briefing, plantilla base o instrucción).
export function revisarDatos(bloques, textoPermitido) {
  const permitidas = new Set(cifras(textoPermitido));
  const alertas = [];
  const revisar = (texto, donde) => { for (const c of new Set(cifras(texto))) if (!permitidas.has(c)) alertas.push(`${donde}: la cifra «${c}» no está en tus datos. Confírmala o corrígela antes de enviar.`); };
  bloques.forEach((b, i) => {
    const donde = `Bloque ${i + 1} (${b.tipo})`;
    revisar(textoDeBloques([b]), donde);
    // El valor del cupón es un número (no sale en el texto del bloque): debe estar en lo que la persona entregó.
    if (b.tipo === 'cupon' && b.valor && !new Set([...String(textoPermitido).matchAll(/\d[\d.,]*/g)].map(m => m[0].replace(/[.,]/g, ''))).has(String(b.valor))) {
      alertas.push(`${donde}: el valor del cupón «${b.valor}» no está en tus datos. Confírmalo o corrígelo antes de enviar.`);
    }
  });
  return alertas;
}

// marca/logos/base (opcionales): la configuración general de Mailing > Configuración (ver marca.js); sin ellas sale el diseño de siempre.
export function renderizar({ bloques, preheader = '', marca, logos, base, cupon }) {
  const { bloques: limpios } = validarBloques(bloques);
  return armarCorreoIndexstore({ preheader: t(preheader, 200), bloques: limpios, marca, logos, base, cupon });
}

// Texto visible de un HTML, en trozos (uno por bloque de texto), normalizado para comparar: sin mayúsculas, tildes, signos ni flechas.
const ENTIDADES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rarr: ' ', middot: ' ', hellip: ' ', ntilde: 'ñ', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', iexcl: '¡', iquest: '¿' };
const normalizarTexto = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').trim();
function trozosVisibles(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-zA-Z]+);/g, (m, n) => (n in ENTIDADES ? ENTIDADES[n] : m))
    .split('\n').map(x => x.trim()).filter(Boolean);
}

// Textos del HTML original que NO aparecen en el correo armado con los bloques (la reestructuración con IA puede omitir o fundir un título, un párrafo o un botón).
// Compara contra el correo ya renderizado, así cabecera y pie (que agrega el sistema) no cuentan como pérdida. Devuelve hasta `max` frases para avisarle a la persona.
export function contenidoPerdido(htmlOriginal, bloques, contexto = {}, max = 8) {
  const nuevo = normalizarTexto(trozosVisibles(renderizar({ ...contexto, bloques })).join(' '));
  const perdidos = [];
  for (const trozo of trozosVisibles(htmlOriginal)) {
    const n = normalizarTexto(trozo);
    if (n.replace(/ /g, '').length < 8 || nuevo.includes(n) || /\{\{|\}\}|\{%/.test(trozo)) continue;
    if (!perdidos.includes(trozo)) perdidos.push(trozo);
  }
  return perdidos.slice(0, max).map(x => (x.length > 90 ? x.slice(0, 87) + '…' : x));
}
