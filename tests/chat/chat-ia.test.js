// Chat en vivo: asistente con IA (lib/chat-ia.js + lib/chat.js). Postgres real en memoria (PGlite) y un modelo SIMULADO (no se llama a Gemini): se prueba todo lo que decide
// el ERP alrededor de la IA (qué se muestra, qué se escala, qué se descarta, topes, candado, respaldo cuando falla y el probador del panel).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as C from '../../lib/chat.js';
import * as IA from '../../lib/chat-ia.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  for (const [n, e] of [['Lesly Prueba', 'agente1@prueba.cl'], ['David Prueba', 'agente2@prueba.cl']]) await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ($1, $2, 'x', 'usuario', true)`, [n, e]);
  await C.asegurarTablasChat(sql);
  return { db, sql };
}

// Modelo simulado: `respuestas` es una función (args) -> propuesta (o un Error para simular una falla). Lleva la cuenta de llamadas y de la concurrencia máxima.
function iaFalsa(respuestas, { demoraMs = 0, disponible = true } = {}) {
  const f = { llamadas: [], enCurso: 0, maxConcurrente: 0, disponible: () => disponible, modelo: () => 'gemini-simulado',
    leerConfig: async () => ({ conocimiento: 'Garantía legal: 6 meses. Diagnóstico $15.000. Ticket de Post-Venta: https://www.indexstore.cl/pages/postventa', tono: '', reglasExtra: '' }),
    ejemplos: async () => [],
    correr: async (args) => {
      f.llamadas.push(args); f.enCurso++; f.maxConcurrente = Math.max(f.maxConcurrente, f.enCurso);
      try {
        if (demoraMs) await new Promise((r) => setTimeout(r, demoraMs));
        const p = respuestas({ ...args, n: f.llamadas.length });
        if (p instanceof Error) throw p;
        const { _productos, ...propuesta } = p;
        return { propuesta, productosVistos: _productos || [], tokensIn: 120, tokensOut: 30 };
      } finally { f.enCurso--; }
    } };
  return f;
}
const BATERIA = { titulo: 'Batería Asus X571GD A32N1332', precio: 39990, url: 'https://www.indexstore.cl/products/bateria-asus-x571gd', stock: 5 };
const respuestaOk = (extra = {}) => ({ texto: 'Para tu Asus X571GD tengo esta batería:\n\n*Batería Asus X571GD A32N1332*\nhttps://www.indexstore.cl/products/bateria-asus-x571gd\nPrecio: $39.990\n\n¿La necesitas con instalación?', confianza: 'alta', escalar: false,
  etapa: 'producto_disponible', resumen_para_ejecutivo: 'Quiere batería Asus X571GD', solicitud: { producto: 'batería', marca: 'Asus', modelo: 'X571GD' }, _productos: [BATERIA], ...extra });

let ipN = 0;
function llamarPublico(sql, ia, accion, cuerpo = {}, { ip = null } = {}) {
  const req = { method: 'POST', query: {}, body: { accion, ...cuerpo }, headers: { origin: 'https://www.indexstore.cl', 'x-forwarded-for': ip || `10.9.${++ipN}.1`, 'user-agent': 'Mozilla/5.0' } };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } }; C.manejarChatPublico(req, res, { getSql: async () => sql, ia }); });
}
function llamarAdmin(sql, ia, uid, { metodo = 'POST', cuerpo = {}, q = {}, rol = 'usuario' } = {}) {
  const req = { method: metodo, query: { recurso: 'chat', ...q }, body: cuerpo, headers: {} };
  const sesion = { uid, rol, email: `agente${uid}@prueba.cl`, nombre: uid === 1 ? 'Lesly Prueba' : 'David Prueba' };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, send(b) { resolve({ c: this.c, buf: b }); }, end() { resolve({ c: this.c }); } }; C.manejarChatAdmin(req, res, sesion, async () => sql, ia); });
}
async function iniciar(sql, ia, extra = {}) {
  const r = await llamarPublico(sql, ia, 'iniciar', { nombre: 'Marta Díaz', t: 5000, pagina: 'https://www.indexstore.cl/products/bateria-asus-x571gd', ...extra });
  assert.equal(r.c, 200); assert.ok(r.o.token);
  return r.o.token;
}
const enviar = (sql, ia, token, texto, extra = {}) => llamarPublico(sql, ia, 'enviar', { token, texto, desde: 0, ...extra });
const encender = (sql, extra = {}) => C.guardarAjustesIA(sql, { activa: true, ...extra }, 'Prueba');
const ultimoBot = (r) => [...r.o.mensajes].reverse().find((m) => m.autor === 'bot');
const textosBot = (r) => r.o.mensajes.filter((m) => m.autor === 'bot').map((m) => m.texto);
const ponerEjecutivoEnLinea = async (sql, uid = 1) => { await C.cambiarEstadoAgente(sql, uid, 'disponible'); };

