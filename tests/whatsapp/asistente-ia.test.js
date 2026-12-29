// El asistente IA de WhatsApp como un ejecutivo más: sus indicadores (consultas reales sobre Postgres en memoria), la clasificación de por qué no
// respondió solo y su aparición en el correo diario de WhatsApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { asegurarTablaWhatsapp, asegurarTablaWhatsappBot } from '../../lib/db.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { evaluarEnvioAutomatico } from '../../lib/whatsapp-bot.js';
import {
  consultarIndicadoresAsistente, agregarAsistente, resumirAsistente, resumirAsistentePeriodo, filaAsistente, clasificarMotivoNoEnvio, textoDuracion, mediana,
  NOMBRE_ASISTENTE, CLAVE_ASISTENTE,
} from '../../lib/whatsapp-asistente-ia.js';
import { armarCorreoWhatsapp } from '../../lib/whatsapp-resumen-correo.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  await db.query('CREATE TABLE usuarios (id SERIAL PRIMARY KEY, nombre TEXT, email TEXT, activo BOOLEAN DEFAULT true)');
  reiniciarUnaVez();
  await asegurarTablaWhatsapp(sql);
  await asegurarTablaWhatsappBot(sql);
  return { db, sql };
}

let n = 0;
// Una conversación con sus mensajes: [{ en, dir, origen, texto }]. wa = número del cliente (solo dígitos).
async function conversacion(sql, wa, mensajes, { venta = false, primera = true } = {}) {
  n++;
  let contactoId;
  const { rows: ex } = await sql`SELECT id FROM whatsapp_contactos WHERE whatsapp_id = ${wa};`;
  if (ex[0]) contactoId = ex[0].id;
  else contactoId = (await sql`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, nombre) VALUES (${wa}, ${wa}, ${'C' + n}) RETURNING id;`).rows[0].id;
  void primera;
  const { rows: [c] } = await sql`INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, venta_detectada) VALUES (${contactoId}, ${mensajes[0].en}, ${venta}) RETURNING id;`;
  for (const [i, m] of mensajes.entries()) {
    await sql`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, origen, tipo, contenido_texto) VALUES (${c.id}, ${`m${n}-${i}`}, ${m.en}, ${m.dir}, ${m.origen || (m.dir === 'in' ? 'cliente' : 'api')}, 'texto', ${m.texto || 'x'});`;
  }
  return c.id;
}
async function borrador(sql, conversacionId, campos) {
  const b = { origen: 'auto', estado: 'pendiente', escalar: false, confianza: 'alta', auto_resultado: null, motivo: null, alertas: [], tin: 100, tout: 20, en: '2026-11-10T12:00:00Z', ...campos };
  await sql`INSERT INTO whatsapp_bot_borradores (conversacion_id, texto, confianza, escalar, motivo_escalamiento, alertas, tokens_entrada, tokens_salida, origen, estado, auto_resultado, creado_en)
            VALUES (${conversacionId}, 'texto', ${b.confianza}, ${b.escalar}, ${b.motivo}, ${JSON.stringify(b.alertas)}::jsonb, ${b.tin}, ${b.tout}, ${b.origen}, ${b.estado}, ${b.auto_resultado}, ${b.en});`;
}

const DESDE = '2026-11-10T03:00:00Z', HASTA = '2026-11-11T03:00:00Z'; // el 10-nov-2026 en Chile (UTC-3)

