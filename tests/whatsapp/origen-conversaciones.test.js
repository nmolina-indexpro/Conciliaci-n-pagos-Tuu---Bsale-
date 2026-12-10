// De qué se compone el total de conversaciones de la Analítica de WhatsApp: clientes nuevos, recontactos, abiertas por el equipo, vacías y pruebas.
// Postgres real en memoria (PGlite). Ejecutar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios, asegurarTablaWhatsapp } from '../../lib/db.js';
import { desgloseOrigenConversaciones, armarDesgloseOrigen } from '../../lib/whatsapp-origen-conversaciones.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql); await asegurarTablaWhatsapp(sql);
  return { sql };
}

const dia = (d, h = 12) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-03:00`; // Chile en diciembre = UTC-3
const DESDE = dia(9, 0), HASTA = dia(10, 0); // solo el 9 de diciembre
let tel = 56911000000;

// Crea un contacto (o usa el dado) y una conversación con sus mensajes [{ dir, texto, en }]. cantidad_mensajes se llena como lo hace el webhook.
async function conversacion(sql, { contacto = null, demo = false, inicio, mensajes = [], fuente = null, telefono = null } = {}) {
  let ctId = contacto;
  if (!ctId) {
    const t = telefono || String(++tel);
    ctId = (await sql.query(`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, es_demo) VALUES ($1, $1, $2) RETURNING id`, [t, demo])).rows[0].id;
  }
  const { rows: [c] } = await sql.query(
    `INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, cantidad_mensajes, fuente_tipo) VALUES ($1, $2::timestamptz, $3, $4) RETURNING id`,
    [ctId, inicio, mensajes.length, fuente]);
  for (const [i, m] of mensajes.entries()) {
    await sql.query(`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, contenido_texto) VALUES ($1, $2, $3::timestamptz, $4, $5)`,
      [c.id, `m${c.id}-${i}`, m.en || inicio, m.dir, m.texto || 'x']);
  }
  return { contacto: ctId, id: c.id };
}

test('desglose: cada conversación cae en un solo grupo y el total coincide con el gráfico', async () => {
  const { sql } = await crearBase();
  const IN = (texto) => [{ dir: 'in', texto }];
  await conversacion(sql, { inicio: dia(9, 10), mensajes: IN('Hola, quiero cotizar una pantalla (ref K7P4Q2)') });            // nuevo, del sitio
  await conversacion(sql, { inicio: dia(9, 11), mensajes: IN('Buenas, precio del cargador'), fuente: 'ad' });                // nuevo, anuncio Meta
  await conversacion(sql, { inicio: dia(9, 12), mensajes: IN('Buenas tardes, ¿tienen baterías?') });                         // nuevo, sin origen
  await conversacion(sql, { inicio: dia(9, 13), mensajes: [{ dir: 'out', texto: 'Hola, le escribimos por su equipo' }, { dir: 'in', texto: 'ok' }] }); // equipo
  await conversacion(sql, { inicio: dia(9, 14), mensajes: [] });                                                              // vacía
  await conversacion(sql, { inicio: dia(9, 15), demo: true, mensajes: IN('prueba') });                                        // prueba (demo)
  await conversacion(sql, { inicio: dia(9, 16), telefono: '56987654321', mensajes: IN('prueba del bot') });                   // prueba (lista del bot)
  // Recontacto: el 5 escribió, y el 9 vuelve (ref del sitio)
  const previa = await conversacion(sql, { inicio: dia(5, 10), mensajes: IN('Hola') });
  await conversacion(sql, { contacto: previa.contacto, inicio: dia(9, 17), mensajes: IN('Volví (ref ABC123)') });
  // Fuera del período: no cuenta
  await conversacion(sql, { inicio: dia(8, 12), mensajes: IN('ayer') });

  const g = await desgloseOrigenConversaciones(sql, { desde: DESDE, hasta: HASTA, agrupacion: 'day', numerosPrueba: ['+56 9 8765 4321'] });
  const r = g.resumen;
  assert.equal(r.total, 8);
  assert.equal(r.nuevo, 3);
  assert.equal(r.recontacto, 1);
  assert.equal(r.equipo, 1);
  assert.equal(r.vacia, 1);
  assert.equal(r.prueba, 2);
  assert.equal(r.nuevo + r.recontacto + r.equipo + r.vacia + r.prueba, r.total);
  assert.deepEqual(r.por_origen.nuevo, { anuncio: 1, sitio: 1, sin_origen: 1 });
  assert.deepEqual(r.por_origen.recontacto, { anuncio: 0, sitio: 1, sin_origen: 0 });
  assert.equal(g.serie.length, 1, 'un solo día');
  assert.equal(g.serie[0].total, 8);
});

test('desglose: una conversación vacía previa no vuelve «recontacto» a quien escribe después', async () => {
  const { sql } = await crearBase();
  const vacia = await conversacion(sql, { inicio: dia(8, 9), mensajes: [] });
  await conversacion(sql, { contacto: vacia.contacto, inicio: dia(9, 12), mensajes: [{ dir: 'in', texto: 'Hola' }] });
  const g = await desgloseOrigenConversaciones(sql, { desde: DESDE, hasta: HASTA, agrupacion: 'day' });
  assert.equal(g.resumen.nuevo, 1);
  assert.equal(g.resumen.recontacto, 0);
});

test('desglose: la serie separa los días y un período sin conversaciones queda en cero', async () => {
  const { sql } = await crearBase();
  await conversacion(sql, { inicio: dia(8, 10), mensajes: [{ dir: 'in', texto: 'a' }] });
  await conversacion(sql, { inicio: dia(9, 10), mensajes: [{ dir: 'in', texto: 'b' }] });
  await conversacion(sql, { inicio: dia(9, 11), mensajes: [{ dir: 'in', texto: 'c' }] });
  const g = await desgloseOrigenConversaciones(sql, { desde: dia(8, 0), hasta: dia(10, 0), agrupacion: 'day' });
  assert.deepEqual(g.serie.map((s) => s.total), [1, 2]);
  const vacio = await desgloseOrigenConversaciones(sql, { desde: dia(20, 0), hasta: dia(21, 0), agrupacion: 'day' });
  assert.equal(vacio.resumen.total, 0);
  assert.deepEqual(vacio.serie, []);
});

test('armarDesgloseOrigen: ignora grupos desconocidos y filas en cero', () => {
  const { resumen, serie } = armarDesgloseOrigen([
    { bucket: '2026-12-09T03:00:00Z', grupo: 'nuevo', origen: 'sitio', n: 2 },
    { bucket: '2026-12-09T03:00:00Z', grupo: 'otro', origen: 'sitio', n: 5 },
    { bucket: '2026-12-09T03:00:00Z', grupo: 'equipo', origen: 'sin_origen', n: 0 },
  ]);
  assert.equal(resumen.total, 2);
  assert.equal(resumen.sitio, 2);
  assert.equal(serie.length, 1);
});
