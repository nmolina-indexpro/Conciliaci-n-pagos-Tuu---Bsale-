// Mis notas (lib/notas.js y public/notas-calculo.js): Postgres real en memoria (PGlite). Todo con datos ficticios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { manejarNotas, manejarNotasAvisoCron, enviarAvisoNotas, normalizarNota } from '../../lib/notas.js';
import { DUENOS_PROYECCION } from '../../lib/acceso-privado.js';

const NOTAS = createRequire(import.meta.url)('../../public/notas-calculo.js');
const dueno = { email: DUENOS_PROYECCION[0], rol: 'admin' };

function crearBase() {
  const db = new PGlite();
  return async (strings, ...v) => db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v);
}
async function llamar(sql, sesion, cuerpo, correos = []) {
  const res = { codigo: 0, datos: null, status(c) { this.codigo = c; return this; }, json(d) { this.datos = d; return this; } };
  await manejarNotas({ method: cuerpo ? 'POST' : 'GET', query: {}, body: cuerpo || {} }, res, sesion,
    { getSql: async () => sql, urlBase: 'https://erp.prueba', enviarCorreo: async (m) => { correos.push(m); return { enviado: true }; } });
  return res;
}

test('solo el dueño: un administrador con otro correo no puede leer ni escribir', async () => {
  const sql = crearBase(), otro = { email: 'otra.persona@ejemplo.test', rol: 'admin' };
  for (const cuerpo of [null, { accion: 'guardar', nota: { titulo: 'x' } }]) assert.equal((await llamar(sql, otro, cuerpo)).codigo, 403);
  assert.equal((await llamar(sql, null, null)).codigo, 403);
});

test('guardar, marcar hecha, papelera y borrado definitivo', async () => {
  const sql = crearBase();
  const { datos } = await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'Compras oficina', items: [{ t: 'papel' }, { t: 'tinta', ok: true }], categoria: 'Oficina', vence: '2027-01-05' } });
  let lista = (await llamar(sql, dueno)).datos.notas;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].vence, '2027-01-05');
  assert.deepEqual(lista[0].items.map((i) => i.ok), [false, true]);
  assert.equal((await llamar(sql, dueno, { accion: 'eliminar', id: datos.id })).codigo, 404, 'no se borra si no está en la papelera');
  await llamar(sql, dueno, { accion: 'estado', id: datos.id, estado: 'papelera' });
  assert.equal((await llamar(sql, dueno, { accion: 'eliminar', id: datos.id })).codigo, 200);
  lista = (await llamar(sql, dueno)).datos.notas;
  assert.equal(lista.length, 0);
  assert.equal((await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: '  ' } })).codigo, 400);
  assert.equal(normalizarNota({ titulo: 'a', vence: '2027-02-30' }).vence, null);
});

test('correo diario: sin títulos por defecto, solo a la dueña, y no sale si no hay fechas', async () => {
  const sql = crearBase(), correos = [];
  const enviarCorreo = async (m) => { correos.push(m); return { enviado: true }; };
  await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'Sin fecha' } });
  assert.equal((await enviarAvisoNotas(sql, { enviarCorreo, urlBase: 'https://erp.prueba', hoy: '2027-01-10' })).enviado, false);
  await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'Asunto reservado', vence: '2027-01-09' } });
  await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'Lejano', vence: '2027-03-01' } });
  const r = await enviarAvisoNotas(sql, { enviarCorreo, urlBase: 'https://erp.prueba', hoy: '2027-01-10' });
  assert.equal(r.pendientes, 1);
  assert.deepEqual(correos.map((c) => c.para), DUENOS_PROYECCION);
  assert.ok(!correos[0].html.includes('Asunto reservado') && !correos[0].asunto.includes('Asunto reservado'));
  await llamar(sql, dueno, { accion: 'config', titulos: true });
  await enviarAvisoNotas(sql, { enviarCorreo, urlBase: 'https://erp.prueba', hoy: '2027-01-10' });
  assert.ok(correos.at(-1).html.includes('Asunto reservado'));
  await llamar(sql, dueno, { accion: 'config', aviso: false });
  assert.equal((await enviarAvisoNotas(sql, { enviarCorreo, urlBase: 'https://erp.prueba', hoy: '2027-01-10' })).enviado, false);
});

test('el cron exige el secreto', async () => {
  const res = { status(c) { this.codigo = c; return this; }, json() { return this; } };
  process.env.CRON_SECRET = 'secreto-de-prueba';
  await manejarNotasAvisoCron({ headers: {} }, res, { getSql: async () => crearBase(), enviarCorreo: async () => ({}), urlBase: '' });
  assert.equal(res.codigo, 401);
});

