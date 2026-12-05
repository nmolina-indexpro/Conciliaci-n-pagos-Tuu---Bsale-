// Correo de los tickets: respuestas del cliente que se suman al ticket correcto (ERP, Zoho u orden de servicio) y respuestas del equipo desde cualquier tiquetera,
// con adjuntos. Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-correo.js';
import * as O from '../../lib/orden-servicio-ficha.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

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
const autor = { id: null, nombre: 'Prueba' };
const correo = (id, asunto, extra = {}) => ({ id, hilo: 'H-' + id, de: { nombre: 'Cliente', email: 'cliente@correo.cl' }, para: 'soporteti@indexpro.cl', asunto, texto: 'Hola, gracias.', fecha: new Date().toISOString(), ...extra });
const fichaWeb = () => ({
  t: 60000, web: '',
  ficha: { equipo: 'Lenovo IdeaPad 3', servicio: 'SER008', motivo_diagnostico: 'No enciende', estado_equipo: ['Equipo no enciende(*)'], firma: PNG.toString('base64'), acepta_terminos: true,
    como_nos_conocio: 'Otro', como_nos_conocio_otro: 'Un vecino', fecha_ingreso: '2026-12-02T15:31', nombre: 'María', apellido: 'Pérez', rut: '12.345.678-k', telefono: '9 7515 7420', email: 'maria@correo.cl', fecha_entrega: '2026-12-20' },
});

