// Herramienta del Asistente «cotizaciones_vinculo» (lib/asistente-cotizaciones.js) con Bsale SIMULADO.
// El vínculo real de Bsale está en las líneas: la factura/boleta generada desde una cotización trae relatedDetailId = id de la línea de la cotización.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HERRAMIENTAS_COTIZACIONES } from '../../lib/asistente-cotizaciones.js';

const ejecutar = HERRAMIENTAS_COTIZACIONES[0].ejecutar;
const dia = (f) => Math.floor(Date.parse(`${f}T00:00:00Z`) / 1000);
const cliente = (id, company) => ({ id, company });
const cot = (id, numero, fecha, cli, monto, lineas, state = 0) => ({ id, number: numero, emissionDate: dia(fecha), state, totalAmount: monto, client: cli, document_type: { id: 9, name: 'COTIZACIÓN' }, details: { items: lineas.map((l) => ({ id: l, relatedDetailId: 0 })) } });
const venta = (id, numero, tipo, fecha, cli, monto, relacionadas, state = 0) => ({ id, number: numero, emissionDate: dia(fecha), state, totalAmount: monto, client: cli, document_type: { id: tipo === 'FACTURA ELECTRÓNICA' ? 33 : 39, name: tipo }, details: { items: relacionadas.map((r, i) => ({ id: id * 10 + i, relatedDetailId: r })) } });

function bsaleFalso(documentos) {
  const llamadas = [];
  const bsale = async (metodo, ruta) => {
    llamadas.push([metodo, ruta]);
    if (metodo !== 'GET') throw new Error('solo lectura');
    if (ruta.startsWith('/document_types.json')) return { items: [{ id: 33, name: 'FACTURA ELECTRÓNICA' }, { id: 9, name: 'COTIZACIÓN' }] };
    if (ruta.startsWith('/documents.json')) {
      const tipo = /documenttypeid=(\d+)/.exec(ruta)?.[1];
      const [ini, fin] = /emissiondaterange=\[(\d+),(\d+)\]/.exec(ruta).slice(1).map(Number);
      const limite = Number(/limit=(\d+)/.exec(ruta)[1]), offset = Number(/offset=(\d+)/.exec(ruta)[1]);
      const todos = documentos.filter((d) => d.emissionDate >= ini && d.emissionDate <= fin && (!tipo || String(d.document_type.id) === tipo));
      return { count: todos.length, items: todos.slice(offset, offset + limite) };
    }
    throw new Error('Bsale simulado: ruta inesperada ' + ruta);
  };
  return { bsale, llamadas };
}

const DOCS = [
  cot(1, 10023, '2026-12-18', cliente(43304, 'Partner Consulting'), 39900, [222357]),                   // facturada (factura 21183)
  cot(2, 10024, '2026-12-18', cliente(50001, 'Constancia Verde'), 84900, [222400]),                      // sin factura, cliente sin compras
  cot(3, 10022, '2026-12-18', cliente(50002, 'Importadora Technics'), 482501, [222500, 222501]),          // sin factura, pero el cliente compró después
  cot(4, 10020, '2026-12-17', cliente(50003, 'Bruno Oliveri'), 194899, [222600]),                         // facturada con una BOLETA
  cot(5, 10030, '2026-12-17', cliente(50004, 'Anulada Ltda'), 10000, [222700], 1),                        // anulada: no cuenta
  cot(6, 9900, '2026-11-20', cliente(50005, 'De noviembre'), 5000, [222800]),                             // fuera del período pedido
  venta(100, 21183, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(43304, 'Partner Consulting'), 39900, [222357]),
  venta(101, 46107, 'BOLETA ELECTRÓNICA T', '2026-12-18', cliente(50003, 'Bruno Oliveri'), 194900, [222600]),
  venta(102, 21190, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(50002, 'Importadora Technics'), 120000, [0]),   // venta suelta del mismo cliente, sin cotización
  venta(103, 21191, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(50006, 'Otro cliente'), 5000, [222700], 1),   // anulada: no vale como vínculo
];

