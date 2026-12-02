// Chat en vivo: consulta de pedidos de la tienda (lib/chat-pedidos.js) y su uso por el asistente con IA (lib/chat.js + lib/chat-ia.js).
// Shopify y el modelo se simulan; Postgres es real en memoria (PGlite). Lo que se prueba es lo que decide el ERP: a quién se le entrega un pedido, qué ve la IA y qué se muestra al cliente.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import { armarRespuestaPedido } from '../../lib/whatsapp-pedidos.js';
import * as P from '../../lib/chat-pedidos.js';
import * as C from '../../lib/chat.js';
import * as IA from '../../lib/chat-ia.js';

// ---------------------------------------------------------------- Shopify simulado
const PEDIDO = {
  id: 'gid://shopify/Order/1', name: '#12345', cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED',
  email: 'Marta.Diaz@Correo.cl', phone: '+56 9 8765 4321', shippingAddress: { phone: null }, billingAddress: { phone: '+56911112222' },
  fulfillments: [{ status: 'SUCCESS', displayStatus: 'EN CAMINO', deliveredAt: null, trackingInfo: [{ company: 'Starken', number: 'STK123456789', url: 'https://www.starken.cl/seguimiento?codigo=STK123456789' }] }],
};
function gqlFalso(pedidos = { '12345': PEDIDO }, etiquetas = {}) {
  const llamadas = [];
  const gql = async (query, { q }) => {
    llamadas.push(q);
    const m = q.match(/^name:(\d+)$/); if (m) return { data: { orders: { nodes: pedidos[m[1]] ? [pedidos[m[1]]] : [] } } };
    const t = q.match(/tag:BO-(\d+)/); return { data: { orders: { nodes: t && etiquetas[t[1]] ? [etiquetas[t[1]]] : [] } } };
  };
  gql.llamadas = llamadas; return gql;
}
const sinContacto = { emails: [], telefonos: [] };

// ---------------------------------------------------------------- puras
test('la identidad sale de la ficha del visitante y de lo que escribió, no de la IA', () => {
  const id = P.identidadDeConversacion({ email: 'Ana@Correo.cl', telefono: '+56 9 1111 2222', mensajesVisitante: ['hola', 'compré con marta.diaz@correo.cl', 'o con el +56 9 8765 4321', 'no es un correo: x@'] });
  assert.deepEqual(id.emails.sort(), ['ana@correo.cl', 'marta.diaz@correo.cl']);
  assert.deepEqual(id.telefonos.sort(), ['911112222', '987654321']);
  assert.equal(P.hayIdentidad(sinContacto), false); assert.equal(P.hayIdentidad(null), false); assert.equal(P.hayIdentidad(id), true);
});

test('un pedido es de quien escribe si calza el correo o un teléfono del pedido (sin importar mayúsculas ni formato)', () => {
  assert.equal(P.pedidoEsDeQuienEscribe(PEDIDO, { emails: ['marta.diaz@correo.cl'], telefonos: [] }), true);
  assert.equal(P.pedidoEsDeQuienEscribe(PEDIDO, { emails: [], telefonos: ['987654321'] }), true);
  assert.equal(P.pedidoEsDeQuienEscribe(PEDIDO, { emails: [], telefonos: ['911112222'] }), true, 'también el teléfono de la facturación');
  assert.equal(P.pedidoEsDeQuienEscribe(PEDIDO, { emails: ['otra@correo.cl'], telefonos: ['900000000'] }), false);
  assert.equal(P.pedidoEsDeQuienEscribe(PEDIDO, sinContacto), false);
  assert.equal(P.pedidoEsDeQuienEscribe(null, { emails: ['marta.diaz@correo.cl'], telefonos: [] }), false);
  assert.equal(P.pedidoEsDeQuienEscribe({ ...PEDIDO, email: null, phone: null, billingAddress: {} }, { emails: ['x@y.cl'], telefonos: ['987654321'] }), false, 'un pedido sin datos de contacto no se entrega a nadie');
});

