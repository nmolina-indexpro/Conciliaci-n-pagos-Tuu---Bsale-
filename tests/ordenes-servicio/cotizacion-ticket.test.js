// Cotización de Bsale creada desde un ticket: se valida, se emite una sola vez, queda anotada y su PDF adjunto. Bsale es simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-cotizacion.js';
import * as P from '../../lib/tickets-cotizacion-pdf.js';

// Texto dibujado en un PDF de pdf-lib (cadenas en hexadecimal dentro de los flujos comprimidos).
async function textoPdf(buf) {
  const doc = await PDFDocument.load(buf);
  let texto = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream) || String(o.dict.get(PDFName.of('Subtype'))) === '/Image') continue;
    const s = zlib.inflateSync(Buffer.from(o.contents)).toString('latin1');
    for (const m of s.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) texto += Buffer.from(m[1], 'hex').toString('latin1') + '\n';
  }
  return texto;
}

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
  // El adjunto es el PDF del ERP: número de Bsale, RUT con puntos y guion, montos con punto de miles
  const { rows: [adj] } = await sql.query("SELECT contenido FROM tk_adjuntos WHERE nombre = 'Cotización N°501.pdf'");
  const texto = await textoPdf(Buffer.from(adj.contenido));
  for (const esperado of ['COTIZACIÓN N°: 501', '11.111.111-1', 'Ana Pérez', '$ 42.008,40', '$ 61.980', 'Ejecutivo Prueba', 'Incluye instalación']) assert.ok(texto.includes(esperado), esperado);
  assert.ok(!/\d,\d{3}/.test(texto), 'ningún número con coma de miles');
});

test('formatos de RUT y montos; el logo se toma del PDF de Bsale', async () => {
  assert.equal(P.formatearRut('12345678k'), '12.345.678-K');
  assert.equal(P.formatearRut('5.126.663-3'), '5.126.663-3');
  assert.equal(P.pesos(1000), '$ 1.000');
  assert.equal(P.pesos(840.34), '$ 840,34');
  // PDF "de Bsale" con un logo con transparencia
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 40, height: 10, channels: 4, background: { r: 10, g: 20, b: 200, alpha: 0.5 } } }).png().toBuffer();
  const origen = await PDFDocument.create();
  origen.addPage().drawImage(await origen.embedPng(png), { x: 0, y: 0, width: 40, height: 10 });
  const logoPdf = Buffer.from(await origen.save());
  const logo = await P.logoComoImagen(logoPdf);
  assert.equal(logo.mime, 'image/png');
  assert.equal((await sharp(logo.datos).metadata()).width, 40);
  const lineas = Array.from({ length: 30 }, (_, i) => ({ sku: 'SKU-' + i, descripcion: 'Producto con una descripción bastante larga para que ocupe dos líneas en la hoja ' + i, cantidad: 1, precio: 1190 }));
  const pdf = await P.generarPdfCotizacion({ numero: '9', emision: '2026-12-23', vence: '2026-12-30', cliente: { rut: '11111111-1', nombre: 'Ana' }, lineas, neto: 30000, iva: 5700, total: 35700, logoPdf });
  const doc = await PDFDocument.load(pdf);
  assert.ok(doc.getPageCount() > 1, 'muchas líneas pasan a otra hoja');
  assert.ok((await P.logoComoImagen(pdf)), 'el logo quedó dentro del PDF nuevo');
  assert.ok((await textoPdf(pdf)).includes('23/12/2026'));
});

test('el cliente de Bsale se busca con y sin puntos, y sus datos se completan en el PDF', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const base = bsaleSimulado();
  const buscados = [];
  const bsale = async (ruta, init) => {
    if (!ruta.startsWith('/clients')) return base.bsale(ruta, init);
    buscados.push(decodeURIComponent(ruta.split('code=')[1].split('&')[0]));
    const items = buscados.at(-1).includes('.') ? [{ id: 7, company: 'Comercial Uno', activity: 'Ventas', address: 'Calle 1', municipality: 'Ñuñoa' }] : [];
    return { ok: true, status: 200, json: async () => ({ items }) };
  };
  const r = await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale, descargar });
  assert.equal(r.ok, true);
  assert.ok(buscados.includes('11111111-1') && buscados.includes('11.111.111-1'));
  assert.equal(base.enviados[0].clientId, 7, 'no se crea un cliente duplicado');
  const { rows: [adj] } = await sql.query('SELECT contenido FROM tk_adjuntos ORDER BY id DESC LIMIT 1');
  const texto = await textoPdf(Buffer.from(adj.contenido));
  for (const esperado of ['Ventas', 'Calle 1', 'Ñuñoa']) assert.ok(texto.includes(esperado), esperado);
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

