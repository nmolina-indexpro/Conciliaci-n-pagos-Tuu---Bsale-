// Mailing > Contactos de formularios: listas armadas con las respuestas de los formularios del ERP, con las consultas reales sobre Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaPerfiles, asegurarTablaUsuarios, asegurarTablasMailing } from '../../lib/db.js';
import * as F from '../../lib/formularios.js';
import * as C from '../../lib/mailing/formularios-contactos.js';
import { despachar } from '../../lib/mailing/admin.js';

async function crearBase() {
  const db = new PGlite({ extensions: { citext } });
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await asegurarTablaPerfiles(sql); await asegurarTablaUsuarios(sql);
  await asegurarTablasMailing(sql);
  await F.asegurarTablasFormularios(sql);
  return { db, sql };
}

const CAMPOS = [
  { id: 'nombre', etiqueta: 'Nombre de contacto', tipo: 'texto', requerido: true, mapa: 'nombre' },
  { id: 'empresa', etiqueta: 'Empresa', tipo: 'texto', requerido: false, mapa: 'empresa' },
  { id: 'email', etiqueta: 'Correo electrónico', tipo: 'email', requerido: false, mapa: 'email' },
  { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', requerido: true, mapa: 'telefono' },
  { id: 'intereses', etiqueta: 'Productos de interés', tipo: 'casillas', requerido: false, opciones: ['Pantallas de Notebook', 'Baterías Notebook / Macbook', 'Cargadores Notebook'] },
];

async function formulario(sql, nombre = 'Inscripción de técnicos') {
  const c = (await F.crearFormulario(sql, { nombre }, 'Admin')).formulario;
  assert.ok((await F.guardarFormulario(sql, { id: c.id, campos: CAMPOS, config: { destino: 'erp' } })).ok);
  await F.cambiarEstado(sql, c.id, 'activo');
  return c;
}
let n = 0;
async function responder(sql, clave, datos, { fuente = 'google', pagina = 'https://www.indexstore.cl/pages/venta-empresa' } = {}) {
  n++;
  const r = await F.procesarEnvio(sql, { clave, t: 5000, vid: 'v' + n, pagina, utm_source: fuente, dispositivo: 'escritorio', datos: { telefono: '+56 9 8765 4321', ...datos } });
  assert.ok(r.ok, r.error);
}
const contacto = async (sql, email) => (await sql.query(`SELECT * FROM mk_contacts WHERE email = $1`, [email])).rows[0];

test('armar lista: un contacto por correo, con nombre, empresa, etiquetas y consentimiento del formulario', async () => {
  const { sql } = await crearBase();
  const f = await formulario(sql);
  await responder(sql, f.clave, { nombre: 'Juan Pablo Pérez Soto', empresa: 'Servicio JP', email: 'Juan@Servicio.cl', intereses: ['Pantallas de Notebook'] });
  await responder(sql, f.clave, { nombre: 'Juan Pérez', email: 'juan@servicio.cl', intereses: ['Cargadores Notebook'] }); // mismo correo, otra respuesta
  await responder(sql, f.clave, { nombre: 'Ana Rojas', email: 'ana@tecnicos.cl' });
  await responder(sql, f.clave, { nombre: 'Sin Correo' });                                     // no dejó correo
  await responder(sql, f.clave, { nombre: 'Prueba Interna', email: 'prueba@indexstore.cl' });  // correo propio: se omite
  const r = await C.armarLista(sql, { clave: f.clave, nombre: 'Técnicos inscritos', reglas: {} });
  assert.ok(r.ok, r.error);
  assert.equal(r.cumplen, 5); assert.equal(r.correos_unicos, 2); assert.equal(r.sin_correo, 1); assert.equal(r.contactos_nuevos, 2); assert.equal(r.agregados_a_lista, 2); assert.equal(r.total_lista, 2);
  const j = await contacto(sql, 'juan@servicio.cl');
  assert.equal(j.first_name, 'Juan'); assert.equal(j.last_name, 'Pérez'); assert.equal(j.company_name, null, 'se conserva la respuesta más reciente (sin empresa)');
  assert.equal(j.source, 'form'); assert.equal(j.consent_source, 'formulario:' + f.clave); assert.equal(j.consent_at, null); assert.equal(j.status, 'subscribed');
  assert.ok(j.tags.includes('formulario') && j.tags.includes('formulario-' + f.clave));
  const a = j.attributes['form_' + f.clave.replace(/-/g, '_')];
  assert.equal(a.campos['Productos de interés'], 'Cargadores Notebook'); assert.match(a.pagina, /venta-empresa/); assert.ok(!('Correo electrónico' in a.campos), 'el correo no se repite en los datos');
  assert.equal(await contacto(sql, 'prueba@indexstore.cl'), undefined);
  const { rows: m } = await sql.query(`SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = $1::uuid`, [r.lista_id]);
  assert.equal(m[0].n, 2);
  // Queda vinculada a su formulario y reglas.
  const v = await C.formulariosParaMailing(sql);
  assert.equal(v.listas.length, 1); assert.equal(v.listas[0].lista, 'Técnicos inscritos'); assert.equal(v.listas[0].descripcion, 'todas las respuestas'); assert.equal(v.listas[0].resultado.total_lista, 2);
  const fo = v.formularios.find((x) => x.clave === f.clave);
  assert.equal(fo.respuestas, 5); assert.equal(fo.con_correo, 3); assert.equal(fo.correos_unicos, 2); assert.equal(fo.ya_en_mailing, 2);
  assert.ok(fo.campos.some((c) => c.id === 'intereses' && c.opciones.length === 3));
});

test('reglas por lo que contestaron, página, fuente y fechas; la vista previa cuenta sin guardar', async () => {
  const { sql } = await crearBase();
  const f = await formulario(sql);
  await responder(sql, f.clave, { nombre: 'Uno', email: 'uno@a.cl', intereses: ['Pantallas de Notebook', 'Cargadores Notebook'] }, { fuente: 'google', pagina: 'https://www.indexstore.cl/pages/venta-empresa' });
  await responder(sql, f.clave, { nombre: 'Dos', email: 'dos@a.cl', intereses: ['Baterías Notebook / Macbook'] }, { fuente: 'instagram', pagina: 'https://www.indexstore.cl/pages/formulario-inscripcion-para-servicios-tecnicos' });
  await responder(sql, f.clave, { nombre: 'Tres', email: 'tres@a.cl' }, { fuente: 'GOOGLE', pagina: 'https://www.indexstore.cl/pages/venta-empresa' });
  const prev = (reglas) => C.previsualizarLista(sql, { clave: f.clave, reglas });
  assert.equal((await prev({})).correos_unicos, 3);
  assert.equal((await prev({ campos: [{ id: 'intereses', op: 'igual', valor: 'pantallas de notebook' }] })).correos_unicos, 1, 'igual acepta cualquiera de las casillas marcadas');
  assert.equal((await prev({ campos: [{ id: 'intereses', op: 'contiene', valor: 'notebook' }] })).correos_unicos, 2);
  assert.equal((await prev({ campos: [{ id: 'intereses', op: 'no_vacio' }] })).correos_unicos, 2);
  assert.equal((await prev({ campos: [{ id: 'intereses', op: 'vacio' }] })).correos_unicos, 1);
  assert.equal((await prev({ fuente: 'google' })).correos_unicos, 2, 'la fuente no distingue mayúsculas');
  assert.equal((await prev({ pagina_contiene: 'formulario-inscripcion' })).correos_unicos, 1);
  assert.equal((await prev({ fuente: 'google', campos: [{ id: 'intereses', op: 'no_vacio' }] })).correos_unicos, 1, 'las condiciones se suman (todas deben cumplirse)');
  const hoy = F.hoyChile();
  assert.equal((await prev({ desde: hoy, hasta: hoy })).correos_unicos, 3);
  assert.equal((await prev({ desde: '2020-01-01', hasta: '2020-12-31' })).correos_unicos, 0);
  const p = await prev({ fuente: 'instagram' });
  assert.equal(p.descripcion, 'fuente instagram'); assert.equal(p.muestra[0].email, 'dos@a.cl'); assert.equal(p.nuevos, 1);
  // La vista previa no guarda nada.
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM mk_contacts')).rows[0].n, 0);
  // Validaciones.
  assert.match((await prev({ campos: [{ id: 'no-existe', op: 'igual', valor: 'x' }] })).error, /no existe/);
  assert.match((await prev({ campos: [{ id: 'intereses', op: 'raro', valor: 'x' }] })).error, /operador/);
  assert.match((await prev({ campos: [{ id: 'intereses', op: 'igual' }] })).error, /Falta el valor/);
  assert.match((await prev({ desde: '2026-12-31', hasta: '2026-01-01' })).error, /posterior/);
  assert.match((await prev({ desde: 'mañana' })).error, /no es válida/);
  assert.match((await prev({ campos: Array.from({ length: 6 }, () => ({ id: 'intereses', op: 'no_vacio' })) })).error, /Máximo/);
});

test('las bajas y los contactos existentes mandan: no se reactivan ni se pisan sus datos', async () => {
  const { sql } = await crearBase();
  const f = await formulario(sql);
  await sql.query(`INSERT INTO mk_contacts (email, first_name, source, status, unsubscribed_at) VALUES ('baja@a.cl', 'Original', 'zoho_import', 'unsubscribed', now())`);
  await sql.query(`INSERT INTO mk_contacts (email, first_name, company_name, source) VALUES ('existe@a.cl', 'Beatriz', 'Mi empresa', 'bsale')`);
  await sql.query(`INSERT INTO mk_suppressions (email, reason) VALUES ('suprimido@a.cl', 'complaint')`);
  await responder(sql, f.clave, { nombre: 'Nuevo Nombre', email: 'baja@a.cl' });
  await responder(sql, f.clave, { nombre: 'Otro Nombre', empresa: 'Otra', email: 'existe@a.cl' });
  await responder(sql, f.clave, { nombre: 'Supr', email: 'suprimido@a.cl' });
  await responder(sql, f.clave, { nombre: 'Limpio', email: 'limpio@a.cl' });
  const p = await C.previsualizarLista(sql, { clave: f.clave, reglas: {} });
  assert.equal(p.correos_unicos, 4); assert.equal(p.ya_en_mailing, 2); assert.equal(p.nuevos, 2); assert.equal(p.con_baja_o_rebote, 2);
  const r = await C.armarLista(sql, { clave: f.clave, nombre: 'Todos', reglas: {} });
  assert.ok(r.ok); assert.equal(r.contactos_nuevos, 2); assert.equal(r.contactos_existentes, 2); assert.equal(r.total_lista, 4); assert.equal(r.suscritos_lista, 2, 'solo 2 recibirían campañas');
  const b = await contacto(sql, 'baja@a.cl'); assert.equal(b.status, 'unsubscribed'); assert.equal(b.first_name, 'Original');
  const e = await contacto(sql, 'existe@a.cl'); assert.equal(e.first_name, 'Beatriz'); assert.equal(e.company_name, 'Mi empresa'); assert.equal(e.source, 'bsale'); assert.ok(e.tags.includes('formulario-' + f.clave));
  assert.equal((await contacto(sql, 'suprimido@a.cl')).status, 'complained');
});

test('actualizar suma a quienes responden después y no duplica; desvincular conserva la lista', async () => {
  const { sql } = await crearBase();
  const f = await formulario(sql);
  await responder(sql, f.clave, { nombre: 'Uno', email: 'uno@a.cl', intereses: ['Pantallas de Notebook'] });
  const r = await C.armarLista(sql, { clave: f.clave, nombre: 'Interesados en pantallas', reglas: { campos: [{ id: 'intereses', op: 'igual', valor: 'Pantallas de Notebook' }] } });
  assert.equal(r.total_lista, 1);
  await responder(sql, f.clave, { nombre: 'Dos', email: 'dos@a.cl', intereses: ['Pantallas de Notebook'] });
  await responder(sql, f.clave, { nombre: 'Tres', email: 'tres@a.cl', intereses: ['Cargadores Notebook'] }); // no cumple
  const a = await C.actualizarLista(sql, r.lista_id);
  assert.ok(a.ok); assert.equal(a.agregados_a_lista, 1); assert.equal(a.total_lista, 2); assert.equal(a.contactos_nuevos, 1);
  assert.equal((await C.actualizarLista(sql, r.lista_id)).agregados_a_lista, 0, 'una segunda vez no suma nada');
  // Cambiar las reglas de una lista ya vinculada (misma lista): suma, nunca saca a nadie.
  const c = await C.armarLista(sql, { clave: f.clave, lista_id: r.lista_id, reglas: { campos: [{ id: 'intereses', op: 'no_vacio' }] } });
  assert.ok(c.ok); assert.equal(c.total_lista, 3);
  // Errores.
  assert.match((await C.armarLista(sql, { clave: f.clave, nombre: 'Interesados en pantallas', reglas: {} })).error, /Ya existe una lista/);
  assert.match((await C.armarLista(sql, { clave: 'postventa', nombre: 'x', reglas: {} })).error, /postventa no sirve para campañas/);
  await sql.query(`INSERT INTO fm_formularios (clave, nombre, tipo, estado, detectado) VALUES ('zoho-pruebapostventa', 'PruebaPostVenta', 'externo', 'activo', true)`);
  assert.match((await C.armarLista(sql, { clave: 'zoho-pruebapostventa', nombre: 'x', reglas: {} })).error, /no guarda sus respuestas en el ERP/);
  assert.match((await C.armarLista(sql, { clave: 'no-existe', nombre: 'x', reglas: {} })).error, /no existe/);
  assert.match((await C.actualizarLista(sql, 'no-es-uuid')).error, /inválida/);
  const otro = (await F.crearFormulario(sql, { nombre: 'Otro formulario' }, 'A')).formulario;
  assert.match((await C.armarLista(sql, { clave: otro.clave, lista_id: r.lista_id, reglas: {} })).error, /otro formulario/);
  // Desvincular: la lista y sus contactos siguen.
  assert.ok((await C.desvincularLista(sql, r.lista_id)).ok);
  assert.equal((await C.formulariosParaMailing(sql)).listas.length, 0);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = $1::uuid', [r.lista_id])).rows[0].n, 3);
  assert.match((await C.actualizarLista(sql, r.lista_id)).error, /no está vinculada/);
});

test('recurso mk-formularios del Mailing: lectura y acciones', async () => {
  const { sql } = await crearBase();
  const f = await formulario(sql);
  await responder(sql, f.clave, { nombre: 'Uno Dos', email: 'uno@a.cl' });
  const g = await despachar('mk-formularios', { metodo: 'GET', sql });
  assert.equal(g.status, 200); assert.equal(g.cuerpo.formularios.find((x) => x.clave === f.clave).con_correo, 1);
  const prev = await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'previsualizar', clave: f.clave, reglas: {} } });
  assert.equal(prev.status, 200); assert.equal(prev.cuerpo.nuevos, 1);
  const arm = await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'armar', clave: f.clave, nombre: 'Lista de prueba', reglas: {} } });
  assert.equal(arm.status, 200); assert.equal(arm.cuerpo.total_lista, 1);
  assert.equal((await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'actualizar', lista_id: arm.cuerpo.lista_id } })).status, 200);
  assert.equal((await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'borrar-todo' } })).status, 400);
  assert.equal((await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'armar', clave: f.clave, nombre: 'x', reglas: { desde: 'xx' } } })).status, 400);
  assert.equal((await despachar('mk-formularios', { metodo: 'DELETE', sql })).status, 405);
  assert.equal((await despachar('mk-formularios', { metodo: 'POST', sql, body: { accion: 'desvincular', lista_id: arm.cuerpo.lista_id } })).status, 200);
});

