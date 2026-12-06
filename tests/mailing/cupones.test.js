// Pruebas del cupón de descuento por campaña: configuración, textos, bloque «cupon», creación del código en Shopify (simulado) y el flujo completo
// (campaña con cupón -> crear -> probar -> lanzar -> reporte -> desactivar). Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, crearContacto, crearLista } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { lanzarCampana } from '../../lib/mailing/lanzar.js';
import { validarBloques, revisarDatos } from '../../lib/mailing/bloques.js';
import { armarCorreoIndexstore } from '../../lib/mailing/plantillas-indexstore.js';
import { normalizarCupon, descripcionCupon, condicionesCupon, finDeDiaChile, sumarDias, aplicarCupon, usaCupon, configDeCopia, generarCodigo, crearCuponShopify, desactivarCuponShopify, estadoCuponShopify, hoyChile } from '../../lib/mailing/cupones.js';
import { HERRAMIENTA_CORREO } from '../../lib/mailing/ia.js';

process.env.MK_UNSUB_SECRET = 'secreto-de-prueba-largo-1234567890';
const AHORA = Date.parse('2026-12-10T15:00:00Z');
const call = (sql, recurso, body, extra = {}) => despachar(recurso, { metodo: body === undefined ? 'GET' : 'POST', body, sql, ahora: AHORA, ...extra });
const encoladorFalso = () => { const fn = async () => {}; return fn; };

test('normalizarCupon: valida tipo, valor, código, vigencia, mínimo y límite', () => {
  assert.deepEqual(normalizarCupon({ descuento: 'porcentaje', valor: '15', dias: '5' }, { ahora: AHORA }).cupon, { descuento: 'porcentaje', valor: 15, dias: 5 });
  assert.deepEqual(normalizarCupon({ descuento: 'monto', valor: 5000, codigo: ' navidad-5 ', vence: '2026-12-24', minimo: '20000', limite: '100' }, { ahora: AHORA }).cupon,
    { descuento: 'monto', valor: 5000, codigo: 'NAVIDAD-5', vence: '2026-12-24', minimo: 20000, limite: 100 });
  assert.deepEqual(normalizarCupon({ descuento: 'envio', valor: 99 }, { ahora: AHORA }).cupon, { descuento: 'envio', dias: 7 }, 'envío gratis no lleva valor y la vigencia por defecto es de 7 días');
  for (const malo of [{}, { descuento: 'regalo' }, { descuento: 'porcentaje', valor: 0 }, { descuento: 'porcentaje', valor: 95 }, { descuento: 'monto', valor: 50 },
    { descuento: 'porcentaje', valor: 10, codigo: 'con espacio' }, { descuento: 'porcentaje', valor: 10, codigo: 'AB' }, { descuento: 'porcentaje', valor: 10, vence: '2026-12-01' },
    { descuento: 'porcentaje', valor: 10, vence: 'mañana' }, { descuento: 'porcentaje', valor: 10, dias: 400 }, { descuento: 'porcentaje', valor: 10, minimo: -1 }])
    assert.ok(normalizarCupon(malo, { ahora: AHORA }).error, JSON.stringify(malo));
  const creado = { descuento: 'porcentaje', valor: 10, codigo: 'X-1', shopify_id: 'gid://shopify/DiscountCodeNode/1' };
  assert.deepEqual(normalizarCupon({ descuento: 'monto', valor: 1000 }, { existente: creado }).cupon, creado, 'un cupón ya creado en Shopify no se cambia');
});

