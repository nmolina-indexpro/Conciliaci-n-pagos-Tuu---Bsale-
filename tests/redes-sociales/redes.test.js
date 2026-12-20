// Comercial > Redes sociales: calendario, aprobación, publicación en Instagram y Facebook (modo sombra y real), imágenes públicas y sugerencias con Gemini.
// Consultas reales sobre Postgres en memoria (PGlite); Meta y Gemini se simulan con un fetch falso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import * as R from '../../lib/redes-sociales.js';

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  R.olvidarCuentas();
  await R.asegurarTablasRedes(sql);
  return { db, sql, getSql: async () => sql };
}

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPG = (n = 'a.jpg', ancho = 1080, alto = 1350) => ({ accion: 'subir-imagen', nombre: n, mime: 'image/jpeg', datos: PNG_1PX, ancho, alto });
const ADMIN = { rol: 'admin', nombre: 'Admin' };
const USUARIO = { rol: 'usuario', nombre: 'Equipo' };
const ENV = { REDES_META_TOKEN: 'TOKEN-PRUEBA-1234567890', GEMINI_API_KEY: 'g-key', RS_PUBLIC_BASE_URL: 'https://erp.prueba.cl', CRON_SECRET: 'sec' };

function llamar(handler, { metodo = 'POST', cuerpo = null, q = {}, headers = {} } = {}) {
  const req = { method: metodo, query: q, headers, body: cuerpo };
  return new Promise((resolve) => {
    const h = {};
    const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o, h }); }, setHeader(k, v) { h[k] = v; }, end(b) { resolve({ c: this.c, h, b }); } };
    handler(req, res);
  });
}
const api = (ctx, sesion, cuerpo, extra = {}) => llamar((req, res) => R.manejarRedesSociales(req, res, sesion, { getSql: ctx.getSql, env: ENV, ...extra }), { cuerpo });
const lista = (ctx, sesion, mes) => llamar((req, res) => R.manejarRedesSociales(req, res, sesion, { getSql: ctx.getSql, env: ENV }), { metodo: 'GET', q: { mes } });

