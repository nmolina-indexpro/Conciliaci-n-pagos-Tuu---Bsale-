// Por qué un toque no termina en mensaje: diagnóstico por persona de los toques de anuncios, prueba de textos A/B del widget y cómo abrió WhatsApp en Android.
// Postgres real en memoria (PGlite). Ejecutar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios, asegurarTablaWhatsapp } from '../../lib/db.js';
import { asegurarTablaWaClicsAds } from '../../lib/whatsapp-ads-conversiones.js';
import { diagnosticoToquesAds } from '../../lib/wa-toques-diagnostico.js';
import { validarConfig, normalizarConfig, validarToque, validarApertura, guardarToque, guardarApertura, resumenWidget, asegurarTablasWaWidget } from '../../lib/wa-widget.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await asegurarTablaWhatsapp(sql); await asegurarTablaWaClicsAds(sql); await asegurarTablasWaWidget(sql);
  return { sql };
}

const DIA = '2026-12-02';
const HORA = (h, m = 0) => `${DIA}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-03:00`; // Chile en diciembre = UTC-3

async function clic(sql, { codigo, gclid, hora, pagina = 'https://www.indexstore.cl/pages/cargadores', mensaje = false, dispositivo = 'movil' }) {
  let mensajeId = null;
  if (mensaje) mensajeId = await mensajeEntrante(sql, `Hola (ref ${codigo})`, hora);
  await sql.query(`INSERT INTO wa_clics_ads (codigo, creado_en, gclid, pagina, dispositivo, mensaje_id) VALUES ($1, $2::timestamptz, $3, $4, $5, $6)`, [codigo, hora, gclid, pagina, dispositivo, mensajeId]);
}
let tel = 56900000000;
async function mensajeEntrante(sql, texto, cuando, { demo = false } = {}) {
  const t = String(++tel);
  const { rows: [c] } = await sql.query(`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, es_demo) VALUES ($1, $1, $2) RETURNING id`, [t, demo]);
  const { rows: [v] } = await sql.query(`INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en) VALUES ($1, $2::timestamptz) RETURNING id`, [c.id, cuando]);
  const { rows: [m] } = await sql.query(`INSERT INTO whatsapp_mensajes (conversacion_id, marca_tiempo, direccion, contenido_texto) VALUES ($1, $2::timestamptz, 'in', $3) RETURNING id`, [v.id, cuando, texto]);
  return m.id;
}

test('diagnóstico: cuenta personas (no toques), reintentos y quién escribió', async () => {
  const { sql } = await crearBase();
  await clic(sql, { codigo: 'AAAAA2', gclid: 'G'.repeat(24) + '1', hora: HORA(10) });                       // persona 1: un toque, sin mensaje
  await clic(sql, { codigo: 'BBBBB2', gclid: 'G'.repeat(24) + '2', hora: HORA(11, 0) });                    // persona 2: dos toques, el segundo escribió
  await clic(sql, { codigo: 'CCCCC2', gclid: 'G'.repeat(24) + '2', hora: HORA(11, 1), mensaje: true });
  await clic(sql, { codigo: 'DDDDD2', gclid: 'G'.repeat(24) + '3', hora: HORA(15, 0) });                    // persona 3: dos toques y nunca escribió
  await clic(sql, { codigo: 'EEEEE2', gclid: 'G'.repeat(24) + '3', hora: HORA(15, 1) });
  const d = await diagnosticoToquesAds(sql, DIA, DIA);
  assert.equal(d.personas.personas, 3);
  assert.equal(d.personas.con_mensaje, 1);
  assert.equal(d.personas.con_varios_toques, 2);
  assert.equal(d.personas.varios_y_escribieron, 1);
  assert.equal(d.personas.varios_sin_mensaje, 1);
  assert.equal(d.personas.toques_repetidos, 2);
  assert.equal(Math.round(d.personas.tasa_con_mensaje * 100), 33);
  assert.equal(d.personas.en_espera, 0, 'los toques de 2026 viejos ya no están en espera');
});

