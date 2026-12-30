// Pruebas del acceso: topes de intentos, captcha, cierre de sesiones al cambiar la clave, permisos por página y protección de origen.
// Base en memoria (PGlite) en lugar de @vercel/postgres. Corre con `npm test`, sin opciones especiales de Node.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

process.env.AUTH_SECRET = 'secreto-de-prueba-suficientemente-largo';
process.env.POSTGRES_URL = 'postgres://prueba';
delete process.env.RECAPTCHA_SITE_KEY;
delete process.env.RECAPTCHA_SECRET_KEY;
delete process.env.BOOTSTRAP_KEY;

const db = new PGlite();
async function sql(trozos, ...valores) {
  const texto = trozos.reduce((t, parte, i) => t + parte + (i < valores.length ? `$${i + 1}` : ''), '');
  const r = await db.query(texto, valores);
  return { rows: r.rows, rowCount: r.affectedRows };
}
// Cualquier import de @vercel/postgres dentro de esta prueba recibe la base en memoria.
globalThis.sqlDePrueba = sql;
const sustituto = 'data:text/javascript,export const sql = (...a) => globalThis.sqlDePrueba(...a);';
registerHooks({
  resolve: (nombre, contexto, siguiente) => (nombre === '@vercel/postgres' ? { url: sustituto, shortCircuit: true } : siguiente(nombre, contexto)),
});

const { asegurarTablaUsuarios, asegurarTablaPerfiles } = await import('../../lib/db.js');
const { hashPassword, firmarSesion } = await import('../../lib/auth-node.js');
const { sesionVigente, controlarAcceso, olvidarEstadoUsuario } = await import('../../lib/seguridad.js');
const { verificarCaptcha, claveSitioCaptcha } = await import('../../lib/captcha.js');
const login = (await import('../../api/auth-login.js')).default;
const bootstrap = (await import('../../api/auth-bootstrap.js')).default;
const middleware = (await import('../../middleware.ts')).default;

const CLAVE = 'clave-correcta-123';
let idAdmin;
let idVendedor;

before(async () => {
  await asegurarTablaPerfiles(sql);
  await asegurarTablaUsuarios(sql);
  const perfil = await sql`INSERT INTO perfiles (nombre, paginas) VALUES ('Ventas', ${JSON.stringify(['home.html', 'tickets.html'])}) RETURNING id;`;
  const hash = hashPassword(CLAVE);
  idAdmin = (await sql`INSERT INTO usuarios (email, password_hash, nombre, rol, activo) VALUES ('admin@prueba.test', ${hash}, 'Admin', 'admin', true) RETURNING id;`).rows[0].id;
  idVendedor = (await sql`INSERT INTO usuarios (email, password_hash, nombre, rol, activo, perfil_id) VALUES ('vendedor@prueba.test', ${hash}, 'Vendedor', 'usuario', true, ${perfil.rows[0].id}) RETURNING id;`).rows[0].id;
});

function respuesta() {
  return {
    codigo: 200, cuerpo: null, cabeceras: {},
    status(c) { this.codigo = c; return this; },
    json(b) { this.cuerpo = b; return this; },
    setHeader(n, v) { this.cabeceras[n] = v; },
  };
}
async function entrar(email, password, { ip = '10.0.0.1', captcha } = {}) {
  const res = respuesta();
  await login({ method: 'POST', body: { email, password, captcha }, headers: { 'x-real-ip': ip }, query: {} }, res);
  return res;
}

test('entra con la clave correcta y recibe la cookie de sesión', async () => {
  const res = await entrar('admin@prueba.test', CLAVE);
  assert.equal(res.codigo, 200);
  assert.match(res.cabeceras['Set-Cookie'], /^session=.+HttpOnly; Secure; SameSite=Lax/);
});

test('una ráfaga simultánea no puede probar más claves que el tope', async () => {
  const intentos = await Promise.all(Array.from({ length: 25 }, (_, i) => entrar('admin@prueba.test', 'mala-' + i, { ip: '10.0.0.2' })));
  assert.equal(intentos.filter(r => r.codigo === 401).length, 5);
  assert.equal(intentos.filter(r => r.codigo === 429).length, 20);
  // Bloqueado desde esa IP incluso con la clave correcta; el dueño sigue entrando desde la suya.
  assert.equal((await entrar('admin@prueba.test', CLAVE, { ip: '10.0.0.2' })).codigo, 429);
  assert.equal((await entrar('admin@prueba.test', CLAVE, { ip: '10.0.0.3' })).codigo, 200);
});

