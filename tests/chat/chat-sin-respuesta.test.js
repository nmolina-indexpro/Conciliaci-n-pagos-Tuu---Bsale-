// Chats sin responder (lib/chat.js chatsSinRespuesta): un chat en atención cuyo último mensaje es del cliente y lleva más de 3 minutos sin respuesta.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as C from '../../lib/chat.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ('Ana Prueba', 'agente1@prueba.cl', 'x', 'usuario', true)`);
  await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ('Beto Prueba', 'agente2@prueba.cl', 'x', 'usuario', true)`);
  await C.asegurarTablasChat(sql);
  const ids = (await sql.query('SELECT id FROM usuarios ORDER BY id')).rows.map((r) => r.id);
  return { sql, ana: ids[0], beto: ids[1] };
}
let n = 0;
// Crea una sesión y sus mensajes: [autor, hace cuántos segundos]. El último de la lista es el más reciente.
async function chat(sql, { estado = 'activo', agente = null, mensajes = [] } = {}) {
  const { rows: [s] } = await sql.query(`INSERT INTO ch_sesiones (token, nombre, estado, agente_id) VALUES ($1, 'Cliente', $2, $3) RETURNING id`, [String(++n).padStart(32, '0'), estado, agente]);
  for (const [autor, hace] of mensajes) {
    await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto, creado_en) VALUES ($1, $2, 'x', now() - ($3 || ' seconds')::interval)`, [s.id, autor, String(hace)]);
  }
  return s.id;
}

test('el umbral es de 3 minutos', () => { assert.equal(C.SIN_RESPUESTA_SEG, 180); });

test('un chat en atención con el último mensaje del cliente hace más de 3 minutos queda como sin responder', async () => {
  const { sql, ana } = await crearBase();
  const id = await chat(sql, { agente: ana, mensajes: [['visitante', 400], ['agente', 300], ['visitante', 200]] });
  const r = await C.chatsSinRespuesta(sql, ana);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, id);
  assert.equal(r[0].mio, true);
  assert.ok(r[0].seg >= 199 && r[0].seg < 230);
  assert.ok(r[0].msg_id > 0);
});

test('no cuenta si el cliente escribió hace menos de 3 minutos, ni si el último mensaje es del ejecutivo o del asistente', async () => {
  const { sql, ana } = await crearBase();
  await chat(sql, { agente: ana, mensajes: [['visitante', 120]] });                        // reciente
  await chat(sql, { agente: ana, mensajes: [['visitante', 600], ['agente', 500]] });       // ya respondido
  await chat(sql, { agente: ana, mensajes: [['visitante', 600], ['bot', 590]] });          // respondió el asistente
  assert.deepEqual(await C.chatsSinRespuesta(sql, ana), []);
});

test('las notas internas no cuentan como respuesta', async () => {
  const { sql, ana } = await crearBase();
  const id = await chat(sql, { agente: ana, mensajes: [['visitante', 500], ['nota', 100]] });
  assert.deepEqual((await C.chatsSinRespuesta(sql, ana)).map((x) => x.id), [id]);
});

test('solo chats en atención: la cola, el asistente y los cerrados no entran', async () => {
  const { sql, ana } = await crearBase();
  for (const estado of ['cola', 'bot', 'cerrado', 'perdido']) await chat(sql, { estado, mensajes: [['visitante', 900]] });
  assert.deepEqual(await C.chatsSinRespuesta(sql, ana), []);
});

test('marca cuáles son míos y se re-arma cuando el cliente vuelve a escribir (otro msg_id)', async () => {
  const { sql, ana, beto } = await crearBase();
  const id = await chat(sql, { agente: ana, mensajes: [['visitante', 700]] });
  let r = await C.chatsSinRespuesta(sql, beto);
  assert.equal(r.length, 1);
  assert.equal(r[0].mio, false);
  const antes = r[0].msg_id;
  await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto, creado_en) VALUES ($1, 'visitante', 'sigo aquí', now() - interval '250 seconds')`, [id]);
  r = await C.chatsSinRespuesta(sql, ana);
  assert.equal(r.length, 1);
  assert.equal(r[0].mio, true);
  assert.ok(r[0].msg_id > antes);
});
