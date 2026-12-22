// Prueba A/B del aviso automático del widget en páginas de baterías (lib/chat.js accionEvento / resultadosAB / compararProporciones).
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
const vid = (n) => String(n).padStart(24, 'a');
const hoy = new Date().toISOString().slice(0, 10);
const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const ayer = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

test('los eventos se guardan una vez por visitante, día y tipo, y se ignoran los inválidos', async () => {
  const sql = await crearBase();
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(1), variante: 'A', tipo_pagina: 'bateria', pagina: '/collections/baterias' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(1), variante: 'A', tipo_pagina: 'bateria' }); // repetido
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: 'no-es-hex', variante: 'A', tipo_pagina: 'bateria' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(2), variante: 'C', tipo_pagina: 'bateria' });
  await C.accionEvento(sql, { humano: '1', evento: 'compra', visitante: vid(3), variante: 'A', tipo_pagina: 'bateria' });
  await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(4), variante: 'A', tipo_pagina: 'cargador' });
  const { rows } = await sql.query('SELECT count(*)::int AS n FROM ch_disparador_eventos');
  assert.equal(rows[0].n, 1);
});

test('la variante viaja en la conversación y los resultados cuentan visitantes, avisos, clics y chats por variante', async () => {
  const sql = await crearBase();
  for (let i = 1; i <= 10; i++) await C.accionEvento(sql, { humano: '1', evento: 'visita', visitante: vid(i), variante: i <= 5 ? 'A' : 'B', tipo_pagina: 'bateria' });
  for (const i of [1, 2, 6, 7, 8]) await C.accionEvento(sql, { humano: '1', evento: 'visto', visitante: vid(i), variante: i <= 5 ? 'A' : 'B', tipo_pagina: 'bateria' });
  for (const i of [6, 7]) await C.accionEvento(sql, { humano: '1', evento: 'clic', visitante: vid(i), variante: 'B', tipo_pagina: 'bateria' });
  // dos conversaciones de B (una con mensaje escrito y contacto) y una de A sin mensaje
  const v = C.validarInicio({ t: 5000, ab_variante: 'B', ab_tipo: 'bateria' });
  assert.equal(v.datos.atribucion.ab_variante, 'B');
  assert.equal(C.validarInicio({ t: 5000, ab_variante: 'Z', ab_tipo: 'bateria' }).datos.atribucion.ab_variante, undefined);
  assert.equal(C.validarInicio({ t: 5000, ab_variante: 'B', ab_tipo: 'cargador' }).datos.atribucion.ab_variante, undefined);
  const b1 = await C.iniciarSesion(sql, v.datos, {});
  await sql.query(`INSERT INTO ch_mensajes (sesion_id, autor, texto) VALUES ($1, 'visitante', 'hola')`, [b1.id]);
  await sql.query(`UPDATE ch_sesiones SET telefono = '+56912345678' WHERE id = $1`, [b1.id]);
  await C.iniciarSesion(sql, v.datos, {});
  const a1 = await C.iniciarSesion(sql, C.validarInicio({ t: 5000, ab_variante: 'A', ab_tipo: 'bateria' }).datos, {});
  assert.ok(a1.id);
  await C.iniciarSesion(sql, C.validarInicio({ t: 5000 }).datos, {}); // sin variante: no cuenta
  const r = await C.resultadosAB(sql, ayer, manana);
  const A = r.filas.find((f) => f.variante === 'A'), B = r.filas.find((f) => f.variante === 'B');
  assert.deepEqual([A.visitantes, A.avisos, A.clics, A.chats, A.con_mensaje, A.con_contacto], [5, 2, 0, 1, 0, 0]);
  assert.deepEqual([B.visitantes, B.avisos, B.clics, B.chats, B.con_mensaje, B.con_contacto], [5, 3, 2, 2, 1, 1]);
  assert.equal(A.segundos, 10); assert.equal(B.segundos, 5);
  const m = await C.metricas(sql, { desde: hoy, hasta: hoy });
  assert.ok(m.ab && m.ab.filas.length === 2, 'las métricas del informe incluyen la prueba');
});

test('la comparación solo es concluyente con diferencia real y suficientes visitantes', () => {
  assert.equal(C.compararProporciones(0, 0, 0, 0).concluyente, false);
  assert.equal(C.compararProporciones(2, 10, 1, 10).concluyente, false, 'pocos visitantes');
  const grande = C.compararProporciones(60, 300, 30, 300); // 20 % contra 10 %
  assert.equal(grande.concluyente, true);
  assert.ok(grande.p < 0.01);
  assert.equal(C.compararProporciones(31, 300, 30, 300).concluyente, false, 'diferencia mínima');
});
