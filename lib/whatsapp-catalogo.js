// /lib/whatsapp-catalogo.js
// Búsqueda del catálogo de Shopify para el bot de WhatsApp (herramienta buscar_productos). Todo lo puro vive acá para probarlo sin Shopify:
//   - construirConsultasCatalogo: de lo que pidió la IA arma una lista de búsquedas, de la más estricta a la más amplia (así «limpiezas» encuentra «Limpieza interna»).
//   - describirNodoCatalogo: de un producto de Shopify saca lo que ve la IA: título, precio, enlace y TODAS las variantes (estándar/avanzada, 65W/90W...), y si es un servicio.
// Pedido del usuario (28-nov-2026): que el bot mande ambas limpiezas (estándar y avanzada), la reparación de bisagra con precio y enlace, y el cargador del modelo con enlace.

// Palabras que no ayudan a encontrar un producto en el título.
const PALABRAS_VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'un', 'una', 'y', 'o', 'con', 'sin', 'en', 'por', 'mi', 'su', 'a',
  'servicio', 'servicios', 'precio', 'valor', 'cuanto', 'cuesta', 'notebook', 'notebooks', 'laptop', 'laptops', 'computador', 'computadora', 'equipo']);

const sinTildes = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const limpiarPalabra = p => String(p || '').replace(/["*\\():]/g, '').trim();

// «limpiezas» → «limpiez»; «bisagras» → «bisagra»: el comodín *tronco* encuentra singular y plural. Solo se acorta si queda una raíz de 5 o más letras.
export function troncoDe(palabra) {
  const p = sinTildes(palabra);
  const t = p.replace(/(es|s)$/, '');
  return t.length >= 5 ? t : p;
}

// MODELO DE EQUIPO con serie, como «16-b0500la», «15-cd007la» o «14s-dq0001la»: la serie es lo que va antes del guion.
const RE_MODELO_SERIE = /^(\d{2}[a-z]?)-([a-z0-9]{2,})$/i;
export function modeloDeTexto(texto) {
  return String(texto || '').split(/[\s()]+/).map(limpiarPalabra).find(p => RE_MODELO_SERIE.test(p)) || null;
}
// Para comparar modelos: sin guion y con la letra O como cero (los clientes escriben «bO500la»).
const claveModelo = m => sinTildes(m).replace(/o/g, '0').replace(/[^a-z0-9]/g, '');

// ¿El título nombra ese modelo exacto? (acepta que uno de los dos venga sin las letras finales del país, «la»).
export function tituloNombraModelo(titulo, modelo) {
  const a = claveModelo(modelo), b = claveModelo(modeloDeTexto(titulo) || '');
  return !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 6 && (a.startsWith(b) || b.startsWith(a))));
}

