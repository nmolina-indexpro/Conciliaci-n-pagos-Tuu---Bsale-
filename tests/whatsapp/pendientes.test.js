// «Pendientes (beta)»: qué conversaciones necesitan a una persona y qué se le sugiere al equipo (lib/whatsapp-pendientes.js).
// Postgres real en memoria (PGlite). Ejecutar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios, asegurarTablaWhatsapp, asegurarTablaWhatsappBot } from '../../lib/db.js';
import {
  asegurarTablaPendientes, consultarPendientes, marcarPendiente, evaluarPendiente, estadoVentana, preguntaDeDato, armarSugerencias,
  armarPromptSugerencias, validarSugerenciasIA, ordenarItems, resumenPendientes, ESPERA_CLIENTE_MIN, ESPERA_PREGUNTA_MIN,
} from '../../lib/whatsapp-pendientes.js';

const MIN = 60000, H = 3600000;
const AHORA = Date.parse('2026-12-19T19:00:00-03:00'); // sábado 19:00, con la tienda cerrada desde las 14:00

// ---------- reglas puras ----------
const base = { ultDir: 'out', ultOrigen: 'bot', ultT: AHORA - 2 * H, ultClienteT: AHORA - 2 * H - MIN, botParticipo: true, escalada: false, cerrada: false, archivada: false, vendida: false, marcadaEn: null };

test('entra cuando el asistente preguntó y el cliente no contestó (pasada la espera)', () => {
  assert.deepEqual(evaluarPendiente(base, AHORA), { categoria: 'sin_contestar', minutos: 120 });
  // todavía puede estar leyendo
  assert.equal(evaluarPendiente({ ...base, ultT: AHORA - (ESPERA_PREGUNTA_MIN - 5) * MIN }, AHORA), null);
});

test('cliente_espera: el último mensaje es del cliente y nadie respondió (pasados unos minutos)', () => {
  assert.equal(evaluarPendiente({ ...base, ultDir: 'in', ultOrigen: null, ultT: AHORA - 30 * MIN }, AHORA).categoria, 'cliente_espera');
  assert.equal(evaluarPendiente({ ...base, ultDir: 'in', ultOrigen: null, ultT: AHORA - (ESPERA_CLIENTE_MIN - 2) * MIN }, AHORA), null);
  // aunque el asistente nunca haya participado
  assert.equal(evaluarPendiente({ ...base, botParticipo: false, ultDir: 'in', ultT: AHORA - 30 * MIN }, AHORA).categoria, 'cliente_espera');
});

test('escalada: el asistente pidió una persona (sin esperar) y solo si el último mensaje es suyo', () => {
  assert.equal(evaluarPendiente({ ...base, escalada: true, ultT: AHORA - 5 * MIN }, AHORA).categoria, 'escalada');
});

test('no entra si una persona ya respondió, si está cerrada, archivada, vendida o ya revisada', () => {
  assert.equal(evaluarPendiente({ ...base, ultOrigen: 'api' }, AHORA), null);       // respondió el equipo desde el ERP
  assert.equal(evaluarPendiente({ ...base, ultOrigen: 'app' }, AHORA), null);       // respondió el equipo desde el celular
  assert.equal(evaluarPendiente({ ...base, cerrada: true }, AHORA), null);
  assert.equal(evaluarPendiente({ ...base, archivada: true }, AHORA), null);
  assert.equal(evaluarPendiente({ ...base, vendida: true }, AHORA), null);
  assert.equal(evaluarPendiente({ ...base, marcadaEn: AHORA - H }, AHORA), null);   // marcada después del último mensaje
  assert.equal(evaluarPendiente({ ...base, marcadaEn: AHORA - 3 * H }, AHORA).categoria, 'sin_contestar'); // hubo un mensaje más nuevo que la marca
  assert.equal(evaluarPendiente({ ...base, botParticipo: false }, AHORA), null);    // último nuestro sin el asistente: no es de esta lista
});

test('la ventana de 24 h se mide desde el último mensaje del cliente', () => {
  assert.equal(estadoVentana(AHORA - 23 * H, AHORA).abierta, true);
  assert.equal(estadoVentana(AHORA - 25 * H, AHORA).abierta, false);
  assert.equal(estadoVentana(null, AHORA).abierta, false);
  assert.equal(estadoVentana(AHORA - 22 * H, AHORA).minutosRestantes, 120);
});

