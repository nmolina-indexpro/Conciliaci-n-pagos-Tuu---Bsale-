// Página «Mi devolución» (fase 2): identificación, avance, envío y seguimiento, sobre Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await db.exec(`CREATE TABLE IF NOT EXISTS perfiles (id SERIAL PRIMARY KEY, nombre TEXT)`).catch(() => {});
  await asegurarTablaUsuarios(sql).catch(async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`);
  });
  await T.asegurarTablasTickets(sql);
  return { db, sql };
}
const autor = { id: null, nombre: 'Prueba' };
import * as D from '../../lib/devolucion-publica.js';
import { informePostventa } from '../../lib/postventa-logistica.js';

const pedido = (entregado) => ({ data: { orders: { nodes: [{ id: 'gid://shopify/Order/77', name: '#10234', email: 'ana@correo.cl', phone: null, shippingAddress: { phone: '+56911112222' },
  lineItems: { nodes: [{ title: 'Cargador 65W', sku: 'CAR-65' }] }, fulfillments: [{ deliveredAt: entregado }] }] } } });
const gql = async () => pedido(new Date().toISOString());
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
const JPG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1]).toString('base64');

test('los datos del pedido solo se muestran si el contacto coincide', async () => {
  const { sql } = await crearBase();
  const ok = await D.buscarCompra(sql, { pedido: '#10234', contacto: 'ANA@correo.cl' }, { gql });
  assert.equal(ok.verificado, true); assert.deepEqual(ok.productos, ['Cargador 65W']);
  const otro = await D.buscarCompra(sql, { pedido: '10234', contacto: 'otra@correo.cl' }, { gql });
  assert.equal(otro.verificado, false); assert.deepEqual(otro.productos, []);
  assert.ok((await D.buscarCompra(sql, { pedido: '10234', contacto: '123' }, { gql })).error);
});

test('el retracto en dinero se oculta solo cuando el plazo venció', () => {
  const claves = (e) => D.opcionesDe('arrepentimiento', { entregadoEn: e }).map((o) => o.clave);
  assert.ok(claves(null).includes('dinero'));
  assert.ok(claves(new Date().toISOString()).includes('dinero'));
  assert.ok(!claves(new Date(Date.now() - 30 * 86400000).toISOString()).includes('dinero'));
});

test('fuera de garantía solo queda la revisión; en boleta el retracto corre desde la fecha del documento', () => {
  const ahora = Date.parse('2026-12-23T12:00:00Z');
  const boleta = (comprado_en) => D.reglasDe({ bsale_document_id: '1', comprado_en, productos: [{ titulo: 'Cargador 65W' }] }, ahora);
  const claves = (m, r) => D.opcionesDe(m, r).map((o) => o.clave);
  assert.deepEqual(claves('arrepentimiento', boleta('2026-12-20T00:00:00Z')), ['cambio_otro', 'dinero', 'saldo']);
  assert.deepEqual(claves('arrepentimiento', boleta('2026-11-01T00:00:00Z')), ['cambio_otro', 'saldo']);
  const vieja = boleta('2026-01-10T00:00:00Z');
  assert.deepEqual([claves('modelo', vieja), claves('falla', vieja), claves('arrepentimiento', vieja)], [['tecnico'], ['revision'], []]);
});

test('quien no termina queda en el informe; al enviar se crea el ticket y puede seguirlo', async () => {
  const { db, sql } = await crearBase();
  const b = await D.buscarCompra(sql, { pedido: '10234', contacto: 'ana@correo.cl' }, { gql });
  assert.ok((await D.guardarAvance(sql, { id: b.id, motivo: 'falla', opcion: 'cambio' })).ok);
  let i = await informePostventa(sql, { desde: hoy(), hasta: hoy() });
  assert.equal(i.sinTerminar.length, 1); assert.equal(i.sinTerminar[0].paso, 3);

  const envio = { id: b.id, motivo: 'falla', opcion: 'cambio', nombre: 'Ana', mensaje: 'No carga', entrega: 'tienda', acepta: true, fotos: [{ datos: JPG }] };
  assert.ok((await D.enviarSolicitud(sql, { ...envio, acepta: false })).error);
  const r = await D.enviarSolicitud(sql, envio);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await D.enviarSolicitud(sql, envio)).duplicado, true);
  const { rows } = await db.query('SELECT t.id, p.etapa, p.sku, p.shopify_order_id, p.causa FROM tickets t JOIN tk_postventa p ON p.ticket_id = t.id');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].etapa, rows[0].sku, rows[0].shopify_order_id, rows[0].causa], ['solicitada', 'CAR-65', '77', null]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_adjuntos')).rows[0].n, 1);
  i = await informePostventa(sql, { desde: hoy(), hasta: hoy() });
  assert.equal(i.sinTerminar.length, 0);
  const otra = await D.buscarCompra(sql, { pedido: '10234', contacto: 'ana@correo.cl' }, { gql });
  assert.equal(otra.caso.numero, r.numero);
  assert.equal((await D.buscarCompra(sql, { pedido: '10234', contacto: 'intruso@correo.cl' }, { gql })).caso, null);
  assert.ok((await D.guardarAvance(sql, { id: 'x', motivo: 'falla' })).error);
});

test('venta en tienda: la boleta de Bsale vale solo si el contacto coincide; con varios productos hay que marcar', async () => {
  const { db, sql } = await crearBase();
  const bsaleGet = async (ruta) => ruta.startsWith('/documents.json')
    ? { items: [{ id: 5, number: 4321, state: 0, document_type: { name: 'BOLETA ELECTRÓNICA' }, client: { firstName: 'Ana', lastName: 'Rojas', code: '11.111.111-1', email: 'ana@correo.cl' } }] }
    : ruta.includes('details') ? { items: [{ variant: { code: 'A', description: '65W', product: { id: 1 } } }, { variant: { code: 'B', description: 'Cable' } }] } : { name: 'Cargador' };
  assert.equal((await D.buscarCompra(sql, { pedido: '4321', contacto: 'otra@correo.cl' }, { bsaleGet })).verificado, false);
  // El correo puede estar solo en los atributos adicionales de la ficha de Bsale.
  const soloAtributo = async (ruta) => ruta.startsWith('/documents.json')
    ? { items: [{ id: 6, number: 4400, state: 0, document_type: { name: 'BOLETA ELECTRÓNICA T' }, client: { id: 9, firstName: 'Ana', email: '' } }] }
    : ruta.includes('attributes') ? { items: [{ name: 'Correo electrónico', value: ' Ana@Correo.cl ' }] } : ruta.includes('details') ? { items: [] } : {};
  assert.equal((await D.buscarCompra(sql, { pedido: '4400', tipo: 'boleta', contacto: 'ana@correo.cl' }, { bsaleGet: soloAtributo })).verificado, true);
  assert.equal((await D.buscarCompra(sql, { pedido: '4400', tipo: 'boleta', contacto: 'otra@correo.cl' }, { bsaleGet: soloAtributo })).verificado, false);
  const b = await D.buscarCompra(sql, { pedido: '4321', contacto: 'ana@correo.cl' }, { bsaleGet });
  assert.equal(b.nombre, 'Ana Rojas'); assert.deepEqual(b.productos, ['Cargador 65W', 'Cable']);
  const envio = { id: b.id, motivo: 'falla', opcion: 'cambio', nombre: 'Ana', mensaje: 'No carga', entrega: 'tienda', acepta: true };
  assert.match((await D.enviarSolicitud(sql, envio)).error, /producto/);
  assert.ok((await D.enviarSolicitud(sql, { ...envio, productos: ['Cargador 65W', 'Cable', 'inventado'] })).ok);
  const t = (await db.query('SELECT t.descripcion, p.numero_documento, p.sku FROM tickets t JOIN tk_postventa p ON p.ticket_id = t.id')).rows[0];
  assert.match(t.descripcion, /Cargador 65W · Cable/); assert.equal(t.numero_documento, '4321'); assert.equal(t.sku, null);
  // Eligiendo boleta no se busca por número de pedido web, y una factura con ese número no calza.
  const consultas = [];
  const gql = async (_q, v) => { consultas.push(v.q); return { data: { orders: { nodes: [] } } }; };
  assert.equal((await D.buscarCompra(sql, { tipo: 'factura', pedido: '4321', contacto: 'ana@correo.cl' }, { bsaleGet, gql })).verificado, false);
  assert.deepEqual(consultas, ['tag:FA-4321']);
  assert.equal((await D.buscarCompra(sql, { tipo: 'boleta', pedido: '4321', contacto: 'ana@correo.cl' }, { bsaleGet, gql })).verificado, true);
  // El RUT del documento también valida la compra; otro RUT no.
  assert.equal(D.normalizarRut('11.111.111-k'), '11111111K');
  assert.equal((await D.buscarCompra(sql, { tipo: 'boleta', pedido: '4321', contacto: '111111111' }, { bsaleGet })).verificado, true);
  const ajeno = await D.buscarCompra(sql, { tipo: 'boleta', pedido: '4321', contacto: '22.222.222-K' }, { bsaleGet });
  assert.equal(ajeno.verificado, false); assert.equal(ajeno.pideContacto, true);
  assert.match((await D.enviarSolicitud(sql, { id: ajeno.id, motivo: 'falla', opcion: 'cambio', nombre: 'Ana', mensaje: 'x', entrega: 'tienda', acepta: true })).error, /responderte/);
  // Envíos y servicios no son devolvibles.
  assert.deepEqual(['Bluexpress - Express', 'Limpieza Notebook', 'Reparación de placa', 'Cargador 65W', 'Kit de limpieza'].map(D.noSeDevuelve), [true, true, true, false, false]);
  // Garantía por producto y courier fuera de la lista de productos.
  const r = D.resumenCompra({ bsale_document_id: '5', nombre: 'ANA ROJAS', comprado_en: '2026-01-10T00:00:00.000Z', envio: 'Bluexpress',
    productos: [{ titulo: 'Pantalla 15.6' }, { titulo: 'Cargador 65W' }, { titulo: 'Batería', marca: 'Daxis' }] }, Date.parse('2026-12-01'));
  assert.equal(r.saludo, 'Ana'); assert.equal(r.fecha, '10-01-2026');
  assert.deepEqual(r.garantias.map((g) => [g.meses, g.vigente]), [[12, true], [6, false], [12, true]]);
});
