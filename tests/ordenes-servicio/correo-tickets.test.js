// Correo de los tickets: respuestas del cliente que se suman al ticket correcto (ERP, Zoho u orden de servicio) y respuestas del equipo desde cualquier tiquetera,
// con adjuntos. Postgres en memoria (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { asegurarTablaUsuarios } from '../../lib/db.js';
import * as T from '../../lib/tickets.js';
import * as C from '../../lib/tickets-correo.js';
import * as O from '../../lib/orden-servicio-ficha.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function crearBase() {
  const db = new PGlite();
  await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await db.exec(`CREATE TABLE IF NOT EXISTS perfiles (id SERIAL PRIMARY KEY, nombre TEXT)`).catch(() => {});
  await asegurarTablaUsuarios(sql).catch(async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS usuarios (id SERIAL PRIMARY KEY, email TEXT, nombre TEXT, rol TEXT DEFAULT 'usuario', activo BOOLEAN DEFAULT true)`);
  });
  await T.asegurarTablasTickets(sql);
  await T.guardarServicio(sql, { codigo: 'SER008', nombre: 'Diagnóstico para Notebook y PC', precio_clp: 15000 });
  return { db, sql };
}
const autor = { id: null, nombre: 'Prueba' };
const correo = (id, asunto, extra = {}) => ({ id, hilo: 'H-' + id, de: { nombre: 'Cliente', email: 'cliente@correo.cl' }, para: 'soporteti@indexpro.cl', asunto, texto: 'Hola, gracias.', fecha: new Date().toISOString(), ...extra });
const fichaWeb = () => ({
  t: 60000, web: '',
  ficha: { equipo: 'Lenovo IdeaPad 3', servicio: 'SER008', motivo_diagnostico: 'No enciende', estado_equipo: ['Equipo no enciende(*)'], firma: PNG.toString('base64'), acepta_terminos: true,
    como_nos_conocio: 'Otro', como_nos_conocio_otro: 'Un vecino', fecha_ingreso: '2026-12-02T15:31', nombre: 'María', apellido: 'Pérez', rut: '12.345.678-k', telefono: '9 7515 7420', email: 'maria@correo.cl', fecha_entrega: '2026-12-20' },
});

test('el correo de confirmación de la orden lleva el PDF, el N° del ticket y a dónde responder', async () => {
  const { sql } = await crearBase();
  const enviados = [];
  const r = await O.procesarOrdenServicio(sql, fichaWeb(), { enviarCorreo: async (c) => { enviados.push(c); return { enviado: true }; } });
  assert.ok(r.ok && r.numero_os, JSON.stringify(r));
  assert.equal(enviados.length, 1);
  const c = enviados[0];
  assert.match(c.asunto, new RegExp(`Orden de Servicio N°${r.numero_os} — IndexStore \\[#${r.numero}\\]`));
  assert.equal(c.responderA, 'soporteapp@indexstore.cl'); assert.equal(c.nombreRemitente, 'Servicio Técnico · IndexStore');
  assert.equal(c.adjuntos.length, 1); assert.equal(c.adjuntos[0].nombre, `Orden de Servicio N°${r.numero_os}.pdf`); assert.equal(c.adjuntos[0].tipo, 'application/pdf');
  assert.equal(Buffer.from(c.adjuntos[0].base64, 'base64').slice(0, 5).toString(), '%PDF-');
  assert.match(c.texto, /Adjuntamos tu orden en PDF/); assert.match(c.html, /responde este correo/);
  const { ticket: t } = { ticket: await T.leerTicket(sql, (await sql.query('SELECT id FROM tickets WHERE numero = $1', [r.numero])).rows[0].id) };
  assert.ok(t.eventos.some((e) => /orden en PDF adjunta/.test(e.contenido || '')));

  // un fallo de envío deja el motivo en la Historia
  const r2 = await O.procesarOrdenServicio(sql, { ...fichaWeb(), ficha: { ...fichaWeb().ficha, equipo: 'HP 15', email: 'otra@correo.cl', telefono: '9 1111 2222' } }, { enviarCorreo: async () => ({ enviado: false, motivo: 'Brevo API respondió 400' }) });
  const t2 = await T.leerTicket(sql, (await sql.query('SELECT id FROM tickets WHERE numero = $1', [r2.numero])).rows[0].id);
  assert.ok(t2.eventos.some((e) => /No se pudo enviar el correo de confirmación.*Brevo API respondió 400/.test(e.contenido || '')));
});

