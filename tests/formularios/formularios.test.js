// Formularios del ERP (Soporte > Formularios): constructor, envío público, ticket, medición y analítica, con las consultas reales sobre Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios } from '../../lib/db.js';
import * as F from '../../lib/formularios.js';
import * as TE from '../../lib/tickets-entrada.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql); // Tickets apunta a usuarios
  await F.asegurarTablasFormularios(sql);
  return { db, sql };
}

// Petición / respuesta simuladas para el handler público.
function llamar(handler, { metodo = 'POST', cuerpo = null, q = {}, origin = 'https://www.indexstore.cl', ip = '10.0.0.1' } = {}) {
  const headers = { 'x-forwarded-for': ip, host: 'erp.prueba.cl' };
  if (origin) headers.origin = origin;
  const req = { method: metodo, query: q, headers, body: cuerpo };
  return new Promise((resolve) => {
    const h = {};
    const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o, h }); }, setHeader(k, v) { h[k] = v; }, end() { resolve({ c: this.c, h }); } };
    handler(req, res);
  });
}

const CAMPOS = [
  { id: 'nombre', etiqueta: 'Nombre', tipo: 'texto', requerido: true, mapa: 'nombre' },
  { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', requerido: false, mapa: 'telefono' },
  { id: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, mapa: 'email' },
  { id: 'interes', etiqueta: 'Qué necesitas', tipo: 'seleccion', requerido: true, opciones: ['Pantalla', 'Batería'] },
  { id: 'extras', etiqueta: 'Extras', tipo: 'casillas', opciones: ['Instalación', 'Envío'] },
  { id: 'mensaje', etiqueta: 'Mensaje', tipo: 'parrafo', mapa: 'mensaje' },
];

async function formularioActivo(sql, { destino = 'erp', avisar_a = [] } = {}) {
  const c = await F.crearFormulario(sql, { nombre: 'Consulta de prueba' }, 'Admin');
  assert.ok(c.ok);
  const g = await F.guardarFormulario(sql, { id: c.formulario.id, campos: CAMPOS, config: { destino, avisar_a, mensaje_exito: 'Listo' } });
  assert.ok(g.ok, g.error);
  const a = await F.cambiarEstado(sql, c.formulario.id, 'activo');
  assert.ok(a.ok, a.error);
  return a.formulario;
}
const envio = (clave, datos, extra = {}) => ({ accion: 'enviar', clave, t: 5000, vid: 'v1', pagina: 'https://indexstore.cl/pages/contacto?utm_source=google&utm_campaign=pantallas', utm_source: 'google', utm_campaign: 'pantallas', dispositivo: 'movil', datos, ...extra });

test('siembra los formularios de las landings y no los duplica', async () => {
  const { sql } = await crearBase();
  const l = await F.listarFormularios(sql, {});
  assert.deepEqual(l.formularios.map((f) => f.clave).sort(), ['baterias', 'bisagras', 'cargadores', 'limpieza', 'nas', 'pantallas', 'postventa', 'servicio']);
  assert.ok(l.formularios.every((f) => f.tipo === 'tickets' && f.estado === 'activo'));
  reiniciarUnaVez(); await F.asegurarTablasFormularios(sql);
  assert.equal((await F.listarFormularios(sql, {})).formularios.length, 8);
});

test('crear, guardar, validar el editor y cambiar de estado', async () => {
  const { sql } = await crearBase();
  assert.equal((await F.crearFormulario(sql, { nombre: '' }, 'x')).status, 400);
  const c = await F.crearFormulario(sql, { nombre: 'Contacto NAS' }, 'Admin');
  assert.equal(c.formulario.clave, 'contacto-nas');
  assert.equal(c.formulario.estado, 'borrador');
  assert.equal(c.formulario.campos.length, 4);
  assert.equal((await F.crearFormulario(sql, { nombre: 'Contacto NAS' }, 'x')).status, 409, 'identificador repetido');
  assert.equal((await F.crearFormulario(sql, { nombre: 'pantallas' }, 'x')).status, 409, 'choca con el de la landing');
  assert.match((await F.guardarFormulario(sql, { id: c.formulario.id, campos: [{ etiqueta: '' }] })).error, /etiqueta/);
  assert.match((await F.guardarFormulario(sql, { id: c.formulario.id, campos: [{ etiqueta: 'Tipo', tipo: 'seleccion' }] })).error, /opción/);
  assert.match((await F.guardarFormulario(sql, { id: c.formulario.id, config: { destino: 'ticket' }, campos: [{ etiqueta: 'Nombre', tipo: 'texto' }] })).error, /correo o el teléfono/);
  assert.match((await F.guardarFormulario(sql, { id: c.formulario.id, config: { avisar_a: ['malo'] } })).error, /correo de aviso/);
  assert.ok((await F.guardarFormulario(sql, { id: c.formulario.id, campos: CAMPOS, config: { destino: 'ticket', redirigir_url: 'http://inseguro.cl', color: 'rojo' } })).ok);
  const g = await F.obtenerPorId(sql, c.formulario.id);
  assert.equal(g.config.redirigir_url, '', 'solo https');
  assert.equal(g.config.color, '#0F766E', 'color inválido vuelve al de siempre');
  assert.equal((await F.cambiarEstado(sql, c.formulario.id, 'activo')).formulario.estado, 'activo');
  const t = await F.obtenerPorClave(sql, 'pantallas');
  assert.match((await F.cambiarEstado(sql, t.id, 'pausado')).error, /solo se mide/);
  const d = await F.duplicarFormulario(sql, c.formulario.id, 'Admin');
  assert.equal(d.formulario.estado, 'borrador'); assert.equal(d.formulario.clave, 'contacto-nas-copia');
});

test('definición pública: no filtra el destino ni los correos de aviso', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, { destino: 'ticket', avisar_a: ['ventas@ejemplo.cl'] });
  const pub = F.definicionPublica(f);
  assert.ok(!JSON.stringify(pub).includes('ventas@ejemplo.cl') && !('destino' in pub.config) && !('mapa' in pub.campos[0]));
  assert.equal(pub.campos.length, 6);
});