// Meta falso: responde por la ruta y deja el registro de lo que se pidió.
function metaFalso({ falla = {}, estados = {} } = {}) {
  const llamadas = [];
  let n = 100;
  const fetchFn = async (url, op = {}) => {
    const u = new URL(url);
    const ruta = u.pathname.replace(/^\/v[\d.]+\//, '');
    const cuerpo = op.body ? Object.fromEntries(new URLSearchParams(op.body)) : Object.fromEntries(u.searchParams);
    llamadas.push({ metodo: op.method || 'GET', ruta, cuerpo });
    const ok = (j) => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' }, json: async () => j });
    const mal = (e) => ({ ok: false, status: 400, headers: { get: () => '' }, json: async () => ({ error: e }) });
    for (const [parte, e] of Object.entries(falla)) if (ruta.includes(parte) && e.veces-- > 0) return mal(e);
    if ((op.method || 'GET') === 'HEAD') return ok({});
    if (ruta === 'me/accounts') return ok({ data: [{ id: 'PAG1', name: 'IndexStore.cl', access_token: 'PAGTOK', instagram_business_account: { id: 'IG1', username: 'indexstore.cl' } }] });
    if (ruta === 'me/permissions') return ok({ data: [{ permission: 'instagram_basic', status: 'granted' }, { permission: 'pages_show_list', status: 'granted' }] });
    if (/^IG1\/media$/.test(ruta)) return ok({ id: 'CONT' + (++n) });
    if (ruta === 'IG1/media_publish') return ok({ id: 'IGMEDIA' + (++n) });
    if (/^(CONT|IGMEDIA)/.test(ruta)) return ok(cuerpo.fields === 'permalink' ? { permalink: 'https://instagram.com/p/xyz' } : { status_code: estados[ruta] ?? 'FINISHED' });
    if (ruta === 'PAG1/photos') return ok({ id: 'FOTO' + (++n), post_id: 'PAG1_POST' + n });
    if (ruta === 'PAG1/feed') return ok({ id: 'PAG1_FEED' + (++n) });
    if (ruta === 'PAG1/videos') return ok({ id: 'VID' + (++n) });
    return mal({ message: 'ruta no simulada ' + ruta, code: 1 });
  };
  return { fetchFn, llamadas };
}

// Crea una publicación lista para aprobar (con imágenes subidas) y la devuelve.
async function crearLista(ctx, { tipo = 'estatico', fecha = '2026-12-21', hora = '19:00', plataformas = ['instagram', 'facebook'], imagenes = 1, aprobar = true, extra = {} } = {}) {
  const ids = [];
  for (let i = 0; i < imagenes; i++) ids.push((await api(ctx, USUARIO, JPG(`p${i}.jpg`))).o.imagen.id);
  const c = await api(ctx, USUARIO, { accion: 'crear', tipo, fecha, hora, titulo: 'Prueba', copy: 'Texto de prueba #IndexStore', plataformas, imagenes: ids, ...extra });
  assert.equal(c.c, 200, JSON.stringify(c.o));
  const id = c.o.publicacion.id;
  if (aprobar) { const a = await api(ctx, ADMIN, { accion: 'aprobar', id, forzar: true }); assert.equal(a.o.ok, true, JSON.stringify(a.o)); }
  return id;
}
const leer = async (ctx, id) => (await ctx.sql.query(`SELECT *, to_char(fecha,'YYYY-MM-DD') AS f FROM rs_publicaciones WHERE id=$1`, [id])).rows[0];
const hacer = (ctx, ids) => ctx.sql.query(`UPDATE rs_publicaciones SET estado='programada' WHERE id=ANY($1::int[])`, [ids]);

// ── Fechas ───────────────────────────────────────────────────────────
test('instanteChile respeta el horario de verano e invierno de Chile', () => {
  assert.equal(R.instanteChile('2026-12-21', '19:00').toISOString(), '2026-12-21T22:00:00.000Z'); // UTC-3
  assert.equal(R.instanteChile('2026-07-01', '19:00').toISOString(), '2026-07-01T23:00:00.000Z'); // UTC-4
  assert.deepEqual(R.ahoraChile(new Date('2026-12-21T22:30:00Z')), { fecha: '2026-12-21', hora: '19:30' });
});

// ── Validación ───────────────────────────────────────────────────────
test('normalizarEntrada: las historias van solo a Instagram y solo los carruseles llevan varias imágenes', () => {
  const s = R.normalizarEntrada({ tipo: 'story', fecha: '2026-12-30', plataformas: ['instagram', 'facebook'], imagenes: [1, 2] });
  assert.deepEqual(s.plataformas, ['instagram']);
  assert.deepEqual(s.imagenes, [1]);
  const c = R.normalizarEntrada({ tipo: 'carrusel', fecha: '2026-12-30', imagenes: [1, 2, 3, 3] });
  assert.deepEqual(c.imagenes, [1, 2, 3]);
  assert.throws(() => R.normalizarEntrada({ tipo: 'video', fecha: '2026-12-30' }), /tipo/);
  assert.throws(() => R.normalizarEntrada({ fecha: '30-12-2026' }), /fecha/);
  assert.throws(() => R.normalizarEntrada({ fecha: '2026-12-30', hora: '7pm' }), /hora/);
  assert.throws(() => R.normalizarEntrada({ fecha: '2026-12-30', video_url: 'http://x.cl/v.mp4' }), /https/);
});

test('faltasPublicacion: qué impide aprobar', () => {
  const base = { tipo: 'carrusel', fecha: '2026-12-21', hora: '19:00', plataformas: ['instagram'], imagenes: [1], copy: '', video_url: '' };
  const f = R.faltasPublicacion(base, [{ id: 1, mime: 'image/jpeg', ancho: 1080, alto: 1350, nombre: 'a' }]).join('|');
  assert.match(f, /al menos 2 imágenes/);
  assert.match(f, /el texto/);
  const r = R.faltasPublicacion({ ...base, tipo: 'reel', imagenes: [], copy: 'ok [COMPLETAR: enlace]' }, []).join('|');
  assert.match(r, /enlace al video/);
  assert.match(r, /entre corchetes/);
  const ancha = R.faltasPublicacion({ ...base, tipo: 'estatico', copy: 'hola' }, [{ id: 1, mime: 'image/jpeg', ancho: 3000, alto: 500, nombre: 'ancha' }]).join('|');
  assert.match(ancha, /proporción/);
  const largo = R.faltasPublicacion({ ...base, tipo: 'estatico', copy: 'x'.repeat(2300) }, [{ id: 1, mime: 'image/jpeg', ancho: 1080, alto: 1080 }]).join('|');
  assert.match(largo, /acortar el texto/);
  assert.deepEqual(R.faltasPublicacion({ ...base, tipo: 'estatico', copy: 'hola' }, [{ id: 1, mime: 'image/jpeg', ancho: 1080, alto: 1350 }]), []);
  // una historia no necesita texto
  assert.deepEqual(R.faltasPublicacion({ ...base, tipo: 'story', copy: '' }, [{ id: 1, mime: 'image/jpeg', ancho: 1080, alto: 1920 }]), []);
});

// ── Flujo: proponer → aprobar → programada ───────────────────────────
test('solo un administrador aprueba; editar una programada la devuelve a «por aprobar»', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { aprobar: false });
  assert.equal((await leer(ctx, id)).estado, 'propuesta');
  const no = await api(ctx, USUARIO, { accion: 'aprobar', id, forzar: true });
  assert.equal(no.c, 403);
  assert.equal((await leer(ctx, id)).estado, 'propuesta');
  const si = await api(ctx, ADMIN, { accion: 'aprobar', id, forzar: true });
  assert.equal(si.o.publicacion.estado, 'programada');
  assert.equal((await leer(ctx, id)).aprobado_por, 'Admin');
  const ed = await api(ctx, USUARIO, { accion: 'guardar', id, copy: 'Texto distinto' });
  assert.equal(ed.o.publicacion.estado, 'propuesta');
  assert.equal((await leer(ctx, id)).aprobado_por, null);
  await ctx.db.close();
});

