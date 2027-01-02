// Vender desde la tienda web: qué producto se agrega según la ficha que se tocó.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productoDeTienda } from '../../lib/atencion-productos.js';

const variante = (id, sku, precio, stock = 3) => ({ id: `gid://shopify/ProductVariant/${id}`, sku, title: 'Default Title', price: String(precio), inventoryQuantity: stock, media: { nodes: [] } });
const producto = (handle, title, variantes, extra = {}) => ({ handle, title, status: 'ACTIVE', featuredMedia: null, variants: { nodes: variantes }, ...extra });
const REALES = { CARHP06: producto('cargador-hp', 'Cargador HP 45W - Original', [variante(1, 'CARHP06', 32900)]), CARDMHP06: producto('cargador-hp-alt', 'Cargador HP 45W - Alternativo', [variante(2, 'CARDMHP06', 19900)]) };
const FICHAS = [
  REALES.CARHP06,
  producto('cargador-para-equipo', 'Cargador para notebook HP 240 G6', [variante(9, '', 35000)], { real: { reference: { variants: { nodes: [{ sku: 'CARHP06' }] } } }, cargador: { value: 'CARDMHP06' } }),
  producto('cargador-dos', 'Cargador para notebook HP 250', [variante(10, '', 35000)], { cargador: { value: '["CARHP06","CARDMHP06"]' } }),
  producto('funda', 'Funda', [variante(21, 'FUN14', 9900), variante(22, 'FUN15', 10900)]),
];
const deps = { gql: async (_, { q }) => {
  const handle = /^handle:'(.*)'$/.exec(q)?.[1];
  const sku = /^sku:(\w+)\*$/.exec(q)?.[1];
  const nodes = handle ? FICHAS.filter((p) => p.handle === handle) : sku ? Object.values(REALES).filter((p) => p.variants.nodes[0].sku.startsWith(sku)) : [];
  return { data: { products: { nodes } } };
} };
const skus = (r) => r.productos.map((p) => p.sku);

test('un producto de la tienda se agrega con su código, precio y stock', async () => {
  const r = await productoDeTienda({ handle: 'cargador-hp' }, deps);
  assert.deepEqual([r.productos[0].sku, r.productos[0].precio, r.productos[0].stock, r.productos[0].tipo], ['CARHP06', 32900, 3, 'cargador']);
});

test('una ficha por modelo vende el repuesto real: producto_real_bsale manda sobre sku_base', async () => {
  const r = await productoDeTienda({ handle: 'cargador-para-equipo' }, deps);
  assert.deepEqual(skus(r), ['CARHP06']);
  assert.equal(r.productos[0].precio, 32900, 'el precio es el del repuesto, no el de la ficha');
});

test('con varios posibles los devuelve para elegir, y el elegido se pide por código', async () => {
  assert.deepEqual(skus(await productoDeTienda({ handle: 'cargador-dos' }, deps)), ['CARHP06', 'CARDMHP06']);
  assert.deepEqual(skus(await productoDeTienda({ sku: 'CARDMHP06' }, deps)), ['CARDMHP06']);
});

test('la variante marcada en la ficha es la que se agrega; sin marcar, se elige', async () => {
  assert.deepEqual(skus(await productoDeTienda({ handle: 'funda', variante: '22' }, deps)), ['FUN15']);
  assert.deepEqual(skus(await productoDeTienda({ handle: 'funda' }, deps)), ['FUN14', 'FUN15']);
});

test('lo que no existe no agrega nada, y el texto raro no llega a la consulta', async () => {
  assert.deepEqual(await productoDeTienda({ handle: 'no-existe' }, deps), { productos: [] });
  assert.deepEqual(await productoDeTienda({ handle: "' OR title:*" }, { gql: async (_, { q }) => { assert.equal(q, "handle:'ortitle'"); return { data: { products: { nodes: [] } } }; } }), { productos: [] });
  assert.deepEqual(await productoDeTienda({}, deps), { productos: [] });
});
