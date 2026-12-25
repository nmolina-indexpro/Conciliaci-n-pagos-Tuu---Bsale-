// Búsqueda de catálogo del bot: limpiezas (estándar y avanzada), bisagra y cargadores con precio y enlace de Shopify.
import test from 'node:test';
import assert from 'node:assert/strict';
import { construirConsultasCatalogo, describirNodoCatalogo, esServicioCatalogo, troncoDe, modeloDeTexto, consultaDeSerie, ordenarPorParecido, tituloNombraModelo, skusDeReferencia } from '../../lib/whatsapp-catalogo.js';
import { normalizarPropuesta, construirSystemBot, HERRAMIENTAS_BOT, CONOCIMIENTO_DEFECTO, HORARIO_BOT_DEFECTO, agregarUtmEnlaces, UTM_BOT } from '../../lib/whatsapp-bot.js';

const nodo = (titulo, extra = {}) => ({
  title: titulo, status: 'ACTIVE', onlineStoreUrl: `https://www.indexstore.cl/products/${titulo.toLowerCase().replace(/\W+/g, '-')}`, productType: '', tags: [], description: 'Ficha',
  variants: { edges: [{ node: { sku: 'X1', price: '29990.00', title: 'Default Title' } }] }, ...extra,
});

test('troncoDe: singular y plural caen en la misma raíz, sin acortar palabras cortas', () => {
  assert.equal(troncoDe('limpiezas'), 'limpieza'); // el plural cae en el singular
  assert.equal(troncoDe('limpieza'), 'limpieza');  // no termina en s: queda igual
  assert.equal(troncoDe('cargadores'), 'cargador');
  assert.equal(troncoDe('bisagras'), 'bisagra');
  assert.equal(troncoDe('HP'), 'hp');
  assert.equal(troncoDe('mesas'), 'mesas'); // la raíz «mesa» tendría 4 letras: no se acorta
});