test('no deja aprobar con faltas ni con una fecha que ya pasó', async () => {
  const ctx = await crearBase();
  const c = await api(ctx, USUARIO, { accion: 'crear', tipo: 'carrusel', fecha: '2026-12-21', titulo: 'Sin nada' });
  const a = await api(ctx, ADMIN, { accion: 'aprobar', id: c.o.publicacion.id });
  assert.equal(a.c, 400);
  assert.match(a.o.error, /falta/);
  const id = await crearLista(ctx, { aprobar: false, fecha: '2020-01-01' });
  const pasada = await api(ctx, ADMIN, { accion: 'aprobar', id });
  assert.match(pasada.o.error, /ya pasaron/);
  await ctx.db.close();
});

test('el calendario del mes devuelve las publicaciones con sus imágenes y faltas', async () => {
  const ctx = await crearBase();
  await crearLista(ctx, { fecha: '2026-12-21', imagenes: 2, tipo: 'carrusel' });
  await crearLista(ctx, { fecha: '2027-02-10', aprobar: false });
  const r = await lista(ctx, ADMIN, '2026-12');
  assert.equal(r.o.publicaciones.length, 1);
  assert.equal(r.o.publicaciones[0].imagenes.length, 2);
  assert.match(r.o.publicaciones[0].imagenes[0].url, /redes-media&id=\d+&t=[0-9a-f]{32}/);
  assert.equal(r.o.modo, 'sombra');
  assert.equal(r.o.esAdmin, true);
  const u = await lista(ctx, USUARIO, '2026-12');
  assert.equal(u.o.reglas_ia, undefined);
  await ctx.db.close();
});

