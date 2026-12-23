// Cambio de estado de un ticket: se avisa por correo al CLIENTE (Soporte TI por la cola del buzón; Servicio técnico y Postventa al instante). Los leads no.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-correo.js';
import { textoAvisoEstado } from '../../lib/tickets-aviso-estado.js';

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
const crear = async (sql, tipo, email = 'ana@correo.cl') =>
  (await T.crearTicket(sql, { tipo, origen: 'manual', asunto: 'No enciende el notebook', cliente: { nombre: 'Ana Pérez', email } }, yo)).ticket.id;
const cola = async (sql, id) => (await sql.query('SELECT * FROM tk_salida WHERE ticket_id = $1 ORDER BY id', [id])).rows;

test('Soporte TI: cada cambio de estado deja un correo al cliente en la cola del buzón, y al cerrar dice cómo reabrir', async () => {
  const { sql } = await crearBase();
  const id = await crear(sql, 'soporte_ti');
  assert.equal((await cola(sql, id)).length, 0, 'crear el ticket no es un cambio de estado');

  const r = await T.cambiarEstado(sql, id, 'en_desarrollo', yo);
  assert.equal(r.clienteAvisado, true);
  await T.cambiarEstado(sql, id, 'en_desarrollo', yo); // sin cambio: no repite
  await T.cambiarEstado(sql, id, 'cerrado', yo);
  await T.cambiarEstado(sql, id, 'abierto', yo);

  const s = await cola(sql, id);
  assert.equal(s.length, 3);
  assert.ok(s.every((m) => m.para === 'ana@correo.cl' && m.estado === 'pendiente' && /\[#\d+\]/.test(m.asunto)));
  assert.match(s[0].asunto, /cambió de estado: En desarrollo/);
  assert.match(s[1].asunto, /^Cerramos tu ticket/);
  assert.match(s[1].cuerpo, /responde este correo y lo volveremos a abrir/);
  assert.match(s[2].asunto, /^Reabrimos tu ticket/);
  assert.match(s[2].cuerpo, /Soporte TI · IndexPro/);
  // un aviso automático no cuenta como respuesta del equipo
  const { rows } = await sql.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'contacto_cliente'`, [id]);
  assert.equal(rows[0].n, 0);
});

test('Si el cliente responde un ticket cerrado, se reabre y se le avisa una sola vez', async () => {
  const { sql } = await crearBase();
  const id = await crear(sql, 'soporte_ti');
  await T.cambiarEstado(sql, id, 'cerrado', yo);
  const [cierre] = await cola(sql, id);
  const correo = (mid) => ({ id: mid, hilo: 'H-1', de: { nombre: 'Ana Pérez', email: 'ana@correo.cl' }, para: 'soporteti@indexpro.cl', asunto: `Re: ${cierre.asunto}`, texto: 'Sigue igual.', fecha: new Date().toISOString() });
  assert.equal((await C.procesarCorreo(sql, correo('r1'))).accion, 'agregado');
  await C.procesarCorreo(sql, correo('r2')); // ya está abierto: no vuelve a avisar
  const s = await cola(sql, id);
  assert.equal(s.length, 2);
  assert.match(s[1].asunto, /^Reabrimos tu ticket/);
});

test('Servicio técnico y Postventa se envían al instante; un envío fallido no impide cambiar el estado y queda anotado', async () => {
  const { sql } = await crearBase();
  const enviados = [];
  const enviar = async (m) => { enviados.push(m); return { enviado: true }; };
  const st = await crear(sql, 'servicio_tecnico');
  await T.cambiarEstado(sql, st, 'por_retirar', yo, { enviar });
  assert.equal(enviados[0].para, 'ana@correo.cl');
  assert.equal(enviados[0].responderA, T.DIRECCION_SERVICIO);
  assert.match(enviados[0].asunto, /Listo para retiro/);
  assert.equal((await cola(sql, st))[0].estado, 'enviado'); // ya salió: el script del buzón no lo vuelve a mandar

  const pv = await crear(sql, 'postventa');
  const r = await T.cambiarEstado(sql, pv, 'designado', yo, { enviar: async () => ({ enviado: false, motivo: 'sin correo configurado' }) });
  assert.equal(r.ok, true);
  assert.equal(r.clienteAvisado, false);
  assert.equal(r.ticket.estado, 'designado');
  assert.equal((await cola(sql, pv)).length, 0);
  const { rows } = await sql.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 AND autor_nombre = 'Aviso al cliente'`, [pv]);
  assert.match(rows[0].contenido, /No se pudo avisar.*sin correo configurado/);
});

test('No se avisa a leads, a casillas propias, a remitentes automáticos ni sin correo', async () => {
  const { sql } = await crearBase();
  const enviar = async () => { throw new Error('no debía enviar'); };
  for (const [tipo, email, estado] of [['lead', 'ana@correo.cl', 'cerrado_sin_datos'], ['soporte_ti', 'soporteti@indexpro.cl', 'cerrado'], ['soporte_ti', 'no-reply@correo.cl', 'cerrado']]) {
    const id = await crear(sql, tipo, email);
    assert.equal((await T.cambiarEstado(sql, id, estado, yo, { enviar })).clienteAvisado, false, `${tipo} ${email}`);
    assert.equal((await cola(sql, id)).length, 0);
  }
  const sinCorreo = (await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'manual', asunto: 'Sin correo', cliente: { nombre: 'Pedro', telefono: '+56911111111' } }, yo)).ticket.id;
  assert.equal((await T.cambiarEstado(sql, sinCorreo, 'cerrado', yo, { enviar })).clienteAvisado, false);
  assert.equal(textoAvisoEstado({ tipo: 'lead', numero: 1, anterior: { clave: 'abierto' }, nuevo: { clave: 'cerrado_contactado', cierra: true } }), null);
});
