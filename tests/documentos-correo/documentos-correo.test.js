import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { revisarDocumento, registrarAvisoDocumento, revisarPeriodo, consultarRegistro, manejarDocumentosCorreo } from '../../lib/documentos-correo.js';

async function crearSql() {
  const db = new PGlite();
  await db.waitReady;
  const salida = r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  return async (strings, ...valores) => salida(await db.query(strings.reduce((acc, s, i) => acc + s + (i < valores.length ? `$${i + 1}` : ''), ''), valores));
}

const AHORA = Date.parse('2026-12-28T18:00:00Z');
const vendedores = async () => new Map([[1, 'Venta web'], [2, 'Persona Tienda']]);
const documento = (id, { tipo = 'BOLETA ELECTRÓNICA T', correo = 'persona@example.com', usuario = 2, estado = 0, generado = AHORA - 60000 } = {}) => ({
  id, number: 1000 + id, state: estado, generationDate: Math.floor(generado / 1000),
  document_type: { name: tipo }, user: { id: usuario }, client: { id: 9, firstName: 'Cliente', email: correo },
});
// Bsale simulado: documento suelto, listado por período y ficha de cliente
const bsale = (docs, clientes = {}) => async url => {
  const uno = url.match(/\/documents\/(\d+)\.json/), cli = url.match(/\/clients\/(\d+)\.json/);
  const offset = Number(new URL(url).searchParams.get('offset') || 0);
  const cuerpo = uno ? docs.find(d => String(d.id) === uno[1]) : cli ? clientes[cli[1]] : { count: docs.length, items: docs.slice(offset, offset + 50) };
  return { ok: !!cuerpo, status: cuerpo ? 200 : 404, json: async () => cuerpo };
};

test('solo boletas y facturas de venta; el resto no se registra', () => {
  for (const tipo of ['COTIZACIÓN', 'NOTA VENTA', 'PEDIDO ML', 'GUÍA DE DESPACHO ELECTRÓNICA', 'NOTA DE CRÉDITO ELECTRÓNICA', 'FACTURA DE COMPRA']) {
    assert.equal(revisarDocumento(documento(1, { tipo })), null, tipo);
  }
  assert.equal(revisarDocumento(documento(1)).tipo, 'boleta');
  assert.equal(revisarDocumento(documento(1, { tipo: 'FACTURA ELECTRÓNICA' })).tipo, 'factura');
});

test('estado del correo', () => {
  const de = opciones => revisarDocumento(documento(1, opciones)).estado;
  assert.equal(de({}), 'se_enviaria');
  assert.equal(de({ correo: '' }), 'sin_correo');
  assert.equal(de({ correo: 'persona@' }), 'correo_invalido');
  assert.equal(de({ correo: 'sincorreo@example.com' }), 'correo_generico');
  assert.equal(de({ correo: 'alguien@indexstore.cl' }), 'correo_propio');
  assert.equal(de({ estado: 1 }), 'anulado');
});

test('aviso: registra sin guardar correo ni montos, y no repite', async () => {
  const sql = await crearSql();
  const opciones = { token: 't', fetchFn: bsale([documento(5, { usuario: 1 })]), vendedores, ahora: AHORA };
  const aviso = { recurso: '/v1/documents/5.json', accion: 'post' };
  const r = await registrarAvisoDocumento(sql, aviso, opciones);
  await registrarAvisoDocumento(sql, aviso, opciones);
  assert.match(r.nota, /boleta N° 1005: tiene correo \(no se envía nada\)/);
  const { rows } = await sql`SELECT * FROM doc_correo_registro;`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].canal, 'web');
  assert.ok(!JSON.stringify(rows).includes('persona@'), 'no se guarda el correo');
});

test('aviso: ignora documentos antiguos, borrados y cambios de documentos no registrados', async () => {
  const sql = await crearSql();
  const viejo = documento(6, { generado: AHORA - 5 * 86400000 });
  const opciones = { token: 't', fetchFn: bsale([viejo, documento(7)]), vendedores, ahora: AHORA };
  assert.match((await registrarAvisoDocumento(sql, { recurso: '/v1/documents/6.json', accion: 'post' }, opciones)).nota, /antiguo/);
  assert.match((await registrarAvisoDocumento(sql, { recurso: '/v1/documents/7.json', accion: 'put' }, opciones)).nota, /no estaba registrado/);
  assert.match((await registrarAvisoDocumento(sql, { recurso: '/v1/documents/7.json', accion: 'DELETE' }, opciones)).nota, /borrado/);
  const { rows } = await sql`SELECT count(*)::int AS n FROM doc_correo_registro;`.catch(() => ({ rows: [{ n: 0 }] }));
  assert.equal(rows[0].n, 0);
});

test('cliente sin expandir: se lee su ficha antes de darlo por "sin correo"', async () => {
  const sql = await crearSql();
  const doc = { ...documento(8), client: { href: 'https://api.bsale.io/v1/clients/33.json' } };
  const r = await registrarAvisoDocumento(sql, { recurso: '/v1/documents/8.json', accion: 'post' },
    { token: 't', fetchFn: bsale([doc], { 33: { email: 'otra@example.com' } }), vendedores, ahora: AHORA });
  assert.match(r.nota, /tiene correo/);
});

test('revisar período por tandas, cifras por canal y documentos sin aviso', async () => {
  const sql = await crearSql();
  const docs = [];
  for (let i = 1; i <= 60; i++) docs.push(documento(i, { usuario: i % 2 ? 1 : 2, correo: i % 3 ? 'persona@example.com' : '', generado: AHORA - 3600000 - i * 1000 }));
  docs.push(documento(99, { tipo: 'COTIZACIÓN' }));
  // primer aviso: el documento 30 (los generados después de ese momento y no avisados cuentan como "sin aviso")
  const fetchFn = bsale(docs);
  await registrarAvisoDocumento(sql, { recurso: '/v1/documents/30.json', accion: 'post' }, { token: 't', fetchFn, vendedores, ahora: AHORA - 2 * 3600000 });
  const r = await revisarPeriodo(sql, { dias: 7 }, { token: 't', fetchFn, vendedores, ahora: AHORA });
  assert.deepEqual([r.ok, r.terminado, r.revisados], [true, true, 61]);
  const { resumen, filas } = await consultarRegistro(sql, { dias: 7 }, { ahora: AHORA });
  assert.equal(filas.length, 60);
  assert.deepEqual([resumen.total, resumen.conCorreo], [60, 40]);
  assert.equal(resumen.web.total + resumen.tienda.total, 60);
  assert.equal(resumen.avisos.avisados, 1);
  assert.equal(resumen.avisos.sinAviso, 59); // todos se generaron después del primer aviso y no se avisaron
});

test('solo administradores', async () => {
  let estado = 0;
  const res = { status(s) { estado = s; return this; }, json() { return this; } };
  await manejarDocumentosCorreo({ method: 'GET', query: {} }, res, { rol: 'usuario' }, { getSql: async () => { throw new Error('no debe conectar'); } });
  assert.equal(estado, 403);
});