// ── Imágenes públicas ────────────────────────────────────────────────
test('la imagen pública solo se entrega con su token', async () => {
  const ctx = await crearBase();
  const im = (await api(ctx, USUARIO, JPG())).o.imagen;
  const t = im.url.split('t=')[1];
  const ok = await llamar((req, res) => R.manejarRedesMedia(req, res, { getSql: ctx.getSql }), { metodo: 'GET', q: { id: String(im.id), t } });
  assert.equal(ok.c, 200);
  assert.equal(ok.h['Content-Type'], 'image/jpeg');
  assert.ok(Buffer.isBuffer(ok.b) && ok.b.length > 20);
  const mal = await llamar((req, res) => R.manejarRedesMedia(req, res, { getSql: ctx.getSql }), { metodo: 'GET', q: { id: String(im.id), t: 'x'.repeat(32) } });
  assert.equal(mal.c, 404);
  const sin = await llamar((req, res) => R.manejarRedesMedia(req, res, { getSql: ctx.getSql }), { metodo: 'GET', q: { id: '999', t } });
  assert.equal(sin.c, 404);
  const grande = await api(ctx, USUARIO, { ...JPG(), datos: 'A'.repeat(4.5 * 1024 * 1024) });
  assert.match(grande.o.error, /3 MB/);
  await ctx.db.close();
});

// ── Cron: modo sombra ────────────────────────────────────────────────
test('modo sombra: no publica nada, revisa la conexión y no repite la simulación', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx);
  const meta = metaFalso();
  const ahora = new Date('2026-12-21T22:05:00Z'); // 19:05 en Chile
  const r1 = await R.procesarPendientes(ctx.sql, { ahora, fetchFn: meta.fetchFn, env: ENV });
  assert.equal(r1.modo, 'sombra');
  assert.deepEqual(r1.procesadas.map(x => x.id), [id]);
  assert.equal(meta.llamadas.filter(c => c.metodo === 'POST').length, 0, 'en sombra no se publica');
  const p = await leer(ctx, id);
  assert.equal(p.estado, 'programada');
  assert.ok(p.simulada_en);
  assert.equal(p.resultado.sombra.instagram, 'indexstore.cl');
  assert.equal(p.resultado.sombra.pagina, 'IndexStore.cl');
  const r2 = await R.procesarPendientes(ctx.sql, { ahora, fetchFn: meta.fetchFn, env: ENV });
  assert.equal(r2.procesadas.length, 0);
  await ctx.db.close();
});

test('no toca lo que todavía no llega a su hora', async () => {
  const ctx = await crearBase();
  await crearLista(ctx, { hora: '19:00' });
  const meta = metaFalso();
  const r = await R.procesarPendientes(ctx.sql, { ahora: new Date('2026-12-21T21:50:00Z'), fetchFn: meta.fetchFn, env: ENV }); // 18:50
  assert.equal(r.procesadas.length, 0);
  assert.equal(meta.llamadas.length, 0);
  await ctx.db.close();
});

test('lo que lleva más de 36 horas vencido no se publica solo', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { hora: '19:00' });
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso();
  const r = await R.procesarPendientes(ctx.sql, { ahora: new Date('2026-12-23T22:00:00Z'), fetchFn: meta.fetchFn, env: ENV });
  assert.deepEqual(r.vencidasSinPublicar, [id]);
  const p = await leer(ctx, id);
  assert.equal(p.estado, 'error');
  assert.match(p.resultado.error, /36 horas/);
  assert.equal(meta.llamadas.length, 0);
  await ctx.db.close();
});

// ── Cron: modo real ──────────────────────────────────────────────────
test('modo real: imagen en Instagram y Facebook', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx);
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso();
  await R.procesarPendientes(ctx.sql, { ahora: new Date('2026-12-21T22:05:00Z'), fetchFn: meta.fetchFn, env: ENV });
  const p = await leer(ctx, id);
  assert.equal(p.estado, 'publicada');
  assert.ok(p.publicada_en);
  assert.equal(p.resultado.instagram.estado, 'ok');
  assert.equal(p.resultado.instagram.enlace, 'https://instagram.com/p/xyz');
  assert.equal(p.resultado.facebook.estado, 'ok');
  const crea = meta.llamadas.find(c => c.ruta === 'IG1/media');
  assert.match(crea.cuerpo.image_url, /^https:\/\/erp\.prueba\.cl\/api\/negocio\?recurso=redes-media&id=\d+&t=/);
  assert.equal(crea.cuerpo.caption, 'Texto de prueba #IndexStore');
  assert.equal(crea.cuerpo.access_token, 'PAGTOK'); // publica con el token de la página
  const foto = meta.llamadas.find(c => c.ruta === 'PAG1/photos');
  assert.equal(foto.cuerpo.published, 'true');
  await ctx.db.close();
});

