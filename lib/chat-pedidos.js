// /lib/chat-pedidos.js
// Consulta de un pedido de la tienda web (Shopify) para el chat del sitio: estado de pago y de despacho, courier y número de seguimiento (mismos datos que entrega el bot de WhatsApp).
//
// PRIVACIDAD (regla central): en el chat no hay un teléfono verificado como en WhatsApp, así que el pedido solo se entrega si quien escribe demuestra que es suyo con el
// NÚMERO DE PEDIDO y el CORREO o el TELÉFONO con que compró (el mismo criterio de la página de estado de pedido de Shopify). Esos datos los pone el SERVIDOR, sacados de lo que el
// propio visitante escribió en esta conversación (y de su ficha): la IA no puede inventarlos ni pasarlos. Si no calzan, o el pedido no existe, la respuesta es idéntica y no se entrega
// NINGÚN dato (ni siquiera si el pedido existe). Nunca sale el nombre, el correo ni la dirección. La consulta a Shopify llega inyectada (`gql`): sin red acá, para poder probarlo.
import { normalizarNumeroPedido, ultimos9, telefonosDelPedido, datosPedidoVerificado } from './whatsapp-pedidos.js';
import { extraerContacto } from './chat-bot.js';
import { normalizarEmail } from './tickets.js';

export const MAX_PEDIDOS_POR_RESPUESTA = 2;     // consultas a Shopify que puede hacer la IA en una sola respuesta
export const MAX_PEDIDOS_POR_CONVERSACION = 4;  // y en toda la conversación (frena el probar números de pedido a ciegas)

export const INSTRUCCION_FALTA_IDENTIDAD = 'Antes de consultar necesitas validar que el pedido es suyo: pídele el correo o el WhatsApp con el que hizo la compra (si ya dio el número de pedido, no se lo pidas de nuevo) y recién cuando lo escriba vuelve a llamar a esta herramienta con el mismo número. No des ningún dato ni confirmes si el pedido existe.';
export const INSTRUCCION_NO_VALIDADO = 'No se pudo validar que este pedido sea de esta persona con los datos que entregó: NO des ningún dato del pedido ni confirmes si existe. Pídele UNA vez que revise el número de pedido y el correo o WhatsApp con el que compró; si insiste o sigue sin calzar, dile con empatía que revisaremos internamente el caso y le responderemos en unos minutos, en horario hábil. Deja escalar=true.';
export const INSTRUCCION_TOPE = 'Ya se hicieron varias consultas de pedidos en esta conversación: no consultes más. Dile con empatía que revisaremos internamente el caso y le responderemos en unos minutos, en horario hábil. Deja escalar=true.';

// Correos y teléfonos que el visitante dio en esta conversación: los de su ficha (formulario del chat o los que anotó un ejecutivo) y los que escribió en sus mensajes.
export function identidadDeConversacion({ email = null, telefono = null, mensajesVisitante = [] } = {}) {
  const emails = new Set(), telefonos = new Set();
  const sumar = (c) => { if (c?.email) emails.add(String(c.email).trim().toLowerCase()); if (c?.telefono) { const t = ultimos9(c.telefono); if (t) telefonos.add(t); } };
  sumar({ email: normalizarEmail(email), telefono });
  for (const texto of mensajesVisitante) sumar(extraerContacto(texto));
  return { emails: [...emails], telefonos: [...telefonos] };
}
export const hayIdentidad = (id) => !!id && ((id.emails || []).length > 0 || (id.telefonos || []).length > 0);

// ¿El pedido es de quien escribe? Calza el correo del pedido o alguno de sus teléfonos con lo que dio el visitante.
export function pedidoEsDeQuienEscribe(nodo, identidad) {
  if (!nodo || !hayIdentidad(identidad)) return false;
  const correo = String(nodo.email || '').trim().toLowerCase();
  if (correo && (identidad.emails || []).includes(correo)) return true;
  const tels = telefonosDelPedido(nodo);
  return (identidad.telefonos || []).some((t) => tels.includes(ultimos9(t)));
}

export function armarRespuestaPedidoChat(nodo, identidad, numero) {
  if (!pedidoEsDeQuienEscribe(nodo, identidad)) return { numero_pedido: numero || null, verificado: false, instruccion: INSTRUCCION_NO_VALIDADO };
  return datosPedidoVerificado(nodo, numero);
}

const CAMPOS = `
  fragment CamposPedidoChat on Order {
    id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus email phone
    shippingAddress { phone } billingAddress { phone }
    fulfillments(first: 5) { status displayStatus deliveredAt trackingInfo { number url company } }
  }`;

