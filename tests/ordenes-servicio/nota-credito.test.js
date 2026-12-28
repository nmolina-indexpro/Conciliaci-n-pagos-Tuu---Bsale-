// Nota de crédito de un ticket de postventa: se localiza en Bsale desde la boleta (o por el cliente si no hay boleta) y se vincula. Bsale es simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as P from '../../lib/tickets-postventa.js';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaUsuarios(sql).catch(async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`);
  });
  await T.asegurarTablasTickets(sql);
  return { db, sql };
}
const yo = { id: null, nombre: 'Ejecutivo Prueba' };
async function crearTicket(sql, { documento, rut } = {}) {
  const id = (await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Cargador con falla', cliente: { nombre: 'Ana Pérez', email: 'ana@correo.cl' } }, yo)).ticket.id;
  if (rut) await sql.query('UPDATE tk_clientes SET rut = $1', [rut]);
  await sql.query('INSERT INTO tk_postventa (ticket_id) VALUES ($1) ON CONFLICT (ticket_id) DO NOTHING', [id]);
  if (documento) await sql.query('UPDATE tk_postventa SET numero_documento = $2 WHERE ticket_id = $1', [id, documento]);
  return id;
}

const emision = Math.floor(Date.now() / 1000);
const BOLETA = { id: 900, number: 45000, emissionDate: emision, totalAmount: 30000, state: 0, urlPublicView: 'https://bsale/b', document_type: { name: 'BOLETA ELECTRÓNICA' }, client: { id: 7, email: 'ana@correo.cl', firstName: 'Ana', lastName: 'Pérez' } };
const NC = { id: 901, number: 5000, emissionDate: emision, totalAmount: 28000, state: 0, urlPublicView: 'https://bsale/nc', document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA' }, client: { code: '12345678-k' } };

function bsaleSimulado({ devoluciones = [], delCliente = [] } = {}) {
  const rutas = [];
  const bsaleGet = async (ruta) => {
    rutas.push(ruta);
    if (ruta.startsWith('/returns.json')) return { items: devoluciones };
    if (ruta.startsWith('/clients.json')) return { items: [] };
    if (ruta.startsWith('/documents.json?clientcode=')) return { items: delCliente };
    if (ruta.startsWith('/documents/901.json')) return NC;
    if (ruta.startsWith('/documents.json?number=45000')) return { items: [BOLETA] };
    if (ruta.startsWith('/documents.json?number=5000')) return { items: [NC] };
    throw new Error('ruta no esperada ' + ruta);
  };
  return { bsaleGet, rutas };
}

test('la nota de crédito se localiza por la devolución de la boleta y, al vincularla, queda con su enlace', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql, { documento: '45000' });
  const { bsaleGet, rutas } = bsaleSimulado({ devoluciones: [
    { id: 1, reference_document: { id: '900' }, credit_note: { id: '901' } },
    { id: 2, reference_document: { id: '777' }, credit_note: { id: '999', number: 4999, state: 0 } }, // de otro documento: no cuenta
  ] });
  const ficha = await P.fichaPostventa(sql, id, { gql: null, bsaleGet });
  assert.ok(rutas.some((r) => r.startsWith('/returns.json?referencedocumentid=900')));
  assert.equal(ficha.notas_credito.length, 1);
  assert.equal(ficha.notas_credito[0].numero, '5000');
  assert.equal(ficha.notas_credito[0].url, 'https://bsale/nc');
  assert.match(ficha.notas_credito[0].documento, /N° 45000/);

  const r = await P.registrarNotaCredito(sql, id, '5000', { bsaleGet }, yo);
  assert.equal(r.ok, true);
  const despues = await P.fichaPostventa(sql, id, { gql: null, bsaleGet });
  assert.equal(despues.nota_credito_numero, '5000');
  assert.equal(despues.nota_credito.url, 'https://bsale/nc');
});

test('sin boleta se ofrecen las notas de crédito del cliente por RUT, solo las posteriores al caso', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql, { documento: '45000', rut: '12.345.678-K' });
  const vieja = { ...NC, id: 902, number: 100, emissionDate: emision - 90 * 86400 };
  const ajena = { ...NC, id: 903, number: 101, client: { code: '11111111-1' } };
  const { bsaleGet } = bsaleSimulado({ delCliente: [NC, vieja, ajena] });
  const sinBoleta = async (ruta) => (ruta.startsWith('/documents.json?number=45000') ? { items: [] } : bsaleGet(ruta));
  const ficha = await P.fichaPostventa(sql, id, { gql: null, bsaleGet: sinBoleta });
  assert.deepEqual(ficha.notas_credito.map((x) => [x.numero, x.porCliente]), [['5000', true]]);
});

