// Pruebas de la lectura de productos desde los enlaces de la tienda: seguridad de los enlaces, ficha (precio, precio anterior, foto), y que el correo
// quede con los datos reales aunque la IA se equivoque. La tienda y Gemini se simulan con un fetch falso. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from './_pg.js';
import { handleDeUrl, handlesEnTexto, precioCLP, imagenCuadrada, fichaDeProducto, leerProductos, enriquecerBloques, fichasParaIA, handlesDeBloques, MAX_PRODUCTOS } from '../../lib/mailing/productos.js';
import { validarBloques, imagenSegura, renderizar } from '../../lib/mailing/bloques.js';
import { generarCorreo } from '../../lib/mailing/ia.js';
import { despachar } from '../../lib/mailing/admin.js';

const FOTO = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/SER020_LIMPIEZA.jpg?v=1769000000';
const JSON_LIMPIEZA = { product: { title: 'Limpieza Interna Avanzada para Notebook Alta Gama', handle: 'limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', product_type: 'SERVICIO TECNICO',
  body_html: '<p>¿Tu equipo se <b>calienta</b> en exceso?&nbsp;Los computadores de alta gama requieren mantención.</p><script>x()</script>', variants: [{ price: '59900', compare_at_price: '69900', title: 'Default Title' }], images: [{ src: FOTO, width: 1080, height: 1080 }] } };
const JSON_MANTENCION = { product: { title: 'Mantención Preventiva', handle: 'mantencion', body_html: 'Revisión completa.', variants: [{ price: '25000.00', compare_at_price: null }, { price: '39000.00', compare_at_price: null }], images: [] } };

function tienda(mapa, registro = []) {
  return async url => {
    registro.push(String(url));
    const m = String(url).match(/\/products\/([^/]+)\.json$/);
    const r = mapa[m?.[1]];
    if (r instanceof Error) throw r;
    if (!r) return new Response('Not Found', { status: 404 });
    if (typeof r === 'number') return new Response('err', { status: r });
    return new Response(typeof r === 'string' ? r : JSON.stringify(r), { status: 200 });
  };
}
const PRODUCTOS = { 'limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc': JSON_LIMPIEZA, mantencion: JSON_MANTENCION };

test('enlaces: solo productos de indexstore.cl; nada de otros dominios ni rutas', () => {
  const h = 'limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc';
  for (const buena of [`https://www.indexstore.cl/products/${h}`, `https://indexstore.cl/products/${h}/`, `http://indexstore.cl/products/${h}?variant=123&utm_source=x`, `https://www.indexstore.cl/collections/notebooks/products/${h}`, `https://INDEXSTORE.CL/Products/${h.toUpperCase()}`]) {
    assert.equal(handleDeUrl(buena), h, buena);
  }
  for (const mala of ['https://evil.com/products/x', 'https://indexstore.cl.evil.com/products/x', 'https://evil.com/?u=https://indexstore.cl/products/x', 'https://user:pw@indexstore.cl/products/x', 'https://indexstore.cl:8443/products/x',
    'https://indexstore.cl/pages/contacto', 'https://indexstore.cl/products/', 'https://indexstore.cl/products/a/b', 'https://indexstore.cl/products/%2e%2e%2fadmin', 'ftp://indexstore.cl/products/x', 'javascript:alert(1)', '', null, 'no es url', 'https://indexstore.cl/products/a b']) {
    assert.equal(handleDeUrl(mala), null, String(mala));
  }
});

test('texto libre: encuentra los enlaces de productos, sin repetir y con tope', () => {
  const texto = `ULR de los servicios:\n\nhttps://www.indexstore.cl/products/limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc.\nhttps://indexstore.cl/products/mantencion, y también https://indexstore.cl/products/mantencion y https://otro.com/products/z (https://indexstore.cl/products/teclado)`;
  assert.deepEqual(handlesEnTexto(texto), ['limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', 'mantencion', 'teclado']);
  const muchos = Array.from({ length: 20 }, (_, i) => `https://indexstore.cl/products/p${i}`).join(' ');
  assert.equal(handlesEnTexto(muchos).length, MAX_PRODUCTOS);
  assert.deepEqual(handlesEnTexto('sin enlaces'), []);
});