// Busca el pedido por su número (y, si no aparece, por las etiquetas BO-/FA-/NV- de la boleta, factura o nota de venta) y arma lo que ve la IA.
// `gql(query, variables)` devuelve el cuerpo de la respuesta de Shopify ({ data }). Sin correo ni teléfono del visitante NO se consulta Shopify.
export async function consultarPedidoParaVisitante(gql, numeroCrudo, identidad) {
  const n = normalizarNumeroPedido(numeroCrudo);
  if (!n) return { verificado: false, encontrado: false, instruccion: 'El número de pedido no es válido: pídele al cliente que lo revise y te lo envíe de nuevo (solo dígitos).' };
  if (!hayIdentidad(identidad)) return { numero_pedido: n, verificado: false, falta_identidad: true, instruccion: INSTRUCCION_FALTA_IDENTIDAD };
  const consulta = (filtro) => gql(`${CAMPOS} query($q: String!) { orders(first: 1, query: $q) { nodes { ...CamposPedidoChat } } }`, { q: filtro });
  let nodo = (await consulta(`name:${n}`))?.data?.orders?.nodes?.[0] || null;
  if (!nodo) nodo = (await consulta(`tag:BO-${n} OR tag:FA-${n} OR tag:NV-${n}`))?.data?.orders?.nodes?.[0] || null;
  // Un pedido que no existe y uno que no es de esta persona se responden igual (no se confirma ni se descarta nada).
  return armarRespuestaPedidoChat(nodo, identidad, n);
}

// ---------------- Flujo determinista (no depende de lo que decida el modelo) ----------------
// El modelo no siempre sigue la instrucción de pedir primero el correo (se probó en producción: respondió «revisaremos internamente» sin pedirlo). Por eso el servidor detecta el número
// de pedido, pide el correo o WhatsApp de la compra, consulta Shopify y arma la respuesta con estos textos. Los datos del seguimiento salen tal como vienen de Shopify.

// Número de pedido escrito por el cliente: «pedido 10290», «mi orden #10290», «compra n° 10290», «#10290». De 4 a 7 dígitos (así un teléfono de 9 no se confunde con un pedido).
// En el paso «pedido» del flujo guiado también vale un número suelto.
export function detectarNumeroPedido(texto, { soloDigitos = false } = {}) {
  const t = String(texto ?? '');
  let m = t.match(/(?:pedido|orden|compra|boleta|factura|n[°ºo]\.?|nro\.?|n[úu]mero)\s*(?:de\s+(?:pedido|orden|compra)\s*)?(?:n[°ºo]\.?\s*|nro\.?\s*|n[úu]mero\s*)?#?\s*(\d{4,7})(?!\d)/i);
  if (!m) m = t.match(/#\s*(\d{4,7})(?!\d)/);
  if (!m && soloDigitos) m = t.match(/(?:^|\D)(\d{4,7})(?!\d)/);
  return m ? normalizarNumeroPedido(m[1]) : null;
}

export const textoPedirIdentidad = (n) => `Para revisar el estado de tu pedido N° ${n} necesito validar que es tuyo. ¿Con qué correo o WhatsApp hiciste la compra?`;
export const textoNoValidado = (n) => `No pude validar el pedido N° ${n} con esos datos. Revisa que el número y el correo o WhatsApp sean los de la compra y escríbemelos de nuevo, o si prefieres te paso con un ejecutivo.`;
export const textoNoValidadoDerivar = (n) => `No logré validar el pedido N° ${n} con los datos que me diste, así que te paso con una persona para que lo revise.`;
export const textoSinSeguimiento = (n) => `Revisé tu pedido N° ${n} y todavía no tengo un número de seguimiento para entregarte. Voy a pasar tu caso a un ejecutivo para que lo revise y te responda.`;
export const textoRevisarPedido = (n) => `Voy a pasar tu pedido N° ${n} a un ejecutivo para que lo revise y te responda.`;
export const textoNoDisponible = (n) => `Ahora no puedo consultar el pedido N° ${n}. Te paso con un ejecutivo para que lo revise y te responda.`;
export const textoTopePedidos = () => 'Ya revisé varios pedidos en esta conversación, así que te paso con una persona para que continúe.';
export const textoNumeroInvalido = () => 'No logré leer el número de pedido. ¿Me lo escribes solo con dígitos, por ejemplo 10290?';
export function textoSeguimiento(out) {
  const bloques = (out.envios || []).map((e) => [e.courier ? `Courier: *${e.courier}*` : null, e.numero_seguimiento ? `Número de seguimiento: ${e.numero_seguimiento}` : null, e.enlace ? `Seguimiento: ${e.enlace}` : null, e.entregado ? 'Según el courier, ya figura entregado.' : null].filter(Boolean).join('\n'));
  return `Revisé tu pedido N° ${out.numero_pedido}: ya salió con el courier.\n\n${bloques.join('\n\n')}\n\nNo puedo asegurarte una fecha de llegada: el courier la informa en ese enlace.`;
}

// Para la revisión de la respuesta: los enlaces y números de seguimiento que SÍ vinieron de Shopify (así el courier y su enlace no se marcan como «no verificados»),
// y la auditoría sin datos personales (qué pedido se consultó, si se verificó y si tenía seguimiento).
export function resumenPedidosChat(pedidosVistos = []) {
  return {
    urlsExtra: pedidosVistos.flatMap((p) => (p.envios || []).map((e) => e.enlace)).filter(Boolean),
    seguimientos: [...pedidosVistos.flatMap((p) => (p.envios || []).map((e) => e.numero_seguimiento)), ...pedidosVistos.map((p) => p.numero_pedido)].filter(Boolean),
    auditoria: pedidosVistos.map((p) => ({ numero: p.numero_pedido || null, verificado: !!p.verificado, seguimiento: !!p.tiene_seguimiento, falta_identidad: !!p.falta_identidad })),
  };
}
