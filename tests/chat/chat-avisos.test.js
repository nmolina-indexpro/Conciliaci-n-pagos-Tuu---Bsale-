// Chat en vivo: aviso por correo cuando nadie toma un chat en cola y conversación enviada al cliente (lib/correo-chat.js + lib/chat.js).
// Postgres real en memoria (PGlite); los correos se simulan (se guardan en una lista en vez de enviarse).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios, asegurarTablaNotificaciones } from '../../lib/db.js';
import { asegurarConfigYSuscriptoresPorDefecto, TIPOS_NOTIFICACION, programacionDe } from '../../lib/notificaciones.js';
import * as C from '../../lib/chat.js';
import * as M from '../../lib/correo-chat.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  for (const [n, e] of [['Lesly Prueba', 'agente1@prueba.cl'], ['David Prueba', 'agente2@prueba.cl']]) await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ($1, $2, 'x', 'usuario', true)`, [n, e]);
  await C.asegurarTablasChat(sql); await asegurarTablaNotificaciones(sql);
  return { db, sql };
}
// Avisos simulados: guardan lo que se pidió enviar.
function avisosFalsos({ falla = false } = {}) {
  const a = { sinTomar: [], transcripciones: [], correos: [] };
  a.sinTomarFn = async (sql, s) => { if (falla) throw new Error('Brevo caído'); a.sinTomar.push(s); };
  const enviarCorreo = async (c) => { a.correos.push(c); return falla ? { enviado: false, motivo: 'sin cupo' } : { enviado: true }; };
  return { ...a, enviarCorreo, avisos: { sinTomar: (sql, s) => (falla ? a.sinTomarFn(sql, s) : (a.sinTomar.push(s), Promise.resolve())), transcripcion: (_sql, datos) => M.enviarTranscripcionChat({ enviarCorreo }, datos) }, estado: a };
}

let ipN = 0;
function llamarPublico(sql, avisos, accion, cuerpo = {}, { ip = null } = {}) {
  const req = { method: 'POST', query: {}, body: { accion, ...cuerpo }, headers: { origin: 'https://www.indexstore.cl', 'x-forwarded-for': ip || `10.8.${++ipN}.1`, 'user-agent': 'Mozilla/5.0' } };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } }; C.manejarChatPublico(req, res, { getSql: async () => sql, ia: null, avisos }); });
}
function llamarAdmin(sql, avisos, uid, cuerpo = {}, { metodo = 'POST', q = {} } = {}) {
  const req = { method: metodo, query: { recurso: 'chat', ...q }, body: cuerpo, headers: {} };
  const sesion = { uid, rol: 'usuario', email: `agente${uid}@prueba.cl`, nombre: uid === 1 ? 'Lesly Prueba' : 'David Prueba' };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, send(b) { resolve({ c: this.c, buf: b }); }, end() { resolve({ c: this.c }); } }; C.manejarChatAdmin(req, res, sesion, async () => sql, null, avisos); });
}
const iniciar = async (sql, avisos, extra = {}) => { const r = await llamarPublico(sql, avisos, 'iniciar', { nombre: 'Marta Díaz', t: 5000, ...extra }); assert.ok(r.o.token); return r.o.token; };
const enviar = (sql, avisos, token, texto, extra = {}) => llamarPublico(sql, avisos, 'enviar', { token, texto, desde: 0, ...extra });
const leer = (sql, avisos, token) => llamarPublico(sql, avisos, 'leer', { token, desde: 0 });
// Deja un chat esperando en la cola (hay un ejecutivo en línea) y devuelve su token.
async function chatEnCola(sql, avisos, extra = {}) {
  await C.cambiarEstadoAgente(sql, 1, 'disponible');
  const t = await iniciar(sql, avisos, extra);
  await llamarPublico(sql, avisos, 'enviar', { token: t, opcion: 'bateria', desde: 0 });
  const r = await enviar(sql, avisos, t, 'Asus X571GD');
  assert.equal(r.o.estado, 'cola');
  return t;
}
const envejecerCola = (sql, token, seg) => sql.query(`UPDATE ch_sesiones SET cola_desde = now() - ($2 || ' seconds')::interval WHERE token = $1`, [token, String(seg)]);

