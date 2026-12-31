import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { asegurarTablaCuponWeb, normalizarCorreo, pedirCupon, enviarRecordatorios, datosCodigo, correoCupon, momentoRecordatorio } from '../../lib/cupon-web.js';

const db = new PGlite();
const sql = (partes, ...v) => db.query(partes.reduce((t, p, i) => t + (i ? '$' + i : '') + p, ''), v);
const enviados = [];
const enviarCorreo = async (m) => { enviados.push(m); return { enviado: true }; };
let usado = false;
const shopify = { crear: async () => 'gid://shopify/DiscountCodeNode/1', usado: async () => usado };
const T0 = Date.parse('2026-12-27T12:00:00Z'); // 09:00 en Chile: las 12 horas caen de día
const H = 3600_000;
const dir = (nombre) => `${nombre}@example.com`;

test('correo', () => {
  assert.equal(normalizarCorreo(`  Prueba@Example.com `), dir('prueba'));
  assert.equal(normalizarCorreo('sin-dominio@nada'), null);
  assert.equal(normalizarCorreo('con espacio@example.com'), null);
});

test('el código dura 24 h, un solo uso, solo tarifa RM', () => {
  const d = datosCodigo({ codigo: 'ENVIO-X', desde: T0, vence: T0 + 24 * H });
  assert.equal(Date.parse(d.endsAt) - Date.parse(d.startsAt), 24 * H);
  assert.equal(d.usageLimit, 1);
  assert.equal(d.maximumShippingPrice, '2490');
});

test('un cupón por correo y un solo recordatorio a las 12 h', async () => {
  await asegurarTablaCuponWeb(sql);
  const r = await pedirCupon(sql, dir('uno'), { enviarCorreo, shopify, ahora: T0 });
  assert.equal(r.estado, 'ok');
  assert.match(r.codigo, /^ENVIO-/);
  const repetido = await pedirCupon(sql, dir('uno'), { enviarCorreo, shopify, ahora: T0 + H });
  assert.equal(repetido.estado, 'ya_enviado');
  assert.equal(repetido.codigo, undefined);
  assert.equal((await pedirCupon(sql, dir('uno'), { enviarCorreo, shopify, ahora: T0 + 30 * H })).estado, 'ya_usado');

  assert.equal((await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: T0 + 11 * H })).enviados, 0);
  assert.equal((await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: T0 + 12 * H })).enviados, 1);
  assert.equal((await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: T0 + 13 * H })).enviados, 0);
  assert.equal(enviados.length, 2);
  assert.match(enviados[1].asunto, /12 horas/);
});

test('si ya lo usó no hay recordatorio', async () => {
  await pedirCupon(sql, dir('dos'), { enviarCorreo, shopify, ahora: T0 });
  usado = true;
  const r = await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: T0 + 12 * H });
  assert.deepEqual([r.enviados, r.usados], [0, 1]);
});

test('si Shopify falla se puede reintentar', async () => {
  const roto = { crear: async () => { throw new Error('no'); } };
  await assert.rejects(pedirCupon(sql, dir('tres'), { enviarCorreo, shopify: roto, ahora: T0 }));
  assert.equal((await pedirCupon(sql, dir('tres'), { enviarCorreo, shopify, ahora: T0 })).estado, 'ok');
});

test('el recordatorio nunca llega de noche y sale antes de que venza', async () => {
  const chile = (hhmm, dia = 27) => Date.parse(`2026-12-${dia}T${hhmm}:00-03:00`);
  assert.equal(momentoRecordatorio(chile('09:00')), chile('21:00'));      // de día: a las 12 horas
  assert.equal(momentoRecordatorio(chile('13:09')), chile('09:00', 28)); // caía a la 1:09
  assert.equal(momentoRecordatorio(chile('20:00')), chile('09:00', 28));
  assert.equal(momentoRecordatorio(chile('10:30')), chile('21:00'));      // a las 9:00 quedaría muy poco: se adelanta
  assert.equal(momentoRecordatorio(chile('01:00')), chile('13:00'));
  for (let m = 0; m < 24 * 60; m += 15) {
    const creado = chile('00:00') + m * 60_000;
    const momento = momentoRecordatorio(creado);
    const hora = ((momento - chile('00:00')) / H) % 24;
    assert.ok(hora >= 9 && hora < 22, `de noche: minuto ${m}`);
    assert.ok(momento > creado + 8 * H && creado + 24 * H - momento >= 3 * H, `fuera de plazo: minuto ${m}`);
  }
  await db.exec('DELETE FROM cupon_web');
  usado = false;
  await pedirCupon(sql, dir('noche'), { enviarCorreo, shopify, ahora: chile('13:00') });
  assert.equal((await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: chile('01:00', 28) })).enviados, 0);
  assert.equal((await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: chile('09:00', 28) })).enviados, 1);
});

test('el recordatorio no ofrece baja de recordatorio', () => {
  assert.doesNotMatch(correoCupon({ codigo: 'X', vence: T0 + 12 * H, token: 't', recordatorio: true, ahora: T0 }).html, /No quiero recordatorio/);
});

test('medición: vistas, pedido con el código y compra sin usarlo', async () => {
  const { contarVista, cruzarPedidos, informeCupon } = await import('../../lib/cupon-web.js');
  await db.exec('DELETE FROM cupon_web');
  usado = false;
  const a = await pedirCupon(sql, dir('usa'), { enviarCorreo, shopify, ahora: T0 });
  await pedirCupon(sql, dir('nousa'), { enviarCorreo, shopify, ahora: T0 });
  await contarVista(sql, T0); await contarVista(sql, T0);
  await enviarRecordatorios(sql, { enviarCorreo, shopify, ahora: T0 + 12 * H });
  const pedido = (extra) => ({ createdAt: new Date(T0 + 13 * H).toISOString(), cancelledAt: null, discountCodes: [], currentTotalPriceSet: { shopMoney: { amount: '20000' } }, ...extra });
  await cruzarPedidos(sql, [pedido({ name: '#1', discountCodes: [a.codigo], email: dir('otro') }), pedido({ name: '#2', email: dir('nousa') })]);
  const { resumen } = await informeCupon(sql, T0 + 14 * H);
  assert.deepEqual([resumen.vistas, resumen.correos, resumen.usados, resumen.trasRecordatorio, resumen.sinCupon, resumen.venta], [2, 2, 1, 1, 1, 20000]);
});

test('resumen semanal: semana anterior, hora de envío y conteos sin montos', async () => {
  const { semanaAnterior, esHoraDeEnvio, datosSemana, correoResumen } = await import('../../lib/cupon-web-resumen.js');
  const lunes = Date.parse('2027-01-04T17:05:00Z'); // lunes 14:05 en Chile
  assert.deepEqual(semanaAnterior(lunes), { desde: '2026-12-28', hasta: '2027-01-03' });
  assert.equal(esHoraDeEnvio(lunes), true);
  assert.equal(esHoraDeEnvio(lunes - H), false);
  assert.equal(esHoraDeEnvio(lunes + 24 * H), false);
  const semana = semanaAnterior(Date.parse(new Date(T0 + 7 * 24 * H).toISOString()));
  const datos = await datosSemana(sql, semana);
  const { html, asunto } = correoResumen(semana, datos, { vistas: 0, correos: 0, usados: 0, sinCupon: 0 });
  assert.match(asunto, /semana del/);
  assert.doesNotMatch(html, /\$\d/);
});
