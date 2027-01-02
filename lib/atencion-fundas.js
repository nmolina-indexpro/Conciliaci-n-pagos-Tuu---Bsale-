// /lib/atencion-fundas.js
// Fundas que se sugieren en Atención en mesón: la pulgada sale de las pantallas compatibles y se eligen como máximo dos con stock, una económica y una
// mejor. Si no se sabe la medida, una de cada una de las dos más comunes. Solo lectura de Shopify y del stock de Bsale.

export const Q_FUNDAS = `query($q: String!) { products(first: 50, query: $q) { nodes { title status onlineStoreUrl
  featuredMedia { preview { image { url(transform: { maxWidth: 400 }) } } }
  variants(first: 10) { nodes { sku price inventoryQuantity } } } } }`;
const MAX_FUNDAS = 2;
// Las medidas de la gran mayoría de los notebooks (pedido del dueño): sin saber la pantalla se ofrece una de cada una.
export const MEDIDAS_COMUNES = [14, 15.6];

// Primera medida de pantalla que aparece en un título («Slim 14.0», «15,6"», «modelo 14 KNS»); gana la que trae decimales.
export function pulgadasDe(titulo) {
  const halladas = [...String(titulo || '').matchAll(/(?<![\w.,-])(1[0-7](?:[.,]\d)?)(?=$|[\s"”″'),|/]|pulg)/gi)].map((m) => m[1]);
  const elegida = halladas.find((x) => /[.,]/.test(x)) || halladas[0];
  return elegida ? Number(elegida.replace(',', '.')) : null;
}

// La pulgada del equipo: la que más se repite entre sus pantallas compatibles.
export function pulgadasDelEquipo(pantallas) {
  const cuenta = new Map();
  for (const p of pantallas || []) {
    const n = pulgadasDe(p.repuesto);
    if (n) cuenta.set(n, (cuenta.get(n) || 0) + 1);
  }
  return [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// Una funda sirve si es de la medida de la pantalla o apenas más grande (14" admite la de 14,6"; 15,6" no admite la de 14").
const calza = (funda, equipo) => funda >= equipo - 0.15 && funda <= equipo + 0.75;

// Productos de Shopify -> una entrada por funda que calza (la variante con más stock).
export function candidatas(productos, pulgadas) {
  const salida = [];
  for (const p of productos || []) {
    if (p.status !== 'ACTIVE' || !/funda/i.test(p.title) || !/notebook|laptop|port[aá]til|macbook/i.test(p.title)) continue;
    const medida = pulgadasDe(p.title);
    if (!medida || !calza(medida, pulgadas)) continue;
    const variante = (p.variants?.nodes || []).filter((v) => v.sku && Number(v.price) > 0 && Number(v.inventoryQuantity) > 0)
      .sort((a, b) => Number(b.inventoryQuantity) - Number(a.inventoryQuantity))[0];
    if (!variante) continue;
    salida.push({ sku: String(variante.sku).toUpperCase(), nombre: p.title, pulgadas: medida, precio: Math.round(Number(variante.price)), stock: Number(variante.inventoryQuantity), fuenteStock: 'tienda', url: p.onlineStoreUrl || null, imagen: p.featuredMedia?.preview?.image?.url || null });
  }
  return salida.sort((a, b) => a.precio - b.precio || a.pulgadas - b.pulgadas);
}

// La más económica y, si la hay, una claramente mejor (al menos la mitad más cara); si no, la siguiente.
export function elegir(lista) {
  if (lista.length <= MAX_FUNDAS) return lista;
  const [barata, ...resto] = lista;
  return [barata, resto.find((f) => f.precio >= barata.precio * 1.5) || resto[0]];
}

export async function fundasPara(pulgadas, { gql, stockDeSku }) {
  const r = await gql(Q_FUNDAS, { q: 'status:active AND title:*funda*' });
  // El stock de Bsale manda; si no responde, queda el de la tienda.
  const conStock = async (medida) => (await Promise.all(candidatas(r?.data?.products?.nodes, medida).map(async (f) => {
    const vivo = stockDeSku ? await stockDeSku(f.sku).catch(() => null) : null;
    return vivo == null ? f : { ...f, stock: Number(vivo), fuenteStock: 'bsale' };
  }))).filter((f) => f.stock > 0);
  if (pulgadas) return elegir(await conStock(pulgadas));
  // La más económica de cada medida común.
  return (await Promise.all(MEDIDAS_COMUNES.map(conStock))).map((lista) => lista[0]).filter(Boolean);
}
