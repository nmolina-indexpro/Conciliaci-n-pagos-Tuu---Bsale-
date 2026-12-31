// Camino «Por características» de "Atención en mesón": filtros y catálogo (tienda simulada). Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import F from '../../public/atencion-filtros.js';
import { catalogo, limpiarCacheCatalogo } from '../../lib/atencion-catalogo.js';

const cargador = (sku, marca, volt, punta, calidad, stock) => ({ sku, titulo: `Cargador ${marca.join(' ')} ${sku}`, stock, precio: 1000, filtros: { marca, volt, amp: '2', watt: '45', punta, calidad } });
const ITEMS = [
  cargador('A1', ['hp'], '19.5', '4-5-x-3-0-mm', 'original', 0),
  cargador('A2', ['hp', 'dell'], '19.5', '4-5-x-3-0-mm', 'alternativo', 3),
  cargador('A3', ['asus'], '19', '4-0-x-1-35-mm', 'original', 2),
];

test('filtros: se combinan, esconden lo que no tiene stock y lo disponible sale primero', () => {
  assert.deepEqual(F.resultados(ITEMS, { marca: 'hp' }, '').map((i) => i.sku), ['A2', 'A1']);
  assert.deepEqual(F.resultados(ITEMS, { marca: 'dell' }, '').map((i) => i.sku), ['A2']);
  assert.deepEqual(F.resultados(ITEMS, {}, 'a3').map((i) => i.sku), ['A3']);
  const volt = F.opciones('cargador', ITEMS, { marca: 'hp' }, '').find((g) => g.f === 'volt');
  assert.deepEqual(volt.opciones.map((o) => o.v), ['19.5']);
});

test('filtros: elegir de nuevo quita y una elección que no calza suelta las que la bloquean', () => {
  const sel = F.elegir('cargador', ITEMS, {}, 'marca', 'hp');
  assert.deepEqual(F.elegir('cargador', ITEMS, sel, 'marca', 'hp'), {});
  const otra = F.elegir('cargador', ITEMS, { ...sel, volt: '19.5' }, 'marca', 'asus');
  assert.deepEqual(otra, { marca: 'asus' });
});

const ficha = (handle, campos = {}) => ({ reference: { handle, fields: Object.entries(campos).map(([key, value]) => ({ key, value })) } });
const producto = (sku, titulo, extra = {}) => ({
  title: titulo, handle: 'p-' + sku.toLowerCase(), status: 'ACTIVE', onlineStoreUrl: 'https://ejemplo.test/p', featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/x.jpg' } } },
  variants: { nodes: [{ sku, price: '15990.0', inventoryQuantity: 4 }] }, ...extra,
});

test('catálogo: recorre las páginas, no repite códigos, omite borradores y usa caché', async () => {
  limpiarCacheCatalogo();
  let llamadas = 0;
  const gql = async (_consulta, variables) => {
    llamadas++;
    const pagina = variables.after ? 2 : 1;
    const nodes = pagina === 1 ? [producto('CARDX01', 'Cargador Alternativo Premium HP 45W'), producto('CARBORR', 'Borrador', { status: 'DRAFT' })] : [producto('CARDX01', 'Repetido'), producto('CARAL02', 'Cargador Alternativo Dell 65W')];
    return { data: { collections: { nodes: [{ products: { nodes, pageInfo: { hasNextPage: pagina === 1, endCursor: 'c' + pagina } } }] } } };
  };
  const r = await catalogo('cargador', gql, 1000);
  assert.deepEqual(r.items.map((i) => [i.sku, i.filtros.calidad, i.precio, i.stock]), [['CARDX01', 'daxis', 15990, 4], ['CARAL02', 'alternativo', 15990, 4]]);
  await catalogo('cargador', gql, 2000);
  assert.equal(llamadas, 2);
  assert.equal(await catalogo('otro', gql, 1000), null);
});

test('catálogo: cargador lee marca, voltaje y punta de sus fichas', async () => {
  limpiarCacheCatalogo();
  const nodo = producto('CAR1', 'Cargador Original HP', { marca: ficha('hp'), va: { reference: { campo: { value: '19.5V | 2.31A' } } },watt: ficha('45-w'), punta: ficha('4-5-x-3-0-mm') });
  const gql = async () => ({ data: { collections: { nodes: [{ products: { nodes: [nodo], pageInfo: { hasNextPage: false } } }] } } });
  const [i] = (await catalogo('cargador', gql, 1000)).items;
  assert.equal(i.filtros.calidad, 'original');
  assert.equal(i.nombre, 'Cargador Original');
  assert.deepEqual([i.filtros.marca, i.filtros.volt, i.filtros.amp, i.filtros.watt, i.filtros.punta], [['hp'], '19.5', '2.31', '45', '4-5-x-3-0-mm']);
});
