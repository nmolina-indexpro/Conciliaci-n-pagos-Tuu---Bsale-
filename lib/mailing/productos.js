// /lib/mailing/productos.js
// Datos reales de los productos y servicios que se mencionan en un correo, leídos de la tienda (indexstore.cl) a partir de sus enlaces.
// Shopify publica /products/<handle>.json con título, precio, precio anterior, descripción y fotos (CDN de Shopify).
//  - Solo se leen enlaces de indexstore.cl con la forma /products/<handle> (nada de otros dominios: evita que el servidor sea usado para consultar direcciones ajenas).
//  - El precio, el precio anterior, la foto y el nombre de cada tarjeta se FIJAN desde la tienda después de la IA: la IA no puede inventarlos ni equivocarse.

export const HOSTS_TIENDA = ['indexstore.cl', 'www.indexstore.cl'];
export const MAX_PRODUCTOS = 8;
const SITIO_PRODUCTO = 'https://www.indexstore.cl/products/';
const HANDLE = /^[a-z0-9][a-z0-9-]{0,200}$/i;

// handle de un enlace de producto de la tienda, o null si el enlace no es de la tienda o no es de un producto.
export function handleDeUrl(valor) {
  let u;
  try { u = new URL(String(valor ?? '').trim()); } catch { return null; }
  if (!['https:', 'http:'].includes(u.protocol) || !HOSTS_TIENDA.includes(u.hostname.toLowerCase()) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) return null;
  const m = u.pathname.match(/^(?:\/collections\/[^/]+)?\/products\/([^/?#]+)\/?$/i);
  if (!m) return null;
  const handle = decodeURIComponent(m[1]).toLowerCase();
  return HANDLE.test(handle) ? handle : null;
}

export const urlProducto = handle => SITIO_PRODUCTO + handle;

// Enlaces de productos dentro de un texto libre (en orden, sin repetir).
export function handlesEnTexto(texto, max = MAX_PRODUCTOS) {
  const salida = [];
  for (const m of String(texto ?? '').matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const h = handleDeUrl(m[0].replace(/[.,;:]+$/, ''));
    if (h && !salida.includes(h)) salida.push(h);
    if (salida.length >= max) break;
  }
  return salida;
}

export function precioCLP(n) {
  return '$' + new Intl.NumberFormat('es-CL').format(Math.round(Number(n)));
}

// La foto cuadrada que usa el correo: el CDN de Shopify recorta al pedirle ancho, alto y crop.
export function imagenCuadrada(src, lado = 240) {
  try {
    const u = new URL(src);
    if (u.protocol !== 'https:' || u.hostname !== 'cdn.shopify.com') return '';
    u.searchParams.set('width', String(lado)); u.searchParams.set('height', String(lado)); u.searchParams.set('crop', 'center');
    return u.toString();
  } catch { return ''; }
}

const textoPlano = html => String(html ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// Convierte el JSON de la tienda en la ficha que usa el panel. null si no trae lo mínimo (título y precio).
export function fichaDeProducto(handle, json) {
  const p = json?.product;
  if (!p || !p.title || !Array.isArray(p.variants) || !p.variants.length) return null;
  const precios = p.variants.map(v => ({ precio: Number(v.price), antes: Number(v.compare_at_price) || 0 })).filter(v => Number.isFinite(v.precio) && v.precio > 0);
  if (!precios.length) return null;
  const menor = precios.reduce((a, b) => (b.precio < a.precio ? b : a));
  const desde = precios.some(v => v.precio !== menor.precio);
  const foto = p.images?.[0]?.src || p.image?.src || '';
  return {
    handle, url: urlProducto(handle), titulo: String(p.title).trim().slice(0, 160), tipo: String(p.product_type || '').trim().slice(0, 60),
    precio: (desde ? 'Desde ' : '') + precioCLP(menor.precio),
    precioAntes: menor.antes > menor.precio ? precioCLP(menor.antes) : '',
    descripcion: textoPlano(p.body_html).slice(0, 320),
    imagen: imagenCuadrada(foto), tieneFoto: !!imagenCuadrada(foto),
  };
}

// Lee los productos (en paralelo). Devuelve { productos, errores: [{ handle, error }] }.
export async function leerProductos(handles, { fetchFn = fetch, timeoutMs = 8000 } = {}) {
  const lista = [...new Set(handles)].filter(h => HANDLE.test(h)).slice(0, MAX_PRODUCTOS);
  const resultados = await Promise.all(lista.map(async handle => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetchFn(`${SITIO_PRODUCTO}${handle}.json`, { headers: { accept: 'application/json', 'user-agent': 'IndexStore-ERP/1.0' }, signal: ctrl.signal, redirect: 'follow' });
      if (r.status === 404) return { handle, error: 'No existe en la tienda' };
      if (!r.ok) return { handle, error: `La tienda respondió ${r.status}` };
      const ficha = fichaDeProducto(handle, await r.json().catch(() => null));
      return ficha ? { ficha } : { handle, error: 'La tienda no devolvió título y precio' };
    } catch (e) {
      return { handle, error: e?.name === 'AbortError' ? 'La tienda tardó demasiado' : 'No se pudo conectar con la tienda' };
    } finally { clearTimeout(t); }
  }));
  return { productos: resultados.filter(x => x.ficha).map(x => x.ficha), errores: resultados.filter(x => x.error).map(({ handle, error }) => ({ handle, error })) };
}

// Texto que se entrega a la IA: son datos reales, no los puede cambiar.
export function fichasParaIA(productos) {
  if (!productos.length) return '';
  return 'FICHAS LEÍDAS DEL SITIO (datos reales: úsalos tal cual; la foto y el precio se agregan solos, no escribas imágenes):\n' +
    productos.map(p => `- Nombre: ${p.titulo} | Precio: ${p.precio}${p.precioAntes ? ` (antes ${p.precioAntes})` : ''} | URL: ${p.url}${p.descripcion ? ` | Descripción: ${p.descripcion}` : ''}`).join('\n');
}

// Fija en los bloques los datos reales de cada producto, reconocido por el enlace de su botón. No toca lo que no reconoce.
export function enriquecerBloques(bloques, productos) {
  const porHandle = new Map(productos.map(p => [p.handle, p]));
  let n = 0;
  const aplicar = (obj, url, { nombre = false } = {}) => {
    const p = porHandle.get(handleDeUrl(url));
    if (!p) return;
    obj.precio = p.precio;
    if (p.precioAntes) obj.precioAntes = p.precioAntes; else delete obj.precioAntes;
    if (p.imagen) obj.imagen = p.imagen;
    if (nombre) obj.nombre = p.titulo;
    n++;
  };
  const salida = JSON.parse(JSON.stringify(bloques || []));
  for (const b of salida) {
    if (b.tipo === 'destacado') aplicar(b, b.cta?.url);
    if (b.tipo === 'tarjetas') (b.items || []).forEach(i => aplicar(i, i.cta?.url, { nombre: true }));
  }
  return { bloques: salida, enriquecidos: n };
}

// Enlaces de productos usados en los botones de los bloques (para «completar desde el sitio»).
export function handlesDeBloques(bloques) {
  const urls = [];
  for (const b of bloques || []) {
    if (b.tipo === 'destacado' || b.tipo === 'boton') urls.push(b.cta?.url, b.url);
    if (b.tipo === 'tarjetas') (b.items || []).forEach(i => urls.push(i.cta?.url));
  }
  return [...new Set(urls.map(handleDeUrl).filter(Boolean))].slice(0, MAX_PRODUCTOS);
}