test('con el correo o teléfono de la compra entrega courier, seguimiento y enlace, y NADA personal', async () => {
  const gql = gqlFalso();
  for (const id of [{ emails: ['marta.diaz@correo.cl'], telefonos: [] }, { emails: [], telefonos: ['987654321'] }]) {
    const r = await P.consultarPedidoParaVisitante(gql, '#12345', id);
    assert.equal(r.verificado, true); assert.equal(r.numero_pedido, '12345'); assert.equal(r.tiene_seguimiento, true);
    assert.deepEqual(r.envios[0], { courier: 'Starken', numero_seguimiento: 'STK123456789', enlace: 'https://www.starken.cl/seguimiento?codigo=STK123456789', estado: 'EN CAMINO', entregado: false });
    assert.match(r.instruccion, /TAL COMO VIENEN/);
    const texto = JSON.stringify(r).toLowerCase();
    for (const secreto of ['marta', 'correo.cl', '8765', '1111', '#12345']) assert.ok(!texto.includes(secreto), `no debe filtrar «${secreto}»`);
  }
});

test('sin correo ni teléfono NO se consulta Shopify y se le pide validar el pedido', async () => {
  const gql = gqlFalso();
  const r = await P.consultarPedidoParaVisitante(gql, '12345', sinContacto);
  assert.equal(gql.llamadas.length, 0); assert.equal(r.verificado, false); assert.equal(r.falta_identidad, true); assert.match(r.instruccion, /correo o el WhatsApp con el que hizo la compra/);
  assert.equal(r.envios, undefined);
});

test('un pedido que no existe y uno que no es de la persona se responden IGUAL (no se confirma ni se descarta nada)', async () => {
  const gql = gqlFalso(); const id = { emails: ['intruso@correo.cl'], telefonos: ['900000000'] };
  const ajeno = await P.consultarPedidoParaVisitante(gql, '12345', id);
  const inexistente = await P.consultarPedidoParaVisitante(gql, '99999', id);
  assert.deepEqual({ ...ajeno, numero_pedido: null }, { ...inexistente, numero_pedido: null });
  assert.equal(ajeno.verificado, false); assert.match(ajeno.instruccion, /NO des ningún dato del pedido ni confirmes si existe/); assert.equal(ajeno.envios, undefined); assert.equal(ajeno.tiene_seguimiento, undefined);
});

test('número inválido, etiquetas de boleta/factura y pedido cancelado', async () => {
  const gql = gqlFalso({}, { '777': { ...PEDIDO, name: '#50000' } });
  assert.match((await P.consultarPedidoParaVisitante(gql, 'abc', { emails: ['x@y.cl'], telefonos: [] })).instruccion, /número de pedido no es válido/);
  const porEtiqueta = await P.consultarPedidoParaVisitante(gql, '777', { emails: ['marta.diaz@correo.cl'], telefonos: [] });
  assert.equal(porEtiqueta.verificado, true); assert.equal(gql.llamadas.length, 2, 'primero por nombre y luego por etiqueta BO-/FA-/NV-'); assert.match(gql.llamadas[1], /tag:BO-777 OR tag:FA-777 OR tag:NV-777/);
  const cancelado = await P.consultarPedidoParaVisitante(gqlFalso({ '12345': { ...PEDIDO, cancelledAt: '2026-11-01T00:00:00Z' } }), '12345', { emails: ['marta.diaz@correo.cl'], telefonos: [] });
  assert.equal(cancelado.cancelado, true); assert.match(cancelado.instruccion, /figura cancelado/);
});

test('el resumen para la revisión trae los enlaces y números de seguimiento y una auditoría sin datos personales', () => {
  const r = P.resumenPedidosChat([{ numero_pedido: '12345', verificado: true, tiene_seguimiento: true, envios: [{ numero_seguimiento: 'STK123456789', enlace: 'https://www.starken.cl/x' }] }, { numero_pedido: '777', verificado: false, falta_identidad: true }]);
  assert.deepEqual(r.urlsExtra, ['https://www.starken.cl/x']); assert.deepEqual(r.seguimientos.sort(), ['12345', '777', 'STK123456789']);
  assert.deepEqual(r.auditoria, [{ numero: '12345', verificado: true, seguimiento: true, falta_identidad: false }, { numero: '777', verificado: false, seguimiento: false, falta_identidad: true }]);
});

