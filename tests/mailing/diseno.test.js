// Pruebas del panel de diseño de campañas con IA: bloques validados (la IA nunca escribe HTML), enlaces seguros, cifras sin respaldo, llamada a Gemini y guardado.
// Gemini se simula con un fetch falso. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, crearLista } from './_pg.js';
import { WHATSAPP_MAILING } from '../../lib/mailing/plantillas-indexstore.js';
import { validarBloques, urlSegura, urlWhatsapp, revisarDatos, renderizar, textoDeBloques, MAX_BLOQUES } from '../../lib/mailing/bloques.js';
import { generarCorreo, normalizarSalida, HERRAMIENTA_CORREO, reestructurarCorreo, limpiarHtmlParaIA, HERRAMIENTA_REESTRUCTURAR, MAX_HTML_IA } from '../../lib/mailing/ia.js';
import { despachar } from '../../lib/mailing/admin.js';

const llamarAdmin = (sql, recurso, body, extra = {}) => despachar(recurso, { metodo: 'POST', body, sql, ...extra });

const SALIDA_IA = {
  asuntos: ['Cargadores Dell originales, con garantía', 'Tu cargador Dell, hoy en IndexStore', 'Cargadores Dell: encuentra el tuyo'],
  preheader: 'Busca tu modelo y te confirmamos el cargador compatible.',
  bloques: [
    { tipo: 'titulo', texto: '¿Tu cargador ya no carga?' },
    { tipo: 'parrafo', texto: 'Hola, un cargador gastado puede dañar la batería de tu notebook.' },
    { tipo: 'destacado', etiqueta: 'DESTACADO', titulo: 'Cargador Dell 65W original', texto: 'Probado y con garantía.', precio: '$29.990', cta_texto: 'Ver cargador', cta_url: 'https://indexstore.cl/cargadores' },
    { tipo: 'tarjetas', titulo: 'Más pedidos', items: [{ nombre: 'Cargador Dell 90W', detalle: 'Punta azul', precio: '$99.990', cta_texto: 'Ver', cta_url: 'https://evil.example.com/x' }] },
    { tipo: 'whatsapp', titulo: '¿No sabes cuál es?', texto: 'Mándanos una foto de la etiqueta.' },
    { tipo: 'cierre' },
  ],
};

function fetchGemini(respuestas, registro = []) {
  const cola = [...respuestas];
  return async (url, init) => {
    registro.push({ url: String(url), cuerpo: JSON.parse(init.body), clave: init.headers['x-goog-api-key'] });
    const r = cola.length > 1 ? cola.shift() : cola[0];
    if (r.estado) return new Response(JSON.stringify({ error: { message: r.mensaje || 'error' } }), { status: r.estado });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [r.sinLlamada ? { text: 'hola' } : { functionCall: { name: 'generar_correo', args: r.args } }] } }] }), { status: 200 });
  };
}

test('bloques: solo tipos conocidos, recorta largos, agrega el cierre y limita la cantidad', () => {
  const r = validarBloques([{ tipo: 'script', texto: 'x' }, { tipo: 'parrafo', texto: 'a'.repeat(2000) }, { tipo: 'titulo', texto: '   ' }, null, { tipo: 'titulo', texto: 'Hola' }]);
  assert.deepEqual(r.bloques.map(b => b.tipo), ['parrafo', 'titulo', 'cierre']);
  assert.equal(r.bloques[0].texto.length, 700);
  assert.equal(r.descartados, 3);
  assert.equal(validarBloques(Array.from({ length: 50 }, () => ({ tipo: 'parrafo', texto: 'x' }))).bloques.length, MAX_BLOQUES + 1);
  assert.deepEqual(validarBloques('no es lista').bloques, [{ tipo: 'cierre' }]);
});

