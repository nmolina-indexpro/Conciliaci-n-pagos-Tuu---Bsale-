// Métricas de Tickets: filtro por tiquetera (una sola, o todas) con Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import { calcularMetricas } from '../../lib/tickets-metricas.js';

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

test('métricas por tiquetera: cada tiquetera se ve sola y sin tiquetera suma todas', async () => {
  const { sql } = await crearBase();
  await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'meson', cliente: { nombre: 'Ana', telefono: '+56911112222' }, asunto: 'Orden 1', orden: { modelo: 'IdeaPad', motivo_ingreso: 'No enciende' } }, autor);
  await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'meson', cliente: { nombre: 'Beto', telefono: '+56933334444' }, asunto: 'Orden 2', orden: { modelo: 'Aspire', motivo_ingreso: 'Pantalla' } }, autor);
  await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', cliente: { nombre: 'Carla', email: 'carla@correo.cl' }, asunto: 'Clave' }, autor);

  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
  const todas = await calcularMetricas(sql, { desde: hoy, hasta: hoy });
  assert.equal(todas.tipo, null);
  assert.equal(todas.total, 3);
  assert.equal(todas.porTipo.length, 4);
  assert.equal(todas.porEstado, null);

  const st = await calcularMetricas(sql, { desde: hoy, hasta: hoy, tipo: 'servicio_tecnico' });
  assert.equal(st.tipo, 'servicio_tecnico');
  assert.equal(st.tipoEtiqueta, 'Servicio técnico');
  assert.equal(st.total, 2);
  assert.equal(st.porTipo.length, 1);
  assert.equal(st.porTipo[0].tipo, 'servicio_tecnico');
  assert.equal(st.porOrigen.reduce((s, o) => s + o.total, 0), 2);
  assert.equal(st.cargaPorAgente.reduce((s, a) => s + a.abiertos, 0), 2, 'la carga por agente solo cuenta la tiquetera elegida');
  assert.equal(st.porEstado.reduce((s, e) => s + e.n, 0), 2);
  assert.ok(st.porEstado.length >= 2 && st.porEstado.every((e) => e.etiqueta));

  const ti = await calcularMetricas(sql, { desde: hoy, hasta: hoy, tipo: 'soporte_ti' });
  assert.equal(ti.total, 1);
  assert.equal(ti.cargaPorAgente.reduce((s, a) => s + a.abiertos, 0), 1);

  // Una tiquetera sin tickets en el período da ceros (no error), y un valor inválido se ignora (= todas).
  const lead = await calcularMetricas(sql, { desde: hoy, hasta: hoy, tipo: 'lead' });
  assert.equal(lead.total, 0);
  assert.equal(lead.cargaPorAgente.length, 0);
  const invalida = await calcularMetricas(sql, { desde: hoy, hasta: hoy, tipo: "x'; DROP TABLE tickets;--" });
  assert.equal(invalida.tipo, null);
  assert.equal(invalida.total, 3);
});
