// Laboratorio de inventario: períodos, quiebres y ventas por semana/mes, filtros, orden, CSV y la lectura contra una base Postgres en memoria (PGlite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { crearBase } from '../mailing/_pg.js';
import { asegurarTablaComparativoVentas, asegurarTablaStockHistorico } from '../../lib/db.js';
import { asegurarTablaVentasDetalle } from '../../lib/detalle-ventas.js';
import { armarPeriodos, seriesProducto, leerLaboratorio } from '../../lib/laboratorio-inventario.js';
import { fechasEntre } from '../../lib/stock-historico.js';
import LAB from '../../public/laboratorio-calculo.js';

const HOY = '2026-12-29'; // martes

test('52 semanas completas de lunes a domingo más la que está en curso', () => {
  const p = armarPeriodos(HOY, 'semana');
  assert.equal(p.length, 53);
  assert.deepEqual(p.at(-1), { ini: '2026-12-28', fin: HOY, enCurso: true, dias: 2 });
  assert.deepEqual(p.at(-2), { ini: '2026-12-21', fin: '2026-12-27', enCurso: false, dias: 7 });
  assert.equal(p[0].ini, '2025-12-29');
});

test('12 meses completos más el mes en curso', () => {
  const p = armarPeriodos(HOY, 'mes');
  assert.equal(p.length, 13);
  assert.deepEqual(p[0], { ini: '2025-12-01', fin: '2025-12-31', enCurso: false, dias: 31 });
  assert.equal(p[2].fin, '2026-02-28');
  assert.deepEqual(p.at(-1), { ini: '2026-12-01', fin: HOY, enCurso: true, dias: 29 });
});

test('cuenta días sin stock por semana desde que el producto existe, y las veces que se quedó sin stock', () => {
  const fechas = fechasEntre('2026-12-07', HOY);
  const indice = new Map(fechas.map((d, i) => [d, i]));
  const periodos = [
    { ini: '2026-12-07', fin: '2026-12-13', enCurso: false, dias: 7 },
    { ini: '2026-12-14', fin: '2026-12-20', enCurso: false, dias: 7 },
    { ini: '2026-12-21', fin: '2026-12-27', enCurso: false, dias: 7 },
    { ini: '2026-12-28', fin: HOY, enCurso: true, dias: 2 },
  ];
  // Entraron 3 el 15; se vendieron 2 el 16 y 1 el 18 (queda en 0); entraron 2 el 24; se vendieron 2 el 28.
  const ventas = { '2026-12-16': 2, '2026-12-18': 1, '2026-12-28': 2 };
  const s = seriesProducto({ fechas, indice, periodos, stockHoy: 0, ventasStock: ventas, compras: { '2026-12-15': 3, '2026-12-24': 2 }, ventas, neto: { '2026-12-16': 2000 } });
  assert.equal(s.activoDesde, '2026-12-15');
  assert.deepEqual(s.v, [0, 3, 0, 2]);
  assert.deepEqual(s.n, [0, 2000, 0, 0]);
  assert.deepEqual(s.e, [0, 3, 2, 0]);
  assert.deepEqual(s.st, [null, 0, 2, 0]);        // antes de existir no hay stock ni quiebre
  assert.deepEqual(s.q, [null, 2, 3, 0]);         // sáb 19 y dom 20; lun 21 a mié 23 (el día de la última venta y hoy no cuentan)
  assert.equal(s.quiebres, 1);                    // del 19 al 23 es un solo quiebre
  const r = LAB.resumir(s, periodos);
  assert.equal(r.total, 3);                       // la semana en curso no entra
  assert.equal(r.diasQuiebre, 5);
  assert.equal(r.periodosActivos, 2);
  assert.equal(r.promedio, 1.5);
  assert.equal(r.pctQuiebre, 35.7);
});

const producto = (sku, extra = {}) => {
  const p = { sku, nombre: sku, categoria: 'CARGADOR', marca: 'HP', proveedor: '', stock: 1, v: [1, 2], q: [0, 0], st: [1, 1], e: [0, 0], n: [10, 20], ...extra };
  p.res = LAB.resumir(p, [{ enCurso: false, dias: 7 }, { enCurso: false, dias: 7 }]);
  return p;
};

test('filtra, ordena dejando los vacíos al final y suma series', () => {
  const l = [producto('A', { nombre: 'Cargador Lénovo 65W' }), producto('B', { v: [5, 0], st: [null, 3], stock: 0 }), producto('C', { v: [0, 0], categoria: 'BATERIA' })];
  assert.deepEqual(LAB.filtrar(l, { busca: 'lenovo 65w' }).map((p) => p.sku), ['A']);
  assert.deepEqual(LAB.filtrar(l, { estado: 'ventas' }).map((p) => p.sku), ['A', 'B']);
  assert.deepEqual(LAB.filtrar(l, { estado: 'sin' }).map((p) => p.sku), ['B']);
  assert.deepEqual(LAB.filtrar(l, { categoria: 'BATERIA' }).map((p) => p.sku), ['C']);
  assert.deepEqual(LAB.ordenar(l, 'res.total', -1, 'v').map((p) => p.sku), ['B', 'A', 'C']);
  assert.deepEqual(LAB.ordenar(l, 'p:0', 1, 'st').map((p) => p.sku).at(-1), 'B');
  assert.deepEqual(LAB.totalizar(l, 2).v, [6, 2]);
});