test('modo real: carrusel con 3 imágenes (Instagram y Facebook)', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { tipo: 'carrusel', imagenes: 3 });
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso();
  await R.procesarPendientes(ctx.sql, { ahora: new Date('2026-12-21T22:05:00Z'), fetchFn: meta.fetchFn, env: ENV });
  assert.equal((await leer(ctx, id)).estado, 'publicada');
  const hijos = meta.llamadas.filter(c => c.ruta === 'IG1/media' && c.cuerpo.is_carousel_item === 'true');
  assert.equal(hijos.length, 3);
  const car = meta.llamadas.find(c => c.cuerpo.media_type === 'CAROUSEL');
  assert.equal(car.cuerpo.children.split(',').length, 3);
  assert.equal(meta.llamadas.filter(c => c.ruta === 'PAG1/photos').length, 3);
  const feed = meta.llamadas.find(c => c.ruta === 'PAG1/feed');
  assert.equal(JSON.parse(feed.cuerpo.attached_media).length, 3);
  await ctx.db.close();
});

test('modo real: historia solo en Instagram', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { tipo: 'story', hora: '13:00', plataformas: ['instagram', 'facebook'], extra: { copy: '' } });
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso();
  await R.procesarPendientes(ctx.sql, { ahora: new Date('2026-12-21T16:05:00Z'), fetchFn: meta.fetchFn, env: ENV });
  assert.equal((await leer(ctx, id)).estado, 'publicada');
  assert.equal(meta.llamadas.find(c => c.ruta === 'IG1/media').cuerpo.media_type, 'STORIES');
  assert.equal(meta.llamadas.filter(c => c.ruta.startsWith('PAG1')).length, 0);
  await ctx.db.close();
});

test('modo real: un reel que Instagram aún procesa se reintenta sin duplicar el contenedor', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { tipo: 'reel', plataformas: ['instagram'], imagenes: 0, extra: { video_url: 'https://cdn.prueba.cl/reel.mp4' } });
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const estados = {};
  const meta = metaFalso({ estados });
  const ahora = new Date('2026-12-21T22:05:00Z');
  const sinEspera = async () => {};
  // primera pasada: sigue procesando (el tiempo de espera se agota enseguida)
  estados.CONT101 = 'IN_PROGRESS';
  await R.procesarPendientes(ctx.sql, { ahora, fetchFn: meta.fetchFn, env: ENV, dormir: sinEspera, maxMsVideo: 0 });
  let p = await leer(ctx, id);
  assert.equal(p.estado, 'programada');
  assert.equal(p.resultado.instagram.estado, 'pendiente');
  assert.equal(p.resultado.instagram.container, 'CONT101');
  assert.equal(p.intentos, 0);
  assert.ok(new Date(p.proximo_intento) > ahora);
  // todavía no toca
  const r2 = await R.procesarPendientes(ctx.sql, { ahora: new Date(ahora.getTime() + 60000), fetchFn: meta.fetchFn, env: ENV });
  assert.equal(r2.procesadas.length, 0);
  // segunda pasada: ya terminó
  estados.CONT101 = 'FINISHED';
  await R.procesarPendientes(ctx.sql, { ahora: new Date(ahora.getTime() + 3 * 60000), fetchFn: meta.fetchFn, env: ENV, dormir: sinEspera });
  p = await leer(ctx, id);
  assert.equal(p.estado, 'publicada');
  assert.equal(meta.llamadas.filter(c => c.ruta === 'IG1/media').length, 1, 'el contenedor se creó una sola vez');
  assert.equal(meta.llamadas.find(c => c.ruta === 'IG1/media').cuerpo.media_type, 'REELS');
  await ctx.db.close();
});

