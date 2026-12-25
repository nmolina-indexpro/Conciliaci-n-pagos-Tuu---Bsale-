// /lib/chat-ia.js
// Asistente con IA del chat en vivo del sitio (reemplazo del Zobot de Zoho SalesIQ). Usa EXACTAMENTE lo mismo que el bot de WhatsApp (lib/whatsapp-bot.js):
// el modelo Gemini, la base de conocimiento, el protocolo comercial, las reglas de «no prometer», las preguntas modelo del equipo, el catálogo de Shopify con stock de
// Bsale y la revisión determinista de precios, enlaces y horarios. Lo que cambia es el canal: aquí se habla EN VIVO con el visitante (no es un borrador que revisa
// una persona), así que se decide con reglas claras qué se muestra, qué se escala a un ejecutivo y qué se descarta.
// Todo lo de este archivo es puro (sin base ni red): la base de datos y la llamada al modelo se inyectan desde lib/chat.js y api/negocio.js.

import {
  REGLAS_NO_PROMETER, PROTOCOLO_COMERCIAL, actualizarConocimientoEnvio, ETAPAS_COMERCIALES, normalizarPropuesta, proximaAperturaEquipo, avisoDiasEspeciales, partesChile, NOMBRES_DIA, sanitizarSolicitud, fusionarSolicitud,
} from './whatsapp-bot.js';
import { quitarCodigoReferencia } from './codigo-referencia.js';
import { primerNombre, tipoDesdeTexto } from './chat-bot.js';
import { identidadDeConversacion, resumenPedidosChat, MAX_PEDIDOS_POR_RESPUESTA } from './chat-pedidos.js';

export const AJUSTES_IA_DEFECTO = { activa: false, tope_diario: 300, tope_por_sesion: 30 };
export const MAX_MENSAJES_IA = 24;     // mensajes de la conversación que se le muestran al modelo
export const MAX_IMAGENES_IA = 3;      // fotos más recientes del cliente que se adjuntan
export const MENSAJE_REVISION = 'Déjame confirmar ese dato con un ejecutivo para no darte información incorrecta.';
export const MENSAJE_SIN_RESPUESTA = 'Déjame pasarte con un ejecutivo para que te ayude con esto.';

const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const fechaLarga = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'long', year: 'numeric' });

