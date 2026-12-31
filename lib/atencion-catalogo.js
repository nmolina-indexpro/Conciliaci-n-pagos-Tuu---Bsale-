// /lib/atencion-catalogo.js
// Catálogo por características para "Atención en mesón" (acción `catalogo`): los productos de las colecciones de repuestos de la tienda con los datos que
// usan sus filtros. Solo lectura. Precio y stock son los de la tienda web; el stock de Bsale se revisa al preparar el documento (lib/atencion-emision.js).
import ATENCION from '../public/atencion-calculo.js';

export const COLECCIONES = {
  cargador: ['cargadores-para-notebook'],
  bateria: ['baterias-para-notebook'],
  pantalla: ['pantallas-para-notebook', 'pantallas-2-seleccion'],
};

const ref = (alias, key, campos = 'handle') => `${alias}: metafield(namespace: "custom", key: "${key}") { value reference { ... on Metaobject { ${campos} } } }`;
export const Q_CATALOGO = `query($q: String!, $after: String) { collections(first: 1, query: $q) { nodes { products(first: 50, after: $after, sortKey: COLLECTION_DEFAULT) { nodes {
  title status onlineStoreUrl featuredMedia { preview { image { url(transform: { maxWidth: 240 }) } } }
  variants(first: 1) { nodes { sku price compareAtPrice inventoryQuantity } }
  ${ref('marca', 'marca_del_producto')}
  ${ref('va', 'voltaje_amperaje', 'campo: field(key: "etiqueta_del_campo") { value }')}
  ${ref('watt', 'watt_wattio')}
  ${ref('punta', 'puntas_cargadores_filtro')}
  ${ref('calidad', 'caracteristica_producto')}
  ${ref('montaje', 'tipo_de_bateria_ext_int')}
  pulgadas: metafield(namespace: "custom", key: "pulgadas") { value }
  pines: metafield(namespace: "custom", key: "pines_conector_pantalla") { value }
  soportes: metafield(namespace: "custom", key: "soportes_panel_pantalla") { value }
} pageInfo { hasNextPage endCursor } } } } }`;

const handle = (m) => String(m?.reference?.handle || '');
const marcaBase = (n) => handle(n.marca).split('-')[0];
const numero = (t) => String(t || '').replace(',', '.').match(/\d+(\.\d+)?/)?.[0] || '';

// Si la app de la tienda no puede leer los metaobjetos (permiso read_metaobjects), `reference` llega vacía. Lo que falte se saca entonces del título,
// que sigue el formato «Cargador HP 19.5V 2.31A 45W Plug 4.5X3.0mm - Original» o «Batería Hp HT03XL - Original».
const marcaDeTitulo = (titulo) => (/\b(hp|asus|dell|lenovo|acer|msi|samsung|toshiba|sony)\b/i.exec(titulo)?.[1] || '').toLowerCase();
const medida = (titulo, patron) => patron.exec(titulo)?.[1].replace(',', '.') || '';

function puntaDeTitulo(titulo) {
  const redonda = /(\d[.,]\d+)\s*x\s*(\d[.,]\d+)\s*mm/i.exec(titulo);
  if (redonda) return `${redonda[1]}-x-${redonda[2]}-mm`.replace(/[.,]/g, '-');
  if (/usb[\s-]?c\b/i.test(titulo)) return 'usb-c';
  if (/micro[\s-]?usb/i.test(titulo)) return 'micro-usb';
  if (/usb\s+(p\s+)?naranja/i.test(titulo)) return 'usb-p-naranja';
  if (/plug\s+usb\b/i.test(titulo)) return 'usb-rectangular-amarilla';
  return /octagonal/i.test(titulo) ? 'octagonal' : '';
}

// «¿Va por dentro o se saca?» no está en el título; el id del metaobjeto sí llega aunque no se pueda leer.
const MONTAJE_POR_ID = { 186245808307: 'integrada', 186245742771: 'extraible' };
const idMetaobjeto = (m) => String(m?.value || '').match(/Metaobject\/(\d+)/)?.[1] || '';

function filtrosCargador(n, titulo, sku) {
  const [v, a] = String(n.va?.reference?.campo?.value || '').split('|');
  const punta = handle(n.punta) || puntaDeTitulo(titulo);
  const marca = /hp, dell/i.test(titulo) ? ['hp', 'dell', 'asus', 'lenovo'] : [marcaBase(n) || marcaDeTitulo(titulo)].filter(Boolean);
  return {
    marca,
    volt: numero(v) || medida(titulo, /(\d{1,2}(?:[.,]\d+)?)\s*V\b/i),
    amp: numero(a) || medida(titulo, /(\d{1,2}(?:[.,]\d+)?)\s*A\b/i),
    watt: numero(handle(n.watt).split('-')[0]) || medida(titulo, /(\d{2,3})\s*W\b/i),
    punta: punta === 'usb-c-1' ? 'usb-c' : punta,
    calidad: ATENCION.calidadDe(sku, titulo),
  };
}

