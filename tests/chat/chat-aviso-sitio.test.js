// Aviso automático medido en todo el sitio (no solo en baterías): eventos con variante «-» y resumen por tipo de página.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as C from '../../lib/chat.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez(); C.reiniciarCacheAjustes();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await C.asegurarTablasChat(sql);
  return sql;
}
const vid = (n) => String(n).padStart(24, 'b');
const ayer = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

test('fuera de baterías el evento se guarda con variante «-»; con A o B solo vale en baterías', async () => {
  const sql = await crearBase();
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(1), variante: '-', tipo_pagina: 'cargador' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(2), variante: '-', tipo_pagina: 'general' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(3), variante: 'A', tipo_pagina: 'cargador' }); // A/B no aplica fuera de baterías
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(4), variante: '-', tipo_pagina: 'inventado' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(5), variante: 'B', tipo_pagina: 'bateria' });
  const { rows } = await sql.query('SELECT tipo_pagina, variante FROM ch_disparador_eventos ORDER BY id');
  assert.deepEqual(rows.map((r) => `${r.tipo_pagina}:${r.variante}`), ['cargador:-', 'general:-', 'bateria:B']);
});

test('el resumen por tipo de página cuenta visitantes, avisos, clics y chats (y cuántos vinieron del aviso)', async () => {
  const sql = await crearBase();
  for (let i = 1; i <= 10; i++) await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(i), variante: '-', tipo_pagina: 'cargador' });
  for (let i = 1; i <= 4; i++) await C.accionEvento(sql, { humano: '1', evento: 'visto', visitante: vid(i), variante: '-', tipo_pagina: 'cargador' });
  await C.accionEvento(sql, { humano: '1', evento: 'clic', visitante: vid(1), variante: '-', tipo_pagina: 'cargador' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(20), variante: 'A', tipo_pagina: 'bateria' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(21), variante: 'B', tipo_pagina: 'bateria' });
  // chats: uno desde el aviso en cargadores, uno sin aviso en cargadores y uno de baterías (formato antiguo, solo ab_tipo)
  const v1 = C.validarInicio({ t: 5000, pag_tipo: 'cargador', desde_aviso: 'si' });
  assert.equal(v1.datos.atribucion.pag_tipo, 'cargador'); assert.equal(v1.datos.atribucion.desde_aviso, 'si');
  assert.equal(C.validarInicio({ t: 5000, pag_tipo: 'xyz' }).datos.atribucion.pag_tipo, undefined);
  await C.iniciarSesion(sql, v1.datos, {});
  await C.iniciarSesion(sql, C.validarInicio({ t: 5000, pag_tipo: 'cargador' }).datos, {});
  await C.iniciarSesion(sql, C.validarInicio({ t: 5000, ab_variante: 'A', ab_tipo: 'bateria' }).datos, {});
  await C.iniciarSesion(sql, C.validarInicio({ t: 5000 }).datos, {}); // sin tipo: no cuenta
  const r = await C.resultadosAvisoPorPagina(sql, ayer, manana);
  const c = r.find((f) => f.tipo === 'cargador'), b = r.find((f) => f.tipo === 'bateria');
  assert.deepEqual([c.visitantes, c.avisos, c.clics, c.chats, c.chats_aviso], [10, 4, 1, 2, 1]);
  assert.deepEqual([b.visitantes, b.avisos, b.clics, b.chats, b.chats_aviso], [2, 0, 0, 1, 0]);
  assert.equal(r.find((f) => f.tipo === 'pantalla'), undefined, 'los tipos sin datos no aparecen');
  const m = await C.metricas(sql, { desde: ayer, hasta: manana });
  assert.ok(Array.isArray(m.aviso) && m.aviso.length === 2, 'las métricas del informe incluyen el resumen');
});

test('sin señal de una persona el evento no se cuenta, y los antiguos sin verificar quedan fuera de la tabla', async () => {
  const sql = await crearBase();
  await C.accionEvento(sql, { evento: 'visita', visitante: vid(1), variante: '-', tipo_pagina: 'cargador' }); // robot o widget antiguo
  await sql.query(`INSERT INTO ch_disparador_eventos (visitante, variante, tipo_pagina, evento) VALUES ($1, '-', 'cargador', 'visita'), ($2, '-', 'cargador', 'visita')`, [vid(2), vid(3)]); // datos antiguos
  assert.deepEqual(await C.resultadosAvisoPorPagina(sql, ayer, manana), []);
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(2), variante: '-', tipo_pagina: 'cargador' }); // el mismo visitante, ahora verificado
  const r = await C.resultadosAvisoPorPagina(sql, ayer, manana);
  assert.equal(r.length, 1); assert.equal(r[0].visitantes, 1);
});
