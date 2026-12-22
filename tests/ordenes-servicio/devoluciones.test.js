// Logística inversa (fase 1): causa obligatoria al cerrar postventa, etapa, revisión en tienda e informe, sobre Postgres en memoria (PGlite).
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
import { informePostventa, causaDesdeResumen } from '../../lib/postventa-logistica.js';

const nuevo = (sql, extra = {}) => T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Caso', cliente: { nombre: 'Ana', email: 'a@correo.cl' }, postventa: { tipo_producto: 'cargador', ...extra } }, autor).then((r) => r.ticket.id);

test('causa desde el texto de Zoho', () => {
  assert.equal(causaDesdeResumen('Falla del Producto (Garantía): Fallo ocurrido después del uso normal.'), 'falla_garantia');
  assert.equal(causaDesdeResumen('Falla del Producto: Producto dañado'), 'falla_llegada');
  assert.equal(causaDesdeResumen('Anulación o Retracto: Solicitud'), 'retracto');
  assert.equal(causaDesdeResumen('Se le cambió el cargador'), null);
});

test('postventa no se cierra sin causa; con la de Zoho, la elegida o Abandonado sí', async () => {
  const { sql } = await crearBase();
  const id = await nuevo(sql);
  assert.match((await T.cambiarEstado(sql, id, 'cerrado', autor)).error, /causa/);
  assert.match((await T.editarTicket(sql, id, { asunto: 'No debe guardarse', estado: 'cerrado' }, autor)).error, /causa/);
  assert.equal((await T.leerTicket(sql, id)).asunto, 'Caso');
  assert.ok((await T.cambiarEstado(sql, id, 'cerrado', autor, { causa: 'retracto' })).ok);
  assert.equal((await T.leerTicket(sql, id)).postventa.causa, 'retracto');

  const zoho = await nuevo(sql);
  await sql.query(`UPDATE tk_postventa SET resumen_resolucion = 'Incompatibilidad (Cliente): modelo' WHERE ticket_id = $1`, [zoho]);
  assert.ok((await T.cambiarEstado(sql, zoho, 'cerrado', autor)).ok);
  assert.ok((await T.cambiarEstado(sql, await nuevo(sql), 'abandonado', autor)).ok);
  const e = await nuevo(sql);
  assert.ok((await T.editarTicket(sql, e, { estado: 'cerrado', causa: 'computador' }, autor)).ok);
});

test('etapa y revisión quedan en el ticket y en el historial; al cerrar la etapa pasa a Resuelta', async () => {
  const { sql } = await crearBase();
  const id = await nuevo(sql);
  assert.ok((await T.actualizarDetalle(sql, id, { etapa: 'recibida', revision_sello: 'intacto', revision_estado: 'inventado', sku: 'CARG-1' }, autor)).ok);
  let t = await T.leerTicket(sql, id);
  assert.equal(t.postventa.etapa, 'recibida'); assert.equal(t.postventa.revision_sello, 'intacto'); assert.equal(t.postventa.revision_estado, null);
  assert.equal(t.postventa.revision_por, 'Prueba'); assert.ok(t.postventa.revision_en);
  assert.ok(t.eventos.some((e) => /Etapa: Recibida/.test(e.contenido || '')));
  assert.ok((await T.cambiarEstado(sql, id, 'cerrado', autor, { causa: 'falla_llegada' })).ok);
  t = await T.leerTicket(sql, id);
  assert.equal(t.postventa.etapa, 'resuelta');
});

test('informe: agrupa por causa, tipo y SKU; el spam no cuenta', async () => {
  const { sql } = await crearBase();
  const a = await nuevo(sql), b = await nuevo(sql), c = await nuevo(sql); await nuevo(sql);
  await T.actualizarDetalle(sql, a, { causa: 'modelo_cliente', sku: 'X1' }, autor);
  await T.actualizarDetalle(sql, b, { causa: 'modelo_cliente', sku: 'X1', solucion: 'cambio' }, autor);
  await T.actualizarDetalle(sql, c, { causa: 'spam' }, autor);
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
  const i = await informePostventa(sql, { desde: hoy, hasta: hoy });
  assert.equal(i.total, 3); assert.equal(i.spam, 1); assert.equal(i.sinClasificar, 1);
  assert.deepEqual(i.porCausa.map((f) => [f.causa, f.casos]), [['modelo_cliente', 2]]);
  assert.equal(i.porSku[0].sku, 'X1'); assert.equal(i.porSku[0].casosCausa, 2);
  assert.equal(i.porTipo[0].tipo, 'cargador'); assert.equal(i.porSolucion[0].solucion, 'cambio');
});
