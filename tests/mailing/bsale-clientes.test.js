// Importación de compradores de Bsale al Mailing: qué documentos cuentan, correos válidos, etiquetas por año, tandas con cursor y que nadie se reactive. Bsale va simulado. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { clasificarDocumentoCliente, importarClientesBsale, NOMBRE_LISTA_BSALE, NOTA_CREDITO_DETALLE } from '../../lib/mailing/bsale-clientes.js';

const ENV = { BSALE_ACCESS_TOKEN: 'tok' };
const escalar = async (sql, texto, params = []) => Object.values((await sql.query(texto, params)).rows[0])[0];
const dia = iso => Math.floor(Date.parse(iso + 'T00:00:00Z') / 1000);
const BOLETA = { name: 'BOLETA ELECTRÓNICA T', isCreditNote: 0 };
const doc = (id, fecha, email, extra = {}) => ({
  id, state: 0, emissionDate: dia(fecha), document_type: BOLETA,
  client: email === undefined ? null : { id: 100 + id, firstName: 'Nombre' + id, lastName: 'Apellido', company: '', code: '11.111.111-' + id, email }, ...extra,
});

// Bsale falso: pagina por offset/limit y devuelve `count`; anota las llamadas.
function bsaleFalso(docs) {
  const llamadas = [];
  const fetchFn = async (url) => {
    llamadas.push(url);
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset')), limit = Number(u.searchParams.get('limit'));
    return { ok: true, status: 200, json: async () => ({ count: docs.length, limit, offset, items: docs.slice(offset, offset + limit) }) };
  };
  return { fetchFn, llamadas };
}

