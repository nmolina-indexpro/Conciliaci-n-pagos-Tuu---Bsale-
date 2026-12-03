// Copia de los adjuntos de Zoho Desk a los tickets importados (ficha de ingreso en PDF, fotos…): con Postgres en memoria (PGlite) y un Zoho simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as Z from '../../lib/tickets-zoho.js';

const DEPTO = '299066000010202045'; // S.Técnico - Casa Matriz
const PDF = Buffer.from('%PDF-1.4\n% ficha de prueba\n');

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaUsuarios(sql).catch(async () => { await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`); });
  await T.asegurarTablasTickets(sql);
  return { db, sql };
}
async function ticketZoho(sql, zohoId, creado = '2024-09-02T15:34:04Z') {
  const r = await T.crearTicket(sql, { tipo: 'servicio_tecnico', origen: 'migracion_zoho', cliente: { nombre: 'Cliente Antiguo', telefono: '+56911110000' }, orden: { modelo: 'HP Envy 14' } }, { id: null, nombre: 'Prueba' });
  await sql.query('UPDATE tickets SET zoho_ticket_id = $2, zoho_dept_id = $3, creado_en = $4, ultimo_movimiento_en = $4 WHERE id = $1', [r.ticket.id, zohoId, DEPTO, creado]);
  return r.ticket.id;
}
// Zoho simulado: listado del ticket, hilos y descarga.
function zohoSimulado({ listado = {}, hilos = {}, archivos = {}, falla = {} } = {}) {
  const llamadas = [];
  const get = async (ruta) => {
    llamadas.push(ruta);
    let m;
    if ((m = /^\/tickets\/(\d+)\/attachments/.exec(ruta))) { if (falla.listado) throw new Error(falla.listado); return { data: listado[m[1]] || [] }; }
    if ((m = /^\/tickets\/(\d+)\/threads\/(\d+)$/.exec(ruta))) return (hilos[m[1]] || []).find((h) => h.id === m[2]) || {};
    if ((m = /^\/tickets\/(\d+)\/threads\?/.exec(ruta))) return { data: (hilos[m[1]] || []).map(({ id, hasAttach, attachmentCount }) => ({ id, hasAttach, attachmentCount })) };
    throw new Error('ruta inesperada ' + ruta);
  };
  get.descargar = async (ruta) => {
    llamadas.push('DESCARGA ' + ruta);
    if (falla.descarga) throw new Error(falla.descarga);
    const buf = archivos[ruta];
    if (!buf) throw new Error('Zoho Desk HTTP 404');
    return { buf, mime: 'application/pdf' };
  };
  get.llamadas = llamadas;
  return get;
}

test('copia los adjuntos de Zoho sin mover la última actividad y sin duplicar', async () => {
  const { db, sql } = await crearBase();
  const id = await ticketZoho(sql, '111');
  const antes = (await db.query('SELECT ultimo_movimiento_en FROM tickets WHERE id = $1', [id])).rows[0].ultimo_movimiento_en;
  const zoho = zohoSimulado({
    listado: { 111: [{ id: '900', name: 'Orden de Servicio N°1734.pdf', size: PDF.length, href: 'https://desk.zoho.com/api/v1/tickets/111/attachments/900/content', createdTime: '2024-09-02T15:34:04.000Z', creator: { name: 'JUAN LUIS' } }] },
    archivos: { '/tickets/111/attachments/900/content': PDF },
  });

  // Contar no guarda nada
  let r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], simular: true });
  assert.equal(r.procesados, 1); assert.equal(r.archivos, 1); assert.equal(r.bytes, PDF.length); assert.equal(r.copiados, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_adjuntos')).rows[0].n, 0);
  assert.ok(!zoho.llamadas.some((l) => l.startsWith('DESCARGA')), 'contar no descarga');

  // Copiar
  r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO] });
  assert.equal(r.copiados, 1); assert.equal(r.errores.length, 0); assert.equal(r.terminado, false);
  const t = await T.leerTicket(sql, id);
  assert.equal(t.adjuntos.length, 1);
  assert.equal(t.adjuntos[0].nombre, 'Orden de Servicio N°1734.pdf'); assert.equal(t.adjuntos[0].mime, 'application/pdf');
  const { rows: [c] } = await db.query('SELECT contenido FROM tk_adjuntos WHERE ticket_id = $1', [id]);
  assert.equal(Buffer.from(c.contenido).toString(), PDF.toString());
  assert.equal(new Date(t.adjuntos[0].creado_en).toISOString(), '2024-09-02T15:34:04.000Z', 'conserva la fecha original');
  const despues = (await db.query('SELECT ultimo_movimiento_en, zoho_adjuntos_en FROM tickets WHERE id = $1', [id])).rows[0];
  assert.equal(new Date(despues.ultimo_movimiento_en).getTime(), new Date(antes).getTime(), 'no mueve la última actividad');
  assert.ok(despues.zoho_adjuntos_en, 'el ticket queda marcado');

  // Repetir no duplica ni vuelve a pedir
  const n = zoho.llamadas.length;
  r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO] });
  assert.equal(r.pendientes, 0); assert.equal(zoho.llamadas.length, n);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_adjuntos')).rows[0].n, 1);
});

test('si el listado del ticket falla o viene vacío usa los hilos; los pesados y los que no bajan quedan anotados', async () => {
  const { db, sql } = await crearBase();
  const id = await ticketZoho(sql, '222');
  const zoho = zohoSimulado({
    listado: { 222: [] },
    hilos: { 222: [{ id: '50', hasAttach: true, attachmentCount: '3', createdTime: '2024-01-05T10:00:00Z', author: { name: 'Cliente' },
      attachments: [
        { id: 'a1', name: 'foto.jpg', size: 10, href: 'https://desk.zoho.com/api/v1/tickets/222/threads/50/attachments/a1/content' },
        { id: 'a2', name: 'video.mp4', size: 9 * 1024 * 1024 },
        { id: 'a3', name: 'roto.pdf', size: 10 },
      ] }] },
    archivos: { '/tickets/222/threads/50/attachments/a1/content': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]) },
  });
  const r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO] });
  assert.equal(r.archivos, 3); assert.equal(r.copiados, 1); assert.equal(r.omitidos, 2);
  const t = await T.leerTicket(sql, id);
  assert.deepEqual(t.adjuntos.map((a) => [a.nombre, a.mime]), [['foto.jpg', 'image/jpeg']]);
  const notas = t.eventos.map((e) => e.contenido).filter((c) => /no copiado/.test(c));
  assert.equal(notas.length, 2); assert.ok(notas.some((c) => /video\.mp4/.test(c) && /3 MB/.test(c)));
  assert.ok(notas.some((c) => /roto\.pdf/.test(c)));
});

test('un error pasajero (límite de consultas) deja el ticket pendiente para reintentar', async () => {
  const { db, sql } = await crearBase();
  const id = await ticketZoho(sql, '333');
  const zoho = zohoSimulado({ listado: { 333: [{ id: '1', name: 'a.pdf', size: 5 }] }, archivos: {}, falla: { descarga: 'Zoho Desk HTTP 429 (límite de consultas)' } });
  let r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO] });
  assert.equal(r.errores.length, 1); assert.equal(r.copiados, 0);
  assert.equal((await db.query('SELECT zoho_adjuntos_en FROM tickets WHERE id = $1', [id])).rows[0].zoho_adjuntos_en, null);
  assert.equal(r.pendientes, 1);
  // Al reintentar, ya baja
  const ok = zohoSimulado({ listado: { 333: [{ id: '1', name: 'a.pdf', size: 5 }] }, archivos: { '/tickets/333/attachments/1/content': PDF } });
  r = await Z.procesarAdjuntos(sql, ok, { depts: [DEPTO] });
  assert.equal(r.copiados, 1); assert.equal(r.errores.length, 0);
});

test('respeta la fecha "desde" y exige un departamento válido', async () => {
  const { sql } = await crearBase();
  await ticketZoho(sql, '444', '2021-03-01T10:00:00Z');
  await ticketZoho(sql, '555', '2025-03-01T10:00:00Z');
  const zoho = zohoSimulado({ listado: {} });
  const r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], desde: '2024-01-01', simular: true });
  assert.equal(r.pendientes, 1);
  const e = await Z.procesarAdjuntos(sql, zoho, { depts: ['x'] });
  assert.equal(e.status, 400);
});

test('filtro: sin imágenes chicas (logos de firmas) y solo PDF; desglose por tipo; repasar amplía sin duplicar', async () => {
  const { db, sql } = await crearBase();
  const id = await ticketZoho(sql, '666');
  const listado = { 666: [
    { id: 'p', name: 'ficha.pdf', size: PDF.length }, { id: 'l', name: 'logo.png', size: 4000 }, { id: 'f', name: 'foto.jpg', size: 200 * 1024 }, { id: 'w', name: 'cotizacion.xlsx', size: 50000 },
  ] };
  const archivos = { '/tickets/666/attachments/p/content': PDF, '/tickets/666/attachments/l/content': Buffer.from('png'), '/tickets/666/attachments/f/content': Buffer.from('jpg'), '/tickets/666/attachments/w/content': Buffer.from('xls') };
  const zoho = zohoSimulado({ listado, archivos });
  let r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], simular: true, filtro: 'sin_chicas' });
  assert.equal(r.archivos, 3); assert.equal(r.excluidos, 1); assert.equal(r.bytes_excluidos, 4000);
  assert.deepEqual(Object.keys(r.porTipo).sort(), ['imagen', 'otros', 'pdf']);
  r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], filtro: 'solo_pdf' });
  assert.equal(r.copiados, 1);
  assert.deepEqual((await T.leerTicket(sql, id)).adjuntos.map((a) => a.nombre), ['ficha.pdf']);
  // El ticket quedó marcado: sin "repasar" no vuelve a entrar; con "repasar" y filtro más amplio copia lo que falta sin duplicar el PDF
  assert.equal((await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], filtro: 'todo' })).pendientes, 0);
  r = await Z.procesarAdjuntos(sql, zoho, { depts: [DEPTO], filtro: 'todo', repasar: true });
  assert.equal(r.copiados, 3); assert.equal(r.ya_estaban, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_adjuntos WHERE ticket_id = $1', [id])).rows[0].n, 4);
});
