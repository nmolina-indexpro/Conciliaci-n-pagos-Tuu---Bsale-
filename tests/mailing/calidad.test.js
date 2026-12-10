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

  const q = (await despachar('mk-campana-reporte', { query: { id }, sql })).cuerpo.calidad;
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
