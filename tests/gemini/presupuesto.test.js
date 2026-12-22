// Aviso de presupuesto de Gemini: medición de cada llamada (normal y en tiempo real), estimación del gasto y avisos sin repetirse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaNotificaciones } from '../../lib/db.js';
import {
  crearFetchMedido, costoUsd, tokensDe, precioDe, areaDeRecurso, evaluarEstado, guardarPresupuesto, resumenPresupuesto, marcarOrigenGemini, correoGeminiDePrueba,
} from '../../lib/gemini-presupuesto.js';

const URL_IA = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  await db.query('CREATE TABLE usuarios (id SERIAL PRIMARY KEY, nombre TEXT, email TEXT, activo BOOLEAN DEFAULT true)');
  reiniciarUnaVez();
  await asegurarTablaNotificaciones(sql);
  return sql;
}

// Un Gemini falso: cada llamada gasta `entrada` tokens de entrada (1 millón = US$0,25 en flash-lite).
const respuestaJson = entrada => new Response(JSON.stringify({ candidates: [], usageMetadata: { promptTokenCount: entrada, candidatesTokenCount: 0 } }), { status: 200 });

async function montar() {
  const sql = await crearBase();
  const correos = [];
  const estado = { siguiente: () => respuestaJson(1000), envioFalla: false };
  const fetchMedido = crearFetchMedido(async () => estado.siguiente(), {
    obtenerSql: async () => sql, urlBase: 'https://erp.ejemplo',
    enviar: async correo => { if (estado.envioFalla) return { enviado: false }; correos.push(correo); return { enviado: true }; },
  });
  const llamar = async () => (await fetchMedido(`${URL_IA}:generateContent`, { method: 'POST' })).json();
  return { sql, correos, estado, fetchMedido, llamar };
}

test('precios, tokens y áreas', () => {
  assert.equal(costoUsd('gemini-3.1-flash-lite', { entrada: 1e6, audio: 0, salida: 1e6 }, '2026-12-22'), 1.75);
  assert.equal(precioDe('gemini-3.8-flash', '2026-12-31').entrada, 0.75);
  assert.equal(precioDe('gemini-3.8-flash', '2027-01-01').entrada, 1.5);
  assert.equal(precioDe('modelo-nuevo', '2026-12-22').salida, 3.75);
  assert.deepEqual(tokensDe({ promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 40 }] }), { entrada: 100, audio: 40, salida: 25 });
  assert.equal(areaDeRecurso('whatsapp-webhook'), 'WhatsApp');
  assert.equal(areaDeRecurso('asistente'), 'Asistente del ERP');
  assert.equal(areaDeRecurso('chat-publico'), 'Chat en vivo');
  assert.equal(areaDeRecurso('cotizaciones'), 'Otras funciones');
});

test('mide llamadas normales y en tiempo real sin alterar la respuesta', async () => {
  const { sql, estado, fetchMedido, llamar } = await montar();
  marcarOrigenGemini('whatsapp-webhook');
  assert.equal((await llamar()).usageMetadata.promptTokenCount, 1000);

  const sse = 'data: {"candidates":[{}],"usageMetadata":{"promptTokenCount":10}}\r\n\r\ndata: {"usageMetadata":{"promptTokenCount":500,"candidatesTokenCount":50}}\r\n\r\n';
  estado.siguiente = () => new Response(new ReadableStream({ start(c) { const b = new TextEncoder().encode(sse); c.enqueue(b.slice(0, 37)); c.enqueue(b.slice(37)); c.close(); } }), { status: 200 });
  marcarOrigenGemini('asistente');
  const r = await fetchMedido(`${URL_IA}:streamGenerateContent?alt=sse`, { method: 'POST' });
  assert.equal(await r.text(), sse);

  const resumen = await resumenPresupuesto(sql);
  assert.deepEqual(resumen.areas7.map(a => a.area).sort(), ['Asistente del ERP', 'WhatsApp']);
  assert.equal(resumen.areas7.reduce((s, a) => s + a.llamadas, 0), 2);
});