// ---------------------------------------------------------------- puras
test('el prompt del chat reutiliza lo del bot de WhatsApp y se adapta al canal', () => {
  const ahora = new Date('2026-12-02T15:00:00Z'); // miércoles, dentro del horario de la tienda
  const con = IA.construirSystemChat({ conocimiento: 'BASE-DE-PRUEBA', ahora, hayEjecutivos: true, nombre: 'Marta', tono: 'Cercano', reglasExtra: 'REGLA-EXTRA', preguntasModelo: [{ pregunta: '¿Hacen envíos?', respuesta: 'Sí, a todo Chile.' }] });
  assert.match(con, /PROTOCOLO COMERCIAL/); assert.match(con, /NUNCA prometas ni afirmes/); assert.match(con, /BASE-DE-PRUEBA/); assert.match(con, /REGLA-EXTRA/); assert.match(con, /¿Hacen envíos\?/);
  assert.match(con, /EN VIVO por el chat de indexstore\.cl/); assert.doesNotMatch(con, /BORRADOR de respuesta/);
  assert.match(con, /tienes la herramienta buscar_pedido/); assert.match(con, /AHORA HAY ejecutivos en línea/); assert.match(con, /primer nombre/);
  const sin = IA.construirSystemChat({ conocimiento: 'x', ahora: new Date('2026-12-06T15:00:00Z'), hayEjecutivos: false }); // domingo
  assert.match(sin, /AHORA NO HAY ejecutivos en línea/); assert.match(sin, /la tienda está fuera de su horario/); assert.match(sin, /vuelve el lunes a las 09:30|vuelve mañana \(lunes\) a las 09:30/);
});

test('el prompt arma la conversación con fotos y datos ya conocidos', () => {
  const imagenes = new Map([[7, { mediaType: 'image/png', base64: 'AAAA' }]]);
  const partes = IA.armarPromptChat({ nombre: 'Marta', imagenes, solicitudPrevia: { marca: 'Asus', modelo: 'X571GD' }, mensajes: [
    { autor: 'bot', texto: '¡Hola Marta!', tipo: 'texto' }, { autor: 'visitante', texto: 'Batería', tipo: 'texto' }, { autor: 'visitante', texto: 'etiqueta.jpg', tipo: 'imagen', adjunto_id: 7 }, { autor: 'visitante', texto: 'otra', tipo: 'imagen', adjunto_id: 99 }] });
  const texto = partes.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.match(texto, /Nombre del visitante: Marta/); assert.match(texto, /marca: Asus; modelo: X571GD/); assert.match(texto, /IndexStore: ¡Hola Marta!/); assert.match(texto, /Cliente: Batería/);
  assert.equal(partes.filter((p) => p.type === 'image').length, 1); assert.match(texto, /no se pudo abrir aquí/);
  assert.match(partes[partes.length - 1].text, /Escribe la respuesta al último mensaje del cliente/);
});

