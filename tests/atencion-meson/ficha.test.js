// Atención en mesón: reconocimiento del modelo, ficha del equipo, sugerencias y año. Datos inventados. Corre con `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import A from '../../public/atencion-calculo.js';
import { armarFichaEquipo, manejarAtencionMeson, Q_FICHAS } from '../../lib/atencion-meson.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { DUENOS_PROYECCION, duenosDePagina } from '../../lib/acceso-privado.js';

const ficha = (title, categoria, sku) => ({
  title, onlineStoreUrl: 'https://tienda.example/x', variants: { nodes: [{ sku: null, price: '1000' }] },
  cargador: categoria === 'cargador' ? { value: sku } : null,
  bateria: categoria === 'bateria' ? { value: JSON.stringify([sku]) } : null,
  pantalla: categoria === 'pantalla' ? { value: JSON.stringify([sku]) } : null,
  real: { reference: { variants: { nodes: [{ sku }] } } },
});
const FICHAS = [
  ficha('Cargador Notebook Acme 240 G6 (45W) - Original', 'cargador', 'CAR1'),
  ficha('Cargador Notebook Acme 240 G6 (45W) - Alternativo Premium', 'cargador', 'CARDX1'),
  ficha('Batería Acme 240 G6 (XX04) - Original', 'bateria', 'BAT1'),
  ficha('Pantalla Acme 240 G4, G5, G6 | HD | Con soportes', 'pantalla', 'PAN1'),
  ficha('Cargador Notebook Acme Rog G614JJ (240W) - Original', 'cargador', 'CAR9'),
  ficha('Cargador Notebook Acme 240 G7 (45W) - Original', 'cargador', 'CAR7'),
];
const PRECIOS = { CAR1: 3000, CARDX1: 2500, CAR7: 3100, BAT1: 4000, PAN1: 8000, SER009: 500, SER006: 200, SER020: 900, SER010: 800 };
const gql = async (query, variables) => {
  if (query === Q_FICHAS) return { data: { products: { nodes: FICHAS, pageInfo: { hasNextPage: false } } } };
  const nodes = Object.entries(PRECIOS)
    .filter(([sku]) => variables.q.includes(`"${sku}"`))
    .map(([sku, precio]) => ({ sku, price: String(precio), inventoryQuantity: 7, product: { title: 'Repuesto ' + sku, status: 'ACTIVE' } }));
  return { data: { productVariants: { nodes } } };
};
const BSALE = { CAR1: 5, BAT1: 2, CARDX1: 0 };
const stockDeSku = async (sku) => BSALE[sku] ?? null;

test('el nombre del modelo sale del título', () => {
  assert.equal(A.nombreModelo('Cargador Notebook Acme 240 G6 (45W) - Original'), 'Acme 240 G6');
  assert.equal(A.nombreModelo('Cargador Notebook Acme 15 3511 (65W) Alternativo Premium'), 'Acme 15 3511');
  assert.equal(A.nombreModelo('Batería MacBook Air 13 A1466 - Mid 2015 (EMC 2925) - Daxis'), 'MacBook Air 13 A1466');
  assert.equal(A.nombreModelo('Cargador MacBook Air (A1466) - Original'), 'MacBook Air A1466');
  assert.equal(A.nombreModelo('Pantalla Acme Inspiron 3511 | FHD | Sin soportes'), 'Acme Inspiron 3511');
});

test('la búsqueda exige un número y no confunde watts con modelo', () => {
  assert.deepEqual(A.palabrasDeBusqueda('acme'), []);
  assert.deepEqual(A.palabrasDeBusqueda('Acme 240 g6'), ['acme', '240', 'g6']);
  assert.equal(A.coincideModelo('Cargador Acme G6 (240W)', ['240', 'g6']), false);
  assert.equal(A.coincideModelo('Pantalla Acme X515EA | FHD', ['x515']), true);
  assert.equal(A.coincideModelo('Pantalla Acme X5150 | FHD', ['x515']), false);
});

