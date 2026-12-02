// Orden de servicio desde el formulario web (ficha de ingreso): validación, ticket de Servicio técnico, adjuntos y correo, con Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as O from '../../lib/orden-servicio-ficha.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF'), Buffer.alloc(40)]);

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
  await T.guardarServicio(sql, { codigo: 'SER008', nombre: 'Diagnóstico para Notebook y PC', precio_clp: 15000 });
  return { db, sql };
}

const base = () => ({
  t: 60000, web: '',
  ficha: {
    equipo: 'Lenovo IdeaPad 3 15ITL6 / PF3ABC12', servicio: 'SER008', descripcion: 'No enciende, quizá la placa', estado_equipo: ['Equipo no enciende(*)', 'Deja cargador ORG'],
    fecha_diagnostico: '2026-12-04', firma: PNG.toString('base64'), acepta_terminos: true, como_nos_conocio: 'Otro', como_nos_conocio_otro: 'Un vecino',
    nombre: 'María', apellido: 'Pérez', rut: '12.345.678-k', telefono: '9 7515 7420', email: 'Maria@Correo.cl', fecha_ingreso: '2026-12-02T15:31', fecha_entrega: '2026-12-05',
    accesorios: ['Cargador Original'], discos: { 'Disco SSD': { 'Capacidad 1': '512 GB' } }, alertas: ['Olor a quemado', 'inventada'], fotos: [{ nombre: 'frente.jpg', datos: JPG.toString('base64') }],
  },
});

test('orden de servicio desde el formulario web', async () => {
  const { db, sql } = await crearBase();

  let r = await O.procesarOrdenServicio(sql, { ...base(), web: 'x' });
  assert.equal(r.descartado, 'honeypot');
  r = await O.procesarOrdenServicio(sql, { ...base(), t: 500 });
  assert.equal(r.descartado, 'demasiado_rapido');

  for (const [campo, msg] of [['equipo', /equipo/i], ['descripcion', /Descripci/], ['estado_equipo', /Estado del equipo/], ['firma', /firma/i], ['nombre', /Nombre/], ['fecha_entrega', /entrega/i]]) {
    const b = base(); delete b.ficha[campo];
    r = await O.procesarOrdenServicio(sql, b);
    assert.equal(r.status, 400, campo); assert.match(r.error, msg, campo);
  }
  let b = base(); delete b.ficha.acepta_terminos; r = await O.procesarOrdenServicio(sql, b); assert.equal(r.status, 400);
  b = base(); delete b.ficha.telefono; delete b.ficha.email; r = await O.procesarOrdenServicio(sql, b); assert.equal(r.status, 400);
  b = base(); b.ficha.servicio = 'XXX'; r = await O.procesarOrdenServicio(sql, b); assert.equal(r.status, 400);
  b = base(); b.ficha.firma = Buffer.from('no soy png').toString('base64'); r = await O.procesarOrdenServicio(sql, b); assert.equal(r.status, 400);
  b = base(); b.ficha.fotos = [{ nombre: 'x.jpg', datos: Buffer.from('texto cualquiera largo largo largo').toString('base64') }]; r = await O.procesarOrdenServicio(sql, b); assert.equal(r.status, 400);

  const correos = [];
  r = await O.procesarOrdenServicio(sql, base(), { enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.numero_os, JSON.stringify(r));
  const { rows: [tk] } = await db.query(`SELECT * FROM tickets WHERE numero = $1`, [r.numero]);
  assert.equal(tk.tipo, 'servicio_tecnico'); assert.equal(tk.origen, 'formulario_web'); assert.equal(tk.asunto, 'Orden de Servicio N°' + r.numero_os);
  assert.equal(new Date(tk.vencimiento_en).toISOString(), '2026-12-04T21:00:00.000Z');
  const t = await T.leerTicket(sql, tk.id);
  assert.equal(t.cliente.nombre, 'María Pérez'); assert.equal(t.cliente.email, 'maria@correo.cl'); assert.equal(t.cliente.telefono, '+56975157420'); assert.equal(t.cliente.rut, '12345678-K');
  assert.ok(t.orden.ficha.respuestas.equipo.startsWith('Lenovo')); assert.equal(t.orden.ficha.respuestas.como_nos_conocio, 'Otro: Un vecino'); assert.deepEqual(t.orden.ficha.respuestas.alertas, ['Olor a quemado']);
  assert.equal(t.orden.servicio_codigo, 'SER008'); assert.equal(t.orden.accesorios_recibidos, 'Cargador Original');
  assert.ok(t.adjuntos.some(a => a.nombre === 'Firma del cliente.png') && t.adjuntos.some(a => /^Equipo 1\./.test(a.nombre))); assert.ok(t.orden.ficha.firma_adjunto_id);
  const pdf = t.adjuntos.find(a => a.nombre === 'Orden de Servicio N°' + r.numero_os + '.pdf');
  assert.ok(pdf && pdf.mime === 'application/pdf', 'el PDF de la orden queda adjunto al ticket');
  const { rows: [pr] } = await db.query('SELECT contenido FROM tk_adjuntos WHERE id = $1', [pdf.id]);
  assert.equal(Buffer.from(pr.contenido).slice(0, 5).toString(), '%PDF-');
  // orden creada a mano (sin ficha): también lleva PDF, y regenerarlo reemplaza el anterior
  const m = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'manual', cliente: { nombre: 'Ana Rojas', telefono: '+56911112222' }, orden: { modelo: 'Lenovo IdeaPad', motivo_ingreso: 'Pantalla con líneas' } }, { id: null, nombre: 'Prueba' });
  assert.ok((await T.adjuntarPdfOrden(sql, m.ticket.id, null)).ok); await T.adjuntarPdfOrden(sql, m.ticket.id, null);
  assert.equal((await db.query(`SELECT 1 FROM tk_adjuntos WHERE ticket_id = $1 AND mime = 'application/pdf'`, [m.ticket.id])).rows.length, 1);
  assert.match(t.descripcion, /Datos del cliente/); assert.match(t.descripcion, /TÉRMINOS Y CONDICIONES/);
  assert.equal(correos.length, 1); assert.equal(correos[0].para, 'maria@correo.cl'); assert.match(correos[0].asunto, /Orden de Servicio N°/);

  r = await O.procesarOrdenServicio(sql, base());
  assert.ok(r.duplicado, 'el doble envío no duplica la orden');

  const res = { h: {}, setHeader(k, v) { this.h[k] = v; }, status(c) { this.c = c; return this; }, json(o) { this.o = o; return this; }, end() { return this; } };
  await O.manejarOrdenServicioPublico({ method: 'GET', headers: {}, query: {}, socket: {} }, res, { getSql: async () => sql });
  assert.equal(res.c, 200);
  assert.ok(res.o.esquema.pasos.length === 6 && res.o.servicios.some(s => s.codigo === 'SER008') && res.o.condiciones.includes('GARANTÍA'));
});