test('envío: valida, guarda, crea el ticket y avisa por correo', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, { destino: 'ticket', avisar_a: ['ventas@ejemplo.cl'] });
  const correos = [];
  const base = { nombre: 'Ana Pérez', email: 'ana@ejemplo.cl', telefono: '+56 9 8765 4321', interes: 'Pantalla', extras: ['Envío'], mensaje: 'Pantalla HP 250 G7' };
  assert.match((await F.procesarEnvio(sql, envio(f.clave, { ...base, nombre: '' }))).error, /Nombre/);
  assert.match((await F.procesarEnvio(sql, envio(f.clave, { ...base, email: 'malo' }))).error, /correo/);
  assert.match((await F.procesarEnvio(sql, envio(f.clave, { ...base, interes: 'Otra cosa' }))).error, /opción válida/);
  assert.match((await F.procesarEnvio(sql, envio(f.clave, { ...base, extras: ['Hack'] }))).error, /opciones válidas/);
  assert.match((await F.procesarEnvio(sql, envio(f.clave, { ...base, telefono: '123' }))).error, /teléfono/);
  const r = await F.procesarEnvio(sql, envio(f.clave, base), { enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.id);
  const lista = await F.listarRespuestas(sql, { clave: f.clave });
  assert.equal(lista.total, 1);
  const resp = lista.respuestas[0];
  assert.equal(resp.pagina, 'https://indexstore.cl/pages/contacto', 'la página se guarda sin parámetros');
  assert.equal(resp.atribucion.utm_source, 'google');
  assert.ok(resp.ticket_numero, 'creó el ticket: ' + resp.nota);
  const { rows: t } = await sql.query('SELECT tipo, origen, asunto, descripcion FROM tickets WHERE id = $1', [resp.ticket_id]);
  assert.equal(t[0].tipo, 'lead'); assert.equal(t[0].origen, 'formulario_web'); assert.match(t[0].asunto, /Ana Pérez/);
  assert.match(t[0].descripcion, /Pantalla HP 250 G7/); assert.match(t[0].descripcion, /Qué necesitas: Pantalla/);
  assert.equal(correos.length, 1); assert.equal(correos[0].para, 'ventas@ejemplo.cl'); assert.match(correos[0].texto, /Ana Pérez/);
  // El envío quedó medido.
  const m = await F.metricasFormulario(sql, f.clave, {});
  assert.equal(m.resumen.envios, 1);
});

test('envío: robots, repetidos, formularios inactivos y ticket sin contacto', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, { destino: 'ticket' });
  const d = { nombre: 'Luis', email: 'luis@ejemplo.cl', interes: 'Batería' };
  assert.equal((await F.procesarEnvio(sql, envio(f.clave, d, { web: 'http://spam' }))).descartado, 'honeypot');
  assert.equal((await F.procesarEnvio(sql, envio(f.clave, d, { t: 300 }))).descartado, 'demasiado_rapido');
  assert.equal((await F.procesarEnvio(sql, envio(f.clave, { ...d, mensaje: 'http://a.cl http://b.cl http://c.cl' }))).descartado, 'enlaces');
  assert.equal((await F.listarRespuestas(sql, { clave: f.clave })).total, 0, 'lo descartado no se guarda');
  assert.ok((await F.procesarEnvio(sql, envio(f.clave, d))).ok);
  assert.ok((await F.procesarEnvio(sql, envio(f.clave, d))).duplicado, 'doble clic');
  assert.equal((await F.listarRespuestas(sql, { clave: f.clave })).total, 1);
  await F.cambiarEstado(sql, f.id, 'pausado');
  assert.equal((await F.procesarEnvio(sql, envio(f.clave, { ...d, nombre: 'Otro' }))).status, 409);
  assert.equal((await F.procesarEnvio(sql, envio('pantallas', d))).status, 404, 'solo formularios del ERP');
  // Sin teléfono ni correo mapeado en lo enviado: la respuesta se guarda y se explica por qué no hay ticket.
  await F.cambiarEstado(sql, f.id, 'activo');
  await F.guardarFormulario(sql, { id: f.id, campos: CAMPOS.map((c) => (c.id === 'email' ? { ...c, requerido: false } : c)) });
  const r = await F.procesarEnvio(sql, envio(f.clave, { nombre: 'Sin contacto', interes: 'Pantalla' }));
  assert.ok(r.ok);
  const x = (await F.listarRespuestas(sql, { clave: f.clave, q: 'Sin contacto' })).respuestas[0];
  assert.equal(x.ticket_numero, null); assert.match(x.nota, /teléfono ni correo/);
});

test('medición pública: vista/inicio/abandono, detección automática y protecciones', async () => {
  const { sql } = await crearBase();
  const ev = (clave, tipo, extra = {}) => F.registrarEventoPublico(sql, { clave, tipo, vid: 'a', pagina: 'https://indexstore.cl/pages/x?y=1#z', dispositivo: 'escritorio', ...extra });
  assert.ok((await ev('pantallas', 'vista')).ok);
  assert.ok((await ev('pantallas', 'inicio', { campo: 'telefono' })).ok);
  assert.ok((await ev('pantallas', 'abandono', { campo: 'telefono' })).ok);
  assert.ok((await ev('pantallas', 'envio')).ignorado, 'el envío de las landings lo anota solo el servidor');
  assert.equal((await ev('pantallas', 'otro')).status, 400);
  assert.ok((await ev('clave-inventada', 'vista')).ignorado);
  assert.ok((await ev('zoho-solicitud-nas', 'vista', { nombre: 'Solicitud NAS' })).ok);
  assert.ok((await ev('zoho-solicitud-nas', 'envio')).ok, 'en formularios ajenos el envío se cuenta desde el navegador');
  const z = await F.obtenerPorClave(sql, 'zoho-solicitud-nas');
  assert.equal(z.tipo, 'externo'); assert.equal(z.detectado, true); assert.equal(z.nombre, 'Solicitud NAS');
  // Archivado: ya no cuenta.
  await F.cambiarEstado(sql, z.id, 'archivado');
  assert.ok((await ev('zoho-solicitud-nas', 'vista')).ignorado);
  const m = await F.metricasFormulario(sql, 'pantallas', {});
  assert.equal(m.resumen.vistas, 1); assert.equal(m.resumen.inicios, 1); assert.equal(m.resumen.abandonos, 1);
  assert.deepEqual(m.abandono_por_campo, [{ campo: 'telefono', abandonos: 1 }]);
  assert.equal(m.por_pagina[0].pagina, 'https://indexstore.cl/pages/x');
  // Tope de formularios detectados.
  for (let i = 0; i < 70; i++) await ev('web-f' + i, 'vista');
  const { rows } = await sql.query('SELECT count(*)::int AS n FROM fm_formularios WHERE detectado');
  assert.ok(rows[0].n <= 60);
});

test('registrarEnvioTicket anota el envío de una landing con su atribución', async () => {
  const { sql } = await crearBase();
  await F.registrarEnvioTicket(sql, { formulario: 'Pantallas', vid: 'v9', pagina: 'https://indexstore.cl/pages/pantallas?gclid=abc', gclid: 'abc', dispositivo: 'movil', t: 12000 });
  await F.registrarEnvioTicket(sql, { formulario: 'no-existe' });
  const m = await F.metricasFormulario(sql, 'pantallas', {});
  assert.equal(m.resumen.envios, 1);
  assert.equal(m.por_fuente[0].fuente, 'google-ads');
  assert.equal(m.resumen.mediana_seg, 12);
});