test('una misma IP no puede probar muchas cuentas', async () => {
  const resultados = [];
  for (let i = 0; i < 32; i++) resultados.push((await entrar(`nadie${i}@prueba.test`, 'x-123456', { ip: '10.0.0.4' })).codigo);
  assert.equal(resultados.filter(c => c === 401).length, 30);
  assert.equal(resultados.at(-1), 429);
});

test('rechaza datos con forma rara sin consultar la base', async () => {
  assert.equal((await entrar({ a: 1 }, CLAVE)).codigo, 400);
  assert.equal((await entrar('admin@prueba.test', 'x'.repeat(500))).codigo, 400);
});

test('captcha: apagado sin claves; encendido exige la casilla y no gasta intentos de la cuenta', async () => {
  assert.equal(claveSitioCaptcha({}), null);
  const env = { RECAPTCHA_SITE_KEY: 'sitio', RECAPTCHA_SECRET_KEY: 'secreta' };
  const google = (d) => async () => ({ json: async () => d });
  assert.equal((await verificarCaptcha('', '1.1.1.1', { env })).ok, false);
  assert.equal((await verificarCaptcha('t', '1.1.1.1', { env, fetchFn: google({ success: true }) })).ok, true);
  assert.equal((await verificarCaptcha('t', '1.1.1.1', { env, fetchFn: google({ success: false, 'error-codes': ['invalid-input-response'] }) })).ok, false);
  assert.equal((await verificarCaptcha('t', '1.1.1.1', { env, fetchFn: google({ success: false, 'error-codes': ['invalid-input-secret'] }) })).ok, true);
  assert.equal((await verificarCaptcha('t', '1.1.1.1', { env, fetchFn: async () => { throw new Error('sin red'); } })).ok, true);

  Object.assign(process.env, env);
  try {
    for (let i = 0; i < 8; i++) assert.equal((await entrar('vendedor@prueba.test', 'mala', { ip: '10.0.0.5' })).codigo, 400);
  } finally {
    delete process.env.RECAPTCHA_SITE_KEY;
    delete process.env.RECAPTCHA_SECRET_KEY;
  }
  assert.equal((await entrar('vendedor@prueba.test', CLAVE, { ip: '10.0.0.5' })).codigo, 200);
});

test('cambiar la contraseña cierra las sesiones abiertas antes', async () => {
  const pedir = (token) => ({ method: 'GET', headers: { cookie: 'session=' + token }, query: {} });
  const vieja = firmarSesion({ uid: idAdmin, rol: 'admin' });
  assert.ok(await sesionVigente(pedir(vieja)));
  await new Promise(r => setTimeout(r, 5));
  await sql`UPDATE usuarios SET sesiones_desde = ${new Date()} WHERE id = ${idAdmin};`;
  olvidarEstadoUsuario(idAdmin);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(await sesionVigente(pedir(vieja)), null);
  assert.ok(await sesionVigente(pedir(firmarSesion({ uid: idAdmin, rol: 'admin' }))));
  const res = await middleware(new Request('https://erp.prueba.test/api/usuarios', { headers: { cookie: 'session=' + vieja } }));
  assert.equal(res.status, 401);
});

test('un perfil sin la página no puede usar esa función por la API', async () => {
  const vendedor = { uid: idVendedor, rol: 'usuario' };
  assert.equal((await controlarAcceso({ method: 'GET' }, vendedor, 'calendario-pagos')).status, 403);
  assert.equal((await controlarAcceso({ method: 'DELETE' }, vendedor, 'facturas-compra')).status, 403);
  assert.equal(await controlarAcceso({ method: 'GET' }, vendedor, 'tickets'), null);
  assert.equal(await controlarAcceso({ method: 'GET' }, { uid: idAdmin, rol: 'admin' }, 'calendario-pagos'), null);
});

test('rechaza cambios pedidos desde otro origen aunque traigan la cookie', async () => {
  const token = firmarSesion({ uid: idVendedor, rol: 'usuario' });
  const pedir = (method, origin) => middleware(new Request('https://erp.prueba.test/api/usuarios', {
    method, headers: { cookie: 'session=' + token, host: 'erp.prueba.test', ...(origin ? { origin } : {}) },
  }));
  assert.equal((await pedir('POST', 'https://otra.prueba.test')).status, 403);
  assert.equal((await pedir('DELETE', 'null')).status, 403);
  assert.equal(await pedir('POST', 'https://erp.prueba.test'), undefined);
  assert.equal(await pedir('POST'), undefined);
  assert.equal(await pedir('GET', 'https://otra.prueba.test'), undefined);
});

test('la creación del primer usuario está apagada sin BOOTSTRAP_KEY', async () => {
  const res = respuesta();
  await bootstrap({ method: 'POST', body: { email: 'admin@prueba.test', password: 'otra-clave-123' }, headers: {}, query: {} }, res);
  assert.equal(res.codigo, 403);
});