test('si la búsqueda de la nota de crédito falla, el resto de la ficha se muestra igual', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql, { documento: '45000' });
  const { bsaleGet } = bsaleSimulado();
  const ficha = await P.fichaPostventa(sql, id, { gql: null, bsaleGet: async (r) => { if (r.startsWith('/returns')) throw new Error('timeout'); return bsaleGet(r); } });
  assert.equal(ficha.documentos.length, 1);
  assert.match(ficha.errores.bsale, /nota de crédito/);
});

// Caso real que motivó la regla: el cliente escribió mal un dígito y ese número era la boleta de otra persona.
const AJENA = { id: 800, number: 45009, emissionDate: emision + 2 * 86400, totalAmount: 12000, state: 0, urlPublicView: 'https://bsale/ajena', document_type: { name: 'BOLETA ELECTRÓNICA' }, client: { id: 8, email: 'otra@correo.cl', firstName: 'Pedro', lastName: 'Soto' } };

function bsaleConDigitoMalo() {
  const rutas = [];
  const bsaleGet = async (ruta) => {
    rutas.push(ruta);
    if (ruta.startsWith('/documents.json?number=45009')) return { items: [AJENA] };
    if (ruta.startsWith('/clients.json?email=ana%40correo.cl')) return { items: [{ id: 7, email: 'ana@correo.cl' }] };
    if (ruta.startsWith('/documents.json?clientid=7')) return { items: [BOLETA, AJENA] }; // AJENA: como si Bsale ignorara el filtro
    if (ruta.startsWith('/returns.json?referencedocumentid=900')) return { items: [{ id: 1, reference_document: { id: '900' }, credit_note: { id: '901' } }] };
    if (ruta.startsWith('/returns.json')) return { items: [{ id: 2, reference_document: { id: '800' }, credit_note: { id: '950', number: 5009, state: 0 } }] };
    if (ruta.startsWith('/documents/901.json')) return NC;
    if (ruta.startsWith('/documents.json?number=5009')) return { items: [{ ...NC, id: 950, number: 5009, client: AJENA.client }] };
    throw new Error('ruta no esperada ' + ruta);
  };
  return { bsaleGet, rutas };
}

test('una boleta de otra persona no se asocia: se avisa y se muestran las compras del cliente', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  await sql.query("UPDATE tk_postventa SET numero_pedido = '45009' WHERE ticket_id = $1", [id]);
  const { bsaleGet, rutas } = bsaleConDigitoMalo();
  const ficha = await P.fichaPostventa(sql, id, { gql: null, bsaleGet });
  assert.deepEqual(ficha.documentos, []);
  assert.deepEqual(ficha.descartados.map((x) => [x.numero, x.de, x.posterior]), [['45009', 'Pedro Soto', true]]);
  assert.ok(!JSON.stringify(ficha).includes('https://bsale/ajena'));
  assert.ok(!rutas.some((r) => r.startsWith('/returns.json?referencedocumentid=800')));
  assert.deepEqual(ficha.documentos_cliente.map((x) => x.numero), ['45000']);
  assert.deepEqual(ficha.notas_credito.map((x) => [x.numero, x.porCliente]), [['5000', true]]);
  const { rows } = await sql.query('SELECT numero_documento, bsale_document_id FROM tk_postventa WHERE ticket_id = $1', [id]);
  assert.deepEqual(rows[0], { numero_documento: null, bsale_document_id: null });
});

test('registrar a mano la nota de crédito de otra persona pide confirmación', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsaleGet } = bsaleConDigitoMalo();
  const r = await P.registrarNotaCredito(sql, id, '5009', { bsaleGet }, yo);
  assert.match(r.confirmar, /Pedro Soto/);
  const { rows } = await sql.query('SELECT nota_credito_numero FROM tk_postventa WHERE ticket_id = $1', [id]);
  assert.equal(rows[0].nota_credito_numero, null);
  assert.equal((await P.registrarNotaCredito(sql, id, '5009', { bsaleGet }, yo, true)).ok, true);
});