test('el bot de WhatsApp sigue verificando por el teléfono del WhatsApp (misma salida que antes de compartir la parte final)', () => {
  const ok = armarRespuestaPedido(PEDIDO, '+56987654321', '12345');
  assert.equal(ok.verificado, true); assert.equal(ok.envios[0].numero_seguimiento, 'STK123456789');
  assert.equal(armarRespuestaPedido(PEDIDO, '+56900000000', '12345').verificado, false);
  assert.equal(armarRespuestaPedido(null, '+56987654321', '12345').verificado, false);
});

test('el prompt del chat explica la validación y ya no dice que la herramienta no existe', () => {
  const s = IA.construirSystemChat({ conocimiento: 'x', ahora: new Date('2026-12-02T15:00:00Z') });
  assert.match(s, /tienes la herramienta buscar_pedido/); assert.match(s, /NÚMERO de pedido y el CORREO o el WhatsApp con el que compró/); assert.match(s, /Nunca confirmes ni descartes que un pedido existe/);
  assert.doesNotMatch(s, /NO tienes la herramienta buscar_pedido/);
});

// ---------------------------------------------------------------- con base de datos y modelo simulado
async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await sql.query(`INSERT INTO usuarios (nombre, email, password_hash, rol, activo) VALUES ('Lesly Prueba', 'agente1@prueba.cl', 'x', 'usuario', true)`);
  await C.asegurarTablasChat(sql);
  await C.guardarAjustesIA(sql, { activa: true }, 'Prueba');
  return { sql };
}
// Modelo simulado: simula lo que hace correrIABot con la herramienta de pedidos usando un Shopify simulado y la MISMA función que usa el ERP para verificar.
function iaConPedidos({ gql = gqlFalso(), numeroAConsultar = '12345', texto }) {
  const f = { llamadas: [], disponible: () => true, modelo: () => 'gemini-simulado', ejemplos: async () => [],
    leerConfig: async () => ({ conocimiento: 'Garantía legal: 6 meses.', tono: '', reglasExtra: '' }),
    correr: async (args) => {
      f.llamadas.push(args);
      const pedidosVistos = [];
      if (numeroAConsultar && args.maxPedidos > 0) { const out = await P.consultarPedidoParaVisitante(gql, numeroAConsultar, args.identidad); pedidosVistos.push({ ...out, numero_pedido: out.numero_pedido || numeroAConsultar }); }
      const verificado = pedidosVistos[0]?.verificado;
      const e = pedidosVistos[0]?.envios?.[0];
      const t = typeof texto === 'function' ? texto({ verificado, e }) : texto || (verificado && e ? `Tu pedido va con ${e.courier}. Número de seguimiento: ${e.numero_seguimiento}\n${e.enlace}` : 'No pude validar el pedido. Revisaremos internamente tu caso y te responderemos en unos minutos, en horario hábil.');
      return { propuesta: { texto: t, confianza: 'alta', escalar: numeroAConsultar ? !verificado : false, motivo_escalamiento: verificado ? '' : 'Pedido sin validar', etapa: 'posventa', solicitud: { pedido: numeroAConsultar } }, productosVistos: [], pedidosVistos, tokensIn: 100, tokensOut: 20 };
    } };
  return f;
}
let ipN = 0;
function publico(sql, ia, accion, cuerpo = {}) {
  const req = { method: 'POST', query: {}, body: { accion, ...cuerpo }, headers: { origin: 'https://www.indexstore.cl', 'x-forwarded-for': `10.6.${++ipN}.1`, 'user-agent': 'Mozilla/5.0' } };
  return new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } }; C.manejarChatPublico(req, res, { getSql: async () => sql, ia }); });
}
const iniciar = async (sql, ia, extra = {}) => (await publico(sql, ia, 'iniciar', { nombre: 'Marta Díaz', t: 5000, ...extra })).o.token;
const enviar = (sql, ia, t, texto) => publico(sql, ia, 'enviar', { token: t, texto, desde: 0 });
const ultimoBot = (r) => [...r.o.mensajes].reverse().find((m) => m.autor === 'bot');

