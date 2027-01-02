// Boleta, factura y cotización desde "Atención en mesón", con Bsale simulado (aquí nada llega a Bsale). Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { emitir, preparar, datosEmision, guardarEmisionActiva, limpiarCliente, limpiarLineas, armarCuerpo, formasDePago } from '../../lib/atencion-emision.js';
import { manejarMetas } from '../../lib/atencion-metas.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';

const RUT = '11111111-1';
const sesion = { uid: 7, nombre: 'Persona Prueba', rol: 'admin' };
const contexto = { officeId: 1, listaId: 3, officeNombre: 'Casa Matriz' };
const respuestaHttp = (status, cuerpo) => ({ ok: status < 300, status, json: async () => cuerpo, text: async () => JSON.stringify(cuerpo) });

function bsaleFalso({ clientes = [], alPublicar } = {}) {
  const enviados = [];
  const bsale = async (ruta, init) => {
    if (init?.method === 'POST') {
      const cuerpo = JSON.parse(init.body); enviados.push(cuerpo);
      return alPublicar ? alPublicar(cuerpo, enviados.length) : respuestaHttp(201, { id: 900, number: 1234, totalAmount: 30000, urlPublicView: 'https://ejemplo.test/doc' });
    }
    if (ruta.startsWith('/document_types.json')) return respuestaHttp(200, { items: [{ id: 1, name: 'BOLETA ELECTRÓNICA', codeSii: '39', state: 0 }, { id: 2, name: 'FACTURA ELECTRÓNICA', codeSii: '33', state: 0 }, { id: 9, name: 'COTIZACIÓN', state: 0 }] });
    if (ruta.startsWith('/variants.json')) { const code = /code=([^&]+)/.exec(ruta)[1]; return respuestaHttp(200, { items: code === 'NOEXISTE' ? [] : [{ id: code === 'CAR1' ? 11 : 22, code, state: 0 }] }); }
    if (ruta.startsWith('/price_lists/')) { const id = Number(/variantid=(\d+)/.exec(ruta)[1]); return respuestaHttp(200, { items: [{ variant: { id: String(id) }, variantValueWithTaxes: id === 11 ? 10000 : 20000 }] }); }
    if (ruta.startsWith('/stocks.json')) return respuestaHttp(200, { items: [{ variant: { id: /variantid=(\d+)/.exec(ruta)[1] }, quantityAvailable: 5 }] });
    if (ruta.startsWith('/clients.json')) return respuestaHttp(200, { items: clientes });
    if (ruta.startsWith('/payment_types.json')) return respuestaHttp(200, { items: [{ id: 5, name: 'TRANSFERENCIA', state: 0 }, { id: 4, name: 'EFECTIVO', state: 0 }, { id: 6, name: 'NOTA DE CRÉDITO', state: 0, isCreditNote: 1 }, { id: 7, name: 'ANTIGUO', state: 1 }] });
    if (ruta.startsWith('/users.json')) return respuestaHttp(200, { items: [{ id: 31, firstName: 'Persona', lastName: 'Prueba', state: 0 }, { id: 32, firstName: 'De', lastName: 'Baja', state: 1 }] });
    throw new Error('Ruta no esperada ' + ruta);
  };
  return { bsale, enviados };
}

async function base() {
  reiniciarUnaVez();
  const db = new PGlite();
  return async (trozos, ...v) => ({ rows: (await db.query(trozos.reduce((t, p, i) => t + p + (i < v.length ? `$${i + 1}` : ''), ''), v)).rows });
}

const pedido = (extra = {}) => ({
  clave: 'clave-prueba-0001', confirmar: 'EMITIR', tipo: 'boleta', pidio: 'cargador', equipo: 'Acme 100', vendedorId: 31, cliente: { rut: '' },
  lineas: [{ tipo: 'cargador', sku: 'car1', nombre: 'Cargador original', cantidad: 1, precio: 10000 }, { tipo: 'bateria', sku: 'BAT1', nombre: 'Batería original', cantidad: 1, precio: 20000 }],
  pagos: [{ medioId: 4, monto: 30000 }], ...extra,
});

