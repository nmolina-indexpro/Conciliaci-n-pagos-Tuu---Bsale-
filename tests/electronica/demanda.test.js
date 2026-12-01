// Electrónica > Demanda: la clasificación de mensajes y las consultas reales sobre Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { asegurarTablaWhatsapp } from '../../lib/db.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { clasificarMensaje, analizarDemanda, cargarDemanda, validarDesde, extracto, DESDE_DEFECTO } from '../../lib/electronica-demanda.js';

test('derivaciones reales a un electrónico se reconocen', () => {
  for (const t of [
    'Por lo que comenta lo mejor es que lo lleve directamente con un electrónico, ya que puede ser falla de la placa. Nosotros de momento no estamos realizando ese servicio',
    'Por el momento no realizamos reparaciones electrónicas, lo siento!',
    'Lamentablemente no estamos realizando cambios de jack power, lo mejor es que lo lleves directamente con un electrónico',
    'Para ese tipo de problema le recomendamos llevarlo a un servicio de electrónico ya que nosotros no vemos ese tipo de averías',
  ]) assert.equal(clasificarMensaje(t)?.tipo, 'derivado', t);
});

test('reconocer la falla y ofrecer revisarla en tienda es «diagnostico»', () => {
  const c = clasificarMensaje('Puede ser un problema electrónico. Puede traer el equipo a nuestra tienda para que nuestro técnico lo revise');
  assert.equal(c?.tipo, 'diagnostico');
});

test('no cuentan: textos de limpieza, enlaces con «placa», saludos ni productos', () => {
  assert.equal(clasificarMensaje('Incluye: limpieza física de la placa, eliminación de polvo y pelusas, cambio de pasta térmica y desmontar placa madre'), null);
  assert.equal(clasificarMensaje('Mira este producto https://www.indexstore.cl/products/pantalla-notebook-thin-bezel-15-6-fhd-30-pines-s-b-placa-de-26cm'), null);
  assert.equal(clasificarMensaje('Hola, soy Nathalia de IndexStore, ¿cómo te puedo ayudar?'), null);
  assert.equal(clasificarMensaje('Lamentablemente no trabajamos el modelo de pantalla para su equipo'), null);
  assert.equal(clasificarMensaje('Los equipos con problemas de jack power o pines de carga se calienta rápidamente si no tienen mantención'), null);
  assert.equal(clasificarMensaje(''), null);
});

test('el extracto no deja teléfonos ni correos', () => {
  const t = 'Para ese problema debe llevarlo a un electrónico. Escríbanos al +56 9 5701 1597 o a juan@correo.cl';
  const e = extracto(t, clasificarMensaje(t));
  assert.ok(!/5701|juan@|correo\.cl/.test(e), e);
});

test('validarDesde acepta una fecha y, si no, usa la de inicio del registro', () => {
  assert.equal(validarDesde('2026-10-15'), '2026-10-15');
  for (const x of [undefined, '', 'ayer', '2026-13-45', "2026-10-15'; DROP TABLE x;--"]) assert.equal(validarDesde(x), DESDE_DEFECTO);
});

const dia = (d, mensajes = 10, salientes = 3, conversaciones = 8, st = 2) => ({ dia: d, mensajes, salientes, conversaciones, servicio_tecnico: st });
const msg = (id, iso, texto, extra = {}) => ({ conversacion_id: id, marca_tiempo: iso, texto, categoria: 'servicio_tecnico', marca: 'HP', modelo: '15', venta_detectada: false, ...extra });
const DERIVA = 'Lo mejor es que lo lleve directamente con un electrónico, nosotros no realizamos ese servicio';
const REVISA = 'Parece un problema electrónico, puede traer el equipo para que lo revise nuestro técnico';

test('solo se cuentan los días con datos y el ritmo mensual sale de esos días', () => {
  const dias = [
    dia('2026-09-29', 40, 0), // antes de que el ERP guardara lo que escribe el equipo
    dia('2026-09-30'), dia('2026-10-01'), dia('2026-10-02'),
    dia('2026-10-03', 2, 0, 1, 0), // casi sin mensajes: corte de WhatsApp
    dia('2026-10-04'),
  ];
  const mensajes = [
    msg(1, '2026-10-01T15:00:00Z', DERIVA),
    msg(2, '2026-10-02T15:00:00Z', REVISA),
    msg(3, '2026-10-03T15:00:00Z', DERIVA), // cae en un día sin datos: no suma al ritmo
    msg(4, '2026-09-29T15:00:00Z', DERIVA), // antes del registro
  ];
  const r = analizarDemanda({ dias, mensajes });
  assert.equal(r.registroDesde, '2026-09-30');
  assert.equal(r.diasConDatos, 4);
  assert.equal(r.derivadas, 1); assert.equal(r.diagnostico, 1);
  assert.equal(r.fueraDePeriodo, 2);
  assert.equal(r.ritmoMensualDerivadas, 7.5); // 1 caso en 4 días con datos -> 7,5 al mes
  assert.equal(r.servicioTecnico, 8);
  assert.equal(r.porcentajeDeServicioTecnico, 13);
  assert.deepEqual(r.sinDatos, []); // un solo día sin datos no se informa como corte
});

