// Respuestas de clientes a correos del ERP que Zoho deja como ticket de Soporte TI: se suman al ticket citado, no crean ticket en Soporte TI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as Z from '../../lib/tickets-zoho.js';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaUsuarios(sql).catch(async () => { await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`); });
  await T.asegurarTablasTickets(sql);
  return sql;
}
const yo = { id: null, nombre: 'Prueba' };
const mapeado = (id, numero, asunto, correo) => ({
  zoho_id: String(id), zoho_numero: numero, zoho_dept_id: '299066000000006907', tipo: 'soporte_ti', estado: 'abierto', estado_desconocido: null, prioridad: 'media', asunto,
  descripcion: 'Quedo atento a su respuesta', creado_en: '2026-12-14T16:44:00Z', cerrado_en: null, ultimo_movimiento_en: '2026-12-14T16:44:00Z', vencimiento_en: null,
  cliente: { nombre: 'Cristofer', email: correo, telefono: null, rut: null }, agente_id: null, origen: 'correo', hilos_n: 1,
});

test('una respuesta a una orden de servicio que Zoho dejó en Soporte TI se suma a la orden y no vuelve a copiarse', async () => {
  const sql = await crearBase();
  const os = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'formulario_web', cliente: { nombre: 'Cristofer', email: 'cris@correo.cl' }, orden: { modelo: 'HP 15', motivo_ingreso: 'No enciende' } }, yo);
  const num = os.ticket.numero;

  const g = await Z.guardarTicketMapeado(sql, mapeado('9001', 27130, `RE: Orden de Servicio N°3187 — IndexStore [#${num}]`, 'cris@correo.cl'));
  assert.equal(g.accion, 'fusionado');
  assert.equal(g.id, os.ticket.id);
  const { rows: ti } = await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE tipo = 'soporte_ti'`);
  assert.equal(ti[0].n, 0);
  const { rows: ev } = await sql.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'contacto_cliente'`, [os.ticket.id]);
  assert.equal(ev.length, 1);
  assert.match(ev[0].contenido, /Quedo atento/);
  const { rows: t } = await sql.query('SELECT cliente_respondio_en FROM tickets WHERE id = $1', [os.ticket.id]);
  assert.ok(t[0].cliente_respondio_en);

  // en la siguiente sincronización no se repite
  assert.equal((await Z.guardarTicketMapeado(sql, mapeado('9001', 27130, `RE: Orden de Servicio N°3187 — IndexStore [#${num}]`, 'cris@correo.cl'))).accion, 'sin_cambios');
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'contacto_cliente'`, [os.ticket.id])).rows[0].n, 1);

  // un correo común a soporteti@ sí crea ticket de Soporte TI
  assert.equal((await Z.guardarTicketMapeado(sql, mapeado('9002', 27131, 'No puedo iniciar sesión', 'otro@correo.cl'))).accion, 'creado');
});

test('la reparación mueve los tickets ya copiados a su ticket citado y los quita de Soporte TI', async () => {
  const sql = await crearBase();
  const os = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'formulario_web', cliente: { nombre: 'Pablo', email: 'pablo@correo.cl' }, orden: { modelo: 'Dell' } }, yo);
  const ti = await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto: `Re: Orden de Servicio N°3180 [#${os.ticket.numero}]`, descripcion: 'Gracias, quedo atento', zoho_ticket_id: '9100', cliente: { nombre: 'Pablo', email: 'pablo@correo.cl' } }, yo);
  const real = await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto: 'Mantenimiento', zoho_ticket_id: '9101', cliente: { nombre: 'Eva', email: 'eva@correo.cl' } }, yo);
  assert.ok(ti.ticket && real.ticket);

  const prueba = await Z.repararRespuestasEnSoporteTI(sql, { simular: true });
  assert.equal(prueba.length, 1);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE tipo = 'soporte_ti'`)).rows[0].n, 2); // simular no toca nada

  const r = await Z.repararRespuestasEnSoporteTI(sql);
  assert.equal(r.length, 1);
  assert.equal(r[0].pasa_a, os.ticket.numero);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE tipo = 'soporte_ti'`)).rows[0].n, 1); // queda solo el ticket común
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'contacto_cliente'`, [os.ticket.id])).rows[0].n, 1);
  assert.equal((await Z.repararRespuestasEnSoporteTI(sql)).length, 0); // repetirlo no hace nada más
});
