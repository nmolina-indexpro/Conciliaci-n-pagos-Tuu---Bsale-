// Postventa > "Por transferir": 10 días corridos para devolver el dinero. Un solo correo: consolidado semanal (lunes) con montos.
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
});

test('pasar a Por transferir no manda correo; el consolidado semanal lista todo desde el día 0, con su monto y los vencidos aparte', async () => {
  const { sql } = await crearBase();
  const z = await T.crearTicket(sql, { tipo: 'postventa', origen: 'manual', asunto: 'Problemas de pedidos/productos', cliente: { nombre: 'Ana Pérez', email: 'ana@correo.cl' } }, yo);
  const id = z.ticket.id;
  const enviados = [];
  const enviar = async (m) => { enviados.push(m); return { enviado: true }; };

  let r = await P.enviarResumenPorTransferir(sql, { enviar });
  assert.equal(r.enviado, false); // no hay nada pendiente

  assert.equal((await T.cambiarEstado(sql, id, 'por_transferir', yo, { enviar })).ok, true);
  assert.equal(enviados.filter((m) => /Por transferir ·/.test(m.asunto)).length, 0);
  enviados.length = 0;

  // recién pasado (día 0) ya entra, aunque no haya de dónde sacar el monto
  r = await P.enviarResumenPorTransferir(sql, { enviar });
  assert.equal(r.enviado, true);
  assert.equal(r.porVencer, 1);
  assert.equal(r.sinMonto, 1);
  assert.match(enviados[0].asunto, /1 devolución pendiente/);
  assert.match(enviados[0].html, /Ana Pérez/);
  assert.match(enviados[0].html, /Sin dato/);
  assert.match(enviados[0].html, /Quedan 10 días/);

  // con la boleta del cliente en Bsale sale el monto
  await sql.query(`UPDATE tk_postventa SET numero_documento = '777' WHERE ticket_id = $1`, [id]);
  const bsaleGet = async (ruta) => (ruta.startsWith('/documents.json?number=777')
    ? { items: [{ id: 5, number: 777, totalAmount: 24990, state: 0, document_type: { name: 'BOLETA ELECTRÓNICA' }, client: { email: 'ana@correo.cl', firstName: 'Ana', lastName: 'Pérez' } }] }
    : { items: [] });
  enviados.length = 0;
  r = await P.enviarResumenPorTransferir(sql, { enviar, bsaleGet, ahora: dias(12) });
  assert.equal(r.vencidos, 1);
  assert.equal(r.sinMonto, 0);
  assert.match(enviados[0].asunto, /\$24\.990/);
  assert.match(enviados[0].asunto, /1 vencida/);
  assert.match(enviados[0].html, /boleta electrónica N° 777/);
  assert.match(enviados[0].html, /Vencido hace 2 días/);

  // si Bsale falla, el correo sale igual
  enviados.length = 0;
  r = await P.enviarResumenPorTransferir(sql, { enviar, bsaleGet: async () => { throw new Error('Bsale caído'); } });
  assert.equal(r.enviado, true);
  assert.equal(r.sinMonto, 1);

  // pagado y cerrado: deja de aparecer
  assert.ok((await T.cambiarEstado(sql, id, 'cerrado', yo, { causa: 'falla_garantia' })).ok);
  enviados.length = 0;
  r = await P.enviarResumenPorTransferir(sql, { enviar });
  assert.equal(r.enviado, false);
  assert.equal(enviados.length, 0);
});

test('el monto sale de la nota de crédito antes que de la boleta o el pedido, y no usa datos sin confirmar', () => {
  const boleta = { tipo: 'BOLETA ELECTRÓNICA', numero: '777', total: 30000 };
  assert.deepEqual(P.montoDeFicha({ nota_credito: { numero: '12', total: 10000 }, documentos: [boleta] }), { monto: 10000, origen: 'nota de crédito N° 12' });
  assert.equal(P.montoDeFicha({ nota_credito: { numero: '12', total: 10000, deOtro: 'x' }, documentos: [boleta] }).monto, 30000);
  assert.equal(P.montoDeFicha({ notas_credito: [{ numero: '9', total: 5000, porCliente: true }], documentos: [boleta] }).monto, 30000);
  assert.equal(P.montoDeFicha({ documentos: [{ ...boleta, sinConfirmar: true }], pedido: { nombre: '#10001', total: 15000 } }).monto, 15000);
  assert.equal(P.montoDeFicha({ documentos: [], pedido: { nombre: '#10001', total: 15000, sinConfirmar: true } }), null);
});

test('la notificación quedó en una sola, semanal y los lunes', async () => {
  const N = await import('../../lib/notificaciones.js');
  const fs = await import('node:fs');
  assert.equal(N.TIPOS_NOTIFICACION['postventa-por-transferir-aviso'], undefined);
  assert.equal(N.programacionDe(P.TIPO_RESUMEN).modo, 'fija');
  const cron = JSON.parse(fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')).crons.find((c) => c.path.endsWith('postventa-por-transferir'));
  assert.equal(cron.schedule, '20 12 * * 1');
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
  const c = P.armarCorreoResumen(P.pendientesDeEjemplo(), { ejemplo: true });
  assert.match(c.asunto, /^\[PRUEBA\] Por transferir · 3 devoluciones pendientes · \$64\.980 · 1 vencida$/);
  assert.equal(c.vencidos, 1);
  assert.equal(c.porVencer, 2);
  assert.equal(c.sinMonto, 1);
});