test('analítica: conversión, serie diaria con ceros, fuentes, dispositivos y listado', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, {});
  const ins = (tipo, v, src, disp, dias = 0) => sql.query(
    `INSERT INTO fm_eventos (clave, tipo, visitante, pagina, utm_source, dispositivo, creado_en) VALUES ($1, $2, $3, 'https://indexstore.cl/p', $4, $5, now() - ($6 || ' days')::interval)`, [f.clave, tipo, v, src, disp, String(dias)]);
  for (let i = 0; i < 10; i++) await ins('vista', 'v' + (i % 8), i < 6 ? 'google' : null, i < 7 ? 'movil' : 'escritorio', i % 3);
  for (let i = 0; i < 4; i++) await ins('inicio', 'v' + i, 'google', 'movil', 0);
  for (let i = 0; i < 2; i++) await ins('envio', 'v' + i, 'google', 'movil', 0);
  const m = await F.metricasFormulario(sql, f.clave, {});
  assert.equal(m.resumen.vistas, 10); assert.equal(m.resumen.visitantes, 8); assert.equal(m.resumen.envios, 2);
  assert.equal(m.resumen.conversion, 20); assert.equal(m.resumen.tasa_inicio, 40);
  assert.equal(m.serie.length, 30); assert.equal(m.serie.reduce((a, d) => a + d.vistas, 0), 10);
  assert.equal(m.por_fuente.find((x) => x.fuente === 'google').envios, 2);
  assert.ok(m.por_fuente.some((x) => x.fuente === '(directo / sin dato)'));
  assert.equal(m.por_dispositivo.find((x) => x.dispositivo === 'movil').vistas, 7);
  // Rango más corto: solo hoy.
  hoy: {
    const h = F.hoyChile();
    const mh = await F.metricasFormulario(sql, f.clave, { desde: h, hasta: h });
    assert.equal(mh.serie.length, 1); assert.ok(mh.resumen.vistas < 10 && mh.resumen.vistas >= 1);
  }
  const l = await F.listarFormularios(sql, {});
  const fila = l.formularios.find((x) => x.clave === f.clave);
  assert.equal(fila.vistas, 10); assert.equal(fila.conversion, 20); assert.equal(fila.lugares_14d, 1);
  // Las URLs donde está puesto (las mismas que cuenta "Lugares"), con sus vistas y envíos.
  assert.equal(fila.paginas.length, 1); assert.equal(fila.paginas[0].pagina, 'https://indexstore.cl/p'); assert.equal(fila.paginas[0].vistas, 10); assert.equal(fila.paginas[0].envios, 2);
  assert.deepEqual(l.formularios.find((x) => x.clave === 'nas').paginas, [], 'un formulario sin vistas no trae páginas');
  assert.equal(l.resumen.activos, 9); assert.equal(l.resumen.vistas, 10);
  assert.equal((await F.listarFormularios(sql, { estado: 'borrador' })).formularios.length, 0);
});

test('eliminar: solo archivados y nunca los de las landings; borra respuestas y medición', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, {});
  await F.procesarEnvio(sql, envio(f.clave, { nombre: 'A', email: 'a@e.cl', interes: 'Pantalla' }));
  assert.match((await F.eliminarFormulario(sql, f.id)).error, /archiva/);
  await F.cambiarEstado(sql, f.id, 'archivado');
  const t = await F.obtenerPorClave(sql, 'nas'); await F.cambiarEstado(sql, t.id, 'archivado');
  assert.match((await F.eliminarFormulario(sql, t.id)).error, /landings/);
  assert.ok((await F.eliminarFormulario(sql, f.id)).ok);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM fm_respuestas')).rows[0].n, 0);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM fm_eventos WHERE clave = $1', [f.clave])).rows[0].n, 0);
});

test('HTTP público: CORS, definición, envío y eventos', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, {});
  const h = (o) => F.manejarFormulariosPublico(o.req, o.res, { getSql: async () => sql });
  const pub = (op) => llamar((req, res) => F.manejarFormulariosPublico(req, res, { getSql: async () => sql }), op);
  assert.equal((await pub({ metodo: 'OPTIONS' })).c, 204);
  assert.equal((await pub({ metodo: 'OPTIONS', origin: 'https://sitio-malo.com' })).c, 403);
  assert.equal((await pub({ metodo: 'OPTIONS', origin: 'https://erp.prueba.cl' })).c, 204, 'el propio ERP (página pública)');
  assert.equal((await pub({ metodo: 'OPTIONS', origin: 'https://tienda-x.myshopify.com' })).c, 204, 'vista previa del tema');
  const g = await pub({ metodo: 'GET', q: { clave: f.clave } });
  assert.equal(g.c, 200); assert.equal(g.o.campos.length, 6); assert.equal(g.h['Access-Control-Allow-Origin'], 'https://www.indexstore.cl');
  assert.equal((await pub({ metodo: 'GET', q: { clave: 'pantallas' } })).c, 404, 'los de landings no se dibujan');
  await F.cambiarEstado(sql, f.id, 'pausado');
  assert.equal((await pub({ metodo: 'GET', q: { clave: f.clave } })).o.estado, 'pausado');
  assert.equal((await pub({ metodo: 'GET', q: { clave: f.clave, previa: '1' } })).o.campos.length, 6);
  await F.cambiarEstado(sql, f.id, 'activo');
  // sendBeacon manda texto plano.
  const b = await pub({ cuerpo: JSON.stringify({ accion: 'evento', clave: f.clave, tipo: 'vista', vid: 'zz' }) });
  assert.equal(b.c, 204);
  const e = await pub({ cuerpo: envio(f.clave, { nombre: 'Eva', email: 'eva@e.cl', interes: 'Batería' }) });
  assert.equal(e.c, 200); assert.ok(e.o.ok);
  const mal = await pub({ cuerpo: envio(f.clave, { nombre: '', email: 'eva@e.cl', interes: 'Batería' }) });
  assert.equal(mal.c, 400);
  assert.equal((await pub({ cuerpo: { accion: 'borrar' } })).c, 400);
  assert.equal((await pub({ cuerpo: envio(f.clave, {}), origin: 'https://sitio-malo.com' })).c, 403);
  // Tope por IP en el envío.
  let ultimo; for (let i = 0; i < 17; i++) ultimo = await pub({ ip: '9.9.9.9', cuerpo: envio(f.clave, { nombre: 'N' + i, email: 'n@e.cl', interes: 'Batería' }) });
  assert.equal(ultimo.c, 429);
});

test('HTTP administración: lectura y acciones', async () => {
  const { sql } = await crearBase();
  const adm = (metodo, q, cuerpo) => new Promise((resolve) => {
    const req = { method: metodo, query: q || {}, headers: {}, body: cuerpo };
    const res = { status(c) { this.c = c; return this; }, json(o) { resolve({ c: this.c, o }); } };
    F.manejarFormulariosAdmin(req, res, { nombre: 'Admin', email: 'a@e.cl' }, { getSql: async () => sql });
  });
  const c = await adm('POST', {}, { accion: 'crear', nombre: 'Postventa Web' });
  assert.equal(c.c, 200);
  const id = c.o.formulario.id;
  assert.equal((await adm('POST', {}, { accion: 'guardar', id, campos: CAMPOS })).c, 200);
  assert.equal((await adm('POST', {}, { accion: 'estado', id, estado: 'activo' })).c, 200);
  const d = await adm('GET', { id: String(id) });
  assert.equal(d.o.formulario.estado, 'activo'); assert.equal(d.o.metricas.serie.length, 30);
  assert.equal((await adm('GET', {})).o.resumen.activos, 9);
  assert.equal((await adm('GET', { respuestas: '1', clave: d.o.formulario.clave })).o.total, 0);
  assert.equal((await adm('POST', {}, { accion: 'otra' })).c, 400);
  assert.equal((await adm('GET', { id: '9999' })).c, 404);
});