test('el cliente da el pedido y el correo de la compra: recibe courier, seguimiento y enlace, y la revisión no los marca', async () => {
  const { sql } = await crearBase(); const ia = iaConPedidos({});
  const t = await iniciar(sql, ia);
  const r = await enviar(sql, ia, t, 'Mi pedido 12345 no llega, compré con marta.diaz@correo.cl');
  assert.deepEqual(ia.llamadas[0].identidad.emails, ['marta.diaz@correo.cl']);
  assert.equal(r.o.estado, 'bot'); assert.equal(r.o.paso, 'ia');
  const m = ultimoBot(r); assert.match(m.texto, /Starken/); assert.match(m.texto, /STK123456789/); assert.match(m.texto, /starken\.cl/);
  const { rows: [reg] } = await sql.query(`SELECT decision, alertas, pedidos FROM ch_ia_registro`);
  assert.equal(reg.decision, 'responder'); assert.deepEqual(reg.alertas, []);
  assert.deepEqual(reg.pedidos, [{ numero: '12345', verificado: true, seguimiento: true, falta_identidad: false }]);
  const { rows: [s] } = await sql.query(`SELECT email, pedidos_consultados FROM ch_sesiones WHERE token = $1`, [t]);
  assert.equal(s.email, 'marta.diaz@correo.cl', 'el correo escrito queda en la ficha para el lead'); assert.equal(s.pedidos_consultados, 1);
});

test('con el correo del formulario del chat también se verifica', async () => {
  const { sql } = await crearBase(); const ia = iaConPedidos({});
  const t = await iniciar(sql, ia, { email: 'MARTA.DIAZ@correo.cl' });
  const r = await enviar(sql, ia, t, 'dónde está mi pedido 12345?');
  assert.match(ultimoBot(r).texto, /STK123456789/);
});

test('si solo dio el número, la herramienta no consulta Shopify y no cuenta para el tope; después de dar el correo sí', async () => {
  const { sql } = await crearBase(); const gql = gqlFalso(); let vuelta = 0;
  const ia = iaConPedidos({ gql, texto: ({ verificado, e }) => (++vuelta === 1 ? '¿Con qué correo o WhatsApp hiciste la compra?' : `Seguimiento: ${e.numero_seguimiento}\n${e.enlace}`) });
  ia.correr = ((orig) => async (args) => { const r = await orig(args); if (vuelta === 1) r.propuesta.escalar = false; return r; })(ia.correr);
  const t = await iniciar(sql, ia);
  let r = await enviar(sql, ia, t, 'mi pedido es el 12345');
  assert.equal(gql.llamadas.length, 0); assert.equal(ultimoBot(r).texto, '¿Con qué correo o WhatsApp hiciste la compra?'); assert.equal(r.o.estado, 'bot');
  assert.equal((await sql.query(`SELECT pedidos_consultados FROM ch_sesiones WHERE token = $1`, [t])).rows[0].pedidos_consultados, 0);
  const { rows: [reg1] } = await sql.query(`SELECT pedidos FROM ch_ia_registro ORDER BY id LIMIT 1`); assert.equal(reg1.pedidos[0].falta_identidad, true);
  r = await enviar(sql, ia, t, 'con el +56 9 8765 4321');
  assert.equal(gql.llamadas.length, 1); assert.match(ultimoBot(r).texto, /STK123456789/);
  assert.equal((await sql.query(`SELECT pedidos_consultados FROM ch_sesiones WHERE token = $1`, [t])).rows[0].pedidos_consultados, 1);
});

test('con datos que no calzan, no se entrega nada, no se confirma que el pedido existe y pasa a una persona', async () => {
  const { sql } = await crearBase(); await C.cambiarEstadoAgente(sql, 1, 'disponible'); const ia = iaConPedidos({});
  const t = await iniciar(sql, ia);
  const r = await enviar(sql, ia, t, 'pedido 12345, mi correo es intruso@correo.cl');
  assert.equal(r.o.estado, 'cola'); const texto = JSON.stringify(r.o.mensajes);
  assert.doesNotMatch(texto, /Starken|STK123456789|starken/); assert.match(ultimoBot(r).texto, /Revisaremos internamente/i);
  assert.deepEqual((await sql.query(`SELECT pedidos FROM ch_ia_registro`)).rows[0].pedidos, [{ numero: '12345', verificado: false, seguimiento: false, falta_identidad: false }]);
});