// ---------------------------------------------------------------- correos (puras)
test('la notificación chat-sin-tomar está registrada como instantánea y sin montos', () => {
  assert.ok(TIPOS_NOTIFICACION['chat-sin-tomar']); assert.equal(programacionDe('chat-sin-tomar').modo, 'instantanea');
  const { html, asunto } = M.armarCorreoChatSinTomar({ nombre: 'Marta <b>Díaz</b>', telefono: '+56911112222', dispositivo: 'movil', cola_desde: new Date(Date.now() - 50000).toISOString(),
    pagina_actual: 'https://www.indexstore.cl/products/bateria-asus', producto_titulo: 'Batería Asus X571GD', producto_url: 'https://www.indexstore.cl/products/bateria-asus', datos: { tipo: 'bateria', modelo: 'Asus X571GD', detalle: 'Quiere una batería' } });
  assert.match(asunto, /Un cliente espera en el chat · Marta <b>Díaz<\/b> · Batería · Asus X571GD/);
  assert.doesNotMatch(html, /Marta <b>/, 'el nombre va escapado'); assert.match(html, /Marta &lt;b&gt;Díaz/);
  assert.match(html, /Espera/); assert.match(html, /5\d s|50 s/); assert.match(html, /Batería Asus X571GD/); assert.match(html, /\+56911112222/); assert.match(html, /erp\.indexstore\.cl\/chat-en-vivo\.html/); assert.match(html, /Celular/);
  assert.doesNotMatch(html, /\$\s?\d/, 'sin montos');
  assert.match(M.armarCorreoChatSinTomar({ nombre: 'X', cola_desde: new Date().toISOString(), datos: {} }, { ejemplo: true }).asunto, /EJEMPLO/);
});

test('la conversación para el cliente no lleva notas internas y escapa todo', () => {
  const t = M.armarCorreoTranscripcion({ sesion: { nombre: 'Marta Díaz', creado_en: '2026-12-02T15:00:00Z' }, mensajes: [
    { autor: 'bot', texto: '¡Hola Marta! Soy el asistente', creado_en: '2026-12-02T15:00:00Z' },
    { autor: 'visitante', texto: 'Necesito una batería <script>alert(1)</script>', creado_en: '2026-12-02T15:01:00Z' },
    { autor: 'agente', autor_nombre: 'Lesly Prueba', texto: 'Mira *esta*: https://www.indexstore.cl/products/x?utm_source=chat&a=1', creado_en: '2026-12-02T15:02:00Z' },
    { autor: 'visitante', texto: 'etiqueta.jpg', tipo: 'imagen', creado_en: '2026-12-02T15:03:00Z' },
    { autor: 'nota', texto: 'NOTA-INTERNA-SECRETA', creado_en: '2026-12-02T15:03:30Z' }, { autor: 'sistema', texto: 'SISTEMA-INTERNO', creado_en: '2026-12-02T15:04:00Z' }] });
  assert.match(t.asunto, /Tu conversación con IndexStore · 2 de diciembre de 2026/);
  assert.doesNotMatch(t.html + t.texto, /NOTA-INTERNA-SECRETA|SISTEMA-INTERNO/);
  assert.doesNotMatch(t.html, /<script>/); assert.match(t.html, /&lt;script&gt;/);
  assert.match(t.html, /Lesly \(IndexStore\)/); assert.match(t.html, /Asistente de IndexStore/); assert.match(t.html, /<b>esta<\/b>/); assert.match(t.html, /<a href="https:\/\/www\.indexstore\.cl\/products\/x\?utm_source=chat&amp;a=1"/);
  assert.match(t.html, /\[Foto enviada\]/); assert.match(t.html, /Hola Marta/); assert.match(t.texto, /Tú \(\d\d:\d\d\): Necesito una batería/);
});

test('avisarChatSinTomar manda a los suscritos, respeta el interruptor y guarda el último correo', async () => {
  const { sql } = await crearBase(); const enviados = []; const enviarCorreo = async (c) => { enviados.push(c); return { enviado: true }; };
  const s = { nombre: 'Marta', cola_desde: new Date().toISOString(), datos: { tipo: 'bateria' } };
  assert.equal((await M.avisarChatSinTomar({ sql, enviarCorreo }, s)).motivo, 'sin destinatarios');
  await sql.query(`INSERT INTO notificaciones_suscriptores (tipo, usuario_id) VALUES ('chat-sin-tomar', 1), ('chat-sin-tomar', 2)`);
  const r = await M.avisarChatSinTomar({ sql, enviarCorreo }, s);
  assert.equal(r.enviados, 2); assert.deepEqual(enviados.map((e) => e.para).sort(), ['agente1@prueba.cl', 'agente2@prueba.cl']); assert.match(enviados[0].asunto, /Un cliente espera en el chat/);
  const { rows: [cfg] } = await sql.query(`SELECT ultimo_asunto, ultimo_envio_en FROM notificaciones_config WHERE tipo = 'chat-sin-tomar'`); assert.match(cfg.ultimo_asunto, /Marta/); assert.ok(cfg.ultimo_envio_en);
  await sql.query(`UPDATE notificaciones_config SET activa = false WHERE tipo = 'chat-sin-tomar'`);
  assert.equal((await M.avisarChatSinTomar({ sql, enviarCorreo }, s)).motivo, 'notificación inactiva'); assert.equal(enviados.length, 2);
});

