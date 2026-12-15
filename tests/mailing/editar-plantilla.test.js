// Pruebas de «Editar» una plantilla en el panel de diseño: abrirla con sus bloques, reestructurar una plantilla escrita como HTML (en una copia, sin tocar la original)
// y desvincular los bloques si el HTML se edita a mano. Gemini se simula con un fetch falso. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { HERRAMIENTA_CORREO, reestructurarCorreo, limpiarHtmlParaIA, HERRAMIENTA_REESTRUCTURAR, MAX_HTML_IA } from '../../lib/mailing/ia.js';
import { despachar } from '../../lib/mailing/admin.js';

const llamarAdmin = (sql, recurso, body, extra = {}) => despachar(recurso, { metodo: 'POST', body, sql, ...extra });

function fetchGemini(respuestas, registro = []) {
  const cola = [...respuestas];
  return async (url, init) => {
    registro.push({ url: String(url), cuerpo: JSON.parse(init.body) });
    const r = cola.length > 1 ? cola.shift() : cola[0];
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'generar_correo', args: r.args } }] } }] }), { status: 200 });
  };
}

const HTML_ANTIGUO = `<!DOCTYPE html><html><head><style>p{color:red}</style></head><body style="margin:0" class="x"><!-- comentario -->
  <table width="600" cellpadding="0"><tr><td style="padding:10px"><img src="data:image/png;base64,AAAA" width="10"><h1 style="font-size:22px">Tu notebook tiene arreglo</h1>
  <p>Reparamos bisagras por <b>$55.000</b> con 12 meses de garantía.</p><a href="https://indexstore.cl/products/bisagras">Ver servicio</a></td></tr></table><script>alert(1)</script></body></html>`;
const SALIDA_RESTRUCTURADA = { asuntos: ['lo que invente la IA'], preheader: 'pre IA', bloques: [
  { tipo: 'titulo', texto: 'Tu notebook tiene arreglo' },
  { tipo: 'destacado', titulo: 'Reparación de bisagras', texto: 'Reparamos bisagras por $55.000 con 12 meses de garantía.', precio: '$55.000', precio_antes: '$60.000', imagen: 'https://cdn.shopify.com/s/files/1/a/foto.jpg', cta_texto: 'Ver servicio', cta_url: 'https://indexstore.cl/products/bisagras' },
  { tipo: 'tarjetas', items: [{ nombre: 'Cambio de teclado', precio: '$99.999', imagen: 'https://evil.com/x.jpg' }] }] };

test('reestructurar: el HTML llega limpio (sin estilos, scripts ni imágenes incrustadas) y la IA lo convierte en bloques', async () => {
  const limpio = limpiarHtmlParaIA(HTML_ANTIGUO);
  assert.ok(!/style|<script|<!--|data:image|class=|width=/i.test(limpio), limpio);
  assert.ok(limpio.includes('Tu notebook tiene arreglo') && limpio.includes('$55.000') && limpio.includes('https://indexstore.cl/products/bisagras'));
  assert.ok(HERRAMIENTA_REESTRUCTURAR.parameters.properties.bloques.items.properties.imagen, 'la herramienta de reestructurar admite fotos');
  assert.equal(HERRAMIENTA_CORREO.parameters.properties.bloques.items.properties.imagen, undefined, 'la de generar NO: así la IA no inventa fotos');

  const registro = [];
  const r = await reestructurarCorreo({ html: HTML_ANTIGUO, asunto: 'Asunto original', preheader: 'Pre original' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_RESTRUCTURADA }], registro) });
  const enviado = registro[0].cuerpo;
  assert.match(enviado.system_instruction.parts[0].text, /Conserva TODOS los textos, precios/);
  assert.equal(enviado.tools[0].function_declarations[0].name, 'generar_correo');
  assert.match(enviado.contents[0].parts[0].text, /ASUNTO ORIGINAL: Asunto original[\s\S]*Tu notebook tiene arreglo/);
  assert.equal(enviado.generationConfig.temperature, 0.1, 'poca creatividad: es una conversión, no una redacción');
  assert.deepEqual(r.asuntos, ['Asunto original'], 'el asunto original manda, no el de la IA');
  assert.equal(r.preheader, 'Pre original');
  const destacado = r.bloques.find(b => b.tipo === 'destacado');
  assert.deepEqual([destacado.precio, destacado.precioAntes, destacado.imagen], ['$55.000', '$60.000', 'https://cdn.shopify.com/s/files/1/a/foto.jpg']);
  assert.equal(r.bloques.find(b => b.tipo === 'tarjetas').items[0].imagen, undefined, 'foto de otro dominio descartada');
  assert.equal(r.alertas.length, 2, 'precio anterior y precio de la tarjeta no estaban en el HTML original');
  assert.ok(r.alertas.some(a => a.includes('60000')) && r.alertas.some(a => a.includes('99999')));
});

