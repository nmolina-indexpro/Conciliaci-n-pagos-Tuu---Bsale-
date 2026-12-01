import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inicioDeSemana, rangoDeLectura, normalizarParametros, lineaDeTipo, esProductoFisico, armarVentasVsAds, armarVentana, crearDias, aplicarVentas, aplicarAds, sumarDias,
} from '../lib/ventas-vs-ads.js';

// 2026-12-01 es martes.
test('inicio de semana: martes a lunes y lunes a domingo', () => {
  assert.equal(inicioDeSemana('2026-12-01', 'mar'), '2026-12-01');
  assert.equal(inicioDeSemana('2026-11-30', 'mar'), '2026-11-24'); // lunes: pertenece a la semana que empezó el martes 24
  assert.equal(inicioDeSemana('2026-11-29', 'mar'), '2026-11-24');
  assert.equal(inicioDeSemana('2026-12-01', 'lun'), '2026-11-30');
  assert.equal(inicioDeSemana('2026-11-30', 'lun'), '2026-11-30');
});

test('parámetros: límites y valores por defecto', () => {
  assert.deepEqual(normalizarParametros({}), { semanas: 8, inicio: 'mar', ventana: 2 });
  assert.equal(normalizarParametros({ semanas: 1 }).semanas, 2);
  assert.equal(normalizarParametros({ semanas: 99 }).semanas, 26);
  assert.equal(normalizarParametros({ inicio: 'lun', ventana: 40 }).ventana, 14);
  assert.deepEqual(rangoDeLectura('2026-12-01', { semanas: 3, inicio: 'mar' }), { desde: '2026-11-17', hasta: '2026-12-01' });
});

test('línea de producto por tipo', () => {
  assert.equal(lineaDeTipo('CARGADOR ORIGINAL'), 'Cargadores');
  assert.equal(lineaDeTipo('Pantalla Notebook'), 'Pantallas');
  assert.equal(lineaDeTipo('BATERIA ORIGINAL'), 'Baterías');
  assert.equal(lineaDeTipo('Servicios'), 'Servicios');
  assert.equal(lineaDeTipo('Sin tipo'), 'Otros');
  assert.equal(esProductoFisico('Servicios'), false);
  assert.equal(esProductoFisico('Sin tipo'), false);
  assert.equal(esProductoFisico('CARGADOR ORIGINAL'), true);
});

// Un detalle mínimo con el mismo formato de leerDetalle.
const dic = { skus: [{ tipo: 'CARGADOR ORIGINAL' }, { tipo: 'Pantalla Notebook' }, { tipo: 'Servicios' }, { tipo: 'Sin tipo' }] };
const linea = (fecha, doc, sku, flags, cant, neto) => [fecha, doc, sku, 0, 0, flags, cant, neto, null, 0, null];

test('ventas con IVA, documentos únicos, notas de crédito que restan y unidades solo de productos', () => {
  const dias = crearDias('2026-12-01', '2026-12-01');
  aplicarVentas(dias, { dic, lineas: [
    linea('2026-12-01', 1, 0, 0, 2, 10000), // cargadores
    linea('2026-12-01', 1, 2, 0, 1, 5000), // servicio, mismo documento
    linea('2026-12-01', 2, 1, 0, 1, 100000), // pantalla
    linea('2026-12-01', 3, 3, 0, 1, 3000), // envío
    linea('2026-12-01', 9, 0, 4, -1, -5000), // nota de crédito de un cargador
  ] });
  const d = dias.get('2026-12-01');
  assert.equal(Math.round(d.ventas), Math.round((10000 + 5000 + 100000 + 3000 - 5000) * 1.19));
  assert.equal(d.docs, 3); // la nota de crédito no cuenta como documento de venta
  assert.equal(d.unidades, 2 + 1 - 1); // cargadores 2, pantalla 1, nota de crédito -1; sin servicios ni envíos
  assert.equal(Math.round(d.lineas.Cargadores.ventas), Math.round(5000 * 1.19));
  assert.equal(Math.round(d.lineas.Servicios.ventas), Math.round(5000 * 1.19));
});