test('clasificarDocumentoCliente: solo ventas reales con cliente y correo válido', () => {
  const ok = clasificarDocumentoCliente(doc(1, '2024-05-10', ' Ana@Ejemplo.CL '));
  assert.equal(ok.accion, 'incluir'); assert.equal(ok.email, 'ana@ejemplo.cl'); assert.equal(ok.anio, '2024');
  assert.equal(ok.contacto.consent_source, 'bsale_comprador'); assert.equal(ok.contacto.consent_at, null);
  assert.equal(ok.contacto.company_rut, '11.111.111-1'); assert.deepEqual(ok.contacto.tags, ['bsale', 'bsale-comprador']);
  assert.equal(clasificarDocumentoCliente(doc(2, '2024-05-10', 'a@b.cl', { state: 1 })).motivo, 'anulado');
  assert.equal(clasificarDocumentoCliente(doc(2, '2024-05-10', 'a@b.cl', { cancellationStatus: 1 })).motivo, 'anulado');
  for (const tipo of [{ name: 'COTIZACIÓN' }, { name: 'NOTA VENTA' }, { name: 'Pedido ML' }, { name: 'GUÍA DE DESPACHO ELECTRÓNICA' }]) {
    assert.equal(clasificarDocumentoCliente(doc(3, '2024-05-10', 'a@b.cl', { document_type: tipo })).motivo, 'no_es_venta', tipo.name);
  }
  const nc = clasificarDocumentoCliente(doc(3, '2024-05-10', ' Cli@B.cl ', { document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA', isCreditNote: 1 } }));
  assert.equal(nc.motivo, 'nota_de_credito'); assert.equal(nc.email, 'cli@b.cl');
  assert.equal(clasificarDocumentoCliente(doc(4, '2024-05-10', undefined)).motivo, 'sin_cliente');
  assert.equal(clasificarDocumentoCliente(doc(5, '2024-05-10', '')).motivo, 'sin_correo');
  assert.equal(clasificarDocumentoCliente(doc(5, '2024-05-10', 'no-es-correo')).motivo, 'sin_correo');
  assert.equal(clasificarDocumentoCliente(doc(5, '2024-05-10', 'vendedor@indexstore.cl')).motivo, 'sin_correo', 'correos propios no entran');
});

test('importar: arma la lista, une al mismo cliente con etiquetas por año y no reactiva bajas', async () => {
  const { sql, cerrar } = await crearBase();
  const docs = [
    doc(1, '2023-02-01', 'ana@ejemplo.cl'),
    doc(2, '2025-03-01', 'ANA@ejemplo.cl'),                                   // mismo cliente, otro año
    doc(3, '2024-01-10', 'luis@ejemplo.cl'),
    doc(4, '2024-01-11', 'baja@ejemplo.cl'),                                  // ya se había dado de baja
    doc(5, '2024-01-12', 'cot@ejemplo.cl', { document_type: { name: 'COTIZACIÓN' } }),
    doc(6, '2024-01-13', 'anulada@ejemplo.cl', { state: 1 }),
    doc(7, '2024-01-14', undefined),
    doc(8, '2024-01-15', ''),
    doc(9, '2024-01-16', 'nc@ejemplo.cl', { document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA', isCreditNote: 1 } }),
  ];
  await sql.query(`INSERT INTO mk_contacts (email, source, status, unsubscribed_at) VALUES ('baja@ejemplo.cl', 'zoho_import', 'unsubscribed', now())`);
  const { fetchFn, llamadas } = bsaleFalso(docs);
  const r = await importarClientesBsale(sql, { desde: '2023-01-01', hasta: '2026-12-06' }, { env: ENV, fetchFn });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.terminado, true); assert.equal(r.total_documentos, 9); assert.equal(r.documentos_revisados, 9);
  assert.equal(r.ventas, 4); assert.equal(r.correos_unicos, 3);
  assert.equal(r.anulados, 1); assert.equal(r.no_es_venta, 1); assert.equal(r.nota_de_credito, 1); assert.equal(r.sin_cliente, 1); assert.equal(r.sin_correo, 1);
  assert.match(llamadas[0], /emissiondaterange=\[1672531200,1796601599\]/, 'rango en UTM crudo: 1-ene-2023 00:00 a 6-dic-2026 23:59:59');
  assert.match(llamadas[0], /expand=\[client,document_type\]/);

  assert.equal(await escalar(sql, `SELECT name FROM mk_lists WHERE id = $1`, [r.lista_id]), NOMBRE_LISTA_BSALE);
  const miembros = (await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [r.lista_id])).rows.map(x => x.e);
  assert.deepEqual(miembros, ['ana@ejemplo.cl', 'baja@ejemplo.cl', 'luis@ejemplo.cl']);
  assert.deepEqual((await sql.query(`SELECT unnest(tags) AS t FROM mk_contacts WHERE email = 'ana@ejemplo.cl' ORDER BY 1`)).rows.map(x => x.t), ['bsale', 'bsale-comprador', 'compra-2023', 'compra-2025']);
  assert.equal(await escalar(sql, `SELECT status::text FROM mk_contacts WHERE email = 'baja@ejemplo.cl'`), 'unsubscribed', 'quien se dio de baja no se reactiva');
  assert.equal(await escalar(sql, `SELECT consent_source FROM mk_contacts WHERE email = 'luis@ejemplo.cl'`), 'bsale_comprador');
  for (const e of ['cot@ejemplo.cl', 'anulada@ejemplo.cl', 'nc@ejemplo.cl']) assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_contacts WHERE email = $1`, [e]), 0, e);
  await cerrar();
});

test('importar: un proveedor (factura de compra) no es comprador: sale de la lista y pierde la etiqueta', async () => {
  const { sql, cerrar } = await crearBase();
  const FACTURA_COMPRA = { name: 'Factura de Compra Electrónica', isCreditNote: 0 };
  assert.equal(clasificarDocumentoCliente(doc(1, '2024-05-10', 'prov@ejemplo.cl', { document_type: FACTURA_COMPRA })).motivo, 'compra_a_proveedor');
  // primera importación (con el error antiguo): el proveedor entró como comprador
  const a = await importarClientesBsale(sql, { desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([doc(1, '2024-05-10', 'prov@ejemplo.cl'), doc(2, '2024-05-11', 'cliente@ejemplo.cl')]).fetchFn });
  assert.equal(a.agregados_a_lista, 2);
  // ahora Bsale muestra que prov@ aparece en una factura de compra
  const b = await importarClientesBsale(sql, { lista_id: a.lista_id, desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([doc(3, '2024-05-12', 'prov@ejemplo.cl', { document_type: FACTURA_COMPRA }), doc(4, '2024-05-13', 'cliente@ejemplo.cl')]).fetchFn });
  assert.equal(b.compra_a_proveedor, 1); assert.equal(b.proveedores_quitados, 1);
  const miembros = (await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [a.lista_id])).rows.map(x => x.e);
  assert.deepEqual(miembros, ['cliente@ejemplo.cl']);
  assert.ok(!(await sql.query(`SELECT tags FROM mk_contacts WHERE email = 'prov@ejemplo.cl'`)).rows[0].tags.includes('bsale-comprador'));
  // si en la MISMA tanda también compró, se queda
  const c = await importarClientesBsale(sql, { lista_id: a.lista_id, desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([doc(5, '2024-05-14', 'prov@ejemplo.cl', { document_type: FACTURA_COMPRA }), doc(6, '2024-05-15', 'prov@ejemplo.cl')]).fetchFn });
  assert.equal(c.proveedores_quitados, 0);
  await cerrar();
});

test('importar: quien tiene una nota de crédito queda excluido de los envíos y fuera de la lista, aunque también haya comprado', async () => {
  const { sql, cerrar } = await crearBase();
  const NC = { name: 'NOTA DE CRÉDITO ELECTRÓNICA', isCreditNote: 1 };
  const a = await importarClientesBsale(sql, { desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([doc(1, '2024-02-01', 'devolvio@ejemplo.cl'), doc(2, '2024-02-02', 'bueno@ejemplo.cl')]).fetchFn });
  assert.equal(a.agregados_a_lista, 2);
  // otra tanda: aparece la nota de crédito de «devolvio» (más una anulada y una sin correo, que no excluyen a nadie)
  const b = await importarClientesBsale(sql, { lista_id: a.lista_id, desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([
    doc(3, '2024-03-01', 'DEVOLVIO@ejemplo.cl', { document_type: NC }),
    doc(4, '2024-03-02', 'anulada@ejemplo.cl', { document_type: NC, state: 1 }),
    doc(5, '2024-03-03', '', { document_type: NC }),
    doc(6, '2024-03-04', 'propio@indexstore.cl', { document_type: NC }),
  ]).fetchFn });
  assert.equal(b.nota_de_credito, 3); assert.equal(b.anulados, 1); assert.equal(b.correos_con_nota_credito, 1); assert.equal(b.excluidos_nc_nuevos, 1); assert.equal(b.quitados_por_nc, 1);
  assert.deepEqual((await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [a.lista_id])).rows.map(x => x.e), ['bueno@ejemplo.cl']);
  const s = (await sql.query(`SELECT reason, detail FROM mk_suppressions WHERE email = 'devolvio@ejemplo.cl'`)).rows;
  assert.deepEqual(s, [{ reason: 'manual', detail: NOTA_CREDITO_DETALLE }]);
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_suppressions WHERE email IN ('anulada@ejemplo.cl','propio@indexstore.cl')`), 0);
  // si más tarde una venta lo vuelve a traer (otra tanda), no vuelve a la lista
  const c = await importarClientesBsale(sql, { lista_id: a.lista_id, desde: '2024-01-01', hasta: '2024-12-31' }, { env: ENV, fetchFn: bsaleFalso([doc(7, '2024-05-01', 'devolvio@ejemplo.cl'), doc(8, '2024-05-02', 'nuevo@ejemplo.cl')]).fetchFn });
  assert.equal(c.agregados_a_lista, 1);
  assert.deepEqual((await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [a.lista_id])).rows.map(x => x.e), ['bueno@ejemplo.cl', 'nuevo@ejemplo.cl']);
  await cerrar();
});

