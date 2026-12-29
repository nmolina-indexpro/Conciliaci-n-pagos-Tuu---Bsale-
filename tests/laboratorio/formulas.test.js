// Fórmulas del laboratorio: el analizador (sin ejecutar código), los datos que faltan, las referencias y el guardado con versiones (PGlite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from '../mailing/_pg.js';
import FORM from '../../public/laboratorio-formulas.js';
import PLAN from '../../public/laboratorio-planificacion.js';
import { listarFormulas, guardarFormula, publicarFormula, versionesFormula, restaurarVersion, archivarFormula } from '../../lib/laboratorio-formulas.js';
import { listarPaneles, guardarPanel, borrarPanel } from '../../lib/laboratorio-paneles.js';

const N = 53;
const periodos = Array.from({ length: N }, (_, i) => {
  const ini = PLAN.sumarDias('2026-12-28', -7 * (N - 1 - i));
  return { ini, fin: PLAN.sumarDias(ini, 6), enCurso: i === N - 1, dias: i === N - 1 ? 2 : 7 };
});
const serie = (f) => Array.from({ length: N }, (_, i) => f(i));
const producto = (o = {}) => {
  const p = { sku: 'A1', nombre: 'Cargador Uno', categoria: 'CARGADOR NOTEBOOK', marca: 'HP', proveedor: 'Proveedor Uno', stock: 10, llegadas: [], quiebres: 0,
    v: serie(() => 2), q: serie(() => 0), st: serie(() => 10), e: serie(() => 0), n: serie(() => 2000), ...o };
  PLAN.analizar([p], periodos, {}, {}, '2026-12-29');
  return p;
};
const entorno = FORM.entorno(periodos, PLAN.PARAMETROS);
const calcular = (expresion, p = producto(), parametros = [], formulas) => {
  const c = FORM.compilar({ expresion, parametros }, { formulas });
  assert.ok(c.ok, `${expresion}: ${c.error}`);
  return c.evaluar(p, entorno);
};
const rechaza = (expresion, patron, opciones) => {
  const c = FORM.compilar({ expresion }, opciones);
  assert.equal(c.ok, false, expresion);
  if (patron) assert.match(c.error, patron, expresion);
};

test('operadores, precedencia, decimales con coma y funciones', () => {
  assert.equal(calcular('2 + 3 * 4').valor, 14);
  assert.equal(calcular('(2 + 3) * 4').valor, 20);
  assert.equal(calcular('-2 ^ 2').valor, -4);
  assert.equal(calcular('2 ^ 3 ^ 2').valor, 512);
  assert.equal(calcular('1,5 * 2').valor, 3);
  assert.equal(calcular('1.5 * 2').valor, 3);
  assert.equal(calcular('=stock * 2').valor, 20);
  assert.equal(calcular('MAX(1; stock; 3)').valor, 10);
  assert.equal(calcular('REDONDEAR_ARRIBA(10 / 3; 1)').valor, 3.4);
  assert.equal(calcular('Redondear(10 / 3; 2)').valor, 3.33);
  assert.equal(calcular('SI(Stock > 5; "sí"; "no")').valor, 'sí');
  assert.equal(calcular('categoría = "cargador notebook"').valor, true);
  assert.equal(calcular('Y(stock > 0; O(marca = "Dell"; marca = "HP"))').valor, true);
  assert.equal(calcular('factor * stock', producto(), [{ nombre: 'Factor', valor: 1.5 }]).valor, 15);
});

test('ventanas sobre las semanas completas (la semana en curso no entra)', () => {
  const p = producto({ v: serie((i) => (i === N - 1 ? 99 : i >= N - 5 ? 4 : 2)) });
  assert.equal(calcular('ventas(4)', p).valor, 16);
  assert.equal(calcular('promedio(8)', p).valor, 3);
  assert.equal(calcular('maximo(52)', p).valor, 4);
  assert.equal(calcular('minimo(52)', p).valor, 2);
  assert.equal(calcular('mediana(3)', p).valor, 4);
  assert.equal(calcular('semana(1)', p).valor, 4);
  assert.equal(calcular('semana(5)', p).valor, 2);
});