test('semana parcial se compara con el mismo tramo de la semana anterior, no con la entera', () => {
  const hoy = '2026-12-01'; // martes: la semana en curso tiene 1 día
  const lineas = [
    linea('2026-11-24', 1, 0, 0, 1, 1000), // martes anterior
    linea('2026-11-25', 2, 0, 0, 1, 9000), // resto de la semana anterior
    linea('2026-12-01', 3, 0, 0, 1, 2000), // hoy: el doble del martes anterior
  ];
  const r = armarVentasVsAds({ hoy, parametros: { semanas: 2 }, detalle: { dic, lineas }, adsFilas: [], mensajesFilas: [] });
  assert.equal(r.semanas.length, 2);
  const actual = r.semanas[1];
  assert.equal(actual.parcial, true);
  assert.equal(actual.dias, 1);
  assert.equal(Math.round(actual.ventas), Math.round(2000 * 1.19));
  assert.equal(actual.variacion.ventas, 1); // +100 % contra el martes anterior (no contra los 10.000 de la semana entera)
  assert.equal(r.semanas[0].variacion, null); // la primera no tiene semana previa leída
  assert.equal(r.semanas[0].parcial, false);
});

test('Google Ads: gasto, clics, conversiones y razones', () => {
  const hoy = '2026-12-01';
  const lineas = [linea('2026-12-01', 1, 0, 0, 1, 100000)];
  const adsFilas = [{ segments: { date: '2026-12-01' }, metrics: { costMicros: '50000000000', clicks: '200', conversions: 20 } }];
  const mensajesFilas = [{ fecha: '2026-12-01', toques: 30, mensajes: 10 }];
  const r = armarVentasVsAds({ hoy, parametros: { semanas: 2 }, detalle: { dic, lineas }, adsFilas, mensajesFilas });
  const s = r.semanas[1];
  assert.equal(s.gasto, 50000);
  assert.equal(s.costo_por_conversion, 2500);
  assert.equal(s.costo_por_mensaje, 5000);
  assert.equal(s.ventas_por_peso_ads, 2.4); // 119.000 / 50.000
  assert.equal(r.fuentes.ads, true);
});

test('ventana: ayer y hoy contra los mismos días de la semana anterior', () => {
  const dias = crearDias('2026-11-23', '2026-12-01');
  aplicarVentas(dias, { dic, lineas: [linea('2026-11-23', 1, 0, 0, 1, 1000), linea('2026-11-24', 2, 0, 0, 1, 1000), linea('2026-11-30', 3, 0, 0, 1, 3000), linea('2026-12-01', 4, 0, 0, 1, 3000)] });
  aplicarAds(dias, []);
  const v = armarVentana(dias, '2026-12-01', 2);
  assert.equal(v.actual.desde, '2026-11-30');
  assert.equal(v.previa.desde, '2026-11-23');
  assert.equal(v.variacion.ventas, 2); // 6.000 contra 2.000: +200 %
});

test('fuentes que fallan: se avisa y lo demás igual se arma', () => {
  const r = armarVentasVsAds({ hoy: '2026-12-01', parametros: { semanas: 2 }, detalle: null, adsFilas: null, mensajesFilas: null, errores: { 'Google Ads': 'sin permiso' } });
  assert.equal(r.fuentes.ventas, false);
  assert.ok(r.avisos.some((a) => a.nivel === 'error' && /Google Ads/.test(a.texto)));
  assert.equal(r.semanas.length, 2);
});

test('aviso cuando la última venta leída no es de hoy y cuando un mes no está completo', () => {
  const r = armarVentasVsAds({ hoy: '2026-12-01', parametros: { semanas: 2 }, detalle: { dic, lineas: [linea('2026-11-30', 1, 0, 0, 1, 1000)] }, estadoMeses: { '2026-11': { completo: true }, '2026-12': { completo: false } } });
  assert.ok(r.avisos.some((a) => /2026-12 no está leído completo/.test(a.texto)));
  assert.ok(r.avisos.some((a) => /30-11-2026/.test(a.texto)));
  assert.equal(sumarDias('2026-12-01', -1), '2026-11-30');
});