test('lo pegado desde el Bloc de notas: por bloques (con checklist) y por líneas', () => {
  const texto = 'Oficina\r\n- comprar papel\r\n- [x] pagar internet\r\n\r\nIdea negocio\r\nrevisar precios con calma';
  const bloques = NOTAS.interpretarPegado(texto, 'bloques');
  assert.equal(bloques.length, 2);
  assert.deepEqual(bloques[0].items, [{ t: 'comprar papel', ok: false }, { t: 'pagar internet', ok: true }]);
  assert.equal(bloques[1].cuerpo, 'revisar precios con calma');
  assert.equal(NOTAS.interpretarPegado('uno\n2. dos\n\ntres', 'lineas').length, 3);
  assert.equal(NOTAS.itemsATexto([{ t: 'a', ok: true }]), '[x] a');
});

test('vistas, búsqueda y orden', () => {
  const n = (o) => ({ estado: 'activa', prioridad: 'normal', categoria: 'Casa', titulo: '', cuerpo: '', items: [], vence: null, ...o });
  const hoy = '2027-01-10';
  assert.ok(NOTAS.enVista(n({ vence: '2027-01-09' }), 'hoy', hoy));
  assert.ok(!NOTAS.enVista(n({}), 'hoy', hoy));
  assert.ok(NOTAS.enVista(n({ vence: '2027-01-17' }), 'semana', hoy));
  assert.ok(!NOTAS.enVista(n({ estado: 'hecha' }), 'pendientes', hoy));
  assert.ok(NOTAS.coincide(n({ titulo: 'Reunión proveedor' }), 'reunion'));
  const orden = NOTAS.ordenar([n({ titulo: 'b' }), n({ titulo: 'a', vence: '2027-01-11' }), n({ titulo: 'f', fijada: true })], 'fecha').map((x) => x.titulo);
  assert.deepEqual(orden, ['f', 'a', 'b']);
});

test('fecha por ítem: ordena, avisa por correo y se conserva al editar el texto', async () => {
  const sql = crearBase(), correos = [];
  await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'Lista', items: [{ t: 'urgente', vence: '2027-01-09' }, { t: 'sin fecha' }, { t: 'hecho', ok: true, vence: '2027-01-01' }] } });
  await llamar(sql, dueno, { accion: 'config', titulos: true });
  const r = await enviarAvisoNotas(sql, { enviarCorreo: async (m) => { correos.push(m); return { enviado: true }; }, urlBase: 'https://erp.prueba', hoy: '2027-01-10' });
  assert.equal(r.pendientes, 1);
  assert.ok(correos[0].html.includes('urgente') && correos[0].html.includes('Atrasados'));
  const n = (await llamar(sql, dueno)).datos.notas[0];
  assert.equal(NOTAS.fechaEfectiva(n), '2027-01-09');
  assert.equal(NOTAS.conservarFechas(NOTAS.textoAItems('urgente\notro'), n.items)[0].vence, '2027-01-09');
});

test('arrastrar: mueve un ítem a otra lista y reordena sin perder nada', async () => {
  const sql = crearBase();
  const a = (await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'A', items: [{ t: 'uno', vence: '2027-01-09' }, { t: 'dos' }, { t: 'tres' }] } })).datos.id;
  const b = (await llamar(sql, dueno, { accion: 'guardar', nota: { titulo: 'B', items: [{ t: 'x' }] } })).datos.id;
  const de = async (id) => (await llamar(sql, dueno)).datos.notas.find((n) => n.id === id).items.map((i) => i.t);
  assert.equal((await llamar(sql, dueno, { accion: 'mover', id: a, a: b, indice: 0, texto: 'uno', posicion: 0 })).codigo, 200);
  assert.deepEqual(await de(a), ['dos', 'tres']);
  assert.deepEqual(await de(b), ['uno', 'x']);
  assert.equal((await llamar(sql, dueno)).datos.notas.find((n) => n.id === b).items[0].vence, '2027-01-09');
  await llamar(sql, dueno, { accion: 'mover', id: b, a: b, indice: 0, texto: 'uno', posicion: 2 });
  assert.deepEqual(await de(b), ['x', 'uno']);
  await llamar(sql, dueno, { accion: 'mover', id: a, a: b, indice: 9, texto: 'tres', posicion: null });
  assert.deepEqual(await de(b), ['x', 'uno', 'tres']);
  assert.equal((await llamar(sql, dueno, { accion: 'mover', id: a, a: b, indice: 0, texto: 'no existe' })).codigo, 409);
  assert.deepEqual(await de(a), ['dos']);
});

test('voz: las pausas separan pendientes y la transcripción de respaldo también es solo del dueño', async () => {
  const { unirFrases } = createRequire(import.meta.url)('../../public/voz-dictado.js');
  assert.equal(unirFrases([' comprar papel ', '', 'llamar al banco'], true), 'comprar papel\nllamar al banco');
  assert.equal(unirFrases(['una idea', 'larga'], false), 'una idea larga');
  const sql = crearBase();
  assert.equal((await llamar(sql, { email: 'otra.persona@ejemplo.test', rol: 'admin' }, { accion: 'transcribir', audio: 'AAAA', mime: 'audio/webm' })).codigo, 403);
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  assert.equal((await llamar(sql, dueno, { accion: 'transcribir', audio: 'AAAA', mime: 'text/html' })).codigo, 400);
  delete process.env.GEMINI_API_KEY;
});
