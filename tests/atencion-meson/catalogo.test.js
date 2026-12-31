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

test('catálogo: si no llegan los metaobjetos, los filtros salen del título y el montaje del id', async () => {
  const vacia = (id = '1') => ({ value: `gid://shopify/Metaobject/${id}`, reference: null });
  const leer = async (tipo, ...nodos) => {
    limpiarCacheCatalogo();
    const gql = async () => ({ data: { collections: { nodes: [{ products: { nodes: nodos, pageInfo: { hasNextPage: false } } }] } }, errors: [{ message: 'sin acceso a metaobjetos' }] });
    return (await catalogo(tipo, gql, 1000)).items.map((i) => i.filtros);
  };
  const campos = { marca: vacia(), va: vacia(), watt: vacia(), punta: vacia() };
  const c = await leer('cargador',
    producto('C1', 'Cargador HP 19.5V 2.31A 45W Plug 4.5X3.0mm - Original', campos),
    producto('C2', 'Cargador Lenovo 20V 3.25A 65W Plug USB - Original', campos),
    producto('C3', 'Cargador Acer 19V 3.42A 65W Plug USB-C - Original', campos),
    producto('C4', 'Cargador Hp, Dell, Asus, Lenovo de 20V 3.25A Plug 65W Plug USB-C - Daxis', campos));
  assert.deepEqual(c.map((f) => [f.marca.join(), f.volt, f.amp, f.watt, f.punta]), [
    ['hp', '19.5', '2.31', '45', '4-5-x-3-0-mm'], ['lenovo', '20', '3.25', '65', 'usb-rectangular-amarilla'], ['acer', '19', '3.42', '65', 'usb-c'], ['hp,dell,asus,lenovo', '20', '3.25', '65', 'usb-c'],
  ]);
  const b = await leer('bateria',
    producto('B1', 'Batería Hp AB123 - Original', { marca: vacia(), montaje: vacia('186245742771') }),
    producto('B2', 'Batería Dell CD456 - Alternativa', { marca: vacia(), montaje: vacia('186245808307') }));
  assert.deepEqual(b.map((f) => [f.marca.join(), f.codigo, f.montaje]), [['hp', 'AB123', 'extraible'], ['dell', 'CD456', 'interna']]);
});
