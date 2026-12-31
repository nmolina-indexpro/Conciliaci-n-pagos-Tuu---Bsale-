// Compradores de Shopify de un rango de fechas: qué pedidos cuentan, devoluciones, sin repetir la otra lista y tandas. Shopify va simulado. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { clasificarPedido, importarPedidosShopify } from '../../lib/mailing/shopify-pedidos.js';
import { NOTA_CREDITO_DETALLE } from '../../lib/mailing/bsale-clientes.js';

const ENV = { SHOPIFY_STORE_DOMAIN: 'x.myshopify.com', SHOPIFY_CLIENT_ID: 'id', SHOPIFY_CLIENT_SECRET: 's' };
const RANGO = { desde: '2026-01-01', hasta: '2026-12-31' };
const pedido = (email, extra = {}) => ({ email, test: false, cancelledAt: null, displayFinancialStatus: 'PAID', customer: { firstName: 'N', lastName: 'A', emailMarketingConsent: { marketingState: 'NOT_SUBSCRIBED' } }, ...extra });

// Shopify falso: pagina de a `porPagina` y responde aparte la consulta de devueltos.
function shopifyFalso(pedidos, porPagina = 100) {
  const consultas = [];
  const fetchFn = async (url, opciones) => {
    if (url.endsWith('/admin/oauth/access_token')) return { ok: true, json: async () => ({ access_token: 't' }) };
    const { query, variables } = JSON.parse(opciones.body);
    consultas.push(variables.q);
    if (!/orders\(/.test(query)) return { ok: true, json: async () => ({ data: { ordersCount: { count: pedidos.length } } }) };
    const lista = /financial_status/.test(variables.q) ? pedidos.filter(p => /REFUNDED/.test(p.displayFinancialStatus)) : pedidos;
    const desde = Number(variables.cursor || 0);
    return { ok: true, json: async () => ({ data: { orders: { nodes: lista.slice(desde, desde + porPagina), pageInfo: { hasNextPage: desde + porPagina < lista.length, endCursor: String(desde + porPagina) } } } }) };
  };
  return { fetchFn, consultas };
}
const nuevaLista = async (sql, nombre) => (await sql.query('INSERT INTO mk_lists (name) VALUES ($1) RETURNING id', [nombre])).rows[0].id;
const miembros = async (sql, id) => (await sql.query('SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1', [id])).rows.map(x => x.e);

test('clasificarPedido: solo pedidos pagados, no cancelados, sin devolución y con correo utilizable', () => {
  const ok = clasificarPedido(pedido(' Ana@Ejemplo.CL '), '2026');
  assert.equal(ok.accion, 'incluir'); assert.equal(ok.email, 'ana@ejemplo.cl');
  assert.deepEqual(ok.contacto.tags, ['shopify', 'shopify-comprador', 'compra-2026']);
  assert.equal(clasificarPedido(pedido('a@b.cl', { test: true })).motivo, 'de_prueba');
  assert.equal(clasificarPedido(pedido('')).motivo, 'sin_correo');
  assert.equal(clasificarPedido(pedido('tienda@indexstore.cl')).motivo, 'sin_correo');
  assert.equal(clasificarPedido(pedido('a@b.cl', { displayFinancialStatus: 'PARTIALLY_REFUNDED' })).motivo, 'devueltos');
  assert.equal(clasificarPedido(pedido('a@b.cl', { cancelledAt: '2026-02-01T00:00:00Z' })).motivo, 'cancelados');
  assert.equal(clasificarPedido(pedido('a@b.cl', { displayFinancialStatus: 'PENDING' })).motivo, 'sin_pago');
  assert.equal(clasificarPedido(pedido('a@b.cl', { customer: { emailMarketingConsent: { marketingState: 'UNSUBSCRIBED' } } })).accion, 'baja');
});

test('importar pedidos: no repite la otra lista, deja fuera devueltos, notas de crédito y bajas, y une el mismo correo', async () => {
  const { sql, cerrar } = await crearBase();
  const bsale = await nuevaLista(sql, 'Bsale 2026'), destino = await nuevaLista(sql, 'Shopify 2026');
  await sql.query(`INSERT INTO mk_contacts (email, source, status) VALUES ('enbsale@ejemplo.cl', 'bsale', 'subscribed'), ('antes@ejemplo.cl', 'shopify', 'subscribed')`);
  await sql.query(`INSERT INTO mk_list_members (list_id, contact_id) SELECT $1, id FROM mk_contacts WHERE email = 'enbsale@ejemplo.cl'`, [bsale]);
  await sql.query(`INSERT INTO mk_list_members (list_id, contact_id) SELECT $1, id FROM mk_contacts`, [destino]); // una importación anterior dejó uno repetido
  await sql.query(`INSERT INTO mk_suppressions (email, reason, detail) VALUES ('nc@ejemplo.cl', 'manual', $1)`, [NOTA_CREDITO_DETALLE]);
  const { fetchFn } = shopifyFalso([
    pedido('nuevo@ejemplo.cl'), pedido('NUEVO@ejemplo.cl'), pedido('ENBSALE@ejemplo.cl'), pedido('nc@ejemplo.cl'),
    pedido('devolvio@ejemplo.cl'), pedido('devolvio@ejemplo.cl', { displayFinancialStatus: 'REFUNDED' }),
    pedido('baja@ejemplo.cl', { customer: { emailMarketingConsent: { marketingState: 'UNSUBSCRIBED' } } }),
  ], 2);
  const r = await importarPedidosShopify(sql, { ...RANGO, lista_id: destino, excluir_lista_id: bsale }, { env: ENV, fetchFn });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.terminado, true); assert.equal(r.total, 7); assert.equal(r.revisados, 7);
  assert.equal(r.ya_en_otra_lista, 1); assert.equal(r.con_nota_credito, 1); assert.equal(r.con_devolucion, 1); assert.equal(r.bajas_shopify, 1); assert.equal(r.quitados, 1);
  assert.deepEqual(await miembros(sql, destino), ['antes@ejemplo.cl', 'nuevo@ejemplo.cl']);
  assert.deepEqual(await miembros(sql, bsale), ['enbsale@ejemplo.cl']);
  await cerrar();
});

test('importar pedidos: valida listas y fechas, y el recurso exige una lista', async () => {
  const { sql, cerrar } = await crearBase();
  const id = await nuevaLista(sql, 'L');
  const { fetchFn } = shopifyFalso([]);
  assert.match((await importarPedidosShopify(sql, { ...RANGO, lista_id: id, excluir_lista_id: id }, { env: ENV, fetchFn })).error, /distinta/);
  assert.match((await importarPedidosShopify(sql, { lista_id: id, desde: '2026-12-31', hasta: '2026-01-01' }, { env: ENV, fetchFn })).error, /Rango de fechas/);
  assert.match((await importarPedidosShopify(sql, { ...RANGO, lista_id: '11111111-1111-4111-8111-111111111111' }, { env: ENV, fetchFn })).error, /no existe/);
  assert.equal((await despachar('mk-shopify-pedidos', { metodo: 'POST', body: {}, sql })).status, 400);
  assert.equal((await despachar('mk-shopify-pedidos', { metodo: 'GET', sql })).status, 405);
  await cerrar();
});