test('avisa al bajar del umbral y otra vez al quedar casi en cero, una sola vez cada nivel y sin montos', async () => {
  const { sql, correos, estado, llamar } = await montar();
  assert.deepEqual(await guardarPresupuesto(sql, { tipo: 'prepago', monto: '10', umbral: 20 }, 'admin'), { ok: true });
  estado.siguiente = () => respuestaJson(20e6); // US$5: queda 50 % y el ritmo da para pocos días
  await llamar();
  assert.equal(correos.length, 1, 'al ritmo de gasto quedan pocos días');
  assert.match(correos[0].asunto, /Queda .*poco saldo de Gemini \(50 %\)|Queda muy poco saldo de Gemini \(50 %\)/);
  assert.ok(!correos[0].html.includes('US$'));
  await llamar(); // US$10: 0 %
  assert.equal(correos.length, 2);
  assert.match(correos[1].asunto, /muy poco/);
  await llamar();
  assert.equal(correos.length, 2, 'no se repite');
  await guardarPresupuesto(sql, { tipo: 'prepago', monto: 1000, umbral: 20 }, 'admin');
  estado.siguiente = () => respuestaJson(1000);
  await llamar();
  assert.equal(correos.length, 2, 'con saldo recargado no avisa');
});

test('falta de saldo (402 o tope de gasto) avisa aunque no haya presupuesto anotado; un 429 común no', async () => {
  const { sql, correos, estado, fetchMedido } = await montar();
  const pedir = () => fetchMedido(`${URL_IA}:generateContent`, { method: 'POST' });
  estado.siguiente = () => new Response('{"error":{"message":"Resource has been exhausted (e.g. check quota)."}}', { status: 429 });
  await pedir();
  assert.equal(correos.length, 0);
  estado.siguiente = () => new Response('{"error":{"message":"Your Prepay credit balance is depleted."}}', { status: 402 });
  const r = await pedir();
  assert.equal(r.status, 402);
  assert.match((await r.json()).error.message, /depleted/);
  assert.equal(correos.length, 1);
  assert.match(correos[0].asunto, /sin saldo/);
  await pedir();
  assert.equal(correos.length, 1);
  estado.siguiente = () => respuestaJson(1000);
  await pedir();
  assert.equal((await resumenPresupuesto(sql)).estado.sinSaldo, false);
  estado.siguiente = () => new Response('{"error":{"message":"Your project has exceeded its monthly spending cap."}}', { status: 429 });
  await pedir();
  assert.equal(correos.length, 2, 'si se agota de nuevo, vuelve a avisar');
});

test('si el correo no sale, se reintenta en la siguiente llamada', async () => {
  const { correos, estado, fetchMedido } = await montar();
  estado.siguiente = () => new Response('{}', { status: 402 });
  estado.envioFalla = true;
  await fetchMedido(`${URL_IA}:generateContent`);
  estado.envioFalla = false;
  await fetchMedido(`${URL_IA}:generateContent`);
  assert.equal(correos.length, 1);
});

test('presupuesto mensual, validaciones y correo de prueba', async () => {
  const { sql } = await montar();
  assert.ok((await guardarPresupuesto(sql, { monto: 0, umbral: 20 }, 'a')).error);
  assert.ok((await guardarPresupuesto(sql, { monto: 5, umbral: 99 }, 'a')).error);
  assert.match((await correoGeminiDePrueba(sql, 'https://erp.ejemplo')).html, /cifras de ejemplo/);
  // Mensual: lo gastado el mes pasado no cuenta, y "quedan pocos días" no alerta si el mes termina antes.
  assert.equal(evaluarEstado({ tipo: 'mensual', monto_usd: 10, gastado_usd: 9.9, periodo: '2026-11', umbral_pct: 20 }, 0, '2026-12-22').pct, 100);
  assert.equal(evaluarEstado({ tipo: 'mensual', monto_usd: 10, gastado_usd: 5, periodo: '2026-12', umbral_pct: 20 }, 1.5, '2026-12-30').nivel, 0);
  assert.equal(evaluarEstado({ tipo: 'prepago', monto_usd: 10, gastado_usd: 5, umbral_pct: 20 }, 1.5, '2026-12-30').nivel, 1);
});