test('una conversación cuenta una vez y manda el mensaje más fuerte', () => {
  const dias = [dia('2026-10-01'), dia('2026-10-02')];
  const r = analizarDemanda({ dias, mensajes: [msg(7, '2026-10-01T15:00:00Z', REVISA), msg(7, '2026-10-02T15:00:00Z', DERIVA), msg(7, '2026-10-02T16:00:00Z', DERIVA)] });
  assert.equal(r.derivadas, 1); assert.equal(r.diagnostico, 0); assert.equal(r.casos.length, 1);
});

test('un corte de varios días se informa como tramo sin datos', () => {
  const dias = [dia('2026-11-02'), dia('2026-11-03'), dia('2026-11-23'), dia('2026-11-24')];
  const r = analizarDemanda({ dias, mensajes: [] });
  assert.equal(r.sinDatos.length, 1);
  assert.deepEqual(r.sinDatos[0], { desde: '2026-11-04', hasta: '2026-11-22', dias: 19 });
  assert.equal(r.diasConDatos, 4);
});

test('semanas y meses agrupan por días con datos', () => {
  const dias = ['2026-10-05', '2026-10-06', '2026-10-12'].map(d => dia(d));
  const r = analizarDemanda({ dias, mensajes: [msg(1, '2026-10-05T15:00:00Z', DERIVA), msg(2, '2026-10-12T15:00:00Z', DERIVA)] });
  assert.deepEqual(r.semanas.map(s => [s.desde, s.diasConDatos, s.derivadas]), [['2026-10-05', 2, 1], ['2026-10-12', 1, 1]]);
  assert.deepEqual(r.meses.map(m => [m.mes, m.derivadas]), [['2026-10', 2]]);
});

// ---- Contra Postgres real ----
async function base() {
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

test('cargarDemanda lee de la base, respeta la zona de Chile y no filtra datos de contacto', async () => {
  const { db, sql } = await base();
  try {
    const { rows: [ct] } = await sql`INSERT INTO whatsapp_contactos (whatsapp_id, telefono, nombre) VALUES ('w1', '56957011597', 'Cliente Prueba') RETURNING id`;
    const nueva = async (iso, categoria = 'servicio_tecnico') => (await sql`INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, categoria, marca, modelo) VALUES (${ct.id}, ${iso}, ${categoria}, 'HP', 'Pavilion') RETURNING id`).rows[0].id;
    let n = 0;
    const poner = async (cid, iso, dir, texto) => { n++; await sql`INSERT INTO whatsapp_mensajes (conversacion_id, whatsapp_message_id, marca_tiempo, direccion, contenido_texto) VALUES (${cid}, ${'m' + n}, ${iso}, ${dir}, ${texto})`; };
    // 1-oct: 6 mensajes, una derivación. 2-oct: sin respuesta del equipo. 3-oct (23:30 en Chile = 4-oct 02:30Z) cuenta como 3-oct.
    const a = await nueva('2026-10-01T14:00:00Z');
    for (let i = 0; i < 5; i++) await poner(a, `2026-10-01T14:0${i}:00Z`, 'in', 'mi notebook no enciende');
    await poner(a, '2026-10-01T15:00:00Z', 'out', DERIVA);
    const b = await nueva('2026-10-04T02:30:00Z');
    for (let i = 0; i < 5; i++) await poner(b, `2026-10-04T02:3${i}:00Z`, 'in', 'se mojó con café');
    await poner(b, '2026-10-04T02:40:00Z', 'out', REVISA + ' 56957011597');
    const r = await cargarDemanda(sql, { desde: '2026-09-30' });
    assert.equal(r.registroDesde, '2026-10-01');
    assert.equal(r.derivadas, 1); assert.equal(r.diagnostico, 1);
    assert.deepEqual(r.casos.map(c => c.dia).sort(), ['2026-10-01', '2026-10-03']);
    const txt = JSON.stringify(r);
    assert.ok(!txt.includes('56957011597') && !txt.includes('Cliente Prueba'), 'no deben salir teléfonos ni nombres');
    assert.equal(r.servicioTecnico, 2);
  } finally { await db.close(); }
});