test('rango de fechas: valores por defecto, orden y tope', () => {
  const ahora = Date.parse('2026-12-01T15:00:00Z');
  assert.deepEqual(F.rangoFechas({}, ahora), { desde: '2026-11-02', hasta: '2026-12-01' });
  assert.deepEqual(F.rangoFechas({ desde: '2026-11-20', hasta: '2026-11-10' }, ahora), { desde: '2026-11-10', hasta: '2026-11-20' });
  assert.equal(F.rangoFechas({ desde: '2020-01-01', hasta: '2026-12-01' }, ahora).desde, '2025-10-27');
  assert.deepEqual(F.rangoFechas({ desde: 'basura', hasta: 'x' }, ahora), { desde: '2026-11-02', hasta: '2026-12-01' });
});

test('postventa: crea ticket de postventa con motivo, N° de pedido y verificación en Shopify', async () => {
  const { sql } = await crearBase();
  const c = (await F.crearFormulario(sql, { nombre: 'Solicitud de postventa' }, 'Admin')).formulario;
  const campos = [
    { id: 'nombre', etiqueta: 'Nombre y Apellido', tipo: 'texto', requerido: true, mapa: 'nombre' },
    { id: 'pedido', etiqueta: 'N° Pedido/Boleta/Factura', tipo: 'texto', requerido: true, mapa: 'pedido' },
    { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', requerido: true, mapa: 'telefono' },
    { id: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, mapa: 'email' },
    { id: 'motivo', etiqueta: 'Motivo de contacto', tipo: 'seleccion', requerido: true, mapa: 'motivo', opciones: ['Problemas de pedidos/productos', 'Cancelación de compra', 'Quiero saber mi n° de seguimiento', 'Otras consultas'] },
    { id: 'tipo', etiqueta: 'Tipo de problema', tipo: 'seleccion', requerido: true, opciones: ['Atraso de pedido', 'Producto defectuoso'] },
    { id: 'desc', etiqueta: 'Descripción del problema', tipo: 'parrafo', requerido: true, mapa: 'mensaje' },
  ];
  // Sin campo de pedido no se puede guardar el destino.
  assert.match((await F.guardarFormulario(sql, { id: c.id, campos: campos.filter((x) => x.id !== 'pedido'), config: { destino: 'postventa' } })).error, /N° de pedido/);
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos, config: { destino: 'postventa' } })).ok);
  await F.cambiarEstado(sql, c.id, 'activo');
  const gql = async () => async (q, v) => ({ data: { orders: { nodes: [{ id: 'gid://shopify/Order/777', name: '#54821', email: 'ana@ejemplo.cl', phone: null, shippingAddress: null }] } } });
  const base = { nombre: 'Ana Lagos', pedido: '#54821', telefono: '+56 9 8765 4321', email: 'ana@ejemplo.cl', motivo: 'Quiero saber mi n° de seguimiento', tipo: 'Atraso de pedido', desc: 'No me llega el despacho' };
  const r = await F.procesarEnvio(sql, envio(c.clave, base), { obtenerGql: gql });
  assert.ok(r.ok);
  const x = (await F.listarRespuestas(sql, { clave: c.clave })).respuestas[0];
  assert.ok(x.ticket_numero, 'creó el ticket: ' + x.nota);
  const { rows: t } = await sql.query(`SELECT t.tipo, t.origen, t.asunto, t.descripcion, p.motivo, p.numero_pedido, p.shopify_order_id FROM tickets t JOIN tk_postventa p ON p.ticket_id = t.id WHERE t.id = $1`, [x.ticket_id]);
  assert.equal(t[0].tipo, 'postventa'); assert.equal(t[0].origen, 'sitio_postventa');
  assert.equal(t[0].motivo, 'seguimiento'); assert.equal(t[0].numero_pedido, '54821'); assert.equal(t[0].shopify_order_id, '777');
  assert.match(t[0].asunto, /Postventa pedido 54821 — Ana Lagos/);
  assert.match(t[0].descripcion, /Tipo de problema: Atraso de pedido/); assert.match(t[0].descripcion, /No me llega el despacho/);
  assert.match(t[0].descripcion, /N° Pedido\/Boleta\/Factura: #54821/, 'el pedido también queda a la vista en el mensaje');
  assert.match(t[0].descripcion, /Motivo de contacto: Quiero saber mi n° de seguimiento/);
  assert.match(t[0].descripcion, /Nombre: Ana Lagos[\s\S]*Teléfono: \+56987654321[\s\S]*Correo: ana@ejemplo\.cl/);
  const { rows: ev } = await sql.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'actualizacion'`, [x.ticket_id]);
  assert.match(ev[0].contenido, /verificado en Shopify/);
  // Shopify caído: el ticket se crea igual y se deja anotado.
  const roto = async () => async () => { throw new Error('sin conexión'); };
  const r2 = await F.procesarEnvio(sql, envio(c.clave, { ...base, nombre: 'Luis', pedido: '9999' }), { obtenerGql: roto });
  assert.ok(r2.ok);
  const y = (await F.listarRespuestas(sql, { clave: c.clave, q: 'Luis' })).respuestas[0];
  assert.ok(y.ticket_numero);
  assert.match((await sql.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 AND tipo = 'actualizacion'`, [y.ticket_id])).rows[0].contenido, /No se pudo verificar/);
});

test('motivos de postventa y origen elegible del ticket de venta', async () => {
  assert.equal(F.motivoPostventa('Problemas de pedidos/productos'), 'problema_pedido_producto');
  assert.equal(F.motivoPostventa('Cancelación de compra'), 'cancelacion');
  assert.equal(F.motivoPostventa('Quiero saber mi n° de seguimiento'), 'seguimiento');
  assert.equal(F.motivoPostventa('Otras consultas'), 'otra');
  assert.equal(F.motivoPostventa(''), 'otra');
  const { sql } = await crearBase();
  const c = (await F.crearFormulario(sql, { nombre: 'Asesoría de pantalla' }, 'Admin')).formulario;
  assert.equal(F.normalizarConfig({ origen_ticket: 'landing_pantallas' }).config.origen_ticket, 'landing_pantallas');
  assert.equal(F.normalizarConfig({ origen_ticket: 'carrito_abandonado' }).config.origen_ticket, 'formulario_web', 'no se puede hacer pasar por un carrito');
  assert.equal(F.normalizarConfig({ origen_ticket: 'inventado' }).config.origen_ticket, 'formulario_web');
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos: CAMPOS, config: { destino: 'ticket', origen_ticket: 'landing_pantallas' } })).ok);
  await F.cambiarEstado(sql, c.id, 'activo');
  await F.procesarEnvio(sql, envio(c.clave, { nombre: 'Eva', email: 'eva@e.cl', interes: 'Pantalla' }));
  const x = (await F.listarRespuestas(sql, { clave: c.clave })).respuestas[0];
  assert.equal((await sql.query('SELECT origen FROM tickets WHERE id = $1', [x.ticket_id])).rows[0].origen, 'landing_pantallas');
});