test('cotizaciones_vinculo: cruza las líneas (relatedDetailId) y separa facturadas, sin factura y anuladas', async () => {
  const { bsale, llamadas } = bsaleFalso(DOCS);
  const r = await ejecutar(null, { desde: '2026-12-01', hasta: '2026-12-20' }, { deps: { bsale }, hoy: '2026-12-20' });
  assert.equal(r.total_cotizaciones, 4); assert.equal(r.con_factura, 2); assert.equal(r.sin_factura, 2); assert.equal(r.anuladas_omitidas, 1);
  assert.equal(r.monto_sin_factura, 84900 + 482501);
  assert.deepEqual(r.lista.map((f) => f.numero).sort(), ['10022', '10024']);                              // por defecto, solo las sin factura
  const technics = r.lista.find((f) => f.numero === '10022');
  assert.equal(technics.cliente_con_compras_posteriores, 1);                                              // puede haberse facturado desde otra cotización
  assert.equal(r.lista.find((f) => f.numero === '10024').cliente_con_compras_posteriores, 0);
  assert.equal(r.sin_factura_con_compras_posteriores_del_cliente, 1);
  assert.ok(llamadas.every(([m]) => m === 'GET'), 'solo lee');

  const con = await ejecutar(null, { desde: '2026-12-01', hasta: '2026-12-20', estado: 'con_factura' }, { deps: { bsale }, hoy: '2026-12-20' });
  assert.deepEqual(con.lista.map((f) => [f.numero, f.documentos[0]]), [
    ['10023', 'FACTURA ELECTRÓNICA 21183 (2026-12-19, $39.900)'], ['10020', 'BOLETA ELECTRÓNICA T 46107 (2026-12-18, $194.900)'],
  ]);
  // el período se respeta: la cotización de noviembre no aparece
  const todas = await ejecutar(null, { desde: '2026-12-01', hasta: '2026-12-20', estado: 'todas' }, { deps: { bsale }, hoy: '2026-12-20' });
  assert.ok(!todas.lista.some((f) => f.numero === '9900') && todas.lista.length === 4);
});

test('cotizaciones_vinculo: pagina los resultados de Bsale, valida el período y avisa si no hay cotizaciones', async () => {
  const muchas = Array.from({ length: 130 }, (_, i) => cot(1000 + i, 20000 + i, '2026-12-05', cliente(60000 + i, `Cliente ${i}`), 1000 + i, [900000 + i]));
  const facturadas = muchas.slice(0, 60).map((c, i) => venta(5000 + i, 30000 + i, 'FACTURA ELECTRÓNICA', '2026-12-06', c.client, c.totalAmount, [c.details.items[0].id]));
  const { bsale } = bsaleFalso([...muchas, ...facturadas]);
  const r = await ejecutar(null, { desde: '2026-12-01', hasta: '2026-12-20', estado: 'todas' }, { deps: { bsale }, hoy: '2026-12-20' });
  assert.equal(r.total_cotizaciones, 130); assert.equal(r.con_factura, 60); assert.equal(r.sin_factura, 70);
  assert.equal(r.lista.length, 40); assert.equal(r.lista_completa, false);                                // la lista se acota; los totales no

  assert.match((await ejecutar(null, { desde: '2026-12-20', hasta: '2026-12-01' }, { deps: { bsale }, hoy: '2026-12-20' })).error, /posterior/);
  assert.match((await ejecutar(null, { desde: '2026-01-01', hasta: '2026-12-20' }, { deps: { bsale }, hoy: '2026-12-20' })).error, /máximo/);
  assert.equal((await ejecutar(null, { desde: '2026-10-01', hasta: '2026-10-10' }, { deps: { bsale }, hoy: '2026-12-20' })).total_cotizaciones, 0);
  assert.match((await ejecutar(null, {}, { deps: {}, hoy: '2026-12-20' })).error, /conexión con Bsale/);
});