// ---------------------------------------------------------------- aviso de chat sin tomar (con base)
test('a los 45 s en cola sin que nadie lo tome se avisa UNA sola vez', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos();
  const t = await chatEnCola(sql, f.avisos);
  await leer(sql, f.avisos, t); assert.equal(f.estado.sinTomar.length, 0, 'recién llegó: todavía no se avisa');
  await envejecerCola(sql, t, 30); await leer(sql, f.avisos, t); assert.equal(f.estado.sinTomar.length, 0, 'a los 30 s tampoco');
  await envejecerCola(sql, t, 50);
  const r = await leer(sql, f.avisos, t); assert.equal(r.o.estado, 'cola'); assert.equal(f.estado.sinTomar.length, 1);
  assert.equal(f.estado.sinTomar[0].nombre, 'Marta Díaz'); assert.equal(f.estado.sinTomar[0].datos.modelo, 'Asus X571GD');
  await leer(sql, f.avisos, t); await leer(sql, f.avisos, t); assert.equal(f.estado.sinTomar.length, 1, 'no se repite');
  assert.ok((await sql.query(`SELECT avisado_cola_en FROM ch_sesiones WHERE token = $1`, [t])).rows[0].avisado_cola_en);
});

test('dos consultas a la vez del visitante no mandan dos avisos', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos(); const t = await chatEnCola(sql, f.avisos); await envejecerCola(sql, t, 60);
  await Promise.all([leer(sql, f.avisos, t), leer(sql, f.avisos, t), leer(sql, f.avisos, t)]);
  assert.equal(f.estado.sinTomar.length, 1);
});

test('si un ejecutivo toma el chat antes, no se avisa; y tampoco cuando ya pasó al paso de dejar contacto', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos();
  const t = await chatEnCola(sql, f.avisos); const { rows: [s] } = await sql.query(`SELECT id FROM ch_sesiones WHERE token = $1`, [t]);
  assert.equal((await llamarAdmin(sql, f.avisos, 1, { accion: 'tomar', id: s.id })).c, 200);
  await envejecerCola(sql, t, 60); await leer(sql, f.avisos, t); assert.equal(f.estado.sinTomar.length, 0);
  const t2 = await chatEnCola(sql, f.avisos); await envejecerCola(sql, t2, 200);                 // ya pasó el tope: el aviso llegaría tarde
  const r = await leer(sql, f.avisos, t2); assert.equal(f.estado.sinTomar.length, 0); assert.equal(r.o.estado, 'bot');
});

test('si el correo falla, el chat del visitante sigue funcionando', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos({ falla: true }); const t = await chatEnCola(sql, f.avisos); await envejecerCola(sql, t, 60);
  const r = await leer(sql, f.avisos, t);
  assert.equal(r.c, 200); assert.equal(r.o.estado, 'cola');
});

// ---------------------------------------------------------------- conversación al cliente (con base)
async function chatAtendido(sql, f, extra = {}) {
  await C.cambiarEstadoAgente(sql, 1, 'disponible');
  const t = await iniciar(sql, f.avisos, extra);
  await llamarPublico(sql, f.avisos, 'enviar', { token: t, opcion: 'bateria', desde: 0 }); await enviar(sql, f.avisos, t, 'Asus X571GD');
  const { rows: [s] } = await sql.query(`SELECT id FROM ch_sesiones WHERE token = $1`, [t]);
  await llamarAdmin(sql, f.avisos, 1, { accion: 'tomar', id: s.id });
  await llamarAdmin(sql, f.avisos, 1, { accion: 'responder', id: s.id, texto: 'Hola Marta, sí tenemos esa batería.' });
  await llamarAdmin(sql, f.avisos, 1, { accion: 'nota', id: s.id, texto: 'NOTA-INTERNA-SECRETA' });
  return { t, id: s.id };
}

