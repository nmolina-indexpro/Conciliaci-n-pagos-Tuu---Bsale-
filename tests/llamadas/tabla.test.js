import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { asegurarTablaLlamadasFonoip } from '../../lib/db.js';
import { analizarLlamada } from '../../lib/llamadas-ia.js';

test('la migración corre y el análisis de una grabación queda como propuesta', async () => {
  const db = new PGlite();
  const sql = async (partes, ...valores) => db.query(partes.reduce((t, p, i) => t + '$' + i + p), valores);
  sql.query = (texto, valores) => db.query(texto, valores);
  await db.query('CREATE TABLE usuarios (id SERIAL PRIMARY KEY)');
  await asegurarTablaLlamadasFonoip(sql);
  await db.query(`INSERT INTO llamadas_fonoip (fecha, anexo, numero, duracion_seg, direccion)
                  VALUES (('2026-10-02 11:00:00'::timestamp AT TIME ZONE 'America/Santiago'), '103', '56912345678', 40, 'entrante')`);

  const fetchImpl = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"motivo":"pedido","resumen":"Pregunta por su despacho."}' }] } }] }) });
  const r = await analizarLlamada(sql, { fecha: '02/10/2026 11:00:00', numero: '56912345678', audio: 'AAAA' }, { fetchImpl, apiKey: 'prueba' });
  assert.equal(r.status, 200);
  const { rows } = await db.query('SELECT motivo, motivo_ia, resumen_ia FROM llamadas_fonoip');
  assert.deepEqual(rows[0], { motivo: null, motivo_ia: 'pedido', resumen_ia: 'Pregunta por su despacho.' });
});