test('solo se ofrecen las formas de pago del mesón, en su orden, aunque Bsale las escriba con signos o tildes', () => {
  const items = ['TRANSFERENCIA BANCARIA', 'SHOPIFY', 'MERCADO PAGO', 'CHEQUE', 'Mercado Libre', 'LINK DE PAGO TUU', 'ABONO DE CLIENTE(ML)', 'ABONO DE CLIENTE', 'TARJETA CREDITO', 'TARJETA DÉBITO', 'EFECTIVO', 'CREDITO 30 DIAS']
    .map((name, i) => ({ id: i + 1, name, state: 0 }));
  const { medios, faltan } = formasDePago(items);
  assert.deepEqual(medios.map((m) => m.id), [11, 10, 9, 7, 6, 5, 2, 1]);
  assert.deepEqual(faltan, []);
});

test('datos del formulario: medios activos sin nota de crédito, vendedor reconocido y emisión apagada de entrada', async () => {
  const d = await datosEmision(await base(), bsaleFalso().bsale, sesion);
  assert.equal(d.activo, false);
  assert.deepEqual(d.medios.map((m) => m.nombre), ['Efectivo', 'Transferencia bancaria']);
  assert.ok(d.mediosFaltan.includes('Shopify'));
  assert.deepEqual([d.vendedores.length, d.vendedorId], [1, 31]);
});

test('preparar: precio de lista, stock de la sucursal y códigos que no están en Bsale', async () => {
  const r = await preparar(bsaleFalso().bsale, contexto, [{ tipo: 'cargador', sku: 'CAR1', nombre: 'C', precio: 9990 }, { tipo: 'bateria', sku: 'noexiste', nombre: 'B', precio: 5000 }]);
  assert.deepEqual(r.lineas.map((l) => [l.enBsale, l.precio, l.precioCarro, l.stock]), [[true, 10000, 9990, 5], [false, 5000, 5000, null]]);
});

test('con la emisión apagada no se manda nada a Bsale', async () => {
  const sql = await base(), falso = bsaleFalso();
  const r = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido() });
  assert.match(r.error, /apagada/);
  assert.equal(falso.enviados.length, 0);
});

test('sin confirmación, sin pago que cuadre o con un código desconocido no se emite', async () => {
  const sql = await base(), falso = bsaleFalso();
  await guardarEmisionActiva(sql, true, 'prueba');
  const intentar = (extra) => emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido(extra) });
  assert.match((await intentar({ confirmar: '' })).error, /confirmar/);
  assert.match((await intentar({ pagos: [{ medioId: 4, monto: 100 }] })).error, /sumar/);
  assert.match((await intentar({ lineas: [{ sku: 'NOEXISTE', cantidad: 1, precio: 30000 }] })).error, /NOEXISTE/);
  assert.match((await intentar({ tipo: 'factura' })).error, /RUT/);
  assert.equal(falso.enviados.length, 0);
});

test('boleta: se declara con despacho, queda en las metas y repetir no la vuelve a emitir', async () => {
  const sql = await base(), falso = bsaleFalso();
  await guardarEmisionActiva(sql, true, 'prueba');
  const r = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido() });
  assert.deepEqual([r.ok, r.numero, r.total, r.aviso], [true, '1234', 30000, null]);
  const c = falso.enviados[0];
  assert.deepEqual([c.documentTypeId, c.declareSii, c.dispatch, c.sellerId, c.officeId, c.priceListId], [1, 1, 1, 31, 1, 3]);
  assert.equal(c.salesId, 'meson-boleta-clave-prueba-0001');
  assert.deepEqual(c.details[0], { variantId: 11, quantity: 1, netUnitValue: 8403.36, taxId: '[1]' });
  assert.deepEqual(c.payments, [{ paymentTypeId: 4, amount: 30000, recordDate: c.emissionDate }]);
  assert.equal('client' in c || 'clientId' in c, false);

  const otra = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido() });
  assert.deepEqual([otra.repetido, otra.numero, falso.enviados.length], [true, '1234', 1]);

  const { rows } = await sql`SELECT estado, pidio, doc_tipo, doc_numero, items FROM meson_atenciones;`;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].estado, rows[0].doc_numero], ['confirmada', '1234']);
  assert.deepEqual(rows[0].items.map((i) => [i.tipo, i.base, i.estado, i.monto]), [['cargador', true, 'confirmado', 10000], ['bateria', false, 'confirmado', 20000]]);
});

test('corte al emitir: queda en duda y el reintento manda exactamente lo mismo', async () => {
  const sql = await base();
  const falso = bsaleFalso({ alPublicar: (_c, n) => { if (n === 1) throw new Error('timeout'); return respuestaHttp(201, { id: 901, number: 55, totalAmount: 30000 }); } });
  await guardarEmisionActiva(sql, true, 'prueba');
  const primero = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido() });
  assert.equal(primero.incierto, true);
  const aviso = (await datosEmision(sql, falso.bsale, sesion)).pendientes;
  assert.deepEqual(aviso.map((p) => [p.tipo, p.total]), [['boleta', 30000]]);
  const segundo = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido({ pagos: [{ medioId: 5, monto: 30000 }] }) });
  assert.deepEqual([segundo.ok, segundo.numero], [true, '55']);
  assert.deepEqual(falso.enviados[1], falso.enviados[0]);
});