test('un dato que falta no es cero: se propaga con su motivo', () => {
  const nuevo = producto({ q: serie((i) => (i < N - 3 ? null : 0)), v: serie((i) => (i < N - 3 ? 0 : 1)) });
  assert.deepEqual(calcular('semana(10)', nuevo), { valor: null, motivo: 'el producto no existía en esa semana' });
  assert.equal(calcular('stock / (stock - stock)').motivo, 'división por cero');
  assert.equal(calcular('cv + 1', producto({ v: serie(() => 0), n: serie(() => 0) })).motivo, 'sin dato en «cv»');
  assert.equal(calcular('SI_FALTA(cv; 7)', producto({ v: serie(() => 0), n: serie(() => 0) })).valor, 7);
  assert.equal(calcular('SI(stock > 0; 1; stock / 0)').valor, 1);
  assert.equal(calcular('RAIZ(0 - 1)').valor, null);
});

test('errores claros al escribir, antes de calcular', () => {
  rechaza('MAX(1,2)', /al menos 2/);
  rechaza('MAX(stock, 2)', /usa «;»|separador/i);
  rechaza('1.000 * stock', /ambiguo/);
  rechaza('stock +', /incompleta/);
  rechaza('stock stock', /operador/);
  rechaza('inventario * 2', /No existe la variable/);
  rechaza('abc + 1', /número/);
  rechaza('SI(stock > 0; 1; "x")', /mismo tipo/);
  rechaza('ventas(60)', /entre 1 y 52/);
  rechaza('0 < stock < 5', /encadenes/);
  rechaza('stock * 10%', /porcentaje/);
  rechaza('', /vacía/);
  rechaza('(' .repeat(200) + '1' + ')'.repeat(200));
  rechaza('1 + '.repeat(600) + '1', /larga/);
});

test('no hay forma de ejecutar código desde una fórmula', () => {
  for (const x of ['constructor', '__proto__', 'toString', 'process.exit(1)', 'eval("1")', 'Function("return 1")()', 'this', 'window', 'stock; DROP TABLE lab_formulas', 'require("fs")', '`${1}`', 'constructor(1)', 'globalThis.x'])
    rechaza(x);
  // Un texto entre comillas es solo texto.
  assert.equal(calcular('marca = "process.exit(1)"').valor, false);
});

test('fórmulas que usan otras, sin ciclos', () => {
  const formulas = new Map([['base', { expresion: 'stock * k', parametros: [{ nombre: 'k', valor: 2 }] }], ['doble', { expresion: 'base + base' }]]);
  assert.equal(calcular('doble + 1', producto(), [], formulas).valor, 41);
  const ciclo = new Map([['a1', { expresion: 'b1 + 1' }], ['b1', { expresion: 'a1 + 1' }]]);
  rechaza('a1', /circular/i, { formulas: ciclo });
  rechaza('propia + 1', /circular/i, { codigo: 'propia', formulas: new Map([['propia', { expresion: '1' }]]) });
});

test('definiciones: código, parámetros reservados y repetidos', () => {
  const def = { titulo: 'Cobertura', expresion: 'stock / demanda_semana' };
  assert.equal(FORM.codigoDe('Cobertura en semanas (ñandú)'), 'cobertura_en_semanas_nandu');
  assert.equal(FORM.codigoDe('Stock'), 'stock_f');
  assert.ok(FORM.validarDefinicion(def, { codigo: 'cob' }).definicion);
  assert.match(FORM.validarDefinicion(def, { codigo: 'stock' }).error, /ya es una variable/);
  assert.match(FORM.validarDefinicion(def, { codigo: '1x' }).error, /código/);
  assert.match(FORM.validarDefinicion({ ...def, parametros: [{ nombre: 'stock', valor: 1 }] }, { codigo: 'cob' }).error, /variable o función/);
  assert.match(FORM.validarDefinicion({ ...def, parametros: [{ nombre: 'k', valor: '' }] }, { codigo: 'cob' }).error, /número/);
  assert.equal(FORM.validarDefinicion({ ...def, parametros: [{ nombre: 'k', valor: '1,5' }] }, { codigo: 'cob' }).definicion.parametros[0].valor, 1.5);
});

