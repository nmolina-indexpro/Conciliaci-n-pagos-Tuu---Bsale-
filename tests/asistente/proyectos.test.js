// Proyectos del Asistente (lib/asistente-proyectos.js): agrupan conversaciones, son privados y borrarlos no borra las conversaciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablasProyectos, listarHistorial, proyectoPropio, accionProyecto } from '../../lib/asistente-proyectos.js';

test('proyectos: crear, mover, renombrar, borrar y privacidad entre personas', async () => {
  const db = new PGlite(); await db.waitReady;
  const sql = { query: async (t, p = []) => ({ rows: (await db.query(t, p)).rows }) };
  reiniciarUnaVez();
  await sql.query('CREATE TABLE asistente_conversaciones (id TEXT PRIMARY KEY, usuario TEXT, titulo TEXT, actualizado_en TIMESTAMPTZ DEFAULT now(), eliminada_en TIMESTAMPTZ)');
  await sql.query(`INSERT INTO asistente_conversaciones (id, usuario, titulo) VALUES ('c1', 'ana', 'Stock'), ('c2', 'ana', 'Ventas'), ('c3', 'beto', 'De Beto')`);
  await asegurarTablasProyectos(sql);

  assert.equal((await accionProyecto(sql, 'ana', 'proyecto-crear', { nombre: '   ' })).codigo, 400);
  const { proyecto } = await accionProyecto(sql, 'ana', 'proyecto-crear', { nombre: '  Cargadores   2027 ' });
  assert.equal(proyecto.nombre, 'Cargadores 2027');
  assert.equal((await accionProyecto(sql, 'ana', 'conversacion-mover', { conversacion_id: 'c1', proyecto_id: proyecto.id })).ok, true);

  // Otra persona no ve el proyecto ni puede usarlo, renombrarlo o borrarlo; tampoco mover conversaciones ajenas.
  assert.equal(await proyectoPropio(sql, 'beto', proyecto.id), null);
  assert.equal((await listarHistorial(sql, 'beto')).proyectos.length, 0);
  for (const [accion, cuerpo] of [['proyecto-renombrar', { id: proyecto.id, nombre: 'x' }], ['proyecto-borrar', { id: proyecto.id }], ['conversacion-mover', { conversacion_id: 'c3', proyecto_id: proyecto.id }]]) {
    assert.equal((await accionProyecto(sql, 'beto', accion, cuerpo)).codigo, 404);
  }
  assert.equal((await accionProyecto(sql, 'ana', 'conversacion-mover', { conversacion_id: 'c3', proyecto_id: proyecto.id })).codigo, 404);

  let h = await listarHistorial(sql, 'ana');
  assert.deepEqual(h.conversaciones.map((c) => [c.id, c.proyecto_id]).sort(), [['c1', proyecto.id], ['c2', null]]);

  assert.equal((await accionProyecto(sql, 'ana', 'proyecto-renombrar', { id: proyecto.id, nombre: 'Cargadores' })).proyecto.nombre, 'Cargadores');
  assert.equal((await accionProyecto(sql, 'ana', 'proyecto-borrar', { id: proyecto.id })).ok, true);
  h = await listarHistorial(sql, 'ana');
  assert.equal(h.proyectos.length, 0);
  assert.deepEqual(h.conversaciones.map((c) => c.proyecto_id), [null, null]);      // las conversaciones se conservan
});