test('importar: por tandas con cursor sin repetir ni saltar, y repetirlo no duplica', async () => {
  const { sql, cerrar } = await crearBase();
  const docs = Array.from({ length: 620 }, (_, i) => doc(i + 1, '2024-06-01', `c${i + 1}@ejemplo.cl`)); // 13 páginas de 50
  const { fetchFn, llamadas } = bsaleFalso(docs);
  let reloj = 0; const ahora = () => (reloj += 20000); // cada consulta de reloj «gasta» 20 s: solo cabe una tanda por llamada
  const sinEspera = async () => {};
  let cursor = null, listaId = null, vueltas = 0, revisados = 0, hasta = '2026-12-06';
  for (;;) {
    const r = await importarClientesBsale(sql, { cursor, lista_id: listaId, desde: '2023-01-01', hasta }, { env: ENV, fetchFn, ahora, esperar: sinEspera });
    assert.equal(r.ok, true, JSON.stringify(r));
    vueltas++; revisados += r.documentos_revisados; cursor = r.cursor; listaId = r.lista_id;
    if (r.terminado) break;
    assert.equal(cursor % 50, 0, 'el cursor es un offset de páginas completas');
    assert.ok(vueltas < 20);
  }
  assert.ok(vueltas > 1, 'con el tiempo agotado, parte en varias llamadas');
  assert.equal(revisados, 620);
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_list_members WHERE list_id = $1`, [listaId]), 620);
  const otra = await importarClientesBsale(sql, { desde: '2023-01-01', hasta }, { env: ENV, fetchFn, esperar: sinEspera });
  assert.equal(otra.lista_id, listaId, 'reutiliza la lista por nombre'); assert.equal(otra.contactos_nuevos, 0); assert.equal(otra.agregados_a_lista, 0);
  assert.equal(await escalar(sql, `SELECT count(*)::int FROM mk_contacts`), 620);
  assert.ok(llamadas.length > 13);
  await cerrar();
});

test('importar: el segundo correo de la ficha (atributo) sirve cuando el estándar falta, también para las notas de crédito', async () => {
  const { sql, cerrar } = await crearBase();
  const atributos = {
    101: [{ name: 'Correo electrónico', value: ' Ficha@Ejemplo.cl ' }],
    102: [{ name: 'Correo electrónico', value: 'otro@ejemplo.cl' }],
    103: [{ name: 'Teléfono', value: 'x@ejemplo.cl' }],
    105: [{ name: 'Email', value: 'ncficha@ejemplo.cl' }],
  };
  const { fetchFn: documentos } = bsaleFalso([
    doc(1, '2026-02-01', ''),                     // solo tiene correo en la ficha
    doc(2, '2026-02-02', 'estandar@ejemplo.cl'),  // tiene correo estándar: no se consulta la ficha
    doc(3, '2026-02-03', ''),                     // la ficha no tiene un atributo de correo
    doc(4, '2026-02-04', 'no-es-correo'),   // la ficha no responde
    doc(5, '2026-03-01', '', { document_type: { name: 'NOTA DE CRÉDITO ELECTRÓNICA', isCreditNote: 1 } }),
  ]);
  const fichas = [];
  const fetchFn = async url => {
    const m = /clients\/(\d+)\/attributes\.json/.exec(url);
    if (!m) return documentos(url);
    fichas.push(Number(m[1]));
    if (m[1] === '104') return { ok: false, status: 404, text: async () => 'no', json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ items: atributos[m[1]] || [] }) };
  };
  const r = await importarClientesBsale(sql, { desde: '2026-01-01', hasta: '2026-12-31' }, { env: ENV, fetchFn, esperar: async () => {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(fichas.sort(), [101, 103, 104, 105]);
  assert.equal(r.correos_de_la_ficha, 2); assert.equal(r.fichas_no_leidas, 1); assert.equal(r.sin_correo, 2); assert.equal(r.correos_con_nota_credito, 1);
  assert.deepEqual((await sql.query(`SELECT c.email::text AS e FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 ORDER BY 1`, [r.lista_id])).rows.map(x => x.e), ['estandar@ejemplo.cl', 'ficha@ejemplo.cl']);
  assert.equal(await escalar(sql, `SELECT detail FROM mk_suppressions WHERE email = 'ncficha@ejemplo.cl'`), NOTA_CREDITO_DETALLE);
  await cerrar();
});

test('importar: errores claros (sin token, fechas, lista inexistente, Bsale caído)', async () => {
  const { sql, cerrar } = await crearBase();
  const { fetchFn } = bsaleFalso([]);
  assert.match((await importarClientesBsale(sql, {}, { env: {}, fetchFn })).error, /BSALE_ACCESS_TOKEN/);
  assert.match((await importarClientesBsale(sql, { desde: '2023-13-45' }, { env: ENV, fetchFn })).error, /Rango de fechas/);
  assert.match((await importarClientesBsale(sql, { desde: '2026-12-06', hasta: '2023-01-01' }, { env: ENV, fetchFn })).error, /Rango de fechas/);
  assert.equal((await importarClientesBsale(sql, { lista_id: '11111111-1111-4111-8111-111111111111' }, { env: ENV, fetchFn })).ok, false);
  const caido = async () => ({ ok: false, status: 401, text: async () => 'unauthorized', json: async () => ({}) });
  await assert.rejects(importarClientesBsale(sql, { desde: '2024-01-01', hasta: '2024-01-31' }, { env: ENV, fetchFn: caido, esperar: async () => {} }), /Bsale HTTP 401/);
  await cerrar();
});

test('recurso mk-bsale-importar: solo POST, valida lista y cursor y responde con el avance', async () => {
  const { sql, cerrar } = await crearBase();
  const falso = async (_sql, entrada) => ({ ok: true, terminado: true, cursor: null, lista_id: 'x', entrada });
  assert.equal((await despachar('mk-bsale-importar', { metodo: 'GET', sql })).status, 405);
  assert.equal((await despachar('mk-bsale-importar', { metodo: 'POST', body: { lista_id: 'no-uuid' }, sql, bsale: falso })).status, 400);
  const buena = await despachar('mk-bsale-importar', { metodo: 'POST', body: { cursor: 300, desde: '2023-01-01', hasta: '2026-12-06' }, sql, bsale: falso });
  assert.equal(buena.status, 200);
  assert.deepEqual(buena.cuerpo.entrada, { cursor: 300, lista_id: null, desde: '2023-01-01', hasta: '2026-12-06' });
  const sinCursor = await despachar('mk-bsale-importar', { metodo: 'POST', body: { cursor: 'abc' }, sql, bsale: falso });
  assert.deepEqual(sinCursor.cuerpo.entrada, { cursor: null, lista_id: null, desde: null, hasta: null });
  assert.equal((await despachar('mk-bsale-importar', { metodo: 'POST', body: {}, sql, bsale: async () => ({ ok: false, error: 'BSALE_ACCESS_TOKEN no está configurada' }) })).status, 400);
  await cerrar();
});
