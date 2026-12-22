// Plazos de compra: el cálculo (fecha límite y cantidad), lo que viene en camino, el aviso, el correo y la lectura contra una base Postgres en memoria (PGlite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from '../mailing/_pg.js';
import { asegurarTablaComparativoVentas, asegurarTablaStockHistorico, asegurarTablaProductosTransito } from '../../lib/db.js';
import { leerDatos, guardarSku, guardarConfig, armarEnCamino, estadisticaSku, decidirAviso, armarCorreoPlazos } from '../../lib/plazos-compra.js';
import PLAZOS from '../../public/plazos-compra-calculo.js';

const HOY = '2027-01-01';
const LINEA = { lineas: { CARGADOR: { dias: 60, meses: 3, colchon: 0 } }, agrupar: 30, aviso: 14, minimo: 6 };
// 1 unidad al día
const prod = (sku, stock, extra = {}) => ({ sku, nombre: sku, categoria: 'CARGADOR', stock, ventas: 183, diasSin: 0, diasVida: 183, enCamino: [], ...extra });
const planificar = (productos, fecha) => PLAZOS.planificar({ hoy: HOY, productos }, LINEA, fecha);

test('fecha límite = agotamiento menos los días de viaje, y pide los meses desde que llega', () => {
  const f = planificar([prod('A', 100)]).filas[0];
  assert.equal(f.fechaAgota, PLAZOS.sumarDias(HOY, 100));
  assert.equal(f.fechaLimite, PLAZOS.sumarDias(HOY, 40));
  assert.equal(f.cantidad, Math.ceil(3 * 30.4)); // llega justo cuando se acaba
  assert.equal(f.diasSinStockSiPaga, 0);
});

test('si el plazo ya venció avisa los días que quedará sin stock', () => {
  const p = planificar([prod('A', 10)]);
  assert.equal(p.filas[0].atrasado, true);
  assert.equal(p.proximo.dias, 0);
  assert.equal(p.filas[0].diasSinStockSiPaga, 50);
  assert.equal(p.proximo.conQuiebre, 1);
});

test('lo que viene en camino atrasa el plazo y se descuenta de la cantidad', () => {
  const f = planificar([prod('A', 100, { enCamino: [{ cantidad: 50, llega: PLAZOS.sumarDias(HOY, 30) }] })]).filas[0];
  assert.equal(f.agota, 150);
  assert.equal(f.limite, 90);
  assert.equal(f.cantidad, Math.ceil(3 * 30.4));
});

test('avisa si se corta antes de que llegue lo ya pedido', () => {
  const f = planificar([prod('A', 10, { enCamino: [{ cantidad: 200, llega: PLAZOS.sumarDias(HOY, 30) }] })]).filas[0];
  assert.equal(f.huecoAntesDeLlegar, PLAZOS.sumarDias(HOY, 10));
  assert.equal(f.agota, 230);
});

test('agrupa en el pedido lo que vence cerca, y con fecha de pago elegida recalcula', () => {
  const p = planificar([prod('A', 70), prod('B', 90), prod('C', 400)]);
  assert.deepEqual(p.filas.filter((f) => f.enPedido).map((f) => f.sku), ['A', 'B']);
  assert.equal(p.proximo.fecha, PLAZOS.sumarDias(HOY, 10));
  const conFecha = planificar([prod('A', 70), prod('B', 90)], PLAZOS.sumarDias(HOY, 30));
  assert.equal(conFecha.filas.find((f) => f.sku === 'A').diasSinStockSiPaga, 20);
});

test('corrige el ritmo por días sin stock, sin pasar del doble, y no con datos dudosos', () => {
  assert.equal(PLAZOS.ritmo({ ventas: 92, diasSin: 91, diasVida: 183 }).dia, 1);
  assert.equal(PLAZOS.ritmo({ ventas: 92, diasSin: 110, diasVida: 183 }).dia, (92 / 183) * 2);
  assert.equal(PLAZOS.ritmo({ ventas: 92, diasSin: 91, diasVida: 183, dudoso: true }).corregido, false);
});

