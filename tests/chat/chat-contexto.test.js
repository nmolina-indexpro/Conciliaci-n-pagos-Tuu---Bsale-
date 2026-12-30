// Chat según la página (saludo y primera pregunta del producto que mira) y petición suave de nombre + WhatsApp hacia el final de la conversación.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as C from '../../lib/chat.js';
import { SALUDOS_CTX, TIPOS_CTX, siguientePaso } from '../../lib/chat-bot.js';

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
let ipN = 0;
function publico(sql, ia, accion, cuerpo = {}) {
  const req = { method: 'POST', query: {}, body: { accion, ...cuerpo }, headers: { origin: 'https://www.indexstore.cl', 'x-forwarded-for': `10.7.${++ipN}.1`, 'user-agent': 'Mozilla/5.0' } };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } }; C.manejarChatPublico(req, res, { getSql: async () => sql, ia }); });
}
function iaFalsa() {
  return { disponible: () => true, modelo: () => 'gemini-simulado',
    leerConfig: async () => ({ conocimiento: 'Base de prueba', tono: '', reglasExtra: '' }), ejemplos: async () => [],
    correr: async () => ({ propuesta: { texto: 'Te cuento: tengo esta opción para tu equipo.', confianza: 'alta', escalar: false, etapa: 'producto_disponible', resumen_para_ejecutivo: 'Consulta de batería',
      solicitud: { producto: 'batería', marca: 'Asus', modelo: 'X571GD' } }, productosVistos: [], tokensIn: 10, tokensOut: 5 }) };
}
const botTextos = (r) => r.o.mensajes.filter((m) => m.autor === 'bot').map((m) => m.texto);

test('el widget trae copia exacta de los saludos del servidor (si se cambian en uno hay que cambiar el otro)', () => {
  const widget = fs.readFileSync(new URL('../../public/chat-widget.js', import.meta.url), 'utf8');
  for (const tipo of TIPOS_CTX) assert.ok(widget.includes(JSON.stringify(SALUDOS_CTX[tipo].texto)), `el saludo de «${tipo}» no coincide con el del widget`);
});

test('desde una página de pantallas, baterías o cargadores el saludo y la primera pregunta siguen esa línea', async () => {
  const sql = await crearBase();
  const esperado = { pantalla: /marca y el modelo/, bateria: /código de tu batería/, cargador: /voltaje \(V\), amperaje \(A\) y watts \(W\)/, servicio: /qué le está pasando/, repuesto: /Qué repuesto necesitas/ };
  for (const tipo of TIPOS_CTX) {
    const r = await publico(sql, null, 'iniciar', { t: 5000, ctx_tipo: tipo, pagina: 'https://www.indexstore.cl/collections/x' });
    assert.equal(r.c, 200);
    assert.equal(r.o.mensajes[0].texto, SALUDOS_CTX[tipo].texto);
    assert.match(r.o.mensajes[0].texto, esperado[tipo]);
    assert.equal(r.o.paso, SALUDOS_CTX[tipo].paso);
    const { rows } = await sql.query('SELECT datos FROM ch_sesiones WHERE token = $1', [r.o.token]);
    assert.equal(rows[0].datos.tipo, SALUDOS_CTX[tipo].tipo);
  }
});

test('sin contexto o con uno inválido, el saludo es el general', async () => {
  const sql = await crearBase();
  for (const extra of [{}, { ctx_tipo: 'producto' }, { ctx_tipo: 'zzz' }]) {
    const r = await publico(sql, null, 'iniciar', { t: 5000, ...extra });
    assert.match(r.o.mensajes[0].texto, /^¡Hola! Somos del equipo de IndexStore\. ¿Qué necesitas cotizar o resolver\?/);
    assert.equal(r.o.paso, 'tipo');
  }
});

test('«no sé cuál es mi modelo» explica dónde está y a la segunda pasa a una persona; «Otra consulta» vuelve al menú', async () => {
  const sql = await crearBase();
  const ini = await publico(sql, null, 'iniciar', { t: 5000, ctx_tipo: 'pantalla' });
  const t = ini.o.token;
  let r = await publico(sql, null, 'enviar', { token: t, texto: 'No sé cuál es mi modelo', desde: 0 });
  assert.match(botTextos(r).at(-1), /etiqueta de la parte trasera/);
  assert.equal(r.o.paso, 'modelo');
  r = await publico(sql, null, 'enviar', { token: t, texto: 'no lo sé', desde: 0 });
  assert.notEqual(r.o.paso, 'modelo', 'a la segunda se deriva');
  const ini2 = await publico(sql, null, 'iniciar', { t: 5000, ctx_tipo: 'cargador' });
  const r2 = await publico(sql, null, 'enviar', { token: ini2.o.token, opcion: 'otra', desde: 0 });
  assert.match(botTextos(r2).at(-1), /Cuéntame brevemente qué necesitas/);
});

