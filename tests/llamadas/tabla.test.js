import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { asegurarTablaLlamadasFonoip } from '../../lib/db.js';

test('la migración de llamadas corre en Postgres y deja la columna motivo', async () => {
  const db = new PGlite();
  const sql = async (partes, ...valores) => db.query(partes.reduce((t, p, i) => t + '$' + i + p), valores);
  await db.query('CREATE TABLE usuarios (id SERIAL PRIMARY KEY)');
  await asegurarTablaLlamadasFonoip(sql);
  const { rows } = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'llamadas_fonoip' AND column_name = 'motivo'");
  assert.equal(rows.length, 1);
});
