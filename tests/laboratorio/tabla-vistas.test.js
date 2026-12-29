// Tabla maestra (filtro por columna, orden múltiple, agrupación), hojas de Excel y vistas guardadas (PGlite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from '../mailing/_pg.js';
import TABLA from '../../public/laboratorio-tabla.js';
import PLAN from '../../public/laboratorio-planificacion.js';
import { listarVistas, guardarVista, borrarVista } from '../../lib/laboratorio-vistas.js';

const columnas = new Map([
  ['nombre', { id: 'nombre', tipo: 'texto', valor: (p) => p.nombre }],
  ['stock', { id: 'stock', tipo: 'num', valor: (p) => p.stock }],
  ['cat', { id: 'cat', tipo: 'texto', valor: (p) => p.cat }],
]);
const filas = [
  { nombre: 'Batería HP', stock: 0, cat: 'BATERIA' },
  { nombre: 'Cargador Dell', stock: 12, cat: 'CARGADOR' },
  { nombre: 'Cargador HP', stock: null, cat: 'CARGADOR' },
  { nombre: 'Pantalla 15,6', stock: 5, cat: '' },
];
const nombres = (l) => l.map((p) => p.nombre);

test('filtro por columna: comparaciones, rangos, sin dato y texto sin tildes', () => {
  const f = (filtros) => nombres(TABLA.filtrarColumnas(filas, filtros, columnas));
  assert.deepEqual(f({ stock: '>0' }), ['Cargador Dell', 'Pantalla 15,6']);
  assert.deepEqual(f({ stock: '5..12' }), ['Cargador Dell', 'Pantalla 15,6']);
  assert.deepEqual(f({ stock: '0' }), ['Batería HP']);       // cero no es lo mismo que sin dato
  assert.deepEqual(f({ stock: '-' }), ['Cargador HP']);
  assert.deepEqual(f({ nombre: 'bateria' }), ['Batería HP']);
  assert.deepEqual(f({ nombre: 'cargador', stock: '>=1' }), ['Cargador Dell']);
  assert.equal(f({ stock: '>' }).length, 4);                  // a medio escribir no filtra
});

test('orden múltiple con los sin dato al final en ambos sentidos', () => {
  const o = (ordenes) => nombres(TABLA.ordenarVarias(filas, ordenes, columnas));
  assert.deepEqual(o([{ col: 'stock', dir: 1 }]), ['Batería HP', 'Pantalla 15,6', 'Cargador Dell', 'Cargador HP']);
  assert.deepEqual(o([{ col: 'stock', dir: -1 }]), ['Cargador Dell', 'Pantalla 15,6', 'Batería HP', 'Cargador HP']);
  assert.deepEqual(o([{ col: 'cat', dir: 1 }, { col: 'stock', dir: -1 }]), ['Batería HP', 'Cargador Dell', 'Cargador HP', 'Pantalla 15,6']);
});

test('agrupación con subtotales y grupos cerrados', () => {
  const l = TABLA.agrupar(filas, (p) => p.cat, new Set(['CARGADOR']), [columnas.get('stock')]);
  const grupos = l.filter((x) => x.grupo != null);
  assert.deepEqual(grupos.map((g) => [g.grupo, g.cuantos, g.totales.stock, g.cerrado]), [['BATERIA', 1, 0, false], ['CARGADOR', 2, 12, true], ['Sin dato', 1, 5, false]]);
  assert.equal(l.length, 3 + 2); // los productos del grupo cerrado no salen
});

test('Excel: fórmulas sobre las columnas correctas, sin dato como celda vacía y aviso de datos simulados', () => {
  const periodos = [{ ini: '2026-12-21', fin: '2026-12-27', enCurso: false, dias: 7 }];
  const p = { sku: '=HYPERLINK("x")', nombre: 'N', categoria: 'C', marca: '', proveedor: '', stock: 3, v: [0], q: [null], st: [null], e: [0], n: [0],
    a: { origen: null, transito: 0, demSem: 0, v4: 0, v52: 0, diasSin: 0, eventos: 0, abc: null, xyz: null, lead: 15, seguridad: null, cobertura: null, puntoReposicion: null, sugerida: 0, estado: 'sin_movimiento', riesgo: null, fechaAgota: null } };
  const [prod, series, par] = TABLA.hojasExcel({ filas: [p], periodos, parametros: PLAN.PARAMETROS, hoy: '2026-12-29', filtrosTexto: '', simulado: true });
  const cab = prod.celdas[0].map((c) => c.v);
  const celda = (nombre) => prod.celdas[1][cab.indexOf(nombre)];
  assert.equal(celda('SKU').t, 's');                        // el texto nunca se escribe como fórmula
  assert.equal(celda('SKU').f, undefined);
  const letra = (nombre) => TABLA.letra(cab.indexOf(nombre));
  assert.ok(celda('Días de cobertura').f.includes(`${letra('Stock disponible')}2`));
  assert.ok(celda('Compra sugerida').f.includes(`${letra('Stock en tránsito')}2`));
  assert.ok(celda('Compra sugerida').f.includes('Parámetros!$B$2'));
  assert.equal(par.celdas[1][1].v, PLAN.PARAMETROS.revision);  // B2 es la celda que usan las fórmulas
  assert.deepEqual([celda('Días de cobertura').t, celda('Días de cobertura').v], ['s', '']);
  assert.equal(series.celdas[1][6].v, '');                  // sin dato no es 0
  assert.ok(par.celdas.some((f) => String(f[1]?.v).includes('SIMULADOS')));
});

test('vistas guardadas: por persona, se reemplazan por nombre y nadie borra las de otro', async () => {
  const base = await crearBase();
  try {
    const { sql } = base;
    const a = await guardarVista(sql, 'Uno@Ejemplo.cl', { nombre: ' Mi vista ', config: { rango: 26 } });
    assert.equal(a.vista.nombre, 'Mi vista');
    await guardarVista(sql, 'uno@ejemplo.cl', { nombre: 'Mi vista', config: { rango: 13 } });
    let mias = await listarVistas(sql, 'uno@ejemplo.cl');
    assert.equal(mias.length, 1);
    assert.equal(mias[0].config.rango, 13);
    assert.equal((await listarVistas(sql, 'otra@ejemplo.cl')).length, 0);
    assert.equal(await borrarVista(sql, 'otra@ejemplo.cl', mias[0].id), false);
    assert.equal(await borrarVista(sql, 'uno@ejemplo.cl', mias[0].id), true);
    assert.ok((await guardarVista(sql, 'uno@ejemplo.cl', { nombre: '', config: {} })).error);
    assert.ok((await guardarVista(sql, 'uno@ejemplo.cl', { nombre: 'x', config: { g: 'a'.repeat(30000) } })).error);
  } finally { await base.cerrar(); }
});
