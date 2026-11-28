// "Recordatorios de hoy": quién entra a la lista y cómo se arma el mensaje (lib/whatsapp-recordatorios.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import {
  tandaFinalNuestra, evaluarRecordatorio, primerNombre, armarMensajeRecordatorio, inicioDiaChile, asegurarTablaRecordatorios, ESPERA_MINUTOS_DEFECTO,
} from '../../lib/whatsapp-recordatorios.js';

const MIN = 60000, HORA = 3600000;
const ahora = Date.parse('2026-11-28T18:00:00Z');
const inicioDia = ahora - 12 * HORA; // lo que importa es que sea anterior a los mensajes "de hoy"
// mensajes del más nuevo al más viejo
const nuestro = (texto, haceMin) => ({ direccion: 'out', texto, t: ahora - haceMin * MIN });
const cliente = (texto, haceMin) => ({ direccion: 'in', texto, t: ahora - haceMin * MIN });
const base = { ahora, inicioDia, ultimoClienteT: ahora - 5 * HORA };
const OFERTA = 'Hola! Tenemos la pantalla disponible, valor $84.900 con instalación';

test('la tanda final es lo último que dijimos, sin pasar al mensaje del cliente', () => {
  const m = [nuestro('segundo', 150), nuestro('primero', 160), cliente('hola', 200), nuestro('viejo', 400)];
  assert.deepEqual(tandaFinalNuestra(m).map(x => x.texto), ['primero', 'segundo']);
  assert.deepEqual(tandaFinalNuestra([cliente('hola', 10), nuestro('x', 20)]), []);
  assert.deepEqual(tandaFinalNuestra([]), []);
});

test('entra: hoy, dijimos que lo tenemos, pasaron más de 2 horas y el cliente escribió hace menos de 24 h', () => {
  const r = evaluarRecordatorio({ ...base, mensajes: [nuestro(OFERTA, 150), cliente('Tienen pantalla HP?', 200)] });
  assert.equal(r.entra, true);
  assert.equal(r.ultimo.t, ahora - 150 * MIN);
});

test('la oferta puede venir repartida en varios mensajes seguidos nuestros', () => {
  const r = evaluarRecordatorio({ ...base, mensajes: [nuestro('Valor $84.900 con instalación', 140), nuestro('Sí, la tenemos disponible', 145), cliente('precio?', 200)] });
  assert.equal(r.entra, true);
});

test('no entra si el último mensaje es del cliente (nos toca a nosotros responderle, no recordarle)', () => {
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [cliente('ok gracias', 130), nuestro(OFERTA, 150)] }).motivo, 'ultimo_es_cliente');
});

test('no entra si no dijimos que lo tenemos, o si dijimos que no hay (aunque sea en parte)', () => {
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro('Hola, ¿qué modelo es?', 150)] }).motivo, 'no_dice_disponible');
  for (const t of ['Esa pantalla no la tenemos', 'Sin stock por ahora, disponible la próxima semana', 'No disponible, está agotada', 'La X no la tenemos, pero la Y está disponible', 'No hay stock']) {
    assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro(t, 150)] }).entra, false, t);
  }
  // "no" en otro sentido no bloquea: "no necesitas traer nada"
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro('Lo tenemos disponible, no necesitas traer nada', 150)] }).entra, true);
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro('La tenemos disponible, no hay problema en instalarla hoy', 150)] }).entra, true);
});

test('no entra si es de otro día, si pasó poco tiempo o si ya pasó la ventana de 24 h', () => {
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro(OFERTA, 13 * 60)] }).motivo, 'no_es_de_hoy');
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro(OFERTA, ESPERA_MINUTOS_DEFECTO - 1)] }).motivo, 'esperando');
  assert.equal(evaluarRecordatorio({ ...base, mensajes: [nuestro(OFERTA, ESPERA_MINUTOS_DEFECTO)] }).entra, true);
  assert.equal(evaluarRecordatorio({ ...base, ultimoClienteT: ahora - 25 * HORA, mensajes: [nuestro(OFERTA, 150)] }).motivo, 'fuera_de_ventana');
  assert.equal(evaluarRecordatorio({ ...base, ultimoClienteT: null, mensajes: [nuestro(OFERTA, 150)] }).motivo, 'fuera_de_ventana');
});

