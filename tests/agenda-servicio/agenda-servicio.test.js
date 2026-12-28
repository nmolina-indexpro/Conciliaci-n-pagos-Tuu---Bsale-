// Agenda de Servicio Técnico: horarios ofrecidos, validación, reserva pública, cambios y orden de servicio al llegar, sobre Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import { paginasEfectivas } from '../../lib/paginas-perfil.js';
import * as A from '../../lib/agenda-servicio.js';

const LUNES_10H = Date.parse('2026-12-28T13:00:00Z'); // 10:00 en Chile

test('ofrece 6 días abiertos, salta domingo y feriado, y respeta horarios especiales', () => {
  const dias = A.diasDisponibles(LUNES_10H);
  assert.deepEqual(dias.map((d) => d.fecha), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-02', '2027-01-04']);
  assert.deepEqual(dias[1].rangos.map((r) => `${r.desde}-${r.hasta}`), ['09:30-11:30', '11:30-13:30', '13:30-15:30', '15:30-17:30', '17:30-18:30']);
  assert.equal(dias[3].rangos.at(-1).hasta, '14:00');
});

test('hoy no ofrece rangos que terminan en menos de una hora', () => {
  const hoy = A.diasDisponibles(Date.parse('2026-12-28T19:45:00Z'))[0]; // 16:45 en Chile
  assert.deepEqual(hoy.rangos.map((r) => r.desde), ['17:30']);
});

test('Google Calendar e .ics llevan la hora de Chile convertida', () => {
  const v = { id: 1, servicio_nombre: 'Limpieza', fecha: '2026-12-29', desde: '11:30', hasta: '13:30' };
  assert.match(A.enlaceGoogleCalendar(v), /dates=20261229T143000Z%2F20261229T163000Z/);
  assert.match(A.archivoIcs(v), /DTSTART:20261229T143000Z\r\n/);
});

test('quien tiene Servicio Técnico ve la agenda hasta que se guarde su perfil', () => {
  assert.ok(paginasEfectivas(['servicio-tecnico.html']).includes('agenda-servicio.html'));
  assert.ok(!paginasEfectivas(['servicio-tecnico.html', 'agenda-servicio-v1']).includes('agenda-servicio.html'));
});

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  return sql;
}
function llamar(handler, { method = 'POST', body = null, query = {} } = {}) {
  return new Promise((resolve) => {
    const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader() {}, end() { resolve({ c: this.c }); } };
    handler({ method, body, query, headers: { 'x-forwarded-for': '10.1.1.1' } }, res);
  });
}

test('el cliente agenda, cambia y el técnico crea la orden', async () => {
  const sql = await crearBase();
  const correos = [], avisos = [];
  const deps = { getSql: async () => sql, urlBase: 'https://erp.prueba.test', enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; }, avisarTecnicos: async (_s, c) => avisos.push(c) };
  const publico = (o) => llamar((q, s) => A.manejarAgendaServicioPublico(q, s, deps), o);
  const dia = A.diasDisponibles()[1];
  const comprador = ['prueba', 'ejemplo.test'].join('@');
  const pedido = { accion: 'agendar', servicio: 'bisagra', fecha: dia.fecha, desde: dia.rangos[0].desde, nombre: 'Persona <b>', telefono: '+56 9 0000 0000', email: comprador, equipo: 'Notebook', modelo: 'HP', sintomas: ['Carcasa rota', 'inventado'], t: 9000 };

  assert.equal((await publico({ body: { ...pedido, fecha: '2020-01-01' } })).c, 400);
  const r = await publico({ body: pedido });
  assert.equal(r.c, 200);
  assert.equal(correos.length, 1);
  assert.equal(avisos.length, 1);
  assert.ok(!avisos[0].html.includes('Persona <b>'), 'el nombre va escapado');
  assert.equal(correos[0].adjuntos[0].nombre, 'visita-indexstore.ics');
  // Doble envío: devuelve la misma visita, sin más correos.
  assert.equal((await publico({ body: pedido })).o.token, r.o.token);
  assert.equal(correos.length, 1);

  const cambio = await publico({ body: { accion: 'cambiar', c: r.o.token, fecha: dia.fecha, desde: dia.rangos[1].desde } });
  assert.equal(cambio.o.visita.desde, dia.rangos[1].desde);

  const sesion = { uid: null, nombre: 'Técnico de prueba' };
  const erp = (o) => llamar((q, s) => A.manejarAgendaServicio(q, s, sesion, { getSql: deps.getSql }), o);
  const lista = await erp({ method: 'GET' });
  assert.equal(lista.o.nuevas, 1);
  assert.deepEqual(lista.o.visitas[0].sintomas, ['Carcasa rota']);
  assert.equal(lista.o.visitas[0].token, undefined);

  const llego = await erp({ body: { id: lista.o.visitas[0].id, accion: 'llego' } });
  assert.equal(llego.c, 200, JSON.stringify(llego.o));
  assert.ok(llego.o.numero_os);
  assert.equal((await erp({ body: { id: lista.o.visitas[0].id, accion: 'llego' } })).c, 409);
  assert.equal((await publico({ body: { accion: 'cancelar', c: r.o.token } })).c, 409);
});
