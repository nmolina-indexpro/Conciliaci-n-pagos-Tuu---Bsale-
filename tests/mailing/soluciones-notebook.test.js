// Pruebas del diseño «Soluciones notebook» hecho con bloques (portada, cuadricula, banner, beneficios): validan, se dibujan igual que el HTML de referencia
// (docs/mailing/plantilla-soluciones-notebook.html), usan los colores de la marca y la IA puede reconstruirlo desde HTML. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validarBloques, renderizar, contenidoPerdido, TIPOS } from '../../lib/mailing/bloques.js';
import { PLANTILLA_SOLUCIONES_NOTEBOOK, armarCorreoIndexstore } from '../../lib/mailing/plantillas-indexstore.js';
import { normalizarSalida, restaurarCamposVisuales, bloquesQuitados, reestructurarCorreo, HERRAMIENTA_REESTRUCTURAR, HERRAMIENTA_CORREO } from '../../lib/mailing/ia.js';

const MARCA_AZUL = { colores: { titulo: '#0B2A4A', acento: '#1D6FD8', acentoClaro: '#EAF2FC', boton: '#1D6FD8', texto: '#1F2933', apagado: '#5B6673' } };
const REFERENCIA = readFileSync(new URL('../../docs/mailing/plantilla-soluciones-notebook.html', import.meta.url), 'utf8');