test('la respuesta del cliente se suma al ticket correcto (ERP, Zoho u orden de servicio) en cualquier tiquetera', async () => {
  const { db, sql } = await crearBase();
  const os = await O.procesarOrdenServicio(sql, fichaWeb());
  const { rows: [tkOs] } = await db.query('SELECT id, numero FROM tickets WHERE numero = $1', [os.numero]);
  // 1) por el [#N] del ERP (ticket de Servicio técnico)
  let r = await C.procesarCorreo(sql, correo('m1', `Re: Orden de Servicio N°${os.numero_os} — IndexStore [#${os.numero}]`));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  // 2) por el N° de orden de servicio, sin el [#N] (el cliente cambió el asunto o respondió un correo antiguo)
  r = await C.procesarCorreo(sql, correo('m2', `RV: Orden de Servicio N° ${os.numero_os}`, { hilo: 'H-otro' }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  // 3) por el hilo de Gmail (el hilo se anotó con la primera respuesta)
  r = await C.procesarCorreo(sql, correo('m3', 'Una pregunta cualquiera', { hilo: 'H-m1' }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero);
  assert.equal((await db.query('SELECT correo_hilo FROM tickets WHERE id = $1', [tkOs.id])).rows[0].correo_hilo, 'H-m1');

  // 4) respuesta a un correo enviado desde Zoho: "[## 26995 ##]" es el N° de Zoho, no el del ERP
  const z = await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto: 'Mantenimiento laptop', cliente: { nombre: 'Víctor', email: 'vgreene@mvs.cl' } }, autor);
  await db.query('UPDATE tickets SET zoho_numero = 26995, zoho_ticket_id = $2 WHERE id = $1', [z.ticket.id, 'z-26995']);
  const antes = (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
  r = await C.procesarCorreo(sql, correo('m4', '[## 26995 ##] Mantenimiento laptop', { de: { nombre: 'Víctor', email: 'vgreene@mvs.cl' } }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, z.ticket.numero);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n, antes, 'no crea un ticket nuevo');
  // el N° del ERP tiene prioridad si vienen los dos
  r = await C.procesarCorreo(sql, correo('m5', `Re: [## 26995 ##] algo [#${tkOs.numero}]`));
  assert.equal(r.numero, tkOs.numero);
  // sin ninguna referencia sigue creando un ticket de Soporte TI
  r = await C.procesarCorreo(sql, correo('m6', 'Consulta nueva sin número', { hilo: 'H-nuevo' }));
  assert.equal(r.accion, 'creado');
  // buzón soporteapp@ (las demás tiqueteras): suma las respuestas a su ticket, pero un correo que no es respuesta de nada NO crea un ticket de Soporte TI
  const n0 = (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
  r = await C.procesarCorreo(sql, correo('m7', 'Hola, quiero cotizar algo', { buzon: 'soporteapp', hilo: 'H-libre' }));
  assert.equal(r.accion, 'ignorado'); assert.equal((await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n, n0);
  assert.equal((await db.query(`SELECT resultado FROM tk_correos WHERE mensaje_id = 'm7'`)).rows[0].resultado, 'sin_ticket');
  r = await C.procesarCorreo(sql, correo('m8', `Re: Orden de Servicio N°${os.numero_os} — IndexStore [#${os.numero}]`, { buzon: 'soporteapp' }));
  assert.equal(r.accion, 'agregado'); assert.equal(r.numero, os.numero); assert.equal(r.aviso.tiquetera, 'Servicio técnico');
  assert.deepEqual(C.referenciasDeAsunto('Re: [## 26995 ##] Orden de Servicio N°3172 [#26791] #12345'), { erp: 26791, zoho: 26995, os: 3172, suelto: 12345 });
});

test('Soporte TI responde por la cola de soporteti@; las demás tiqueteras envían directo desde soporteapp@ con el PDF', async () => {
  const { db, sql } = await crearBase();
  const os = await O.procesarOrdenServicio(sql, fichaWeb());
  const { rows: [tk] } = await db.query('SELECT id, numero FROM tickets WHERE numero = $1', [os.numero]);
  const t = await T.leerTicket(sql, tk.id);
  const pdf = t.adjuntos.find((a) => a.mime === 'application/pdf');
  assert.ok(pdf);

  // adjunto de otro ticket o inexistente: rechazado, y no se envía ni se guarda nada
  const otro = await T.crearTicket(sql, { tipo: 'lead', cliente: { nombre: 'Eva', email: 'eva@correo.cl' }, asunto: 'Consulta' }, autor);
  const llamadas = [];
  const enviar = async (c) => { llamadas.push(c); return { enviado: true }; };
  let r = await T.encolarRespuesta(sql, otro.ticket.id, { texto: 'Hola', adjuntos: [pdf.id] }, autor, { enviar });
  assert.match(r.error, /ya no está/); assert.equal(llamadas.length, 0);

  // Servicio técnico: sale al tiro desde soporteapp@indexstore.cl, con Reply-To a esa dirección, el PDF y el [#N] en el asunto
  r = await T.encolarRespuesta(sql, tk.id, { texto: 'Tu equipo ya fue diagnosticado.', adjuntos: [pdf.id] }, { id: null, nombre: 'Luiggi' }, { enviar });
  assert.ok(r.ok && r.enviado, JSON.stringify(r));
  assert.equal(llamadas.length, 1);
  const c = llamadas[0];
  assert.equal(c.para, 'maria@correo.cl'); assert.equal(c.responderA, 'soporteapp@indexstore.cl'); assert.equal(c.nombreRemitente, 'Servicio Técnico · IndexStore');
  assert.match(c.asunto, new RegExp(`^Re: Orden de Servicio N°${os.numero_os} \\[#${os.numero}\\]$`)); assert.match(c.texto, /Servicio Técnico · IndexStore/);
  assert.equal(c.adjuntos.length, 1); assert.equal(c.adjuntos[0].nombre, pdf.nombre); assert.equal(Buffer.from(c.adjuntos[0].base64, 'base64').slice(0, 5).toString(), '%PDF-');
  const { rows: [s] } = await db.query('SELECT estado, enviado_en FROM tk_salida WHERE id = $1', [r.salidaId]);
  assert.equal(s.estado, 'enviado'); assert.ok(s.enviado_en);
  const t2 = await T.leerTicket(sql, tk.id);
  assert.ok(t2.eventos.some((e) => /Correo enviado a maria@correo.cl/.test(e.contenido || '') && /\[Adjuntos: Orden de Servicio/.test(e.contenido)));
  assert.equal(t2.salidas[0].estado, 'enviado');
  // un lead también (misma dirección)
  const l = await T.encolarRespuesta(sql, otro.ticket.id, { texto: 'Hola Eva' }, autor, { enviar });
  assert.ok(l.ok); assert.equal(llamadas[1].responderA, 'soporteapp@indexstore.cl'); assert.equal(llamadas[1].cc, undefined);

  // "Con copia" también en estas tiqueteras: va en el envío, queda anotada y se propone la próxima vez
  const conCopia = await T.encolarRespuesta(sql, otro.ticket.id, { texto: 'Te copio', cc: 'jefa@empresa.cl, eva@correo.cl, soporteapp@indexstore.cl' }, autor, { enviar });
  assert.ok(conCopia.ok, JSON.stringify(conCopia));
  assert.deepEqual(llamadas[2].cc, ['jefa@empresa.cl']); // ni quien va en "Para" ni los buzones propios
  const tl = await T.leerTicket(sql, otro.ticket.id);
  assert.equal(tl.correo_cc, 'jefa@empresa.cl');
  assert.ok(tl.eventos.some((e) => /\(con copia a jefa@empresa\.cl\)/.test(e.contenido || '')));
  llamadas.length = 2;

  // si el servidor de correo falla: error claro y no queda registrado como enviado
  const antes = (await db.query('SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1', [tk.id])).rows[0].n;
  r = await T.encolarRespuesta(sql, tk.id, { texto: 'Otra' }, autor, { enviar: async () => ({ enviado: false, motivo: 'Brevo API respondió 401' }) });
  assert.equal(r.status, 502); assert.match(r.error, /No se pudo enviar el correo.*401/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_eventos WHERE ticket_id = $1', [tk.id])).rows[0].n, antes);

  // Soporte TI sigue por la cola: el script del buzón soporteti@ recibe el mensaje, con adjuntos, y las demás no aparecen ahí
  const ti = await T.crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto: 'Impresora', cliente: { nombre: 'Víctor', email: 'v@mvs.cl' } }, autor);
  await T.agregarAdjunto(sql, ti.ticket.id, { nombre: 'captura.png', mime: 'image/png', datos: PNG.toString('base64') }, autor);
  const capt = (await T.leerTicket(sql, ti.ticket.id)).adjuntos[0];
  const q = await T.encolarRespuesta(sql, ti.ticket.id, { texto: 'Revisamos y listo', adjuntos: [capt.id] }, { id: null, nombre: 'Luiggi' }, { enviar });
  assert.ok(q.ok && !q.enviado); assert.equal(llamadas.length, 2, 'Soporte TI no se envía desde el servidor');
  process.env.TICKETS_CORREO_KEY = 'clave-de-prueba';
  const res = { c: 200, status(x) { this.c = x; return this; }, json(o) { this.o = o; return this; } };
  await C.manejarTicketsCorreo({ method: 'POST', headers: { 'x-api-key': 'clave-de-prueba' }, body: { accion: 'salida_pendientes' } }, res, { getSql: async () => sql });
  assert.equal(res.o.mensajes.length, 1);
  const m = res.o.mensajes[0];
  assert.equal(m.id, q.salidaId); assert.equal(m.nombre_remitente, 'Soporte TI · IndexPro'); assert.equal(m.adjuntos[0].nombre, 'captura.png'); assert.ok(!('ticket_id' in m));
  assert.equal(T.direccionDeTipo('soporte_ti'), 'soporteti@indexpro.cl'); assert.equal(T.direccionDeTipo('servicio_tecnico'), 'soporteapp@indexstore.cl');
});

test('Con copia: se propone desde el correo del cliente, viaja al script del buzón y lo que se quita no vuelve', async () => {
  const { db, sql } = await crearBase();
  const r = await C.procesarCorreo(sql, correo('cc1', 'Plantilla nueva', {
    para: '"Soporte TI" <soporteti@indexpro.cl>', cc: '"Mesa, Soporte" <Soporte@empresa.cl>, luis@empresa.cl, soporteapp@indexstore.cl',
  }));
  assert.equal(r.accion, 'creado');
  const { rows: [tk] } = await db.query('SELECT id FROM tickets WHERE numero = $1', [r.numero]);
  let t = await T.leerTicket(sql, tk.id);
  assert.equal(t.correo_cc, 'cliente@correo.cl, soporte@empresa.cl, luis@empresa.cl'); // sin los buzones propios

  // un "responder" a secas no borra a los que estaban
  await C.procesarCorreo(sql, correo('cc2', `Re: Plantilla nueva [#${r.numero}]`));
  assert.equal((await T.leerTicket(sql, tk.id)).correo_cc, 'cliente@correo.cl, soporte@empresa.cl, luis@empresa.cl');

  const mal = await T.encolarRespuesta(sql, tk.id, { texto: 'Hola', cc: 'luis@empresa.cl, pedro' }, autor);
  assert.match(mal.error, /«pedro» no es un correo válido/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tk_salida WHERE NOT acuse')).rows[0].n, 0);

  // el destinatario, los buzones propios y los repetidos no van en copia
  const ok = await T.encolarRespuesta(sql, tk.id, { texto: 'Listo', cc: 'cliente@correo.cl; Luis <LUIS@empresa.cl>, luis@empresa.cl, soporteti@indexpro.cl' }, autor);
  assert.ok(ok.ok, JSON.stringify(ok));
  const { rows: [s] } = await db.query('SELECT para, cc, estado FROM tk_salida WHERE id = $1', [ok.salidaId]);
  assert.deepEqual([s.para, s.cc, s.estado], ['cliente@correo.cl', 'luis@empresa.cl', 'pendiente']);
  t = await T.leerTicket(sql, tk.id);
  assert.ok(t.eventos.some((e) => /Correo enviado a cliente@correo\.cl \(con copia a luis@empresa\.cl\)/.test(e.contenido || '')));
  assert.equal(t.correo_cc, 'luis@empresa.cl'); // quien se quitó (soporte@) no vuelve a proponerse

  // el script del buzón recibe las copias
  let cuerpo;
  const res = { status() { return this; }, json(x) { cuerpo = x; return this; }, setHeader() {} };
  const clave = process.env.TICKETS_CORREO_KEY;
  process.env.TICKETS_CORREO_KEY = 'clave-de-prueba';
  try {
    await C.manejarTicketsCorreo({ method: 'POST', headers: { 'x-api-key': 'clave-de-prueba' }, body: { accion: 'salida_pendientes' }, query: {} }, res, { getSql: async () => sql });
  } finally { if (clave === undefined) delete process.env.TICKETS_CORREO_KEY; else process.env.TICKETS_CORREO_KEY = clave; }
  assert.equal(cuerpo.mensajes.find((m) => m.asunto.startsWith('Re:')).cc, 'luis@empresa.cl', JSON.stringify(cuerpo));
});

test('Acuse de recibo: solo al abrir un ticket nuevo de Soporte TI, sin bucles ni remitentes automáticos', async () => {
  const { db, sql } = await crearBase();
  const acuses = async () => (await db.query('SELECT para, asunto, cuerpo, estado FROM tk_salida WHERE acuse ORDER BY id')).rows;

  const r = await C.procesarCorreo(sql, correo('a1', 'No puedo imprimir'));
  assert.equal(r.accion, 'creado');
  let l = await acuses();
  assert.equal(l.length, 1);
  assert.equal(l[0].para, 'cliente@correo.cl');
  assert.equal(l[0].asunto, `Recibimos tu solicitud [#${r.numero}]: No puedo imprimir`);
  assert.match(l[0].cuerpo, new RegExp(`número #${r.numero}`));
  assert.equal(l[0].estado, 'pendiente');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tk_eventos WHERE tipo = 'contacto_cliente'`)).rows[0].n, 0, 'no cuenta como respuesta del equipo');

  // La respuesta del cliente al acuse vuelve al mismo ticket y no genera otro
  const resp = await C.procesarCorreo(sql, correo('a2', `Re: ${l[0].asunto}`, { hilo: 'otro' }));
  assert.equal(resp.numero, r.numero);
  assert.equal((await acuses()).length, 1);

  // Sin acuse: avisos automáticos, buzones propios, correos viejos y respuestas automáticas
  for (const [id, extra] of [
    ['n1', { de: { email: 'google-noreply@google.com' } }],
    ['n2', { de: { email: 'notificaciones@banco.cl' } }],
    ['n3', { de: { email: 'soporteti@indexpro.zohodesk.com' } }],
    ['n4', { fecha: new Date(Date.now() - 3 * 86400000).toISOString() }],
    ['n5', { auto: true }],
  ]) await C.procesarCorreo(sql, correo(id, `Aviso ${id}`, extra));
  assert.equal((await acuses()).length, 1);

  // Tope por dirección en 24 horas
  for (let i = 0; i < 5; i++) await C.procesarCorreo(sql, correo(`b${i}`, `Consulta ${i}`));
  assert.equal((await acuses()).length, C.MAX_ACUSES_POR_DIA);

  // El buzón de las demás tiqueteras nunca manda acuse
  await C.procesarCorreo(sql, correo('s1', 'Hola', { buzon: 'soporteapp', de: { email: 'otra@correo.cl' } }));
  assert.equal((await acuses()).length, C.MAX_ACUSES_POR_DIA);
});

test('un correo lleva hasta 30 archivos; la cola de soporteti@ reparte por peso y envía por partes las respuestas grandes', async () => {
  const { db, sql } = await crearBase();
  const nuevo = async (asunto, tipo = 'soporte_ti') => (await T.crearTicket(sql, { tipo, origen: 'correo', asunto, cliente: { nombre: 'Víctor', email: 'v@mvs.cl' } }, autor)).ticket.id;
  const subir = async (id, n, bytes) => {
    const ids = [];
    for (let i = 0; i < n; i++) ids.push((await T.agregarAdjunto(sql, id, { nombre: `foto ${i + 1}.jpg`, mime: 'image/jpeg', datos: Buffer.alloc(bytes, i + 1).toString('base64') }, autor)).adjuntoId);
    return ids;
  };

  const lead = await nuevo('Treinta fotos', 'lead');
  const muchos = await subir(lead, 31, 10);
  const enviados = [];
  const enviar = async (c) => { enviados.push(c); return { enviado: true }; };
  assert.match((await T.encolarRespuesta(sql, lead, { texto: 'Van', adjuntos: muchos }, autor, { enviar })).error, /Máximo 30 archivos/);
  const r = await T.encolarRespuesta(sql, lead, { texto: 'Van', adjuntos: muchos.slice(0, 30) }, autor, { enviar });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(enviados[0].adjuntos.length, 30);
  assert.equal(Buffer.from(enviados[0].adjuntos[29].base64, 'base64')[0], 30);

  // dos respuestas de 8 MB no caben juntas: salen en pasadas distintas
  for (const asunto of ['Pesado A', 'Pesado B']) {
    const id = await nuevo(asunto);
    const q = await T.encolarRespuesta(sql, id, { texto: asunto, adjuntos: await subir(id, 3, 2.7 * 1024 * 1024) }, autor);
    assert.ok(q.ok, JSON.stringify(q));
  }
  const clave = process.env.TICKETS_CORREO_KEY;
  process.env.TICKETS_CORREO_KEY = 'clave-de-prueba';
  const pedir = async () => {
    const trozos = [];
    const res = { statusCode: 0, status() { return this; }, json(x) { trozos.push(Buffer.from(JSON.stringify(x))); return this; }, setHeader() {}, write(x) { trozos.push(Buffer.from(x)); }, end() { this.porPartes = true; } };
    await C.manejarTicketsCorreo({ method: 'POST', headers: { 'x-api-key': 'clave-de-prueba' }, body: { accion: 'salida_pendientes' } }, res, { getSql: async () => sql });
    return { porPartes: !!res.porPartes, ...JSON.parse(Buffer.concat(trozos).toString()) };
  };
  try {
    const uno = await pedir();
    assert.equal(uno.mensajes.length, 1); assert.ok(uno.porPartes); assert.equal(uno.mensajes[0].adjuntos.length, 3);
    assert.equal(Buffer.from(uno.mensajes[0].adjuntos[2].base64, 'base64').length, Math.floor(2.7 * 1024 * 1024));
    const dos = await pedir();
    assert.equal(dos.mensajes.length, 1); assert.notEqual(dos.mensajes[0].id, uno.mensajes[0].id);
  } finally { if (clave === undefined) delete process.env.TICKETS_CORREO_KEY; else process.env.TICKETS_CORREO_KEY = clave; }
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tk_salida WHERE estado = 'enviando'`)).rows[0].n, 2);
});

test('una captura pegada dentro del correo llega al ticket y no se repite en las respuestas siguientes', async () => {
  const { sql } = await crearBase();
  const captura = { nombre: 'image.png', tipo: 'image/png', base64: PNG.toString('base64') };
  const enviar = (m) => C.manejarTicketsCorreo(
    { method: 'POST', headers: { 'x-api-key': 'clave' }, body: { mensajes: [m] } },
    { status() { return this; }, json(j) { this.cuerpo = j; return this; }, setHeader() {} },
    { getSql: async () => sql, notificar: async () => {} });
  process.env.TICKETS_CORREO_KEY = 'clave';
  await enviar(correo('m1', 'No enciende', { adjuntos: [captura] }));
  const { rows: [t] } = await sql.query('SELECT id, numero FROM tickets ORDER BY id DESC LIMIT 1');
  await enviar(correo('m2', `Re: No enciende [#${t.numero}]`, { hilo: 'H-m1', adjuntos: [captura, { nombre: 'nota.txt', tipo: 'text/plain', base64: Buffer.from('hola').toString('base64') }] }));
  const { rows } = await sql.query('SELECT nombre FROM tk_adjuntos WHERE ticket_id = $1 ORDER BY id', [t.id]);
  assert.deepEqual(rows.map((r) => r.nombre), ['image.png', 'nota.txt']);
});
