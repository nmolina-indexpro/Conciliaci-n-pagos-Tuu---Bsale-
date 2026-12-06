// Importación de clientes de Shopify al Mailing: quién entra, bajas de Shopify, tandas con cursor y que no reactive a nadie. Shopify va simulado. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { clasificarCliente, importarClientesShopify, NOMBRE_LISTA_SHOPIFY } from '../../lib/mailing/shopify-clientes.js';

const ENV = { SHOPIFY_STORE_DOMAIN: 'tienda.myshopify.com', SHOPIFY_CLIENT_ID: 'id', SHOPIFY_CLIENT_SECRET: 'secreto' };
const escalar = async (sql, texto, params = []) => Object.values((await sql.query(texto, params)).rows[0])[0];
const cliente = (n, estado, pedidos, extra = {}) => ({ id: `gid://shopify/Customer/${1000 + n}`, firstName: 'Nombre' + n, lastName: 'Apellido', email: `c${n}@ejemplo.cl`, numberOfOrders: String(pedidos), emailMarketingConsent: estado ? { marketingState: estado, consentUpdatedAt: '2025-03-01T10:00:00Z' } : null, ...extra });

// Shopify falso: devuelve los clientes en páginas de `porPagina` y cuenta las llamadas.
function shopifyFalso(clientes, porPagina = 2) {
  const llamadas = { paginas: 0 };
  const fetchFn = async (url, init) => {
    if (/oauth\/access_token/.test(url)) return { ok: true, json: async () => ({ access_token: 'tok' }) };
    const { query, variables } = JSON.parse(init.body);
    if (/customersCount/.test(query)) return { ok: true, json: async () => ({ data: { customersCount: { count: clientes.length } } }) };
    llamadas.paginas++;
    const desde = variables.cursor ? Number(variables.cursor) : 0;
    const nodos = clientes.slice(desde, desde + porPagina);
    const hasta = desde + nodos.length;
    return { ok: true, json: async () => ({ data: { customers: { nodes: nodos, pageInfo: { hasNextPage: hasta < clientes.length, endCursor: String(hasta) } } } }) };
  };
  return { fetchFn, llamadas };
}

test('clasificarCliente: suscritos y compradores entran; bajas se excluyen; el resto se omite', () => {
  assert.equal(clasificarCliente(cliente(1, 'SUBSCRIBED', 0)).accion, 'incluir');
  assert.equal(clasificarCliente(cliente(1, 'SUBSCRIBED', 0)).contacto.consent_source, 'shopify_suscrito');
  assert.equal(clasificarCliente(cliente(1, 'SUBSCRIBED', 0)).contacto.consent_at, '2025-03-01T10:00:00.000Z');
  const comprador = clasificarCliente(cliente(2, 'NOT_SUBSCRIBED', 3));
  assert.equal(comprador.accion, 'incluir');
  assert.deepEqual(comprador.contacto.tags, ['shopify', 'shopify-comprador']);
  assert.equal(comprador.contacto.consent_at, null);
  assert.equal(clasificarCliente(cliente(3, null, 2)).accion, 'incluir', 'sin registro de consentimiento pero con compras');
  assert.equal(clasificarCliente(cliente(4, 'UNSUBSCRIBED', 5)).accion, 'suprimir', 'la baja en Shopify manda aunque haya comprado');
  assert.equal(clasificarCliente(cliente(5, 'NOT_SUBSCRIBED', 0)).motivo, 'sin_compra_ni_suscripcion');
  assert.equal(clasificarCliente(cliente(6, 'INVALID', 4)).motivo, 'no_utilizable');
  assert.equal(clasificarCliente(cliente(7, 'SUBSCRIBED', 1, { email: null })).motivo, 'sin_correo');
  assert.equal(clasificarCliente(cliente(8, 'SUBSCRIBED', 1, { email: 'no-es-correo' })).motivo, 'sin_correo');
});

