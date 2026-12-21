// Herramienta del Asistente «cotizaciones_vinculo» (lib/asistente-cotizaciones.js): Postgres real en memoria (PGlite) y Bsale SIMULADO.
// El vínculo real de Bsale está en las líneas: la factura/boleta generada desde una cotización trae relatedDetailId = id de la línea de la cotización.
// El historial se guarda por ventanas de 10 días: lo cerrado se lee una sola vez y lo reciente se vuelve a leer a las 2 horas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { HERRAMIENTAS_COTIZACIONES, avanzarHistorial } from '../../lib/asistente-cotizaciones.js';

const ejecutar = HERRAMIENTAS_COTIZACIONES[0].ejecutar;
const dia = (f) => Math.floor(Date.parse(`${f}T00:00:00Z`) / 1000);
const AHORA = Date.parse('2026-12-20T15:00:00Z');
const HOY = '2026-12-20';

async function crearBase() {
  const db = new PGlite(); await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  return sql;
}

const cliente = (id, company) => ({ id, company });
const cot = (id, numero, fecha, cli, monto, lineas, state = 0) => ({ id, number: numero, emissionDate: dia(fecha), state, totalAmount: monto, netAmount: Math.round(monto / 1.19), client: cli, document_type: { id: 9, name: 'COTIZACIÓN' }, details: { items: lineas.map((l) => ({ id: l, relatedDetailId: 0 })) } });
const venta = (id, numero, tipo, fecha, cli, monto, relacionadas, state = 0) => ({ id, number: numero, emissionDate: dia(fecha), state, totalAmount: monto, netAmount: Math.round(monto / 1.19), client: cli, document_type: { id: tipo === 'FACTURA ELECTRÓNICA' ? 33 : 39, name: tipo }, details: { items: relacionadas.map((r, i) => ({ id: id * 10 + i, relatedDetailId: r })) } });

function bsaleFalso(documentos) {
  const llamadas = [];
  const bsale = async (metodo, ruta) => {
    llamadas.push([metodo, ruta]);
    if (metodo !== 'GET') throw new Error('solo lectura');
    if (ruta.startsWith('/document_types.json')) return { items: [{ id: 33, name: 'FACTURA ELECTRÓNICA' }, { id: 9, name: 'COTIZACIÓN' }] };
    if (ruta.startsWith('/documents.json')) {
      const [ini, fin] = /emissiondaterange=\[(-?\d+),(-?\d+)\]/.exec(ruta).slice(1).map(Number);
      const limite = Number(/limit=(\d+)/.exec(ruta)[1]), offset = Number(/offset=(\d+)/.exec(ruta)[1]);
      const todos = documentos.filter((d) => d.emissionDate >= ini && d.emissionDate <= fin);
      return { count: todos.length, items: todos.slice(offset, offset + limite) };
    }
    throw new Error('Bsale simulado: ruta inesperada ' + ruta);
  };
  return { bsale, llamadas, documentos: (n = 0) => llamadas.filter(([, r]) => r.startsWith('/documents.json')).length - n };
}

const DOCS = [
  cot(1, 10023, '2026-12-18', cliente(43304, 'Partner Consulting'), 39900, [222357]),                   // facturada (factura 21183)
  cot(2, 10024, '2026-12-18', cliente(50001, 'Constancia Verde'), 84900, [222400]),                      // sin factura, cliente sin compras
  cot(3, 10022, '2026-12-18', cliente(50002, 'Importadora Technics'), 482501, [222500, 222501]),          // sin factura, pero el cliente compró después
  cot(4, 10020, '2026-12-17', cliente(50003, 'Bruno Oliveri'), 194899, [222600]),                         // facturada con una BOLETA
  cot(5, 10030, '2026-12-17', cliente(50004, 'Anulada Ltda'), 10000, [222700], 1),                        // anulada: no cuenta
  cot(6, 9900, '2026-11-20', cliente(50005, 'De noviembre'), 5000, [222800]),                             // otro mes, sin factura
  cot(7, 9500, '2026-06-05', cliente(50007, 'De junio'), 70000, [222900]),                                // meses atrás, facturada 15 días después (otra ventana)
  venta(100, 21183, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(43304, 'Partner Consulting'), 39900, [222357]),
  venta(101, 46107, 'BOLETA ELECTRÓNICA T', '2026-12-18', cliente(50003, 'Bruno Oliveri'), 194900, [222600]),
  venta(102, 21190, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(50002, 'Importadora Technics'), 120000, [0]),   // venta suelta del mismo cliente, sin cotización
  venta(103, 21191, 'FACTURA ELECTRÓNICA', '2026-12-19', cliente(50006, 'Otro cliente'), 5000, [222700], 1),   // anulada: no vale como vínculo
  venta(104, 20100, 'FACTURA ELECTRÓNICA', '2026-06-20', cliente(50007, 'De junio'), 70000, [222900]),
];

