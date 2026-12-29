// Chat flotante del Laboratorio: el resumen de la pantalla que viaja con la pregunta y el formato de la respuesta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import UICHAT from '../../public/laboratorio-chat.js';
import PLAN from '../../public/laboratorio-planificacion.js';

const periodos = Array.from({ length: 53 }, (_, i) => { const ini = PLAN.sumarDias('2026-12-28', -7 * (52 - i)); return { ini, fin: PLAN.sumarDias(ini, 6), enCurso: i === 52, dias: i === 52 ? 2 : 7 }; });
const prod = (sku, o = {}) => ({ sku, nombre: 'Producto ' + sku, categoria: 'X', stock: 0, llegadas: [], quiebres: 0, v: Array(53).fill(2), q: Array(53).fill(0), st: Array(53).fill(5), e: Array(53).fill(0), n: Array(53).fill(100), ...o });
const armar = () => {
  const productos = [prod('ABCD-01', { llegadas: [{ origen: 'transito', referencia: 'ENVIO 1', cantidad: 10, llega: '2027-01-02' }] }), prod('ZZZZ-99', { stock: 500 })];
  PLAN.analizar(productos, periodos, {}, {}, '2026-12-29');
  return { hoy: '2026-12-29', seccion: 'Demanda', parametros: PLAN.PARAMETROS, filtros: [], productos, filtrados: productos, elegido: productos[0], periodos, excepciones: [['Con quiebre de stock', 1]], formulas: [], estados: PLAN.ESTADOS, riesgos: PLAN.RIESGOS,
    transito: [{ referencia: 'ENVIO 1', eta: '2027-01-02', llego: false, lineas: [{ sku: 'ABCD-01', cantidad: 10, cruces: [{ sku: 'ABCD-01', contado: true }] }, { sku: 'OTRO', cantidad: 3, cruces: [] }] }] };
};

test('el resumen lleva el producto elegido, el mencionado por SKU y lo que viene en camino', () => {
  const d = armar();
  const r = UICHAT.resumenPantalla(d, '¿y el zzzz-99?');
  assert.match(r, /PRODUCTO ELEGIDO EN LA TABLA:\nSKU ABCD-01/);
  assert.match(r, /PRODUCTO MENCIONADO:\nSKU ZZZZ-99/);
  assert.match(r, /demanda\/sem 2 /);
  assert.match(r, /cuenta de la compra sugerida: demanda diaria 2 ÷ 7 = 0,29; × \(15 \+ 7 días\)/);
  assert.match(r, /cómo sale la demanda\/sem: 52 unidades vendidas en las últimas 26 semanas completas \(182 días\), con stock 182 de esos días; 52 ÷ 182 × 7 = 2 /);
  assert.match(r, /ENVIO 1: llega 2027-01-02, 13 unidades en 2 líneas, sin cruzar: OTRO \(3\)/);
  assert.match(r, /SE AGOTAN ANTES DE QUE LLEGUE LO QUE VIENE \(1/);
  assert.ok(r.length <= UICHAT.MAXIMO);
  assert.deepEqual(UICHAT.mencionados('sin códigos', d.productos), []);
});

test('el formato de la respuesta escapa el HTML y arma listas y tablas', () => {
  const h = UICHAT.md('**Hola** <img src=x onerror=alert(1)>\n\n- uno\n- dos\n\n| a | b |\n|---|---|\n| 1 | `2` |');
  assert.ok(!h.includes('<img'));
  assert.equal(UICHAT.md('*nota* y 2 * 3 * 4'), '<p><i>nota</i> y 2 * 3 * 4</p>');
  assert.match(h, /<b>Hola<\/b>/);
  assert.match(h, /<ul><li>uno<\/li><li>dos<\/li><\/ul>/);
  assert.match(h, /<th>a<\/th><th>b<\/th>.*<td>1<\/td><td><code>2<\/code><\/td>/);
});
