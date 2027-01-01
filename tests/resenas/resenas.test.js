// Reseñas y puntos: compra -> invitación -> envío -> respuesta -> puntos -> publicación. Bsale, Shopify, SES y Judge.me simulados; Postgres real en memoria.

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from '../mailing/_pg.js';
import { asegurarTablasResenas, guardarConfig, leerConfig, compraDeDocumento, prepararInvitaciones, enviarPendientes, responderResena, darDeBaja, publicarEnJudgeMe, sumarPuntos, correoInvitacion } from '../../lib/resenas.js';

const AHORA = Date.parse('2027-01-20T15:00:00Z');
const env = { BSALE_ACCESS_TOKEN: 'x', JUDGEME_PRIVATE_TOKEN: 'y', SHOPIFY_STORE_DOMAIN: 'tienda.example' };
const cliente = (id, correo) => ({ id, firstName: 'Ana', email: correo });
const doc = (id, c, extra = {}) => ({ id, state: 0, emissionDate: Date.parse('2027-01-12T00:00:00Z') / 1000, document_type: { name: 'BOLETA ELECTRÓNICA', codeSii: '39' }, client: c,
  details: { items: [{ totalAmount: 2000, variant: { code: 'ENV1', description: 'Envío' } }, { totalAmount: 30000, variant: { code: 'CAR1', description: '' } }] }, ...extra });
const respuesta = j => ({ ok: true, status: 200, json: async () => j, text: async () => '' });
const gql = async () => ({ productVariants: { nodes: [{ product: { id: 'gid://shopify/Product/77', title: 'Cargador <b>de prueba</b>', featuredImage: { url: 'https://cdn.shopify.com/x.webp' } } }] } });

async function montar(docs) {
  const base = await crearBase();
  await asegurarTablasResenas(base.sql);
  const correos = [], llamadas = [];
  const fetchFn = async (url, op) => { llamadas.push({ url, op }); return respuesta(url.includes('documents.json') ? { count: docs.length, items: docs } : {}); };
  const deps = { env, fetchFn, gql, ahora: AHORA, base: 'https://erp.example', enviar: async d => { correos.push(d); return { messageId: '1' }; } };
  return { ...base, deps, correos, llamadas };
}

test('compraDeDocumento: toma el producto principal y descarta envíos', () => {
  const c = compraDeDocumento(doc(1, cliente(5, 'ana@correo.cl')));
  assert.deepEqual(c.lineas.map(l => l.sku), ['CAR1']);
  assert.equal(compraDeDocumento(doc(2, cliente(5, 'x@indexstore.cl'))), null);
  assert.equal(compraDeDocumento(doc(3, cliente(5, 'ana@correo.cl'), { state: 1 })), null);
});

test('flujo completo: apagado no envía; activo envía una vez, la reseña suma puntos en Bsale una sola vez y se publica a pedido', async () => {
  const t = await montar([doc(10, cliente(5, 'ana@correo.cl'))]);
  try {
    await guardarConfig(t.sql, { puntos: 2000, sumarPuntos: true, diasEspera: 7 }, '2027-01-20');
    const p = await prepararInvitaciones(t.sql, await leerConfig(t.sql), t.deps);
    assert.equal(p.nuevas, 1);
    assert.equal((await prepararInvitaciones(t.sql, await leerConfig(t.sql), t.deps)).nuevas, 0, 'no duplica');
    assert.equal((await enviarPendientes(t.sql, await leerConfig(t.sql), t.deps)).enviadas, 0);
    assert.equal(t.correos.length, 0, 'apagado no sale nada');

    const cfg = await guardarConfig(t.sql, { activo: true }, '2027-01-19');
    assert.equal(cfg.desde, '2027-01-12');
    assert.equal((await enviarPendientes(t.sql, cfg, t.deps)).enviadas, 1);
    assert.equal((await enviarPendientes(t.sql, cfg, t.deps)).enviadas, 0);
    assert.match(t.correos[0].html, /resena\.html\?t=[\w-]+&n=5/);
    assert.match(t.correos[0].html, /Cargador &#60;b&#62;/);

    const { rows: [i] } = await t.sql`SELECT * FROM resena_invitaciones`;
    assert.equal((await responderResena(t.sql, { t: i.token, nota: 9, comentario: 'bien', nombre: 'Ana' }, t.deps)).status, 400);
    const ok = await responderResena(t.sql, { t: i.token, nota: 5, comentario: 'Funcionó bien', nombre: 'Ana' }, t.deps);
    assert.deepEqual(ok.cuerpo, { ok: true, puntos: 2000, sumados: true });
    assert.equal((await responderResena(t.sql, { t: i.token, nota: 1, comentario: 'otra vez', nombre: 'Ana' }, t.deps)).status, 409);
    const puntos = t.llamadas.filter(l => l.url.includes('/clients/points.json'));
    assert.equal(puntos.length, 1);
    assert.deepEqual(JSON.parse(puntos[0].op.body), { type: 0, clientId: 5, points: 2000, description: 'Reseña de producto (ERP)', orderId: 'resena-' + i.id });
    assert.equal((await sumarPuntos(t.sql, i.id, t.deps)).ok, false, 'no se suman dos veces');
    assert.equal(t.correos.length, 2, 'llega el correo de premio');

    assert.equal(t.llamadas.filter(l => l.url.includes('judge.me')).length, 0, 'no se publica solo');
    assert.equal((await publicarEnJudgeMe(t.sql, i.id, t.deps)).ok, true);
    assert.equal((await publicarEnJudgeMe(t.sql, i.id, t.deps)).ok, false);
    const jm = JSON.parse(t.llamadas.find(l => l.url.includes('judge.me')).op.body);
    assert.equal(jm.rating, 5); assert.equal(jm.id, 77);
  } finally { await t.cerrar(); }
});

test('no se escribe a suprimidos ni a quien tiene nota de crédito; la baja detiene lo pendiente', async () => {
  const nc = doc(22, cliente(8, 'nc@correo.cl'), { document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA', codeSii: '61' } });
  const t = await montar([doc(20, cliente(6, 'baja@correo.cl')), doc(21, cliente(8, 'nc@correo.cl')), nc, doc(23, cliente(9, 'bien@correo.cl'))]);
  try {
    await t.sql`INSERT INTO mk_suppressions (email, reason, detail) VALUES ('baja@correo.cl', 'unsubscribe', 'x')`;
    const cfg = await guardarConfig(t.sql, { activo: true }, '2027-01-19');
    const p = await prepararInvitaciones(t.sql, cfg, t.deps);
    assert.deepEqual([p.nuevas, p.excluidas], [1, 2]);
    const { rows: [i] } = await t.sql`SELECT * FROM resena_invitaciones`;
    await darDeBaja(t.sql, i);
    assert.equal((await enviarPendientes(t.sql, cfg, t.deps)).enviadas, 0);
  } finally { await t.cerrar(); }
});

test('sin puntos configurados el correo no promete premio', () => {
  const c = correoInvitacion({ token: 't'.repeat(20), nombre: '', producto: 'X', imagen: '' }, { puntos: 0, whatsapp: 'https://wa.me/56900000000' }, 'https://erp.example');
  assert.doesNotMatch(c.html, /puntos/);
});
