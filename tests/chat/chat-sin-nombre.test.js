// El chat parte sin pedir el nombre: se pide más adelante, junto al contacto (lib/chat.js validarInicio / lib/chat-bot.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as C from '../../lib/chat.js';
import { extraerNombre, siguientePaso, mensajeInicial } from '../../lib/chat-bot.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await C.asegurarTablasChat(sql);
  return sql;
}

test('iniciar sin nombre es válido; con un nombre sospechoso se descarta', () => {
  const v = C.validarInicio({ t: 5000, pagina: 'https://www.indexstore.cl/' });
  assert.ok(v.datos, 'sin nombre sigue siendo válido');
  assert.equal(v.datos.nombre, null);
  assert.equal(C.validarInicio({ t: 5000, nombre: 'Juan' }).datos.nombre, 'Juan');
  assert.equal(C.validarInicio({ t: 5000, nombre: 'J' }).datos.nombre, null, 'un solo carácter no sirve de nombre');
  assert.ok(C.validarInicio({ t: 5000, nombre: 'visita http://a.cl http://b.cl' }).descartar);
  assert.ok(C.validarInicio({ t: 100 }).descartar, 'el filtro anti-robots sigue activo');
});

test('el saludo sin nombre no deja un hueco', () => {
  assert.match(mensajeInicial(null).texto, /^¡Hola! 👋 Soy el asistente de IndexStore/);
  assert.match(mensajeInicial('Ana Pérez').texto, /^¡Hola Ana! /);
});

test('extraerNombre separa el nombre del contacto', () => {
  assert.equal(extraerNombre('Juan Pérez +56 9 1234 5678'), 'Juan Pérez');
  assert.equal(extraerNombre('me llamo María, mi correo es maria@correo.cl'), 'María');
  assert.equal(extraerNombre('maria@correo.cl'), null);
  assert.equal(extraerNombre('+56912345678'), null);
  assert.equal(extraerNombre('mi whatsapp es +56 9 1234 5678'), null);
});

test('sin ejecutivos pide nombre y contacto si no los tiene, y solo el contacto si ya tiene nombre', () => {
  const sin = siguientePaso({ paso: 'tipo', datos: {}, nombre: null }, { opcion: 'ejecutivo' }, { hayEjecutivos: false });
  assert.match(sin.mensajes[0].texto, /tu nombre y tu WhatsApp o tu correo/);
  const con = siguientePaso({ paso: 'tipo', datos: {}, nombre: 'Ana' }, { opcion: 'ejecutivo' }, { hayEjecutivos: false });
  assert.match(con.mensajes[0].texto, /Déjame tu WhatsApp o tu correo/);
  assert.doesNotMatch(con.mensajes[0].texto, /tu nombre/);
});

test('el paso de contacto guarda el nombre si venía junto al teléfono', () => {
  const r = siguientePaso({ paso: 'contacto', datos: {}, nombre: null }, { texto: 'Juan Pérez +56 9 1234 5678' }, {});
  assert.equal(r.accion, 'crear_lead_y_cerrar');
  assert.equal(r.contacto.nombre, 'Juan Pérez');
  const r2 = siguientePaso({ paso: 'contacto', datos: {}, nombre: 'Ana' }, { texto: 'Juan +56 9 1234 5678' }, {});
  assert.equal(r2.contacto.nombre, null, 'si ya tenía nombre no se pisa');
});

test('de punta a punta: chat sin nombre, sin ejecutivos, deja nombre y WhatsApp y queda guardado', async () => {
  const sql = await crearBase();
  const ini = await C.accionIniciar(sql, { t: 5000, pagina: 'https://www.indexstore.cl/', dispositivo: 'escritorio' }, { headers: {} });
  assert.ok(ini.token);
  let s = await C.sesionPorToken(sql, ini.token);
  assert.equal(s.nombre, null);
  assert.equal(s.estado, 'bot');
  await C.accionEnviar(sql, { token: ini.token, opcion: 'ejecutivo' }, { headers: {} }, null);
  s = await C.sesionPorToken(sql, ini.token);
  assert.equal(s.paso, 'contacto');
  await C.accionEnviar(sql, { token: ini.token, texto: 'Juan Pérez +56 9 1234 5678' }, { headers: {} }, null);
  s = await C.sesionPorToken(sql, ini.token);
  assert.equal(s.nombre, 'Juan Pérez');
  assert.ok(s.telefono);
  assert.equal(s.estado, 'cerrado');
});
