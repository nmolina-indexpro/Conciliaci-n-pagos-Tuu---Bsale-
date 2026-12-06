// Vincular un cliente (por teléfono) con su conversación de WhatsApp del ERP: buscar la existente o crearla vacía, sin duplicar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { asegurarTablaWhatsapp } from '../../lib/db.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { waIdDeTelefono, buscarConversacionDeTelefono, crearConversacionParaTelefono } from '../../lib/whatsapp-vincular.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = r => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  await db.query('CREATE TABLE usuarios (id SERIAL PRIMARY KEY, nombre TEXT, email TEXT, activo BOOLEAN DEFAULT true)');
  reiniciarUnaVez();
  await asegurarTablaWhatsapp(sql);
  return { db, sql };
}

test('waIdDeTelefono arma el número con código de país', () => {
  assert.equal(waIdDeTelefono('+56 9 5555 5000'), '56955555000');
  assert.equal(waIdDeTelefono('955555000'), '56955555000');
  assert.equal(waIdDeTelefono('56955555000'), '56955555000');
});

test('sin conversación devuelve null; crearla deja contacto + conversación vacía y no duplica', async () => {
  const { db, sql } = await crearBase();
  try {
    assert.equal(await buscarConversacionDeTelefono(sql, '+56955555000'), null);
    const a = await crearConversacionParaTelefono(sql, { telefono: '955555000', nombre: 'Cliente Prueba' });
    assert.equal(a.creada, true);
    assert.equal(a.mensajes, 0);
    assert.equal(a.ventanaAbierta, false);
    const b = await crearConversacionParaTelefono(sql, { telefono: '+56 9 5555 5000', nombre: 'Cliente Prueba' });
    assert.equal(b.creada, false);
    assert.equal(b.id, a.id);
    const { rows: [n] } = await sql.query('SELECT (SELECT COUNT(*) FROM whatsapp_contactos)::int AS contactos, (SELECT COUNT(*) FROM whatsapp_conversaciones)::int AS conversaciones');
    assert.deepEqual({ ...n }, { contactos: 1, conversaciones: 1 });
    const { rows: [ct] } = await sql.query(`SELECT whatsapp_id, nombre FROM whatsapp_contactos`);
    assert.deepEqual({ ...ct }, { whatsapp_id: '56955555000', nombre: 'Cliente Prueba' });
  } finally { await db.close(); }
});

test('encuentra la conversación del mismo número con otro formato y dice si la ventana de 24 h está abierta', async () => {
  const { db, sql } = await crearBase();
  try {
    const { rows: [ct] } = await sql.query(`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, nombre) VALUES ('56912345678', '56912345678', 'Ana') RETURNING id`);
    const { rows: [c] } = await sql.query(`INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, cantidad_mensajes) VALUES ($1, now(), 1) RETURNING id`, [ct.id]);
    await sql.query(`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, contenido_texto) VALUES ($1, 'x1', now() - interval '2 hours', 'in', 'hola')`, [c.id]);
    const r = await buscarConversacionDeTelefono(sql, '+56 9 1234 5678');
    assert.equal(r.id, c.id);
    assert.equal(r.ventanaAbierta, true);
    assert.equal(r.contacto, 'Ana');
    await sql.query(`UPDATE whatsapp_mensajes SET marca_tiempo = now() - interval '30 hours'`);
    assert.equal((await buscarConversacionDeTelefono(sql, '912345678')).ventanaAbierta, false);
    const dup = await crearConversacionParaTelefono(sql, { telefono: '912345678', nombre: 'Ana' });
    assert.equal(dup.creada, false);
  } finally { await db.close(); }
});

test('un teléfono inválido no crea nada', async () => {
  const { db, sql } = await crearBase();
  try {
    await assert.rejects(() => crearConversacionParaTelefono(sql, { telefono: '123' }), /no es válido/);
  } finally { await db.close(); }
});
