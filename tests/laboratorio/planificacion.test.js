// Planificación del laboratorio: demanda corregida por quiebres, ABC/XYZ, stock de seguridad, compra sugerida, proyección, estados y excepciones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import PLAN from '../../public/laboratorio-planificacion.js';

const HOY = '2026-12-29';
const N = 53; // 52 semanas completas + la que está en curso
const periodos = Array.from({ length: N }, (_, i) => {
  const ini = PLAN.sumarDias('2026-12-28', -7 * (N - 1 - i));
  const enCurso = i === N - 1;
  return { ini, fin: enCurso ? HOY : PLAN.sumarDias(ini, 6), enCurso, dias: enCurso ? 2 : 7 };
});
const serie = (f) => Array.from({ length: N }, (_, i) => f(i));
const producto = (sku, { venta = () => 0, sinStock = () => 0, stock = 10, precio = 1000, proveedor = 'Proveedor Uno', llegadas = [], categoria = 'CARGADOR' } = {}) => ({
  sku, nombre: sku, categoria, marca: 'HP', proveedor, stock, llegadas, quiebres: 0,
  v: serie(venta), q: serie(sinStock), st: serie(() => stock), e: serie(() => 0), n: serie((i) => venta(i) * precio),
});
const analizar = (lista, par, lineas = {}) => PLAN.analizar(lista, periodos, par, lineas, HOY);

test('la demanda se corrige por los días sin stock, con tope del doble del promedio simple', () => {
  const estable = producto('A', { venta: () => 7 });
  assert.equal(PLAN.demanda(estable, periodos, 26).semana, 7);
  // Vendió 7 por semana la mitad del tiempo (el resto sin stock): la demanda real es 7, no 3,5.
  const medio = producto('B', { venta: (i) => (i % 2 ? 7 : 0), sinStock: (i) => (i % 2 ? 0 : 7) });
  const d = PLAN.demanda(medio, periodos, 26);
  assert.equal(d.bruta, 3.5);
  assert.equal(d.semana, 7);
  // Casi siempre sin stock: no se extrapola sin límite.
  const raro = producto('C', { venta: (i) => (i >= 48 && i < 52 ? 7 : 0), sinStock: (i) => (i >= 48 && i < 52 ? 0 : 7) });
  const r = PLAN.demanda(raro, periodos, 26);
  assert.equal(r.semana, r.bruta * 2);
  assert.equal(r.pocosDatos, false);
});

test('la semana en curso no entra en ventas ni en demanda', () => {
  const [p] = analizar([producto('A', { venta: (i) => (i === N - 1 ? 100 : 1) })]);
  assert.equal(p.a.v52, 52);
  assert.equal(p.a.v4, 4);
  assert.equal(p.a.demSem, 1);
});

test('ABC por venta neta acumulada y XYZ por variabilidad', () => {
  const lista = analizar([
    producto('GRANDE', { venta: () => 90, precio: 1000 }),
    producto('MEDIO', { venta: (i) => (i % 2 ? 24 : 6), precio: 1000 }),
    producto('CHICO', { venta: (i) => (i % 6 === 0 ? 30 : 0), precio: 1000 }),
    producto('NADA', { stock: 4 }),
  ]);
  const de = Object.fromEntries(lista.map((p) => [p.sku, p.a]));
  assert.equal(de.GRANDE.clase, 'AX');
  assert.equal(de.MEDIO.abc, 'B');
  assert.equal(de.MEDIO.xyz, 'Y');
  assert.equal(de.CHICO.xyz, 'Z');
  assert.equal(de.NADA.abc, null);          // sin ventas no hay clase (no es «C»)
  assert.equal(de.NADA.cobertura, null);    // ni cobertura: no hay demanda que dividir
  assert.equal(de.NADA.estado, 'sin_movimiento');
  assert.equal(de.NADA.riesgo, null);
});

