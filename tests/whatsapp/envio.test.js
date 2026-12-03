// Costo de envío aproximado del bot (WhatsApp y chat de la página): lib/whatsapp-envio.js, con Shopify simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buscarComunaEnvio, textoLlegada, cotizarEnvioShopify, cotizarEnvioParaBot, respuestaEnvioParaIA } from '../../lib/whatsapp-envio.js';
import { HERRAMIENTAS_BOT, construirSystemBot, CONOCIMIENTO_DEFECTO, HORARIO_BOT_DEFECTO, normalizarPropuesta } from '../../lib/whatsapp-bot.js';
import { describirNodoCatalogo } from '../../lib/whatsapp-catalogo.js';
import { construirSystemChat } from '../../lib/chat-ia.js';
import { actualizarConocimientoEnvio } from '../../lib/whatsapp-bot.js';

const TARIFAS = [
  { presentment_name: 'Bluexpress', price: '2490.00', description: 'Llega el viernes, 11 De Diciembre' },
  { presentment_name: 'Starken', price: '2490.00', description: 'Llega el jueves 10 de diciembre' },
  { presentment_name: 'Retiro en tienda Providencia', price: '0.00', description: '' },
];

// Shopify simulado: add.js -> 200, prepare -> 202, async_shipping_rates -> 202 una vez y luego 200 con las tarifas
function shopifyFalso({ addStatus = 200, tarifas = TARIFAS, pendientes = 1 } = {}) {
  const llamadas = [];
  let pend = pendientes;
  const impl = async (url, init = {}) => {
    llamadas.push({ url, init });
    const h = new Headers();
    if (url.includes('/cart/add.js')) { h.append('set-cookie', 'cart=abc; path=/'); return new Response('{}', { status: addStatus, headers: h }); }
    if (url.includes('/cart/prepare_shipping_rates')) return new Response('', { status: 202 });
    if (url.includes('/cart/async_shipping_rates')) {
      if (pend-- > 0) return new Response('', { status: 202 });
      return new Response(JSON.stringify({ shipping_rates: tarifas }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  return { impl, llamadas };
}

test('comuna: con o sin tildes, y pregunta la región cuando el nombre se repite', () => {
  const pa = buscarComunaEnvio('puente alto');
  assert.equal(pa.ok, true); assert.equal(pa.comuna, 'Puente Alto'); assert.equal(pa.region.shopify, 'Santiago');
  assert.equal(buscarComunaEnvio('ÑUÑOA').comuna, 'Ñuñoa');
  assert.equal(buscarComunaEnvio('nunoa').ok, true);
  const rep = buscarComunaEnvio('San Pedro'); // existe en la RM y en el Biobío (San Pedro de La Paz no cuenta: otro nombre)
  assert.ok(rep.ok || rep.motivo === 'ambigua');
  const lagos = buscarComunaEnvio('Los Lagos'); // comuna de Los Ríos y también nombre de región: la comuna solo está en Los Ríos
  assert.equal(lagos.ok, true); assert.equal(lagos.region.codigo, 'LR');
  assert.equal(buscarComunaEnvio('Narnia').motivo, 'no_encontrada');
  assert.equal(buscarComunaEnvio('').motivo, 'sin_comuna');
  // con región dada se resuelve
  assert.equal(buscarComunaEnvio('Puente Alto', 'RM').ok, true);
});

test('textoLlegada deja solo la fecha, en minúsculas y con "de"', () => {
  assert.equal(textoLlegada('Llega el viernes, 11 De Diciembre'), 'Llega el viernes 11 de diciembre');
  assert.equal(textoLlegada('Valdivia | Llega el martes 13 octubre'), 'Llega el martes 13 de octubre');
  assert.equal(textoLlegada(''), '');
});

test('cotizarEnvioShopify: carrito aislado, espera las tarifas y las ordena de menor a mayor precio', async () => {
  const { impl, llamadas } = shopifyFalso();
  const lugar = buscarComunaEnvio('Puente Alto');
  const r = await cotizarEnvioShopify({ variante: 123, cantidad: 1, region: lugar.region, comuna: lugar.comuna, fetchImpl: impl, esperaMs: [1, 1] });
  assert.equal(r.tarifas.length, 3);
  assert.equal(r.tarifas[0].precio, 0); // el retiro en tienda gratis queda primero
  assert.ok(llamadas[0].url.endsWith('/cart/add.js'));
  assert.equal(JSON.parse(llamadas[0].init.body).items[0].id, 123);
  assert.match(llamadas[1].url, /\[province\]=Santiago&shipping_address\[city\]=Puente%20Alto/);
  assert.match(llamadas[2].init.headers.Cookie, /cart=abc/); // reutiliza la cookie del carrito temporal
});

test('cotizarEnvioParaBot: valor aproximado con las opciones de despacho y el retiro gratis aparte', async () => {
  const { impl } = shopifyFalso();
  const cotizar = args => cotizarEnvioShopify({ ...args, fetchImpl: impl, esperaMs: [1, 1] });
  const r = await cotizarEnvioParaBot({ varianteId: '9876', comuna: 'Puente Alto' }, { cotizar });
  assert.equal(r.ok, true);
  assert.equal(r.desde, 2490); assert.equal(r.hasta, 2490);
  assert.deepEqual(r.opciones.map(o => o.courier), ['Bluexpress', 'Starken']);
  assert.equal(r.retiro_en_tienda_gratis, true);
  assert.match(r.instruccion, /APROXIMADO/); assert.match(r.instruccion, /puede variar/);
});

test('cotizarEnvioParaBot: sin variante, comuna dudosa, producto agotado o Shopify caído -> nunca inventa un valor', async () => {
  const nunca = async () => { throw new Error('no debería consultar'); };
  assert.match((await cotizarEnvioParaBot({ comuna: 'Puente Alto' }, { cotizar: nunca })).instruccion, /No sé de qué producto/);
  assert.match((await cotizarEnvioParaBot({ varianteId: 1, comuna: 'Narnia' }, { cotizar: nunca })).instruccion, /No reconozco esa comuna/);
  assert.match((await cotizarEnvioParaBot({ varianteId: 1, comuna: '' }, { cotizar: nunca })).instruccion, /Falta la comuna/);
  const agotado = shopifyFalso({ addStatus: 422 });
  const a = await cotizarEnvioParaBot({ varianteId: 1, comuna: 'Maipú' }, { cotizar: args => cotizarEnvioShopify({ ...args, fetchImpl: agotado.impl, esperaMs: [1, 1] }) });
  assert.equal(a.ok, false); assert.match(a.instruccion, /sin stock o no publicado/);
  const caido = await cotizarEnvioParaBot({ varianteId: 1, comuna: 'Maipú' }, { cotizar: async () => { throw new Error('timeout'); } });
  assert.equal(caido.ok, false); assert.match(caido.instruccion, /un ejecutivo confirma/);
  // solo retiro en tienda: no hay despacho calculable
  const soloRetiro = respuestaEnvioParaIA({ comuna: 'X', region: 'Y', tarifas: [{ nombre: 'Retiro en tienda', precio: 0, llega: '' }] });
  assert.equal(soloRetiro.ok, false);
});

test('la herramienta y el protocolo están en el bot (WhatsApp y chat comparten HERRAMIENTAS_BOT y el protocolo)', () => {
  const t = HERRAMIENTAS_BOT.find(h => h.name === 'cotizar_envio');
  assert.ok(t); assert.deepEqual(t.input_schema.required, ['comuna']); assert.ok(t.input_schema.properties.producto);
  assert.match(t.description, /APROXIMADO/);
  const s = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  assert.match(s, /llama a cotizar_envio/);
  assert.doesNotMatch(s, /No indiques el costo del envío/);
});

test('el catálogo entrega el id numérico de cada versión y los precios de envío vistos pasan la revisión', () => {
  const d = describirNodoCatalogo({ title: 'Cargador', status: 'ACTIVE', onlineStoreUrl: 'https://www.indexstore.cl/products/c', variants: { edges: [{ node: { id: 'gid://shopify/ProductVariant/4455', sku: 'C1', price: '36900.00', title: 'Default Title' } }] } });
  assert.equal(d.varianteId, 4455);
  const productos = [{ titulo: 'Cargador', precio: 36900, url: d.url }, { titulo: 'Envío a Puente Alto (Starken)', precio: 2490, url: null, esEnvio: true }];
  const ok = normalizarPropuesta({ texto: 'El cargador cuesta $36.900 y el envío a Puente Alto es aprox. $2.490, puede variar. ¿Retiras o despachamos?', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO });
  assert.deepEqual(ok.alertas, []);
  // un valor de envío inventado se sigue frenando
  const mal = normalizarPropuesta({ texto: 'El envío cuesta $3.990, puede variar.', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO });
  assert.ok(mal.alertas.some(a => /Precio no verificado: \$3\.990/.test(a)));
});

test('la regla de costo de envío está en el prompt de WhatsApp Y en el del chat, y pisa el conocimiento guardado con la frase vieja', () => {
  const viejo = 'Envíos a todo Chile. No indiques el costo del envío: lo confirma un ejecutivo. El envío express está pausado.';
  assert.doesNotMatch(actualizarConocimientoEnvio(viejo), /No indiques el costo/);
  assert.match(actualizarConocimientoEnvio(viejo), /cotizar_envio/);
  assert.equal(actualizarConocimientoEnvio('Sin la frase.'), 'Sin la frase.');
  const wa = construirSystemBot({ conocimiento: viejo, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: viejo });
  for (const s of [wa, chat]) {
    assert.match(s, /COSTO DE ENVÍO \(esta regla manda sobre/);
    assert.match(s, /llama a cotizar_envio/);
    assert.doesNotMatch(s, /No indiques el costo del envío/);
  }
});