test('textos del cupón, fechas en Chile y marcadores de HTML', () => {
  assert.equal(descripcionCupon({ descuento: 'porcentaje', valor: 10 }), '10% de descuento en todo el catálogo');
  assert.equal(descripcionCupon({ descuento: 'monto', valor: 15000 }), '$15.000 de descuento en todo el catálogo');
  assert.equal(descripcionCupon({ descuento: 'envio' }), 'Envío gratis en tu compra');
  assert.equal(condicionesCupon({ vence: '2026-12-24', minimo: 20000 }), 'Válido hasta el 24 de diciembre de 2026 · compra mínima $20.000 · 1 uso por cliente');
  assert.equal(condicionesCupon({ dias: 7 }), 'Válido por 7 días desde el envío · 1 uso por cliente');
  assert.equal(finDeDiaChile('2026-12-20'), '2026-12-21T02:59:59.000Z', 'verano: UTC-3');
  assert.equal(finDeDiaChile('2026-07-10'), '2026-07-11T03:59:59.000Z', 'invierno: UTC-4');
  assert.equal(sumarDias('2026-12-28', 7), '2027-01-04');
  assert.equal(hoyChile(Date.parse('2026-12-10T02:00:00Z')), '2026-12-09', 'a las 23:00 de Chile todavía es el día anterior');
  assert.match(generarCodigo(), /^MAIL-[A-HJ-NP-Z2-9]{5}$/);
  const c = { descuento: 'porcentaje', valor: 10, codigo: 'MAIL-ABCDE', vence: '2026-12-24' };
  assert.equal(aplicarCupon('Usa {{cupon_codigo}}: {{ cupon_descuento }} hasta {{cupon_vence}}', c), 'Usa MAIL-ABCDE: 10% de descuento en todo el catálogo hasta 24 de diciembre de 2026');
  assert.ok(usaCupon('<p>{{cupon_codigo}}</p>') && !usaCupon('<p>{{first_name}}</p>'));
  assert.deepEqual(configDeCopia({ ...c, shopify_id: 'x', creado_at: 'y' }), { descuento: 'porcentaje', valor: 10, dias: 7 }, 'la copia no hereda el código ni el id');
});

test('bloque «cupon»: se valida, sale con el código de la campaña (o uno de ejemplo) y la IA lo conoce', () => {
  const { bloques } = validarBloques([{ tipo: 'cupon', descuento: 'monto', valor: '5000', dias: 3, minimo: 20000, titulo: 'Para ti', cta: { texto: 'Usar mi cupón', url: 'https://indexstore.cl' } }, { tipo: 'cupon', descuento: 'raro', valor: 500 }]);
  assert.deepEqual(bloques[0], { tipo: 'cupon', titulo: 'Para ti', descuento: 'monto', valor: 5000, dias: 3, minimo: 20000, cta: { texto: 'Usar mi cupón', url: 'https://indexstore.cl/' } });
  assert.equal(bloques[1].descuento, 'porcentaje'); assert.equal(bloques[1].valor, 90 > 500 ? 500 : 90, 'el porcentaje se topa en 90');
  const ejemplo = armarCorreoIndexstore({ bloques });
  assert.ok(ejemplo.includes('TUCUPON') && ejemplo.includes('border:2px dashed') && ejemplo.includes('$5.000 de descuento') === false, 'con título propio no repite el descuento; sin campaña muestra un código de ejemplo');
  const real = armarCorreoIndexstore({ bloques: [{ tipo: 'cupon', descuento: 'porcentaje', valor: 10 }], cupon: { descuento: 'porcentaje', valor: 10, codigo: 'MAIL-ABCDE', vence: '2026-12-24', shopify_id: 'g' } });
  assert.ok(real.includes('MAIL-ABCDE') && real.includes('10% de descuento en todo el catálogo') && real.includes('Válido hasta el 24 de diciembre de 2026') && real.includes('1 uso por cliente'));
  assert.ok(HERRAMIENTA_CORREO.parameters.properties.bloques.items.properties.tipo.enum.includes('cupon'));
  assert.ok(HERRAMIENTA_CORREO.parameters.properties.bloques.items.properties.descuento);
  const b = [{ tipo: 'cupon', descuento: 'porcentaje', valor: 25 }];
  assert.equal(revisarDatos(b, 'Cupón de 25% para todos').length, 0);
  assert.equal(revisarDatos(b, 'sin datos de descuento').length, 1, 'un valor de cupón que la persona no entregó se marca');
});