// Los más parecidos al modelo del cliente primero (mayor comienzo en común); el resto queda en el orden de Shopify.
export function ordenarPorParecido(nodos, modelo) {
  const a = claveModelo(modelo);
  const comun = n => { const b = claveModelo(modeloDeTexto(n?.title) || ''); let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  return [...(nodos || [])].sort((x, y) => comun(y) - comun(x));
}

// Búsqueda por SERIE: mismas palabras (tipo, marca, familia) y modelos que empiecen igual («16-»). null si la consulta no trae un modelo así
// o no dice al menos el tipo de producto y la marca.
export function consultaDeSerie(consulta) {
  const modelo = modeloDeTexto(consulta);
  if (!modelo) return null;
  const otras = String(consulta).split(/\s+/).map(limpiarPalabra).filter(p => p.length >= 2 && !PALABRAS_VACIAS.has(sinTildes(p)) && !RE_MODELO_SERIE.test(p)).slice(0, 4);
  if (otras.length < 2) return null;
  return [...otras.map(p => `title:*${p}*`), `title:${RE_MODELO_SERIE.exec(modelo)[1].toLowerCase()}-*`].join(' AND ');
}

// Las fichas «por modelo» de la tienda no tienen SKU propio: apuntan al repuesto real con un metacampo (custom.sku_base*, texto o lista).
export function skusDeReferencia(n) {
  if ((n?.variants?.edges || []).some(e => String(e.node?.sku || '').trim())) return [];
  const valores = [n?.skuCargador?.value, n?.skuBateria?.value, n?.skuPantalla?.value].flatMap(v => {
    if (!v) return [];
    try { const j = JSON.parse(v); return Array.isArray(j) ? j : [v]; } catch { return [v]; }
  });
  return [...new Set(valores.map(s => String(s || '').replace(/[^A-Za-z0-9._-]/g, '')).filter(Boolean))].slice(0, 4);
}

// Devuelve las búsquedas a probar, en orden, sin repetirse. Cada una es un texto de búsqueda de Shopify (products(query:)).
export function construirConsultasCatalogo(consulta) {
  const palabras = String(consulta || '').split(/\s+/).map(limpiarPalabra).filter(p => p.length >= 2).slice(0, 8);
  if (!palabras.length) return [];
  const titulo = ps => ps.map(p => `title:*${p}*`).join(' AND ');
  const significativas = palabras.filter(p => !PALABRAS_VACIAS.has(sinTildes(p)));
  const lista = [titulo(palabras)];                                                    // 1) todas las palabras, como siempre
  const serie = consultaDeSerie(consulta);
  if (serie) lista.push(serie);                                                        // 1b) sin el modelo exacto: la misma serie
  if (palabras.length > 3) lista.push(titulo(palabras.slice(0, 3)));                   // 2) las tres primeras (modelo muy largo)
  if (significativas.length && significativas.length < palabras.length) lista.push(titulo(significativas)); // 3) sin palabras de relleno
  if (significativas.length) lista.push(titulo(significativas.map(troncoDe)));         // 4) con raíz: singular y plural
  if (significativas.length === 1) lista.push(troncoDe(significativas[0]));            // 5) una sola palabra: búsqueda libre (título, etiquetas, tipo)
  return [...new Set(lista)];
}

// ¿Es un servicio (limpieza, reparación...) y no un repuesto? Por tipo, etiqueta, código SER### o por cómo empieza el título. Un servicio no tiene stock.
const RE_TITULO_SERVICIO = /^(servicio|limpieza|reparacion|mantencion|mantenimiento|diagnostico|formateo|cambio de|instalacion|respaldo)/;
export function esServicioCatalogo(n) {
  const sku = String(n?.variants?.edges?.[0]?.node?.sku || '');
  const etiquetas = Array.isArray(n?.tags) ? n.tags.map(sinTildes) : [];
  return /servicio/.test(sinTildes(n?.productType)) || etiquetas.some(t => /^servicio/.test(t)) || /^SER\d/i.test(sku) || RE_TITULO_SERVICIO.test(sinTildes(n?.title));
}

// ¿Se puede comprar esta versión en la tienda web? Igual que la ficha de Shopify: sin seguimiento de inventario o con «seguir vendiendo sin stock», siempre; si no, solo con unidades.
// null = Shopify no entregó el dato de inventario (no se afirma nada).
function versionVendible(x) {
  if (x?.inventoryItem?.tracked === false || x?.inventoryPolicy === 'CONTINUE') return true;
  if (x?.inventoryQuantity == null || !Number.isFinite(Number(x.inventoryQuantity))) return null;
  return Number(x.inventoryQuantity) > 0;
}

// Producto de Shopify (nodo GraphQL) → lo que ve la IA. «opciones» solo si hay más de una variante real (las variantes sin nombre «Default Title» no cuentan).
export function describirNodoCatalogo(n) {
  const variantes = (n?.variants?.edges || []).map(e => e.node).filter(Boolean);
  const v = variantes[0] || {};
  const publicado = n?.status === 'ACTIVE' && !!n?.onlineStoreUrl;
  // Id numérico de la versión (de «gid://shopify/ProductVariant/123»): con él se calcula el costo de envío (herramienta cotizar_envio).
  const idNum = x => { const m = /(\d+)\s*$/.exec(String(x?.id || '')); return m ? Number(m[1]) : null; };
  const opciones = variantes.length > 1
    ? variantes.map(x => ({ nombre: String(x.title || '').trim(), sku: x.sku || null, precio: x.price != null ? Math.round(Number(x.price)) : null, varianteId: idNum(x), ...(versionVendible(x) === false ? { agotado: true } : {}) })).filter(o => o.nombre && o.nombre.toLowerCase() !== 'default title')
    : [];
  // Agotado en la tienda web: hay datos de inventario y NINGUNA versión se puede comprar (un servicio no lleva stock).
  const vendibles = variantes.map(versionVendible);
  const agotadoTienda = !esServicioCatalogo(n) && vendibles.length > 0 && vendibles.every(s => s === false);
  const referencia = skusDeReferencia(n);
  return {
    ...(referencia.length ? { skusRepuesto: referencia } : {}),
    agotadoTienda,
    titulo: n?.title || '',
    descripcion: String(n?.description || '').replace(/\s+/g, ' ').trim().slice(0, 280) || null,
    sku: v.sku || referencia[0] || null,
    varianteId: idNum(v),
    precio: v.price != null ? Math.round(Number(v.price)) : null,
    opciones: opciones.length > 1 ? opciones : [],    variantes: variantes.length || 1,
    esServicio: esServicioCatalogo(n),
    publicado, url: publicado ? n.onlineStoreUrl : null,
  };
}
