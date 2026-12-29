// Cruce de la compra sugerida con Productos en tránsito: qué calza, qué ya llegó y qué no se debe dar por recibido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cruzarSkus } from '../../lib/laboratorio-inventario.js';
import { armarEnCamino, enviosLlegados } from '../../lib/plazos-compra.js';
import PLAN from '../../public/laboratorio-planificacion.js';

const HOY = '2026-12-29';
const envio = (productos, o = {}) => ({ referencia: 'E1', estado: 'en_transito', fecha_salida: '2026-10-28', fecha_eta: '2027-01-02', creado: '2026-10-28', productos, ...o });
const PANTALLAS = [{ sku: 'PANT-A', nombre: 'Pantalla A', cantidad: 60 }, { sku: 'PANT-B', nombre: 'Pantalla B', cantidad: 40 }, { sku: 'PANT-C', nombre: 'Pantalla C', cantidad: 40 }];
const contar = (e, recepciones) => {
  const mapa = new Map(Object.entries(recepciones)), skus = e.productos.map((p) => p.sku);
  const llegados = enviosLlegados({ envios: [e], skus, recepciones: mapa });
  return skus.map((sku) => armarEnCamino({ hoy: HOY, sku, envios: [e], recepciones: mapa.get(sku), llegados }).reduce((s, x) => s + x.cantidad, 0));
};

test('entradas sueltas desde que salió (compras chicas, devoluciones, traslados) no dan el envío por recibido', () => {
  const recepciones = { 'PANT-A': { '2026-10-30': 30, '2026-11-25': 1, '2026-12-22': 25 }, 'PANT-B': { '2026-11-24': 25, '2026-12-15': 4, '2026-12-22': 16 }, 'PANT-C': { '2026-11-24': 15, '2026-12-15': 11 } };
  assert.deepEqual(contar(envio(PANTALLAS), recepciones), [60, 40, 40]);
});

test('cuando el envío entra completo a bodega deja de contarse, aunque siga sin marcarse como entregado', () => {
  const e = envio(PANTALLAS, { fecha_eta: '2026-12-10' });
  assert.deepEqual(contar(e, { 'PANT-A': { '2026-12-14': 60 }, 'PANT-B': { '2026-12-14': 40 }, 'PANT-C': { '2026-12-14': 38 } }), [0, 0, 0]);
  // Llegó antes de lo esperado, todo en un día.
  assert.deepEqual(contar(envio(PANTALLAS), { 'PANT-A': { '2026-11-20': 60 }, 'PANT-B': { '2026-11-20': 40 }, 'PANT-C': { '2026-11-20': 40 } }), [0, 0, 0]);
  // Entrega parcial: lo que no apareció se sigue esperando.
  assert.deepEqual(contar(e, { 'PANT-A': { '2026-12-14': 60 }, 'PANT-B': { '2026-12-14': 40 } }), [0, 0, 40]);
});

test('el cruce encuentra el código en el SKU o en el nombre y no cuenta la fila «Total»', () => {
  const e = envio([{ sku: 'MTJ123-PANT-A', nombre: 'x', cantidad: 5 }, { sku: '', nombre: 'Batería CODIGO99 3 celdas', cantidad: 2 }, { sku: 'NOEXISTE', nombre: 'otra', cantidad: 1 }, { sku: '', nombre: 'TOTAL', cantidad: 8 }]);
  const [c] = cruzarSkus([e], ['A', 'CODIGO99', 'MTJ123-PANT-A', 'PANT']);
  assert.deepEqual(c.lineas.map((l) => [l.cantidad, l.skus]), [[5, ['MTJ123-PANT-A', 'PANT']], [2, ['CODIGO99']], [1, []]]);
});

test('la compra sugerida descuenta lo que viene y guarda cuánto faltaría sin eso', () => {
  const periodos = Array.from({ length: 53 }, (_, i) => ({ ini: PLAN.sumarDias('2026-12-28', -7 * (52 - i)), enCurso: i === 52, dias: i === 52 ? 2 : 7 }));
  periodos.forEach((p) => { p.fin = PLAN.sumarDias(p.ini, 6); });
  const serie = (v) => Array.from({ length: 53 }, () => v);
  const p = { sku: 'A', nombre: 'A', categoria: 'X', stock: 0, llegadas: [{ origen: 'transito', cantidad: 100, llega: '2027-01-02' }], quiebres: 0, v: serie(7), q: serie(0), st: serie(1), e: serie(0), n: serie(100) };
  PLAN.analizar([p], periodos, {}, {}, HOY);
  assert.ok(p.a.necesidad > 0);
  assert.equal(p.a.transito, 100);
  assert.equal(p.a.sugerida, Math.max(0, p.a.necesidad - 100));
});