test('reestructurar: sin clave, HTML vacío o enorme y respuesta vacía dan errores claros', async () => {
  await assert.rejects(reestructurarCorreo({ html: '<p>x</p>' }, { env: {} }), e => e.estado === 400 && /GEMINI_API_KEY/.test(e.message));
  await assert.rejects(reestructurarCorreo({ html: ' <style>p{}</style> ' }, { env: { GEMINI_API_KEY: 'k' } }), e => e.estado === 400 && /vacía/.test(e.message));
  await assert.rejects(reestructurarCorreo({ html: '<p>' + 'a'.repeat(MAX_HTML_IA + 10) + '</p>' }, { env: { GEMINI_API_KEY: 'k' } }), e => e.estado === 400 && /demasiado largo/.test(e.message));
  await assert.rejects(reestructurarCorreo({ html: '<p>hola</p>' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: { asuntos: [], bloques: [{ tipo: 'raro' }] } }]) }), /no pudo extraer/);
});

test('panel: «Editar» una plantilla con bloques la abre y actualiza la misma; una escrita como HTML se reestructura en una copia y la original no cambia; editar el HTML a mano desvincula los bloques', async () => {
  const { sql, cerrar } = await crearBase();
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'sembrar' });
  const reestructurar = p => reestructurarCorreo(p, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([{ args: SALIDA_RESTRUCTURADA }]) });
  const llamar = b => llamarAdmin(sql, 'mk-diseno', b, { reestructurar });

  // Con bloques: reestructurar no llama a la IA, devuelve los mismos bloques.
  const conBloques = (await sql.query(`SELECT id FROM mk_templates WHERE name LIKE '%baterías%'`)).rows[0].id;
  const yaTenia = await llamarAdmin(sql, 'mk-diseno', { accion: 'reestructurar', template_id: conBloques }, { reestructurar: async () => { throw new Error('no debía llamar a la IA'); } });
  assert.equal(yaTenia.status, 200);
  assert.equal(yaTenia.cuerpo.ya_tenia_bloques, true);

  // Escrita como HTML: se reestructura sin tocar la original.
  const html = (await llamarAdmin(sql, 'mk-plantillas', { accion: 'guardar', name: 'Antigua en HTML', subject: 'Asunto antiguo', preheader: 'Pre antiguo', html: HTML_ANTIGUO })).cuerpo.id;
  assert.equal((await llamar({ accion: 'cargar', template_id: html })).status, 409, 'cargar exige bloques');
  const r = await llamar({ accion: 'reestructurar', template_id: html });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.asuntos, ['Asunto antiguo']);
  assert.ok(r.cuerpo.html.includes('Tu notebook tiene arreglo') && r.cuerpo.html.includes('$55.000'));
  const original = (await sql.query('SELECT html, bloques FROM mk_templates WHERE id = $1', [html])).rows[0];
  assert.equal(original.html, HTML_ANTIGUO); assert.equal(original.bloques, null, 'la original no se modifica');
  const copia = await llamar({ accion: 'guardar', name: 'Antigua en HTML (visual)', subject: 'Asunto antiguo', preheader: 'Pre antiguo', bloques: r.cuerpo.bloques });
  assert.equal((await llamar({ accion: 'cargar', template_id: copia.cuerpo.id })).status, 200);

  // Errores de IA llegan como mensaje.
  const caida = await llamarAdmin(sql, 'mk-diseno', { accion: 'reestructurar', template_id: html }, { reestructurar: async () => { throw new Error('Gemini sin cupo'); } });
  assert.deepEqual([caida.status, caida.cuerpo.error], [502, 'Gemini sin cupo']);
  assert.equal((await llamar({ accion: 'reestructurar', template_id: 'no-uuid' })).status, 400);
  assert.equal((await llamar({ accion: 'reestructurar', template_id: '11111111-1111-4111-8111-111111111111' })).status, 404);

  // Actualizar desde el panel la plantilla con bloques conserva bloques; editar su HTML a mano los quita.
  const guardada = await llamar({ accion: 'guardar', template_id: conBloques, name: 'IndexStore · Producto: baterías originales', subject: 'Nuevo asunto', bloques: (await llamar({ accion: 'cargar', template_id: conBloques })).cuerpo.bloques });
  assert.equal(guardada.status, 200);
  assert.ok((await despachar('mk-panel', { sql })).cuerpo.plantillas.find(t => t.id === conBloques).tiene_bloques);
  await llamarAdmin(sql, 'mk-plantillas', { accion: 'guardar', id: conBloques, name: 'IndexStore · Producto: baterías originales', subject: 'Nuevo asunto', html: '<p>editado a mano {{first_name|x}}</p>' });
  assert.equal((await despachar('mk-panel', { sql })).cuerpo.plantillas.find(t => t.id === conBloques).tiene_bloques, false);
  assert.equal((await llamar({ accion: 'cargar', template_id: conBloques })).status, 409);
  await cerrar();
});