test('rechazo de Bsale: se informa que no se emitió y se puede corregir', async () => {
  const sql = await base();
  const falso = bsaleFalso({ alPublicar: (_c, n) => (n === 1 ? respuestaHttp(400, { error: 'dato inválido' }) : respuestaHttp(201, { id: 902, number: 56, totalAmount: 30000 })) });
  await guardarEmisionActiva(sql, true, 'prueba');
  const primero = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido() });
  assert.match(primero.error, /No se emitió/);
  assert.equal(primero.incierto, undefined);
  const segundo = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido({ pagos: [{ medioId: 5, monto: 30000 }] }) });
  assert.equal(segundo.numero, '56');
  assert.equal(falso.enviados[1].payments[0].paymentTypeId, 5);
});

test('cotización: funciona apagada, no se declara ni rebaja stock y no cuenta hasta que se confirma la compra', async () => {
  const sql = await base(), falso = bsaleFalso();
  const r = await emitir({ sql, bsale: falso.bsale, contexto, sesion, b: pedido({ tipo: 'cotizacion', pagos: [] }) });
  assert.equal(r.ok, true);
  const c = falso.enviados[0];
  assert.deepEqual([c.documentTypeId, c.declareSii, c.dispatch, c.payments], [9, 0, undefined, undefined]);
  assert.equal(c.expirationDate - c.emissionDate, 7 * 86400);
  const { rows } = await sql`SELECT id, estado, items FROM meson_atenciones;`;
  assert.equal(rows[0].estado, 'cotizada');
  assert.ok(rows[0].items.every((i) => i.estado === 'cotizado' && i.monto === 0));

  const res = { status(x) { this.code = x; return this; }, json(j) { this.body = j; return this; } };
  await manejarMetas({ method: 'POST', query: { accion: 'confirmar' }, body: { id: rows[0].id, tipo: 'boleta', numero: '' } }, res, sesion, { sql, bsaleGet: async () => ({ items: [] }) });
  assert.doesNotMatch(String(res.body.error || ''), /no está por confirmar/);
});

test('factura: exige los datos de la empresa y no toca a un cliente que ya existe', async () => {
  assert.match(limpiarCliente('factura', { rut: RUT, razonSocial: 'Empresa Ficticia' }, null).error, /giro, dirección, comuna, ciudad/);
  assert.match(limpiarCliente('factura', { rut: RUT }, { razonSocial: 'X', giro: '', direccion: 'Y', comuna: 'Z', ciudad: 'Z' }).error, /Complétalo en Bsale/);
  const b = pedido({ tipo: 'factura', cliente: { rut: RUT, razonSocial: 'Empresa Ficticia', giro: 'Pruebas', direccion: 'Calle 1', comuna: 'Comuna', ciudad: 'Ciudad' } });
  const nuevo = await armarCuerpo(bsaleFalso().bsale, contexto, b, b.clave);
  assert.deepEqual([nuevo.cuerpo.documentTypeId, nuevo.cuerpo.client.company, nuevo.cuerpo.client.activity, nuevo.cuerpo.client.code], [2, 'Empresa Ficticia', 'Pruebas', RUT]);
  const viejo = { id: 77, company: 'Ya Existe', activity: 'Giro', address: 'Dir', municipality: 'Com', city: 'Ciu' };
  const existente = await armarCuerpo(bsaleFalso({ clientes: [viejo] }).bsale, contexto, b, b.clave);
  assert.deepEqual([existente.cuerpo.clientId, existente.cuerpo.client], [77, undefined]);
});

test('líneas: códigos repetidos, cantidades y precios inválidos se rechazan', () => {
  assert.match(limpiarLineas([{ sku: 'A', precio: 1 }, { sku: 'a', precio: 1 }]).error, /repetido/);
  assert.match(limpiarLineas([{ sku: 'A', precio: 1, cantidad: 0 }]).error, /cantidad/);
  assert.match(limpiarLineas([{ sku: 'A', precio: 0 }]).error, /precio/);
  assert.match(limpiarLineas([]).error, /No hay productos/);
});