const decodificar = s => s.replace(/&rarr;/g, '→').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const cuerpo = html => { const a = html.indexOf('<!--/mk:cabecera-->'), b = html.indexOf('<!--mk:pie-->'); assert.ok(a > 0 && b > a, 'trae las zonas de cabecera y pie'); return html.slice(a, b); };
// Lo que ve y toca el cliente, en orden: enlaces, fotos (con su texto alternativo), textos y colores usados.
function huella(html) {
  const c = decodificar(cuerpo(html));
  const sinSlash = u => u.replace(/\/(?=$)/, '');
  return {
    enlaces: [...c.matchAll(/<a href="([^"]*)"/g)].map(m => sinSlash(m[1])),
    fotos: [...c.matchAll(/<img src="([^"]*)"[^>]*alt="([^"]*)"/g)].map(m => [m[1], m[2]]),
    textos: c.replace(/<[^>]+>/g, '|').split('|').map(x => x.trim()).filter(Boolean),
    colores: [...new Set([...c.matchAll(/#[0-9A-Fa-f]{6}/g)].map(m => m[0].toUpperCase()))].sort(),
  };
}

test('los cuatro bloques nuevos existen y se validan sin perder nada del diseño', () => {
  for (const t of ['portada', 'cuadricula', 'banner', 'beneficios']) assert.ok(TIPOS.includes(t), t);
  const { bloques, descartados } = validarBloques(PLANTILLA_SOLUCIONES_NOTEBOOK.bloques);
  assert.equal(descartados, 0);
  assert.deepEqual(bloques.slice(0, 4), PLANTILLA_SOLUCIONES_NOTEBOOK.bloques, 'validar no cambia ni quita campos del diseño');
  assert.equal(bloques[4].tipo, 'cierre', 'validarBloques agrega el cierre al final como siempre');
});

test('el diseño hecho con bloques se ve igual que el HTML de referencia (mismos enlaces, fotos, textos y colores)', () => {
  const nuevo = renderizar({ bloques: PLANTILLA_SOLUCIONES_NOTEBOOK.bloques.filter(b => b.tipo !== 'cierre'), preheader: PLANTILLA_SOLUCIONES_NOTEBOOK.preheader, marca: MARCA_AZUL });
  const a = huella(REFERENCIA), b = huella(nuevo.replace('Saludos,', 'Saludos,'));
  // El cierre «Saludos, Equipo» lo agrega validarBloques; la referencia no lo trae.
  b.textos = b.textos.filter(x => !/^Saludos,?$|^Equipo /.test(x));
  assert.deepEqual(b.enlaces, a.enlaces);
  assert.deepEqual(b.fotos, a.fotos);
  assert.deepEqual(b.textos, a.textos);
  assert.deepEqual(b.colores.filter(x => !['#111827'].includes(x)), a.colores.filter(x => !['#FFFFFF'].includes(x) || b.colores.includes(x)));
  assert.ok(nuevo.includes('width="262"') && nuevo.includes('width="600"') && nuevo.includes('width="33%"'), 'foto de la rejilla, foto grande y 3 columnas de beneficios');
});

test('los colores salen de la configuración de la marca', () => {
  const verde = armarCorreoIndexstore({ bloques: PLANTILLA_SOLUCIONES_NOTEBOOK.bloques }); // marca por defecto (verde)
  const azul = armarCorreoIndexstore({ bloques: PLANTILLA_SOLUCIONES_NOTEBOOK.bloques, marca: MARCA_AZUL });
  assert.ok(azul.includes('background:#1D6FD8;color:#FFFFFF') && azul.includes('background:#0B2A4A;border-radius:10px'), 'botón y banner con los colores de la marca');
  assert.ok(verde.includes('#0B6B47') && !verde.includes('#1D6FD8'));
  assert.ok(azul.includes('background:#1FA855'), 'el botón de WhatsApp del banner es verde');
});

test('el botón del banner usa el WhatsApp de la configuración; uno que no es WhatsApp mantiene el color del botón', () => {
  const marca = { ...MARCA_AZUL, enlaces: { whatsapp: 'https://wa.me/56911112222?utm_source=prueba' } };
  const html = armarCorreoIndexstore({ bloques: PLANTILLA_SOLUCIONES_NOTEBOOK.bloques, marca });
  assert.ok(html.includes('https://wa.me/56911112222?utm_source=prueba'.replace(/&/g, '&amp;')));
  const sitio = armarCorreoIndexstore({ bloques: [{ tipo: 'banner', titulo: 'Hola', cta: { texto: 'Ir al sitio', url: 'https://indexstore.cl/' } }], marca: MARCA_AZUL });
  assert.ok(!sitio.includes('#1FA855') && sitio.includes('background:#1D6FD8'));
});

test('validación: fotos y enlaces ajenos se descartan, la rejilla admite 8 y los beneficios 4', () => {
  const { bloques } = validarBloques([
    { tipo: 'portada', imagen: 'https://evil.com/x.jpg', url: 'https://evil.com', titulo: 'T', cta: { texto: 'Ir', url: 'javascript:alert(1)' } },
    { tipo: 'cuadricula', items: Array.from({ length: 10 }, (_, i) => ({ nombre: `N${i}`, imagen: 'https://cdn.shopify.com/a.jpg' })) },
    { tipo: 'beneficios', items: Array.from({ length: 6 }, (_, i) => ({ nombre: `B${i}` })) },
    { tipo: 'banner' }, { tipo: 'cuadricula', items: [{ detalle: 'sin nombre' }] },
  ]);
  assert.equal(bloques[0].imagen, undefined);
  assert.equal(bloques[0].url, 'https://indexstore.cl/'); assert.equal(bloques[0].cta.url, 'https://indexstore.cl/');
  assert.equal(bloques[1].items.length, 8); assert.equal(bloques[2].items.length, 4);
  assert.deepEqual(bloques.map(b => b.tipo), ['portada', 'cuadricula', 'beneficios', 'cierre'], 'banner vacío y rejilla sin nombres se descartan');
});

test('una rejilla con cantidad impar de tarjetas deja la última celda vacía y una portada sin foto ni botón no rompe', () => {
  const html = armarCorreoIndexstore({ bloques: [{ tipo: 'cuadricula', items: [{ nombre: 'A' }, { nombre: 'B' }, { nombre: 'C' }] }, { tipo: 'portada', titulo: 'Solo título' }] });
  assert.equal((html.match(/<td width="50%" valign="top"/g) || []).length, 3);
  assert.ok(html.includes('<td width="50%"></td>') && html.includes('Solo título'));
});

test('la IA conoce los bloques nuevos: los ofrece al reestructurar y conserva fotos, texto alternativo y flechas', async () => {
  const props = HERRAMIENTA_REESTRUCTURAR.parameters.properties.bloques.items.properties;
  assert.ok(props.imagen && props.alt && props.items.items.properties.alt && props.items.items.properties.imagen);
  assert.ok(HERRAMIENTA_REESTRUCTURAR.parameters.properties.bloques.items.properties.tipo.enum.includes('cuadricula'));
  assert.ok(HERRAMIENTA_CORREO.parameters.properties.bloques.items.properties.tipo.enum.includes('banner'));
  const registro = [];
  const salida = {
    asuntos: ['x'], preheader: '', bloques: [
      { tipo: 'portada', imagen: 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/Limpieza_Dell.webp?format=jpg&width=1200', alt: 'Técnico de IndexStore limpiando la placa de un notebook Dell abierto', url: 'https://www.indexstore.cl/', etiqueta: 'SOLUCIONES NOTEBOOK', titulo: 'Todo lo que tu notebook necesita, en un solo lugar', texto: 'Repuestos originales y servicio técnico propio en Providencia. Encuentra la pieza exacta para tu equipo o pide ayuda a un técnico.', cta_texto: 'Explorar soluciones →', cta_url: 'https://www.indexstore.cl/' },
      { tipo: 'cuadricula', items: [{ nombre: 'Pantallas', detalle: 'Cambio de pantalla con 24 meses de garantía.', imagen: 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/Pantalla.webp', alt: 'Cambio de pantalla de notebook', cta_texto: 'Ver pantallas →', cta_url: 'https://www.indexstore.cl/pages/pantallas-notebook-chile' }] },
      { tipo: 'banner', titulo: '¿No sabes qué repuesto necesitas?', texto: 'Cuéntanos la marca y el modelo.', cta_texto: 'Escribir por WhatsApp', cta_url: 'https://wa.me/56900000000' },
      { tipo: 'beneficios', items: [{ nombre: 'Garantía real', detalle: 'En repuestos y servicios' }] }] };
  const fetchFn = async (url, init) => { registro.push(JSON.parse(init.body)); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'generar_correo', args: salida } }] } }] }), { status: 200 }); };
  const r = await reestructurarCorreo({ html: REFERENCIA, asunto: 'Asunto', preheader: 'Pre' }, { env: { GEMINI_API_KEY: 'k' }, fetchFn });
  assert.match(registro[0].system_instruction.parts[0].text, /SOLUCIONES NOTEBOOK[\s\S]*portada[\s\S]*cuadricula[\s\S]*banner[\s\S]*beneficios/);
  assert.deepEqual(r.bloques.map(b => b.tipo), ['portada', 'cuadricula', 'banner', 'beneficios', 'cierre']);
  assert.equal(r.bloques[0].cta.texto, 'Explorar soluciones →');
  assert.equal(r.bloques[1].items[0].alt, 'Cambio de pantalla de notebook');
  assert.equal(r.alertas.length, 0, 'todas las cifras del HTML original están respaldadas');
  // El botón de WhatsApp del banner queda con el enlace permanente del mailing, como el bloque «whatsapp».
  assert.ok(normalizarSalida(salida).bloques[2].cta.url.startsWith('https://wa.me/56993155114'));
});