test('ficha del equipo: cada categoría con su repuesto, calidad y stock', async () => {
  const r = await armarFichaEquipo('acme 240 g6', { gql, stockDeSku });
  assert.equal(r.modelo, 'Acme 240 G6');
  assert.deepEqual(r.ficha.cargador.map((i) => [i.sku, i.calidad, i.stock, i.fuenteStock]), [['CAR1', 'original', 5, 'bsale'], ['CARDX1', 'daxis', 0, 'bsale']]);
  assert.deepEqual(r.ficha.bateria.map((i) => [i.sku, i.precio]), [['BAT1', 4000]]);
  // Bsale no respondió para la pantalla: se usa el stock de la tienda y se avisa.
  assert.deepEqual(r.ficha.pantalla.map((i) => [i.sku, i.fuenteStock, i.stock]), [['PAN1', 'tienda', 7]]);
  assert.ok(r.avisos.some((a) => a.includes('Bsale')));
  assert.ok(r.servicios.some((s) => s.clave === 'limpieza' && s.precio === 500));
});

test('con varios modelos parecidos no muestra repuestos hasta elegir', async () => {
  const r = await armarFichaEquipo('acme 240', { gql, stockDeSku });
  assert.equal(r.modelo, null);
  assert.deepEqual(r.modelos, ['Acme 240 G6', 'Acme 240 G7']);
  assert.equal(r.ficha, null);
});

test('sugerencias: batería según la edad y solo con lo que hay', () => {
  const base = { modelo: 'HP 240 G6', umbral: 6, vino: 'cargador', servicios: [{ clave: 'limpieza', precio: 500 }] };
  const con = (stock) => ({ bateria: [{ stock, precio: 4000 }], cargador: [] });
  const hay = A.sugerencias({ ...base, edad: 7, ficha: con(2) });
  assert.equal(hay[0].id, 'bateria');
  assert.match(hay[0].frase, /\$4\.000/);
  assert.equal(A.sugerencias({ ...base, edad: 7, ficha: con(0) })[0].id, 'bateria-encargo');
  const sinFicha = A.sugerencias({ ...base, edad: 7, ficha: { bateria: [], cargador: [] } });
  assert.equal(sinFicha[0].id, 'mantencion');
  assert.ok(sinFicha.some((s) => s.id === 'bateria-no' && s.nota));
  assert.ok(!A.sugerencias({ ...base, edad: 4, ficha: con(2) }).some((s) => s.id.startsWith('bateria')));
  assert.ok(A.sugerencias({ ...base, edad: null, ficha: {} }).some((s) => s.id === 'sin-anio'));
});

test('lo que ya no se trabaja no se ofrece para encargar', () => {
  assert.equal(A.reglasCatalogo('HP x360 14').sinPantalla, true);
  assert.equal(A.reglasCatalogo('MacBook Air A1466').sinPantalla, true);
  assert.equal(A.reglasCatalogo('Lenovo 330').sinEncargo.bateria, true);
  assert.equal(A.reglasCatalogo('Lenovo 330').sinEncargo.cargador, false);
  const s = A.sugerencias({ modelo: 'Lenovo 330', edad: 8, umbral: 6, vino: 'cargador', ficha: { bateria: [{ stock: 0, precio: 1 }] } });
  assert.ok(!s.some((x) => x.id === 'bateria-encargo'));
});

function respuesta() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } };
}

test('año del equipo: se estima una vez y la corrección manual queda', async () => {
  reiniciarUnaVez();
  const db = new PGlite();
  const sql = async (trozos, ...valores) => {
    const texto = trozos.reduce((t, parte, i) => t + parte + (i < valores.length ? `$${i + 1}` : ''), '');
    return { rows: (await db.query(texto, valores)).rows };
  };
  let llamadas = 0;
  const deps = { getSql: async () => sql, gql: async () => gql, stockDeSku, generar: async () => { llamadas++; return '{"anio": 2018}'; } };
  const pedir = async (method, accion, { query, body } = {}) => {
    const res = respuesta();
    await manejarAtencionMeson({ method, query: { accion, ...query }, body }, res, { uid: 1, nombre: 'Vendedor', email: DUENOS_PROYECCION[0] }, deps);
    return res;
  };
  const modelo = 'Acme 240 G6';
  assert.deepEqual((await pedir('POST', 'anio', { body: { modelo } })).body, { anio: 2018, origen: 'ia' });
  await pedir('POST', 'anio', { body: { modelo } });
  assert.equal(llamadas, 1);
  assert.equal((await pedir('POST', 'anio-guardar', { body: { modelo, anio: 1980 } })).code, 400);
  assert.deepEqual((await pedir('POST', 'anio-guardar', { body: { modelo, anio: 2019 } })).body, { anio: 2019, origen: 'manual' });
  const b = await pedir('GET', 'buscar', { query: { q: 'acme 240 g6' } });
  assert.deepEqual(b.body.anio, { anio: 2019, origen: 'manual' });
});
