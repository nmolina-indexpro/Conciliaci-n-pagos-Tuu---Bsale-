// Actualización automática liviana de Tickets: la "huella" de la bandeja y del ticket cambia cuando algo cambia, y no cambia cuando nada cambió.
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
  await asegurarTablaUsuarios(sql).catch(async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`);
  });
  await T.asegurarTablasTickets(sql);
  return { db, sql };
}

function llamar(sql, query) {
  const res = { status() { return this; }, json(x) { this.cuerpo = x; return this; }, setHeader() {}, send() {} };
  return T.manejarTickets({ method: 'GET', query }, res, { uid: 1, nombre: 'Yo', rol: 'admin' }, async () => sql).then(() => res.cuerpo);
}

test('la huella de la bandeja y del ticket solo cambia cuando algo cambia', async () => {
  const { sql } = await crearBase();
  const z = await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Consulta', cliente: { nombre: 'Ana', email: 'ana@correo.cl' } }, { id: null, nombre: 'Prueba' });
  const id = z.ticket.id;

  const a = await llamar(sql, { cambios: '1', id: String(id) });
  const b = await llamar(sql, { cambios: '1', id: String(id) });
  assert.equal(a.lista, b.lista);
  assert.equal(a.ticket, b.ticket);
  assert.ok(a.ticket);

  // sin ticket abierto solo viene la huella de la bandeja
  assert.equal((await llamar(sql, { cambios: '1' })).ticket, null);

  // un comentario cambia ambas huellas
  await new Promise((r) => setTimeout(r, 15));
  await T.agregarComentario(sql, id, 'hola', { id: null, nombre: 'Prueba' });
  const c = await llamar(sql, { cambios: '1', id: String(id) });
  assert.notEqual(c.lista, a.lista);
  assert.notEqual(c.ticket, a.ticket);

  // un ticket nuevo cambia la huella de la bandeja pero no la del ticket abierto
  await T.crearTicket(sql, { tipo: 'lead', origen: 'manual', asunto: 'Otro', cliente: { nombre: 'Beto', email: 'b@correo.cl' } }, { id: null, nombre: 'Prueba' });
  const d = await llamar(sql, { cambios: '1', id: String(id) });
  assert.notEqual(d.lista, c.lista);
  assert.equal(d.ticket, c.ticket);

  // el detalle y la carga liviana traen su huella; la liviana no trae la configuración
  assert.equal((await llamar(sql, { id: String(id) })).ticket.huella, d.ticket);
  const liv = await llamar(sql, { liviano: '1', estado: 'todos' });
  assert.equal(liv.huella, d.lista);
  assert.equal(liv.config, undefined);
  assert.equal(liv.tickets.length, 2);
  assert.ok((await llamar(sql, { estado: 'todos' })).config);
});