test('decidirIA: responde, escala o descarta según la revisión y la confianza', () => {
  const base = { texto: 'Hola', confianza: 'alta', escalar: false, alertas: [], motivo: '' };
  assert.equal(IA.decidirIA(base).accion, 'responder');
  assert.deepEqual(IA.decidirIA({ ...base, escalar: true, motivo: 'pide ejecutivo' }), { accion: 'escalar', mostrar: true, motivo: 'pide ejecutivo' });
  assert.equal(IA.decidirIA({ ...base, alertas: ['Precio no verificado: $1'] }).mostrar, false);
  assert.equal(IA.decidirIA({ ...base, confianza: 'baja' }).mostrar, false);
  assert.equal(IA.decidirIA({ ...base, texto: '' }).mostrar, false);
  assert.equal(IA.decidirIA({ ...base, confianza: 'media' }).accion, 'responder');
});

test('revisarRespuestaIA: precio o enlace inventado se marca; UTM del chat en los enlaces de la tienda', () => {
  const ok = IA.revisarRespuestaIA(respuestaOk(), { productos: [BATERIA], conocimiento: '' });
  assert.deepEqual(ok.alertas, []); assert.match(ok.texto, /bateria-asus-x571gd\?utm_source=chat&utm_medium=bot&utm_campaign=asistente_ia/);
  const mal = IA.revisarRespuestaIA({ ...respuestaOk(), texto: 'Cuesta $12.345 https://www.indexstore.cl/products/inventado' }, { productos: [BATERIA], conocimiento: '' });
  assert.ok(mal.alertas.some((a) => /Precio no verificado/.test(a)) && mal.alertas.some((a) => /Enlace no verificado/.test(a)) && mal.escalar === true && mal.confianza === 'baja');
  assert.equal(IA.agregarUtmChat('mira https://otro.com/x y https://indexstore.cl/a?utm_source=google.'), 'mira https://otro.com/x y https://indexstore.cl/a?utm_source=google.');
  assert.match(IA.agregarUtmChat('https://x.indexstore.cl/a#b.'), /^https:\/\/x\.indexstore\.cl\/a\?utm_source=chat.*#b\.$/);
});

test('datosDesdeIA: guarda lo que dijo el cliente sin pisar con vacío', () => {
  const d1 = IA.datosDesdeIA({}, { solicitud: { producto: 'batería', marca: 'Asus', modelo: 'X571GD' }, etapa: 'producto_disponible', resumen: 'Quiere una batería' });
  assert.equal(d1.tipo, 'bateria'); assert.equal(d1.modelo, 'Asus X571GD'); assert.equal(d1.ia, true); assert.equal(d1.etapa, 'producto_disponible');
  const d2 = IA.datosDesdeIA(d1, { solicitud: { urgencia: 'esta semana' }, etapa: '', resumen: '' });
  assert.equal(d2.modelo, 'Asus X571GD'); assert.equal(d2.solicitud.urgencia, 'esta semana'); assert.equal(d2.etapa, 'producto_disponible'); assert.equal(d2.detalle, 'Quiere una batería');
  assert.equal(IA.datosDesdeIA({}, { solicitud: {} }).tipo, 'otra');
  assert.equal(IA.datosDesdeIA(d1, { solicitud: { producto: 'cargador' } }).tipo, 'cargador', 'si el cliente cambia de tema, el tipo sigue al producto');
});

// ---------------------------------------------------------------- con base de datos
test('con la IA apagada (o sin clave) el chat sigue con el flujo guiado y no llama al modelo', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk());
  let t = await iniciar(sql, ia);                                                  // por defecto: apagada
  let r = await enviar(sql, ia, t, 'necesito una batería para mi Asus');
  assert.equal(ia.llamadas.length, 0); assert.match(ultimoBot(r).texto, /modelo completo/); assert.equal(r.o.paso, 'modelo');
  await encender(sql);
  const sinClave = iaFalsa(() => respuestaOk(), { disponible: false });
  t = await iniciar(sql, sinClave); r = await enviar(sql, sinClave, t, 'necesito una pantalla');
  assert.equal(sinClave.llamadas.length, 0); assert.match(ultimoBot(r).texto, /modelo completo/);
});