async function escenario() {
  const { sql } = await crearBase();
  // Cliente real 1: el asistente responde en 8 s con un link y nadie más escribe
  const c1 = await conversacion(sql, '56911111111', [
    { en: '2026-11-10T10:00:00Z', dir: 'in' },
    { en: '2026-11-10T10:00:08Z', dir: 'out', origen: 'bot', texto: 'Mira este producto https://indexstore.cl/p/1' },
  ]);
  // Cliente real 2: el asistente responde en 30 s y después escribe un ejecutivo; la conversación termina en venta
  const c2 = await conversacion(sql, '56922222222', [
    { en: '2026-11-10T22:00:00Z', dir: 'in' },
    { en: '2026-11-10T22:00:30Z', dir: 'out', origen: 'bot', texto: 'Te ayudo con eso' },
    { en: '2026-11-10T22:30:00Z', dir: 'out', origen: 'api', texto: 'Hola, soy un ejecutivo' },
  ], { venta: true });
  // Número de prueba (en la lista de prueba del asistente)
  const c3 = await conversacion(sql, '56933333333', [
    { en: '2026-11-10T15:00:00Z', dir: 'in' },
    { en: '2026-11-10T15:00:05Z', dir: 'out', origen: 'bot', texto: 'Hola, prueba' },
  ]);
  // Un mensaje del asistente en otro día no cuenta
  await conversacion(sql, '56944444444', [
    { en: '2026-11-12T10:00:00Z', dir: 'in' },
    { en: '2026-11-12T10:00:02Z', dir: 'out', origen: 'bot', texto: 'Otro día' },
  ]);
  await borrador(sql, c1, { estado: 'enviado_automatico', auto_resultado: 'Enviado. Confianza alta y sin alertas.' });
  await borrador(sql, c2, { estado: 'pendiente', auto_resultado: 'No se envió: La revisión automática marcó: precio sin respaldo.', alertas: ['precio: no está en el catálogo'] });
  await borrador(sql, c2, { estado: 'pendiente', escalar: true, motivo: 'El cliente pide hablar con un ejecutivo', auto_resultado: 'No se envió: Confianza media: queda como borrador para que lo revise una persona.', confianza: 'media' });
  await borrador(sql, c2, { origen: 'manual', estado: 'enviado_igual' });
  await borrador(sql, c2, { origen: 'manual', estado: 'enviado_editado' });
  await borrador(sql, c2, { origen: 'manual', estado: 'descartado' });
  await borrador(sql, c2, { origen: 'manual', estado: 'reemplazado' }); // no cuenta
  await borrador(sql, c3, { estado: 'enviado_automatico', auto_resultado: 'Enviado. Confianza alta y sin alertas.' });
  await sql`INSERT INTO whatsapp_auditoria (conversacion_id, usuario_email, accion, detalle, created_at) VALUES (${c2}, 'Bot automático', 'bot_no_responde', 'No se envió: Un ejecutivo escribió en esta conversación hace menos de 3 horas: el bot se calla.', '2026-11-10T22:10:00Z');`;
  return { sql, c1, c2, c3 };
}

test('los indicadores del asistente separan clientes reales y pruebas internas y cuentan solo el período pedido', async () => {
  const { sql } = await escenario();
  const r = await consultarIndicadoresAsistente(sql, DESDE, HASTA, ['56933333333']);
  const x = r.reales;
  assert.equal(x.conversaciones, 2);
  assert.equal(x.mensajes, 2);
  assert.equal(x.respuestaMedianaSeg, 19); // 8 s y 30 s
  assert.equal(x.soloAsistente, 1);
  assert.equal(x.conEjecutivo, 1);
  assert.equal(x.pctSolo, 50);
  assert.equal(x.conEnlace, 1);
  assert.equal(x.ventas, 1);
  assert.equal(x.nuevas, 2);
  assert.equal(x.vuelven, 0);
  // 10:00Z = 07:00 en Chile (de noche) y 22:00Z = 19:00 (de día)
  assert.equal(x.pctNoche, 50);
  // borradores automáticos: 3 (1 enviado, 2 no enviados) + 1 caso sin borrador (ejecutivo conversando)
  assert.equal(x.auto.preparados, 3);
  assert.equal(x.auto.enviados, 1);
  assert.equal(x.auto.noEnviados, 3);
  assert.equal(x.auto.escalados, 1);
  assert.deepEqual(x.auto.motivosEscalamiento, [{ motivo: 'El cliente pide hablar con un ejecutivo', n: 1 }]);
  assert.deepEqual(new Set(x.auto.motivos.map(m => m.clave)), new Set(['revision', 'confianza', 'ejecutivo_conversando']));
  assert.deepEqual(x.alertas, [{ alerta: 'precio', n: 1 }]);
  assert.equal(x.borradores.usadosTalCual, 1);
  assert.equal(x.borradores.usadosEditados, 1);
  assert.equal(x.borradores.descartados, 1);
  assert.equal(x.borradores.pctTalCual, 33.3);
  assert.equal(x.tokensEntrada, 600); // 6 borradores de clientes reales (el reemplazado y la prueba interna no cuentan)
  // la prueba interna va aparte
  assert.equal(r.pruebas.conversaciones, 1);
  assert.equal(r.pruebas.soloAsistente, 1);
  assert.equal(r.pruebas.auto.enviados, 1);
});

