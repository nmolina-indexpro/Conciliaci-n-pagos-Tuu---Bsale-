// Atención en mesón: previsualización del buscador y lista de modelos. Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import A from '../../public/atencion-calculo.js';
import B from '../../public/atencion-buscador.js';
import { modelosDeTienda } from '../../lib/atencion-meson.js';

const MODELOS = ['Acme 240 G6', 'Acme 240 G7', 'Acme 250 G6', 'Acme Inspiron 15 3511', 'Otra 240', 'Acme Rog G614JJ'];

test('las opciones se ordenan por parecido y van acotando', () => {
  assert.deepEqual(B.mejores('acme 240', MODELOS).slice(0, 2), ['Acme 240 G6', 'Acme 240 G7']);
  assert.equal(B.mejores('acme 240 g7', MODELOS)[0], 'Acme 240 G7');
  assert.equal(B.mejores('240g6', MODELOS)[0], 'Acme 240 G6');
  assert.equal(B.mejores('inspirion 35', MODELOS)[0], 'Acme Inspiron 15 3511');
  assert.ok(!B.mejores('acme 240', MODELOS).includes('Acme Rog G614JJ')); // el número escrito manda: la marca sola no basta
  assert.deepEqual(B.mejores('zzz 999', MODELOS), []);
  assert.equal(B.mejores('acme', MODELOS, { n: 3 }).length, 3);
});

test('en el catálogo tienen que estar todas las palabras', () => {
  const productos = ['Cargador Acme 19.5V 45W CAR1', 'Cargador Otra 19V 45W CAR2'];
  assert.deepEqual(B.mejores('acme 45w', productos, { completo: true }), ['Cargador Acme 19.5V 45W CAR1']);
});

test('la lista de modelos junta el catálogo guardado y la compatibilidad aprobada, con sus repuestos', async () => {
  const sql = { query: async (consulta) => (consulta.includes('modelos_notebook_cache')
    ? { rows: [{ datos: {
      cargador: [{ titulo: 'Cargador Notebook Acme 240 G6 (45W) - Original', sku: 'base1', skuProductoReal: 'car1' }],
      bateria: [{ titulo: 'Batería Acme 240 G6 (XX04) - Original', sku: 'BAT1' }],
      pantalla: [{ titulo: 'Pantalla Acme 240 G4, G5, G6 | HD', sku: 'PAN1' }],
    } }] }
    : { rows: [{ marca: 'Acme', modelo: '250 G6', sku_bateria: 'BAT2', sku_pantalla: '', sku_cargador: 'CAR1 / CAR2' }] }) };
  assert.deepEqual(await modelosDeTienda(sql), [{ n: 'Acme 240 G6', s: ['CAR1', 'BAT1'] }, { n: 'Acme 250 G6', s: ['CAR1', 'CAR2', 'BAT2'] }]);
});

test('si una de las dos fuentes falla, la otra igual sirve', async () => {
  const sql = { query: async (consulta) => { if (consulta.includes('modelos_notebook_cache')) throw new Error('sin tabla'); return { rows: [{ marca: 'Acme', modelo: 'Acme 14 X', sku_cargador: 'CAR3' }] }; } };
  assert.deepEqual(await modelosDeTienda(sql), [{ n: 'Acme 14 X', s: ['CAR3'] }]);
});

test('sin saber el equipo se sugiere qué preguntar, según lo que vino a buscar', () => {
  const servicios = [{ clave: 'limpieza', sku: 'SER009', precio: 500 }];
  const ids = (datos) => A.sugerenciasSinEquipo({ servicios, ...datos }).map((t) => t.id);
  assert.deepEqual(ids({ tipo: 'cargador', marca: 'Asus' }), ['bateria', 'mantencion']);
  assert.deepEqual(ids({ tipo: 'bateria', marca: 'HP' }), ['cargador', 'mantencion']);
  assert.deepEqual(ids({ tipo: 'pantalla' }), ['bisagra', 'mantencion']);
  assert.deepEqual(ids({ tipo: 'cargador', marca: 'Lenovo' }), ['mantencion']); // batería Lenovo ya no se trabaja
  assert.match(A.sugerenciasSinEquipo({ tipo: 'cargador', marca: 'Asus', servicios })[1].frase, /tu Asus: limpieza interna por \$500/);
});