test('con la IA encendida responde con ficha verificada, guarda la solicitud y registra el uso', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const t = await iniciar(sql, ia);
  const r = await enviar(sql, ia, t, 'Necesito una batería para mi Asus X571GD');
  assert.equal(ia.llamadas.length, 1);
  assert.equal(r.o.estado, 'bot'); assert.equal(r.o.paso, 'ia'); assert.equal(r.o.cerrado, false);
  const m = r.o.mensajes.find((x) => x.autor === 'bot' && /Precio/.test(x.texto)); assert.match(m.texto, /Precio: \$39\.990/); assert.match(m.texto, /utm_source=chat/);
  assert.match(ultimoBot(r).texto, /déjame tu \*(nombre y )?WhatsApp\*/, 'tras la primera respuesta se ofrece dejar el WhatsApp');
  const { rows: [s] } = await sql.query(`SELECT datos FROM ch_sesiones WHERE token = $1`, [t]);
  assert.equal(s.datos.ia, true); assert.equal(s.datos.modelo, 'Asus X571GD'); assert.equal(s.datos.tipo, 'bateria'); assert.equal(s.datos.etapa, 'producto_disponible'); assert.equal(s.datos.solicitud.marca, 'Asus');
  const { rows: [reg] } = await sql.query(`SELECT * FROM ch_ia_registro`);
  assert.equal(reg.decision, 'responder'); assert.equal(reg.confianza, 'alta'); assert.equal(reg.tokens_in, 120); assert.equal(reg.prueba, false); assert.equal(reg.productos[0].precio, 39990);
  // el modelo recibió el prompt del chat, la conversación y NO la herramienta de pedidos (la excluye api/negocio.js)
  assert.match(ia.llamadas[0].system, /EN VIVO por el chat/); assert.match(JSON.stringify(ia.llamadas[0].promptPartes), /Cliente: Necesito una batería para mi Asus X571GD/);
});

test('un botón del asistente también lo atiende la IA y la conversación continúa con contexto', async () => {
  const { sql } = await crearBase(); let n = 0;
  const ia = iaFalsa(({ promptPartes }) => { n++; return n === 1 ? { texto: 'Perfecto. ¿Me confirmas el modelo exacto de tu notebook?', confianza: 'alta', escalar: false, solicitud: { producto: 'pantalla' } } : respuestaOk({ solicitud: { producto: 'pantalla', marca: 'HP', modelo: '250 G10' }, _productos: [] , texto: 'Gracias, revisamos el modelo HP 250 G10.' }); });
  await encender(sql);
  const t = await iniciar(sql, ia);
  let r = await llamarPublico(sql, ia, 'enviar', { token: t, opcion: 'pantalla', desde: 0 });
  assert.match(JSON.stringify(ia.llamadas[0].promptPartes), /Cliente: Pantalla/); assert.equal(r.o.paso, 'ia');
  r = await enviar(sql, ia, t, 'HP 250 G10');
  assert.match(JSON.stringify(ia.llamadas[1].promptPartes), /producto: pantalla/);           // lo ya sabido se le pasa para no volver a preguntarlo
  assert.match(JSON.stringify(ia.llamadas[1].promptPartes), /Cliente: Pantalla[\s\S]*Cliente: HP 250 G10/);
});

test('si la revisión encuentra un precio o enlace inventado, NO se muestra y un ejecutivo toma el chat', async () => {
  const { sql } = await crearBase(); await ponerEjecutivoEnLinea(sql);
  const ia = iaFalsa(() => ({ texto: 'Te sale $12.345 en https://www.indexstore.cl/products/inventado', confianza: 'alta', escalar: false, solicitud: { producto: 'batería' }, _productos: [BATERIA] }));
  await encender(sql);
  const t = await iniciar(sql, ia);
  const r = await enviar(sql, ia, t, 'cuánto sale la batería');
  assert.equal(r.o.estado, 'cola');
  assert.ok(!r.o.mensajes.some((m) => /12\.345|inventado/.test(m.texto || '')), 'el visitante no ve lo que escribió la IA');
  assert.equal(ultimoBot(r).texto, IA.MENSAJE_REVISION);
  const { rows } = await sql.query(`SELECT texto FROM ch_mensajes WHERE autor = 'nota'`);
  assert.match(rows[0].texto, /NO se mostró al cliente/); assert.match(rows[0].texto, /12\.345/); assert.match(rows[0].texto, /Precio no verificado/);
  const { rows: [reg] } = await sql.query(`SELECT decision, alertas FROM ch_ia_registro`);
  assert.equal(reg.decision, 'escalar_sin_mostrar'); assert.ok(reg.alertas.length >= 2);
});

