// Calidad de las cifras de una campaña (clics de escáneres de seguridad, aperturas por proveedor) y cupo de envíos de SES.
// Corren contra Postgres en memoria (PGlite). Ejecutar: node --test --test-concurrency=1 tests/mailing/calidad.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, crearContacto, crearLista } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { lanzarCampana } from '../../lib/mailing/lanzar.js';
import { procesarLote, crearRepoSql } from '../../lib/mailing/worker.js';
import { normalizarEventoSes, aplicarEventoSes } from '../../lib/mailing/eventos-ses.js';
import { consultarCuotaSes } from '../../lib/mailing/ses.js';
import { sincronizarFieles } from '../../lib/mailing/fieles.js';

process.env.MK_UNSUB_SECRET = 'secreto-de-prueba-largo-1234567890';
process.env.MK_PUBLIC_BASE_URL = 'https://erp.indexstore.cl';
delete process.env.MK_FROM_DOMAINS;

const call = (sql, recurso, body, extra = {}) => despachar(recurso, { metodo: body === undefined ? 'GET' : 'POST', body, sql, ...extra });
const encoladorFalso = () => { const fn = async () => {}; return fn; };

test('reporte: separa los clics de escáneres (segundos tras entregar o varios enlaces en ráfaga) de los de personas, y agrupa por proveedor', async () => {
  const { sql, cerrar } = await crearBase();
  const r0 = await call(sql, 'mk-plantillas', { accion: 'guardar', name: 'B', subject: 'x', preheader: '', html: '<html><body><p>Hola</p><a href="https://indexstore.cl/a">a</a><a href="https://indexstore.cl/b">b</a><a href="https://indexstore.cl/c">c</a></body></html>' });
  const t = r0.cuerpo.id;
  const correos = ['bot@empresa.cl', 'rafaga@empresa.cl', 'persona@gmail.com', 'sinclic@gmail.com'];
  const ids = []; for (const e of correos) ids.push(await crearContacto(sql, e));
  const id = (await call(sql, 'mk-campanas', { accion: 'guardar', name: 'C', template_id: t, subject: 'Hola', from_name: 'IndexStore', from_email: 'o@news.indexstore.cl', lists: [await crearLista(sql, 'l', ids)], exclude_lists: [], rate_per_sec: 1000 })).cuerpo.id;
  await lanzarCampana(sql, id, { encolar: encoladorFalso() });
  await procesarLote(crearRepoSql(sql), { campaignId: id, enviar: async d => ({ messageId: 'mid-' + d.para }), esperar: async () => {} });
  const ev = (tipo, correo, cuerpo) => aplicarEventoSes(sql, normalizarEventoSes({ eventType: tipo, mail: { messageId: 'mid-' + correo, timestamp: '2026-12-10T12:00:00.000Z', destination: [correo] }, ...cuerpo }));
  for (const c of correos) await ev('Delivery', c, { delivery: { timestamp: '2026-12-10T12:00:05.000Z' } });
  // bot: un clic 3 s después de entregar; ráfaga: tres enlaces distintos en 4 s pero 10 min después; persona: un clic 20 min después.
  await ev('Click', 'bot@empresa.cl', { click: { timestamp: '2026-12-10T12:00:08.000Z', link: 'https://indexstore.cl/a' } });
  for (const [i, l] of ['a', 'b', 'c'].entries()) await ev('Click', 'rafaga@empresa.cl', { click: { timestamp: `2026-12-10T12:10:0${i}.000Z`, link: 'https://indexstore.cl/' + l, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/118' } });
  await ev('Click', 'persona@gmail.com', { click: { timestamp: '2026-12-10T12:20:00.000Z', link: 'https://indexstore.cl/a', userAgent: 'Mozilla/5.0 (iPhone) Safari' } });
  await ev('Open', 'persona@gmail.com', { open: { timestamp: '2026-12-10T12:19:50.000Z', userAgent: 'Mozilla/5.0 (iPhone) Safari' } });

  const rep0 = (await despachar('mk-campana-reporte', { query: { id }, sql })).cuerpo;
  const q = rep0.calidad;
  // La analítica solo muestra los clics válidos: el total de SES (3) queda aparte y las cifras, los botones, los enlaces y la curva cuentan 1.
  assert.equal(rep0.totales.clics, 1); assert.equal(rep0.totales.clics_brutos, 3); assert.equal(rep0.tasas.clic, 25, '1 persona de 4 entregados');
  assert.deepEqual(rep0.enlaces.map(e => [e.url, e.clics, e.personas]), [['https://indexstore.cl/a', 1, 1]], 'los clics del escáner no cuentan en los enlaces');
  assert.equal(rep0.curva.reduce((a, h) => a + h.clics, 0), 1);
  const campanaPanel = (await despachar('mk-panel', { metodo: 'GET', query: {}, sql })).cuerpo.campanas.find(c => c.id === id);
  assert.equal(campanaPanel.unique_clicks, 1, 'la tabla de campañas muestra los clics válidos'); assert.equal(campanaPanel.clics_brutos, 3);
  assert.equal((await despachar('mk-botones', { metodo: 'GET', query: {}, sql })).cuerpo.botones.reduce((a, b) => a + b.personas, 0), 1);
  assert.equal(q.clics_personas, 3);
  assert.equal(q.clics_rapidos, 1, 'solo el bot hizo clic en los primeros 15 s');
  assert.equal(q.clics_en_rafaga, 1);
  assert.equal(q.clics_probables_humanos, 1, 'solo la persona queda como clic probable de una persona');
  const gm = q.dominios.find(d => d.dominio === 'gmail.com');
  assert.deepEqual([gm.enviados, gm.entregados, gm.abiertos, gm.clics], [2, 2, 1, 1]);
  assert.ok(q.agentes_clic.length >= 1 && q.agentes_apertura.length === 1);
  assert.equal(q.sin_confirmar, 0);
  await cerrar();
});

test('Clientes fieles: solo clics válidos (no escáner, no equipo interno, no suprimidos); idempotente y por campaña o por las de los últimos 30 días', async () => {
  const { sql, cerrar } = await crearBase();
  const t = (await call(sql, 'mk-plantillas', { accion: 'guardar', name: 'B', subject: 'x', preheader: '', html: '<html><body><a href="https://indexstore.cl/a">a</a><a href="https://indexstore.cl/b">b</a></body></html>' })).cuerpo.id;
  const validos = ['ana@gmail.com', 'beto@empresa.cl'];
  const otros = ['equipo@indexstore.cl', 'baja@gmail.com', 'bot@gmail.com', 'dudoso@gmail.com'];
  // 25 contactos de un dominio donde todos clican: es el filtro de esa organización, no personas.
  const escaner = Array.from({ length: 25 }, (_, i) => `u${i}@uni.cl`);
  const todos = [...validos, ...otros, ...escaner];
  const ids = {}; for (const e of todos) ids[e] = await crearContacto(sql, e);
  const id = (await call(sql, 'mk-campanas', { accion: 'guardar', name: 'C', template_id: t, subject: 'Hola', from_name: 'IndexStore', from_email: 'o@news.indexstore.cl', lists: [await crearLista(sql, 'l', Object.values(ids))], exclude_lists: [], rate_per_sec: 1000 })).cuerpo.id;
  await lanzarCampana(sql, id, { encolar: encoladorFalso() });
  await procesarLote(crearRepoSql(sql), { campaignId: id, enviar: async d => ({ messageId: 'mid-' + d.para }), esperar: async () => {} });
  const ev = (tipo, correo, cuerpo) => aplicarEventoSes(sql, normalizarEventoSes({ eventType: tipo, mail: { messageId: 'mid-' + correo, timestamp: '2026-12-10T12:00:00.000Z', destination: [correo] }, ...cuerpo }));
  for (const c of todos) await ev('Delivery', c, { delivery: { timestamp: '2026-12-10T12:00:05.000Z' } });
  const clic = (c, hora, ua = 'Mozilla/5.0 (iPhone) Safari') => ev('Click', c, { click: { timestamp: `2026-12-10T${hora}.000Z`, link: 'https://indexstore.cl/a', userAgent: ua } });
  await clic('ana@gmail.com', '12:30:00'); await clic('beto@empresa.cl', '13:10:00');
  await clic('dudoso@gmail.com', '12:43:00'); // clicó un enlace del contenido y también «cancelar suscripción»: no es un cliente fiel
  await ev('Click', 'dudoso@gmail.com', { click: { timestamp: '2026-12-10T12:44:00.000Z', link: 'https://erp.indexstore.cl/u/abc', userAgent: 'Mozilla/5.0 (iPhone) Safari' } });
  await clic('equipo@indexstore.cl', '12:40:00'); await clic('baja@gmail.com', '12:41:00');
  await clic('bot@gmail.com', '12:42:00', 'python-requests/2.33.1');
  for (const c of escaner) await clic(c, '12:50:00');
  await sql`UPDATE mk_contacts SET status = 'unsubscribed' WHERE id = ${ids['baja@gmail.com']}`;

  const rep = (await despachar('mk-campana-reporte', { query: { id }, sql })).cuerpo.calidad;
  assert.deepEqual(rep.validos.map(v => v.email).sort(), ['ana@gmail.com', 'baja@gmail.com', 'beto@empresa.cl', 'dudoso@gmail.com', 'equipo@indexstore.cl'], 'el bot por navegador y todo el dominio-escáner quedan fuera; quien tocó «cancelar suscripción» sí es una persona');
  assert.equal(rep.clics_probables_humanos, 5);
  assert.deepEqual(rep.validos.filter(v => v.agregable).map(v => v.email).sort(), ['ana@gmail.com', 'beto@empresa.cl'], 'el del equipo y el dado de baja no se pueden agregar');

  const r1 = await call(sql, 'mk-campanas', { accion: 'fieles_sincronizar', id });
  assert.equal(r1.status, 200, JSON.stringify(r1.cuerpo));
  assert.equal(r1.cuerpo.agregados, 2); assert.equal(r1.cuerpo.total_lista, 2); assert.equal(r1.cuerpo.excluidos, 2);
  const r2 = await call(sql, 'mk-campanas', { accion: 'fieles_sincronizar', id });
  assert.equal(r2.cuerpo.agregados, 0, 'repetirlo no duplica');
  const todas = await sincronizarFieles(sql);
  assert.equal(todas.agregados, 0); assert.equal(todas.total_lista, 2);
  const etiquetados = (await sql`SELECT email::text AS email FROM mk_contacts WHERE 'cliente-fiel' = ANY(tags) ORDER BY 1`).rows.map(r => r.email);
  assert.deepEqual(etiquetados, ['ana@gmail.com', 'beto@empresa.cl']);
  // depuración: alguien que ya estaba en la lista (entró solo) y luego toca «cancelar suscripción» sale al sincronizar
  const lid = (await sql`SELECT id FROM mk_lists WHERE name = 'Clientes fieles'`).rows[0].id;
  await sql`INSERT INTO mk_list_members (list_id, contact_id) VALUES (${lid}, ${ids['dudoso@gmail.com']})`;
  await sql`UPDATE mk_contacts SET tags = array_append(tags, 'cliente-fiel') WHERE id = ${ids['dudoso@gmail.com']}`;
  const r3 = await sincronizarFieles(sql);
  assert.equal(r3.quitados, 1); assert.equal(r3.total_lista, 2);
  const panel = (await call(sql, 'mk-panel')).cuerpo;
  assert.ok(panel.listas.some(l => l.name === 'Clientes fieles' && l.suscritos === 2), 'la lista aparece en Listas');
  // una campaña sin enviar no se puede sincronizar
  const borrador = (await call(sql, 'mk-campanas', { accion: 'guardar', name: 'D', template_id: t, subject: 'x', from_name: 'I', from_email: 'o@news.indexstore.cl', lists: [], exclude_lists: [], rate_per_sec: 10 }));
  if (borrador.status === 200) assert.equal((await call(sql, 'mk-campanas', { accion: 'fieles_sincronizar', id: borrador.cuerpo.id })).status, 409);
  await cerrar();
});

test('cupo: combina lo que dice SES con los envíos del mes del ERP y avisa si SES no responde', async () => {
  const { sql, cerrar } = await crearBase();
  const ok = await despachar('mk-cuota', { metodo: 'GET', query: {}, sql, cuotaSes: async () => ({ limite_24h: 50000, enviados_24h: 19355, tasa_max: 14, produccion: true, envio_habilitado: true, estado: 'HEALTHY' }) });
  assert.equal(ok.status, 200);
  assert.equal(ok.cuerpo.disponibles_ahora, 30645);
  assert.equal(ok.cuerpo.error_ses, null);
  assert.equal(ok.cuerpo.erp.enviados_mes, 0);
  const mal = await despachar('mk-cuota', { metodo: 'GET', query: {}, sql, cuotaSes: async () => { throw new Error('SES 403: AccessDenied'); } });
  assert.equal(mal.status, 200);
  assert.equal(mal.cuerpo.ses, null); assert.equal(mal.cuerpo.estimado, true);
  assert.equal(mal.cuerpo.disponibles_ahora, 50000, 'sin AWS se estima con el límite aprobado menos lo enviado por el ERP (0 en esta base)');
  assert.match(mal.cuerpo.error_ses, /AccessDenied/);
  assert.equal((await despachar('mk-cuota', { metodo: 'POST', body: {}, sql })).status, 405);
  await cerrar();
});

test('consultarCuotaSes: lee SendQuota de GetAccount (GET firmado) y traduce los errores', async () => {
  const env = { AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'secreto', AWS_REGION: 'us-east-1' };
  let visto = null;
  const fetchOk = async (url, opts) => { visto = { url, metodo: opts.method, auth: opts.headers.Authorization }; return { ok: true, status: 200, text: async () => JSON.stringify({ SendQuota: { Max24HourSend: 50000, SentLast24Hours: 120, MaxSendRate: 14 }, ProductionAccessEnabled: true, SendingEnabled: true, EnforcementStatus: 'HEALTHY' }) }; };
  const c = await consultarCuotaSes({ env, fetchFn: fetchOk });
  assert.deepEqual([c.limite_24h, c.enviados_24h, c.tasa_max, c.produccion], [50000, 120, 14, true]);
  assert.equal(visto.url, 'https://email.us-east-1.amazonaws.com/v2/email/account'); assert.equal(visto.metodo, 'GET'); assert.match(visto.auth, /^AWS4-HMAC-SHA256 /);
  const fetchMal = async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ message: 'User is not authorized to perform: ses:GetAccount' }) });
  await assert.rejects(() => consultarCuotaSes({ env, fetchFn: fetchMal }), /403.*ses:GetAccount/);
  await assert.rejects(() => consultarCuotaSes({ env: {}, fetchFn: fetchOk }), /AWS_ACCESS_KEY_ID/);
});

