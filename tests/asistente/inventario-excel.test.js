// Descarga a Excel del inventario completo: datos (lib/asistente-inventario.js) con Postgres en memoria, y armado de las hojas (public/inventario-excel.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { inventarioCompleto } from '../../lib/asistente-inventario.js';

const INV = createRequire(import.meta.url)('../../public/inventario-excel.js');
const HOY = '2026-12-29';
const ADMIN = { sesion: { rol: 'admin' }, paginas: null, hoy: HOY };

async function crearBase() {
  const db = new PGlite(); await db.waitReady;
  const sql = { query: async (t, p = []) => ({ rows: (await db.query(t, p)).rows }) };
  await sql.query('CREATE TABLE stock_hist_actual (sku TEXT, cantidad NUMERIC)');
  await sql.query('CREATE TABLE ventas_detalle (sku TEXT, nombre TEXT, fecha DATE, cantidad NUMERIC, monto NUMERIC)');
  await sql.query(`INSERT INTO stock_hist_actual VALUES ('A', 6), ('A', 4), ('QUIETO', 3), ('SINNADA', 0)`);
  await sql.query(`INSERT INTO ventas_detalle VALUES
    ('A', 'Cargador A', '2026-12-20', 9, 90000), ('A', 'Cargador A', '2026-11-01', 18, 180000), ('A', 'Cargador A', '2026-08-01', 30, 300000), ('A', 'Cargador A', '2026-02-01', 40, 400000),
    ('AGOTADO', 'Batería B', '2026-12-01', 6, 30000), ('VIEJO', 'Antiguo', '2024-01-01', 5, 100)`);
  return sql;
}

test('inventario completo: trae todos los productos con ventas de 30/90/180/365 días; respeta perfil y rol', async () => {
  const sql = await crearBase();
  const r = await inventarioCompleto(sql, ADMIN);
  assert.equal(r.ventas_desde, '2024-01-01');
  assert.deepEqual(r.filas.map((f) => f.sku), ['A', 'AGOTADO', 'QUIETO']);                // ni el que no tiene stock ni ventas en el año
  const a = r.filas[0];
  assert.deepEqual([a.stock, a.u30, a.u90, a.u180, a.u365, a.neto90, a.ultima_venta, a.abc], [10, 9, 27, 57, 97, 270000, '2026-12-20', 'A']);
  assert.equal(r.filas[2].nombre, 'QUIETO');

  assert.equal((await inventarioCompleto(sql, { ...ADMIN, sesion: { rol: 'usuario' }, paginas: ['detalle-ventas.html'] })).codigo, 403);
  assert.equal((await inventarioCompleto(sql, { ...ADMIN, sesion: { rol: 'otro' }, paginas: ['stock-historico.html'] })).codigo, 403);
});

test('las hojas llevan las columnas calculadas como fórmulas, con el mismo resultado que el chat', async () => {
  const datos = await inventarioCompleto(await crearBase(), ADMIN);
  const { inventario, supuestos } = INV.construirHojas(datos);
  assert.equal(inventario.length, 4); assert.ok(inventario.every((f) => f.length === INV.CABECERA.length));
  const [vd, cobertura, rotacion, reponer] = inventario[1].slice(10);
  assert.equal(vd.v, 27 / 90); assert.match(vd.f, /Supuestos!\$B\$1=30,D2\/30/);
  assert.equal(Math.round(cobertura.v), 33); assert.equal(cobertura.f, 'IF(AND(C2>0,K2>0),C2/K2,"")');
  assert.equal(Math.round(rotacion.v * 10) / 10, 11);
  assert.equal(reponer.v, 8); assert.match(reponer.f, /K2\*Supuestos!\$B\$2-C2/);       // 0,3 × 60 − 10 = 8
  assert.deepEqual([inventario[2][11].v, inventario[2][13].v], ['', 4]);                  // agotado: sin cobertura, repone 6/90×60
  assert.equal(inventario[3][13].v, 0);                                                   // sin ventas: no se repone
  assert.deepEqual([supuestos[0][1].v, supuestos[1][1].v], [90, 60]);
});
