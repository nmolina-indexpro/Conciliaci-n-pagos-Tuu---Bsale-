// "Editar ticket": edición completa de un ticket (como la de Zoho Desk) con Postgres en memoria (PGlite).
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

test('editar ticket: contacto, asunto, descripción, canal, estado, prioridad, vencimiento, resolución y datos del tipo', async () => {
  const { db, sql } = await crearBase();
  await T.guardarServicio(sql, { codigo: 'SER008', nombre: 'Diagnóstico', precio_clp: 15000 });
  const { ticket } = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'meson', cliente: { nombre: 'Ana Rojas', telefono: '+56911112222', email: 'ana@correo.cl' },
    asunto: 'Orden original', descripcion: 'Descripción original', orden: { modelo: 'IdeaPad', motivo_ingreso: 'No enciende' } }, autor);
  const id = ticket.id;

  // validaciones: nada se escribe si algo no es válido
  for (const [cuerpo, msg] of [[{ asunto: '   ' }, /asunto/i], [{ tipo: 'otra' }, /Tiquetera/], [{ origen: 'xx' }, /Canal/], [{ prioridad: 'urgente' }, /Prioridad/],
    [{ estado: 'por_transferir' }, /estado/i], [{ cliente_email: 'no-es-correo' }, /correo/i], [{ vencimiento: 'mañana' }, /vencimiento/i], [{ agente_id: 9999 }, /Propietario/],
    [{ cliente_nombre: '', cliente_email: '', cliente_telefono: '' }, /contacto/i]]) {
    const r = await T.editarTicket(sql, id, { asunto: 'No debe guardarse', ...cuerpo }, autor);
    assert.ok(r.error && msg.test(r.error), JSON.stringify([cuerpo, r]));
  }
  assert.equal((await db.query('SELECT asunto FROM tickets WHERE id = $1', [id])).rows[0].asunto, 'Orden original');

  const r = await T.editarTicket(sql, id, {
    asunto: 'Orden corregida', descripcion: 'Texto nuevo\ncon dos líneas', origen: 'telefono', prioridad: 'alta', estado: 'designado', vencimiento: '2026-12-10T15:30', resolucion: 'Se cambió el cargador',
    cliente_nombre: 'Ana María Rojas', cliente_email: 'ANA.M@Correo.cl', cliente_telefono: '9 8888 7777', cliente_rut: '12.345.678-k',
    marca: 'Lenovo', modelo: 'IdeaPad 3', motivo_ingreso: 'Pantalla en negro', servicio_codigo: 'SER008', presupuesto_clp: '25000', aprobado_cliente: 'si', retiro_inmediato: true, fecha_entrega_estimada: '2026-12-12',
  }, autor);
  assert.ok(r.ok, JSON.stringify(r));
  const t = await T.leerTicket(sql, id);
  assert.equal(t.asunto, 'Orden corregida'); assert.equal(t.descripcion, 'Texto nuevo\ncon dos líneas'); assert.equal(t.origen, 'telefono'); assert.equal(t.prioridad, 'alta'); assert.equal(t.estado, 'designado');
  assert.equal(new Date(t.vencimiento_en).toISOString(), '2026-12-10T18:30:00.000Z'); assert.equal(t.resolucion, 'Se cambió el cargador');
  assert.equal(t.cliente.nombre, 'Ana María Rojas'); assert.equal(t.cliente.email, 'ana.m@correo.cl'); assert.equal(t.cliente.telefono, '+56988887777'); assert.equal(t.cliente.rut, '12345678-K');
  assert.equal((await db.query('SELECT telefono9 FROM tk_clientes WHERE id = $1', [t.cliente.id])).rows[0].telefono9, '988887777');
  assert.equal(t.orden.marca, 'Lenovo'); assert.equal(t.orden.modelo, 'IdeaPad 3'); assert.equal(t.orden.motivo_ingreso, 'Pantalla en negro'); assert.equal(t.orden.servicio_codigo, 'SER008');
  assert.equal(t.orden.presupuesto_clp, 25000); assert.equal(t.orden.aprobado_cliente, true); assert.equal(t.orden.retiro_inmediato, true);
  const ev = (await db.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 AND contenido LIKE 'Ticket editado%'`, [id])).rows;
  assert.equal(ev.length, 1); assert.match(ev[0].contenido, /contacto/); assert.match(ev[0].contenido, /asunto/); assert.match(ev[0].contenido, /descripción/); assert.match(ev[0].contenido, /canal/); assert.match(ev[0].contenido, /datos del tipo/);

  // vaciar campos opcionales
  const r2 = await T.editarTicket(sql, id, { resolucion: '', vencimiento: '', descripcion: '', marca: '', cliente_rut: '' }, autor);
  assert.ok(r2.ok, JSON.stringify(r2));
  const t2 = await T.leerTicket(sql, id);
  assert.equal(t2.resolucion, null); assert.equal(t2.vencimiento_en, null); assert.ok(!t2.descripcion); assert.ok(!t2.orden.marca); assert.ok(!t2.cliente.rut);
  // sin cambios: no deja un registro de edición nuevo
  const antes = (await db.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1`, [id])).rows[0].n;
  assert.ok((await T.editarTicket(sql, id, { asunto: 'Orden corregida' }, autor)).ok);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1`, [id])).rows[0].n, antes);
  assert.equal((await T.editarTicket(sql, 99999, { asunto: 'x' }, autor)).status, 404);
});

test('editar ticket: cambiar de tiquetera crea la ficha de la nueva y ajusta el estado', async () => {
  const { db, sql } = await crearBase();
  const { ticket } = await T.crearTicket(sql, { tipo: 'lead', origen: 'manual', cliente: { nombre: 'Luis', telefono: '+56933334444' }, asunto: 'Consulta', lead: { producto_interes: 'Pantalla HP' } }, autor);
  const id = ticket.id;
  await T.cambiarEstado(sql, id, 'cerrado_sin_datos', autor);
  // el estado "cerrado_sin_datos" no existe en Postventa: vuelve a "abierto" y el ticket se reabre
  const r = await T.editarTicket(sql, id, { tipo: 'postventa', motivo: 'cancelacion', numero_pedido: '#12345' }, autor);
  assert.ok(r.ok, JSON.stringify(r));
  let t = await T.leerTicket(sql, id);
  assert.equal(t.tipo, 'postventa'); assert.equal(t.estado, 'abierto'); assert.equal(t.cerrado_en, null);
  assert.equal(t.postventa.motivo, 'cancelacion'); assert.equal(t.postventa.numero_pedido, '#12345');
  assert.equal(t.lead.producto_interes, 'Pantalla HP', 'los datos de la tiquetera anterior quedan guardados');
  // a servicio técnico: nace con su N° de orden correlativo
  const r2 = await T.editarTicket(sql, id, { tipo: 'servicio_tecnico', estado: 'extension', modelo: 'Dell 5420' }, autor);
  assert.ok(r2.ok, JSON.stringify(r2));
  t = await T.leerTicket(sql, id);
  assert.equal(t.tipo, 'servicio_tecnico'); assert.equal(t.estado, 'extension'); assert.ok(t.orden.numero_os >= 3162); assert.equal(t.orden.modelo, 'Dell 5420');
  // lead cerrado como contactado desde la edición pide el canal
  const l = await T.crearTicket(sql, { tipo: 'lead', cliente: { nombre: 'Eva', telefono: '+56944445555' }, asunto: 'Otro' }, autor);
  const e1 = await T.editarTicket(sql, l.ticket.id, { estado: 'cerrado_contactado' }, autor);
  assert.match(e1.error, /canal/i);
  const e2 = await T.editarTicket(sql, l.ticket.id, { estado: 'cerrado_contactado', canal_contacto: 'whatsapp' }, autor);
  assert.ok(e2.ok, JSON.stringify(e2));
  assert.equal((await T.leerTicket(sql, l.ticket.id)).lead.canal_contacto, 'whatsapp');
  // un ticket sin cliente recibe uno al editar el contacto
  await db.query('UPDATE tickets SET cliente_id = NULL WHERE id = $1', [l.ticket.id]);
  assert.ok((await T.editarTicket(sql, l.ticket.id, { cliente_nombre: 'Eva Gómez', cliente_email: 'eva@correo.cl' }, autor)).ok);
  assert.equal((await T.leerTicket(sql, l.ticket.id)).cliente.nombre, 'Eva Gómez');
});