test('cada dato que falta se transforma en una pregunta concreta', () => {
  assert.match(preguntaDeDato('modelo exacto'), /modelo exacto/);
  assert.match(preguntaDeDato('para cuándo lo necesita'), /Para cuándo/);
  assert.match(preguntaDeDato('retiro o despacho'), /retiro en tienda o despacho/);
  assert.match(preguntaDeDato('voltaje y amperaje'), /foto de la etiqueta de tu cargador/);
  assert.equal(preguntaDeDato('algo raro'), null);
});

test('sugerencias: sin presentarse como asistente, sin precios ni enlaces, y con la ventana cerrada solo se puede copiar', () => {
  const s = armarSugerencias({ categoria: 'sin_contestar', nombre: 'Nathalia Tebre', producto: 'pantalla', marca: 'HP', modelo: '15-dw', datosFaltantes: ['modelo exacto'], ventanaAbierta: true, ofrecioDisponible: true });
  const claves = s.map(x => x.clave);
  assert.deepEqual(claves, ['recordar_pregunta', 'seguimiento_oferta', 'ofrecer_tienda', 'cierre_amable', 'sugerir_ia']);
  for (const o of s.filter(x => x.mensaje)) {
    assert.match(o.mensaje, /^Hola Nathalia, somos del equipo de IndexStore\./);
    assert.ok(!/asistente|\$|https?:/i.test(o.mensaje), o.mensaje);
    assert.equal(o.accion, 'enviar');
  }
  assert.match(s[0].mensaje, /modelo exacto/);
  const cerrada = armarSugerencias({ categoria: 'sin_contestar', nombre: '', producto: '', datosFaltantes: [], ventanaAbierta: false });
  assert.ok(cerrada.filter(x => x.mensaje).every(x => x.accion === 'copiar'));
  assert.match(cerrada[0].mensaje, /^Hola, somos del equipo de IndexStore\./);
});

test('sugerencias de cliente_espera: borrador del asistente si ya existe, o pedirlo', () => {
  const con = armarSugerencias({ categoria: 'cliente_espera', nombre: 'Ana', ventanaAbierta: true, borradorListo: true });
  assert.equal(con[0].clave, 'usar_borrador');
  const sin = armarSugerencias({ categoria: 'escalada', nombre: 'Ana', ventanaAbierta: true, resumen: 'Quiere cotizar 10 baterías' });
  assert.equal(sin[0].clave, 'preparar_borrador');
  assert.match(sin.find(x => x.clave === 'abrir_chat').explicacion, /Quiere cotizar 10 baterías/);
});

test('sugerencias con IA: se descartan enlaces, precios, códigos internos y auto-presentaciones; máximo 3', () => {
  const buenos = [1, 2, 3, 4].map(n => ({ titulo: `Opción ${n}`, mensaje: `Hola, somos del equipo de IndexStore. ¿Pudiste revisar lo que hablamos? (${n})` }));
  const r = validarSugerenciasIA({ opciones: [
    { titulo: 'Con enlace', mensaje: 'Hola, mira esto https://www.indexstore.cl/products/x y dime' },
    { titulo: 'Con precio', mensaje: 'Hola, la pantalla cuesta $45.000 hoy mismo, ¿la llevas?' },
    { titulo: 'Se presenta', mensaje: 'Hola, soy el asistente de IndexStore, ¿sigues interesado?' },
    { titulo: 'Con ref', mensaje: 'Hola, tu consulta (ref ABC123) sigue pendiente, ¿avanzamos?' },
    { titulo: 'Corto', mensaje: 'Hola' },
    ...buenos,
  ] });
  assert.equal(r.length, 3);
  assert.ok(r.every(o => o.accion === 'enviar' && /^ia_\d$/.test(o.clave)));
  assert.deepEqual(validarSugerenciasIA({}), []);
  assert.deepEqual(validarSugerenciasIA({ opciones: 'x' }), []);
});

test('el prompt de sugerencias no filtra el código de referencia y prohíbe presentarse como asistente', () => {
  const { sistema, usuario } = armarPromptSugerencias({
    mensajes: [{ direccion: 'in', origen: null, texto: 'Necesito una batería (ref ZBXPKV)' }, { direccion: 'out', origen: 'bot', texto: '¿Me confirmas el modelo?' }],
    producto: 'batería', datosFaltantes: ['modelo exacto'], categoria: 'sin_contestar',
  });
  assert.ok(!/ZBXPKV/.test(usuario));
  assert.match(usuario, /Cliente: Necesito una batería/);
  assert.match(sistema, /NUNCA te presentes como asistente/);
});