test('guardar, publicar, versiones, restaurar y archivar', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const def = (expresion, titulo = 'Base') => ({ titulo, expresion, parametros: [], decimales: 1 });
    assert.match((await guardarFormula(sql, 'Ana', { codigo: 'base', definicion: def('stock +') })).error, /incompleta/);
    const base = (await guardarFormula(sql, 'Ana', { codigo: 'base', definicion: def('stock * 2') })).formula;
    assert.match((await guardarFormula(sql, 'Ana', { codigo: 'base', definicion: def('1') })).error, /Ya existe/);
    assert.deepEqual(await listarFormulas(sql), []); // sin publicar, los demás no la ven
    const usa = (await guardarFormula(sql, 'Ana', { codigo: 'usa', definicion: def('base + 1', 'Usa') })).formula;
    assert.match((await publicarFormula(sql, 'Ana', usa.id)).error, /publicado/);
    assert.equal((await publicarFormula(sql, 'Ana', base.id)).version, 1);
    assert.equal((await publicarFormula(sql, 'Ana', usa.id)).version, 1);
    assert.match((await publicarFormula(sql, 'Ana', base.id)).error, /igual/);
    assert.equal((await listarFormulas(sql)).length, 2);

    await guardarFormula(sql, 'Ana', { id: base.id, definicion: def('stock * 3') });
    let editor = await listarFormulas(sql, { editor: true });
    assert.equal(editor.find((f) => f.codigo === 'base').conCambios, true);
    assert.equal((await listarFormulas(sql)).find((f) => f.codigo === 'base').publicada.expresion, 'stock * 2'); // el borrador no afecta a los demás
    assert.equal((await publicarFormula(sql, 'Ana', base.id)).version, 2);
    assert.deepEqual((await versionesFormula(sql, base.id)).map((v) => v.version), [2, 1]);

    await restaurarVersion(sql, 'Ana', base.id, 1);
    editor = await listarFormulas(sql, { editor: true });
    assert.equal(editor.find((f) => f.codigo === 'base').borrador.expresion, 'stock * 2');
    assert.equal(editor.find((f) => f.codigo === 'base').publicada.expresion, 'stock * 3');

    // No se puede dejar rota a la que depende de ella.
    await guardarFormula(sql, 'Ana', { id: base.id, definicion: def('marca') });
    assert.match((await publicarFormula(sql, 'Ana', base.id)).error, /dejaría de funcionar: usa/);
    assert.match((await archivarFormula(sql, 'Ana', base.id)).error, /usan otras/);
    assert.equal((await archivarFormula(sql, 'Ana', usa.id)).archivada, true);
    assert.equal((await archivarFormula(sql, 'Ana', base.id)).archivada, true);
    assert.deepEqual(await listarFormulas(sql, { editor: true }), []);
    assert.ok((await guardarFormula(sql, 'Ana', { codigo: 'base', definicion: def('1') })).formula); // el código queda libre
  } finally { await cerrar(); }
});

test('paneles: cada persona los suyos; los compartidos se ven pero no se editan', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const config = { bloques: [{ tipo: 'indicador' }] };
    const mio = (await guardarPanel(sql, 'ana', 'Ana', { nombre: 'Compras', config })).panel;
    await guardarPanel(sql, 'ana', 'Ana', { nombre: 'Equipo', config, compartido: true });
    assert.match((await guardarPanel(sql, 'ana', 'Ana', { nombre: 'Compras', config })).error, /ese nombre/);
    const deBeto = await listarPaneles(sql, 'beto');
    assert.deepEqual(deBeto.map((p) => [p.nombre, p.propio]), [['Equipo', false]]);
    assert.ok(!('usuario' in deBeto[0]));
    assert.match((await guardarPanel(sql, 'beto', 'Beto', { id: deBeto[0].id, nombre: 'Mío', config })).error, /no es tuyo/);
    assert.equal(await borrarPanel(sql, 'beto', deBeto[0].id), false);
    assert.equal(await borrarPanel(sql, 'ana', mio.id), true);
    assert.match((await guardarPanel(sql, 'ana', 'Ana', { nombre: 'x', config: { bloques: 'no' } })).error, /no es válido/);
  } finally { await cerrar(); }
});
