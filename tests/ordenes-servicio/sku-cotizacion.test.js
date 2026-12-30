import test from 'node:test';
import assert from 'node:assert/strict';
import { productosPorSku } from '../../lib/tickets-cotizacion.js';

const nodo = (title, ...v) => ({ title, variants: { edges: v.map(([sku, price, t]) => ({ node: { sku, price, title: t || 'Default Title' } })) } });

test('la cotización busca por SKU: solo las versiones que empiezan así, con el código exacto primero', () => {
  const nodos = [nodo('Pantalla 15.6', ['PT100-B', '99000', 'Brillante'], ['OTRO1', '1000', 'Otra']), nodo('Pantalla 14', ['PT100', '88000.0'])];
  assert.deepEqual(productosPorSku(nodos, 'pt100'), [
    { sku: 'PT100', titulo: 'Pantalla 14', precio: 88000 },
    { sku: 'PT100-B', titulo: 'Pantalla 15.6 - Brillante', precio: 99000 },
  ]);
  assert.deepEqual(productosPorSku(nodos, ''), []);
  assert.deepEqual(productosPorSku(undefined, 'PT100'), []);
});
