// Aviso "el cliente respondió": se enciende al llegar la respuesta por correo, se cuenta en la bandeja y se apaga al abrir el ticket. Además cada correo recibido queda registrado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-correo.js';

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

test('la respuesta del cliente enciende el aviso, se cuenta en la bandeja y el registro de correos guarda remitente y resultado', async () => {
  const { db, sql } = await crearBase();
  const z = await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Consulta', cliente: { nombre: 'Ana', email: 'ana@correo.cl' } }, { id: null, nombre: 'Prueba' });
  const antes = await T.listarTickets(sql, { estado: 'todos' });
  assert.equal(antes.contadores.respuestasSinVer, 0);
  assert.equal(antes.tickets[0].respuesta_sin_ver, false);

  const r = await C.procesarCorreo(sql, { id: 'x1', hilo: 'H1', buzon: 'soporteapp', de: { nombre: 'Ana', email: 'ana@correo.cl' }, asunto: `Re: Consulta [#${z.ticket.numero}]`, texto: 'Hola, ya lo envié.', fecha: new Date().toISOString() });
  assert.equal(r.accion, 'agregado');
  const despues = await T.listarTickets(sql, { estado: 'todos' });
  assert.equal(despues.contadores.respuestasSinVer, 1);
  assert.equal(despues.tickets[0].respuesta_sin_ver, true);

  // un correo que no pertenece a ningún ticket queda anotado como "sin_ticket", con quién lo envió
  await C.procesarCorreo(sql, { id: 'x2', hilo: 'H2', buzon: 'soporteapp', de: { nombre: 'Otro', email: 'otro@correo.cl' }, asunto: 'Hola', texto: 'x', fecha: new Date().toISOString() });
  const { rows } = await db.query('SELECT mensaje_id, resultado, remitente, asunto, buzon FROM tk_correos ORDER BY mensaje_id');
  assert.deepEqual(rows.map((x) => [x.mensaje_id, x.resultado, x.remitente, x.buzon]), [['x1', 'agregado', 'ana@correo.cl', 'soporteapp'], ['x2', 'sin_ticket', 'otro@correo.cl', 'soporteapp']]);

  // al abrir el ticket (GET ?id=) se apaga el aviso
  const res = { status() { return this; }, json(x) { this.cuerpo = x; return this; }, setHeader() {}, send() {} };
  await T.manejarTickets({ method: 'GET', query: { id: String(z.ticket.id) } }, res, { uid: 1, nombre: 'Yo', rol: 'admin' }, async () => sql);
  assert.equal(res.cuerpo.ticket.respuesta_sin_ver, true); // lo que ve quien lo abre trae la marca; después ya no
  assert.equal((await T.listarTickets(sql, { estado: 'todos' })).contadores.respuestasSinVer, 0);
});
