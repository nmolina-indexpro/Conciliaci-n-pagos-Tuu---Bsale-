// Filtro por propietario de la bandeja: por agente, "sin asignar" y la lista de quienes tienen tickets abiertos.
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

test('la bandeja se filtra por propietario y sin asignar, e informa quién tiene tickets abiertos', async () => {
  const { sql } = await crearBase();
  const { rows: [u] } = await sql.query(`INSERT INTO usuarios (email, nombre, password_hash) VALUES ('ejecutivo@correo.cl', 'Ejecutivo', 'x') RETURNING id`);
  const autor = { id: null, nombre: 'Prueba' };
  await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Con dueño', agente_id: u.id, cliente: { nombre: 'Ana', email: 'ana@correo.cl' } }, autor);
  await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Sin dueño', cliente: { nombre: 'Beto', email: 'beto@correo.cl' } }, autor);

  const todos = await T.listarTickets(sql, { estado: 'abiertos' });
  assert.equal(todos.tickets.length, 2);
  assert.deepEqual(todos.contadores.propietarios, [u.id]);

  const delAgente = await T.listarTickets(sql, { estado: 'abiertos', agente: String(u.id) });
  assert.deepEqual(delAgente.tickets.map((t) => t.asunto), ['Con dueño']);
  assert.deepEqual(delAgente.contadores.propietarios, [u.id]);

  const sinAsignar = await T.listarTickets(sql, { estado: 'abiertos', agente: 'sin' });
  assert.deepEqual(sinAsignar.tickets.map((t) => t.asunto), ['Sin dueño']);
});
