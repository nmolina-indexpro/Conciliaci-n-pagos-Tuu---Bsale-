// "Respuesta rápida" de Tickets: lista inicial, guardado y validaciones, con Postgres en memoria (PGlite).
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

test('respuestas rápidas: trae la de devolución de Postventa y después manda lo guardado', async () => {
  const { sql } = await crearBase();
  const iniciales = await T.leerRespuestasRapidas(sql);
  assert.equal(iniciales.length, 1);
  assert.equal(iniciales[0].tipo, 'postventa');
  assert.match(iniciales[0].texto, /Se realiza devolución de dinero/);
  assert.match(iniciales[0].texto, /Equipo de Postventa\nIndexStore\.cl$/);

  const r = await T.guardarRespuestasRapidas(sql, [
    { nombre: ' Saludo ', tipo: 'inventado', texto: 'Hola {nombre}\n\nQuedamos atentos.' },
    { nombre: 'Sin texto', tipo: 'lead', texto: '   ' },
  ], { nombre: 'Prueba' });
  assert.equal(r.respuestasRapidas.length, 1, 'no se guardan las que no tienen texto');
  assert.equal(r.respuestasRapidas[0].tipo, '', 'una tiquetera que no existe queda como "todas"');
  assert.ok(r.respuestasRapidas[0].id);
  assert.equal((await T.leerRespuestasRapidas(sql))[0].nombre, 'Saludo');

  // Si se quitan todas, no vuelve la inicial.
  await T.guardarRespuestasRapidas(sql, [], { nombre: 'Prueba' });
  assert.deepEqual(await T.leerRespuestasRapidas(sql), []);
  assert.ok((await T.guardarRespuestasRapidas(sql, 'no-es-lista', null)).error);
});
