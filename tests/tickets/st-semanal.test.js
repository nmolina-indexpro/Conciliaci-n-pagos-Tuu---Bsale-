// Resumen semanal de tickets de Servicio Técnico (correo de los viernes) y el aviso por respuesta que reemplaza para quien lo recibe.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios, asegurarTablaNotificaciones } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import { TIPOS_NOTIFICACION, programacionDe, obtenerSuscriptoresEmail } from '../../lib/notificaciones.js';
import { notificarTicketTI } from '../../lib/tickets-aviso.js';
import { TIPO_ST_SEMANAL, leerTicketsSemana, resumirTickets, armarCorreoStSemanal, sinMontos } from '../../lib/tickets-st-semanal.js';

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
  await asegurarTablaNotificaciones(sql);
  return { db, sql };
}
const yo = { id: null, nombre: 'Ejecutivo Prueba' };
const crear = (sql, extra = {}) => T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'manual', asunto: 'Orden de servicio', cliente: { nombre: 'Cliente Ejemplo', email: 'cliente@example.test' }, ...extra }, yo).then((r) => r.ticket.id);
const envejecer = (sql, id, dias, estado = 'abierto') => sql.query(
  `UPDATE tickets SET creado_en = now() - make_interval(days => $2), ultimo_movimiento_en = now() - make_interval(days => $2), estado = $3 WHERE id = $1`, [id, dias, estado]);

test('separa los tickets de la semana de los abiertos sin movimiento, resume cada uno y no muestra montos', async () => {
  const { sql } = await crearBase();
  const nuevo = await crear(sql);
  const quieto = await crear(sql);
  const viejoCerrado = await crear(sql);
  await envejecer(sql, quieto, 20, 'designado');
  await envejecer(sql, viejoCerrado, 40, 'entregado');
  await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Otro tipo', cliente: { nombre: 'Persona', email: 'p@example.test' } }, yo);

  const datos = await leerTicketsSemana(sql);
  assert.deepEqual(datos.semana.map((t) => t.id), [nuevo]);
  assert.deepEqual(datos.quietos.map((t) => t.id), [quieto]);

  let llamadas = 0;
  const generar = async () => { llamadas++; return JSON.stringify({ titulo: 'Notebook no enciende', hitos: [{ fecha: '02-11', texto: 'Cliente aprueba $45.000' }], falta: 'Cambiar la placa' }); };
  assert.deepEqual(await resumirTickets(sql, datos.semana, generar), { conResumen: 1, sinResumen: 0 });
  await resumirTickets(sql, datos.semana, generar);
  assert.equal(llamadas, 1, 'el resumen vigente no se vuelve a pedir');

  const { asunto, html, resumen } = armarCorreoStSemanal(datos, { urlBase: 'https://erp.example.test' });
  assert.match(asunto, /^Servicio Técnico, semana del .+: 1 ingreso, 2 abiertos$/);
  assert.ok(html.includes('Notebook no enciende') && html.includes('Cambiar la placa'));
  assert.ok(html.includes('Abiertos sin movimiento'));
  assert.ok(html.includes(`/tickets.html#t=${nuevo}`) && html.includes(`/tickets.html#t=${quieto}`));
  assert.ok(!html.includes('45.000') && !/\$\s?\d/.test(html));
  assert.ok(!/undefined|NaN/.test(html));
  assert.deepEqual([resumen.nuevos, resumen.abiertos, resumen.sinMovimiento], [1, 2, 1]);
});

test('si la IA falla el correo sale igual, y sin tickets también', async () => {
  const { sql } = await crearBase();
  await crear(sql);
  const datos = await leerTicketsSemana(sql);
  assert.deepEqual(await resumirTickets(sql, datos.semana, async () => { throw new Error('sin saldo'); }), { conResumen: 0, sinResumen: 1 });
  assert.ok(armarCorreoStSemanal(datos).html.includes('Ver ticket'));
  const vacio = armarCorreoStSemanal({ desde: new Date('2026-11-01T12:00:00Z'), hasta: new Date('2026-11-08T12:00:00Z'), semana: [], quietos: [] });
  assert.ok(vacio.html.includes('no hubo tickets'));
  assert.equal(sinMontos('paga $ 12.990 y 20 lucas'), 'paga (monto) y (monto)');
});

test('quien recibe el semanal no recibe cada respuesta de Servicio Técnico; los demás y las otras tiqueteras siguen igual', async () => {
  const { sql } = await crearBase();
  const [duenoDefecto] = TIPOS_NOTIFICACION[TIPO_ST_SEMANAL].destinatariosPorDefecto;
  assert.ok(duenoDefecto);
  const tecnico = 'tecnico@example.test';
  for (const email of [duenoDefecto, tecnico]) {
    const { rows: [u] } = await sql.query(`INSERT INTO usuarios (email, nombre, password_hash) VALUES ($1, 'Persona', 'x') RETURNING id`, [email])
      .catch(() => sql.query(`INSERT INTO usuarios (email, nombre) VALUES ($1, 'Persona') RETURNING id`, [email]));
    await sql.query(`INSERT INTO notificaciones_suscriptores (tipo, usuario_id) VALUES ('tickets-soporte-ti', $1)`, [u.id]);
  }
  const avisar = async (tiquetera) => {
    const enviados = [];
    await notificarTicketTI(sql, { evento: 'respuesta', ticketId: 1, numero: 1, asunto: 'Orden', tiquetera, cliente: { nombre: 'Cliente' }, texto: 'Hola' },
      { enviar: async (m) => { enviados.push(m.para); return { enviado: true }; }, esperaMs: 0 });
    return enviados.sort();
  };
  assert.deepEqual(await avisar('Servicio técnico'), [tecnico]);
  assert.deepEqual(await obtenerSuscriptoresEmail(sql, TIPO_ST_SEMANAL), [duenoDefecto]);
  assert.deepEqual(await avisar('Postventa'), [duenoDefecto, tecnico].sort());
  assert.deepEqual(await avisar('Soporte TI'), [duenoDefecto, tecnico].sort());
  await sql.query(`UPDATE notificaciones_config SET activa = false WHERE tipo = $1`, [TIPO_ST_SEMANAL]);
  assert.deepEqual(await avisar('Servicio técnico'), [duenoDefecto, tecnico].sort(), 'con el semanal apagado vuelven los avisos');
});

test('la notificación está registrada con su cron de los viernes y la ruta pública del cron', () => {
  assert.equal(programacionDe(TIPO_ST_SEMANAL).modo, 'fija');
  const vercel = JSON.parse(fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(vercel.crons.filter((c) => c.path === '/api/negocio?recurso=tickets-st-semanal').map((c) => c.schedule), ['0 21 * * 5']);
  assert.match(fs.readFileSync(new URL('../../middleware.ts', import.meta.url), 'utf8'), /'tickets-st-semanal'/);
});
