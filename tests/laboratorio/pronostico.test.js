// Pronóstico del laboratorio: quiebres, elección del método, error medido sin mirar el futuro y uso en la planificación.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import PRON from '../../public/laboratorio-pronostico.js';
import PLAN from '../../public/laboratorio-planificacion.js';

const N = 53;
const periodos = Array.from({ length: N }, (_, i) => {
  const ini = PLAN.sumarDias('2026-12-28', -7 * (N - 1 - i));
  return { ini, fin: PLAN.sumarDias(ini, 6), enCurso: i === N - 1, dias: i === N - 1 ? 2 : 7 };
});
const serie = (f) => Array.from({ length: N }, (_, i) => f(i));
const producto = (venta, sinStock = () => 0) => ({ sku: 'A', nombre: 'A', categoria: 'X', marca: '', proveedor: '', stock: 10, llegadas: [], quiebres: 0, v: serie(venta), q: serie(sinStock), st: serie(() => 10), e: serie(() => 0), n: serie((i) => venta(i) * 100) });

test('venta constante: pronóstico igual y sin error', () => {
  const f = PRON.pronosticar(producto(() => 6), periodos);
  assert.equal(f.ok, true);
  assert.equal(f.semana, 6);
  assert.equal(f.mae, 0);
  assert.equal(f.wape, 0);
  assert.equal(f.probadas, 13);
});

test('las semanas con quiebre se corrigen o se dejan sin dato, y las previas a existir no cuentan', () => {
  const p = producto((i) => (i === 30 ? 3 : i === 31 ? 0 : 5), (i) => (i === 30 ? 3.5 : i === 31 ? 7 : 0));
  const s = PRON.serie(p, periodos);
  assert.equal(s.valores.length, 52); // sin la semana en curso
  assert.equal(s.valores[30], 6);     // 3 ventas en media semana con stock
  assert.equal(s.valores[31], null);
  const nuevo = producto((i) => (i < 40 ? 0 : 2), (i) => (i < 40 ? null : 0));
  assert.equal(PRON.serie(nuevo, periodos).valores.length, 12);
  const f = PRON.pronosticar(nuevo, periodos);
  assert.equal(f.ok, false);
  assert.match(f.motivo, /12 semanas/);
  assert.match(PRON.pronosticar(producto(() => 0), periodos).motivo, /No hay ventas/);
});

test('con tendencia, gana un método que la sigue; con demanda salteada se prueba Croston', () => {
  const sube = PRON.pronosticar(producto((i) => 2 + i), periodos, { detalle: true });
  assert.equal(sube.metodo.id, 'tendencia');
  assert.ok(sube.semana > 52, String(sube.semana));
  const salteada = PRON.pronosticar(producto((i) => (i % 4 === 0 ? 8 : 0)), periodos, { detalle: true });
  assert.equal(salteada.intermitente, true);
  assert.ok(salteada.metodos.some((m) => m.id === 'croston'));
  assert.ok(!salteada.metodos.some((m) => m.id === 'tendencia'));
  assert.ok(salteada.semana > 1 && salteada.semana < 3.5, String(salteada.semana)); // no se va a cero
});

test('lo «que habría dicho» en cada semana no usa esa semana ni las siguientes', () => {
  const base = producto((i) => 3 + (i % 5));
  const cambiado = producto((i) => (i >= 45 ? 500 : 3 + (i % 5)));
  const a = PRON.pronosticar(base, periodos, { detalle: true }), b = PRON.pronosticar(cambiado, periodos, { detalle: true });
  for (const m of a.metodos) {
    const n = b.metodos.find((x) => x.id === m.id);
    if (n && n.parametros === m.parametros) assert.equal(n.ajustado[45], m.ajustado[45], m.id);
  }
});

test('intervalo, horizonte y «por revisar»', () => {
  const f = PRON.pronosticar(producto((i) => (i % 2 ? 4 : 8)), periodos, { detalle: true, horizonte: 8 });
  const m = f.metodos.find((x) => x.elegido);
  assert.equal(m.futuro.length, 8);
  assert.ok(m.bajo.every((v, i) => v >= 0 && v <= m.futuro[i] && m.alto[i] >= m.futuro[i]));
  assert.equal(PRON.porRevisar(f, f.semana), false);
  assert.equal(PRON.porRevisar(f, f.semana * 3), true);
});

test('la planificación usa el pronóstico solo si se pide', () => {
  const p = producto((i) => (i >= 40 ? 10 : 2));
  p.pron = PRON.pronosticar(p, periodos);
  PLAN.analizar([p], periodos, {}, {}, '2026-12-29');
  const promedio = { ...p.a };
  PLAN.analizar([p], periodos, { demandaPlan: 'pronostico' }, {}, '2026-12-29');
  assert.equal(promedio.conPronostico, false);
  assert.equal(p.a.conPronostico, true);
  assert.equal(p.a.demSem, p.pron.semana);
  assert.ok(p.a.demSem > promedio.demSem);
  assert.equal(PLAN.normalizarParametros({ demandaPlan: 'otra' }).demandaPlan, 'promedio');
});