test('cotizaciones_vinculo: cruza las líneas (relatedDetailId) y separa facturadas, sin factura y anuladas', async () => {
  const sql = await crearBase(); const f = bsaleFalso(DOCS);
  const ctx = { deps: { bsale: f.bsale }, hoy: HOY, ahora: AHORA };
  const r = await ejecutar(sql, { desde: '2026-12-01', hasta: '2026-12-20' }, ctx);
  assert.equal(r.total_cotizaciones, 4); assert.equal(r.con_factura, 2); assert.equal(r.sin_factura, 2); assert.equal(r.anuladas_omitidas, 1);
  assert.equal(r.monto_con_iva_sin_factura, 84900 + 482501);
  assert.equal(r.monto_neto_sin_factura, Math.round(84900 / 1.19) + Math.round(482501 / 1.19));
  assert.deepEqual(r.lista.map((x) => x.numero).sort(), ['10022', '10024']);                              // por defecto, solo las sin factura
  assert.equal(r.lista.find((x) => x.numero === '10022').cliente_con_compras_posteriores, 1);             // puede haberse facturado desde otra cotización
  assert.equal(r.lista.find((x) => x.numero === '10024').cliente_con_compras_posteriores, 0);
  assert.equal(r.sin_factura_con_compras_posteriores_del_cliente, 1);
  assert.deepEqual(r.por_mes.map((m) => [m.mes, m.cotizaciones, m.sin_factura]), [['2026-12', 4, 2]]);
  assert.ok(f.llamadas.every(([m]) => m === 'GET'), 'solo lee');

  const con = await ejecutar(sql, { desde: '2026-12-01', hasta: '2026-12-20', estado: 'con_factura' }, ctx);
  assert.deepEqual(con.lista.map((x) => [x.numero, x.documentos[0]]), [
    ['10023', 'FACTURA ELECTRÓNICA 21183 (2026-12-19, $39.900 con IVA)'], ['10020', 'BOLETA ELECTRÓNICA T 46107 (2026-12-18, $194.900 con IVA)'],
  ]);
});

test('cotizaciones_vinculo: 24 meses en una sola consulta, por mes; lo cerrado se lee una vez y lo reciente se refresca a las 2 horas', async () => {
  const sql = await crearBase(); const f = bsaleFalso(DOCS);
  const ctx = { deps: { bsale: f.bsale }, hoy: HOY, ahora: AHORA };
  const r = await ejecutar(sql, { desde: '2024-12-20', hasta: HOY, estado: 'todas' }, ctx);
  assert.equal(r.total_cotizaciones, 6); assert.equal(r.con_factura, 3); assert.equal(r.sin_factura, 3);   // la de junio se facturó 15 días después y cuenta
  assert.deepEqual(r.por_mes.map((m) => [m.mes, m.cotizaciones, m.con_factura]), [['2026-06', 1, 1], ['2026-11', 1, 0], ['2026-12', 4, 2]]);
  const lecturas = f.documentos();
  assert.ok(lecturas > 60, `recorre unas 73 ventanas de 10 días (hubo ${lecturas})`);

  // Segunda consulta a la misma hora: todo está guardado, Bsale no se vuelve a tocar.
  const r2 = await ejecutar(sql, { desde: '2024-12-20', hasta: HOY }, ctx);
  assert.equal(r2.sin_factura, 3); assert.equal(f.documentos(lecturas), 0);

  // Tres horas después: solo se relee lo reciente (las ventanas cerradas hace más de 3 días ya son definitivas).
  const r3 = await ejecutar(sql, { desde: '2024-12-20', hasta: HOY }, { ...ctx, ahora: AHORA + 3 * 3600 * 1000 });
  assert.equal(r3.sin_factura, 3);
  const relecturas = f.documentos(lecturas);
  assert.ok(relecturas >= 1 && relecturas <= 80, `hubo ${relecturas} lecturas`);
});

test('cotizaciones_vinculo: si no alcanza el tiempo avisa «incompleto» sin dar cifras y la siguiente consulta continúa; valida el período', async () => {
  const sql = await crearBase(); const f = bsaleFalso(DOCS);
  const ctx = { deps: { bsale: f.bsale }, hoy: HOY, ahora: AHORA };
  const nada = await avanzarHistorial(sql, f.bsale, { desde: '2024-12-20', hoy: HOY, ahora: AHORA, plazoMs: -1 });     // sin tiempo: no lee nada
  assert.ok(nada.pendientes > 60 && nada.total === nada.pendientes);

  // Una herramienta cuyo Bsale es lento: no alcanza en una pasada y responde «incompleto», sin cifras.
  const lento = async (m, r) => { await new Promise((x) => setTimeout(x, 30)); return f.bsale(m, r); };
  const sqlLento = await crearBase();
  const medio = await avanzarHistorial(sqlLento, lento, { desde: '2024-12-20', hoy: HOY, ahora: AHORA, plazoMs: 200 });
  assert.ok(medio.pendientes > 0 && medio.pendientes < medio.total);
  // y la siguiente pasada continúa donde quedó
  const resto = await avanzarHistorial(sqlLento, f.bsale, { desde: '2024-12-20', hoy: HOY, ahora: AHORA });
  assert.equal(resto.pendientes, 0);

  const fin = await ejecutar(sqlLento, { desde: '2024-12-20', hasta: HOY }, ctx);
  assert.equal(fin.incompleto, undefined); assert.equal(fin.total_cotizaciones, 6);

  assert.match((await ejecutar(sql, { desde: '2026-12-20', hasta: '2026-12-01' }, ctx)).error, /posterior/);
  assert.match((await ejecutar(sql, { desde: '2020-01-01', hasta: HOY }, ctx)).error, /máximo/);
  assert.equal((await ejecutar(sql, { desde: '2026-10-01', hasta: '2026-10-10' }, ctx)).total_cotizaciones, 0);
  assert.match((await ejecutar(sql, {}, { deps: {}, hoy: HOY })).error, /conexión con Bsale/);
});