test('clics válidos: un escáner lento (4 o más enlaces distintos en minutos) no cuenta como persona, quien toca un solo enlace sí', async () => {
  const { sql, cerrar } = await crearBase();
  const html = '<html><body>' + 'abcde'.split('').map(l => `<a href="https://indexstore.cl/${l}">${l}</a>`).join('') + '</body></html>';
  const t = (await call(sql, 'mk-plantillas', { accion: 'guardar', name: 'B', subject: 'x', preheader: '', html })).cuerpo.id;
  const correos = ['lento@empresa.cl', 'persona@gmail.com'];
  const ids = []; for (const e of correos) ids.push(await crearContacto(sql, e));
  const id = (await call(sql, 'mk-campanas', { accion: 'guardar', name: 'C', template_id: t, subject: 'Hola', from_name: 'IndexStore', from_email: 'o@news.indexstore.cl', lists: [await crearLista(sql, 'l', ids)], exclude_lists: [], rate_per_sec: 1000 })).cuerpo.id;
  await lanzarCampana(sql, id, { encolar: encoladorFalso() });
  await procesarLote(crearRepoSql(sql), { campaignId: id, enviar: async d => ({ messageId: 'mid-' + d.para }), esperar: async () => {} });
  const ev = (tipo, correo, cuerpo) => aplicarEventoSes(sql, normalizarEventoSes({ eventType: tipo, mail: { messageId: 'mid-' + correo, timestamp: '2026-12-10T12:00:00.000Z', destination: [correo] }, ...cuerpo }));
  for (const c of correos) await ev('Delivery', c, { delivery: { timestamp: '2026-12-10T12:00:05.000Z' } });
  for (const [hora, l] of [['12:10:00', 'a'], ['12:10:40', 'b'], ['12:11:20', 'c'], ['12:12:00', 'd']]) await ev('Click', 'lento@empresa.cl', { click: { timestamp: `2026-12-10T${hora}.000Z`, link: 'https://indexstore.cl/' + l, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/118' } });
  await ev('Click', 'persona@gmail.com', { click: { timestamp: '2026-12-10T12:20:00.000Z', link: 'https://indexstore.cl/e', userAgent: 'Mozilla/5.0 (iPhone) Safari' } });
  const r = (await despachar('mk-campana-reporte', { query: { id }, sql })).cuerpo;
  assert.equal(r.totales.clics_brutos, 2); assert.equal(r.totales.clics, 1);
  assert.deepEqual(r.calidad.validos.map(v => v.email), ['persona@gmail.com']);
  assert.equal(r.calidad.clics_en_rafaga, 1, 'el escáner lento también se cuenta como automático');
  await cerrar();
});