test('formatos: precio en pesos chilenos y foto cuadrada solo del CDN de Shopify', () => {
  assert.equal(precioCLP('59900'), '$59.900'); assert.equal(precioCLP(1234567), '$1.234.567');
  const f = new URL(imagenCuadrada(FOTO));
  assert.deepEqual([f.hostname, f.searchParams.get('width'), f.searchParams.get('height'), f.searchParams.get('crop'), f.searchParams.get('v')], ['cdn.shopify.com', '240', '240', 'center', '1769000000']);
  for (const mala of ['https://evil.com/a.jpg', 'http://cdn.shopify.com/a.jpg', 'javascript:alert(1)', '', 'nada']) assert.equal(imagenCuadrada(mala), '', mala);
  assert.equal(imagenSegura('https://cdn.shopify.com/a.jpg'), 'https://cdn.shopify.com/a.jpg');
  assert.equal(imagenSegura('https://evil.com/a.jpg'), ''); assert.equal(imagenSegura('data:image/png;base64,AAAA'), ''); assert.equal(imagenSegura('http://cdn.shopify.com/a.jpg'), '');
});

test('ficha: título, precio, precio anterior, descripción limpia y foto; «Desde» si las variantes cuestan distinto; sin datos mínimos no hay ficha', () => {
  const f = fichaDeProducto('limpieza', JSON_LIMPIEZA);
  assert.equal(f.titulo, 'Limpieza Interna Avanzada para Notebook Alta Gama');
  assert.equal(f.precio, '$59.900'); assert.equal(f.precioAntes, '$69.900');
  assert.equal(f.descripcion, '¿Tu equipo se calienta en exceso? Los computadores de alta gama requieren mantención.');
  assert.match(f.imagen, /^https:\/\/cdn\.shopify\.com\/.*width=240/); assert.equal(f.tieneFoto, true);
  const d = fichaDeProducto('mantencion', JSON_MANTENCION);
  assert.equal(d.precio, 'Desde $25.000'); assert.equal(d.precioAntes, ''); assert.equal(d.tieneFoto, false); assert.equal(d.imagen, '');
  for (const mala of [null, {}, { product: { title: 'x', variants: [] } }, { product: { title: 'x', variants: [{ price: '0' }] } }, { product: { variants: [{ price: '100' }] } }]) assert.equal(fichaDeProducto('x', mala), null);
});

test('lectura: pide el JSON de la tienda y reporta lo que no se pudo leer sin romper lo demás', async () => {
  const registro = [];
  const r = await leerProductos(['limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', 'mantencion', 'no-existe', 'roto', 'cae', 'sin-precio', 'mantencion', 'mal handle!'], {
    fetchFn: tienda({ ...PRODUCTOS, roto: 500, cae: new Error('red'), 'sin-precio': '{"product":{"title":"x","variants":[]}}' }, registro) });
  assert.deepEqual(r.productos.map(p => p.handle), ['limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', 'mantencion']);
  assert.deepEqual(r.errores.map(e => [e.handle, e.error]), [['no-existe', 'No existe en la tienda'], ['roto', 'La tienda respondió 500'], ['cae', 'No se pudo conectar con la tienda'], ['sin-precio', 'La tienda no devolvió título y precio']]);
  assert.equal(registro.length, 6, 'sin repetir ni leer handles inválidos');
  assert.ok(registro.every(u => /^https:\/\/www\.indexstore\.cl\/products\/[a-z0-9-]+\.json$/.test(u)), 'solo se consulta la tienda');
  const lento = await leerProductos(['mantencion'], { timeoutMs: 20, fetchFn: (_, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))) });
  assert.deepEqual(lento.errores, [{ handle: 'mantencion', error: 'La tienda tardó demasiado' }]);
});