test('enlaces: solo https de dominios de la empresa o WhatsApp; lo demás vuelve al sitio', () => {
  assert.equal(urlSegura('https://indexstore.cl/cargadores'), 'https://indexstore.cl/cargadores');
  assert.equal(urlSegura('https://wa.me/56912345678?text=hola'), 'https://wa.me/56912345678?text=hola');
  assert.equal(urlSegura('{{unsubscribe_url}}'), '{{unsubscribe_url}}');
  assert.equal(urlSegura('https://www.google.com/maps/search/?api=1&query=La+Concepcion+81'), 'https://www.google.com/maps/search/?api=1&query=La+Concepcion+81');
  for (const mala of ['https://www.google.com/search?q=x', 'https://www.google.com.evil.com/maps/x', 'https://evil.com/maps/x', 'javascript:alert(1)', 'data:text/html,<script>', 'http://indexstore.cl/x', 'https://indexstore.cl.evil.com/x', 'https://evil.com', 'https://user:pass@indexstore.cl', '', null, 'no es url']) {
    assert.equal(urlSegura(mala), 'https://indexstore.cl/', String(mala));
  }
  const { bloques } = validarBloques([{ tipo: 'boton', texto: 'Ver', url: 'javascript:alert(1)' }, { tipo: 'whatsapp', titulo: 'x', texto: 'y', url: 'https://evil.com' }]);
  assert.equal(bloques[0].url, 'https://indexstore.cl/');
  assert.equal(bloques[1].url, WHATSAPP_MAILING);
});

test('WhatsApp del mailing: enlace permanente por defecto; uno específico escrito a propósito se respeta', () => {
  assert.equal(WHATSAPP_MAILING, 'https://wa.me/56993155114?utm_source=ERP&utm_medium=erp-mailing');
  for (const v of [undefined, '', 'https://wa.me/', 'https://wa.me', 'no es url']) assert.equal(urlWhatsapp(v), WHATSAPP_MAILING, String(v));
  assert.equal(urlWhatsapp('https://wa.me/56912345678?text=hola'), 'https://wa.me/56912345678?text=hola');
  assert.equal(urlWhatsapp('https://indexstore.cl/x'), WHATSAPP_MAILING, 'un enlace que no es de WhatsApp no sirve para este botón');
  const html = renderizar({ bloques: [{ tipo: 'whatsapp', titulo: 'Hola', texto: 'Escríbenos' }] });
  assert.ok(html.includes('https://wa.me/56993155114?utm_source=ERP&amp;utm_medium=erp-mailing'));
});

test('render: el HTML sale con el diseño de IndexStore y todo el texto escapado (la IA no puede inyectar HTML)', () => {
  const html = renderizar({ preheader: 'Pre <b>', bloques: [{ tipo: 'titulo', texto: '<script>alert(1)</script> Oferta' }, { tipo: 'parrafo', texto: 'Texto <img src=x onerror=alert(1)>' }, { tipo: 'cierre' }] });
  assert.ok(!/<script>alert/.test(html) && !/<img src=x/.test(html));
  assert.ok(html.includes('&lt;script&gt;') && html.includes('&lt;img src=x'));
  assert.ok(html.includes('{{unsubscribe_url}}') && html.includes('width="600"') && html.includes('#F3F4F6') && html.includes('IndexStore'));
});

test('cifras: marca precios, porcentajes y montos que no están en lo que la persona entregó', () => {
  const bloques = validarBloques(SALIDA_IA.bloques).bloques;
  const permitido = 'Cargador Dell 65W a $29.990. Garantía de 6 meses.';
  const alertas = revisarDatos(bloques, permitido);
  assert.equal(alertas.length, 1);
  assert.match(alertas[0], /«99990»/);
  assert.match(alertas[0], /Bloque 4 \(tarjetas\)/);
  assert.deepEqual(revisarDatos(bloques, permitido + ' El de 90W cuesta $99.990.'), []);
  assert.deepEqual(revisarDatos([{ tipo: 'parrafo', texto: 'Listo en 15 a 20 minutos, 12 meses de garantía.' }], ''), [], 'plazos y garantías sin signo de precio no se marcan');
  assert.equal(revisarDatos([{ tipo: 'parrafo', texto: 'Hasta 30% de descuento' }], 'sin descuentos').length, 1);
  assert.deepEqual(revisarDatos([{ tipo: 'parrafo', texto: 'Hasta 30 % de descuento' }], 'descuento del 30%'), []);
});