test('cuadricula: una tarjeta puede traer precio y precio anterior (tachado)', () => {
  const { bloques } = validarBloques([{ tipo: 'cuadricula', items: [{ nombre: 'Limpieza', precio: '$59.900', precioAntes: '$69.900', cta: { texto: 'Ver', url: 'https://www.indexstore.cl/x' } }, { nombre: 'Sin precio' }] }]);
  assert.equal(bloques[0].items[0].precio, '$59.900');
  const html = armarCorreoIndexstore({ bloques });
  assert.match(html, /line-through[^>]*>\$69\.900<\/span>\$59\.900/);
  assert.equal((html.match(/line-through/g) || []).length, 1, 'solo la tarjeta con precio anterior lo muestra');
});

test('normalizarSalida: un boton entregado como cta_texto/cta_url conserva su texto y enlace', () => {
  const s = normalizarSalida({ asuntos: ['x'], bloques: [{ tipo: 'boton', cta_texto: 'Ver reparación de bisagras · $55.000', cta_url: 'https://www.indexstore.cl/products/bisagras' }, { tipo: 'cierre' }] });
  const { bloques } = validarBloques(s.bloques);
  assert.equal(bloques[0].tipo, 'boton');
  assert.equal(bloques[0].texto, 'Ver reparación de bisagras · $55.000');
  assert.equal(bloques[0].url, 'https://www.indexstore.cl/products/bisagras');
});

