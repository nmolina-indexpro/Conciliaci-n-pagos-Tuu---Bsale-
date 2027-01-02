// /lib/atencion-productos.js
// «Agregar otro producto de la tienda» en "Atención en mesón" (acción `producto`): cualquier producto con código, por nombre o por SKU.
// La tienda (Shopify) entrega nombre, foto, precio y stock. Si un código no está en la tienda se busca exacto en Bsale (sin foto). Solo lectura.
import BUSCADOR from '../public/atencion-buscador.js';

const FOTO = 'image { url(transform: { maxWidth: 160 }) }';
export const Q_PRODUCTOS = `query($q: String!, $n: Int!) { products(first: $n, query: $q, sortKey: INVENTORY_TOTAL, reverse: true) { nodes {
  title status featuredMedia { preview { ${FOTO} } }
  variants(first: 10) { nodes { sku title price inventoryQuantity media(first: 1) { nodes { preview { ${FOTO} } } } } }
} } }`;

const MAXIMO = 8;
const VACIAS = new Set(['de', 'del', 'la', 'el', 'para', 'con', 'un', 'una', 'y']);
const TILDES = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', n: 'ñ' };
const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const limpiarSku = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '').toUpperCase().slice(0, 40);

// El buscador de la tienda distingue tildes («inalambrico» no encuentra «inalámbrico»): se piden las formas con una tilde.
export function conTildes(palabra) {
  const base = sinTildes(palabra);
  if (/\d/.test(base)) return [base];
  const formas = new Set([base, palabra]);
  [...base].forEach((letra, i) => { if (TILDES[letra]) formas.add(base.slice(0, i) + TILDES[letra] + base.slice(i + 1)); });
  return [...formas];
}

// Texto escrito -> las consultas a la tienda: por nombre (todas las palabras) y, si es una sola palabra, también por código.
export function consultasDe(texto) {
  const escrito = String(texto || '').trim().slice(0, 60);
  const palabras = (escrito.toLowerCase().replace(/(\d),(\d)/g, '$1.$2').match(/[a-z0-9áéíóúüñ]+(?:[.-][a-z0-9áéíóúüñ]+)*/g) || [])
    .filter((p) => (p.length > 1 || /\d/.test(p)) && !VACIAS.has(p)).slice(0, 6);
  const codigo = /^[A-Za-z0-9][A-Za-z0-9._-]{3,39}$/.test(escrito) ? limpiarSku(escrito) : null;
  return {
    codigo,
    nombre: palabras.length ? ['sku:*', ...palabras.map((p) => `(${conTildes(p).map((f) => `title:*${f}*`).join(' OR ')})`)].join(' AND ') : null,
  };
}

export function tipoDe(sku, titulo) {
  const t = sinTildes(titulo).toLowerCase();
  if (/^SER\d/.test(sku)) return 'servicio';
  if (/^cargador/.test(t)) return 'cargador';
  if (/^bateria/.test(t)) return 'bateria';
  if (/^pantalla (para )?(notebook|portatil)/.test(t)) return 'pantalla';
  return /^funda/.test(t) ? 'funda' : 'producto';
}

function deTienda(nodo, exacto) {
  return (nodo.variants?.nodes || []).map((v) => {
    const sku = limpiarSku(v.sku), stock = Number(v.inventoryQuantity) || 0;
    // Lo archivado y agotado es ruido; solo se muestra si se pidió justo ese código.
    if (!sku || (nodo.status === 'ARCHIVED' && stock <= 0 && sku !== exacto)) return null;
    const titulo = [nodo.title, v.title === 'Default Title' ? '' : v.title].filter(Boolean).join(' · ');
    const imagen = v.media?.nodes?.[0]?.preview?.image?.url || nodo.featuredMedia?.preview?.image?.url || null;
    return { sku, titulo, precio: Math.round(Number(v.price)) || null, stock, imagen, tipo: tipoDe(sku, nodo.title) };
  }).filter(Boolean);
}

async function leerTienda(gql, q, n) {
  const r = await gql(Q_PRODUCTOS, { q, n });
  if (r?.errors?.length && !r.data) throw new Error('Shopify no entregó los productos: ' + r.errors.map((e) => e.message).join('; ').slice(0, 160));
  return r.data?.products?.nodes || [];
}

// Un código que no está publicado en la tienda: se busca exacto en Bsale, con su precio de lista y el stock de la sucursal.
async function enBsale(bsale, contexto, sku) {
  const leer = async (ruta) => { const r = await bsale(ruta); if (!r.ok) throw new Error('Bsale respondió ' + r.status); return r.json(); };
  const variante = ((await leer(`/variants.json?code=${encodeURIComponent(sku)}&expand=[product]&limit=5`)).items || [])
    .find((v) => limpiarSku(v.code) === sku && Number(v.state || 0) === 0);
  if (!variante) return null;
  const { listaId, officeId } = await contexto();
  let precio = null, stock = null;
  if (listaId) {
    const d = (await leer(`/price_lists/${listaId}/details.json?variantid=${variante.id}&limit=1`).catch(() => ({}))).items?.[0];
    if (d && String(d.variant?.id) === String(variante.id)) precio = Math.round(Number(d.variantValueWithTaxes)) || null;
  }
  if (officeId) {
    const filas = (await leer(`/stocks.json?variantid=${variante.id}&officeid=${officeId}&limit=5`).catch(() => null))?.items;
    if (filas) stock = filas.filter((s) => String(s.variant?.id) === String(variante.id)).reduce((a, s) => a + Number(s.quantityAvailable ?? s.quantity ?? 0), 0);
  }
  const titulo = [variante.product?.name, variante.description].filter(Boolean).join(' ') || sku;
  return { sku, titulo, precio, stock, imagen: null, tipo: tipoDe(sku, titulo), soloBsale: true };
}