test('si no hubo clientes reales, el resumen muestra las pruebas internas y lo rotula así', async () => {
  const { sql } = await escenario();
  // el 12-nov solo hubo un cliente real; el 10-nov hubo reales y pruebas
  const semana = await consultarIndicadoresAsistente(sql, DESDE, HASTA, ['56911111111', '56922222222', '56933333333', '56944444444']);
  assert.equal(semana.reales.conversaciones, 0);
  const anterior = semana;
  const r = resumirAsistente({ anterior, semana, modo: 'prueba' });
  assert.equal(r.alcance, 'pruebas');
  assert.equal(r.hayReales, false);
  assert.ok(r.textoModo.includes('Modo prueba'));
  const vacio = await consultarIndicadoresAsistente(sql, '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', []);
  const rv = resumirAsistente({ anterior: vacio, semana: vacio, modo: 'sombra' });
  assert.equal(rv.hayDatos, false);
  assert.equal(resumirAsistentePeriodo({ periodo: vacio, modo: 'activo' }).hayDatos, false);
});

test('cada motivo de no envío que produce el asistente tiene su clasificación (ninguno cae en "otro")', () => {
  const base = { modo: 'activo', esNumeroPrueba: false, dentroDeHorario: true, borrador: { texto: 'hola', confianza: 'alta', alertas: [] } };
  const casos = [
    [{ hayRespuestaHumanaReciente: true }, 'ejecutivo_conversando'],
    [{ tipoUltimoMensajeCliente: 'audio' }, 'multimedia'],
    [{ enviadosHoy: 99, topeDiario: 30 }, 'tope_diario'],
    [{ enviadosUltimaHora: 99 }, 'tope_hora'],
    [{ borrador: { texto: '', confianza: 'alta', alertas: [] } }, 'sin_texto'],
    [{ borrador: { texto: 'x', confianza: 'alta', alertas: ['precio'] } }, 'revision'],
    [{ borrador: { texto: 'x', confianza: 'media', alertas: [] } }, 'confianza'],
    [{ dentroDeHorario: false }, 'horario'],
    [{ modo: 'sombra' }, 'modo'],
    [{ modo: 'prueba' }, 'modo'],
  ];
  for (const [cambio, esperado] of casos) {
    const d = evaluarEnvioAutomatico({ ...base, ...cambio });
    assert.equal(d.enviar, false);
    assert.equal(clasificarMotivoNoEnvio(`No se envió: ${d.motivo}`).clave, esperado, d.motivo);
  }
  assert.equal(clasificarMotivoNoEnvio('No se envió: la conversación cambió mientras el bot preparaba la respuesta.').clave, 'cambio');
  assert.equal(clasificarMotivoNoEnvio('No se envió: error al enviar por WhatsApp (x).').clave, 'error_envio');
  assert.equal(clasificarMotivoNoEnvio('').clave, 'sin_registro');
  assert.equal(clasificarMotivoNoEnvio('algo raro').clave, 'otro');
});