test('el correo de confirmación de la orden lleva el PDF, el N° del ticket y a dónde responder', async () => {
  const { sql } = await crearBase();
  const enviados = [];
  const r = await O.procesarOrdenServicio(sql, fichaWeb(), { enviarCorreo: async (c) => { enviados.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.numero_os, JSON.stringify(r));
  assert.equal(enviados.length, 1);
  const c = enviados[0];
  assert.match(c.asunto, new RegExp(`Orden de Servicio N°${r.numero_os} — IndexStore \\[#${r.numero}\\]`));
  assert.equal(c.responderA, 'soporteti@indexpro.cl');
  assert.equal(c.adjuntos.length, 1); assert.equal(c.adjuntos[0].nombre, `Orden de Servicio N°${r.numero_os}.pdf`); assert.equal(c.adjuntos[0].tipo, 'application/pdf');
  assert.equal(Buffer.from(c.adjuntos[0].base64, 'base64').slice(0, 5).toString(), '%PDF-');
  assert.match(c.texto, /Adjuntamos tu orden en PDF/); assert.match(c.html, /responde este correo/);
  const { ticket: t } = { ticket: await T.leerTicket(sql, (await sql.query('SELECT id FROM tickets WHERE numero = $1', [r.numero])).rows[0].id) };
  assert.ok(t.eventos.some((e) => /orden en PDF adjunta/.test(e.contenido || '')));

  // un fallo de envío deja el motivo en la Historia
  const r2 = await O.procesarOrdenServicio(sql, { ...fichaWeb(), ficha: { ...fichaWeb().ficha, equipo: 'HP 15', email: 'otra@correo.cl', telefono: '9 1111 2222' } }, { enviarCorreo: async () => ({ enviado: false, motivo: 'Brevo API respondió 400' }) });
  const t2 = await T.leerTicket(sql, (await sql.query('SELECT id FROM tickets WHERE numero = $1', [r2.numero])).rows[0].id);
  assert.ok(t2.eventos.some((e) => /No se pudo enviar el correo de confirmación.*Brevo API respondió 400/.test(e.contenido || '')));
});

test('la respuesta del cliente se suma al ticket correcto (ERP, Zoho u orden de servicio) en cualquier tiquetera', async () => {
  const { db, sql } = await crearBase();
  const os = await O.procesarOrdenServicio(sql, fichaWeb());
  const { rows: [tkOs] } = await db.query('SELECT id, numero FROM tickets WHERE numero = $1', [os.numero]);
  // 1) por el [#N] del ERP (ticket de Servicio técnico)
  let r = await C.procesarCorreo(sql, correo('m1', `Re: Orden de Servicio N°${os.numero_os} — IndexStore [#${os.numero}]`));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  // 2) por el N° de orden de servicio, sin el [#N] (el cliente cambió el asunto o respondió un correo antiguo)
  r = await C.procesarCorreo(sql, correo('m2', `RV: Orden de Servicio N° ${os.numero_os}`, { hilo: 'H-otro' }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  // 3) por el hilo de Gmail (el hilo se anotó con la primera respuesta)
  r = await C.procesarCorreo(sql, correo('m3', 'Una pregunta cualquiera', { hilo: 'H-m1' }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  assert.equal((await db.query('SELECT correo_hilo FROM tickets WHERE id = $1', [tkOs.id])).rows[0].correo_hilo, 'H-m1');

  // 4) respuesta a un correo enviado desde Zoho: "[## 26995 ##]" es el N° de Zoho, no el del ERP
  const z = await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto: 'Mantenimiento laptop', cliente: { nombre: 'Víctor', email: 'vgreene@mvs.cl' } }, autor);
  await db.query('UPDATE tickets SET zoho_numero = 26995, zoho_ticket_id = $2 WHERE id = $1', [z.ticket.id, 'z-26995']);
  const antes = (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
  r = await C.procesarCorreo(sql, correo('m4', '[## 26995 ##] Mantenimiento laptop', { de: { nombre: 'Víctor', email: 'vgreene@mvs.cl' } }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, z.ticket.numero);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n, antes, 'no crea un ticket nuevo');
  // el N° del ERP tiene prioridad si vienen los dos
  r = await C.procesarCorreo(sql, correo('m5', `Re: [## 26995 ##] algo [#${tkOs.numero}]`));
  assert.equal(r.numero, tkOs.numero);
  // sin ninguna referencia sigue creando un ticket de Soporte TI
  r = await C.procesarCorreo(sql, correo('m6', 'Consulta nueva sin número', { hilo: 'H-nuevo' }));
  assert.equal(r.accion, 'creado');
  assert.deepEqual(C.referenciasDeAsunto('Re: [## 26995 ##] Orden de Servicio N°3172 [#26791] #12345'), { erp: 26791, zoho: 26995, os: 3172, suelto: 12345 });
});

test('el equipo responde por correo desde cualquier tiquetera, con el PDF de la orden adjunto', async () => {
  const { db, sql } = await crearBase();
  const os = await O.procesarOrdenServicio(sql, fichaWeb());
  const { rows: [tk] } = await db.query('SELECT id, numero FROM tickets WHERE numero = $1', [os.numero]);
  const t = await T.leerTicket(sql, tk.id);
  const pdf = t.adjuntos.find((a) => a.mime === 'application/pdf');
  const firma = t.adjuntos.find((a) => a.nombre === 'Firma del cliente.png');
  assert.ok(pdf && firma);

  // adjunto de otro ticket o inexistente: rechazado, y no se encola nada
  const otro = await T.crearTicket(sql, { tipo: 'lead', cliente: { nombre: 'Eva', email: 'eva@correo.cl' }, asunto: 'Consulta' }, autor);
  let r = await T.encolarRespuesta(sql, otro.ticket.id, { texto: 'Hola', adjuntos: [pdf.id] }, autor);
  assert.match(r.error, /ya no está/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_salida')).rows[0].n, 0);

  r = await T.encolarRespuesta(sql, tk.id, { texto: 'Tu equipo ya fue diagnosticado.', adjuntos: [pdf.id] }, { id: null, nombre: 'Luiggi' });
  assert.ok(r.ok, JSON.stringify(r));
  const { rows: [s] } = await db.query('SELECT * FROM tk_salida WHERE id = $1', [r.salidaId]);
  assert.equal(s.para, 'maria@correo.cl'); assert.match(s.asunto, new RegExp(`^Re: Orden de Servicio N°${os.numero_os} \\[#${os.numero}\\]$`));
  assert.match(s.cuerpo, /Servicio Técnico · IndexStore/); assert.equal(s.nombre_remitente, 'Servicio Técnico · IndexStore');
  // también un lead
  const l = await T.encolarRespuesta(sql, otro.ticket.id, { texto: 'Hola Eva' }, autor);
  assert.ok(l.ok, JSON.stringify(l));

  // el script del buzón recibe el PDF en base64 y el nombre del remitente
  process.env.TICKETS_CORREO_KEY = 'clave-de-prueba';
  const res = { c: 200, status(c) { this.c = c; return this; }, json(o) { this.o = o; return this; } };
  await C.manejarTicketsCorreo({ method: 'POST', headers: { 'x-api-key': 'clave-de-prueba' }, body: { accion: 'salida_pendientes' } }, res, { getSql: async () => sql });
  assert.equal(res.c, 200);
  const m = res.o.mensajes.find((x) => x.id === r.salidaId);
  assert.equal(m.adjuntos.length, 1); assert.equal(m.adjuntos[0].nombre, pdf.nombre); assert.equal(Buffer.from(m.adjuntos[0].base64, 'base64').slice(0, 5).toString(), '%PDF-');
  assert.equal(m.nombre_remitente, 'Servicio Técnico · IndexStore'); assert.ok(!('ticket_id' in m));
  assert.equal(res.o.mensajes.find((x) => x.id === l.salidaId).adjuntos.length, 0);

  // la conversación deja constancia de los adjuntos
  const t2 = await T.leerTicket(sql, tk.id);
  assert.ok(t2.eventos.some((e) => /Correo enviado a maria@correo.cl/.test(e.contenido || '') && /\[Adjuntos: Orden de Servicio/.test(e.contenido)));
});