test('Gemini: pide la función generar_correo con las reglas y datos, y normaliza la respuesta', async () => {
  const registro = [];
  const r = await generarCorreo({ briefing: 'Promoción de cargadores Dell', datos: 'Cargador Dell 65W $29.990; Cargador Dell 90W $99.990' }, { env: { GEMINI_API_KEY: 'k-prueba' }, fetchFn: fetchGemini([{ args: SALIDA_IA }], registro) });
  assert.equal(registro.length, 1);
  assert.match(registro[0].url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-[\w.-]+:generateContent$/);
  assert.equal(registro[0].clave, 'k-prueba');
  const p = registro[0].cuerpo;
  assert.equal(p.tools[0].function_declarations[0].name, HERRAMIENTA_CORREO.name);
  assert.equal(p.tool_config.function_calling_config.mode, 'ANY');
  assert.match(p.system_instruction.parts[0].text, /Usa SOLO los datos que entrega la persona/);
  assert.match(p.system_instruction.parts[0].text, /Logo IndexStore centrado/, 'lleva la estructura real de los correos');
  assert.match(p.contents[0].parts[0].text, /Promoción de cargadores Dell/);
  assert.match(p.contents[0].parts[0].text, /\$29\.990/);

  assert.equal(r.asuntos.length, 3);
  assert.equal(r.bloques.at(-1).tipo, 'cierre');
  const destacado = r.bloques.find(b => b.tipo === 'destacado');
  assert.deepEqual(destacado.cta, { texto: 'Ver cargador', url: 'https://indexstore.cl/cargadores' });
  assert.equal(r.bloques.find(b => b.tipo === 'tarjetas').items[0].cta.url, 'https://indexstore.cl/', 'el enlace ajeno de la IA se reemplaza');
  assert.deepEqual(r.alertas, [], 'los dos precios venían en los datos');
});

test('Gemini: una cifra inventada queda en alertas; sin clave, error claro; respuestas inválidas no pasan', async () => {
  const r = await generarCorreo({ briefing: 'Cargadores', datos: 'Cargador Dell 65W $29.990' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_IA }]) });
  assert.equal(r.alertas.length, 1);
  assert.match(r.alertas[0], /99990/);

  await assert.rejects(generarCorreo({ briefing: 'x' }, { env: {} }), e => e.estado === 400 && /GEMINI_API_KEY/.test(e.message));
  await assert.rejects(generarCorreo({ briefing: 'x' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ sinLlamada: true }]) }), /no devolvió un correo/);
  await assert.rejects(generarCorreo({ briefing: 'x' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: { asuntos: ['a'], bloques: [{ tipo: 'raro', texto: 'x' }] } }]) }), /correo vacío/);
});

test('Gemini: con cupo agotado usa el modelo de respaldo; con otros errores no reintenta', async () => {
  const registro = [];
  const r = await generarCorreo({ briefing: 'x' }, { env: { GEMINI_API_KEY: 'k', GEMINI_MODEL_MAILING: 'modelo-a', GEMINI_MODEL_RESPALDO: 'modelo-b' }, fetchFn: fetchGemini([{ estado: 429, mensaje: 'cuota' }, { args: SALIDA_IA }], registro) });
  assert.equal(r.modelo, 'modelo-b');
  assert.deepEqual(registro.map(x => x.url.match(/models\/([\w.-]+):/)[1]), ['modelo-a', 'modelo-b']);
  const reg2 = [];
  await assert.rejects(generarCorreo({ briefing: 'x' }, { env: { GEMINI_API_KEY: 'k', GEMINI_MODEL_RESPALDO: 'modelo-b' }, fetchFn: fetchGemini([{ estado: 400, mensaje: 'clave inválida' }], reg2) }), /clave inválida/);
  assert.equal(reg2.length, 1);
  await assert.rejects(generarCorreo({ briefing: 'x' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ estado: 429, mensaje: 'cuota' }]) }), /sin cupo/);
});