// PNG de 1x1 y JPEG mínimo reales (para probar la validación por bytes).
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('fotos: validación por bytes, tope, guardado en la respuesta y adjunto en el ticket', async () => {
  const { sql } = await crearBase();
  const c = (await F.crearFormulario(sql, { nombre: 'Asesoría de cargador' }, 'Admin')).formulario;
  const campos = [
    { id: 'nombre', etiqueta: 'Nombre', tipo: 'texto', requerido: true, mapa: 'nombre' },
    { id: 'telefono', etiqueta: 'WhatsApp', tipo: 'telefono', requerido: true, mapa: 'telefono' },
    { id: 'foto', etiqueta: 'Foto de la etiqueta', tipo: 'archivo', requerido: false },
    { id: 'foto2', etiqueta: 'Foto del equipo', tipo: 'archivo', requerido: true },
  ];
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos, config: { destino: 'ticket' } })).ok);
  assert.match((await F.guardarFormulario(sql, { id: c.id, campos: [...campos, { id: 'f3', etiqueta: 'Otra', tipo: 'archivo' }] })).error, /máximo 2 campos de foto/);
  await F.cambiarEstado(sql, c.id, 'activo');
  const ok = { nombre: 'Ana', telefono: '+56 9 8765 4321' };
  // Obligatoria
  assert.match((await F.procesarEnvio(sql, envio(c.clave, ok))).error, /Adjunta una imagen/);
  // No es una imagen (aunque diga serlo)
  const falsa = Buffer.from('<html><script>alert(1)</script></html>        ').toString('base64');
  assert.match((await F.procesarEnvio(sql, envio(c.clave, { ...ok, foto2: { nombre: 'x.png', mime: 'image/png', datos: falsa } }))).error, /solo se aceptan imágenes/);
  // Demasiado pesada
  const grande = Buffer.concat([Buffer.from(PNG_B64, 'base64'), Buffer.alloc(F.MAX_FOTO_BYTES + 10)]).toString('base64');
  assert.match((await F.procesarEnvio(sql, envio(c.clave, { ...ok, foto2: { nombre: 'x.png', datos: grande } }))).error, /pesa demasiado/);
  assert.equal((await F.listarRespuestas(sql, { clave: c.clave })).total, 0);
  // Bien: una opcional vacía y una obligatoria real
  const r = await F.procesarEnvio(sql, envio(c.clave, { ...ok, foto2: { nombre: 'etiqueta/trasera.png', datos: 'data:image/png;base64,' + PNG_B64 } }));
  assert.ok(r.ok);
  const x = (await F.listarRespuestas(sql, { clave: c.clave })).respuestas[0];
  assert.equal(x.adjuntos.length, 1);
  assert.equal(x.adjuntos[0].mime, 'image/png'); assert.equal(x.adjuntos[0].campo_id, 'foto2'); assert.ok(!x.adjuntos[0].nombre.includes('/'));
  assert.match(x.datos.find((d) => d.id === 'foto2').valor, /^etiqueta_trasera\.png \(\d+ KB\)$/);
  assert.equal(x.datos.find((d) => d.id === 'foto').valor, '');
  // La foto también quedó en el ticket.
  const { rows: tk } = await sql.query('SELECT nombre, mime, bytes FROM tk_adjuntos WHERE ticket_id = $1', [x.ticket_id]);
  assert.equal(tk.length, 1); assert.equal(tk[0].mime, 'image/png');
  // Doble envío con la misma foto no se guarda dos veces; otra foto con el mismo nombre sí es otra respuesta.
  assert.ok((await F.procesarEnvio(sql, envio(c.clave, { ...ok, foto2: { nombre: 'etiqueta/trasera.png', datos: PNG_B64 } }))).duplicado);
  // Se sirve con la sesión, con el tipo guardado y sin que el navegador adivine.
  const adm = (q) => new Promise((resolve) => {
    const h = {};
    const res = { status(c2) { this.c = c2; return this; }, json(o) { resolve({ c: this.c, o }); }, setHeader(k, v) { h[k] = v; }, send(b) { resolve({ c: this.c, b, h }); } };
    F.manejarFormulariosAdmin({ method: 'GET', query: q, headers: {} }, res, { nombre: 'Admin' }, { getSql: async () => sql });
  });
  const img = await adm({ adjunto: String(x.adjuntos[0].id) });
  assert.equal(img.c, 200); assert.equal(img.h['Content-Type'], 'image/png'); assert.equal(img.h['X-Content-Type-Options'], 'nosniff'); assert.ok(Buffer.isBuffer(img.b) && img.b.length > 10);
  assert.equal((await adm({ adjunto: '999999' })).c, 404);
  // Al eliminar el formulario se van las fotos.
  await F.cambiarEstado(sql, c.id, 'archivado'); await F.eliminarFormulario(sql, c.id);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM fm_adjuntos')).rows[0].n, 0);
});

test('mensaje completo del ticket: solicitud, contacto y origen dentro del mismo texto', async () => {
  const ahora = Date.parse('2026-12-01T22:13:00Z'); // 19:13 en Chile (UTC-3)
  assert.equal(TE.fechaHoraChile(ahora), '01-12-2026 19:13');
  // Landing (formulario de cargadores): lo que antes salía como "Lenovo / Cantidad: 1 / Empresa: ..." ahora trae todo.
  const v = TE.validarFormulario({
    formulario: 'cargadores', t: 9000, nombre: 'NICOLAS PRUEBA', telefono: '+56 9 8922 8249', email: 'Nico@Prueba.cl', producto: 'hp 240 g6', marca: 'Lenovo', serie: 'ADL65', cantidad: '1', empresa: 'indexpro ltda', mensaje: 'Lo necesito para mañana',
    pagina: 'https://www.indexstore.cl/pages/cargador-notebook-lenovo-chile?utm_source=google&utm_campaign=cargadores-lenovo', referrer: 'https://www.google.com/search?q=cargador', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'cargadores-lenovo', utm_term: 'cargador lenovo', gclid: 'abc', dispositivo: 'movil',
  }, { ahora });
  assert.ok(v.datos, v.error);
  const d = v.datos.descripcion;
  for (const esperado of [
    '— Solicitud —', 'Formulario: Landing de cargadores', 'Producto / modelo: hp 240 g6', 'Marca: Lenovo', 'Serie o N° de parte: ADL65', 'Cantidad: 1', 'Empresa: indexpro ltda', 'Mensaje: Lo necesito para mañana',
    '— Contacto —', 'Nombre: NICOLAS PRUEBA', 'Teléfono: +56989228249', 'Correo: nico@prueba.cl',
    '— Origen —', 'Página: https://www.indexstore.cl/pages/cargador-notebook-lenovo-chile', 'Enviado: 01-12-2026 19:13 (hora de Chile)', 'Campaña: google / cpc / cargadores-lenovo', 'Palabra clave: cargador lenovo', 'Clic de Google Ads: Sí', 'Dispositivo: Celular', 'Venía de: https://www.google.com/search',
  ]) assert.ok(d.includes(esperado), 'falta: ' + esperado + '\n' + d);
  assert.ok(!d.includes('utm_source='), 'la página va sin parámetros');
  assert.equal(v.datos.asunto, 'hp 240 g6 — NICOLAS PRUEBA');
  // Solo salen las líneas con dato.
  const poco = TE.validarFormulario({ formulario: 'pantallas', t: 9000, telefono: '+56 9 8922 8249' }, { ahora }).datos.descripcion;
  assert.ok(!/Correo:|Marca:|Empresa:|Campaña:|Dispositivo:|Página:/.test(poco), poco);
  assert.match(poco, /Teléfono: \+56989228249/); assert.match(poco, /Enviado: 01-12-2026 19:13/);
  // Un mensaje de varias líneas se muestra bajo su etiqueta.
  assert.match(TE.descripcionLead({ campos: [['Mensaje', 'uno\ndos']], ahora }), /Mensaje:\nuno\ndos/);
});