function filtrosBateria(n, titulo, sku) {
  const caracteristica = handle(n.calidad), montaje = handle(n.montaje) || MONTAJE_POR_ID[idMetaobjeto(n.montaje)] || '';
  const calidad = caracteristica === 'alternativo-premium' ? 'daxis' : caracteristica === 'alternativo' ? 'alternativo' : ATENCION.calidadDe(sku, titulo);
  // «Bateria Notebook JC04 - ...»: el código es la tercera palabra del título.
  const codigo = (titulo.split(' - ')[0].split(/\s+/)[2] || '').toUpperCase();
  return { marca: [marcaBase(n) || marcaDeTitulo(titulo)].filter(Boolean), codigo, montaje: montaje.includes('extraible') ? 'extraible' : montaje ? 'interna' : '', calidad };
}

function filtrosPantalla(n, titulo, segunda) {
  const soportes = n.soportes?.value || '';
  const formato = /thin\s*bezel/i.test(titulo) ? 'Thin Bezel' : /slim/i.test(titulo) ? 'Slim' : '';
  const hz = /(\d{2,3})\s*hz/i.exec(titulo)?.[1];
  return {
    pulgadas: numero(n.pulgadas?.value || /\b(1\d\.\d)\b/.exec(titulo)?.[1]),
    resolucion: (/\b(uhd|qhd|wqxga|wuxga|fhd|hd\+|hd)(?![a-z0-9])/i.exec(titulo)?.[1] || '').toUpperCase(),
    pines: numero(n.pines?.value || /(\d{2})\s*pines/i.exec(titulo)?.[1]),
    formato,
    soportes: soportes ? (/^sin/i.test(soportes) ? 'sin' : 'con') : /\bs\/b\b|sin soportes/i.test(titulo) ? 'sin' : /brackets|con soportes/i.test(titulo) ? 'con' : '',
    refresco: hz || '',
    condicion: segunda ? 'segunda' : 'nueva',
  };
}

// Producto de la tienda -> ítem del catálogo (null si no está activo o no tiene código).
export function itemDeCatalogo(n, tipo, coleccion = '') {
  const v = n?.variants?.nodes?.[0];
  const sku = String(v?.sku || '').replace(/[^A-Za-z0-9._-]/g, '').toUpperCase();
  if (!sku || n.status !== 'ACTIVE') return null;
  const titulo = String(n.title || '');
  const filtros = tipo === 'cargador' ? filtrosCargador(n, titulo, sku) : tipo === 'bateria' ? filtrosBateria(n, titulo, sku) : filtrosPantalla(n, titulo, /2-seleccion/.test(coleccion) || /2[°ª]?\s*selecci/i.test(titulo));
  return {
    sku, titulo, precio: Math.round(Number(v.price)) || null, stock: Number(v.inventoryQuantity) || 0,
    antes: Math.round(Number(v.compareAtPrice)) || null, // precio tachado de la tienda
    imagen: n.featuredMedia?.preview?.image?.url || null, url: n.onlineStoreUrl || null,
    nombre: tipo === 'pantalla' ? 'Pantalla' : `${ATENCION.NOMBRE_CATEGORIA[tipo]} ${ATENCION.NOMBRE_CALIDAD[filtros.calidad]}`,
    filtros,
  };
}

const MAX_PAGINAS = 8; // 400 productos por colección

async function leerColeccion(gql, coleccion, tipo) {
  const items = []; let after = null, incompleta = true;
  for (let pag = 0; pag < MAX_PAGINAS && incompleta; pag++) {
    const r = await gql(Q_CATALOGO, { q: `handle:${coleccion}`, after });
    if (r?.errors?.length && !r.data) throw new Error('Shopify no entregó el catálogo: ' + r.errors.map((e) => e.message).join('; ').slice(0, 160));
    if (r?.errors?.length && !pag) console.warn(`[atencion-meson] catálogo ${coleccion}: ${String(r.errors[0]?.message || '').slice(0, 200)}`);
    const c = r?.data?.collections?.nodes?.[0]?.products;
    for (const n of c?.nodes || []) { const i = itemDeCatalogo(n, tipo, coleccion); if (i) items.push(i); }
    incompleta = !!c?.pageInfo?.hasNextPage; after = c?.pageInfo?.endCursor || null;
  }
  return { items, incompleta };
}

// Guardado 5 minutos por tipo: el catálogo se consulta muchas veces seguidas en el mesón.
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map();
export const limpiarCacheCatalogo = () => cache.clear();

export async function catalogo(tipo, gql, ahora = Date.now()) {
  if (!COLECCIONES[tipo]) return null;
  const guardado = cache.get(tipo);
  if (guardado && ahora - guardado.ts < CACHE_MS) return guardado.datos;
  const partes = await Promise.all(COLECCIONES[tipo].map((c) => leerColeccion(gql, c, tipo)));
  const vistos = new Set();
  const datos = { tipo, items: partes.flatMap((p) => p.items).filter((i) => !vistos.has(i.sku) && vistos.add(i.sku)), incompleto: partes.some((p) => p.incompleta) };
  if (datos.items.length) cache.set(tipo, { ts: ahora, datos });
  return datos;
}