test('orden y resumen: primero lo que espera respuesta y a quien se le cierra antes la ventana', () => {
  const mk = (categoria, restan, fuera = false) => ({ categoria, minutosSinNovedad: 100, escribioFueraDeHorario: fuera, ventana: restan == null ? { abierta: false, expiraEn: null, minutosRestantes: 0 } : { abierta: true, expiraEn: new Date(AHORA + restan * MIN).toISOString(), minutosRestantes: restan } });
  const lista = [mk('sin_contestar', 60), mk('cliente_espera', 600), mk('cliente_espera', 120, true), mk('escalada', 30), mk('cliente_espera', null)];
  const o = ordenarItems(lista);
  assert.deepEqual(o.map(i => [i.categoria, i.ventana.minutosRestantes]), [['cliente_espera', 120], ['cliente_espera', 600], ['cliente_espera', 0], ['escalada', 30], ['sin_contestar', 60]]);
  const r = resumenPendientes(lista);
  assert.deepEqual([r.total, r.fueraDeHorario, r.ventanaCerrada, r.ventanaPorCerrar], [5, 1, 1, 3]); // por cerrar = ventana abierta con 3 h o menos (120, 60 y 30 min)
  assert.deepEqual(r.porCategoria, { cliente_espera: 3, escalada: 1, sin_contestar: 1 });
});

// ---------- contra la base ----------
async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql); await asegurarTablaWhatsapp(sql); await asegurarTablaWhatsappBot(sql); await asegurarTablaPendientes(sql);
  return { sql };
}
let tel = 56922000000;
const t = (minAtras) => new Date(AHORA - minAtras * MIN).toISOString();
// mensajes: [{ dir, origen, texto, atras (minutos antes de AHORA) }]
async function conversacion(sql, { demo = false, telefono = null, nombre = 'Cliente', mensajes, estado = null, producto = null, solicitud = null } = {}) {
  const tf = telefono || String(++tel);
  const { rows: [ct] } = await sql.query(`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, nombre, es_demo) VALUES ($1, $1, $2, $3) RETURNING id`, [tf, nombre, demo]);
  const { rows: [c] } = await sql.query(`INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, cantidad_mensajes, producto, solicitud_bot) VALUES ($1, $2::timestamptz, $3, $4, $5::jsonb) RETURNING id`,
    [ct.id, t(Math.max(...mensajes.map(m => m.atras))), mensajes.length, producto, solicitud ? JSON.stringify(solicitud) : null]);
  if (estado) await sql.query(`UPDATE whatsapp_conversaciones SET estado = $2 WHERE id = $1`, [c.id, estado]);
  for (const [i, m] of mensajes.entries()) {
    await sql.query(`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, origen, contenido_texto) VALUES ($1, $2, $3::timestamptz, $4, $5, $6)`,
      [c.id, `p${c.id}-${i}`, t(m.atras), m.dir, m.origen || null, m.texto || 'x']);
  }
  return c.id;
}
const IN = (atras, texto) => ({ dir: 'in', atras, texto });
const BOT = (atras, texto) => ({ dir: 'out', origen: 'bot', atras, texto });
const EQUIPO = (atras, texto) => ({ dir: 'out', origen: 'api', atras, texto });