test('mensaje completo del ticket en formularios del ERP (producto en el asunto, página y campaña)', async () => {
  const { sql } = await crearBase();
  const c = (await F.crearFormulario(sql, { nombre: 'Asesoría de cargador' }, 'Admin')).formulario;
  const campos = [
    { id: 'nombre', etiqueta: 'Nombre y apellido / Empresa', tipo: 'texto', requerido: true, mapa: 'nombre' },
    { id: 'telefono', etiqueta: 'WhatsApp', tipo: 'telefono', requerido: true, mapa: 'telefono' },
    { id: 'email', etiqueta: 'Correo', tipo: 'email', requerido: false, mapa: 'email' },
    { id: 'modelo', etiqueta: 'Marca y modelo del equipo', tipo: 'texto', requerido: true, mapa: 'producto' },
  ];
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos, config: { destino: 'ticket', origen_ticket: 'landing_cargadores' } })).ok);
  await F.cambiarEstado(sql, c.id, 'activo');
  const r = await F.procesarEnvio(sql, envio(c.clave, { nombre: 'Ana Pérez', telefono: '+56 9 8765 4321', email: 'ana@ejemplo.cl', modelo: 'Dell Latitude 3510' }, { referrer: 'https://www.google.com/', pagina: 'https://www.indexstore.cl/pages/cargadores-notebook-originales-daxis?utm_source=google' }));
  assert.ok(r.ok);
  const x = (await F.listarRespuestas(sql, { clave: c.clave })).respuestas[0];
  const { rows: [t] } = await sql.query('SELECT asunto, descripcion FROM tickets WHERE id = $1', [x.ticket_id]);
  assert.equal(t.asunto, 'Dell Latitude 3510 — Ana Pérez');
  for (const esperado of ['Formulario: Asesoría de cargador', 'Marca y modelo del equipo: Dell Latitude 3510', 'Nombre: Ana Pérez', 'Teléfono: +56987654321', 'Correo: ana@ejemplo.cl',
    'Página: https://www.indexstore.cl/pages/cargadores-notebook-originales-daxis', 'Campaña: google / pantallas', 'Dispositivo: Celular', 'Venía de: https://www.google.com/']) {
    assert.ok(t.descripcion.includes(esperado), 'falta: ' + esperado + '\n' + t.descripcion);
  }
  assert.ok(!t.descripcion.includes('Nombre y apellido / Empresa:'), 'el contacto no se repite como pregunta');
  assert.match(t.descripcion, /Enviado: \d{2}-\d{2}-\d{4} \d{2}:\d{2} \(hora de Chile\)/);
});

// ---- Correo semanal de Formularios (viernes) ----
import { armarCorreoFormularios } from '../../lib/formularios-correo.js';
import { TIPOS_NOTIFICACION, PROGRAMACION_NOTIFICACION } from '../../lib/notificaciones.js';

async function sembrarSemana(sql) {
  const ins = (clave, tipo, n, dias, o = {}) => Promise.all(Array.from({ length: n }, (_, i) => sql.query(
    `INSERT INTO fm_eventos (clave, tipo, visitante, pagina, utm_source, dispositivo, creado_en) VALUES ($1, $2, $3, $4, $5, 'movil', now() - ($6 || ' days')::interval)`,
    [clave, tipo, 'v' + i, o.pagina || 'https://www.indexstore.cl/pages/' + clave, o.fuente === undefined ? 'google' : o.fuente, String(dias)])));
  // Esta semana (últimos 7 días)
  await ins('pantallas', 'vista', 40, 2); await ins('pantallas', 'inicio', 12, 2); await ins('pantallas', 'envio', 6, 1);
  await ins('cargadores', 'vista', 35, 3); await ins('cargadores', 'envio', 0, 3);          // muchas vistas, ningún envío
  await ins('nas', 'vista', 10, 1); await ins('nas', 'envio', 1, 1, { fuente: null });
  // Semana anterior
  await ins('pantallas', 'vista', 50, 10); await ins('pantallas', 'envio', 3, 9);
  await ins('nas', 'vista', 12, 9); await ins('nas', 'envio', 2, 9);
  // Zoho incrustado: solo vistas e inicios
  await F.registrarEventoPublico(sql, { clave: 'zoho-solicitud-nas', nombre: 'Solicitud NAS', tipo: 'vista', vid: 'z', pagina: 'https://www.indexstore.cl/pages/nas' });
  await ins('zoho-solicitud-nas', 'vista', 20, 2); await ins('zoho-solicitud-nas', 'inicio', 4, 2);
}

test('resumen semanal: totales, semana anterior, conversión sin Zoho, páginas, fuentes y formularios nuevos', async () => {
  const { sql } = await crearBase();
  await sembrarSemana(sql);
  const f = (await F.crearFormulario(sql, { nombre: 'Asesoría de pantalla' }, 'Admin')).formulario;
  await F.guardarFormulario(sql, { id: f.id, campos: CAMPOS, config: { destino: 'erp' } }); await F.cambiarEstado(sql, f.id, 'activo');
  const r = await F.resumenSemanalFormularios(sql, {});
  assert.equal((Date.parse(r.hasta) - Date.parse(r.desde)) / 86400000, 6);
  const p = r.formularios.find((x) => x.clave === 'pantallas');
  assert.equal(p.vistas, 40); assert.equal(p.envios, 6); assert.equal(p.anterior.envios, 3); assert.equal(p.anterior.vistas, 50);
  assert.equal(p.conversion, 15);
  assert.equal(r.formularios.find((x) => x.clave === 'zoho-solicitud-nas').mide_envios, false);
  // Totales: el Zoho suma vistas pero no entra en la conversión.
  assert.equal(r.totales.envios, 7); assert.equal(r.totales.vistas, 40 + 35 + 10 + 21 + 0);
  assert.equal(r.totales.conversion, Math.round((7 / (40 + 35 + 10)) * 1000) / 10);
  assert.equal(r.anteriores.envios, 5);
  assert.equal(r.paginas[0].pagina, 'https://www.indexstore.cl/pages/pantallas'); assert.equal(r.paginas[0].envios, 6);
  assert.equal(r.fuentes[0].fuente, 'google'); assert.ok(r.fuentes.some((x) => x.fuente === '(directo / sin dato)'));
  // Nuevos: el creado a mano y el detectado; no los 6 sembrados de las landings.
  assert.deepEqual(r.nuevos.map((n) => n.nombre).sort(), ['Asesoría de pantalla', 'Solicitud NAS']);
  assert.equal(r.sin_ticket, 0);
});