test('normalizarSalida: botones planos, pasos y listas como texto', () => {
  const n = normalizarSalida({ asuntos: ['  A  ', ''], bloques: [{ tipo: 'pasos', titulo: 'Así', items: [{ texto: 'Uno' }, { nombre: 'Dos' }] }, { tipo: 'boton', texto: 'Ir', url: 'https://indexstore.cl' }] });
  assert.deepEqual(n.asuntos, ['A']);
  assert.deepEqual(n.bloques[0].items, ['Uno', 'Dos']);
});

test('panel: generar, ver, guardar como plantilla, volver a cargarla como base y crear campañas por lista', async () => {
  const { sql, cerrar } = await crearBase();
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'sembrar' });
  const generar = p => generarCorreo(p, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_IA }]) });

  // Sin objetivo no se llama a la IA.
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'generar' }, { generar })).status, 400);

  // Partiendo de una plantilla de IndexStore (replicar un correo anterior).
  const base = (await sql.query(`SELECT id FROM mk_templates WHERE name LIKE '%baterías%'`)).rows[0].id;
  const cargada = await llamarAdmin(sql, 'mk-diseno', { accion: 'cargar', template_id: base });
  assert.equal(cargada.status, 200);
  assert.ok(cargada.cuerpo.bloques.some(b => b.tipo === 'tarjetas'));

  const registro = [];
  const g = await llamarAdmin(sql, 'mk-diseno', { accion: 'generar', template_id: base, briefing: 'Cargadores Dell', datos: 'Cargador Dell 65W $29.990' }, { generar: p => generarCorreo(p, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_IA }], registro) }) });
  assert.equal(g.status, 200, JSON.stringify(g.cuerpo));
  assert.match(registro[0].cuerpo.contents[0].parts[0].text, /CORREO BASE/);
  assert.match(registro[0].cuerpo.contents[0].parts[0].text, /Baterías originales más pedidas/, 'la IA recibe el correo anterior como base');
  assert.ok(g.cuerpo.html.includes('Cargador Dell 65W original') && g.cuerpo.html.includes('Camila') === false);
  assert.ok(!/\{\{/.test(g.cuerpo.html));
  assert.equal(g.cuerpo.alertas.length, 1, 'el precio de 90W no está en los datos');

  // Ajuste pedido sobre el correo actual.
  const ajuste = await llamarAdmin(sql, 'mk-diseno', { accion: 'generar', bloques_actuales: g.cuerpo.bloques, instruccion: 'hazlo más corto' }, { generar: p => generarCorreo(p, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_IA }], registro) }) });
  assert.equal(ajuste.status, 200);
  assert.match(registro[1].cuerpo.contents[0].parts[0].text, /CORREO ACTUAL[\s\S]*CAMBIO PEDIDO:\nhazlo más corto/);

  // Errores de la IA llegan como mensaje, no como caída.
  const caida = await llamarAdmin(sql, 'mk-diseno', { accion: 'generar', briefing: 'x' }, { generar: async () => { throw new Error('Gemini sin cupo'); } });
  assert.deepEqual([caida.status, caida.cuerpo.error], [502, 'Gemini sin cupo']);
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'generar', briefing: 'x' }, { generar: async () => { throw Object.assign(new Error('Falta GEMINI_API_KEY'), { estado: 400 }); } })).status, 400);

  // Vista previa de ediciones manuales (sin IA) y guardado.
  const bloques = g.cuerpo.bloques.map(b => (b.tipo === 'titulo' ? { ...b, texto: 'Título editado a mano' } : b));
  const vista = await llamarAdmin(sql, 'mk-diseno', { accion: 'vista', bloques, preheader: 'Pre' });
  assert.ok(vista.cuerpo.html.includes('Título editado a mano'));
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'vista', bloques: [] })).status, 400);

  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'guardar', bloques, subject: '', name: 'x' })).status, 400, 'falta asunto');
  const guardada = await llamarAdmin(sql, 'mk-diseno', { accion: 'guardar', name: 'Cargadores Dell dic-2026', subject: SALIDA_IA.asuntos[0], preheader: SALIDA_IA.preheader, bloques });
  assert.equal(guardada.status, 200);
  const fila = (await sql.query('SELECT html, bloques, variables FROM mk_templates WHERE id = $1', [guardada.cuerpo.id])).rows[0];
  assert.ok(fila.html.includes('Título editado a mano') && fila.html.includes('{{unsubscribe_url}}'));
  assert.equal(fila.bloques.at(-1).tipo, 'cierre');
  assert.ok((await despachar('mk-panel', { sql })).cuerpo.plantillas.find(t => t.id === guardada.cuerpo.id).tiene_bloques);

  // Actualizar la misma plantilla y volver a cargarla como base.
  const upd = await llamarAdmin(sql, 'mk-diseno', { accion: 'guardar', template_id: guardada.cuerpo.id, name: 'Cargadores Dell dic-2026', subject: 'Otro asunto', bloques });
  assert.equal(upd.cuerpo.id, guardada.cuerpo.id);
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'cargar', template_id: guardada.cuerpo.id })).cuerpo.asuntos[0], 'Otro asunto');
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'cargar', template_id: '11111111-1111-4111-8111-111111111111' })).status, 404);

  // Una plantilla escrita como HTML no sirve de base.
  const html = (await llamarAdmin(sql, 'mk-plantillas', { accion: 'guardar', name: 'A mano', subject: 'x', html: '<p>hola</p>' })).cuerpo.id;
  assert.equal((await llamarAdmin(sql, 'mk-diseno', { accion: 'cargar', template_id: html })).status, 409);

  // El correo guardado se usa en campañas, una por cada lista elegida.
  const l1 = await crearLista(sql, 'Clientes RM', []), l2 = await crearLista(sql, 'Regiones', []);
  for (const l of [l1, l2]) {
    const c = await llamarAdmin(sql, 'mk-campanas', { accion: 'guardar', name: 'Cargadores Dell', template_id: guardada.cuerpo.id, subject: SALIDA_IA.asuntos[0], from_name: 'IndexStore', from_email: 'tienda@indexstore.cl', lists: [l], exclude_lists: [], rate_per_sec: 14 });
    assert.equal(c.status, 200);
  }
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM mk_campaigns WHERE template_id = $1`, [guardada.cuerpo.id])).rows[0].n, 2);
  await cerrar();
});

test('plantillas de IndexStore: ya cargadas sin bloques los reciben al volver a pulsar «Cargar»', async () => {
  const { sql, cerrar } = await crearBase();
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'sembrar' });
  await sql.query(`UPDATE mk_templates SET bloques = NULL`);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM mk_templates WHERE bloques IS NULL`)).rows[0].n, 4);
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'sembrar' });
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM mk_templates WHERE bloques IS NULL`)).rows[0].n, 0);
  // Una plantilla de IndexStore editada a mano (html distinto) conserva su HTML y no recibe bloques que no la representan.
  await sql.query(`UPDATE mk_templates SET bloques = NULL, html = html || '<!-- editada -->' WHERE name LIKE '%bisagras%'`);
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'sembrar' });
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM mk_templates WHERE bloques IS NULL`)).rows[0].n, 1);
  assert.ok(textoDeBloques([{ tipo: 'titulo', texto: 'ok' }]).includes('ok'));
  await cerrar();
});