test('la IA escala con ejecutivos en línea: texto de espera, cola y desde ahí no vuelve a intervenir', async () => {
  const { sql } = await crearBase(); await ponerEjecutivoEnLinea(sql);
  const ia = iaFalsa(() => ({ texto: 'Te conecto con un ejecutivo que revisa tu caso.', confianza: 'alta', escalar: true, motivo_escalamiento: 'Garantía en curso', resumen_para_ejecutivo: 'Reclama garantía', etapa: 'posventa', solicitud: { producto: 'cargador' } }));
  await encender(sql);
  const t = await iniciar(sql, ia);
  let r = await enviar(sql, ia, t, 'mi cargador se echó a perder y quiero la garantía');
  assert.equal(r.o.estado, 'cola'); assert.equal(ultimoBot(r).texto, 'Te conecto con un ejecutivo que revisa tu caso.');
  const { rows: [s] } = await sql.query(`SELECT id, cola_desde FROM ch_sesiones WHERE token = $1`, [t]); assert.ok(s.cola_desde);
  assert.equal((await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'tomar', id: s.id } })).c, 200);
  const antes = ia.llamadas.length;
  r = await enviar(sql, ia, t, 'gracias, espero'); assert.equal(ia.llamadas.length, antes, 'con un ejecutivo atendiendo la IA no responde');
  const { rows: notas } = await sql.query(`SELECT texto FROM ch_mensajes WHERE autor = 'nota'`);
  assert.match(notas[0].texto, /Motivo: Garantía en curso/); assert.match(notas[0].texto, /Reclama garantía/);
});

test('la IA escala sin ejecutivos: pide el contacto y, al recibirlo, deja el lead en Tickets con lo que contó el cliente', async () => {
  const { sql } = await crearBase();
  const ia = iaFalsa(() => ({ texto: 'Para esto necesito que te atienda un ejecutivo; hoy no hay nadie en línea.', confianza: 'alta', escalar: true, motivo_escalamiento: 'Cotización especial', resumen_para_ejecutivo: 'Quiere 10 baterías Asus X571GD',
    solicitud: { producto: 'batería', marca: 'Asus', modelo: 'X571GD', urgencia: 'esta semana' } }));
  await encender(sql);
  const t = await iniciar(sql, ia);
  let r = await enviar(sql, ia, t, 'quiero cotizar 10 baterías para Asus X571GD');
  assert.equal(r.o.estado, 'bot'); assert.equal(r.o.paso, 'contacto');
  assert.deepEqual(textosBot(r).slice(-2), ['Para esto necesito que te atienda un ejecutivo; hoy no hay nadie en línea.', 'Por ahora no tenemos ejecutivos en línea. Déjame tu WhatsApp o tu correo y te respondemos apenas volvamos 🙂']);
  const antes = ia.llamadas.length;
  r = await enviar(sql, ia, t, 'mi whatsapp es +56 9 8922 8249');
  assert.equal(ia.llamadas.length, antes, 'en el paso de contacto no se llama a la IA'); assert.equal(r.o.estado, 'cerrado'); assert.match(ultimoBot(r).texto, /\+56989228249/);
  const { rows: [tk] } = await sql.query(`SELECT t.origen, t.asunto, t.descripcion, l.producto_interes, c.telefono FROM tickets t JOIN tk_leads l ON l.ticket_id = t.id JOIN tk_clientes c ON c.id = t.cliente_id`);
  assert.equal(tk.origen, 'chat'); assert.equal(tk.producto_interes, 'Batería Asus X571GD'); assert.equal(tk.telefono, '+56989228249'); assert.match(tk.descripcion, /Quiere 10 baterías|quiero cotizar 10 baterías/i);
});