test('diagnóstico: por franja del día y por página cuentan personas', async () => {
  const { sql } = await crearBase();
  await clic(sql, { codigo: 'AAAAA3', gclid: 'H'.repeat(24) + '1', hora: HORA(10), pagina: 'https://www.indexstore.cl/pages/a' });
  await clic(sql, { codigo: 'BBBBB3', gclid: 'H'.repeat(24) + '2', hora: HORA(20), pagina: 'https://www.indexstore.cl/pages/a', mensaje: true });
  await clic(sql, { codigo: 'CCCCC3', gclid: 'H'.repeat(24) + '3', hora: HORA(20, 30), pagina: 'https://www.indexstore.cl/pages/b' });
  const d = await diagnosticoToquesAds(sql, DIA, DIA);
  const manana = d.por_franja.find((f) => f.clave === 'manana'), noche = d.por_franja.find((f) => f.clave === 'noche');
  assert.deepEqual([manana.toques, manana.con_mensaje], [1, 0]);
  assert.deepEqual([noche.toques, noche.con_mensaje], [2, 1]);
  assert.ok(!d.por_franja.some((f) => f.clave === 'madrugada'), 'las franjas sin toques no salen');
  const a = d.por_pagina.find((x) => x.pagina.endsWith('/pages/a'));
  assert.deepEqual([a.personas, a.con_mensaje], [2, 1]);
});

test('diagnóstico: primeros mensajes sin código (borraron el «ref») y los de pruebas internas no cuentan', async () => {
  const { sql } = await crearBase();
  await mensajeEntrante(sql, 'Hola, necesito ayuda con mi notebook.\nMarca y modelo: Lenovo ideapad', HORA(12));     // del sitio, sin código
  await mensajeEntrante(sql, 'Hola, quiero cotizar una pantalla (ref K7P4Q2)', HORA(13));                              // con código
  await mensajeEntrante(sql, 'Buenas tardes, ¿tienen baterías?', HORA(14));                                           // sin código y sin texto del sitio
  await mensajeEntrante(sql, 'Hola, necesito ayuda con mi notebook. Marca y modelo:', HORA(15), { demo: true });        // prueba interna: no cuenta
  const d = await diagnosticoToquesAds(sql, DIA, DIA);
  assert.deepEqual(d.conversaciones_nuevas, { total: 3, con_codigo: 1, sin_codigo: 2, sin_codigo_texto_sitio: 1 });
});

test('diagnóstico: sin toques devuelve ceros y no falla', async () => {
  const { sql } = await crearBase();
  const d = await diagnosticoToquesAds(sql, DIA, DIA);
  assert.equal(d.personas.personas, 0);
  assert.equal(d.personas.tasa_con_mensaje, null);
  assert.deepEqual(d.por_franja, []);
});

test('prueba de textos: la configuración exige un texto B y no admite marcadores inexistentes', () => {
  assert.equal(validarConfig({ prueba_activa: true }).ok, false);
  assert.match(validarConfig({ prueba_activa: true }).error, /al menos un mensaje B/);
  assert.equal(validarConfig({ prueba_activa: true, b_mensaje_general: 'Hola, busco un repuesto.\nMarca y modelo:' }).ok, true);
  assert.match(validarConfig({ b_mensaje_producto: 'Hola {precio}' }).error, /\{precio\}/);
  const c = normalizarConfig({});
  assert.equal(c.prueba_activa, false);
  assert.equal(c.b_mensaje_general, '');
  // Una configuración guardada antes de existir la prueba sigue funcionando.
  assert.equal(normalizarConfig({ numero: '56993155114', color: '#25D366' }).prueba_activa, false);
});