test('si falla Facebook, el reintento no vuelve a publicar en Instagram', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx);
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso({ falla: { 'PAG1/photos': { message: 'sin permiso', code: 200, veces: 1 } } });
  const ahora = new Date('2026-12-21T22:05:00Z');
  await R.procesarPendientes(ctx.sql, { ahora, fetchFn: meta.fetchFn, env: ENV });
  let p = await leer(ctx, id);
  assert.equal(p.estado, 'programada');
  assert.equal(p.intentos, 1);
  assert.equal(p.resultado.instagram.estado, 'ok');
  assert.equal(p.resultado.facebook.estado, 'error');
  assert.match(p.resultado.facebook.error, /permiso para publicar/);
  await R.procesarPendientes(ctx.sql, { ahora: new Date(ahora.getTime() + 11 * 60000), fetchFn: meta.fetchFn, env: ENV });
  p = await leer(ctx, id);
  assert.equal(p.estado, 'publicada');
  assert.equal(meta.llamadas.filter(c => c.ruta === 'IG1/media_publish').length, 1, 'Instagram se publicó una sola vez');
  await ctx.db.close();
});

test('tras 3 intentos fallidos queda «con error» y un administrador puede reintentar', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { plataformas: ['facebook'] });
  await R.guardarConfig(ctx.sql, { modo: 'real' });
  const meta = metaFalso({ falla: { 'PAG1/photos': { message: 'no', code: 190, veces: 99 } } });
  let t = new Date('2026-12-21T22:05:00Z');
  for (let i = 0; i < 3; i++) { await R.procesarPendientes(ctx.sql, { ahora: t, fetchFn: meta.fetchFn, env: ENV }); t = new Date(t.getTime() + 40 * 60000); }
  let p = await leer(ctx, id);
  assert.equal(p.estado, 'error');
  assert.equal(p.intentos, 3);
  assert.match(p.resultado.facebook.error, /venció/);
  const sin = await api(ctx, USUARIO, { accion: 'reintentar', id });
  assert.equal(sin.c, 403);
  const re = await api(ctx, ADMIN, { accion: 'reintentar', id });
  assert.equal(re.o.publicacion.estado, 'programada');
  assert.equal(re.o.publicacion.intentos, 0);
  await ctx.db.close();
});

test('«publicar ahora» respeta el modo: en sombra no publica', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx);
  const meta = metaFalso();
  const r = await api(ctx, ADMIN, { accion: 'publicar-ahora', id }, { fetchFn: meta.fetchFn });
  assert.equal(r.o.modo, 'sombra');
  assert.equal(r.o.publicacion.estado, 'programada');
  assert.equal(meta.llamadas.filter(c => c.metodo === 'POST').length, 0);
  await api(ctx, ADMIN, { accion: 'guardar-config', modo: 'real' });
  const r2 = await api(ctx, ADMIN, { accion: 'publicar-ahora', id }, { fetchFn: meta.fetchFn });
  assert.equal(r2.o.publicacion.estado, 'publicada');
  await ctx.db.close();
});

// ── Configuración, conexión y cron ───────────────────────────────────
test('configuración: solo admin; el modo solo acepta sombra o real', async () => {
  const ctx = await crearBase();
  assert.equal((await api(ctx, USUARIO, { accion: 'guardar-config', modo: 'real' })).c, 403);
  assert.equal((await api(ctx, ADMIN, { accion: 'guardar-config', modo: 'loco' })).c, 400);
  const ok = await api(ctx, ADMIN, { accion: 'guardar-config', modo: 'real', hechos: 'Uno\n\nDos' });
  assert.equal(ok.o.modo, 'real');
  assert.deepEqual(ok.o.hechos, ['Uno', 'Dos']);
  await ctx.db.close();
});

