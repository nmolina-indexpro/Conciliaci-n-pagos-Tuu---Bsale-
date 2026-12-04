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

// Devuelve las búsquedas a probar, en orden, sin repetirse. Cada una es un texto de búsqueda de Shopify (products(query:)).
export function construirConsultasCatalogo(consulta) {
  const palabras = String(consulta || '').split(/\s+/).map(limpiarPalabra).filter(p => p.length >= 2).slice(0, 8);
  if (!palabras.length) return [];
  const titulo = ps => ps.map(p => `title:*${p}*`).join(' AND ');
  const significativas = palabras.filter(p => !PALABRAS_VACIAS.has(sinTildes(p)));
  const lista = [titulo(palabras)];                                                    // 1) todas las palabras, como siempre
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
  return {
    agotadoTienda,
    titulo: n?.title || '',
    descripcion: String(n?.description || '').replace(/\s+/g, ' ').trim().slice(0, 280) || null,
    sku: v.sku || null,
    varianteId: idNum(v),
    precio: v.price != null ? Math.round(Number(v.price)) : null,
    opciones: opciones.length > 1 ? opciones : [],    variantes: variantes.length || 1,
    esServicio: esServicioCatalogo(n),
    publicado, url: publicado ? n.onlineStoreUrl : null,
  };
}