test('un pedido de Shopify de otra persona no se muestra ni se guarda', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  await sql.query("UPDATE tk_postventa SET numero_pedido = '45009' WHERE ticket_id = $1", [id]);
  const pedido = { id: 'gid://shopify/Order/55', name: '#45009', email: 'otra@correo.cl', tags: ['BO-45009'], shippingAddress: { name: 'Pedro Soto' }, lineItems: { nodes: [{ title: 'Cargador', sku: 'X1', quantity: 1 }] } };
  const gql = async () => ({ data: { orders: { nodes: [pedido] } } });
  const ficha = await P.fichaPostventa(sql, id, { gql, bsaleGet: bsaleConDigitoMalo().bsaleGet });
  assert.equal(ficha.pedido, null);
  assert.deepEqual(ficha.descartados.map((x) => x.tipo), ['Pedido']); // no se repite como boleta: el número era el del pedido
  assert.deepEqual(ficha.documentos, []);
  const { rows } = await sql.query('SELECT shopify_order_id, sku FROM tk_postventa WHERE ticket_id = $1', [id]);
  assert.deepEqual(rows[0], { shopify_order_id: null, sku: null });
});

test('relación con el cliente: basta un dato que coincida; sin datos para comparar no se afirma nada', () => {
  const c = { nombre: 'Ana María Pérez', email: 'ana@correo.cl', telefono: '+56 9 1111 2222' };
  assert.equal(P.relacionConCliente({ email: 'ANA@correo.cl' }, c), 'suyo');
  assert.equal(P.relacionConCliente({ email: 'x@y.cl', telefonos: ['911112222'] }, c), 'suyo');
  assert.equal(P.relacionConCliente({ nombre: 'ANA PEREZ' }, c), 'suyo');
  assert.equal(P.relacionConCliente({ email: 'x@y.cl', nombre: 'Pedro Soto' }, c), 'ajeno');
  assert.equal(P.relacionConCliente({ rut: '11111111-1' }, c), 'desconocido');
});

test('pedido con retiro en tienda: basta el nombre de facturación; «0» no cuenta como nota de crédito', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  await sql.query("UPDATE tk_postventa SET numero_pedido = '10001', nota_credito_numero = '0' WHERE ticket_id = $1", [id]);
  const pedido = { id: 'gid://shopify/Order/77', name: '#10001', email: 'otro@correo.cl', tags: [], billingAddress: { name: 'Ana Pérez' }, lineItems: { nodes: [] } };
  const gql = async () => ({ data: { orders: { nodes: [pedido] } } });
  const ficha = await P.fichaPostventa(sql, id, { gql, bsaleGet: bsaleSimulado().bsaleGet });
  assert.equal(ficha.pedido.nombre, '#10001');
  assert.equal(ficha.nota_credito_numero, null);
  assert.equal((await P.registrarNotaCredito(sql, id, '5000', { bsaleGet: bsaleSimulado().bsaleGet }, yo)).ok, true);
});

test('la factura a otro nombre se reconoce si de ella salió la nota de crédito registrada en el ticket', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql, { documento: '45009' });
  await sql.query("UPDATE tk_postventa SET nota_credito_numero = '5009' WHERE ticket_id = $1", [id]);
  const ficha = await P.fichaPostventa(sql, id, { gql: null, bsaleGet: bsaleConDigitoMalo().bsaleGet });
  assert.equal(ficha.descartados, undefined);
  assert.deepEqual(ficha.documentos.map((x) => [x.numero, x.sinConfirmar]), [['45009', false]]);
  assert.equal(ficha.nota_credito.numero, '5009');
  assert.equal(ficha.nota_credito.deOtro, undefined);

  await sql.query("UPDATE tk_postventa SET nota_credito_numero = '4000', bsale_document_id = NULL WHERE ticket_id = $1", [id]);
  const { bsaleGet } = bsaleConDigitoMalo();
  const otra = await P.fichaPostventa(sql, id, { gql: null, bsaleGet: async (r) => (r.startsWith('/documents.json?number=4000') ? { items: [] } : bsaleGet(r)) });
  assert.deepEqual(otra.descartados.map((x) => x.numero), ['45009']); // otra nota de crédito no la confirma
});