test('probar conexión: página, Instagram y permisos que faltan', async () => {
  const ctx = await crearBase();
  const meta = metaFalso();
  const r = await api(ctx, ADMIN, { accion: 'probar-conexion' }, { fetchFn: meta.fetchFn });
  assert.equal(r.o.ok, true);
  assert.equal(r.o.instagram, 'indexstore.cl');
  assert.ok(r.o.faltantes.includes('instagram_content_publish'));
  assert.ok(r.o.faltantes.includes('pages_manage_posts'));
  const sinToken = await llamar((req, res) => R.manejarRedesSociales(req, res, ADMIN, { getSql: ctx.getSql, env: {} }), { cuerpo: { accion: 'probar-conexion' } });
  assert.equal(sinToken.o.ok, false);
  assert.match(sinToken.o.error, /REDES_META_TOKEN/);
  await ctx.db.close();
});

test('el cron exige CRON_SECRET', async () => {
  const ctx = await crearBase();
  const sin = await llamar((req, res) => R.manejarRedesCron(req, res, { getSql: ctx.getSql, env: ENV }), { metodo: 'GET' });
  assert.equal(sin.c, 401);
  const ok = await llamar((req, res) => R.manejarRedesCron(req, res, { getSql: ctx.getSql, env: ENV, fetchFn: metaFalso().fetchFn }), { metodo: 'GET', headers: { authorization: 'Bearer sec' } });
  assert.equal(ok.c, 200);
  assert.equal(ok.o.ok, true);
  await ctx.db.close();
});

// ── Gemini ───────────────────────────────────────────────────────────
test('sugerir texto: usa Gemini con las reglas de ayuda técnica y avisa si habla de ventas', async () => {
  const ctx = await crearBase();
  let pedido = null;
  const gemini = async (url, op) => {
    pedido = { url, cuerpo: JSON.parse(op.body), llave: op.headers['x-goog-api-key'] };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ texto: 'Limpia el polvo del ventilador. Hoy con 20% de descuento.', notas: ['Valida la fuente'] }) }] } }] }) };
  };
  const r = await api(ctx, USUARIO, { accion: 'sugerir-texto', tipo: 'estatico', titulo: 'Calor', fecha: '2026-12-21', indicacion: 'más corto' }, { fetchFn: gemini });
  assert.equal(r.o.ok, true);
  assert.match(pedido.url, /generativelanguage\.googleapis\.com/);
  assert.equal(pedido.llave, 'g-key');
  assert.match(pedido.cuerpo.system_instruction.parts[0].text, /AYUDA TÉCNICA, no de venta/);
  assert.match(pedido.cuerpo.contents[0].parts[0].text, /más corto/);
  assert.ok(r.o.notas.some(n => /precios, ofertas o compra/.test(n)));
  const sinLlave = await llamar((req, res) => R.manejarRedesSociales(req, res, USUARIO, { getSql: ctx.getSql, env: {} }), { cuerpo: { accion: 'sugerir-texto', tipo: 'estatico' } });
  assert.match(sinLlave.o.error, /GEMINI_API_KEY/);
  const cupo = await api(ctx, USUARIO, { accion: 'sugerir-texto', tipo: 'estatico' }, { fetchFn: async () => ({ ok: false, status: 429, text: async () => '{"error":{"message":"quota"}}' }) });
  assert.match(cupo.o.detail || cupo.o.error, /sin cupo|quota|Gemini/);
  await ctx.db.close();
});

test('eliminar borra la publicación y sus imágenes huérfanas', async () => {
  const ctx = await crearBase();
  const id = await crearLista(ctx, { tipo: 'carrusel', imagenes: 2, aprobar: false });
  assert.equal((await ctx.sql.query(`SELECT count(*)::int n FROM rs_imagenes`)).rows[0].n, 2);
  const r = await api(ctx, USUARIO, { accion: 'eliminar', id });
  assert.equal(r.o.ok, true);
  assert.equal((await ctx.sql.query(`SELECT count(*)::int n FROM rs_imagenes`)).rows[0].n, 0);
  await ctx.db.close();
});
