// Boletas y facturas de las órdenes de servicio: no se entrega ni se cierra sin documento o sin motivo "sin cobro". Con Postgres en memoria (PGlite) y Bsale simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await db.exec(`CREATE TABLE IF NOT EXISTS perfiles (id SERIAL PRIMARY KEY, nombre TEXT)`).catch(() => {});
  await asegurarTablaUsuarios(sql).catch(async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`);
  });
  await T.asegurarTablasTickets(sql);
  return { db, sql };
}
const autor = { id: null, nombre: 'Prueba' };
const orden = async (sql) => (await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'meson', cliente: { nombre: 'Cliente Prueba', telefono: '+56911110000' }, orden: { modelo: 'Notebook' } }, autor)).ticket.id;

// Llama al manejador como lo hace la página. `buscarDocumento` simula a Bsale.
async function llamar(sql, cuerpo, buscarDocumento) {
  const res = { codigo: 0, datos: null, status(c) { this.codigo = c; return this; }, json(d) { this.datos = d; return this; }, setHeader() {} };
  await T.manejarTickets({ method: 'POST', query: {}, body: cuerpo }, res, { uid: null, nombre: 'Prueba', rol: 'usuario' }, async () => sql, { buscarDocumento });
  return res;
}
const BSALE = { '100': { id: '9001', numero: '100', fecha: '2026-01-15', total: 1000, anulado: false, url: 'https://ejemplo.invalid/doc' }, '200': { id: '9002', numero: '200', anulado: true } };
const buscar = async (numero, prefijo) => (prefijo === 'BO' ? BSALE[numero] || null : null);

test('entregar o cerrar una orden exige documento o motivo "sin cobro"', async () => {
  const { sql } = await crearBase();
  const a = await orden(sql);
  for (const estado of ['entregado', 'cerrado']) {
    assert.match((await T.cambiarEstado(sql, a, estado, autor)).error, /boleta o factura/);
    assert.match((await T.editarTicket(sql, a, { asunto: 'No debe guardarse', estado }, autor)).error, /boleta o factura/);
  }
  assert.notEqual((await T.leerTicket(sql, a)).asunto, 'No debe guardarse');
  assert.ok((await T.cambiarEstado(sql, a, 'por_retirar', autor)).ok); // los demás estados no piden nada
  assert.match((await T.cambiarEstado(sql, a, 'entregado', autor, { sinCobro: 'inventado' })).error, /boleta o factura/);
  assert.ok((await T.cambiarEstado(sql, a, 'entregado', autor, { sinCobro: 'garantia' })).ok);
  assert.equal((await T.leerTicket(sql, a)).orden.sin_cobro, 'garantia');

  const b = await orden(sql);
  assert.ok((await T.editarTicket(sql, b, { estado: 'cerrado', sin_cobro: 'cortesia' }, autor)).ok);
  const tb = await T.leerTicket(sql, b);
  assert.equal(tb.estado, 'cerrado'); assert.equal(tb.orden.sin_cobro, 'cortesia');
});

test('documentos de la orden: se verifican en Bsale, se avisa si se repiten y se pueden quitar', async () => {
  const { sql } = await crearBase();
  const a = await orden(sql);
  const agregar = (id, numero, tipo = 'boleta', f = buscar) => llamar(sql, { accion: 'os_documento_agregar', id, tipo, numero }, f);

  assert.equal((await agregar(a, '999')).codigo, 404);
  assert.equal((await agregar(a, '100', 'factura')).codigo, 404); // el tipo importa
  assert.match((await agregar(a, '200')).datos.error, /anulada/);
  assert.equal((await agregar(a, 'abc')).codigo, 400);
  assert.equal((await agregar(a, '100', 'nota_venta')).codigo, 400);

  const ok = await agregar(a, '0100');
  assert.equal(ok.codigo, 200);
  const [doc] = ok.datos.ticket.orden.documentos;
  assert.deepEqual([doc.tipo, doc.numero, doc.total, doc.verificado, doc.bsale_id], ['boleta', '100', 1000, true, '9001']);
  assert.ok(ok.datos.ticket.eventos.some((e) => /Boleta N° 100 agregada/.test(e.contenido || '')));
  assert.equal((await agregar(a, '100')).codigo, 409);
  assert.ok((await T.cambiarEstado(sql, a, 'entregado', autor)).ok); // ya tiene documento

  const b = await orden(sql);
  const repetido = await agregar(b, '100');
  assert.match(repetido.datos.aviso, /también está en la orden/);
  // Si Bsale no responde se guarda igual, marcado como sin verificar.
  const caido = await agregar(b, '300', 'factura', async () => { throw new Error('Bsale HTTP 500'); });
  assert.match(caido.datos.aviso, /sin verificar/);
  assert.equal(caido.datos.ticket.orden.documentos[1].verificado, false);

  const quitado = await llamar(sql, { accion: 'os_documento_quitar', id: b, tipo: 'boleta', numero: '100' });
  assert.deepEqual(quitado.datos.ticket.orden.documentos.map((d) => d.numero), ['300']);
  assert.equal((await llamar(sql, { accion: 'os_documento_quitar', id: b, tipo: 'boleta', numero: '100' })).codigo, 404);
});

test('agregar un documento borra el motivo "sin cobro"', async () => {
  const { sql } = await crearBase();
  const a = await orden(sql);
  await T.actualizarDetalle(sql, a, { sin_cobro: 'garantia' }, autor);
  assert.equal((await T.leerTicket(sql, a)).orden.sin_cobro, 'garantia');
  await llamar(sql, { accion: 'os_documento_agregar', id: a, tipo: 'boleta', numero: '100' }, buscar);
  assert.equal((await T.leerTicket(sql, a)).orden.sin_cobro, null);
});