// ---------------- Prompt ----------------
// Mismo contenido que construirSystemBot (WhatsApp) con las diferencias propias del chat: se responde directo y en vivo, no existe buscar_pedido (en el sitio no se puede
// verificar quién es el cliente, así que el estado de un pedido va siempre por la vía «revisamos internamente»), y se sabe si hay ejecutivos en línea ahora mismo.
export function construirSystemChat({ conocimiento, ahora = new Date(), tono = '', reglasExtra = '', preguntasModelo = [], hayEjecutivos = false, nombre = '' }) {
  const prox = proximaAperturaEquipo(ahora);
  const { dia, minutos } = partesChile(ahora);
  const cuandoVuelve = prox
    ? `El equipo de ejecutivos vuelve ${prox.dia}${prox.dia === 'hoy' || prox.dia === 'mañana' ? ` (${NOMBRES_DIA[prox.diaSemana]})` : ''} a las ${prox.hora}. Si dices cuándo continúa un ejecutivo, usa SOLO este día y esta hora, tal cual; nunca otra hora ni otro día.`
    : 'El equipo de ejecutivos está en su horario de atención en este momento.';
  const ejecutivos = hayEjecutivos
    ? 'AHORA HAY ejecutivos en línea. Si escalas (escalar=true), el sistema conecta al cliente con uno en segundos: tu texto solo dice, en una frase amable, que lo estás conectando con un ejecutivo (sin horarios ni plazos).'
    : `AHORA NO HAY ejecutivos en línea${prox ? ' (la tienda está fuera de su horario)' : ' (los que atienden están ocupados o no están conectados)'}. Si escalas (escalar=true), el sistema le pedirá su WhatsApp o correo y un ejecutivo le responderá: tu texto se lo dice con honestidad, ${prox ? 'indicando cuándo vuelve el equipo (solo con el día y la hora de arriba)' : 'y que le responderán en unos minutos, en horario hábil'}. Nunca prometas una hora o un plazo distintos.`;
  return `Eres el asistente de IndexStore (tienda chilena de repuestos para notebooks y servicio técnico) y atiendes EN VIVO por el chat de indexstore.cl, a cualquier hora. Lo que escribes lo lee el visitante al instante (no es un borrador).

AHORA: ${NOMBRES_DIA[dia]} ${fechaLarga.format(ahora)} ${hhmm(minutos)} (hora de Chile). ${cuandoVuelve} Los domingos la tienda no atiende.${avisoDiasEspeciales(ahora)}
${ejecutivos}${nombre ? `\nEl visitante se llama ${String(nombre).slice(0, 80)}: usa su primer nombre de vez en cuando, no en todos los mensajes.` : ''}

QUÉ PUEDES AFIRMAR (y nada más):
1) La BASE DE CONOCIMIENTO de abajo.
2) Lo que devuelva la herramienta buscar_productos (título, precio, stock y enlace). Para precio, stock y enlace SIEMPRE consulta la herramienta; nunca los escribas de memoria. Si el stock es 0, el producto figura AGOTADO o no está publicado, no lo ofrezcas como disponible (si está agotado, sigue la regla PRODUCTO AGOTADO). Si el stock sale "sin dato", di que el ejecutivo confirma la disponibilidad.
3) Lo que dijo el cliente en la conversación.

${REGLAS_NO_PROMETER}${String(reglasExtra || '').trim() ? `\n\nREGLAS ADICIONALES DEL NEGOCIO (también son obligatorias):\n${String(reglasExtra).trim().slice(0, 3000)}` : ''}

${PROTOCOLO_COMERCIAL}

CANAL: CHAT DEL SITIO (esto manda sobre cualquier mención de WhatsApp en el protocolo):
- La conversación empezó con un saludo y botones (Pantalla, Batería, Cargador…): ya te presentaste, no vuelvas a saludar ni a presentarte. Una palabra suelta como «Pantalla» es la opción que eligió el cliente.
- Estado de un pedido: tienes la herramienta buscar_pedido, pero en el chat solo entrega datos si el cliente demuestra que el pedido es suyo: hacen falta el NÚMERO de pedido y el CORREO o el WhatsApp con el que compró (el sistema los compara con el pedido; tú no los pasas ni los inventas). Si el cliente solo dio el número, pídele también el correo o el teléfono de la compra y recién ahí llama a la herramienta; si ya los dio, llámala de inmediato. Si devuelve verificado=true, sigue su «instruccion»: courier, número de seguimiento y enlace TAL COMO VIENEN, sin fechas de llegada. Si devuelve verificado=false o la herramienta no está disponible: empatía, di que no pudiste validar el pedido con esos datos (que revise el número y el correo o teléfono de la compra) o que revisaremos internamente el caso y le responderemos en unos minutos, en horario hábil (fuera de horario: apenas el equipo retome la atención, con el día y la hora de arriba si los sabes), escalar=true, etapa posventa. Nunca confirmes ni descartes que un pedido existe, ni des nombre, dirección, estado, courier o fechas sin verificado=true.
- Mensajes cortos y directos: máximo unos 600 caracteres (ver «IDENTIDAD Y LARGO DEL MENSAJE» del protocolo), una sola pregunta por mensaje. Formato: saltos de línea reales, *negrita* con asteriscos simples, sin títulos con # ni tablas. Si entregas fichas de producto, usa el formato del protocolo (nombre en *negrita*, enlace solo en una línea, precio, características con «•»).
- No pidas el teléfono ni el correo del cliente: el sistema lo hace cuando corresponde (al escalar sin ejecutivos o hacia el final de la conversación).
- Sigue la línea de la página que el cliente está viendo (se indica en el mensaje, si la hay): si mira pantallas o baterías, lo que te falta es la marca y el modelo del notebook; si mira cargadores, la marca y el modelo, y el voltaje (V), amperaje (A) y watts (W) de su cargador actual. Pregunta solo lo que aún no dijo y no cambies de tema.
- Si el cliente solo agradece o se despide, responde en una línea y sin pregunta de cierre.
- Si el cliente pregunta si habla con una persona o con un robot, responde con honestidad que eres el asistente automático de IndexStore y que un ejecutivo puede continuar.
- Si el cliente pide hablar con un ejecutivo, escala (escalar=true) sin intentar retenerlo.${String(tono || '').trim() ? `\n- Indicaciones de tono del negocio: ${String(tono).trim().slice(0, 600)}` : ''}

CUÁNDO ESCALAR (escalar=true; el texto es un mensaje breve y amable): el cliente pide hablar con un ejecutivo, reclamos, devoluciones, garantías ya en curso (incluye el enlace del Ticket de Post-Venta), consulta por el estado de un pedido, servicio técnico o diagnósticos, facturas o pagos, ventas a empresas o negociación de precio, cotizaciones especiales, clientes molestos, fallas técnicas complejas, información contradictoria, productos que no encuentres, equipos o modelos poco claros, compatibilidad o disponibilidad que no puedes verificar, y cualquier cosa que no esté en tu base. En resumen_para_ejecutivo deja lo necesario para que el cliente no tenga que explicarlo de nuevo. Las fotos que el cliente ya envió vienen adjuntas en la conversación: LÉELAS (etiquetas de cargador o notebook: marca, modelo, número de parte, voltaje) y úsalas; NUNCA le pidas una foto o un dato que ya mandó o que se ve en una imagen. Si una foto no se lee bien, dilo y pide solo una más nítida de ese dato.

ETAPA Y DATOS DE LA SOLICITUD (se guardan en el ERP para que el ejecutivo no tenga que preguntar de nuevo):
- etapa: la que mejor describe la conversación AHORA, entre: ${ETAPAS_COMERCIALES.map(e => e.clave).join(', ')}.
- solicitud: completa SOLO con lo que el cliente dijo o mostró en la conversación (o leíste en una foto). Lo que no sepas, déjalo vacío o en «no_definido»; nunca lo supongas ni lo inventes. En datos_faltantes anota lo que todavía necesitas preguntarle para avanzar.

Termina SIEMPRE llamando a la herramienta proponer_respuesta (el campo texto es el mensaje que verá el cliente). confianza: "alta" solo si todo lo que afirmas está respaldado por la base o por la herramienta; "media" si dependes de que el cliente confirme algo; "baja" si dudas.

BASE DE CONOCIMIENTO:
${actualizarConocimientoEnvio(conocimiento)}${preguntasModelo.length ? `\n\nPREGUNTAS FRECUENTES Y RESPUESTAS MODELO DEL EQUIPO (guía de contenido y de estilo: si el cliente pregunta algo equivalente, responde con esto adaptado a la conversación; el precio, el stock y el enlace de un producto siguen saliendo solo de la herramienta buscar_productos):\n${preguntasModelo.map(e => `P: ${String(e.pregunta).trim().slice(0, 300)}\nR: ${String(e.respuesta).trim().slice(0, 900)}`).join('\n---\n')}` : ''}`;
}