test('construirConsultasCatalogo: de lo más estricto a lo más amplio y sin repetidas', () => {
  assert.deepEqual(construirConsultasCatalogo(''), []);
  // un modelo de repuesto: igual que antes (todas las palabras y, si son más de 3, las tres primeras)
  const pantalla = construirConsultasCatalogo('pantalla hp 250 g7 fhd');
  assert.equal(pantalla[0], 'title:*pantalla* AND title:*hp* AND title:*250* AND title:*g7* AND title:*fhd*');
  assert.equal(pantalla[1], 'title:*pantalla* AND title:*hp* AND title:*250*');
  // una consulta de servicio: termina probando sin relleno, con raíz y en búsqueda libre
  const limpieza = construirConsultasCatalogo('limpiezas de notebook');
  assert.equal(limpieza[0], 'title:*limpiezas* AND title:*de* AND title:*notebook*');
  assert.ok(limpieza.includes('title:*limpieza*'), 'raíz de «limpiezas»: encuentra «Limpieza interna...»');
  assert.equal(limpieza.at(-1), 'limpieza', 'último recurso: texto libre');
  assert.equal(new Set(limpieza).size, limpieza.length);
  const bisagra = construirConsultasCatalogo('bisagra');
  assert.equal(bisagra[0], 'title:*bisagra*');
  assert.equal(bisagra.at(-1), 'bisagra');
  // caracteres que rompen la búsqueda de Shopify
  assert.ok(construirConsultasCatalogo('cargador "hp" (65w):').every(q => !/["():\\]/.test(q.replace(/title:/g, ''))));
});

test('serie parecida: sin el modelo exacto se busca la misma serie antes de abrir más la búsqueda', () => {
  const q = construirConsultasCatalogo('cargador HP Omen 16-bO500la');
  assert.equal(consultaDeSerie('cargador HP Omen 16-bO500la'), 'title:*cargador* AND title:*HP* AND title:*Omen* AND title:16-*');
  assert.equal(q[1], 'title:*cargador* AND title:*HP* AND title:*Omen* AND title:16-*');
  assert.equal(q[2], 'title:*cargador* AND title:*HP* AND title:*Omen*');
  // sin modelo con serie, o sin decir la marca: igual que antes
  assert.equal(consultaDeSerie('pantalla hp 250 g7'), null);
  assert.equal(consultaDeSerie('cargador 16-b0500la'), null);
  assert.equal(modeloDeTexto('Cargador Notebook Hp Omen 16-C0507LA (200W) - Original'), '16-C0507LA');
});

test('serie parecida: reconoce el modelo exacto (letra O por cero) y ordena por parecido', () => {
  assert.equal(tituloNombraModelo('Cargador Hp Omen 16-B0500LA (200W)', '16-bO500la'), true);
  assert.equal(tituloNombraModelo('Cargador Hp Omen 16-B0500 (200W)', '16-b0500la'), true);
  assert.equal(tituloNombraModelo('Cargador Hp Omen 16-C0507LA (200W)', '16-b0500la'), false);
  const titulos = ordenarPorParecido([{ title: 'Hp Omen 15-CE003LA' }, { title: 'Hp Omen 16-C0507LA' }, { title: 'Hp Omen 16-B0007LA' }], '16-b0500la').map(n => n.title);
  assert.deepEqual(titulos, ['Hp Omen 16-B0007LA', 'Hp Omen 16-C0507LA', 'Hp Omen 15-CE003LA']);
});

test('fichas por modelo: el SKU y el stock salen del metacampo del repuesto real', () => {
  const sinSku = { edges: [{ node: { sku: null, price: '79900.00', title: 'Default Title', inventoryQuantity: 0, inventoryPolicy: 'DENY', inventoryItem: { tracked: false } } }] };
  const cargador = describirNodoCatalogo(nodo('Cargador Hp Omen 16', { variants: sinSku, skuCargador: { value: 'CARHP42' } }));
  assert.equal(cargador.sku, 'CARHP42');
  assert.deepEqual(cargador.skusRepuesto, ['CARHP42']);
  assert.equal(cargador.agotadoTienda, false);
  assert.deepEqual(describirNodoCatalogo(nodo('Pantalla', { variants: sinSku, skuPantalla: { value: '["PSLIM08","PSLIM09"]' } })).skusRepuesto, ['PSLIM08', 'PSLIM09']);
  // un producto con SKU propio no usa el metacampo
  assert.deepEqual(skusDeReferencia(nodo('Cargador HP 65W', { skuCargador: { value: 'OTRO' } })), []);
});

test('el prompt manda ofrecer el cargador de serie parecida y pedir voltaje y amperaje', () => {
  const s = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  assert.match(s, /SERIE PARECIDA[\s\S]*serie muy parecida[\s\S]*voltaje y el amperaje[\s\S]*foto de la etiqueta/);
});

test('esServicioCatalogo: por tipo, etiqueta, código SER o por el título; un repuesto no', () => {
  assert.equal(esServicioCatalogo(nodo('Limpieza Interna Notebook Estándar')), true);
  assert.equal(esServicioCatalogo(nodo('Reparación de Bisagra Notebook')), true);
  assert.equal(esServicioCatalogo(nodo('Algo raro', { productType: 'Servicios técnicos' })), true);
  assert.equal(esServicioCatalogo(nodo('Algo raro', { tags: ['Servicio'] })), true);
  assert.equal(esServicioCatalogo(nodo('Algo raro', { variants: { edges: [{ node: { sku: 'SER009', price: '1', title: 'Default Title' } }] } })), true);
  assert.equal(esServicioCatalogo(nodo('Cargador HP 65W 19.5V 3.33A')), false);
  assert.equal(esServicioCatalogo(nodo('Pantalla Notebook Hp 250 G7')), false);
  assert.equal(esServicioCatalogo(nodo('Batería Asus X541')), false);
});

test('describirNodoCatalogo: precio, enlace y todas las variantes (estándar y avanzada en un mismo producto)', () => {
  const unico = describirNodoCatalogo(nodo('Cargador HP 65W'));
  assert.equal(unico.precio, 29990);
  assert.deepEqual(unico.opciones, []); // «Default Title» no es una opción
  assert.equal(unico.publicado, true);
  assert.match(unico.url, /^https:\/\/www\.indexstore\.cl\/products\//);
  assert.equal(unico.esServicio, false);

  const limpieza = describirNodoCatalogo(nodo('Limpieza Interna Notebook', { variants: { edges: [
    { node: { sku: 'SER009', price: '25000.00', title: 'Estándar' } },
    { node: { sku: 'SER020', price: '39990.00', title: 'Avanzada' } },
  ] } }));
  assert.equal(limpieza.esServicio, true);
  assert.equal(limpieza.variantes, 2);
  assert.deepEqual(limpieza.opciones, [{ nombre: 'Estándar', sku: 'SER009', precio: 25000, varianteId: null }, { nombre: 'Avanzada', sku: 'SER020', precio: 39990, varianteId: null }]);

  // un producto no publicado no entrega enlace
  const borrador = describirNodoCatalogo(nodo('Bisagra', { status: 'DRAFT' }));
  assert.equal(borrador.publicado, false);
  assert.equal(borrador.url, null);
});

test('la revisión de precios acepta el de cada variante y sigue frenando uno inventado', () => {
  const productos = [describirNodoCatalogo(nodo('Limpieza Interna Notebook', { variants: { edges: [
    { node: { sku: 'SER009', price: '25000.00', title: 'Estándar' } },
    { node: { sku: 'SER020', price: '39990.00', title: 'Avanzada' } },
  ] } }))];
  const ok = normalizarPropuesta({ texto: 'Limpieza estándar: $25.000 y avanzada: $39.990. ¿Qué día te acomoda traer el equipo?', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO });
  assert.deepEqual(ok.alertas, []);
  assert.equal(ok.escalar, false);
  const mal = normalizarPropuesta({ texto: 'La limpieza avanzada cuesta $35.000. ¿Qué día te acomoda?', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO });
  assert.ok(mal.alertas.some(a => /Precio no verificado: \$35\.000/.test(a)));
  assert.equal(mal.escalar, true);
});

test('UTM del bot: solo enlaces de indexstore.cl, sin duplicar y respetando puntuación, hash y consulta previa', () => {
  const U = 'utm_source=whatsapp&utm_medium=bot&utm_campaign=asistente_ia';
  assert.equal(UTM_BOT.utm_source, 'whatsapp');
  assert.equal(agregarUtmEnlaces('Mira: https://www.indexstore.cl/products/pantalla-hp'), `Mira: https://www.indexstore.cl/products/pantalla-hp?${U}`);
  // puntuación y formato de WhatsApp pegados al enlace quedan afuera
  assert.equal(agregarUtmEnlaces('Aquí (https://www.indexstore.cl/pages/postventa).'), `Aquí (https://www.indexstore.cl/pages/postventa?${U}).`);
  assert.equal(agregarUtmEnlaces('*https://indexstore.cl/a*'), `*https://indexstore.cl/a?${U}*`);
  // ya trae consulta: se agrega con &; con hash: antes del hash
  assert.equal(agregarUtmEnlaces('https://www.indexstore.cl/products/x?variant=123'), `https://www.indexstore.cl/products/x?variant=123&${U}`);
  assert.equal(agregarUtmEnlaces('https://www.indexstore.cl/products/x#detalle'), `https://www.indexstore.cl/products/x?${U}#detalle`);
  // no duplica, y no toca otros sitios ni dominios parecidos
  const conUtm = `https://www.indexstore.cl/products/x?utm_source=google&utm_medium=cpc`;
  assert.equal(agregarUtmEnlaces(conUtm), conUtm);
  assert.equal(agregarUtmEnlaces('Reseñas: https://g.page/INDEXSTORE?share'), 'Reseñas: https://g.page/INDEXSTORE?share');
  assert.equal(agregarUtmEnlaces('https://indexstore.cl.falso.com/x'), 'https://indexstore.cl.falso.com/x');
  assert.equal(agregarUtmEnlaces('https://miindexstore.cl/x'), 'https://miindexstore.cl/x');
  // varios enlaces y sin enlaces
  const dos = agregarUtmEnlaces('A https://www.indexstore.cl/a\nB https://www.indexstore.cl/b');
  assert.equal(dos.split('utm_campaign=asistente_ia').length - 1, 2);
  assert.equal(agregarUtmEnlaces('Sin enlaces'), 'Sin enlaces');
  assert.equal(agregarUtmEnlaces(null), '');
  // la propuesta normalizada ya sale con UTM, y la revisión de enlaces sigue aceptando el enlace del catálogo (se compara sin la consulta)
  const productos = [{ titulo: 'Cargador', precio: 29990, url: 'https://www.indexstore.cl/products/cargador-hp' }];
  const p = normalizarPropuesta({ texto: 'Cargador HP\nhttps://www.indexstore.cl/products/cargador-hp\nPrecio: $29.990', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO });
  assert.deepEqual(p.alertas, []);
  assert.match(p.texto, /cargador-hp\?utm_source=whatsapp&utm_medium=bot&utm_campaign=asistente_ia/);
  // un enlace inventado sigue frenado
  assert.ok(normalizarPropuesta({ texto: 'https://www.indexstore.cl/products/inventado', confianza: 'alta', escalar: false }, { productos, conocimiento: CONOCIMIENTO_DEFECTO }).alertas.some(a => /Enlace no verificado/.test(a)));
});

test('el prompt manda ofrecer limpiezas, bisagra y cargador con precio y enlace, y la herramienta lo anuncia', () => {
  const s = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  assert.match(s, /ENTREGA LAS OPCIONES DE UNA VEZ[\s\S]*«limpieza»[\s\S]*estándar y avanzada/);
  assert.match(s, /«bisagra»[\s\S]*reparación de bisagra[\s\S]*precio y su enlace/);
  assert.match(s, /«cargador» \+ marca \+ modelo/);
  assert.match(s, /mandan estas reglas/);
  const t = HERRAMIENTAS_BOT.find(h => h.name === 'buscar_productos');
  assert.match(t.description, /servicios/);
  assert.match(t.description, /opciones/);
});