test('al cerrar, el ejecutivo puede enviar la conversación al correo del cliente (sin notas internas)', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos(); const { id } = await chatAtendido(sql, f, { email: 'marta@correo.cl' });
  const r = await llamarAdmin(sql, f.avisos, 1, { accion: 'cerrar', id, transcripcion: true });
  assert.equal(r.c, 200); assert.equal(r.o.transcripcion.ok, true); assert.equal(r.o.transcripcion.para, 'ma***@correo.cl');
  assert.equal(f.estado.correos.length, 1); const c = f.estado.correos[0];
  assert.equal(c.para, 'marta@correo.cl'); assert.match(c.asunto, /Tu conversación con IndexStore/); assert.match(c.html, /Lesly \(IndexStore\)/); assert.match(c.html, /sí tenemos esa batería/); assert.doesNotMatch(c.html + c.texto, /NOTA-INTERNA-SECRETA/);
  assert.ok((await sql.query(`SELECT transcripcion_enviada_en FROM ch_sesiones WHERE id = $1`, [id])).rows[0].transcripcion_enviada_en);
});

test('cerrar sin pedir la conversación no manda correo; sin correo del cliente avisa sin romper el cierre', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos();
  const a = await chatAtendido(sql, f, { email: 'marta@correo.cl' });
  await llamarAdmin(sql, f.avisos, 1, { accion: 'cerrar', id: a.id }); assert.equal(f.estado.correos.length, 0);
  const b = await chatAtendido(sql, f);                                                       // no dejó correo
  const r = await llamarAdmin(sql, f.avisos, 1, { accion: 'cerrar', id: b.id, transcripcion: true });
  assert.equal(r.c, 200); assert.match(r.o.transcripcion.error, /no dejó un correo/); assert.equal((await sql.query(`SELECT estado FROM ch_sesiones WHERE id = $1`, [b.id])).rows[0].estado, 'cerrado');
});

test('la conversación no se manda dos veces seguidas; si el envío falla se puede reintentar', async () => {
  const { sql } = await crearBase(); let f = avisosFalsos(); const { id } = await chatAtendido(sql, f, { email: 'marta@correo.cl' });
  assert.equal((await llamarAdmin(sql, f.avisos, 1, { accion: 'transcripcion', id })).c, 200);
  const otra = await llamarAdmin(sql, f.avisos, 1, { accion: 'transcripcion', id }); assert.equal(otra.c, 429); assert.equal(f.estado.correos.length, 1);
  await sql.query(`UPDATE ch_sesiones SET transcripcion_enviada_en = now() - interval '11 minutes' WHERE id = $1`, [id]);
  assert.equal((await llamarAdmin(sql, f.avisos, 1, { accion: 'transcripcion', id })).c, 200); assert.equal(f.estado.correos.length, 2);
  await sql.query(`UPDATE ch_sesiones SET transcripcion_enviada_en = NULL WHERE id = $1`, [id]);
  const roto = avisosFalsos({ falla: true });
  const r = await llamarAdmin(sql, roto.avisos, 1, { accion: 'transcripcion', id }); assert.equal(r.c, 502);
  assert.equal((await sql.query(`SELECT transcripcion_enviada_en FROM ch_sesiones WHERE id = $1`, [id])).rows[0].transcripcion_enviada_en, null, 'se libera para reintentar');
});

test('el visitante pide la conversación cuando el chat termina, con tope por IP', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos(); const { t, id } = await chatAtendido(sql, f, { email: 'marta@correo.cl' });
  let r = await llamarPublico(sql, f.avisos, 'transcripcion', { token: t }); assert.equal(r.c, 400); assert.match(r.o.error, /termina el chat/i);
  await llamarAdmin(sql, f.avisos, 1, { accion: 'cerrar', id });
  r = await llamarPublico(sql, f.avisos, 'transcripcion', { token: t }); assert.equal(r.c, 200); assert.equal(r.o.para, 'ma***@correo.cl'); assert.equal(f.estado.correos.length, 1);
  assert.equal((await llamarPublico(sql, f.avisos, 'transcripcion', { token: '0'.repeat(32) })).c, 404);
  assert.equal((await llamarPublico(sql, null, 'transcripcion', { token: t })).c, 503, 'sin envío de correos configurado');
  let ultimo; for (let i = 0; i < 6; i++) ultimo = await llamarPublico(sql, f.avisos, 'transcripcion', { token: t }, { ip: '10.77.7.7' });
  assert.equal(ultimo.c, 429);
});

test('no se manda una conversación vacía', async () => {
  const { sql } = await crearBase(); const f = avisosFalsos(); const t = await iniciar(sql, f.avisos, { email: 'marta@correo.cl' });
  const { rows: [s] } = await sql.query(`SELECT id FROM ch_sesiones WHERE token = $1`, [t]); await sql.query(`UPDATE ch_sesiones SET estado = 'cerrado' WHERE id = $1`, [s.id]);
  const r = await llamarPublico(sql, f.avisos, 'transcripcion', { token: t }); assert.equal(r.c, 400); assert.match(r.o.error, /sin mensajes|aún no tiene mensajes/);
  assert.equal(f.estado.correos.length, 0);
});