test('con un teléfono ya dado, escalar sin ejecutivos deja el lead y cierra de inmediato', async () => {
  const { sql } = await crearBase();
  const ia = iaFalsa(() => ({ texto: 'Un ejecutivo te responde apenas el equipo retome la atención.', confianza: 'alta', escalar: true, motivo_escalamiento: 'Servicio técnico', solicitud: { producto: 'servicio técnico' } }));
  await encender(sql);
  const t = await iniciar(sql, ia, { telefono: '+56 9 7777 1234' });
  const r = await enviar(sql, ia, t, 'mi notebook no enciende');
  assert.equal(r.o.estado, 'cerrado'); assert.match(ultimoBot(r).texto, /cuando volvamos a estar en línea/);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE origen = 'chat'`)).rows[0].n, 1);
});

test('pedir una persona se resuelve sin gastar IA', async () => {
  const { sql } = await crearBase(); await ponerEjecutivoEnLinea(sql); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const t = await iniciar(sql, ia);
  await enviar(sql, ia, t, 'necesito una batería');                                     // 1 llamada a la IA
  const r = await enviar(sql, ia, t, 'quiero hablar con un ejecutivo');
  assert.equal(ia.llamadas.length, 1); assert.equal(r.o.estado, 'cola');
  const t2 = await iniciar(sql, ia); const r2 = await llamarPublico(sql, ia, 'enviar', { token: t2, opcion: 'ejecutivo', desde: 0 });
  assert.equal(ia.llamadas.length, 1); assert.equal(r2.o.estado, 'cola');
});

test('si la IA falla al empezar, el flujo guiado responde; si falla a mitad, pasa a una persona con una nota', async () => {
  const { sql } = await crearBase(); await ponerEjecutivoEnLinea(sql);
  let falla = true;
  const ia = iaFalsa(() => (falla ? new Error('Gemini sin cupo o saldo') : respuestaOk())); await encender(sql);
  let t = await iniciar(sql, ia);
  let r = await enviar(sql, ia, t, 'necesito una batería para mi Asus');
  assert.match(ultimoBot(r).texto, /modelo completo/); assert.equal(r.o.paso, 'modelo'); assert.equal(r.o.estado, 'bot');
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM ch_ia_registro WHERE decision = 'error'`)).rows[0].n, 1);
  falla = false; t = await iniciar(sql, ia); r = await enviar(sql, ia, t, 'necesito una batería'); assert.equal(r.o.paso, 'ia');
  falla = true; r = await enviar(sql, ia, t, 'y la pantalla?');
  assert.equal(r.o.estado, 'cola'); assert.match(ultimoBot(r).texto, /Te conecto con un ejecutivo/);
  const { rows } = await sql.query(`SELECT texto FROM ch_mensajes m JOIN ch_sesiones s ON s.id = m.sesion_id WHERE autor = 'nota' AND s.token = $1`, [t]);
  assert.match(rows[0].texto, /La IA no pudo responder \(Gemini sin cupo o saldo\)/);
});

test('apagar la IA a mitad de una conversación no deja al cliente sin respuesta', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const t = await iniciar(sql, ia, { email: 'marta@correo.cl' }); await enviar(sql, ia, t, 'necesito una batería');
  await C.guardarAjustesIA(sql, { activa: false }, 'Prueba');
  const r = await enviar(sql, ia, t, 'y cuánto demora el despacho?');
  assert.equal(ia.llamadas.length, 1); assert.equal(r.o.estado, 'cerrado'); assert.match(ultimoBot(r).texto, /marta@correo\.cl/);
});

test('topes: por conversación y diario, al pasarlos la IA deja de responder y se pasa a una persona', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql, { tope_por_sesion: 2 });
  let t = await iniciar(sql, ia, { email: 'a@correo.cl' });
  await enviar(sql, ia, t, 'uno'); await enviar(sql, ia, t, 'dos');
  const r = await enviar(sql, ia, t, 'tres');
  assert.equal(ia.llamadas.length, 2); assert.equal(r.o.estado, 'cerrado');
  await encender(sql, { tope_por_sesion: 30, tope_diario: 2 }); // ya hay 2 respuestas hoy
  t = await iniciar(sql, ia, { email: 'b@correo.cl' }); await enviar(sql, ia, t, 'hola');
  assert.equal(ia.llamadas.length, 2, 'el tope diario evita llamar al modelo');
});

