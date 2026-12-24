// Orden de servicio desde el formulario web (ficha de ingreso): validación, ticket de Servicio técnico, adjuntos y correo, con Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as O from '../../lib/orden-servicio-ficha.js';
import * as E from '../../lib/orden-servicio-esquema.js';
import { generarPdfOrden } from '../../lib/orden-servicio-pdf.js';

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
    equipo: 'Lenovo IdeaPad 3 15ITL6 / PF3ABC12', servicio: 'SER008', motivo_diagnostico: 'No enciende, quizá la placa', estado_equipo: ['Equipo no enciende(*)', 'Deja cargador ORG'],
    firma: PNG.toString('base64'), acepta_terminos: true, como_nos_conocio: 'Otro', como_nos_conocio_otro: 'Un vecino',
    nombre: 'María', apellido: 'Pérez', rut: '12.345.678-k', telefono: '9 7515 7420', email: 'Maria@Correo.cl', fecha_ingreso: '2026-12-02T15:31', fecha_entrega: '2026-12-05',
    accesorios: ['Funda'], discos: { 'Disco SSD': { 'Capacidad 1': '512 GB' } }, alertas: 'Olor a quemado y a tabaco', fotos: [{ nombre: 'frente.jpg', datos: JPG.toString('base64') }],
  },
});

test('orden de servicio desde el formulario web', async () => {
  const { db, sql } = await crearBase();

  let r = await O.procesarOrdenServicio(sql, { ...base(), web: 'x' });
  assert.equal(r.descartado, 'honeypot');
  r = await O.procesarOrdenServicio(sql, { ...base(), t: 500 });
  assert.equal(r.descartado, 'demasiado_rapido');

  for (const [campo, msg] of [['equipo', /equipo/i], ['motivo_diagnostico', /Motivo/], ['estado_equipo', /Estado del equipo/], ['firma', /firma/i], ['nombre', /Nombre/], ['fecha_entrega', /entrega/i]]) {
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
  assert.equal(new Date(tk.vencimiento_en).toISOString(), '2026-12-05T21:00:00.000Z');
  const t = await T.leerTicket(sql, tk.id);
  assert.equal(t.cliente.nombre, 'María Pérez'); assert.equal(t.cliente.email, 'maria@correo.cl'); assert.equal(t.cliente.telefono, '+56975157420'); assert.equal(t.cliente.rut, '12345678-K');
  assert.ok(t.orden.ficha.respuestas.equipo.startsWith('Lenovo')); assert.equal(t.orden.ficha.respuestas.como_nos_conocio, 'Otro: Un vecino'); assert.equal(t.orden.ficha.respuestas.alertas, 'Olor a quemado y a tabaco');
  assert.equal(t.orden.servicio_codigo, 'SER008'); assert.equal(t.orden.accesorios_recibidos, 'Deja cargador ORG, Funda'); assert.equal(t.orden.motivo_ingreso, 'No enciende, quizá la placa');
  assert.ok(t.adjuntos.some(a => a.nombre === 'Firma del cliente.png') && t.adjuntos.some(a => /^Equipo 1\./.test(a.nombre))); assert.ok(t.orden.ficha.firma_adjunto_id);
  const pdf = t.adjuntos.find(a => a.nombre === 'Orden de Servicio N°' + r.numero_os + '.pdf');
  assert.ok(pdf && pdf.mime === 'application/pdf', 'el PDF de la orden queda adjunto al ticket');
  const { rows: [pr] } = await db.query('SELECT contenido FROM tk_adjuntos WHERE id = $1', [pdf.id]);
  assert.equal(Buffer.from(pr.contenido).slice(0, 5).toString(), '%PDF-');
  // orden creada a mano (sin ficha): también lleva PDF, y regenerarlo reemplaza el anterior
  const m = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'manual', cliente: { nombre: 'Ana Rojas', telefono: '+56911112222' }, orden: { modelo: 'Lenovo IdeaPad', motivo_ingreso: 'Pantalla con líneas' } }, { id: null, nombre: 'Prueba' });
  assert.ok((await T.adjuntarPdfOrden(sql, m.ticket.id, null)).ok); await T.adjuntarPdfOrden(sql, m.ticket.id, null);
  assert.equal((await db.query(`SELECT 1 FROM tk_adjuntos WHERE ticket_id = $1 AND mime = 'application/pdf'`, [m.ticket.id])).rows.length, 1);
  // la fecha de ingreso la pone el sistema (hora de Chile), no el navegador
  assert.match(t.orden.ficha.respuestas.fecha_ingreso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/); assert.notEqual(t.orden.ficha.respuestas.fecha_ingreso, '2026-12-02T15:31');
  assert.equal(t.orden.ficha.version, E.ESQUEMA_FICHA_VERSION);
  assert.ok(t.descripcion.startsWith('Este ticket contiene una ficha adjunta') && t.descripcion.includes('Orden de Servicio N°' + r.numero_os + '.')); assert.match(t.descripcion, /Datos del cliente/); assert.doesNotMatch(t.descripcion, /TÉRMINOS Y CONDICIONES/);
  assert.equal(correos.length, 1); assert.equal(correos[0].para, 'maria@correo.cl'); assert.match(correos[0].asunto, /Orden de Servicio N°/); assert.match(correos[0].texto, /aceptaste al firmar/);

  r = await O.procesarOrdenServicio(sql, base());
  assert.ok(r.duplicado, 'el doble envío no duplica la orden');

  const res = { h: {}, setHeader(k, v) { this.h[k] = v; }, status(c) { this.c = c; return this; }, json(o) { this.o = o; return this; }, end() { return this; } };
  await O.manejarOrdenServicioPublico({ method: 'GET', headers: {}, query: {}, socket: {} }, res, { getSql: async () => sql });
  assert.equal(res.c, 200);
  assert.ok(res.o.esquema.pasos.length === 6 && res.o.servicios.some(s => s.codigo === 'SER008') && res.o.condiciones.includes('GARANTÍA'));
});

test('las fichas antiguas se siguen dibujando con su versión del esquema', async () => {
  const campos = (v) => E.esquemaFicha(v).pasos.flatMap((p) => p.bloques.map((b) => b.id));
  assert.equal(E.ESQUEMA_FICHA_VERSION, 2);
  for (const id of ['tipo_servicio', 'descripcion', 'fecha_diagnostico', 'seguridad', 'grafica_modelo', 'pendiente_aprobacion']) {
    assert.ok(campos(1).includes(id), 'la versión 1 conserva ' + id);
    assert.ok(!campos(2).includes(id), 'la versión 2 ya no tiene ' + id);
  }
  // firma y aceptación de términos van al final (paso de datos del cliente)
  const ultimo = E.ESQUEMA_FICHA.pasos.at(-1).bloques.map((b) => b.id);
  assert.deepEqual(ultimo.slice(-2), ['acepta_terminos', 'firma']);
  // una ficha v1 con datos de campos que ya no existen igual genera su PDF
  const pdf = await generarPdfOrden({ numeroOs: 1, ficha: { version: 1, respuestas: { equipo: 'HP 15', descripcion: 'No enciende', seguridad: ['Clave BIOS'], clausulas: [] } }, condiciones: 'Términos' });
  assert.equal(Buffer.from(pdf).slice(0, 5).toString(), '%PDF-');
});
