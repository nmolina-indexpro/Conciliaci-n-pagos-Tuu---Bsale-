// Resumen del ticket con IA: se quitan los datos personales antes de enviarlo, se guarda y solo se rehace cuando el ticket cambia. La IA es simulada.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as R from '../../lib/tickets-resumen.js';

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
const respuesta = () => { const r = { codigo: 200, status(c) { r.codigo = c; return r; }, json(o) { r.cuerpo = o; return r; } }; return r; };

test('antes de salir del ERP se quitan correos, RUT, teléfonos y cuentas; las fechas, pedidos y montos se quedan', () => {
  // Todos los datos de esta prueba son inventados.
  const t = R.ocultarDatos('Ana ana@correo.cl 12.345.678-5 +56900000000 cuenta 11-111-11111-11 el 01-02-2030 11-111-11111-11 pedido 12345 monto $10.000');
  for (const dato of ['ana@correo.cl', '12.345.678', '900000000', '11111']) assert.ok(!t.includes(dato), dato + ' -> ' + t);
  assert.ok(t.includes('01-02-2030') && t.includes('12345') && t.includes('$10.000'), t);
});

test('el resumen se genera una vez, se guarda y solo se rehace cuando llega algo nuevo', async () => {
  const { sql } = await crearBase();
  const id = (await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Cargador', descripcion: 'El cargador dejó de funcionar', cliente: { nombre: 'Ana Pérez', email: 'ana@correo.cl' } }, yo)).ticket.id;
  const textos = [];
  const generar = async (_sistema, texto) => { textos.push(texto); return '```json\n{"titulo":"Cargador dejó de funcionar","hitos":[{"fecha":"10-12","texto":"Se revisó el cargador"}],"falta":"Devolver el dinero"}\n```'; };
  const pedir = async (method, extra = {}) => { const res = respuesta(); await R.manejarTicketsResumen({ method, query: { id: String(id) }, body: { id, ...extra } }, res, {}, { getSql: async () => sql, generar }); return res.cuerpo; };

  assert.equal((await pedir('GET')).porGenerar, true);
  const uno = await pedir('POST');
  assert.equal(uno.resumen.titulo, 'Cargador dejó de funcionar');
  assert.equal(uno.resumen.hitos.length, 1);
  assert.equal((await pedir('GET')).resumen.falta, 'Devolver el dinero');
  await pedir('POST');
  assert.equal(textos.length, 1, 'sin cambios no se vuelve a llamar a la IA');
  assert.match(textos[0], /El cargador dejó de funcionar/);

  await T.agregarComentario(sql, id, 'Cliente envió datos, cuenta 11-111-11111-11', yo);
  assert.equal((await pedir('GET')).porGenerar, true);
  await pedir('POST');
  assert.equal(textos.length, 2);
  assert.match(textos[1], /NOTA INTERNA: Cliente envió datos, cuenta \[número\]/);
});

test('los leads de venta no llevan resumen y un error de la IA se informa sin guardar nada', async () => {
  const { db, sql } = await crearBase();
  const lead = (await T.crearTicket(sql, { tipo: 'lead', origen: 'manual', asunto: 'Consulta', cliente: { nombre: 'Eva', email: 'eva@correo.cl' } }, yo)).ticket.id;
  const ti = (await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'manual', asunto: 'Impresora', cliente: { nombre: 'Víctor', email: 'v@correo.cl' } }, yo)).ticket.id;
  const pedir = async (id, generar) => { const res = respuesta(); await R.manejarTicketsResumen({ method: 'POST', query: {}, body: { id } }, res, {}, { getSql: async () => sql, generar }); return res.cuerpo; };
  assert.equal((await pedir(lead, async () => { throw new Error('no debía llamar'); })).sinResumen, true);
  assert.match((await pedir(ti, async () => 'no es un resumen')).error, /formato esperado/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_resumenes')).rows[0].n, 0);
});