test('no entra si ya se le recordó (o se descartó) en las últimas 24 h, ni si la conversación está cerrada, archivada o vendida', () => {
  const mensajes = [nuestro(OFERTA, 150)];
  assert.equal(evaluarRecordatorio({ ...base, mensajes, yaRecordada: true }).motivo, 'ya_recordada');
  for (const extra of [{ cerrada: true }, { archivada: true }, { vendida: true }]) assert.equal(evaluarRecordatorio({ ...base, mensajes, ...extra }).motivo, 'cerrada_o_vendida');
});

test('la espera es configurable', () => {
  const mensajes = [nuestro(OFERTA, 30)];
  assert.equal(evaluarRecordatorio({ ...base, mensajes }).motivo, 'esperando');
  assert.equal(evaluarRecordatorio({ ...base, mensajes, esperaMinutos: 20 }).entra, true);
});

test('primer nombre: solo si parece un nombre', () => {
  assert.equal(primerNombre('Nathalia Tebre'), 'Nathalia');
  assert.equal(primerNombre('JORGE MORALES'), 'Jorge');
  assert.equal(primerNombre('José'), 'José');
  assert.equal(primerNombre('Dragomic ▯'), 'Dragomic');
  assert.equal(primerNombre('🔥🔥'), '');
  assert.equal(primerNombre('+56 9 1234 5678'), '');
  assert.equal(primerNombre(''), '');
  assert.equal(primerNombre(null), '');
});

test('mensaje preparado: con nombre y producto, concordancia de género y sin prometer nada nuevo', () => {
  const m1 = armarMensajeRecordatorio({ nombre: 'Jorge Morales', producto: 'Pantalla', marca: 'HP', modelo: 'Envy 13' });
  assert.match(m1, /^Hola Jorge, te escribimos de IndexStore\./);
  assert.match(m1, /por la Pantalla HP Envy 13 y queríamos recordarte que la tenemos disponible/);
  const m2 = armarMensajeRecordatorio({ nombre: 'Ana', producto: 'Cargador', marca: 'Lenovo' });
  assert.match(m2, /por el Cargador Lenovo y queríamos recordarte que lo tenemos disponible/);
  const m3 = armarMensajeRecordatorio({ nombre: '🔥', producto: '' });
  assert.match(m3, /^Hola, te escribimos de IndexStore\. Quedamos en contacto por lo que estabas buscando y queríamos recordarte que lo tenemos disponible/);
  for (const m of [m1, m2, m3]) assert.doesNotMatch(m, /reserv|descuento|gratis|hoy mismo|última/i);
});

test('inicio del día en Chile: medianoche de Santiago, con horario de verano y de invierno', () => {
  // 28-nov-2026 es verano en Chile (UTC-3): la medianoche local es 03:00 UTC
  assert.equal(new Date(inicioDiaChile(Date.parse('2026-11-28T18:00:00Z'))).toISOString(), '2026-11-28T03:00:00.000Z');
  // justo después de la medianoche local sigue siendo el mismo día
  assert.equal(new Date(inicioDiaChile(Date.parse('2026-11-28T03:30:00Z'))).toISOString(), '2026-11-28T03:00:00.000Z');
  // 01:00 UTC del 28 todavía es 27 en Chile (22:00)
  assert.equal(new Date(inicioDiaChile(Date.parse('2026-11-28T01:00:00Z'))).toISOString(), '2026-11-27T03:00:00.000Z');
  // 15-jul-2026 es invierno (UTC-4): la medianoche local es 04:00 UTC
  assert.equal(new Date(inicioDiaChile(Date.parse('2026-07-15T18:00:00Z'))).toISOString(), '2026-07-15T04:00:00.000Z');
});

test('la tabla se crea sola y guarda enviados y descartados', async () => {
  const db = new PGlite();
  try {
    const sql = Object.assign((s, ...v) => { let i = 0; return db.query(s.reduce((a, p, k) => a + (k ? `$${++i}` : '') + p, ''), v); }, { query: (t, p) => db.query(t, p) });
    await db.exec('CREATE TABLE whatsapp_conversaciones (id SERIAL PRIMARY KEY);');
    await db.exec('INSERT INTO whatsapp_conversaciones DEFAULT VALUES;');
    await asegurarTablaRecordatorios(sql);
    await db.query(`INSERT INTO whatsapp_recordatorios (conversacion_id, estado, texto, usuario) VALUES (1, 'enviado', 'hola', 'Ana'), (1, 'descartado', NULL, 'Luis');`);
    const { rows } = await db.query('SELECT estado FROM whatsapp_recordatorios ORDER BY id;');
    assert.deepEqual(rows.map(r => r.estado), ['enviado', 'descartado']);
  } finally { await db.close(); }
});