test('ajustar un correo con IA: las fotos y los precios tachados vuelven desde el correo actual y se avisa de los bloques quitados', () => {
  const actual = validarBloques([
    { tipo: 'portada', imagen: 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/p.png', alt: 'Técnico', titulo: 'T', cta: { texto: 'Ver →', url: 'https://www.indexstore.cl/a' } },
    { tipo: 'cuadricula', items: [{ nombre: 'Avanzada', imagen: 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/a.jpg', precio: '$59.900', precioAntes: '$69.900', cta: { texto: 'Ver servicio →', url: 'https://www.indexstore.cl/products/a' } }] },
    { tipo: 'boton', texto: 'Bisagras', url: 'https://www.indexstore.cl/b' }, { tipo: 'cierre' }]).bloques;
  const nuevo = validarBloques(restaurarCamposVisuales(actual, [
    { tipo: 'portada', titulo: 'T2', cta: { texto: 'Ver →', url: 'https://www.indexstore.cl/a' } },
    { tipo: 'cuadricula', items: [{ nombre: 'Avanzada', precio: '$59.900', cta: { texto: 'Ver servicio →', url: 'https://www.indexstore.cl/products/a' } }] }, { tipo: 'cierre' }])).bloques;
  assert.match(nuevo[0].imagen, /p\.png$/); assert.equal(nuevo[0].alt, 'Técnico'); assert.equal(nuevo[0].titulo, 'T2');
  assert.match(nuevo[1].items[0].imagen, /a\.jpg$/); assert.equal(nuevo[1].items[0].precioAntes, '$69.900');
  const avisos = bloquesQuitados(actual, nuevo);
  assert.equal(avisos.length, 1); assert.match(avisos[0], /«boton»/);
});

test('contenidoPerdido: avisa de los textos del HTML original que no quedaron en los bloques', () => {
  const completos = [
    { tipo: 'portada', titulo: '¿Tu equipo se calienta en exceso?', texto: 'Hola, ¿notas que los ventiladores suenan muy fuerte?', cta: { texto: 'Ver nuestro servicio de limpieza →', url: 'https://www.indexstore.cl/' } },
    { tipo: 'titulo', texto: 'Elige la limpieza que necesita tu equipo' },
    { tipo: 'parrafo', texto: 'Si tu equipo tiene la bisagra suelta, también la reparamos.' },
    { tipo: 'boton', texto: 'Ver reparación de bisagras', url: 'https://www.indexstore.cl/' },
    { tipo: 'cierre' },
  ];
  const original = renderizar({ bloques: completos });
  assert.deepEqual(contenidoPerdido(original, completos), []);
  // Copia que perdió el título, el párrafo y el texto del botón
  const rota = [completos[0], { tipo: 'boton', texto: '', url: 'https://www.indexstore.cl/' }, { tipo: 'cierre' }];
  const perdidos = contenidoPerdido(original, rota);
  assert.ok(perdidos.some(x => /Elige la limpieza/.test(x)));
  assert.ok(perdidos.some(x => /bisagra suelta/.test(x)));
  assert.ok(perdidos.some(x => /Ver reparación de bisagras/.test(x)));
  assert.ok(!perdidos.some(x => /equipo se calienta/.test(x)));
});

test('«Cómo llegar» siempre lleva al mapa de la oficina (enlace corto de Google Maps)', () => {
  const MAPA = 'https://maps.app.goo.gl/nRMK1CyRYjwgDWMv9';
  const { bloques } = validarBloques([
    { tipo: 'portada', titulo: 'Visítanos', url: 'https://www.google.com/maps/search/?api=1&query=otro', cta: { texto: 'Cómo llegar →', url: 'https://www.google.com/maps/search/?api=1&query=otro' } },
    { tipo: 'banner', titulo: 'T', cta: { texto: 'Como llegar', url: 'https://indexstore.cl/' } },
    { tipo: 'boton', texto: 'Mapa', url: MAPA }, { tipo: 'cierre' }]);
  assert.equal(bloques[0].cta.url, MAPA); assert.equal(bloques[0].url, MAPA);
  assert.equal(bloques[1].cta.url, MAPA);
  assert.equal(bloques[2].url, MAPA, 'el enlace corto de Maps es válido');
  assert.equal(validarBloques([{ tipo: 'boton', texto: 'x', url: 'https://maps.app.goo.gl.evil.com/a' }]).bloques[0].url, 'https://indexstore.cl/');
});
