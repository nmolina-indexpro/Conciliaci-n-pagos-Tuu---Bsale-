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
const BOLETA = { id: 900, number: 45000, emissionDate: emision, totalAmount: 30000, state: 0, urlPublicView: 'https://bsale/b', document_type: { name: 'BOLETA ELECTRÓNICA' } };
const NC = { id: 901, number: 5000, emissionDate: emision, totalAmount: 28000, state: 0, urlPublicView: 'https://bsale/nc', document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA' }, client: { code: '12345678-k' } };

function bsaleSimulado({ devoluciones = [], delCliente = [] } = {}) {
  const rutas = [];
  const bsaleGet = async (ruta) => {
    rutas.push(ruta);
    if (ruta.startsWith('/returns.json')) return { items: devoluciones };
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