test('dos mensajes a la vez no generan dos respuestas simultáneas de la IA (candado por conversación)', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk(), { demoraMs: 60 }); await encender(sql);
  const t = await iniciar(sql, ia, { email: 'a@correo.cl' });
  const [a, b] = await Promise.all([enviar(sql, ia, t, 'necesito una batería'), enviar(sql, ia, t, 'es para un Asus X571GD')]);
  assert.equal(a.c, 200); assert.equal(b.c, 200);
  assert.equal(ia.maxConcurrente, 1, 'nunca hay dos llamadas al modelo a la vez para la misma conversación');
  const { rows } = await sql.query(`SELECT autor FROM ch_mensajes m JOIN ch_sesiones s ON s.id = m.sesion_id WHERE s.token = $1 AND autor IN ('visitante', 'bot') ORDER BY m.id`, [t]);
  assert.ok(rows.filter((x) => x.autor === 'bot').length >= 2, 'el visitante recibió respuesta (el saludo y al menos una de la IA)');
  assert.equal((await sql.query(`SELECT ia_ocupada_hasta FROM ch_sesiones WHERE token = $1`, [t])).rows[0].ia_ocupada_hasta, null, 'el candado se libera');
});

test('las fotos del cliente llegan al modelo como imagen', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const t = await iniciar(sql, ia);
  const r = await llamarPublico(sql, ia, 'adjunto', { token: t, nombre: 'etiqueta.png', datos: PNG, desde: 0 });
  assert.equal(r.c, 200); assert.equal(ia.llamadas.length, 1);
  const img = ia.llamadas[0].promptPartes.find((p) => p.type === 'image');
  assert.ok(img && img.source.media_type === 'image/png' && img.source.data === PNG);
});

test('un teléfono o correo escrito en la conversación se guarda para el lead', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const t = await iniciar(sql, ia);
  await enviar(sql, ia, t, 'escríbeme a Marta.Diaz@Correo.cl o al +56 9 8922 8249');
  const { rows: [s] } = await sql.query(`SELECT email, telefono FROM ch_sesiones WHERE token = $1`, [t]);
  assert.equal(s.email, 'marta.diaz@correo.cl'); assert.equal(s.telefono, '+56989228249');
});

