// Lista «Empresas TI y revendedores»: cruza las compras de Bsale (analisis_compras) con los contactos del mailing.
// Corren contra Postgres en memoria (PGlite). Ejecutar: node --test --test-concurrency=1 tests/mailing/empresas-ti.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { sincronizarEmpresasTi } from '../../lib/mailing/empresas-ti.js';

process.env.MK_UNSUB_SECRET = 'secreto-de-prueba-largo-1234567890';
delete process.env.MK_FROM_DOMAINS;

async function tablasBsale(sql) {
  await sql`CREATE TABLE IF NOT EXISTS bsale_clientes_puntos (id INTEGER PRIMARY KEY, empresa TEXT, giro TEXT, email TEXT)`;
  await sql`CREATE TABLE IF NOT EXISTS analisis_compras (documento_id SERIAL PRIMARY KEY, cliente_id INTEGER NOT NULL, fecha DATE, monto NUMERIC NOT NULL DEFAULT 0, monto_servicios NUMERIC NOT NULL DEFAULT 0,
    monto_pantallas NUMERIC NOT NULL DEFAULT 0, monto_cargadores NUMERIC NOT NULL DEFAULT 0, monto_baterias NUMERIC NOT NULL DEFAULT 0, tipo_documento TEXT)`;
}
const cliente = async (sql, id, email, empresa, giro, { estado = 'subscribed', porId = false } = {}) => {
  await sql`INSERT INTO bsale_clientes_puntos (id, empresa, giro, email) VALUES (${id}, ${empresa}, ${giro}, ${porId ? null : email})`;
  await sql`INSERT INTO mk_contacts (email, status, bsale_client_id) VALUES (${email}, ${estado}, ${porId ? id : null})`;
};
const compra = (sql, id, diasAtras, { monto = 100000, tipo = 'FACTURA ELECTRONICA', rep = 0 } = {}) =>
  sql`INSERT INTO analisis_compras (cliente_id, fecha, monto, tipo_documento, monto_pantallas) VALUES (${id}, (now() AT TIME ZONE 'America/Santiago')::date - ${diasAtras}::int, ${monto}, ${tipo}, ${rep})`;

test('empresas TI: rubro tecnológico o compra de repuestos todo el año, con 2+ compras en 24 meses y solo suscritos', async () => {
  const { sql, cerrar } = await crearBase();
  await tablasBsale(sql);
  await cliente(sql, 1, 'ventas@computacionsur.cl', 'Computación Sur Ltda', 'VENTA DE COMPUTADORES', { porId: true }); // rubro, 3 compras
  await cliente(sql, 2, 'tecnico@gmail.com', 'Juan Pérez', null);                                              // técnico por repuestos: 5 compras de pantallas
  await cliente(sql, 3, 'hola@panaderia.cl', 'Panadería Don Pepe', 'PANADERIA');                                // otro rubro con muchas compras: no
  await cliente(sql, 4, 'una@redes.cl', 'Redes y Telecomunicaciones SpA', 'TELECOMUNICACIONES');               // rubro pero 1 sola compra: no
  await cliente(sql, 5, 'baja@sistemasti.cl', 'Soporte TI Norte', 'SERVICIOS TI', { estado: 'unsubscribed' }); // rubro, pero dado de baja
  await cliente(sql, 6, 'notas@computacionnorte.cl', 'Computación Norte', 'COMPUTACION');                     // solo notas de venta y de crédito: no son compras reales
  await cliente(sql, 7, 'vieja@tecnologia.cl', 'Tecnología Antigua', 'TECNOLOGIA');                             // 2 compras pero hace 3 años
  await cliente(sql, 8, 'ti@constructoraandes.cl', 'Constructora Andes Ltda', 'CONSTRUCCION');                  // empresa con correo propio que compra repuestos: corporativo
  for (const d of [10, 100, 400]) await compra(sql, 1, d);
  for (const d of [5, 40, 90, 150, 200]) await compra(sql, 2, d, { monto: 50000, rep: 45000 });
  for (const d of [3, 30, 60, 90]) await compra(sql, 3, d);
  await compra(sql, 4, 20);
  for (const d of [10, 50]) await compra(sql, 5, d);
  await compra(sql, 6, 10, { tipo: 'NOTA DE VENTA' }); await compra(sql, 6, 20, { tipo: 'NOTA DE CREDITO ELECTRONICA' });
  for (const d of [1200, 1300]) await compra(sql, 7, d);
  for (const d of [5, 40, 90, 150, 200]) await compra(sql, 8, d, { monto: 50000, rep: 45000 });
  // un contacto corporativo que antes entró (con la etiqueta) a la lista TI debe moverse a la corporativa
  await sql`INSERT INTO mk_lists (name) VALUES ('Empresas TI y revendedores')`;
  await sql`INSERT INTO mk_list_members (list_id, contact_id) SELECT (SELECT id FROM mk_lists WHERE name = 'Empresas TI y revendedores'), id FROM mk_contacts WHERE email = 'ti@constructoraandes.cl'`;
  await sql`UPDATE mk_contacts SET tags = array_append(tags, 'empresa-ti') WHERE email = 'ti@constructoraandes.cl'`;

  const r = await sincronizarEmpresasTi(sql);
  assert.equal(r.agregados, 2, JSON.stringify(r.muestra));
  assert.deepEqual(r.muestra.map(m => m.email).sort(), ['tecnico@gmail.com', 'ti@constructoraandes.cl', 'ventas@computacionsur.cl']);
  assert.deepEqual(r.por_motivo, { rubro: 1, repuestos: 1, corporativo: 1 });
  assert.equal(r.agregados_corporativos, 1); assert.equal(r.movidos_a_corporativos, 1); assert.equal(r.total_corporativos, 1);
  assert.equal(r.no_entran, 1, 'el dado de baja cumple pero no entra');
  assert.equal(r.total_lista, 2);
  const etiquetados = (await sql`SELECT email::text AS email, attributes FROM mk_contacts WHERE 'empresa-ti' = ANY(tags) ORDER BY 1`).rows;
  assert.deepEqual(etiquetados.map(x => x.email), ['tecnico@gmail.com', 'ventas@computacionsur.cl']);
  assert.equal(etiquetados[1].attributes.segmento_ti, 'rubro'); assert.equal(etiquetados[1].attributes.compras_24m, 3);

  // repetir no duplica; bajar el mínimo a 1 compra suma a la de una sola compra
  assert.equal((await sincronizarEmpresasTi(sql)).agregados, 0);
  const r1 = await despachar('mk-listas', { metodo: 'POST', body: { accion: 'empresas_ti', min_compras: 1 }, sql });
  assert.equal(r1.status, 200); assert.equal(r1.cuerpo.agregados, 1); assert.equal(r1.cuerpo.min_compras, 1); assert.equal(r1.cuerpo.total_lista, 3);
  const panel = (await despachar('mk-panel', { metodo: 'GET', query: {}, sql })).cuerpo;
  assert.ok(panel.listas.some(l => l.name === 'Empresas TI y revendedores' && l.suscritos === 3));
  await cerrar();
});