// Bsale simulado con un RUT repetido y otro genérico (datos ficticios): se puede buscar por RUT y pedir por id.
const REPETIDOS = [
  { id: 21, code: '11.111.111-1', firstName: 'Bruno', lastName: 'Soto', email: 'bruno@correo.cl', address: 'Calle Bruno 1' },
  { id: 22, code: '11.111.111-1', firstName: 'Carla', lastName: 'Rojas', email: 'carla@correo.cl', address: 'Calle Carla 2' },
  { id: 31, code: '55.555.555-5', firstName: 'Diego', lastName: 'Luna', email: 'diego@correo.cl', address: 'Calle Diego 3' },
];
function bsaleRepetidos() {
  const base = bsaleSimulado();
  const ok = (cuerpo) => ({ ok: true, status: 200, json: async () => cuerpo });
  const bsale = async (ruta, init) => {
    const uno = ruta.match(/^\/clients\/(\d+)\.json/);
    if (uno) return ok(REPETIDOS.find((c) => c.id === Number(uno[1])) || {});
    if (ruta.startsWith('/clients')) return ok({ items: REPETIDOS.filter((c) => c.code === decodeURIComponent(ruta.split('code=')[1].split('&')[0])) });
    return base.bsale(ruta, init);
  };
  return { bsale, enviados: base.enviados };
}
const consultar = async (sql, bsale, query) => {
  let cuerpo;
  const res = { status: () => res, json: (c) => { cuerpo = c; return res; }, setHeader() {}, send() { return res; } };
  await C.manejarTicketsCotizacion({ method: 'GET', query }, res, { nombre: 'Ejecutivo Prueba' }, { getSql: async () => sql, bsale });
  return cuerpo;
};

test('RUT repetido: no se toma el primero, se listan y se cotiza al elegido', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleRepetidos();
  const lista = await consultar(sql, bsale, { rut: '11.111.111-1' });
  assert.equal(lista.existe, false);
  assert.equal(lista.nombre, undefined);
  assert.deepEqual(lista.varios.map((v) => [v.id, v.email]), [[21, 'bruno@correo.cl'], [22, 'carla@correo.cl']]);
  const elegido = await consultar(sql, bsale, { rut: '11.111.111-1', cliente: '22' });
  assert.deepEqual([elegido.existe, elegido.id, elegido.nombre, elegido.direccion], [true, 22, 'Carla Rojas', 'Calle Carla 2']);

  const sinElegir = await C.crearCotizacionTicket(sql, id, pedido(), yo, { bsale, descargar });
  assert.equal(sinElegir.status, 400);
  assert.match(sinElegir.error, /elige cuál/);
  assert.equal(enviados.length, 0);

  // la reserva no queda pegada: la misma solicitud, ya con el cliente elegido, se crea
  const r = await C.crearCotizacionTicket(sql, id, pedido({ cliente: { rut: '11.111.111-1', id: 22, nombre: 'Carla Rojas' } }), yo, { bsale, descargar });
  assert.equal(r.ok, true);
  assert.equal(enviados[0].clientId, 22);
  const { rows: [fila] } = await sql.query('SELECT cliente FROM tk_cotizaciones');
  assert.equal(fila.cliente.direccion, 'Calle Carla 2');
});

test('RUT genérico: sin elegir no se usa la ficha de nadie', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleRepetidos();
  const lista = await consultar(sql, bsale, { rut: '55.555.555-5' });
  assert.equal(lista.existe, false);
  assert.equal(lista.generico, true);
  assert.equal(lista.varios.length, 1, 'aunque haya uno solo, se elige');

  const cliente = { rut: '55.555.555-5', nombre: 'Persona Extranjera', email: 'extranjera@correo.cl' };
  assert.equal((await C.crearCotizacionTicket(sql, id, pedido({ cliente }), yo, { bsale, descargar })).ok, true);
  assert.equal(enviados[0].clientId, undefined);
  assert.equal(enviados[0].client, undefined);
  const { rows: [fila] } = await sql.query('SELECT cliente FROM tk_cotizaciones');
  assert.equal(fila.cliente.nombre, 'Persona Extranjera');
  assert.equal(fila.cliente.direccion, '');
  assert.equal((await T.leerTicket(sql, id)).cliente.rut || '', '', 'un RUT genérico no se guarda en la ficha del cliente');
});

test('un cliente elegido cuyo RUT ya no calza no se usa', async () => {
  const { sql } = await crearBase();
  const id = await crearTicket(sql);
  const { bsale, enviados } = bsaleRepetidos();
  const r = await C.crearCotizacionTicket(sql, id, pedido({ cliente: { rut: '11.111.111-1', id: 31, nombre: 'Ana' } }), yo, { bsale, descargar });
  assert.equal(r.status, 400);
  assert.equal(enviados.length, 0);
});