test('punto de reposición y compra sugerida salen de las mismas cifras que se muestran', () => {
  const [p] = analizar([producto('A', { venta: (i) => (i % 2 ? 9 : 5), stock: 3, llegadas: [{ origen: 'transito', referencia: 'E-1', cantidad: 2, llega: '2027-01-10', atrasado: false }] })], { revision: 7 });
  const a = p.a;
  assert.equal(a.lead, 60);                 // importado: viene en tránsito y no hay plazo por categoría
  assert.equal(a.origen, 'importado');
  const porDia = a.demSem / 7;
  assert.equal(a.puntoReposicion, Math.ceil(porDia * a.lead + a.seguridad - 1e-9));
  assert.equal(a.sugerida, Math.ceil(porDia * (a.lead + 7) + a.seguridad - 3 - 2 - 1e-9));
  assert.equal(a.estado, 'critico');
  assert.equal(a.riesgo, 'alto');
});

test('el plazo de Plazos de compra manda sobre el supuesto', () => {
  const [p] = analizar([producto('A', { venta: () => 7 })], {}, { CARGADOR: { dias: 10 } });
  assert.equal(p.a.lead, 10);
  assert.equal(p.a.leadFuente, 'Plazos de compra');
});

test('estados: quiebre, por reponer, bien y sobrestock', () => {
  const venta = () => 7; // 1 por día, sin variación
  const lineas = { CARGADOR: { dias: 10 } };
  const [quiebre, reponer, bien, exceso] = analizar([
    producto('Q', { venta, stock: 0 }),
    producto('R', { venta, stock: 10, proveedor: 'Proveedor Uno' }),
    producto('OK', { venta, stock: 40 }),
    producto('S', { venta, stock: 500 }),
  ], {}, lineas);
  assert.equal(quiebre.a.estado, 'quiebre');
  assert.equal(reponer.a.estado, 'reponer');
  assert.equal(bien.a.estado, 'ok');
  assert.equal(bien.a.sugerida, 0);
  assert.equal(exceso.a.estado, 'sobrestock');
  const exc = (id) => PLAN.EXCEPCIONES.find((e) => e.id === id).cumple;
  assert.ok(exc('quiebre')(quiebre));
  assert.ok(exc('exceso')(exceso));
  assert.ok(!exc('exceso')(bien));
});

test('excepciones de venta extraordinaria y demanda acelerada', () => {
  const [extra, acel] = analizar([
    producto('E', { venta: (i) => (i === N - 2 ? 40 : 4) }),
    producto('A', { venta: (i) => (i >= N - 5 ? 12 : 2) }),
  ]);
  assert.equal(extra.a.extraordinaria, true);
  assert.equal(acel.a.acelerada, true);
});

test('la proyección baja día a día, suma las llegadas y da la fecha de agotamiento', () => {
  const r = PLAN.proyectar(5, 1, [{ llega: '2027-01-05', cantidad: 3 }], HOY, 30);
  assert.equal(r.niveles[0], 5);
  assert.equal(r.niveles[5], 0);
  assert.equal(r.agotaEn, 5);
  assert.equal(r.fechaAgota, '2027-01-03');
  assert.equal(r.niveles[7], 2);                 // llegan 3 y ese día se vende 1
  assert.equal(PLAN.proyectar(5, 0, [], HOY, 30).fechaAgota, null);
});

test('la simulación no modifica el análisis real', () => {
  const [p] = analizar([producto('A', { venta: () => 7, stock: 10 })], {}, { CARGADOR: { dias: 10 } });
  const antes = JSON.stringify(p.a);
  const s = PLAN.planear(p, p.a, periodos, PLAN.PARAMETROS, { CARGADOR: { dias: 10 } }, HOY, { factor: 2, pedido: 100 });
  assert.equal(s.demSem, 14);
  assert.equal(s.transito, 100);
  assert.equal(s.sugerida, 0);
  assert.equal(JSON.stringify(p.a), antes);
});

test('los parámetros fuera de rango o dañados vuelven a valores sanos', () => {
  const p = PLAN.normalizarParametros({ servicioA: 500, revision: -3, semanasDemanda: 'x', abcA: 90, abcB: 20, xyzX: null });
  assert.equal(p.servicioA, 99.9);
  assert.equal(p.revision, 0);
  assert.equal(p.semanasDemanda, 26);
  assert.equal(p.abcB, 90);
  assert.equal(p.xyzX, 0.5);
  assert.equal(PLAN.zDe(97.5).toFixed(2), '1.96');
  assert.equal(PLAN.zDe(95).toFixed(2), '1.64');
});
