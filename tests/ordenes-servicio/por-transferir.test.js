// Postventa > "Por transferir": 10 días corridos para devolver el dinero. Aviso al pasar a ese estado y recordatorio diario desde el día 7.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as Z from '../../lib/tickets-zoho.js';
import * as P from '../../lib/postventa-transferencias.js';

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
const dias = (n, desde = new Date()) => new Date(desde.getTime() + n * 86400000);

test('los días se cuentan desde que el ticket pasó a Por transferir y el plazo es de 10 días corridos', () => {
  const desde = new Date('2026-11-25T16:11:58Z');
  assert.equal(P.diasTranscurridos(desde, new Date('2026-11-25T20:00:00Z')), 0);
  assert.equal(P.diasTranscurridos(desde, new Date('2026-12-02T15:00:00Z')), 7);
  assert.equal(P.fechaLimite(desde), '2026-12-05');
  assert.equal(P.fechaRecordatorio(desde), '2026-12-02');
});

test('al pasar a Por transferir se avisa al instante; antes del día 7 no hay recordatorio y desde el 7 sí, con los vencidos aparte', async () => {
  const { sql } = await crearBase();
  const z = await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Problemas de pedidos/productos', cliente: { nombre: 'Ana Pérez', email: 'ana@correo.cl' } }, yo);
  const id = z.ticket.id;
  const enviados = [];
  const enviar = async (m) => { enviados.push(m); return { enviado: true }; };

  // fuera de Por transferir: nada que avisar
  assert.equal((await P.notificarPorTransferir(sql, id, { enviar })).enviados, 0);

  assert.equal((await T.cambiarEstado(sql, id, 'por_transferir', yo)).ok, true);
  const aviso = await P.notificarPorTransferir(sql, id, { enviar, cambiadoPor: yo.nombre });
  assert.equal(aviso.enviados, 1);
  assert.equal(enviados[0].para, 'nmolina@indexpro.cl');
  assert.match(enviados[0].asunto, /Por transferir/);
  assert.match(enviados[0].html, /Ana Pérez/);
  assert.match(enviados[0].html, /Fecha límite/);
  assert.doesNotMatch(enviados[0].html, /\$\s?\d/); // sin montos

  // día 3: todavía no hay recordatorio
  enviados.length = 0;
  let r = await P.enviarRecordatorioPorTransferir(sql, { enviar, ahora: dias(3) });
  assert.equal(r.enviado, false);
  assert.equal(enviados.length, 0);

  // día 7: "devolución pendiente"
  r = await P.enviarRecordatorioPorTransferir(sql, { enviar, ahora: dias(7) });
  assert.equal(r.enviado, true);
  assert.equal(r.porVencer, 1);
  assert.equal(r.vencidos, 0);
  assert.match(enviados[0].asunto, /Devolución pendiente/);
  assert.match(enviados[0].html, /Quedan 3 días/);

  // día 10: vence hoy; día 12: vencida
  assert.match((await P.armarCorreoRecordatorio(await P.pendientesPorTransferir(sql, { ahora: dias(10) }))).html, /Vence hoy/);
  enviados.length = 0;
  r = await P.enviarRecordatorioPorTransferir(sql, { enviar, ahora: dias(12) });
  assert.equal(r.vencidos, 1);
  assert.match(enviados[0].asunto, /vencida/);
  assert.match(enviados[0].html, /Vencido hace 2 días/);

  // pagado y cerrado: deja de aparecer
  assert.ok((await T.cambiarEstado(sql, id, 'cerrado', yo, { causa: 'falla_garantia' })).ok);
  enviados.length = 0;
  r = await P.enviarRecordatorioPorTransferir(sql, { enviar, ahora: dias(12) });
  assert.equal(r.enviado, false);
  assert.equal(enviados.length, 0);
});

test('para un ticket de Zoho el plazo cuenta desde el cambio de estado que informa su historial, no desde que se creó', async () => {
  const { sql } = await crearBase();
  const z = await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Problemas de pedidos/productos', cliente: { nombre: 'Enrique', email: 'e@correo.cl' } }, yo);
  const id = z.ticket.id;
  await sql.query(`UPDATE tickets SET estado = 'por_transferir', creado_en = '2026-11-23T13:40:23Z' WHERE id = $1`, [id]);
  const historia = { data: [
    { eventName: 'TicketUpdated', eventTime: '2026-11-25T16:11:58.000Z', eventInfo: [{ propertyName: 'Status', propertyValue: { previousValue: 'Designado', updatedValue: 'Por Transferir' } }] },
    { eventName: 'TicketUpdated', eventTime: '2026-11-24T23:59:44.000Z', eventInfo: [{ propertyName: 'Status', propertyValue: { previousValue: 'En espera', updatedValue: 'Designado' } }] },
    { eventName: 'TicketCreated', eventTime: '2026-11-23T13:40:23.000Z', eventInfo: [{ propertyName: 'Status', propertyValue: 'Abierto' }] },
  ] };
  let llamadas = 0;
  const zohoGet = async (ruta) => { llamadas++; assert.match(ruta, /\/tickets\/299\/History/); return historia; };

  assert.equal(await Z.fechaPasoAPorTransferir(zohoGet, '299'), '2026-11-25T16:11:58.000Z');
  const r = await Z.registrarPasoAPorTransferir(sql, zohoGet, id, '299');
  assert.equal(r.fecha, '2026-11-25T16:11:58.000Z');
  await Z.registrarPasoAPorTransferir(sql, zohoGet, id, '299'); // repetirlo no duplica el evento
  const { rows } = await sql.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1 AND estado_nuevo = 'por_transferir'`, [id]);
  assert.equal(rows[0].n, 1);

  // con el evento ya registrado, "solo si falta" no vuelve a consultar a Zoho
  llamadas = 0;
  assert.equal((await Z.registrarPasoAPorTransferir(sql, zohoGet, id, '299', { soloSiFalta: true })).yaEstaba, true);
  assert.equal(llamadas, 0);

  const [p] = await P.pendientesPorTransferir(sql, { ahora: new Date('2026-12-14T15:00:00Z') });
  assert.equal(p.dias, 19);
  assert.equal(p.limite, '2026-12-05');
  assert.equal(p.vencido, true);
});

test('el correo de ejemplo del botón "Enviar prueba" se arma sin datos reales', () => {
  const c = P.armarCorreoRecordatorio(P.pendientesDeEjemplo(), { ejemplo: true });
  assert.match(c.asunto, /^\[PRUEBA\]/);
  assert.equal(c.vencidos, 1);
  assert.equal(c.porVencer, 1);
  assert.match(P.armarCorreoAviso(P.pendientesDeEjemplo()[2], { ejemplo: true }).asunto, /^\[PRUEBA\] Por transferir/);
});