test('cuenta los días sin stock de la ventana desde el stock de hoy', () => {
  const r = estadisticaSku({ hoy: HOY, stock: 0, ventas: { '2026-07-10': 1, '2026-12-22': 2 } });
  assert.equal(r.ventas, 3);
  assert.equal(r.diasSin, 9);
});

test('en camino: ignora lo ya recibido y no cuenta dos veces un pedido registrado como envío', () => {
  const envio = { referencia: 'E1', fecha_eta: '2027-02-01', fecha_salida: '2026-12-10', creado: '2026-12-10', productos: [{ sku: 'ABCD1', nombre: 'x', cantidad: 20 }] };
  const marca = { cantidad: 20, llega: '2027-03-01', en: '2026-12-05' };
  assert.deepEqual(armarEnCamino({ hoy: HOY, sku: 'ABCD1', envios: [envio], marca }).map((e) => e.origen), ['transito']);
  assert.deepEqual(armarEnCamino({ hoy: HOY, sku: 'ABCD1', envios: [envio], recepciones: { '2026-12-20': 20 } }), []);
  assert.deepEqual(armarEnCamino({ hoy: HOY, sku: 'ABCD1', envios: [], marca }).map((e) => e.origen), ['pedido']);
});

test('el aviso sale por productos nuevos o cada 7 días, y el correo no lleva montos', () => {
  const plan = planificar([prod('A', 10)]);
  const ahora = new Date('2027-01-01T12:00:00Z');
  assert.equal(decidirAviso({ plan, ahora }).enviar, true);
  assert.equal(decidirAviso({ plan, firmaAnterior: 'A', avisoEn: '2026-12-31T12:00:00Z', ahora }).enviar, false);
  assert.equal(decidirAviso({ plan, firmaAnterior: 'A', avisoEn: '2026-12-24T12:00:00Z', ahora }).enviar, true);
  const { asunto, html } = armarCorreoPlazos(plan);
  assert.match(asunto, /pagar hoy/);
  assert.doesNotMatch(html, /\$\s?\d/);
});

test('lee de la base, respeta «no reponer» y el pedido marcado', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    await asegurarTablaComparativoVentas(sql); await asegurarTablaStockHistorico(sql); await asegurarTablaProductosTransito(sql);
    await sql`INSERT INTO comparativo_tipos (id, nombre) VALUES (1, 'CARGADOR')`;
    await sql`INSERT INTO comparativo_productos (id, nombre, tipo_id, es_servicio) VALUES (10, 'CARGADOR ORIGINAL', 1, false)`;
    await sql`INSERT INTO comparativo_catalogo (sku, producto_id, variante_id) VALUES ('CAR1', 10, 100), ('CAR2', 10, 101)`;
    for (const [i, sku] of ['CAR1', 'CAR2'].entries()) await sql`INSERT INTO comparativo_lineas (documento_id, sku, periodo, fecha, nombre, cantidad, monto) VALUES (${i + 1}, ${sku}, '2026-12', '2026-12-01', 'modelo', 30, 0)`;
    await sql`INSERT INTO stock_hist_actual (stock_id, sku, cantidad) VALUES (1, 'CAR1', 5)`;
    await guardarConfig(sql, LINEA);
    await guardarSku(sql, 'excluir', { sku: 'CAR2' }, 'x');
    assert.equal(await guardarSku(sql, 'pedido', { sku: 'CAR1', cantidad: 40, llega: '2027-03-01' }, 'x'), null);
    const d = await leerDatos(sql, HOY);
    const uno = d.productos.find((p) => p.sku === 'CAR1');
    assert.equal(uno.stock, 5);
    assert.equal(uno.ventas, 30);
    assert.equal(uno.enCamino[0].cantidad, 40);
    assert.equal(d.productos.find((p) => p.sku === 'CAR2').excluido, true);
    assert.equal(await guardarSku(sql, 'pedido', { sku: 'CAR1', cantidad: 0, llega: '2027-03-01' }, 'x'), 'La cantidad pedida no es válida');
  } finally { await cerrar(); }
});