// ---- Lo que el vendedor toca en la tienda web (burbuja «Venta», public/tienda-meson.js) ----
export const Q_DE_TIENDA = `query($q: String!) { products(first: 3, query: $q) { nodes { handle title status featuredMedia { preview { ${FOTO} } }
  variants(first: 50) { nodes { id sku title price inventoryQuantity media(first: 1) { nodes { preview { ${FOTO} } } } } }
  cargador: metafield(namespace: "custom", key: "sku_base") { value } bateria: metafield(namespace: "custom", key: "sku_base_baterias") { value }
  pantalla: metafield(namespace: "custom", key: "sku_base_pantallas") { value }
  real: metafield(namespace: "custom", key: "producto_real_bsale") { reference { ... on Product { variants(first: 1) { nodes { sku } } } } }
} } }`;

const enLista = (v) => { if (!v) return []; try { const j = JSON.parse(v); return Array.isArray(j) ? j : [v]; } catch { return [v]; } };

// Ficha de la tienda -> { productos } que se pueden agregar. Una ficha «por modelo» no vende su propio código: vende el repuesto real al que apunta
// (producto_real_bsale manda; si no, sku_base*). Con varios posibles, el vendedor elige.
export async function productoDeTienda({ handle, variante, sku }, deps) {
  const porCodigo = async (codigo) => (await buscarProductos(codigo, deps)).productos.find((p) => p.sku === codigo) || null;
  const pedido = limpiarSku(sku);
  if (pedido) { const p = await porCodigo(pedido); return { productos: p ? [p] : [] }; }
  const h = String(handle || '').toLowerCase().replace(/[^a-z0-9áéíóúüñ_-]/g, '').slice(0, 200);
  if (!h) return { productos: [] };
  const r = await deps.gql(Q_DE_TIENDA, { q: `handle:'${h}'` });
  const nodo = (r?.data?.products?.nodes || []).find((n) => n.handle === h);
  if (!nodo) return { productos: [] };
  const real = nodo.real?.reference?.variants?.nodes?.[0]?.sku;
  const enCampo = enLista(nodo.cargador?.value || nodo.bateria?.value || nodo.pantalla?.value);
  const referidos = [...new Set((real ? [real] : enCampo).map(limpiarSku).filter(Boolean))].slice(0, 6);
  if (referidos.length) return { productos: (await Promise.all(referidos.map(porCodigo))).filter(Boolean) };
  const elegida = (nodo.variants?.nodes || []).filter((v) => String(v.id).split('/').pop() === String(variante || ''));
  const vistas = elegida.length ? { ...nodo, variants: { nodes: elegida } } : nodo;
  return { productos: deTienda(vistas, null).slice(0, 12) };
}

// Devuelve { productos }: el código exacto primero, después lo que tiene stock y, entre ellos, lo que más se parece a lo escrito.
export async function buscarProductos(texto, { gql, bsale = null, contexto = null }) {
  const { codigo, nombre } = consultasDe(texto);
  if (!codigo && !nombre) return { productos: [] };
  const [porCodigo, porNombre] = await Promise.all([codigo ? leerTienda(gql, `sku:${codigo}*`, 8) : [], nombre ? leerTienda(gql, nombre, 15) : []]);
  const hallados = new Map();
  const sumar = (items) => { for (const i of items) if (!hallados.has(i.sku)) hallados.set(i.sku, i); };
  sumar(porCodigo.flatMap((n) => deTienda(n, codigo)).filter((i) => i.sku.startsWith(codigo)));
  sumar(porNombre.flatMap((n) => deTienda(n, codigo)));
  if (codigo && /\d/.test(codigo) && !hallados.has(codigo) && bsale && contexto) {
    try { const fuera = await enBsale(bsale, contexto, codigo); if (fuera) sumar([fuera]); } catch (e) { console.warn('[atencion-productos] Bsale', e.message); }
  }
  const nivel = (i) => (i.sku === codigo ? 2 : codigo && i.sku.startsWith(codigo) ? 1 : 0);
  const parecido = (i) => BUSCADOR.puntaje(`${i.titulo} ${i.sku}`, texto);
  const productos = [...hallados.values()]
    .sort((a, b) => nivel(b) - nivel(a) || Number(b.stock > 0) - Number(a.stock > 0) || parecido(b) - parecido(a) || a.titulo.localeCompare(b.titulo, 'es', { numeric: true }))
    .slice(0, MAXIMO);
  return { productos };
}