test('enriquecer: precio, precio anterior, foto y nombre salen de la tienda aunque la IA haya escrito otra cosa; lo no reconocido no se toca', async () => {
  const { productos } = await leerProductos(Object.keys(PRODUCTOS), { fetchFn: tienda(PRODUCTOS) });
  const IA = [
    { tipo: 'destacado', titulo: 'Limpieza que alarga la vida de tu equipo', texto: 'x', precio: '$1', cta: { texto: 'Ver servicio', url: 'https://www.indexstore.cl/products/limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc' } },
    { tipo: 'tarjetas', items: [
      { nombre: 'Mantención de Alto Rendimiento', detalle: 'd', precio: '$5.000', imagen: 'https://evil.com/x.jpg', cta: { texto: 'Ver servicio', url: 'https://indexstore.cl/products/mantencion?utm=1' } },
      { nombre: 'Otro servicio', precio: '$9.990', cta: { texto: 'Ver', url: 'https://indexstore.cl/products/desconocido' } },
      { nombre: 'Sin enlace', precio: '$100' },
    ] },
  ];
  const { bloques, enriquecidos } = enriquecerBloques(IA, productos);
  assert.equal(enriquecidos, 2);
  assert.equal(bloques[0].precio, '$59.900'); assert.equal(bloques[0].precioAntes, '$69.900'); assert.match(bloques[0].imagen, /cdn\.shopify\.com/);
  assert.equal(bloques[0].titulo, 'Limpieza que alarga la vida de tu equipo', 'el titular del destacado lo escribe la IA');
  const [a, b, c] = bloques[1].items;
  assert.deepEqual([a.nombre, a.precio, a.imagen], ['Mantención Preventiva', 'Desde $25.000', 'https://evil.com/x.jpg'], 'nombre y precio reales; la foto ajena se limpia al validar');
  assert.deepEqual([b.nombre, b.precio], ['Otro servicio', '$9.990']);
  assert.deepEqual([c.nombre, c.precio], ['Sin enlace', '$100']);
  assert.equal(IA[0].precio, '$1', 'no modifica la entrada');
  assert.equal(validarBloques(bloques).bloques[1].items[0].imagen, undefined, 'la foto de otro dominio no pasa la validación');
  assert.deepEqual(handlesDeBloques(IA), ['limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', 'mantencion', 'desconocido']);
  assert.match(fichasParaIA(productos), /FICHAS LEÍDAS DEL SITIO[\s\S]*Precio: \$59\.900 \(antes \$69\.900\)[\s\S]*URL: https:\/\/www\.indexstore\.cl\/products\/mantencion/);
  assert.equal(fichasParaIA([]), '');
});

test('correo: la tarjeta lleva la foto de 120 px, el precio y el precio anterior tachado; el servidor no deja pasar fotos de otros dominios', () => {
  const html = renderizar({ bloques: [
    { tipo: 'destacado', titulo: 'Principal', texto: 't', precio: '$59.900', precioAntes: '$69.900', imagen: FOTO, cta: { texto: 'Ver', url: 'https://indexstore.cl/products/a' } },
    { tipo: 'tarjetas', items: [{ nombre: 'A', detalle: 'd', precio: '$1.000', imagen: FOTO }, { nombre: 'B', precio: '$2.000', imagen: 'https://evil.com/x.jpg' }] }, { tipo: 'cierre' }] });
  assert.match(html, /<img src="https:\/\/cdn\.shopify\.com[^"]*" width="140" height="140"/);
  assert.match(html, /<img src="https:\/\/cdn\.shopify\.com[^"]*" width="120" height="120"/);
  assert.equal((html.match(/<img /g) || []).length, 3, 'logo + 2 fotos; la de evil.com no sale');
  assert.ok(!html.includes('evil.com'));
  assert.match(html, /line-through[^>]*>\$69\.900<\/span>\$59\.900/);
});

function fetchGeminiConTienda(salidaIA, registro = []) {
  return async (url, init) => {
    registro.push(String(url));
    if (String(url).includes('generativelanguage')) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'generar_correo', args: salidaIA } }] } }] }), { status: 200 });
    return tienda(PRODUCTOS)(url, init);
  };
}
const SALIDA_IA = { asuntos: ['Limpieza interna con 12 meses', 'Tu notebook caliente', 'Mantención de alto rendimiento'], preheader: 'pre', bloques: [
  { tipo: 'titulo', texto: '¿Tu equipo se calienta?' },
  { tipo: 'tarjetas', items: [
    { nombre: 'Mantención de Alto Rendimiento', detalle: 'Revisión completa', precio: '$1.000', cta_texto: 'Ver servicio', cta_url: 'https://www.indexstore.cl/products/mantencion' },
    { nombre: 'Limpieza Interna Estándar', detalle: 'Cambio de pasta', precio: '$2.000', cta_texto: 'Ver servicio', cta_url: 'https://www.indexstore.cl/products/limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc' }] },
  { tipo: 'whatsapp', titulo: '¿Dudas?', texto: 'Escríbenos' }, { tipo: 'cierre' }] };

