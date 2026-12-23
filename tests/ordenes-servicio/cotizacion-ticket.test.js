// Cotización de Bsale creada desde un ticket: se valida, se emite una sola vez, queda anotada y su PDF adjunto. Bsale es simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-cotizacion.js';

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
  await C.asegurarTablaTicketCotizaciones(sql);
  return { db, sql };
}
const yo = { id: null, nombre: 'Ejecutivo Prueba' };
const crearTicket = async (sql) => (await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'manual', asunto: 'No enciende', cliente: { nombre: 'Ana Pérez', email: 'ana@correo.cl' } }, yo)).ticket.id;

function bsaleSimulado({ rechazarObservacion = false, caido = false } = {}) {
  const enviados = [];
  const res = (status, cuerpo) => ({ ok: status < 300, status, json: async () => cuerpo, text: async () => JSON.stringify(cuerpo) });
  const bsale = async (ruta, init = {}) => {
    if (ruta.startsWith('/document_types')) return res(200, { items: [{ id: 9, name: 'COTIZACIÓN', state: 0 }] });
    if (ruta.startsWith('/offices')) return res(200, { items: [{ id: 1, state: 0 }] });
    if (ruta.startsWith('/clients')) return res(200, { items: [] });
    if (ruta.startsWith('/variants')) return res(200, { items: ruta.includes('BAT1') ? [{ id: 55 }] : [] });
    if (ruta === '/documents.json') {
      if (caido) throw new Error('timeout');
      const c = JSON.parse(init.body);
      enviados.push(c);
      if (rechazarObservacion && c.observation) return res(400, { error: 'observation' });
      return res(201, { id: 1000 + enviados.length, number: 500 + enviados.length, totalAmount: 61980, urlPdf: 'https://bsale/x.pdf', urlPublicView: 'https://bsale/v' });
    }
    throw new Error('ruta no esperada ' + ruta);
  };
  return { bsale, enviados };
}
const descargar = async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 prueba').buffer });
const pedido = (extra = {}) => ({
  clave: 'clave-de-prueba-1', dias: 15, nota: 'Incluye instalación',
  cliente: { rut: '11.111.111-1', nombre: 'Ana Pérez', email: 'ana@correo.cl' },
  lineas: [{ sku: 'BAT1', descripcion: 'Batería', cantidad: 1, precio: 49990 }, { sku: '', descripcion: 'Instalación', cantidad: 1, precio: 11990 }],
  ...extra,
});

test('crea la cotización en Bsale, la anota en el ticket y adjunta el PDF', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleSimulado();
  const r = await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale, descargar });
  assert.equal(r.ok, true);
  assert.equal(r.cotizacion.numero, '501');
  assert.ok(r.cotizacion.adjunto_id);
  const [doc] = enviados;
  assert.equal(doc.declareSii, 0);
  assert.equal(doc.sendEmail, 0);
  assert.equal(doc.expirationDate - doc.emissionDate, 15 * 86400);
  assert.deepEqual(doc.details[0], { variantId: 55, netUnitValue: 42008.4, quantity: 1, taxId: '[1]' });
  assert.equal(doc.details[1].comment, 'Instalación');
  assert.equal(doc.client.code, '11111111-1');
  assert.match(doc.observation, /^Ticket #\d+ · .*Incluye instalación$/);
  const t = await T.leerTicket(sql, id);
  assert.equal(t.cliente.rut.replace(/\D/g, ''), '111111111');
  assert.ok(t.adjuntos.some((a) => a.nombre === 'Cotización N°501.pdf'));
  assert.ok(t.eventos.some((e) => /Cotización N° 501 creada/.test(e.contenido || '')));
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM tk_salida')).rows[0].n, 0, 'no se envía nada al cliente');
});

test('la misma solicitud repetida no crea otra cotización', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleSimulado();
  const a = await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale, descargar });
  const b = await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale, descargar });
  assert.equal(b.cotizacion.id, a.cotizacion.id);
  assert.equal(enviados.length, 1);
});

test('si Bsale rechaza la observación reintenta sin ella; si no responde, no deja repetir a ciegas', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const conRechazo = bsaleSimulado({ rechazarObservacion: true });
  assert.equal((await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale: conRechazo.bsale, descargar })).ok, true);
  assert.equal(conRechazo.enviados.length, 2);
  assert.equal(conRechazo.enviados[1].observation, undefined);

  const caido = bsaleSimulado({ caido: true });
  const p = pedido({ clave: 'clave-de-prueba-2' });
  assert.equal((await C.crearCotizacionTicket(sql, id, p, yo, { bsale: caido.bsale, descargar })).status, 502);
  assert.equal((await C.crearCotizacionTicket(sql, id, p, yo, { bsale: caido.bsale, descargar })).status, 409);
});

test('valida RUT, líneas y precios antes de tocar Bsale', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleSimulado();
  for (const malo of [{ cliente: { rut: '11.111.111-2', nombre: 'Ana' } }, { lineas: [] }, { lineas: [{ descripcion: 'x', cantidad: 1, precio: 0 }] }, { lineas: [{ descripcion: 'x', cantidad: 1.5, precio: 100 }] }]) {
    const r = await C.crearCotizacionTicket(sql, id, pedido(malo), yo, { bsale, descargar });
    assert.equal(r.status, 400, JSON.stringify(malo));
  }
  assert.equal(enviados.length, 0);
});

test('propone el servicio y el presupuesto de la orden de servicio', () => {
  assert.deepEqual(C.lineasSugeridas({ orden: { servicio_codigo: 'SER-1', servicio_nombre: 'Limpieza', servicio_precio_clp: 25000, presupuesto_clp: 30000 } }),
    [{ sku: 'SER-1', descripcion: 'Limpieza', cantidad: 1, precio: 30000 }]);
  assert.equal(C.lineasSugeridas({ orden: { equipo_tipo: 'Notebook', marca: 'HP', presupuesto_clp: 15000 } })[0].descripcion, 'Servicio técnico: Notebook HP');
  assert.deepEqual(C.lineasSugeridas({}), []);
});