function shopifyFalso(respuestas = {}) {
  const llamadas = [];
  const fetchFn = async (url, init) => {
    const u = String(url);
    if (u.includes('/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
    const { query, variables } = JSON.parse(init.body); llamadas.push({ query, variables });
    let data;
    if (query.includes('codeDiscountNodeByCode')) data = { codeDiscountNodeByCode: respuestas.existe ? { id: 'gid://x/1' } : null };
    else if (query.includes('discountCodeBasicCreate')) data = { discountCodeBasicCreate: respuestas.errores ? { codeDiscountNode: null, userErrors: respuestas.errores } : { codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/10' }, userErrors: [] } };
    else if (query.includes('discountCodeFreeShippingCreate')) data = { discountCodeFreeShippingCreate: { codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/11' }, userErrors: [] } };
    else if (query.includes('discountCodeDeactivate')) data = { discountCodeDeactivate: { codeDiscountNode: { id: variables.id }, userErrors: [] } };
    else data = { codeDiscountNode: { codeDiscount: { __typename: 'DiscountCodeBasic', status: 'ACTIVE', asyncUsageCount: 7, endsAt: '2026-12-25T02:59:59Z' } } };
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  return { fetchFn, llamadas };
}
const ENV = { SHOPIFY_STORE_DOMAIN: 'tienda.myshopify.com', SHOPIFY_CLIENT_ID: 'id', SHOPIFY_CLIENT_SECRET: 'secreto' };

test('Shopify: crea el código para todo el catálogo (porcentaje, monto y envío gratis), una vez por cliente, con vigencia y mínimo', async () => {
  const s = shopifyFalso();
  const p = await crearCuponShopify({ descuento: 'porcentaje', valor: 10, codigo: 'NAV10', vence: '2026-12-24', minimo: 20000, limite: 50 }, { nombreCampana: 'Navidad', env: ENV, fetchFn: s.fetchFn, ahora: AHORA });
  assert.deepEqual(p, { id: 'gid://shopify/DiscountCodeNode/10', codigo: 'NAV10', vence: '2026-12-24' });
  const d = s.llamadas.find(l => l.query.includes('discountCodeBasicCreate')).variables.d;
  assert.equal(d.code, 'NAV10'); assert.equal(d.title, 'Mailing: Navidad'); assert.equal(d.appliesOncePerCustomer, true); assert.equal(d.usageLimit, 50);
  assert.deepEqual(d.customerGets, { value: { percentage: 0.1 }, items: { all: true } });
  assert.deepEqual(d.customerSelection, { all: true });
  assert.deepEqual(d.minimumRequirement, { subtotal: { greaterThanOrEqualToSubtotal: '20000' } });
  assert.equal(d.endsAt, '2026-12-25T02:59:59.000Z'); assert.equal(d.startsAt, new Date(AHORA).toISOString());
  assert.equal(d.combinesWith.shippingDiscounts, true);

  const m = shopifyFalso();
  await crearCuponShopify({ descuento: 'monto', valor: 5000, dias: 3 }, { env: ENV, fetchFn: m.fetchFn, ahora: AHORA });
  const dm = m.llamadas.find(l => l.query.includes('discountCodeBasicCreate')).variables.d;
  assert.deepEqual(dm.customerGets.value, { discountAmount: { amount: '5000', appliesOnEachItem: false } });
  assert.match(dm.code, /^MAIL-/, 'sin código se genera uno'); assert.equal(dm.endsAt, finDeDiaChile('2026-12-13'));

  const e = shopifyFalso();
  const pe = await crearCuponShopify({ descuento: 'envio', codigo: 'ENVIOGRATIS', dias: 7 }, { env: ENV, fetchFn: e.fetchFn, ahora: AHORA });
  assert.equal(pe.id, 'gid://shopify/DiscountCodeNode/11');
  assert.deepEqual(e.llamadas.find(l => l.query.includes('FreeShipping')).variables.d.destination, { all: true });
});

test('Shopify: código repetido, rechazo de Shopify, sin credenciales, desactivar y consultar usos', async () => {
  await assert.rejects(crearCuponShopify({ descuento: 'porcentaje', valor: 10, codigo: 'YA' }, { env: ENV, fetchFn: shopifyFalso({ existe: true }).fetchFn }), /«YA» ya existe en Shopify/);
  await assert.rejects(crearCuponShopify({ descuento: 'porcentaje', valor: 10, codigo: 'X1' }, { env: ENV, fetchFn: shopifyFalso({ errores: [{ message: 'Code is invalid' }] }).fetchFn }), /Shopify rechazó el cupón: Code is invalid/);
  await assert.rejects(crearCuponShopify({ descuento: 'porcentaje', valor: 10 }, { env: {}, fetchFn: shopifyFalso().fetchFn }), /no está configurado/);
  const s = shopifyFalso();
  assert.deepEqual(await desactivarCuponShopify('gid://shopify/DiscountCodeNode/10', { env: ENV, fetchFn: s.fetchFn }), { ok: true });
  assert.deepEqual(await estadoCuponShopify('gid://shopify/DiscountCodeNode/10', { env: ENV, fetchFn: s.fetchFn }), { estado: 'ACTIVE', usos: 7, termina: '2026-12-25T02:59:59Z' });
});

test('flujo de la campaña: configurar cupón, crear en Shopify, probar, lanzar (exige cupón), reporte con usos, duplicar y desactivar', async () => {
  const { sql, cerrar } = await crearBase();
  const cuponesFalsos = { llamadas: [], crear: async (c, o) => { cuponesFalsos.llamadas.push(['crear', c, o.nombreCampana]); return { id: 'gid://shopify/DiscountCodeNode/99', codigo: c.codigo || 'MAIL-ZZZZZ', vence: c.vence || '2026-12-17' }; },
    desactivar: async id => { cuponesFalsos.llamadas.push(['desactivar', id]); }, estado: async () => ({ usos: 4, estado: 'ACTIVE' }) };
  const plantilla = (await call(sql, 'mk-diseno', { accion: 'guardar', name: 'Con cupón', subject: 'Tu cupón', preheader: 'Descuento', bloques: [{ tipo: 'titulo', texto: 'Un regalo para ti' }, { tipo: 'cupon', descuento: 'porcentaje', valor: 10, dias: 5, cta: { texto: 'Usar mi cupón', url: 'https://indexstore.cl' } }] })).cuerpo.template_id
    || (await sql.query(`SELECT id FROM mk_templates WHERE name = 'Con cupón'`)).rows[0].id;
  const contacto = await crearContacto(sql, 'a@x.cl'); const lista = await crearLista(sql, 'l', [contacto]);

  // El panel ofrece la configuración del cupón de la plantilla.
  const panel = (await call(sql, 'mk-panel')).cuerpo;
  assert.deepEqual(panel.plantillas.find(t => t.id === plantilla).cupon, { tipo: 'cupon', descuento: 'porcentaje', valor: 10, dias: 5, cta: { texto: 'Usar mi cupón', url: 'https://indexstore.cl/' } });

  const datos = { accion: 'guardar', name: 'Navidad', template_id: plantilla, subject: 'Tu cupón', from_name: 'IndexStore', from_email: 'ofertas@news.indexstore.cl', lists: [lista], exclude_lists: [] };
  assert.equal((await call(sql, 'mk-campanas', { ...datos, cupon: { descuento: 'porcentaje', valor: 120 } })).status, 400, 'valor inválido');
  const id = (await call(sql, 'mk-campanas', { ...datos, cupon: { descuento: 'porcentaje', valor: 10, dias: 5, codigo: 'nav10' } })).cuerpo.id;
  const guardado = (await call(sql, 'mk-panel')).cuerpo.campanas.find(c => c.id === id).cupon;
  assert.deepEqual(guardado, { descuento: 'porcentaje', valor: 10, codigo: 'NAV10', dias: 5 });

  // Sin crear el cupón en Shopify la campaña no sale.
  const sinCupon = await lanzarCampana(sql, id, { encolar: encoladorFalso(), ahora: AHORA });
  assert.equal(sinCupon.status, 400); assert.match(sinCupon.error, /crea el cupón de la campaña en Shopify/);

  // Crear: una sola vez, solo en borrador, con el nombre de la campaña.
  const creado = await call(sql, 'mk-campanas', { accion: 'cupon_crear', id }, { cupones: cuponesFalsos });
  assert.equal(creado.status, 200, JSON.stringify(creado.cuerpo));
  assert.equal(creado.cuerpo.cupon.codigo, 'NAV10'); assert.equal(creado.cuerpo.cupon.vence, '2026-12-17'); assert.ok(creado.cuerpo.cupon.shopify_id);
  assert.deepEqual(cuponesFalsos.llamadas[0].slice(2), ['Navidad']);
  assert.equal((await call(sql, 'mk-campanas', { accion: 'cupon_crear', id }, { cupones: cuponesFalsos })).status, 409);
  // Ya creado: guardar la campaña no lo cambia.
  await call(sql, 'mk-campanas', { ...datos, id, cupon: { descuento: 'monto', valor: 9999 } });
  assert.equal((await call(sql, 'mk-panel')).cuerpo.campanas.find(c => c.id === id).cupon.valor, 10);

  // La prueba y el HTML congelado llevan el código real.
  const enviados = [];
  const prueba = await call(sql, 'mk-campana-probar', { id, para: 'yo@daxis.cl' }, { enviar: async m => { enviados.push(m); } });
  assert.equal(prueba.status, 200, JSON.stringify(prueba.cuerpo));
  assert.ok(enviados[0].html.includes('NAV10') && enviados[0].html.includes('10% de descuento en todo el catálogo') && enviados[0].html.includes('Válido hasta el 17 de diciembre de 2026'));

  const lanzada = await lanzarCampana(sql, id, { encolar: encoladorFalso(), ahora: AHORA });
  assert.equal(lanzada.status ?? 200, 200, JSON.stringify(lanzada));
  const html = (await sql.query('SELECT html_snapshot FROM mk_campaigns WHERE id = $1', [id])).rows[0].html_snapshot;
  assert.ok(html.includes('NAV10'));

  // Reporte con los usos del cupón; desactivar.
  const rep = (await call(sql, 'mk-campana-reporte', undefined, { query: { id }, cupones: cuponesFalsos })).cuerpo;
  assert.deepEqual([rep.cupon.codigo, rep.cupon.usos, rep.cupon.creado, rep.cupon.descuento], ['NAV10', 4, true, 'porcentaje']);
  assert.equal((await call(sql, 'mk-campanas', { accion: 'cupon_desactivar', id }, { cupones: cuponesFalsos })).status, 200);
  assert.equal((await call(sql, 'mk-campanas', { accion: 'cupon_desactivar', id }, { cupones: cuponesFalsos })).status, 409);

  // Duplicar copia la configuración sin el código ni el id de Shopify.
  const copia = (await call(sql, 'mk-campanas', { accion: 'duplicar', id })).cuerpo.id;
  const c2 = (await call(sql, 'mk-panel')).cuerpo.campanas.find(c => c.id === copia).cupon;
  assert.deepEqual(c2, { descuento: 'porcentaje', valor: 10, dias: 5 });
  await cerrar();
});

test('lanzar: un cupón vencido o desactivado frena el envío; una plantilla sin cupón no lo exige; el HTML propio usa {{cupon_*}}', async () => {
  const { sql, cerrar } = await crearBase();
  const contacto = await crearContacto(sql, 'a@x.cl'); const lista = await crearLista(sql, 'l', [contacto]);
  const html = '<html><body><p>Tu código: {{cupon_codigo}} ({{cupon_descuento}}) hasta {{cupon_vence}}</p></body></html>';
  const t = (await call(sql, 'mk-plantillas', { accion: 'guardar', name: 'HTML con cupón', subject: 'Hola', preheader: '', html })).cuerpo.id;
  const base = { accion: 'guardar', name: 'C', template_id: t, subject: 'Hola', from_name: 'IndexStore', from_email: 'ofertas@news.indexstore.cl', lists: [lista], exclude_lists: [] };
  const id = (await call(sql, 'mk-campanas', { ...base, cupon: { descuento: 'monto', valor: 3000, vence: '2026-12-30', codigo: 'HTML3' } })).cuerpo.id;
  assert.equal((await lanzarCampana(sql, id, { encolar: encoladorFalso(), ahora: AHORA })).status, 400, 'sin crear en Shopify');
  await sql.query(`UPDATE mk_campaigns SET cupon = cupon || '{"shopify_id":"g","vence":"2026-12-01"}'::jsonb WHERE id = $1`, [id]);
  const vencido = await lanzarCampana(sql, id, { encolar: encoladorFalso(), ahora: AHORA });
  assert.equal(vencido.status, 400); assert.match(vencido.error, /venció el 2026-12-01/);
  await sql.query(`UPDATE mk_campaigns SET cupon = cupon || '{"vence":"2026-12-30"}'::jsonb WHERE id = $1`, [id]);
  const r = await lanzarCampana(sql, id, { encolar: encoladorFalso(), ahora: AHORA });
  assert.equal(r.status ?? 200, 200, JSON.stringify(r));
  const congelado = (await sql.query('SELECT html_snapshot FROM mk_campaigns WHERE id = $1', [id])).rows[0].html_snapshot;
  assert.ok(congelado.includes('Tu código: HTML3 ($3.000 de descuento en todo el catálogo) hasta 30 de diciembre de 2026'));

  const sinBloque = (await call(sql, 'mk-plantillas', { accion: 'guardar', name: 'Sin cupón', subject: 'Hola', preheader: '', html: '<html><body><p>Hola</p></body></html>' })).cuerpo.id;
  const id2 = (await call(sql, 'mk-campanas', { ...base, template_id: sinBloque, name: 'D' })).cuerpo.id;
  assert.equal((await lanzarCampana(sql, id2, { encolar: encoladorFalso(), ahora: AHORA })).status ?? 200, 200, 'sin cupón en la plantilla no se exige');
  await cerrar();
});