// ---- Formularios de las landings (crean tickets de venta): sus «respuestas» son los leads de Tickets ----
import { procesarFormulario } from '../../lib/tickets-entrada.js';

async function lead(sql, formulario, datos, extra = {}) {
  n++;
  const r = await procesarFormulario(sql, { formulario, t: 9000, vid: 'l' + n, dispositivo: 'movil', pagina: 'https://www.indexstore.cl/pages/pantallas-notebook-chile?utm_source=google', utm_source: 'google', ...datos, ...extra });
  assert.ok(r.ok && !r.descartado, r.error);
}

test('landing de pantallas: los leads de Tickets pasan a ser contactos con producto, marca, empresa y página', async () => {
  const { sql } = await crearBase();
  await lead(sql, 'pantallas', { nombre: 'Camila Soto', email: 'Camila@Taller.cl', telefono: '+56 9 8922 8249', producto: 'HP 250 G10', marca: 'HP', empresa: 'Taller Soto', cantidad: '2', mensaje: 'Para dos equipos' });
  await lead(sql, 'pantallas', { nombre: 'Luis Vega', email: 'luis@correo.cl', producto: 'Lenovo E14' }, { utm_source: 'instagram', pagina: 'https://www.indexstore.cl/pages/pantallas-para-notebook' });
  await lead(sql, 'pantallas', { nombre: 'Solo Teléfono', telefono: '+56 9 1111 2222' });            // sin correo
  await lead(sql, 'cargadores', { nombre: 'Otra Landing', email: 'cargador@correo.cl', producto: 'Dell 65W' }); // otra landing: no entra a la de pantallas
  await lead(sql, 'pantallas', { nombre: 'Equipo', email: 'equipo@indexstore.cl' });                  // propio
  const v = await C.formulariosParaMailing(sql);
  const f = v.formularios.find((x) => x.clave === 'pantallas');
  assert.equal(f.via, 'landing'); assert.equal(f.respuestas, 4); assert.equal(f.con_correo, 2); assert.equal(f.correos_unicos, 2);
  assert.ok(!v.formularios.some((x) => x.clave === 'postventa'), 'postventa no se ofrece');
  assert.equal(v.formularios.find((x) => x.clave === 'cargadores').correos_unicos, 1);
  assert.ok(f.campos.some((c) => c.id === 'producto'));
  // Todos los que dejaron correo.
  const r = await C.armarLista(sql, { clave: 'pantallas', nombre: 'Landing de pantallas', reglas: {} });
  assert.ok(r.ok, r.error); assert.equal(r.correos_unicos, 2); assert.equal(r.sin_correo, 1); assert.equal(r.total_lista, 2);
  const c = await contacto(sql, 'camila@taller.cl');
  assert.equal(c.first_name, 'Camila'); assert.equal(c.last_name, 'Soto'); assert.equal(c.company_name, 'Taller Soto'); assert.equal(c.source, 'form'); assert.equal(c.consent_source, 'formulario:pantallas'); assert.ok(c.tags.includes('formulario-pantallas'));
  const a = c.attributes.form_pantallas;
  assert.equal(a.telefono, '+56989228249'); assert.equal(a.campos['Producto / modelo'], 'HP 250 G10'); assert.equal(a.campos.Marca, 'HP'); assert.equal(a.campos.Cantidad, '2'); assert.equal(a.campos.Mensaje, 'Para dos equipos');
  assert.match(a.pagina, /pantallas-notebook-chile/); assert.ok(!a.pagina.includes('utm_source'));
  assert.equal(await contacto(sql, 'cargador@correo.cl'), undefined);
  // Reglas: por lo que pidieron, la fuente y la página.
  const prev = (reglas) => C.previsualizarLista(sql, { clave: 'pantallas', reglas });
  assert.equal((await prev({ campos: [{ id: 'marca', op: 'igual', valor: 'hp' }] })).correos_unicos, 1);
  assert.equal((await prev({ campos: [{ id: 'producto', op: 'contiene', valor: 'lenovo' }] })).correos_unicos, 1);
  assert.equal((await prev({ campos: [{ id: 'empresa', op: 'no_vacio' }] })).correos_unicos, 1);
  assert.equal((await prev({ fuente: 'instagram' })).correos_unicos, 1);
  assert.equal((await prev({ pagina_contiene: 'pantallas-para-notebook' })).correos_unicos, 1);
  // Actualizar suma a quien llega después; las listas aparecen con el nombre del formulario y el criterio legible.
  await lead(sql, 'pantallas', { nombre: 'Nueva Persona', email: 'nueva@correo.cl', producto: 'Asus X515' });
  const act = await C.actualizarLista(sql, r.lista_id);
  assert.equal(act.agregados_a_lista, 1); assert.equal(act.total_lista, 3);
  const l = (await C.formulariosParaMailing(sql)).listas[0];
  assert.equal(l.formulario, 'Landing de pantallas'); assert.equal(l.descripcion, 'todas las respuestas');
  const l2 = await C.armarLista(sql, { clave: 'pantallas', nombre: 'Solo HP', reglas: { campos: [{ id: 'marca', op: 'igual', valor: 'HP' }] } });
  assert.equal(l2.total_lista, 1);
  assert.equal((await C.formulariosParaMailing(sql)).listas.find((x) => x.lista === 'Solo HP').descripcion, 'Marca = «HP»');
});

test('datosDeDescripcion lee las líneas de la solicitud original del ticket (y no se rompe con las antiguas)', () => {
  const d = C.datosDeDescripcion('— Solicitud —\nFormulario: Landing de pantallas\nProducto / modelo: HP 250 G10\nMarca: HP\nCantidad: 2\nEmpresa: Taller Soto\nMensaje:\nPara dos equipos\nentrega urgente\n\n— Contacto —\nNombre: Camila\n\n— Origen —\nPágina: https://x.cl');
  assert.deepEqual(d, { producto: 'HP 250 G10', marca: 'HP', cantidad: '2', empresa: 'Taller Soto', mensaje: 'Para dos equipos\nentrega urgente' });
  assert.deepEqual(C.datosDeDescripcion('Lenovo\nCantidad: 1\nEmpresa: indexpro ltda'), { cantidad: '1', empresa: 'indexpro ltda' }, 'formato antiguo: solo lo que tiene etiqueta');
  assert.deepEqual(C.datosDeDescripcion(null), {});
});
