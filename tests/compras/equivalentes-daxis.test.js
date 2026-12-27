// Stock Daxis "similar" (public/compras-equivalentes.js): qué alternativos quedan cubiertos por su versión Daxis.
const test = require('node:test');
const assert = require('node:assert');
const { equivalenteDaxis, hayStockDaxis, codigosBateria } = require('../../public/compras-equivalentes.js');

const p = (code, nombre, categoria, stockActual = 0) => ({ code, nombre, categoria, stockActual });
const alt = (nombre, categoria = 'BATERIA ALTERNATIVA') => p('A', nombre, categoria);

const catalogo = [
  p('BATDXHP01', 'BATERIA NOTEBOOK DAXIS HP HS04', 'BATERIA DAXIS', 0),
  p('BATDXDE03', 'BATERIA NOTEBOOK DAXIS DELL 15 5568 7560 WDX0R 42WH', 'BATERIA DAXIS', 19),
  p('BATDXHP09', 'BATERÍA DAXIS HP TF03XL', 'BATERIA DAXIS', 25),
  p('BATDXM05', 'BATERIA NOTEBOOK DAXIS MACBOOK A1466 - A1405', 'BATERIA DAXIS', 10),
  p('BATDXDE05', 'BATERIA NOTEBOOK DAXIS DELL LATITUDE E5470 YRDD6', 'BATERIA DAXIS', 7),
  p('CARDXAC01', 'CARGADOR NOTEBOOK DAXIS ACER 19V 2.37A 3.0X1.1MM', 'CARGADOR DAXIS', 42),
];

test('baterías: calza por marca y código aunque los equipos del nombre sean otros', () => {
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA DELL 15 5568 WDX0R'), catalogo).stock, 19);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA HP 15-CD TF03XL'), catalogo).stock, 25);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA MACBOOK A1405', 'BATERIA ALTERNATIVA MACBOOK'), catalogo).stock, 10);
});

test('baterías: con la versión Daxis sin stock se muestra 0 y no queda cubierta', () => {
  const s = alt('BATERIA ALTERNATIVA HP 14-AC 240 G4 HS04');
  assert.strictEqual(equivalenteDaxis(s, catalogo).stock, 0);
  assert.strictEqual(hayStockDaxis(s, catalogo), false);
});

test('baterías: otro código, otra marca o solo el modelo del notebook no cubren', () => {
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA HP 15 HS03'), catalogo), null);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA ASUS TF03'), catalogo), null);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA DELL LATITUDE E5470 6MT4T'), catalogo), null);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA DELL 15 5568'), catalogo), null);
});

test('MacBook: el mismo equipo con otra batería no cubre', () => {
  const daxis = [p('M', 'BATERIA NOTEBOOK DAXIS MACBOOK A1398-A1494', 'BATERIA DAXIS', 10)];
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA MACBOOK A1398 A1417', 'BATERIA ALTERNATIVA MACBOOK'), daxis), null);
  assert.strictEqual(equivalenteDaxis(alt('BATERIA ALTERNATIVA MACBOOK A1494', 'BATERIA ALTERNATIVA MACBOOK'), daxis).stock, 10);
});

test('códigos reconocidos por marca', () => {
  assert.deepStrictEqual([...codigosBateria('Bateria Alternativa Dell Vostro V3550 J1KND')], ['j1knd']);
  assert.deepStrictEqual([...codigosBateria('Batería Asus B31N1732')], ['b31n1732']);
  assert.deepStrictEqual([...codigosBateria('Batería Acer AC14B18J')], ['ac14b18j']);
  assert.deepStrictEqual([...codigosBateria('Batería Lenovo Ideapad 310 L15L4A01')], ['l15l4a01']);
  assert.deepStrictEqual([...codigosBateria('Bateria Alternativa Asus X441 X441SA')], []);
});

test('cargadores: calzan por especificaciones aunque el nombre se escriba distinto', () => {
  const daxis = [
    p('CARDXHP01', 'CARGADOR NOTEBOOK DAXIS HP 19.5V 2.31A 4.5*3.0', 'CARGADOR DAXIS', 58),
    p('CARDXHP02', 'Cargador Hp 19.5V 3.33A 65W Plug 4.5x3.0mm - Daxis', 'CARGADOR DAXIS', 18),
  ];
  const carga = nombre => equivalenteDaxis(alt(nombre, 'CARGADOR ALTERNATIVO'), daxis);
  assert.strictEqual(carga('CARGADOR ALTERNATIVO HP 19,5V 2.31A 45W PLUG 4.5X3.0MM').stock, 58);
  assert.strictEqual(carga('CARGADOR ALTERNATIVO HP 19.5V 2.31A PUNTA AZUL').stock, 58);
  assert.strictEqual(carga('Cargador HP 19.5V 3.33 65W Plug 4.5X3.0mm - Alternativo').stock, 18);
  assert.strictEqual(carga('CARGADOR ALTERNATIVO HP 19.5V 3.33A 7.4X5.0MM'), null); // otra punta
  assert.strictEqual(carga('CARGADOR ALTERNATIVO DELL 19.5V 2.31A 4.5X3.0MM'), null); // otra marca
  assert.strictEqual(carga('CARGADOR ALTERNATIVO HP 19.5V 4.62A 4.5X3.0MM'), null); // otro amperaje
  assert.strictEqual(carga('CARGADOR ALTERNATIVO HP 45W'), null); // sin datos suficientes
});

test('cargadores: la punta importa', () => {
  assert.strictEqual(equivalenteDaxis(alt('CARGADOR ALTERNATIVO ACER 19V 2.37A 3.0X1.1MM', 'CARGADOR ALTERNATIVO'), catalogo).stock, 42);
  assert.strictEqual(equivalenteDaxis(alt('CARGADOR ALTERNATIVO ACER 19V 2.37A 5.5X1.7MM', 'CARGADOR ALTERNATIVO'), catalogo), null);
});

test('solo aplica a cargadores y baterías alternativos', () => {
  assert.strictEqual(equivalenteDaxis(p('F', 'FUNDA NOTEBOOK HP TF03XL', 'FUNDA NOTEBOOK'), catalogo), null);
  assert.strictEqual(equivalenteDaxis(p('O', 'BATERIA ORIGINAL HP TF03XL', 'BATERIA ORIGINAL'), catalogo), null);
});