test('el CSV usa punto y coma, coma decimal y no deja fórmulas en los textos', () => {
  const p = producto('A', { nombre: '=HYPERLINK("x")', v: [1.5, 2], quiebres: 0, enCamino: 0, activoDesde: '2026-01-01' });
  const [, fila] = LAB.csv([p], [{ ini: '2026-12-14' }, { ini: '2026-12-21', enCurso: true }], 'v', 'Vendidas').split('\r\n');
  assert.ok(fila.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(fila.endsWith(';1,5;2'));
});

test('lee ventas, quiebres, catálogo y datos que faltan desde la base', async () => {
  const { sql } = await crearBase();
  await asegurarTablaComparativoVentas(sql);
  await asegurarTablaStockHistorico(sql);
  await asegurarTablaVentasDetalle(sql);
  await sql.query(`INSERT INTO comparativo_tipos (id, nombre) VALUES (1, 'CARGADOR')`);
  await sql.query(`INSERT INTO comparativo_productos (id, nombre, tipo_id, es_servicio) VALUES (1, 'Cargador HP', 1, false), (2, 'Instalación', 1, true)`);
  await sql.query(`INSERT INTO comparativo_catalogo (sku, producto_id, variante_id) VALUES ('CA1', 1, 11), ('SERV', 2, 12), ('QUIETO', 1, 13)`);
  await sql.query(`INSERT INTO stock_hist_actual (stock_id, sku, variante_id, cantidad) VALUES (1, 'CA1', 11, 4), (2, 'CA1', 11, 1), (3, 'QUIETO', 13, 7), (4, 'SERV', 12, 99)`);
  await sql.query(`INSERT INTO stock_hist_mov (tipo, mov_id, variante_id, fecha, cantidad) VALUES ('recepcion', 1, 11, '2026-12-22', 8)`);
  const venta = (doc, sku, fecha, cantidad) => sql.query(
    `INSERT INTO ventas_detalle (documento_id, sku, periodo, fecha, nombre, cantidad, monto) VALUES ($1, $2, $3, $4, '65W 19V', $5, $6)`, [doc, sku, fecha.slice(0, 7), fecha, cantidad, cantidad * 1000]);
  await venta(1, 'CA1', '2026-12-23', 3);
  await venta(2, 'CA1', '2026-12-24', -1); // nota de crédito
  await venta(3, 'SIN-CODIGO: ENVIO', '2026-12-23', 1);
  await sql.query(`INSERT INTO comparativo_lineas (documento_id, sku, periodo, fecha, nombre, cantidad, monto) VALUES (1, 'CA1', '2026-12', '2026-12-23', 'x', 3, 3000)`);
  await sql.query(`INSERT INTO comparativo_estado (clave, completo) VALUES ('vd2-2026-12', true), ('sh-stock', true)`);

  const d = await leerLaboratorio(sql, { hoy: HOY, periodo: 'semana' });
  assert.deepEqual(d.productos.map((p) => p.sku), ['CA1', 'QUIETO']);
  const ca = d.productos[0];
  assert.equal(ca.nombre, 'Cargador HP · 65W 19V');
  assert.equal(ca.categoria, 'CARGADOR');
  assert.equal(ca.stock, 5);
  assert.equal(ca.v.at(-2), 2);
  assert.equal(ca.n.at(-2), 2000);
  assert.equal(ca.e.at(-2), 8);
  assert.equal(ca.v.length, 53);
  assert.equal(d.estado.completo, false);
  assert.equal(d.estado.ventasMesesFaltan.length, 12);
  assert.ok(!d.estado.ventasMesesFaltan.includes('2026-12'));
  assert.ok(d.estado.stockFalta.includes('las recepciones de mercadería'));

  const porMes = await leerLaboratorio(sql, { hoy: HOY, periodo: 'mes' });
  assert.equal(porMes.productos[0].v.at(-1), 2);
});

test('la página está registrada en los perfiles de acceso y en la API', () => {
  const leer = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
  assert.ok(leer('api/usuarios.js').includes("'laboratorio-inventario.html'"));
  assert.ok(leer('public/usuarios.html').includes("'laboratorio-inventario.html': 'Laboratorio de inventario'"));
  assert.ok(leer('api/negocio.js').includes("recurso === 'laboratorio-inventario'"));
});
