// Reuniones (lib/reuniones.js): Postgres real en memoria (PGlite) y un Gemini SIMULADO. Se prueba lo que decide el ERP alrededor de la IA: audio por tramos y partes,
// orden del trabajo, tareas, que cada persona vea solo lo suyo y el permiso de la página.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import { manejarReuniones } from '../../lib/reuniones.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  return sql;
}
const llamar = async (sql, sesion, cuerpo, query = {}) => {
  let codigo = 200, json;
  const res = { status(c) { codigo = c; return this; }, json(o) { json = o; return this; } };
  await manejarReuniones({ method: cuerpo ? 'POST' : 'GET', query, body: cuerpo || {} }, res, sesion, { getSql: async () => sql });
  return { codigo, ...json };
};
const ANA = { email: 'ana@prueba.cl', nombre: 'Ana', rol: 'admin' };
const BETO = { email: 'beto@prueba.cl', nombre: 'Beto', rol: 'admin' };
const respuesta = (objeto) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(objeto) }] } }] }), { status: 200 });

test('graba en partes, transcribe, resume, respeta lo hecho y la privacidad', async () => {
  process.env.GEMINI_API_KEY = 'prueba';
  const sql = await crearBase();
  const original = globalThis.fetch; const pedidos = []; const cola = [];
  globalThis.fetch = async (url, o) => { pedidos.push(JSON.parse(o.body)); return cola.shift(); };
  try {
    assert.match((await llamar(sql, ANA, { accion: 'crear' })).error, /graba/);
    const { id } = await llamar(sql, ANA, { accion: 'crear', aviso: true });
    const parte = (n, p, partes, texto) => llamar(sql, ANA, { accion: 'parte', id, n, parte: p, partes, mime: 'audio/mp4', duracion: 180, datos: Buffer.from(texto).toString('base64') });
    assert.ok((await parte(0, 0, 2, 'hola ')).ok);
    assert.match((await llamar(sql, ANA, { accion: 'transcribir', id, n: 0 })).error, /incompleto/);
    assert.ok((await parte(0, 1, 2, 'mundo')).ok);
    assert.ok((await parte(1, 0, 1, 'segundo')).ok);
    assert.match((await llamar(sql, ANA, { accion: 'resumir', id })).error, /Faltan/);

    cola.push(respuesta({ lineas: [{ voz: 'Voz 1', nombre: 'Ana', texto: 'Soy Ana' }, { voz: 'Voz 2', nombre: '', texto: 'Mando la cotización' }] }));
    assert.equal((await llamar(sql, ANA, { accion: 'transcribir', id, n: 0 })).lineas, 2);
    const audio = pedidos[0].contents[0].parts.find((p) => p.inline_data).inline_data;
    assert.equal(audio.mime_type, 'audio/m4a');
    assert.equal(Buffer.from(audio.data, 'base64').toString(), 'hola mundo');

    cola.push(respuesta({ lineas: [{ voz: 'Voz 1', nombre: '', texto: 'Cerramos' }] }));
    await llamar(sql, ANA, { accion: 'transcribir', id, n: 1 });
    assert.equal(pedidos[1].contents[0].parts.filter((p) => p.inline_data).length, 2); // referencia de voces + tramo nuevo

    const resumen = { titulo: 'Cotización', resumen: 'Se habló', personas: [], acuerdos: [], abiertos: [], borradores: [],
      tareas: [{ texto: 'Enviar minuta', responsable: 'Ana', mia: true, plazo: '', avance: 'Hola' }, { texto: 'Cotizar', responsable: 'Voz 2', mia: false, plazo: '', avance: 'x' }] };
    cola.push(respuesta(resumen));
    let r = (await llamar(sql, ANA, { accion: 'resumir', id })).reunion;
    assert.equal(r.titulo, 'Cotización');
    assert.deepEqual(r.voces, { 'Voz 1': 'Ana', 'Voz 2': '' });
    assert.equal(r.tareas[1].avance, '');
    await llamar(sql, ANA, { accion: 'tarea', tareaId: r.tareas[0].id, hecha: true });
    await llamar(sql, ANA, { accion: 'voces', id, nombres: { 'Voz 2': 'Carlos' }, miVoz: 'Voz 1' });
    cola.push(respuesta(resumen));
    r = (await llamar(sql, ANA, { accion: 'resumir', id })).reunion;
    assert.match(pedidos.at(-1).contents[0].parts[0].text, /Carlos: Mando la cotización/);
    assert.equal(r.tareas.find((t) => t.texto === 'Enviar minuta').hecha, true);

    assert.equal((await llamar(sql, BETO, null, { id: String(id) })).codigo, 404);
    assert.equal((await llamar(sql, BETO, null)).reuniones.length, 0);
    assert.equal((await llamar(sql, BETO, { accion: 'tarea', tareaId: r.tareas[0].id, hecha: false })).codigo, 404);
    assert.equal((await llamar(sql, ANA, null)).tareas.length, 1);

    await sql.query(`UPDATE reuniones SET creado_en = now() - interval '8 days'`);
    assert.ok((await llamar(sql, ANA, null, { id: String(id) })).reunion.audio_borrado_en);
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM reuniones_partes')).rows[0].n, 0);
  } finally { globalThis.fetch = original; }
});

test('sin la página en el perfil no se entra', async () => {
  const sql = await crearBase();
  await sql.query(`INSERT INTO perfiles (nombre, paginas) VALUES ('Solo tickets', '["tickets.html"]'::jsonb)`);
  const { rows: [u] } = await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo, perfil_id) SELECT 'Caro', 'caro@prueba.cl', 'x', 'usuario', true, id FROM perfiles WHERE nombre = 'Solo tickets' RETURNING id`);
  assert.equal((await llamar(sql, { uid: u.id, rol: 'usuario', email: 'caro@prueba.cl' }, null)).codigo, 403);
});
