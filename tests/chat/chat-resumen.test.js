// Resumen semanal del chat (lib/chat-resumen-correo.js): lectura de la base, cálculo de la conversión y armado del correo, con Postgres real en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import { crearTicket } from '../../lib/tickets.js';
import { TIPOS_NOTIFICACION, programacionDe } from '../../lib/notificaciones.js';
import * as C from '../../lib/chat.js';
import * as R from '../../lib/chat-resumen-correo.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ('Ana <b>Prueba</b>', 'agente1@prueba.cl', 'x', 'usuario', true)`);
  await C.asegurarTablasChat(sql);
  return { sql };
}
let n = 0;
// Inserta una sesión con lo justo; `visitante` = escribió al menos un mensaje.
async function sesion(sql, { creado, tipo = null, visitante = true, cola = false, tomado = false, estado = 'cerrado', ticket = false, movil = false, gclid = false, pagina = 'https://www.indexstore.cl/collections/pantallas?x=1', ia = false, primera = null, cerradoMin = null } = {}) {
  let ticketId = null;
  if (ticket) ticketId = (await crearTicket(sql, { tipo: 'lead', origen: 'chat', asunto: 'Lead de prueba', cliente: { email: `c${++n}@correo.cl` } })).ticket.id;
  const datos = { ...(tipo ? { tipo } : {}), ...(ia ? { ia: true } : {}) };
  const { rows: [s] } = await sql.query(
    `INSERT INTO ch_sesiones (token, nombre, estado, datos, creado_en, cola_desde, tomado_en, agente_id, ticket_id, dispositivo, atribucion, pagina_inicial, primera_respuesta_seg, cerrado_en)
     VALUES ($1, 'Cliente', $2, $3::jsonb, $4::timestamptz, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13) RETURNING id`,
    [String(++n).padStart(32, '0'), estado, JSON.stringify(datos), creado, cola ? creado : null, tomado ? creado : null, tomado ? 1 : null, ticketId, movil ? 'movil' : 'escritorio',
      gclid ? JSON.stringify({ gclid: 'abc' }) : null, pagina, primera, cerradoMin == null ? null : new Date(new Date(creado).getTime() + cerradoMin * 60000).toISOString()]);
  if (visitante) await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto) VALUES ($1, 'visitante', 'hola')`, [s.id]);
  return s.id;
}
const HOY = '2026-12-04'; // viernes
const ESTA = '2026-12-01T15:00:00Z', ANTES = '2026-11-24T15:00:00Z', FUERA = '2026-11-10T15:00:00Z';

test('la semana va de sábado a viernes y se compara con los 7 días anteriores', () => {
  assert.deepEqual(R.rangoResumenChat(HOY), { desde: '2026-11-28', hasta: '2026-12-04', previoDesde: '2026-11-21', previoHasta: '2026-11-27' });
  assert.equal(R.rangoResumenChat('2026-03-02').desde, '2026-02-24'); // cruza febrero
});

test('lee los totales, la conversión y los desgloses de la semana (y la anterior)', async () => {
  const { sql } = await crearBase();
  await sesion(sql, { creado: ESTA, tipo: 'pantalla', cola: true, tomado: true, movil: true, gclid: true, primera: 20, cerradoMin: 5 });            // atendido, desde anuncio, celular
  await sesion(sql, { creado: ESTA, tipo: 'bateria', cola: true, estado: 'perdido', ticket: true });                                               // perdido pero con lead
  await sesion(sql, { creado: ESTA, tipo: null });                                                                                                 // conversó sin decir qué necesitaba
  await sesion(sql, { creado: ESTA, visitante: false });                                                                                          // solo abrió la ventana
  await sesion(sql, { creado: ESTA, tipo: 'cargador', ia: true });                                                                                 // lo resolvió el asistente
  await sesion(sql, { creado: ANTES, tipo: 'pantalla', cola: true, tomado: true, primera: 60 });                                                   // semana anterior
  await sesion(sql, { creado: FUERA, tipo: 'pantalla', cola: true, tomado: true });                                                                // fuera de ambas semanas
  const sid = (await sql.query(`SELECT id FROM ch_sesiones LIMIT 1`)).rows[0].id;
  for (const [dec, prueba, cuando] of [['responder', false, ESTA], ['responder', false, ESTA], ['escalar_sin_mostrar', false, ESTA], ['error', false, ESTA], ['responder', true, ESTA], ['responder', false, FUERA]]) {
    await sql.query(`INSERT INTO ch_ia_registro (sesion_id, decision, prueba, creado_en) VALUES ($1, $2, $3, $4::timestamptz)`, [sid, dec, prueba, cuando]);
  }
  const d = await R.leerDatosResumenChat(sql, HOY);
  const a = d.actual;
  assert.equal(a.abiertos, 5); assert.equal(a.chats, 4); assert.equal(a.con_necesidad, 3); assert.equal(a.pidieron_ejecutivo, 2); assert.equal(a.atendidos, 1); assert.equal(a.perdidos, 1); assert.equal(a.leads, 1);
  assert.equal(a.contactados, 2); assert.equal(a.solo_asistente, 1); assert.equal(a.desde_anuncios, 1); assert.equal(a.anuncios_contactados, 1); assert.equal(a.movil, 1); assert.equal(a.primera_respuesta_seg, 20); assert.equal(a.duracion_seg, 300);
  assert.deepEqual(a.ia, { respondidas: 2, escaladas: 1, descartadas: 1, errores: 1 }, 'el probador y lo de otra semana no cuentan');
  assert.equal(R.derivadas(a).conversion, 67); assert.equal(R.derivadas(a).atencion, 50);
  assert.equal(d.previo.chats, 1); assert.equal(d.previo.atendidos, 1); assert.equal(d.previo.primera_respuesta_seg, 60);
  assert.equal(d.dias.find((x) => x.dia === '2026-12-01').chats, 4);
  assert.deepEqual(d.ejecutivos.map((e) => [e.nombre, e.chats, e.primera_respuesta_seg]), [['Ana <b>Prueba</b>', 1, 20]]);
  assert.deepEqual(d.tipos.map((t) => [t.tipo, t.chats, t.contactados]).sort(), [['bateria', 1, 1], ['cargador', 1, 0], ['pantalla', 1, 1]]);
  assert.equal(d.paginas[0].pagina, 'https://www.indexstore.cl/collections/pantallas'); assert.equal(d.paginas[0].chats, 4);
  assert.equal(d.horas[0].hora, 12);                                    // 15:00 UTC = 12:00 en Chile (verano)
});

test('el correo muestra las cifras, compara con la semana anterior, escapa los nombres y no lleva montos', async () => {
  const { sql } = await crearBase();
  await sesion(sql, { creado: ESTA, tipo: 'pantalla', cola: true, tomado: true, primera: 90 });
  await sesion(sql, { creado: ESTA, tipo: 'bateria', cola: true, estado: 'perdido', ticket: true });
  await sesion(sql, { creado: ANTES, tipo: 'pantalla', cola: true, tomado: true });
  const { asunto, html, resumen } = R.armarResumenChatSemanal(await R.leerDatosResumenChat(sql, HOY), { urlBase: 'https://erp.prueba.cl' });
  assert.match(asunto, /Resumen semanal del chat web \(ex Zoho SalesIQ\) · 2 chats, 1 atendido, conversión 100% · 28 nov al 4 dic/); assert.deepEqual(resumen, { desde: '2026-11-28', hasta: '2026-12-04', chats: 2, atendidos: 1, perdidos: 1, leads: 1, conversion: 100 });
  assert.match(html, /Resumen semanal del chat web \(ex Zoho SalesIQ\)/); assert.match(html, /sáb 28 nov al vie 4 dic/); assert.match(html, /Tasa de conversión/); assert.match(html, /2 de 2 chats con necesidad/);
  assert.match(html, /\+100%<\/span> <span[^>]*>vs 1<\/span>/);            // chats: de 1 a 2
  assert.match(html, /1 chat se perdió/); assert.match(html, /1 min 30 s/); assert.match(html, /La primera respuesta de un ejecutivo tardó 1 min 30 s/);
  assert.match(html, /Ana &lt;b&gt;Prueba&lt;\/b&gt;/); assert.doesNotMatch(html, /Ana <b>Prueba/);
  assert.match(html, /Día por día/); assert.equal((html.match(/(sáb|dom|lun|mar|mié|jue|vie) \d+ (nov|dic)/g) || []).length >= 7, true);
  assert.match(html, /https:\/\/erp\.prueba\.cl\/chat-en-vivo\.html/); assert.match(html, /todavía no mide la compra/);
  assert.doesNotMatch(html, /\$\s?\d/, 'sin montos'); assert.doesNotMatch(html, /undefined|NaN/);
  assert.doesNotMatch(html, /Asistente con IA/, 'sin uso de IA no se muestra ese bloque');
});

test('con IA en uso el correo suma su bloque y avisa de errores y descartes', async () => {
  const { sql } = await crearBase();
  const id = await sesion(sql, { creado: ESTA, tipo: 'pantalla', ia: true });
  for (const dec of ['responder', 'responder', 'escalar_sin_mostrar', 'error']) await sql.query(`INSERT INTO ch_ia_registro (sesion_id, decision, creado_en) VALUES ($1, $2, $3::timestamptz)`, [id, dec, ESTA]);
  const { html } = R.armarResumenChatSemanal(await R.leerDatosResumenChat(sql, HOY));
  assert.match(html, /Asistente con IA/); assert.match(html, /El asistente con IA falló 1 vez/); assert.match(html, /descartó 1 respuesta de la IA/); assert.match(html, /Respuestas que dio solo/);
});

test('una semana sin chats no rompe el correo y lo dice', async () => {
  const { sql } = await crearBase();
  const { html, resumen } = R.armarResumenChatSemanal(await R.leerDatosResumenChat(sql, HOY));
  assert.equal(resumen.chats, 0); assert.equal(resumen.conversion, null);
  assert.match(html, /Esta semana no hubo conversaciones en el chat/); assert.match(html, /Tasa de conversión/); assert.doesNotMatch(html, /undefined|NaN|Infinity/);
});

test('el ejemplo para aprobar el diseño es coherente', () => {
  const { asunto, html } = R.armarResumenChatSemanal(R.ejemploResumenChat(HOY), { ejemplo: true });
  assert.match(asunto, /EJEMPLO/); assert.match(html, /EJEMPLO/); assert.match(html, /Ejecutivo 1/); assert.doesNotMatch(html, /undefined|NaN/);
});

test('la notificación está registrada, programada para los viernes y con ruta pública para el cron', () => {
  const t = TIPOS_NOTIFICACION['chat-resumen-semanal'];
  assert.ok(t); assert.equal(t.categoria, 'comercial'); assert.deepEqual(t.frecuenciaPorDefecto, { frecuencia: 'semanal', dia_semana: 5 });
  assert.equal(programacionDe('chat-resumen-semanal').modo, 'fija'); assert.match(programacionDe('chat-resumen-semanal').texto, /viernes/);
  const vercel = JSON.parse(fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const cron = vercel.crons.filter((c) => c.path === '/api/negocio?recurso=chat-resumen-semanal');
  assert.equal(cron.length, 1); assert.equal(cron[0].schedule, '0 22 * * 5');
  // 22:00 UTC del viernes es viernes por la tarde en Chile todo el año (19:00 en verano, 18:00 en invierno), después del cierre de las 17:30
  for (const [fecha, hora] of [['2026-12-04T22:00:00Z', 19], ['2026-07-03T22:00:00Z', 18]]) {
    const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(fecha));
    assert.equal(partes.find((p) => p.type === 'weekday').value, 'Fri'); assert.equal(Number(partes.find((p) => p.type === 'hour').value), hora);
  }
  assert.match(fs.readFileSync(new URL('../../middleware.ts', import.meta.url), 'utf8'), /'chat-resumen-semanal'/);
});

test('el asistente (bot) cuenta como un ejecutivo aparte: chats en que le respondió al cliente, cuántos resolvió solo y su primera respuesta', async () => {
  const { sql } = await crearBase();
  // Mensajes con hora fija: el saludo del bot es ANTES del primer mensaje del cliente y no cuenta; la respuesta va 4 s después.
  const conBot = async (id, saludo, visitante, respuesta) => {
    await sql.query(`DELETE FROM ch_mensajes WHERE sesion_id = $1`, [id]);
    await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto, creado_en) VALUES ($1, 'bot', 'Hola', $2::timestamptz), ($1, 'visitante', 'hola', $3::timestamptz)`, [id, saludo, visitante]);
    if (respuesta) await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto, creado_en) VALUES ($1, 'bot', 'Te ayudo', $2::timestamptz)`, [id, respuesta]);
  };
  const a = await sesion(sql, { creado: ESTA, tipo: 'cargador', ia: true });                                       // lo resolvió el asistente solo
  const b = await sesion(sql, { creado: ESTA, tipo: 'pantalla', cola: true, tomado: true, primera: 20 });           // el asistente conversó y luego lo tomó una persona
  const c = await sesion(sql, { creado: ESTA, tipo: 'bateria', cola: true, estado: 'perdido', ticket: true });       // pidió ejecutivo y quedó lead: no es "resuelto solo"
  const d = await sesion(sql, { creado: ESTA, tipo: 'pantalla' });                                                   // el cliente escribió y el bot no alcanzó a responder
  const e = await sesion(sql, { creado: ESTA, visitante: false });                                                   // solo abrió la ventana
  await conBot(a, '2026-12-01T15:00:00Z', '2026-12-01T15:00:10Z', '2026-12-01T15:00:14Z');
  await conBot(b, '2026-12-01T16:00:00Z', '2026-12-01T16:00:10Z', '2026-12-01T16:00:12Z');
  await conBot(c, '2026-12-01T17:00:00Z', '2026-12-01T17:00:10Z', '2026-12-01T17:00:20Z');
  await conBot(d, '2026-12-01T18:00:00Z', '2026-12-01T18:00:10Z', null);
  await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto) VALUES ($1, 'bot', 'Hola')`, [e]);
  const datos = await R.leerDatosResumenChat(sql, HOY);
  assert.deepEqual(datos.asistente, { chats: 3, resueltos: 1, primera_respuesta_seg: 4 }, 'el saludo inicial y el chat sin respuesta del bot no cuentan; mediana de 4, 2 y 10 s');
  const { html } = R.armarResumenChatSemanal(datos);
  assert.ok(html.includes('Asistente IndexStore <span style="color:#64748b;">(bot) · resolvió solo 1</span>'), 'el asistente va como una fila aparte');
  assert.ok(html.includes('Ana &lt;b&gt;Prueba&lt;/b&gt;'), 'las personas siguen en la tabla');
  assert.doesNotMatch(html, /Ningún ejecutivo/);
  // Sin atención de personas pero con el asistente: la tabla no queda vacía
  const sola = await crearBase();
  const x = await sesion(sola.sql, { creado: ESTA, tipo: 'cargador', ia: true });
  await sola.sql.query(`DELETE FROM ch_mensajes WHERE sesion_id = $1`, [x]);
  await sola.sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, creado_en) VALUES ($1, 'visitante', '2026-12-01T15:00:10Z'), ($1, 'bot', '2026-12-01T15:00:13Z')`, [x]);
  const h2 = R.armarResumenChatSemanal(await R.leerDatosResumenChat(sola.sql, HOY)).html;
  assert.match(h2, /Asistente IndexStore/); assert.doesNotMatch(h2, /Ningún ejecutivo/);
  // Sin nada de nadie, el mensaje lo dice
  const vacia = R.armarResumenChatSemanal(await R.leerDatosResumenChat((await crearBase()).sql, HOY)).html;
  assert.match(vacia, /Ningún ejecutivo ni el asistente atendieron chats esta semana/);
});