test('un número de seguimiento o enlace que la herramienta NO entregó se descarta (la IA no puede inventarlos)', async () => {
  const { sql } = await crearBase(); await C.cambiarEstadoAgente(sql, 1, 'disponible');
  const ia = iaConPedidos({ texto: () => 'Tu pedido va con Starken, seguimiento STK999999999\nhttps://www.starken.cl/seguimiento?codigo=STK999999999' });
  const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
  const r = await enviar(sql, ia, t, 'pedido 12345');
  assert.doesNotMatch(JSON.stringify(r.o.mensajes), /STK999999999/); assert.equal(ultimoBot(r).texto, IA.MENSAJE_REVISION);
  const { rows: [reg] } = await sql.query(`SELECT decision, alertas FROM ch_ia_registro`); assert.equal(reg.decision, 'escalar_sin_mostrar'); assert.ok(reg.alertas.some((a) => /Número no verificado|Enlace no verificado/.test(a)));
});

test('tope de consultas de pedidos por conversación', async () => {
  const { sql } = await crearBase(); const ia = iaConPedidos({});
  const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
  await sql.query(`UPDATE ch_sesiones SET pedidos_consultados = 3 WHERE token = $1`, [t]);
  await enviar(sql, ia, t, 'pedido 12345'); assert.equal(ia.llamadas[0].maxPedidos, 1, 'quedaba 1 consulta');
  assert.equal((await sql.query(`SELECT pedidos_consultados FROM ch_sesiones WHERE token = $1`, [t])).rows[0].pedidos_consultados, 4);
  await enviar(sql, ia, t, 'y el pedido 12345 otra vez'); assert.equal(ia.llamadas[1].maxPedidos, 0, 'ya no quedan');
  assert.equal(ia.llamadas[1].identidad.emails[0], 'marta.diaz@correo.cl');
  assert.equal((await sql.query(`SELECT pedidos_consultados FROM ch_sesiones WHERE token = $1`, [t])).rows[0].pedidos_consultados, 4, 'sin consultas no suma');
});