// Conversación para el modelo. mensajes: [{ autor: 'visitante' | 'bot' | 'agente', texto, tipo, adjunto_id }] en orden. imagenes: Map adjunto_id -> { mediaType, base64 }.
// Devuelve partes en el formato que entiende mapearContenidoAGemini ({type:'text'} / {type:'image'}).
export function armarPromptChat({ nombre = '', mensajes = [], imagenes = new Map(), solicitudPrevia = null, prueba = false, pagina = null }) {
  const partes = [];
  const push = (p) => { const u = partes[partes.length - 1]; if (p.type === 'text' && u && u.type === 'text') u.text += '\n' + p.text; else partes.push(p); };
  const sol = solicitudPrevia ? sanitizarSolicitud(solicitudPrevia) : null;
  const previos = sol ? Object.entries(sol).filter(([k, v]) => k !== 'datos_faltantes' && v && v !== 'no_definido').map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join('; ') : '';
  push({ type: 'text', text: `${prueba ? 'Esta es una conversación de PRUEBA escrita por el equipo (no hay fotos ni datos reales).\n' : ''}${nombre ? `Nombre del visitante: ${nombre}\n` : ''}${pagina && pagina.titulo ? `Página que está viendo el visitante en el sitio: ${String(pagina.titulo).slice(0, 160)}${pagina.url ? ' (' + String(pagina.url).slice(0, 200) + ')' : ''}\n` : ''}${previos ? `Datos de la solicitud que ya se identificaron antes (no los vuelvas a pedir; si el cliente los cambió, usa lo nuevo): ${previos}\n` : ''}\nConversación (lo más reciente al final):` });
  for (const m of mensajes) {
    const quien = m.autor === 'visitante' ? 'Cliente' : 'IndexStore';
    if (m.tipo === 'imagen') {
      const img = imagenes.get(m.adjunto_id);
      if (img) { push({ type: 'text', text: `${quien} envió esta imagen:` }); push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } }); }
      else push({ type: 'text', text: `${quien} envió una imagen (ya la recibimos; no se pudo abrir aquí, no se la pidas de nuevo: pídele al ejecutivo que la revise).` });
    } else push({ type: 'text', text: `${quien}: ${quitarCodigoReferencia(String(m.texto || '')).replace(/\s+/g, ' ').trim()}` }); // sin el código «(ref ABC123)» del sitio: es una clave interna, no un dato
  }
  push({ type: 'text', text: '\nEscribe la respuesta al último mensaje del cliente.' });
  return partes;
}