test('correo semanal: cifras, avisos, tabla por formulario y sin montos', async () => {
  const { sql } = await crearBase();
  await sembrarSemana(sql);
  const r = await F.resumenSemanalFormularios(sql, {});
  const { asunto, html } = armarCorreoFormularios(r, { urlBase: 'https://erp.indexstore.cl' });
  assert.match(asunto, /^Formularios de la semana: 7 envíos, conversión 8,2%$/);
  for (const esperado of ['Formularios de la semana', 'Formularios recibidos', 'Conversión', 'Formularios nuevos', 'Resultado por formulario', 'Landing de pantallas', 'Desde qué páginas llegan', 'Por fuente de visita',
    'https://erp.indexstore.cl/formularios.html', 'Notificación del sistema ERP']) assert.ok(html.includes(esperado), 'falta: ' + esperado);
  assert.match(html, /Landing de cargadores<\/b>/);
  assert.match(html, /ningún envío/, 'avisa el formulario con vistas y sin envíos');
  assert.match(html, /Zoho Forms incrustado: solo se miden vistas e inicios/);
  assert.ok(!/\$\s?\d|CLP|monto/i.test(html), 'sin montos');
  // Semana en blanco: no se rompe y lo dice.
  const vacio = armarCorreoFormularios({ desde: '2026-11-25', hasta: '2026-12-01', formularios: [], totales: { vistas: 0, inicios: 0, envios: 0, conversion: null }, anteriores: { vistas: 0, inicios: 0, envios: 0, conversion: null }, paginas: [], fuentes: [], nuevos: [], sin_ticket: 0 });
  assert.match(vacio.asunto, /0 envíos, sin conversión/); assert.match(vacio.html, /ningún formulario tuvo vistas ni envíos/);
});

test('la notificación semanal está registrada para los viernes', () => {
  const t = TIPOS_NOTIFICACION['formularios-resumen-semanal'];
  assert.ok(t); assert.equal(t.categoria, 'web'); assert.deepEqual(t.frecuenciaPorDefecto, { frecuencia: 'semanal', dia_semana: 5 });
  assert.equal(PROGRAMACION_NOTIFICACION['formularios-resumen-semanal'].modo, 'fija');
});

test('avisos de error: se registran por campo y motivo, se ignoran los formatos raros y salen en la analítica', async () => {
  const { sql } = await crearBase();
  const f = await formularioActivo(sql, {});
  const ev = (campo, vid = 'a') => F.registrarEventoPublico(sql, { clave: f.clave, tipo: 'error', vid, campo, pagina: 'https://indexstore.cl/pages/x', dispositivo: 'escritorio' });
  assert.ok((await ev('email:invalido')).ok); assert.ok((await ev('email:invalido', 'b')).ok); assert.ok((await ev('nombre:requerido')).ok); assert.ok((await ev('_:red')).ok);
  // Formatos que no son "campo:motivo" no se guardan (evita basura en la analítica).
  for (const raro of ['', 'sin-dos-puntos', 'x:y:z', '<script>:alert', 'a'.repeat(60) + ':requerido', 'email:' + 'm'.repeat(30)]) assert.ok((await ev(raro)).ignorado, 'debía ignorar: ' + raro);
  const m = await F.metricasFormulario(sql, f.clave, {});
  assert.equal(m.resumen.errores, 4);
  assert.deepEqual(m.errores_por_campo[0], { campo: 'email', motivo: 'invalido', veces: 2, personas: 2 }, 'el más frecuente primero');
  assert.deepEqual(m.errores_por_campo.map((x) => [x.campo, x.motivo, x.veces, x.personas]).sort(), [['_', 'red', 1, 1], ['email', 'invalido', 2, 2], ['nombre', 'requerido', 1, 1]]);
  // La lista general también trae el total de errores.
  assert.equal((await F.listarFormularios(sql, {})).formularios.find((x) => x.clave === f.clave).errores, 4);
});

test('postventa: el cliente recibe el acuse con lo que envió, sin enlaces y con tope diario; el ticket lleva el tipo de producto', async () => {
  const { sql } = await crearBase();
  const c = (await F.crearFormulario(sql, { nombre: 'Solicitud de postventa' }, 'Admin')).formulario;
  const campos = [
    { id: 'nombre', etiqueta: 'Nombre y apellido', tipo: 'texto', requerido: true, mapa: 'nombre' },
    { id: 'pedido', etiqueta: 'N° Pedido / Boleta / Factura', tipo: 'texto', requerido: true, mapa: 'pedido' },
    { id: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, mapa: 'email' },
    { id: 'producto', etiqueta: 'Producto', tipo: 'seleccion', requerido: true, mapa: 'producto', opciones: ['Cargador', 'Otro producto'] },
    { id: 'desc', etiqueta: 'Descripción del problema', tipo: 'parrafo', requerido: true, mapa: 'mensaje' },
  ];
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos, config: { destino: 'postventa' } })).ok);
  await F.cambiarEstado(sql, c.id, 'activo');
  const correos = [];
  const enviarCorreo = async (x) => { correos.push(x); return { enviado: true }; };
  const base = { nombre: 'Ana <b>Lagos</b>', pedido: '54821', email: 'ana@ejemplo.cl', producto: 'Cargador', desc: 'No carga. Mira https://publicidad.example/x' };
  const r = await F.procesarEnvio(sql, envio(c.clave, base), { enviarCorreo });
  assert.ok(r.ok);
  const x = (await F.listarRespuestas(sql, { clave: c.clave })).respuestas[0];
  assert.equal(correos.length, 1);
  assert.equal(correos[0].para, 'ana@ejemplo.cl');
  assert.equal(correos[0].responderA, 'soporteapp@indexstore.cl');
  assert.equal(correos[0].asunto, `Recibimos tu solicitud de postventa [#${x.ticket_numero}]`);
  assert.match(correos[0].texto, /54821/); assert.match(correos[0].texto, /Producto: Cargador/); assert.match(correos[0].texto, /No carga/);
  assert.doesNotMatch(correos[0].html, /publicidad\.example|<b>Lagos/);
  assert.equal((await sql.query('SELECT tipo_producto FROM tk_postventa WHERE ticket_id = $1', [x.ticket_id])).rows[0].tipo_producto, 'cargador');
  const eventos = async (id) => (await sql.query(`SELECT contenido FROM tk_eventos WHERE ticket_id = $1 ORDER BY id`, [id])).rows.map((e) => e.contenido).join('\n');
  assert.match(await eventos(x.ticket_id), /Correo de confirmación enviado al cliente/);
  // Tope: la cuarta solicitud del día desde la misma dirección crea el ticket pero no envía correo.
  for (const pedido of ['2', '3', '4']) assert.ok((await F.procesarEnvio(sql, envio(c.clave, { ...base, pedido }), { enviarCorreo })).ok);
  assert.equal(correos.length, 3);
  // Si el correo falla, la solicitud igual queda registrada y se anota.
  const caido = async () => { throw new Error('servidor caído'); };
  assert.ok((await F.procesarEnvio(sql, envio(c.clave, { ...base, pedido: '5', email: 'otra@ejemplo.cl' }), { enviarCorreo: caido })).ok);
  const y = (await F.listarRespuestas(sql, { clave: c.clave, q: 'otra@ejemplo.cl' })).respuestas[0];
  assert.match(await eventos(y.ticket_id), /No se pudo enviar el correo de confirmación/);
});