test('inactividad: una conversación con IA que dejó contacto queda como lead; sin contacto, no', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk()); await encender(sql);
  const a = await iniciar(sql, ia, { telefono: '+56 9 1111 2222' }); await enviar(sql, ia, a, 'necesito una batería asus');
  const b = await iniciar(sql, ia); await enviar(sql, ia, b, 'necesito una batería asus');
  await sql.query(`UPDATE ch_sesiones SET ultimo_visitante_en = now() - interval '15 minutes'`);
  await C.cerrarInactivas(sql, { forzar: true });
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE origen = 'chat'`)).rows[0].n, 1);
});

// ---------------------------------------------------------------- panel
test('solo un administrador enciende o apaga la IA; la bandeja muestra el estado y el panel su uso', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk());
  let r = await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'ia_config', activa: true } });
  assert.equal(r.c, 403);
  r = await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'ia_config', activa: true, tope_diario: 50 }, rol: 'admin' });
  assert.equal(r.c, 200); assert.equal(r.o.ajustes.activa, true); assert.equal(r.o.ajustes.tope_diario, 50);
  r = await llamarAdmin(sql, ia, 1, { metodo: 'GET' });
  assert.equal(r.o.ia.activa, true); assert.equal(r.o.ia.disponible, true); assert.equal(r.o.ia.modelo, 'gemini-simulado');
  r = await llamarAdmin(sql, ia, 1, { metodo: 'GET', q: { ia: '1' } });
  assert.equal(r.o.tope_diario, 50); assert.equal(r.o.usos_24h, 0);
  r = await llamarAdmin(sql, iaFalsa(() => respuestaOk(), { disponible: false }), 1, { metodo: 'GET' });
  assert.equal(r.o.ia.disponible, false);
});

test('probador: simula una conversación con la misma revisión, sin crear chats ni gastar el tope diario', async () => {
  const { sql } = await crearBase(); const ia = iaFalsa(() => respuestaOk());
  let r = await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'ia_probar', mensajes: [{ rol: 'asistente', texto: '¡Hola!' }, { rol: 'cliente', texto: 'necesito una batería asus x571gd' }], nombre: 'Marta', hay_ejecutivos: false } });
  assert.equal(r.c, 200); assert.equal(r.o.decision.accion, 'responder'); assert.match(r.o.mostrado, /Precio: \$39\.990/); assert.equal(r.o.productos[0].precio, 39990); assert.equal(r.o.simulacion.hay_ejecutivos, false); assert.equal(r.o.tokens_entrada, 120);
  assert.match(ia.llamadas[0].system, /AHORA NO HAY ejecutivos/); assert.match(JSON.stringify(ia.llamadas[0].promptPartes), /conversación de PRUEBA/);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM ch_sesiones`)).rows[0].n, 0);
  const { rows: [reg] } = await sql.query(`SELECT prueba, sesion_id FROM ch_ia_registro`); assert.equal(reg.prueba, true); assert.equal(reg.sesion_id, null);
  r = await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'ia_probar', mensajes: [{ rol: 'cliente', texto: 'hola' }, { rol: 'asistente', texto: 'hola' }] } });
  assert.equal(r.c, 400);
  r = await llamarAdmin(sql, iaFalsa(() => new Error('Gemini HTTP 500')), 1, { cuerpo: { accion: 'ia_probar', mensajes: [{ rol: 'cliente', texto: 'hola' }] } });
  assert.equal(r.c, 502); assert.match(r.o.error, /Gemini HTTP 500/);
  r = await llamarAdmin(sql, iaFalsa(() => respuestaOk(), { disponible: false }), 1, { cuerpo: { accion: 'ia_probar', mensajes: [{ rol: 'cliente', texto: 'hola' }] } });
  assert.equal(r.c, 400); assert.match(r.o.error, /GEMINI_API_KEY/);
  const antes = ia.llamadas.length;
  r = await llamarAdmin(sql, ia, 1, { cuerpo: { accion: 'ia_probar', mensajes: [{ rol: 'cliente', texto: 'hola' }], ahora: '2026-12-06T15:00:00Z' } });
  assert.ok(ia.llamadas.length === antes + 1 && /vuelve el lunes|vuelve mañana/.test(ia.llamadas[antes].system), 'se puede simular un domingo');
});

test('métricas: respuestas de la IA, escaladas, descartadas, errores y chats resueltos solo con IA', async () => {
  const { sql } = await crearBase(); let n = 0;
  const ia = iaFalsa(() => { n++; if (n === 3) return new Error('boom'); return n === 2 ? { texto: 'Cuesta $99.999', confianza: 'alta', escalar: false } : respuestaOk(); }); await encender(sql);
  const a = await iniciar(sql, ia, { email: 'a@correo.cl' }); await enviar(sql, ia, a, 'hola, batería asus');          // responde (1)
  const b = await iniciar(sql, ia, { email: 'b@correo.cl' }); await enviar(sql, ia, b, 'cuánto sale?');               // descartada (2): cierra con lead
  const c = await iniciar(sql, ia); await enviar(sql, ia, c, 'una pantalla');                                          // error (3) -> flujo guiado
  await sql.query(`UPDATE ch_sesiones SET ultimo_visitante_en = now() - interval '15 minutes' WHERE token = $1`, [a]); await C.cerrarInactivas(sql, { forzar: true });
  const r = await llamarAdmin(sql, ia, 1, { metodo: 'GET', q: { metricas: '1' } });
  const m = r.o.ia;
  assert.equal(m.respuestas, 2); assert.equal(m.respondidas, 1); assert.equal(m.escaladas, 1); assert.equal(m.descartadas, 1); assert.equal(m.errores, 1);
  assert.equal(m.tokens_entrada, 240); assert.equal(m.chats_con_ia, 2); assert.ok(m.chats_solo_ia >= 1);
});