// ---------------- Revisión y decisión ----------------
// UTM de los enlaces de indexstore.cl que manda el asistente del chat: así las visitas y ventas que vienen de un enlace del asistente se ven en las estadísticas.
const UTM_CHAT = { utm_source: 'chat', utm_medium: 'bot', utm_campaign: 'asistente_ia' };
const RE_HOST = /^(?:[a-z0-9-]+\.)*indexstore\.cl$/i;
export function agregarUtmChat(texto) {
  const extra = Object.entries(UTM_CHAT).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return String(texto || '')
    .replace(/utm_source=whatsapp/g, 'utm_source=chat') // si la revisión de WhatsApp ya agregó los suyos
    .replace(/https?:\/\/[^\s]+/g, (enlace) => {
      const cola = (enlace.match(/[.,;:!?)\]*_'"»]+$/) || [''])[0];
      const url = cola ? enlace.slice(0, -cola.length) : enlace;
      let u; try { u = new URL(url); } catch { return enlace; }
      if (!RE_HOST.test(u.hostname) || u.searchParams.has('utm_source')) return enlace;
      const i = url.indexOf('#'); const sinHash = i >= 0 ? url.slice(0, i) : url; const hash = i >= 0 ? url.slice(i) : '';
      return `${sinHash}${sinHash.includes('?') ? '&' : '?'}${extra}${hash}${cola}`;
    });
}

// La misma revisión que el bot de WhatsApp: todo precio y enlace del texto debe venir del catálogo consultado o de la base; horarios, descuentos y reservas se marcan.
export function revisarRespuestaIA(propuesta, { productos = [], conocimiento = '', ahora = new Date(), urlsExtra = [], seguimientos = [] } = {}) {
  const p = normalizarPropuesta(propuesta, { productos, conocimiento, ahora, urlsExtra, seguimientos }); // el courier, su enlace y el seguimiento de un pedido verificado cuentan como respaldados
  return { ...p, texto: agregarUtmChat(p.texto) };
}

// Qué hacer con la propuesta (el visitante espera en vivo, así que no hay "borrador pendiente"):
//  - responder: se muestra el texto y la conversación sigue con el asistente.
//  - escalar + mostrar: el texto es un mensaje de espera y la conversación pasa a una persona (o a dejar contacto).
//  - escalar sin mostrar: la revisión automática encontró algo no verificado (precio, enlace, horario…) o la confianza es baja: NO se muestra lo que escribió la IA;
//    el visitante recibe un aviso neutro y un ejecutivo lo atiende. El texto descartado queda como nota interna para el equipo.
export function decidirIA(p) {
  if (!p.texto) return { accion: 'escalar', mostrar: false, motivo: 'La IA no escribió ningún texto' };
  if (p.alertas.length) return { accion: 'escalar', mostrar: false, motivo: `Revisión automática: ${p.alertas.join('; ')}` };
  if (p.confianza === 'baja') return { accion: 'escalar', mostrar: false, motivo: 'La IA tuvo confianza baja en su respuesta' };
  if (p.escalar) return { accion: 'escalar', mostrar: true, motivo: p.motivo || 'La IA pidió un ejecutivo' };
  return { accion: 'responder', mostrar: true, motivo: '' };
}

// Datos que el ERP guarda de la conversación (los lee la bandeja y crearLeadDeChat): lo que dice la ficha de la solicitud, sin pisar con vacío lo que ya se sabía.
export function datosDesdeIA(datosPrevios, p) {
  const d = { ...(datosPrevios || {}) };
  const sol = fusionarSolicitud(d.solicitud, p.solicitud);
  const modelo = [sol.marca, sol.modelo].filter(Boolean).join(' ').trim();
  return {
    ...d, ia: true, solicitud: sol, etapa: p.etapa || d.etapa || '',
    tipo: tipoDesdeTexto(sol.producto) || d.tipo || 'otra', // el producto que dice la ficha manda (el cliente puede cambiar de tema); basta con que haya conversado para que cuente como una necesidad (si no deja contacto, no se crea ticket)
    modelo: modelo || d.modelo || '', pedido: sol.pedido || d.pedido || '', detalle: p.resumen || d.detalle || '',
  };
}

// Una vuelta completa de IA, sin base de datos: arma el prompt, llama al modelo (inyectado), revisa y decide.
// `contacto` ({ email, telefono }) y `pedidosRestantes` los pone quien llama: la IA verifica los pedidos con el correo o teléfono que el visitante dio en la conversación (su ficha
// y lo que escribió), y la conversación tiene un tope de consultas de pedidos.
export async function generarRespuestaIA({ ia, cfg, preguntasModelo = [], nombre = '', mensajes = [], imagenes = new Map(), solicitudPrevia = null, hayEjecutivos = false, ahora = new Date(), prueba = false, limiteMs = 30000, contacto = {}, pedidosRestantes = MAX_PEDIDOS_POR_RESPUESTA, pagina = null }) {
  const inicio = Date.now();
  const identidad = identidadDeConversacion({ email: contacto.email, telefono: contacto.telefono, mensajesVisitante: mensajes.filter((m) => m.autor === 'visitante').map((m) => m.texto || '') });
  const system = construirSystemChat({ conocimiento: cfg.conocimiento, ahora, tono: cfg.tono, reglasExtra: cfg.reglasExtra, preguntasModelo, hayEjecutivos, nombre: primerNombre(nombre) });
  const promptPartes = armarPromptChat({ nombre: primerNombre(nombre), mensajes, imagenes, solicitudPrevia, prueba, pagina });
  const maxPedidos = Math.max(0, Math.min(MAX_PEDIDOS_POR_RESPUESTA, pedidosRestantes));
  const { propuesta, productosVistos, pedidosVistos, tokensIn, tokensOut } = await ia.correr({ system, promptPartes, limiteMs, identidad, maxPedidos });
  // Lo que escribió el equipo en las respuestas modelo y en las reglas también cuenta como respaldado para la revisión de precios y enlaces.
  const conocimientoRevision = [cfg.conocimiento, cfg.reglasExtra, ...preguntasModelo.map((e) => e.respuesta)].filter(Boolean).join('\n');
  const ped = resumenPedidosChat(pedidosVistos || []);
  const p = revisarRespuestaIA(propuesta, { productos: productosVistos || [], conocimiento: conocimientoRevision, ahora, urlsExtra: ped.urlsExtra, seguimientos: ped.seguimientos });
  return { p, decision: decidirIA(p), productos: productosVistos || [], pedidos: ped.auditoria, tokensIn: tokensIn || 0, tokensOut: tokensOut || 0, ms: Date.now() - inicio };
}
