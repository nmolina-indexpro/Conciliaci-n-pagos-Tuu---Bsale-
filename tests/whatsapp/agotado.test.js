// Producto agotado en la tienda web: el bot no lo ofrece como disponible (aunque Bsale no diga nada) y sigue la regla «PRODUCTO AGOTADO» (WhatsApp y chat de la página).
import test from 'node:test';
import assert from 'node:assert/strict';
import { describirNodoCatalogo } from '../../lib/whatsapp-catalogo.js';
import { construirSystemBot, CONOCIMIENTO_DEFECTO, HORARIO_BOT_DEFECTO } from '../../lib/whatsapp-bot.js';
import { construirSystemChat } from '../../lib/chat-ia.js';

const nodo = (variantes, extra = {}) => ({
  title: 'Pantalla Asus Tuf Dash F15 FX516PC-HN021T | 144 HZ FHD | Sin soportes', status: 'ACTIVE', onlineStoreUrl: 'https://www.indexstore.cl/products/x', productType: 'Pantalla', tags: [],
  variants: { edges: variantes.map((v, i) => ({ node: { id: `gid://shopify/ProductVariant/${i + 1}`, sku: `SKU${i}`, price: '109900', title: 'Default Title', ...v } })) }, ...extra,
});

test('catálogo: sin unidades y sin «seguir vendiendo» = agotado en la tienda', () => {
  const d = describirNodoCatalogo(nodo([{ inventoryQuantity: 0, inventoryPolicy: 'DENY', inventoryItem: { tracked: true } }]));
  assert.equal(d.agotadoTienda, true);
  assert.equal(d.publicado, true);
});

test('catálogo: con unidades, o sin seguimiento, o seguir vendiendo, NO está agotado', () => {
  assert.equal(describirNodoCatalogo(nodo([{ inventoryQuantity: 3, inventoryPolicy: 'DENY', inventoryItem: { tracked: true } }])).agotadoTienda, false);
  assert.equal(describirNodoCatalogo(nodo([{ inventoryQuantity: 0, inventoryPolicy: 'DENY', inventoryItem: { tracked: false } }])).agotadoTienda, false);
  assert.equal(describirNodoCatalogo(nodo([{ inventoryQuantity: 0, inventoryPolicy: 'CONTINUE', inventoryItem: { tracked: true } }])).agotadoTienda, false);
});

test('catálogo: sin dato de inventario no se afirma que esté agotado; un servicio nunca lo está', () => {
  assert.equal(describirNodoCatalogo(nodo([{}])).agotadoTienda, false);
  assert.equal(describirNodoCatalogo(nodo([{ inventoryQuantity: 0, inventoryPolicy: 'DENY' }], { title: 'Limpieza interna de notebook', productType: 'Servicio' })).agotadoTienda, false);
});

test('catálogo: con varias versiones, solo está agotado si lo están todas; las agotadas se marcan en opciones', () => {
  const una = describirNodoCatalogo(nodo([
    { title: 'HD', inventoryQuantity: 0, inventoryPolicy: 'DENY' },
    { title: 'Full HD', inventoryQuantity: 5, inventoryPolicy: 'DENY' },
  ]));
  assert.equal(una.agotadoTienda, false);
  assert.equal(una.opciones.find(o => o.nombre === 'HD').agotado, true);
  assert.equal(una.opciones.find(o => o.nombre === 'Full HD').agotado, undefined);
  const todas = describirNodoCatalogo(nodo([{ title: 'HD', inventoryQuantity: 0, inventoryPolicy: 'DENY' }, { title: 'Full HD', inventoryQuantity: 0, inventoryPolicy: 'DENY' }]));
  assert.equal(todas.agotadoTienda, true);
});

test('la regla PRODUCTO AGOTADO está en el prompt de WhatsApp Y en el del chat', () => {
  const wa = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO });
  for (const s of [wa, chat]) {
    assert.match(s, /PRODUCTO AGOTADO/);
    assert.match(s, /debería llegar dentro de la semana/);
    assert.match(s, /notificación de llegada de stock/);
    assert.match(s, /NO digas que «un ejecutivo confirmará el stock»/);
  }
});

test('la regla «LO QUE YA NO TRABAJAMOS» (cargadores y baterías de ciertas marcas) está en el prompt de WhatsApp Y en el del chat', () => {
  const wa = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO });
  for (const s of [wa, chat]) {
    assert.match(s, /LO QUE YA NO TRABAJAMOS/);
    assert.match(s, /cargadores de las marcas Toshiba, Sony Vaio, Samsung ni Packard Bell/);
    assert.match(s, /baterías de las marcas Toshiba, Lenovo, Acer ni Sony/);
    assert.match(s, /cargadores Lenovo y Acer, y las baterías de otras marcas, SÍ los trabajamos/);
  }
});

test('pantallas táctiles y HP x360: no se venden, en WhatsApp Y en el chat', () => {
  const wa = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO });
  for (const s of [wa, chat]) {
    assert.match(s, /NO vendemos pantallas táctiles ni de equipos convertibles 360/);
    assert.match(s, /TODOS los modelos HP x360 \(HP Envy x360 convertible/);
    assert.match(s, /no trabajamos pantallas táctiles/);
  }
});

test('la regla «ATENCIÓN COMPLETA» (sin hablar de horario salvo que pidan un ejecutivo o no se pueda resolver) está en el prompt de WhatsApp Y en el del chat', () => {
  const wa = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO });
  for (const s of [wa, chat]) {
    assert.match(s, /ATENCIÓN COMPLETA DESDE EL PRIMER MENSAJE/);
    assert.match(s, /NO menciones el horario de atención/);
    assert.match(s, /Hola, somos del equipo de IndexStore\. ¿Qué repuesto o servicio estás buscando\?/); // saludo sin presentarse como asistente (20-dic-2026)
    assert.match(s, /dejas la conversación pendiente/);
  }
  assert.doesNotMatch(wa, /atiendes por WhatsApp FUERA del horario/);
});
