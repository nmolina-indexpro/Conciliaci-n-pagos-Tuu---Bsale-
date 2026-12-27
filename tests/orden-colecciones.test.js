import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordenObjetivoVentas, calcularMovimientos, aplicarMovimientos, ordenarColeccion } from '../lib/orden-colecciones.js';

// Vienen en orden de más vendidos (así los entrega Shopify con BEST_SELLING).
const ventas = [
  { id: 'a', stock: 3, rastrea: true },
  { id: 'b', stock: 0, rastrea: true },      // agotado aunque se venda mucho
  { id: 'c', stock: 50, rastrea: true },     // mucho stock no lo adelanta
  { id: 'd', stock: 0, rastrea: false },     // servicio sin inventario: disponible
  { id: 'e', stock: -2, rastrea: true },
];

test('disponibles por más vendido y agotados al final', () => {
  assert.deepEqual(ordenObjetivoVentas(ventas), ['a', 'c', 'd', 'b', 'e']);
});

test('los movimientos llevan del orden actual al objetivo', () => {
  const actual = ['e', 'd', 'c', 'b', 'a'];
  const objetivo = ordenObjetivoVentas(ventas);
  assert.deepEqual(aplicarMovimientos(actual, calcularMovimientos(actual, objetivo)), objetivo);
});

test('cualquier colección se deja en manual y ordenada por ventas', async () => {
  let orden = ['e', 'd', 'c', 'b', 'a'];
  let manual = false;
  const nodos = ids => ids.map(id => { const p = ventas.find(x => x.id === id); return { id, totalInventory: p.stock, tracksInventory: p.rastrea }; });
  const gql = async (q, v) => {
    if (q.includes('collectionUpdate')) { manual = true; return { data: { collectionUpdate: { userErrors: [] } } }; }
    if (q.includes('collectionReorderProducts')) { orden = aplicarMovimientos(orden, v.moves); return { data: { collectionReorderProducts: { job: { id: 'j', done: true }, userErrors: [] } } }; }
    const ids = v.orden === 'BEST_SELLING' ? ventas.map(p => p.id) : orden;
    return { data: { collection: { products: { pageInfo: { hasNextPage: false }, nodes: nodos(ids) } } } };
  };
  const r = await ordenarColeccion(gql, { id: '1', handle: 'baterias', sortOrder: 'BEST_SELLING' });
  assert.equal(manual, true);
  assert.equal(r.completa, true);
  assert.deepEqual(orden, ['a', 'c', 'd', 'b', 'e']);
});