test('probador: el correo o teléfono del cliente simulado permite probar pedidos de verdad', async () => {
  const { sql } = await crearBase(); const ia = iaConPedidos({});
  const admin = (cuerpo) => new Promise((resolve) => { const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } };
    C.manejarChatAdmin({ method: 'POST', query: { recurso: 'chat' }, body: cuerpo, headers: {} }, res, { uid: 1, rol: 'usuario', email: 'agente1@prueba.cl', nombre: 'Lesly Prueba' }, async () => sql, ia); });
  const mensajes = [{ rol: 'cliente', texto: 'mi pedido 12345 no llega' }];
  let r = await admin({ accion: 'ia_probar', mensajes, correo: 'marta.diaz@correo.cl' });
  assert.equal(r.c, 200); assert.match(r.o.mostrado, /STK123456789/); assert.deepEqual(r.o.pedidos, [{ numero: '12345', verificado: true, seguimiento: true, falta_identidad: false }]);
  r = await admin({ accion: 'ia_probar', mensajes, telefono: '+56 9 8765 4321' }); assert.match(r.o.mostrado, /STK123456789/);
  r = await admin({ accion: 'ia_probar', mensajes }); assert.equal(r.o.pedidos[0].falta_identidad, true); assert.doesNotMatch(r.o.mostrado, /STK123456789/);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM ch_sesiones`)).rows[0].n, 0, 'el probador no crea chats');
});

// ---------------------------------------------------------------- flujo determinista del estado de un pedido (no depende del modelo)
test('detecta el número de pedido escrito por el cliente y no confunde teléfonos ni modelos', () => {
  const caso = (t, esperado, op) => assert.equal(P.detectarNumeroPedido(t, op), esperado, t);
  caso('quiero saber si ya enviaron mi pedido número #10290', '10290'); caso('pedido 10290', '10290'); caso('mi orden n° 10290', '10290'); caso('Compra Nro. 10290 no llega', '10290'); caso('#10290', '10290');
  caso('boleta 123456', '123456');
  caso('mi número es 987654321', null); caso('mi whatsapp +56 9 8765 4321', null); caso('cargador de 65W para hp 240 g6', null); caso('pedido 12', null); caso('pedido 1234567890', null); caso('hola', null);
  caso('10290', null); caso('10290', '10290', { soloDigitos: true }); caso('es el 10290 gracias', '10290', { soloDigitos: true }); caso('987654321', null, { soloDigitos: true });
});

function iaDePedidos({ gql = gqlFalso(), consultar = null } = {}) {
  const base = iaConPedidos({ gql, numeroAConsultar: null, texto: 'respuesta de la IA' });
  base.consultarPedido = consultar || ((n, id) => P.consultarPedidoParaVisitante(gql, n, id));
  base.gql = gql; return base;
}
const nota = async (sql) => (await sql.query(`SELECT texto FROM ch_mensajes WHERE autor = 'nota' ORDER BY id`)).rows.map((r) => r.texto);

test('si el cliente da el número sin datos, el SERVIDOR pide el correo o WhatsApp (sin llamar al modelo ni a Shopify) y luego entrega el seguimiento', async () => {
  const { sql } = await crearBase(); const ia = iaDePedidos({ gql: gqlFalso({ '10290': { ...PEDIDO, name: '#10290' } }) });
  const t = await iniciar(sql, ia);
  let r = await enviar(sql, ia, t, 'quiero saber si ya enviaron mi pedido número #10290');
  assert.equal(ultimoBot(r).texto, P.textoPedirIdentidad('10290')); assert.equal(ia.llamadas.length, 0, 'no se llamó a Gemini'); assert.equal(ia.gql.llamadas.length, 0, 'no se consultó Shopify'); assert.equal(r.o.estado, 'bot');
  assert.equal((await sql.query(`SELECT datos FROM ch_sesiones WHERE token = $1`, [t])).rows[0].datos.pedido_pendiente, '10290');
  r = await enviar(sql, ia, t, 'compré con marta.diaz@correo.cl');
  const m = ultimoBot(r).texto;
  assert.match(m, /Revisé tu pedido N° 10290/); assert.match(m, /Courier: \*Starken\*/); assert.match(m, /Número de seguimiento: STK123456789/); assert.match(m, /https:\/\/www\.starken\.cl\/seguimiento\?codigo=STK123456789/); assert.match(m, /No puedo asegurarte una fecha de llegada/);
  assert.equal(ia.llamadas.length, 0); assert.doesNotMatch(m, /marta|correo\.cl|8765|1111/i, 'la respuesta no repite datos personales del pedido');
  const { rows: [s] } = await sql.query(`SELECT email, pedidos_consultados, datos FROM ch_sesiones WHERE token = $1`, [t]);
  assert.equal(s.email, 'marta.diaz@correo.cl'); assert.equal(s.pedidos_consultados, 1); assert.equal(s.datos.pedido_pendiente, null); assert.equal(s.datos.pedido, '10290'); assert.equal(s.datos.tipo, 'postventa');
  assert.ok((await nota(sql)).some((x) => /validado y con número de seguimiento/.test(x)));
});

test('si ya dejó su correo en el formulario del chat, lo valida de inmediato', async () => {
  const { sql } = await crearBase(); const ia = iaDePedidos();
  const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
  const r = await enviar(sql, ia, t, 'mi pedido 12345 no llega'); // el 12345 es el pedido simulado
  assert.match(ultimoBot(r).texto, /STK123456789/); assert.equal(ia.gql.llamadas.length, 1);
});

test('con datos que no calzan: pide revisarlos una vez y a la segunda pasa a una persona, sin entregar nada', async () => {
  const { sql } = await crearBase(); await C.cambiarEstadoAgente(sql, 1, 'disponible'); const ia = iaDePedidos();
  const t = await iniciar(sql, ia);
  await enviar(sql, ia, t, 'pedido 12345');
  let r = await enviar(sql, ia, t, 'mi correo es otro@correo.cl');
  assert.equal(ultimoBot(r).texto, P.textoNoValidado('12345')); assert.equal(r.o.estado, 'bot');
  r = await enviar(sql, ia, t, 'prueba con intruso@correo.cl');
  assert.equal(r.o.estado, 'cola'); assert.ok(r.o.mensajes.some((m) => m.texto === P.textoNoValidadoDerivar('12345')));
  assert.doesNotMatch(JSON.stringify(r.o.mensajes), /Starken|STK123456789|starken/);
  assert.equal((await nota(sql)).filter((x) => /NO se pudo validar/.test(x)).length, 2);
});

test('pedido válido pero sin seguimiento, cancelado o sin pago: pasa a una persona con un texto prudente', async () => {
  const { sql } = await crearBase();
  for (const [pedido, esperado] of [[{ ...PEDIDO, fulfillments: [], displayFulfillmentStatus: 'UNFULFILLED' }, P.textoSinSeguimiento('12345')], [{ ...PEDIDO, fulfillments: [], cancelledAt: '2026-11-01T00:00:00Z' }, P.textoRevisarPedido('12345')], [{ ...PEDIDO, fulfillments: [], displayFinancialStatus: 'PENDING' }, P.textoRevisarPedido('12345')]]) {
    const ia = iaDePedidos({ gql: gqlFalso({ '12345': pedido }) });
    const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
    const r = await enviar(sql, ia, t, 'pedido 12345');
    assert.ok(r.o.mensajes.some((m) => m.texto === esperado), esperado); assert.equal(r.o.estado, 'cerrado', 'sin ejecutivos y con su correo ya conocido: deja el lead y cierra');
  }
});

test('si Shopify no responde, pasa a una persona y no dice nada del pedido', async () => {
  const { sql } = await crearBase(); const ia = iaDePedidos({ consultar: async () => ({ verificado: false, no_disponible: true, instruccion: 'x' }) });
  const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
  const r = await enviar(sql, ia, t, 'pedido 12345');
  assert.ok(r.o.mensajes.some((m) => m.texto === P.textoNoDisponible('12345')));
});

test('funciona aunque la IA esté apagada y también en el paso «pedido» del flujo guiado', async () => {
  const { sql } = await crearBase(); await C.guardarAjustesIA(sql, { activa: false }, 'Prueba'); const ia = iaDePedidos();
  const t = await iniciar(sql, ia, { email: 'marta.diaz@correo.cl' });
  let r = await llamarOpcion(sql, ia, t, 'postventa');
  assert.match(ultimoBot(r).texto, /número de tu pedido/); assert.equal(r.o.paso, 'pedido');
  r = await enviar(sql, ia, t, '12345');                                                // número suelto: vale solo en este paso
  assert.ok(r.o.mensajes.some((m) => /STK123456789/.test(m.texto || ''))); assert.equal(ia.llamadas.length, 0);
  assert.equal(r.o.paso, 'tipo'); assert.equal(ultimoBot(r).opciones.length, 7, 'vuelven las opciones del asistente');
});
const llamarOpcion = (sql, ia, t, opcion) => publico(sql, ia, 'enviar', { token: t, opcion, desde: 0 });

test('un teléfono o un modelo no se toman por un pedido; el tope de consultas pasa a una persona', async () => {
  const { sql } = await crearBase(); const ia = iaDePedidos();
  const t = await iniciar(sql, ia);
  await enviar(sql, ia, t, 'mi whatsapp es +56 9 8765 4321, necesito un cargador para mi hp 240 g6');
  assert.equal(ia.gql.llamadas.length, 0); assert.equal((await sql.query(`SELECT datos FROM ch_sesiones WHERE token = $1`, [t])).rows[0].datos.pedido_pendiente, undefined);
  await sql.query(`UPDATE ch_sesiones SET pedidos_consultados = 4 WHERE token = $1`, [t]);
  const r = await enviar(sql, ia, t, 'revisa el pedido 12345 por favor');
  assert.ok(r.o.mensajes.some((m) => m.texto === P.textoTopePedidos())); assert.equal(ia.gql.llamadas.length, 0);
});