test('lista desplegable: contactos con todos sus datos, búsqueda, filtro por estado, orden y paginación', async () => {
  const { sql, cerrar } = await crearBase();
  const { rows: [l] } = await sql`INSERT INTO mk_lists (name) VALUES ('Prueba') RETURNING id`;
  for (let i = 1; i <= 12; i++) {
    const estado = i === 3 ? 'unsubscribed' : 'subscribed';
    const { rows: [c] } = await sql`INSERT INTO mk_contacts (email, first_name, company_name, status, tags, attributes) VALUES (${'p' + String(i).padStart(2, '0') + '@ejemplo.cl'}, ${'Nombre' + i}, ${i % 2 ? 'Impares SpA' : 'Pares Ltda'}, ${estado}, ${['a', 'b']}, ${JSON.stringify({ k: i })}::jsonb) RETURNING id`;
    await sql`INSERT INTO mk_list_members (list_id, contact_id) VALUES (${l.id}, ${c.id})`;
  }
  await sql`INSERT INTO mk_suppressions (email, reason, detail) VALUES ('p03@ejemplo.cl', 'unsubscribe', 'pidió la baja')`;
  const get = async query => (await despachar('mk-lista-contactos', { metodo: 'GET', query: { id: l.id, ...query }, sql }));
  const r = await get({ limite: 10, orden: 'correo', dir: 'asc' });
  assert.equal(r.status, 200); assert.equal(r.cuerpo.total, 12); assert.equal(r.cuerpo.contactos.length, 10);
  assert.equal(r.cuerpo.contactos[0].email, 'p01@ejemplo.cl'); assert.deepEqual(r.cuerpo.contactos[0].tags, ['a', 'b']); assert.equal(r.cuerpo.contactos[0].attributes.k, 1);
  assert.deepEqual(r.cuerpo.por_estado, { subscribed: 11, unsubscribed: 1 });
  assert.equal((await get({ limite: 10, orden: 'correo', dir: 'asc', desde: 10 })).cuerpo.contactos.length, 2);
  const baja = (await get({ estado: 'unsubscribed' })).cuerpo;
  assert.equal(baja.total, 1); assert.equal(baja.contactos[0].supresion, 'unsubscribe'); assert.equal(baja.contactos[0].supresion_detalle, 'pidió la baja');
  assert.equal((await get({ q: 'impares' })).cuerpo.total, 6);
  assert.equal((await get({ q: 'p1' })).cuerpo.total, 3);
  assert.equal((await get({ q: '%' })).cuerpo.total, 0, 'el comodín se escapa');
  assert.equal((await get({ orden: 'inventado; DROP TABLE mk_contacts' })).status, 200, 'el orden sale de una lista fija');
  assert.equal((await despachar('mk-lista-contactos', { metodo: 'GET', query: { id: 'x' }, sql })).status, 400);
  await cerrar();
});