test('utilidades: mediana y textos de duración', () => {
  assert.equal(mediana([]), null);
  assert.equal(mediana([5, 1, 9]), 5);
  assert.equal(mediana([2, 4]), 3);
  assert.equal(textoDuracion(null), '—');
  assert.equal(textoDuracion(8), '8 s');
  assert.equal(textoDuracion(150), '3 min');
  assert.equal(textoDuracion(5400), '1,5 h');
  assert.deepEqual(filaAsistente({ total: 3, nuevas: 2, clienteVuelveAHablar: 1 }), { nombre: NOMBRE_ASISTENTE, nombreCorto: NOMBRE_ASISTENTE, esAsistente: true, total: 3, inicia: 0, nuevas: 2, clienteVuelveAHablar: 1, recontactaProactivo: 0, seguimientos: null });
  assert.equal(CLAVE_ASISTENTE, 'bot');
});

test('el correo semanal muestra al asistente IA como un ejecutivo más, con su bloque de indicadores y sin montos', async () => {
  const { sql } = await escenario();
  const periodo = await consultarIndicadoresAsistente(sql, DESDE, HASTA, []);
  const asistente = resumirAsistente({ anterior: periodo, semana: periodo, modo: 'activo' });
  const ejecutivos = [{ nombre: 'Nathalia', nombreCorto: 'Nathalia', total: 4, inicia: 1, nuevas: 2, clienteVuelveAHablar: 2, recontactaProactivo: 0, seguimientos: 1 }];
  const { asunto, html, resumen } = armarCorreoWhatsapp({
    dia: '2026-11-10', ejecutivos, sinAsignar: { total: 1, inicia: 0, nuevas: 1, clienteVuelveAHablar: 0, recontactaProactivo: 0 },
    asistente, asistenteFila: filaAsistente({ total: 2, nuevas: 2, clienteVuelveAHablar: 0 }), urlBase: 'https://erp.example.test',
  });
  assert.ok(asunto.includes('WhatsApp, semana del 4 nov al 10 nov'), asunto);
  assert.ok(html.includes('Resumen semanal de WhatsApp') && html.includes('Semana anterior'));
  assert.ok(!/\bayer\b/i.test(html.replace(/hasta ayer/g, '')), 'el correo semanal no habla de "ayer"');
  assert.ok(html.includes('Asistente IA'));
  assert.ok(html.includes('indicadores propios'));
  assert.ok(html.includes('Quedaron solo con el asistente'));
  assert.ok(html.includes('Por qué no respondió solo'));
  assert.ok(html.includes('Modo activo'));
  assert.ok(!/undefined|NaN|\[object/.test(html));
  assert.ok(!/\$\s?\d/.test(html.replace(/\$\{/g, '')), 'no debe haber montos en pesos');
  // el total del día incluye al asistente: 4 de Nathalia + 1 sin asignar + 2 del asistente
  assert.equal(resumen.totalEjecutivos, 7);
  assert.ok(resumen.destaca.some(d => d.texto.includes('asistente IA')));
});

test('el correo semanal sigue saliendo igual si no hay datos del asistente o si falló su cálculo', () => {
  const base = { dia: '2026-11-10', ejecutivos: [{ nombre: 'David', nombreCorto: 'David', total: 1, inicia: 0, nuevas: 1, clienteVuelveAHablar: 0, recontactaProactivo: 0, seguimientos: 0 }], urlBase: 'https://erp.example.test' };
  const sin = armarCorreoWhatsapp(base);
  assert.ok(!sin.html.includes('indicadores propios'));
  assert.ok(!sin.html.includes('Asistente IA</b>'));
  const vacio = agregarAsistente({});
  const conVacio = armarCorreoWhatsapp({ ...base, asistente: resumirAsistente({ anterior: vacio, semana: vacio, modo: 'sombra' }), asistenteFila: filaAsistente() });
  assert.ok(conVacio.html.includes('no respondió ni preparó borradores'));
  assert.ok(!/undefined|NaN/.test(conVacio.html));
});