test('IA con enlaces: recibe las fichas reales, y el correo sale con la foto, el precio y el nombre de la tienda (el caso de «Ver servicio» sin foto ni precio)', async () => {
  const registro = [];
  const fichas = (await leerProductos(Object.keys(PRODUCTOS), { fetchFn: tienda(PRODUCTOS) })).productos;
  const r = await generarCorreo({ briefing: 'Servicios de mantención para notebook gamer', datos: 'Servicios: https://www.indexstore.cl/products/mantencion y https://www.indexstore.cl/products/limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc', productos: fichas },
    { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGeminiConTienda(SALIDA_IA, registro) });
  const gem = registro.find(u => u.includes('generativelanguage'));
  assert.ok(gem);
  const [mant, limp] = r.bloques.find(b => b.tipo === 'tarjetas').items;
  assert.deepEqual([mant.nombre, mant.precio, mant.imagen], ['Mantención Preventiva', 'Desde $25.000', undefined]);
  assert.deepEqual([limp.nombre, limp.precio, limp.precioAntes], ['Limpieza Interna Avanzada para Notebook Alta Gama', '$59.900', '$69.900']);
  assert.match(limp.imagen, /^https:\/\/cdn\.shopify\.com/);
  assert.equal(r.enriquecidos, 2);
  assert.deepEqual(r.alertas, [], 'los precios reales vienen de las fichas, no se marcan');
});

test('panel: «generar» lee los enlaces de «Datos reales» y devuelve qué leyó; «completar» arregla un correo ya armado', async () => {
  const { sql, cerrar } = await crearBase();
  const registroTienda = [];
  const leer = h => leerProductos(h, { fetchFn: tienda({ ...PRODUCTOS }, registroTienda) });
  const generar = p => generarCorreo(p, { env: { GEMINI_API_KEY: 'k' }, fetchFn: fetchGeminiConTienda(SALIDA_IA) });
  const llamar = (b, extra = {}) => despachar('mk-diseno', { metodo: 'POST', body: b, sql, generar, leer, ...extra });

  const g = await llamar({ accion: 'generar', briefing: 'Servicios para notebooks que se calientan', datos: 'Servicios:\nhttps://www.indexstore.cl/products/mantencion\nhttps://www.indexstore.cl/products/limpieza-interna-con-cambio-de-pasta-disipadora-notebook-pc\nhttps://www.indexstore.cl/products/borrado' });
  assert.equal(g.status, 200, JSON.stringify(g.cuerpo));
  assert.deepEqual(g.cuerpo.productos.map(p => p.titulo), ['Mantención Preventiva', 'Limpieza Interna Avanzada para Notebook Alta Gama'], 'en el orden en que los enlaces aparecen');
  assert.deepEqual(g.cuerpo.errores_productos, [{ handle: 'borrado', error: 'No existe en la tienda' }]);
  assert.equal(registroTienda.length, 3);
  assert.match(g.cuerpo.html, /<img src="https:\/\/cdn\.shopify\.com[^"]*" width="120"/);
  assert.ok(g.cuerpo.html.includes('$59.900') && g.cuerpo.html.includes('$69.900') && !g.cuerpo.html.includes('$2.000'));

  // Sin enlaces no se consulta la tienda.
  const antes = registroTienda.length;
  await llamar({ accion: 'generar', briefing: 'x', datos: 'Cargador Dell $29.990' });
  assert.equal(registroTienda.length, antes);

  // Completar: un correo armado a mano con enlaces de producto.
  const a_mano = [{ tipo: 'titulo', texto: 'Servicios' }, { tipo: 'tarjetas', items: [{ nombre: 'Lo que sea', precio: '$1', cta: { texto: 'Ver', url: 'https://indexstore.cl/products/mantencion' } }, { nombre: 'Otro', cta: { texto: 'Ver', url: 'https://indexstore.cl/products/borrado' } }] }];
  const c = await llamar({ accion: 'completar', bloques: a_mano, preheader: 'pre' });
  assert.equal(c.status, 200);
  assert.equal(c.cuerpo.enriquecidos, 1);
  assert.equal(c.cuerpo.bloques[1].items[0].nombre, 'Mantención Preventiva');
  assert.equal(c.cuerpo.bloques[1].items[1].nombre, 'Otro');
  assert.deepEqual(c.cuerpo.errores_productos.map(e => e.handle), ['borrado']);
  assert.ok(c.cuerpo.html.includes('Desde $25.000'));

  const sin = await llamar({ accion: 'completar', bloques: [{ tipo: 'tarjetas', items: [{ nombre: 'x', cta: { texto: 'Ver', url: 'https://otro.com/products/x' } }] }] });
  assert.equal(sin.status, 400);
  assert.match(sin.cuerpo.error, /indexstore\.cl\/products/);
  await cerrar();
});