test('toque y apertura: guarda la variante, solo acepta A/B y apertura app/web, y la apertura se anota una sola vez', async () => {
  const { sql } = await crearBase();
  const v = validarToque({ codigo: 'FFFFF2', pagina: '/collections/pantallas', dispositivo: 'movil', variante: 'B', sesion: 'ABCDEFGHJK' });
  assert.equal(v.fila.variante, 'B');
  assert.equal(validarToque({ codigo: 'FFFFF3', pagina: '/', variante: 'C' }).fila.variante, null);
  assert.equal(validarApertura({ codigo: 'FFFFF2', apertura: 'otra' }).ok, false);
  assert.equal(validarApertura({ codigo: 'mal', apertura: 'app' }).ok, false);
  await guardarToque(sql, v.fila);
  assert.equal(await guardarApertura(sql, validarApertura({ codigo: 'FFFFF2', apertura: 'web' }).fila), true);
  assert.equal(await guardarApertura(sql, validarApertura({ codigo: 'FFFFF2', apertura: 'app' }).fila), false, 'la segunda respuesta se ignora');
  const { rows: [t] } = await sql.query(`SELECT variante, apertura FROM wa_widget_toques WHERE codigo = 'FFFFF2'`);
  assert.deepEqual({ ...t }, { variante: 'B', apertura: 'web' });
});

test('resumen del widget: compara textos A/B, aperturas, visitas con varios toques y celulares antes/después de abrir la app directo', async () => {
  const { sql } = await crearBase();
  const toque = async (codigo, { hora, variante = null, apertura = null, sesion = null, dispositivo = 'movil', mensaje = false }) => {
    const mid = mensaje ? await mensajeEntrante(sql, `Hola (ref ${codigo})`, hora) : null;
    await sql.query(`INSERT INTO wa_widget_toques (codigo, creado_en, pagina, tipo_pagina, dispositivo, origen, variante, apertura, sesion, mensaje_id) VALUES ($1, $2::timestamptz, '/', 'home', $3, 'directo', $4, $5, $6, $7)`,
      [codigo, hora, dispositivo, variante, apertura, sesion, mid]);
  };
  // 4 de diciembre (antes de la corrección) y 5-6 de diciembre (después), horas de Chile.
  await toque('AAAAA4', { hora: '2026-12-04T10:00:00-03:00', variante: 'A', sesion: 'SESION0001' });
  await toque('BBBBB4', { hora: '2026-12-05T10:00:00-03:00', variante: 'A', apertura: 'web', sesion: 'SESION0002' });
  await toque('CCCCC4', { hora: '2026-12-05T11:00:00-03:00', variante: 'B', apertura: 'app', sesion: 'SESION0003', mensaje: true });
  await toque('DDDDD4', { hora: '2026-12-05T11:01:00-03:00', variante: 'B', apertura: 'app', sesion: 'SESION0003' });  // mismo visitante, segundo toque
  await toque('EEEEE4', { hora: '2026-12-06T09:00:00-03:00', dispositivo: 'escritorio', sesion: 'SESION0004' });
  const r = await resumenWidget(sql, { desde: '2026-12-04', hasta: '2026-12-06' });
  const A = r.por_variante.find((x) => x.variante === 'A'), B = r.por_variante.find((x) => x.variante === 'B');
  assert.deepEqual([A.toques, A.mensajes, B.toques, B.mensajes], [2, 0, 2, 1]);
  assert.equal(B.tasa_mensaje, 0.5);
  assert.deepEqual(r.por_apertura.map((x) => [x.apertura, x.toques, x.mensajes]), [['app', 2, 1], ['web', 1, 0]]);
  assert.equal(r.por_visita.visitas, 4);
  assert.equal(r.por_visita.con_varios_toques, 1);
  assert.equal(r.por_visita.varios_sin_mensaje, 0, 'el visitante con dos toques sí escribió');
  assert.equal(r.por_visita.con_mensaje, 1);
  const cel = r.celular_apertura_directa;
  assert.equal(cel.desde, '2026-12-05');
  assert.deepEqual([cel.antes.toques, cel.antes.mensajes, cel.despues.toques, cel.despues.mensajes], [1, 0, 3, 1], 'el toque de escritorio no cuenta');
});
