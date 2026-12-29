// Memoria del Asistente (lib/asistente-memoria.js): busca solo en las conversaciones de la propia persona, avisa y enlaza. Gemini SIMULADO.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { manejarAsistente, asegurarTablasAsistente } from '../../lib/asistente.js';
import { asegurarTablasProyectos, accionProyecto } from '../../lib/asistente-proyectos.js';
import { memoriaBuscar, memoriaLeer, contextoProyecto } from '../../lib/asistente-memoria.js';

async function crearBase() {
  const db = new PGlite(); await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (s, ...v) => salida(await db.query(s.reduce((a, t, i) => a + t + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await sql.query('CREATE TABLE IF NOT EXISTS limites_uso (clave TEXT NOT NULL, ventana BIGINT NOT NULL, cuenta INTEGER NOT NULL DEFAULT 0, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (clave, ventana))');
  await asegurarTablasAsistente(sql); await asegurarTablasProyectos(sql);
  const conv = async (id, usuario, titulo, mensajes) => {
    await sql.query('INSERT INTO asistente_conversaciones (id, usuario, titulo) VALUES ($1, $2, $3)', [id, usuario, titulo]);
    for (const [rol, texto] of mensajes) await sql.query('INSERT INTO asistente_mensajes (conversacion_id, rol, texto) VALUES ($1, $2, $3)', [id, rol, texto]);
  };
  await conv('bat', '1', 'Reposición de baterías', [['user', '¿Qué baterías HP repongo?'], ['model', 'Conviene reponer la batería HP HT03XL: quedan 2 unidades.\n```grafico\n{"tipo":"barras"}\n```']]);
  await conv('car', '1', 'Cargadores Lenovo', [['user', 'ventas del cargador Lenovo 65W'], ['model', 'Se vendieron 27 en 90 días.']]);
  await conv('quitada', '1', 'Batería quitada', [['user', 'batería HP secreta']]);
  await sql.query(`UPDATE asistente_conversaciones SET eliminada_en = now() WHERE id = 'quitada'`);
  await conv('ajena', '2', 'Batería de otra persona', [['user', 'batería HP de Beto']]);
  return { sql };
}
const ana = { sesion: { uid: 1, rol: 'usuario' }, convId: 'actual' };

test('memoria: busca sin tildes, solo en lo propio y lo no quitado; lee y respeta la propiedad', async () => {
  const { sql } = await crearBase();
  const r = await memoriaBuscar(sql, { texto: 'lo que vimos de la bateria hp' }, ana);
  assert.deepEqual(r.conversaciones.map((c) => c.id), ['bat']);
  assert.deepEqual(r.vinculos, [{ id: 'bat', titulo: 'Reposición de baterías' }]);
  assert.ok(r.conversaciones[0].fragmentos.some((f) => f.texto.includes('HT03XL')));
  assert.ok(!JSON.stringify(r).includes('"tipo":"barras"'));
  assert.equal((await memoriaBuscar(sql, { texto: 'impresora' }, ana)).conversaciones.length, 0);
  assert.equal((await memoriaBuscar(sql, {}, ana)).conversaciones.length, 2);                       // recientes
  for (const id of ['ajena', 'quitada']) assert.ok((await memoriaLeer(sql, { id }, ana)).error);
  assert.equal((await memoriaLeer(sql, { id: 'car' }, ana)).mensajes.length, 2);
});

test('memoria: por proyecto, y el contexto del proyecto entra solo en sus conversaciones', async () => {
  const { sql } = await crearBase();
  const { proyecto } = await accionProyecto(sql, '1', 'proyecto-crear', { nombre: 'Compras 2027' });
  for (const id of ['bat', 'car']) await accionProyecto(sql, '1', 'conversacion-mover', { conversacion_id: id, proyecto_id: proyecto.id });
  const r = await memoriaBuscar(sql, { proyecto: 'compras' }, ana);
  assert.deepEqual(r.conversaciones.map((c) => c.id).sort(), ['bat', 'car']);
  assert.equal(r.conversaciones[0].proyecto, 'Compras 2027');
  assert.ok((await memoriaBuscar(sql, { proyecto: 'no existe' }, ana)).error);
  const ctx = await contextoProyecto(sql, ana.sesion, 'bat');
  assert.ok(ctx.includes('Compras 2027') && ctx.includes('id car') && !ctx.includes('id bat'));
  assert.equal(await contextoProyecto(sql, { uid: 2 }, 'bat'), '');
});

test('en el chat: avisa que busca en la memoria, enlaza las conversaciones y queda registrado', async () => {
  const { sql } = await crearBase();
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  const original = globalThis.fetch; const pedidos = [];
  const rondas = [[{ functionCall: { name: 'memoria_buscar', args: { texto: 'batería HP' } } }], [{ text: 'Busqué en tu memoria.' }]];
  globalThis.fetch = async (url, o) => { pedidos.push(JSON.parse(o.body)); return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: rondas.shift() } }] })}\r\n\r\n`, { status: 200 }); };
  try {
    const eventos = []; const res = { headersSent: false, setHeader() {}, on() {}, write(s) { this.headersSent = true; eventos.push(JSON.parse(s)); }, end() {}, status() { return this; }, json() { return this; } };
    await manejarAsistente({ method: 'POST', query: {}, headers: {}, body: { mensaje: '¿Qué vimos de la batería HP?' } }, res, { uid: 1, rol: 'admin' }, async () => sql, {});
    assert.deepEqual(eventos.map((e) => e.t), ['inicio', 'herramienta', 'memoria', 'texto', 'fin']);
    assert.deepEqual(eventos[2].vinculos.map((v) => v.id), ['bat']);
    assert.ok(pedidos[0].system_instruction.parts[0].text.includes('MEMORIA'));
    assert.ok(pedidos[0].tools[0].function_declarations.some((d) => d.name === 'memoria_buscar'));
    const { rows: [m] } = await sql.query(`SELECT herramientas FROM asistente_mensajes WHERE rol = 'model' AND conversacion_id = $1`, [eventos[0].conversacion_id]);
    assert.equal(m.herramientas[0].vinculos[0].titulo, 'Reposición de baterías');
  } finally { globalThis.fetch = original; }
});