test('reestructurar: si la IA deja fuera un título o un botón, se le pide el correo completo una vez más y se queda con el mejor intento', async () => {
  const html = '<html><body><h1>Elige la limpieza que necesita tu equipo</h1><p>Hola, tu equipo se calienta por el polvo acumulado.</p><a href="https://indexstore.cl/x">Ver reparación de bisagras</a></body></html>';
  const incompleto = { args: { asuntos: ['a'], bloques: [{ tipo: 'parrafo', texto: 'Hola, tu equipo se calienta por el polvo acumulado.' }, { tipo: 'cierre' }] } };
  const completo = { args: { asuntos: ['a'], bloques: [{ tipo: 'titulo', texto: 'Elige la limpieza que necesita tu equipo' }, { tipo: 'parrafo', texto: 'Hola, tu equipo se calienta por el polvo acumulado.' }, { tipo: 'boton', cta_texto: 'Ver reparación de bisagras', cta_url: 'https://indexstore.cl/x' }, { tipo: 'cierre' }] } };
  const registro = [];
  const r = await reestructurarCorreo({ html, asunto: 'A', preheader: '' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGemini([incompleto, completo], registro) });
  assert.equal(registro.length, 2, 'un solo reintento');
  assert.match(registro[1].cuerpo.contents[0].parts[0].text, /DEJÓ FUERA ESTOS TEXTOS[\s\S]*Elige la limpieza/);
  assert.deepEqual(r.bloques.map(b => b.tipo), ['titulo', 'parrafo', 'boton', 'cierre']);
  assert.equal(r.bloques[2].texto, 'Ver reparación de bisagras');
  // Si el segundo intento falla, se devuelve el primero
  const falla = async (url, init) => { const reg = registro.length; registro.push(1); if (reg === 2) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'generar_correo', args: incompleto.args } }] } }] }), { status: 200 }); return new Response('boom', { status: 400 }); };
  const r2 = await reestructurarCorreo({ html, asunto: 'A', preheader: '' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn: falla });
  assert.deepEqual(r2.bloques.map(b => b.tipo), ['parrafo', 'cierre']);
});