test('importar: crea la lista, trae todo por tandas con cursor y respeta bajas y contactos existentes', async () => {
  const { sql, cerrar } = await crearBase();
  const clientes = [cliente(1, 'SUBSCRIBED', 0), cliente(2, 'NOT_SUBSCRIBED', 2), cliente(3, 'UNSUBSCRIBED', 4), cliente(4, 'NOT_SUBSCRIBED', 0), cliente(5, 'SUBSCRIBED', 1), cliente(6, 'NOT_SUBSCRIBED', 1, { email: 'C2@ejemplo.cl' })];
  // c5 ya existía y se había dado de baja: no se reactiva.
  await sql.query(`INSERT INTO mk_contacts (email, source, status, unsubscribed_at) VALUES ('c5@ejemplo.cl', 'zoho_import', 'unsubscribed', now())`);
  const { fetchFn, llamadas } = shopifyFalso(clientes, 2);

  const total = { revisados: 0, suscritos: 0, compradores: 0, bajas_shopify: 0 };
  let cursor = null; let listaId = null; let vueltas = 0; let primera = null;
  for (;;) {
    const r = await importarClientesShopify(sql, { cursor, lista_id: listaId }, { env: ENV, fetchFn });
    assert.equal(r.ok, true, JSON.stringify(r));
    vueltas++; if (!primera) primera = r;
    for (const k of Object.keys(total)) total[k] += r[k];
    listaId = r.lista_id; cursor = r.cursor;
    if (r.terminado) break;
  }
  assert.equal(vueltas, 1, 'con el tiempo de sobra, una sola llamada recorre las 3 páginas');
  assert.equal(primera.total, 6);
  assert.equal(llamadas.paginas, 3);
  assert.deepEqual(total, { revisados: 6, suscritos: 2, compradores: 1, bajas_shopify: 1 }); // c6 repite el correo de c2: se cuenta una sola vez

  assert.equal(await escalar(sql, `SELECT name FROM mk_lists WHERE id = $1`, [listaId]), NOMBRE_LISTA_SHOPIFY);
  // c1, c2 (y c6 que es el mismo correo que c2) y c5 quedan en la lista; c3 (baja) y c4 (sin compras ni suscripción) no.
  const miembros = (await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [listaId])).rows.map(r => r.e);
  assert.deepEqual(miembros, ['c1@ejemplo.cl', 'c2@ejemplo.cl', 'c5@ejemplo.cl']);
  assert.equal(await escalar(sql, `SELECT status::text FROM mk_contacts WHERE email = 'c5@ejemplo.cl'`), 'unsubscribed', 'un contacto dado de baja no se reactiva');
  assert.equal(await escalar(sql, `SELECT status::text FROM mk_contacts WHERE email = 'c1@ejemplo.cl'`), 'subscribed');
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_contacts WHERE email = 'c3@ejemplo.cl'`), 0, 'quien se dio de baja en Shopify no se crea como contacto');
  assert.equal(await escalar(sql, `SELECT reason FROM mk_suppressions WHERE email = 'c3@ejemplo.cl'`), 'unsubscribe');
  assert.equal(await escalar(sql, `SELECT consent_source FROM mk_contacts WHERE email = 'c1@ejemplo.cl'`), 'shopify_suscrito');
  await cerrar();
});

test('importar: si se acaba el tiempo devuelve el cursor y la segunda llamada continúa donde quedó (sin repetir ni saltar)', async () => {
  const { sql, cerrar } = await crearBase();
  const clientes = Array.from({ length: 7 }, (_, i) => cliente(i + 1, 'SUBSCRIBED', 1));
  const { fetchFn } = shopifyFalso(clientes, 2);
  let reloj = 0; const ahora = () => (reloj += 20000); // cada consulta de reloj «gasta» 20 s: solo cabe una página por llamada
  const a = await importarClientesShopify(sql, {}, { env: ENV, fetchFn, ahora });
  assert.equal(a.terminado, false);
  assert.equal(a.revisados, 2);
  assert.ok(a.cursor);
  const b = await importarClientesShopify(sql, { cursor: a.cursor, lista_id: a.lista_id }, { env: ENV, fetchFn, ahora });
  assert.equal(b.total, null, 'el total solo se pide en la primera llamada');
  assert.equal(b.revisados, 2);
  const c = await importarClientesShopify(sql, { cursor: b.cursor, lista_id: b.lista_id }, { env: ENV, fetchFn, ahora });
  const d = await importarClientesShopify(sql, { cursor: c.cursor, lista_id: c.lista_id }, { env: ENV, fetchFn, ahora });
  assert.equal(d.terminado, true);
  assert.equal(a.revisados + b.revisados + c.revisados + d.revisados, 7);
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_list_members WHERE list_id = $1`, [a.lista_id]), 7);
  await cerrar();
});

test('importar: repetirlo no duplica y errores claros (sin configurar, lista inexistente)', async () => {
  const { sql, cerrar } = await crearBase();
  const { fetchFn } = shopifyFalso([cliente(1, 'SUBSCRIBED', 0), cliente(2, 'NOT_SUBSCRIBED', 1)], 10);
  const a = await importarClientesShopify(sql, {}, { env: ENV, fetchFn });
  const b = await importarClientesShopify(sql, {}, { env: ENV, fetchFn });
  assert.equal(a.contactos_nuevos, 2);
  assert.equal(b.contactos_nuevos, 0);
  assert.equal(b.lista_id, a.lista_id, 'reutiliza la lista por nombre');
  assert.equal(b.agregados_a_lista, 0);
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_list_members`), 2);

  const sinConfig = await importarClientesShopify(sql, {}, { env: {}, fetchFn });
  assert.equal(sinConfig.ok, false);
  assert.match(sinConfig.error, /Shopify no está configurado/);
  const sinLista = await importarClientesShopify(sql, { lista_id: '11111111-1111-4111-8111-111111111111' }, { env: ENV, fetchFn });
  assert.equal(sinLista.ok, false);
  await cerrar();
});

test('recurso mk-shopify-importar: solo POST, valida la lista y responde con el avance', async () => {
  const { sql, cerrar } = await crearBase();
  const falso = async (_sql, entrada) => ({ ok: true, terminado: true, cursor: null, lista_id: 'x', revisados: 0, entrada });
  assert.equal((await despachar('mk-shopify-importar', { metodo: 'GET', sql })).status, 405);
  const mala = await despachar('mk-shopify-importar', { metodo: 'POST', body: { lista_id: 'no-uuid' }, sql, shopify: falso });
  assert.equal(mala.status, 400);
  const buena = await despachar('mk-shopify-importar', { metodo: 'POST', body: { cursor: 'abc' }, sql, shopify: falso });
  assert.equal(buena.status, 200);
  assert.deepEqual(buena.cuerpo.entrada, { cursor: 'abc', lista_id: null });
  const error = await despachar('mk-shopify-importar', { metodo: 'POST', body: {}, sql, shopify: async () => ({ ok: false, error: 'Shopify no está configurado' }) });
  assert.equal(error.status, 400);
  await cerrar();
});