// ---------------- Orden de servicio express (ingreso con retiro en el día) ----------------
const LARGA = 'Dejo constancia de que prefiero esperar mi equipo fuera de las dependencias y me comprometo a retirarlo hoy mismo; si no, se cobra almacenaje por cada día.';
const CAMPOS_EXPRESS = [
  { id: 'nombre', etiqueta: 'Nombre y apellido', tipo: 'texto', requerido: true, mapa: 'nombre' },
  { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', requerido: true, mapa: 'telefono' },
  { id: 'email', etiqueta: 'Correo', tipo: 'email', mapa: 'email' },
  { id: 'servicio', etiqueta: 'Tipo de servicio', tipo: 'seleccion', requerido: true, opciones: ['Cambio de Pantalla', 'Otro'], mapa: 'producto' },
  { id: 'comentarios', etiqueta: 'Comentarios', tipo: 'parrafo', mapa: 'mensaje' },
  { id: 'espera', etiqueta: LARGA, tipo: 'casilla' },
  { id: 'terminos', etiqueta: 'Términos y condiciones', tipo: 'info', texto: 'RESPALDO: es responsabilidad del cliente.\n\nGARANTÍA: 6 meses.' },
  { id: 'acepto', etiqueta: 'Acepto los términos y condiciones', tipo: 'aceptacion' },
];
async function formularioExpress(sql) {
  const c = await F.crearFormulario(sql, { nombre: 'Ingreso express' }, 'Admin');
  const g = await F.guardarFormulario(sql, { id: c.formulario.id, campos: CAMPOS_EXPRESS, config: { destino: 'orden_express' } });
  assert.ok(g.ok, g.error);
  return (await F.cambiarEstado(sql, c.formulario.id, 'activo')).formulario;
}
const datosExpress = { nombre: 'Ana Pérez', telefono: '+56912345678', email: 'ana@ejemplo.cl', servicio: 'Cambio de Pantalla', comentarios: 'Pantalla trizada, ver www.enlace.ejemplo', espera: true, acepto: true };

test('texto informativo y casilla larga: se guardan completos y el texto llega al navegador', async () => {
  const { sql } = await crearBase();
  const f = await formularioExpress(sql);
  assert.equal(f.campos.find((c) => c.id === 'espera').etiqueta, LARGA);
  assert.equal(f.campos.find((c) => c.id === 'espera').requerido, false);
  const pub = F.definicionPublica(f);
  assert.match(pub.campos.find((c) => c.id === 'terminos').texto, /GARANTÍA/);
  // La casilla es opcional; la aceptación no.
  assert.ok(!F.validarEnvio(f, envio(f.clave, { ...datosExpress, espera: false })).error);
  assert.match(F.validarEnvio(f, envio(f.clave, { ...datosExpress, acepto: false })).error, /Debes aceptar/);
  const vacio = await F.guardarFormulario(sql, { id: f.id, campos: [...CAMPOS_EXPRESS.slice(0, 6), { id: 't', etiqueta: 'Términos', tipo: 'info', texto: '' }] });
  assert.equal(vacio.status, 400);
});

test('orden express: crea la orden de servicio con retiro en el día y envía al cliente lo que aceptó', async () => {
  const { sql } = await crearBase();
  const f = await formularioExpress(sql);
  const correos = [];
  const r = await F.procesarEnvio(sql, envio(f.clave, datosExpress), { enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.numero_os, JSON.stringify(r));
  const { rows: [t] } = await sql.query('SELECT t.*, o.numero_os, o.retiro_inmediato, o.motivo_ingreso, o.servicio_codigo FROM tickets t JOIN tk_ordenes_servicio o ON o.ticket_id = t.id');
  assert.equal(t.tipo, 'servicio_tecnico');
  assert.equal(t.retiro_inmediato, true);
  assert.equal(t.numero_os, r.numero_os);
  assert.equal(t.servicio_codigo, 'SER013');
  assert.equal(t.asunto, `Orden de Servicio N°${r.numero_os} — Express: Cambio de Pantalla`);
  assert.match(t.motivo_ingreso, /^Cambio de Pantalla — Pantalla trizada/);
  const { rows: [resp] } = await sql.query('SELECT terminos, ticket_id FROM fm_respuestas');
  assert.match(resp.terminos, /GARANTÍA: 6 meses/);
  assert.equal(resp.ticket_id, t.id);
  assert.equal(correos.length, 1);
  assert.equal(correos[0].para, 'ana@ejemplo.cl');
  assert.equal(correos[0].asunto, `Orden de Servicio N°${r.numero_os} — IndexStore [#${t.numero}]`);
  for (const parte of [LARGA, 'GARANTÍA: 6 meses', 'Cambio de Pantalla']) assert.ok(correos[0].texto.includes(parte), parte);
  assert.ok(!correos[0].html.includes('enlace.ejemplo'), 'los comentarios van sin enlaces');
});

test('orden express: el aviso al equipo trae el N° de orden y la constancia recortada', async () => {
  const { sql } = await crearBase();
  const f = await formularioExpress(sql);
  assert.ok((await F.guardarFormulario(sql, { id: f.id, config: { avisar_a: 'Uno@ejemplo.cl, dos@ejemplo.cl' } })).ok);
  const correos = [];
  const r = await F.procesarEnvio(sql, envio(f.clave, { ...datosExpress, email: '' }), { enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; } });
  assert.deepEqual(correos.map((c) => c.para), ['uno@ejemplo.cl', 'dos@ejemplo.cl']);
  assert.equal(correos[0].asunto, `Nuevo ingreso express: Orden de Servicio N°${r.numero_os}`);
  assert.match(correos[0].texto, new RegExp(`Orden de Servicio N°${r.numero_os} \\(ticket #\\d+\\)`));
  assert.ok(!correos[0].texto.includes(LARGA) && correos[0].texto.includes(LARGA.slice(0, 60)));
});

test('orden express sin correo del cliente: la orden se crea y no se envía nada', async () => {
  const { sql } = await crearBase();
  const f = await formularioExpress(sql);
  const correos = [];
  const r = await F.procesarEnvio(sql, envio(f.clave, { ...datosExpress, email: '' }), { enviarCorreo: async (c) => { correos.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.numero_os);
  assert.equal(correos.length, 0);
});