test('la IA recibe la página que mira el cliente', async () => {
  const sql = await crearBase();
  await C.guardarAjustesIA(sql, { activa: true }, 'Prueba');
  const llamadas = [];
  const ia = iaFalsa(); const original = ia.correr; ia.correr = async (a) => { llamadas.push(a); return original(a); };
  const ini = await publico(sql, ia, 'iniciar', { t: 5000, ctx_tipo: 'bateria', pagina: 'https://www.indexstore.cl/products/bateria-asus', producto_titulo: 'Batería Asus X571GD' });
  await publico(sql, ia, 'enviar', { token: ini.o.token, texto: 'Es un Asus X571GD', desde: 0 });
  const prompt = JSON.stringify(llamadas[0].promptPartes);
  assert.match(prompt, /Página que está viendo el visitante en el sitio: Batería Asus X571GD/);
  assert.match(llamadas[0].system, /Sigue la línea de la página/);
});

test('con la primera respuesta se ofrece UNA vez dejar el WhatsApp; al dejarlo se anota con el nombre y queda como lead', async () => {
  const sql = await crearBase();
  await C.guardarAjustesIA(sql, { activa: true }, 'Prueba');
  const ia = iaFalsa();
  const ini = await publico(sql, ia, 'iniciar', { t: 5000, ctx_tipo: 'bateria', pagina: 'https://www.indexstore.cl/collections/baterias' });
  const t = ini.o.token;
  let r = await publico(sql, ia, 'enviar', { token: t, texto: 'Es un Asus X571GD', desde: 0 });
  assert.equal(botTextos(r).filter((x) => /déjame tu \*nombre y WhatsApp\*/.test(x)).length, 1, 'con la primera respuesta se ofrece');
  let { rows } = await sql.query('SELECT datos FROM ch_sesiones WHERE token = $1', [t]);
  assert.equal(rows[0].datos.contacto_suave, 'pedido');
  r = await publico(sql, ia, 'enviar', { token: t, texto: 'Cuánto cuesta?', desde: 0 });
  assert.equal(botTextos(r).filter((x) => /déjame tu/.test(x)).length, 1, 'no se vuelve a ofrecer');
  // deja su contacto
  r = await publico(sql, ia, 'enviar', { token: t, texto: 'Juan Pérez +56 9 1234 5678', desde: 0 });
  assert.match(botTextos(r).at(-1), /Gracias, Juan 🙌 Dejo tus datos anotados.*por WhatsApp\. Seguimos/);
  ({ rows } = await sql.query('SELECT nombre, telefono, datos, estado FROM ch_sesiones WHERE token = $1', [t]));
  assert.equal(rows[0].nombre, 'Juan Pérez');
  assert.ok(rows[0].telefono);
  assert.equal(rows[0].datos.contacto_suave, 'ok');
  assert.equal(rows[0].estado, 'bot', 'la conversación sigue');
});

test('si manda el WhatsApp junto con su consulta, se anota y además se le responde', async () => {
  const sql = await crearBase();
  await C.guardarAjustesIA(sql, { activa: true }, 'Prueba');
  const llamadas = [];
  const ia = iaFalsa(); const original = ia.correr; ia.correr = async (a) => { llamadas.push(a); return original(a); };
  const ini = await publico(sql, ia, 'iniciar', { t: 5000, ctx_tipo: 'bateria' });
  const t = ini.o.token;
  await publico(sql, ia, 'enviar', { token: t, opcion: 'bateria', desde: 0 });
  const antes = llamadas.length;
  const r = await publico(sql, ia, 'enviar', { token: t, texto: '+56 9 1234 5678, mi notebook es un Asus X571GD', desde: 0 });
  assert.equal(llamadas.length, antes + 1, 'la consulta la responde la IA');
  const textos = botTextos(r);
  assert.match(textos.at(-2), /Dejo tus datos anotados/);
  assert.doesNotMatch(textos.at(-2), /Seguimos conversando/);
  const { rows } = await sql.query('SELECT nombre, telefono, datos FROM ch_sesiones WHERE token = $1', [t]);
  assert.ok(rows[0].telefono);
  assert.equal(rows[0].nombre, null, 'no se toma la consulta como nombre');
  assert.equal(rows[0].datos.contacto_suave, 'ok');
});

test('el contacto se ofrece solo si no lo ha dado ni se le ha ofrecido', () => {
  const msgs = (...x) => x.map((texto, i) => ({ id: i + 1, autor: 'visitante', tipo: 'texto', texto }));
  assert.equal(C.debePedirContactoSuave({ datos: {} }, msgs('hola')), true);
  assert.equal(C.debePedirContactoSuave({ datos: {} }, []), false);
  assert.equal(C.debePedirContactoSuave({ datos: {}, telefono: '+56912345678' }, msgs('a')), false, 'ya tiene contacto');
  assert.equal(C.debePedirContactoSuave({ datos: { contacto_suave: 'pedido' } }, msgs('a')), false, 'ya se ofreció');
});

test('el flujo guiado también respeta la pregunta de la página', () => {
  const r = siguientePaso({ paso: 'modelo', datos: { tipo: 'pantalla' }, nombre: null }, { texto: 'HP 250 G10' }, { hayEjecutivos: true });
  assert.equal(r.accion, 'derivar');
  assert.equal(r.datos.modelo, 'HP 250 G10');
});