test('consulta: arma la lista con categorías, ventana, momento y sugerencias, y deja fuera lo que no corresponde', async () => {
  const { sql } = await crearBase();
  const sinContestar = await conversacion(sql, { nombre: 'Marta Soto', producto: 'pantalla', solicitud: { datos_faltantes: ['modelo exacto'] }, mensajes: [IN(300, 'Hola, busco una pantalla'), BOT(240, '¿Me confirmas el modelo exacto de tu notebook?')] });
  const clienteEspera = await conversacion(sql, { mensajes: [IN(400, 'Hola'), BOT(390, 'Hola, somos del equipo de IndexStore. ¿Qué buscas?'), IN(60, 'Una batería HP (ref ABC123)')] });
  const escalada = await conversacion(sql, { mensajes: [IN(200, 'Quiero comprar 10 cargadores para mi empresa'), BOT(190, 'Un ejecutivo te contactará')] });
  await sql.query(`INSERT INTO whatsapp_bot_borradores (conversacion_id, texto, confianza, escalar, motivo_escalamiento, resumen, estado, creado_en) VALUES ($1, 'x', 'alta', true, 'Venta a empresa', 'Quiere 10 cargadores', 'enviado_automatico', $2::timestamptz)`, [escalada, t(190)]);
  // fuera de la lista
  await conversacion(sql, { mensajes: [IN(300, 'Hola'), BOT(290, 'Hola'), EQUIPO(100, 'Te escribo yo')] });                    // ya respondió una persona
  await conversacion(sql, { mensajes: [IN(300, 'Hola'), BOT(295, 'Hola')], estado: 'cerrada' });                               // cerrada
  await conversacion(sql, { demo: true, mensajes: [IN(300, 'prueba'), BOT(290, 'ok')] });                                      // demo
  await conversacion(sql, { telefono: '56987654321', mensajes: [IN(300, 'prueba bot'), BOT(290, 'ok')] });                     // lista de prueba del bot
  await conversacion(sql, { mensajes: [IN(5000, 'viejo'), BOT(4990, 'ok')] });                                                 // sin movimiento hace días
  await conversacion(sql, { mensajes: [IN(300, 'Hola'), BOT(10, 'Hola')] });                                                   // el asistente acaba de escribir

  const r = await consultarPendientes(sql, { ahora: AHORA, numerosPrueba: ['+56 9 8765 4321'] });
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items.map(i => i.conversacionId), [clienteEspera, escalada, sinContestar]);
  const [ce, es, sc] = r.items;
  assert.equal(ce.categoria, 'cliente_espera');
  assert.ok(!/ABC123/.test(ce.ultimoMensaje.texto), 'el código de referencia no se muestra');
  assert.equal(es.categoria, 'escalada');
  assert.equal(es.motivoEscalamiento, 'Venta a empresa');
  assert.match(es.resumen, /10 cargadores/);
  assert.equal(sc.categoria, 'sin_contestar');
  assert.equal(sc.nombre, 'Marta Soto');
  assert.equal(sc.ventana.abierta, true);
  assert.equal(sc.escribioFueraDeHorario, true, 'el cliente escribió el sábado a las 14:00 o después... con la tienda cerrada');
  assert.match(sc.momento, /^sábado \d\d:\d\d$/);
  assert.ok(sc.sugerencias.some(x => x.clave === 'recordar_pregunta' && /modelo exacto/.test(x.mensaje)));
  assert.deepEqual([r.resumen.total, r.resumen.porCategoria.cliente_espera, r.resumen.porCategoria.escalada, r.resumen.porCategoria.sin_contestar], [3, 1, 1, 1]);

  // marcar como hecho la saca de la lista; si el cliente vuelve a escribir, reaparece
  assert.deepEqual(await marcarPendiente(sql, sinContestar, 'hecho', { usuario: 'David', nota: 'lo llamé por teléfono' }), { ok: true });
  assert.equal((await consultarPendientes(sql, { ahora: AHORA, numerosPrueba: [] })).items.some(i => i.conversacionId === sinContestar), false);
  await sql.query(`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, contenido_texto) VALUES ($1, 'nuevo', $2::timestamptz, 'in', 'Volví')`, [sinContestar, t(-1)]);
  await sql.query(`UPDATE whatsapp_pendientes SET creado_en = $2::timestamptz WHERE conversacion_id = $1`, [sinContestar, t(30)]);
  const despues = await consultarPendientes(sql, { ahora: AHORA + 20 * MIN, numerosPrueba: [] });
  assert.equal(despues.items.find(i => i.conversacionId === sinContestar)?.categoria, 'cliente_espera');

  assert.equal((await marcarPendiente(sql, 99999, 'hecho')).estado, 404);
  assert.equal((await marcarPendiente(sql, sinContestar, 'otro')).estado, 400);
});

test('consulta: una conversación con la ventana cerrada se lista pero solo se puede copiar el mensaje', async () => {
  const { sql } = await crearBase();
  // el cliente escribió hace 30 h; sigue dentro de los 3 días de la lista
  await conversacion(sql, { nombre: 'Luis', mensajes: [IN(1800, 'Hola, precio de batería'), BOT(1790, '¿Qué modelo es tu notebook?')] });
  const r = await consultarPendientes(sql, { ahora: AHORA, numerosPrueba: [] });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].ventana.abierta, false);
  assert.ok(r.items[0].sugerencias.filter(s => s.mensaje).every(s => s.accion === 'copiar'));
  assert.equal(r.resumen.ventanaCerrada, 1);
});
