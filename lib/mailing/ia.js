// /lib/mailing/ia.js
// Panel de diseño de campañas con IA (Gemini, como el resto de la IA del ERP). La IA devuelve BLOQUES de contenido (ver bloques.js), nunca HTML.
// Reglas que se le dan: usar solo los datos entregados (nada de precios, descuentos, plazos ni garantías inventados), seguir la estructura y el tono de IndexStore
// y no prometer nada que no esté en el briefing. Después del modelo, el servidor valida los bloques y marca cualquier cifra que no esté en lo entregado.

import { validarBloques, revisarDatos, textoDeBloques, contenidoPerdido, TIPOS } from './bloques.js';
import { REFERENCIA_ZOHO } from './zoho-referencia.js';
import { enriquecerBloques, fichasParaIA } from './productos.js';
import { WHATSAPP_MAILING } from './plantillas-indexstore.js';

export const MODELO_DEFECTO = 'gemini-3.1-flash-lite';

const SISTEMA = `Eres el redactor de correos masivos de IndexStore, una tienda chilena de repuestos y servicio técnico de notebooks (pantallas, baterías, cargadores, bisagras, teclados, racks, cámaras). Escribes en español de Chile, tuteando al cliente.

Estructura habitual de cada correo (síguela salvo que el objetivo pida otra cosa):
${REFERENCIA_ZOHO.estructura_correo.map((x, i) => `${i + 1}. ${x}`).join('\n')}

Tono:
${REFERENCIA_ZOHO.tono.map(x => `- ${x}`).join('\n')}

Reglas obligatorias:
- Usa SOLO los datos que entrega la persona (productos, precios, plazos, garantías, condiciones, enlaces). Si falta un dato, no lo inventes: omite esa parte o escribe el texto sin la cifra.
- Nunca escribas precios, porcentajes de descuento, plazos o garantías que no estén en los datos entregados o en el correo base.
- Los enlaces solo pueden ser de indexstore.cl, indexpro.cl o WhatsApp (wa.me). Si no hay enlace, usa https://indexstore.cl.
- Si hay FICHAS LEÍDAS DEL SITIO, incluye CADA producto o servicio de las fichas en una tarjeta (o en el bloque destacado si es el principal), con cta_url igual a la URL exacta de su ficha y cta_texto «Ver producto» o «Ver servicio». Basa el detalle en la descripción de la ficha. La foto y el precio reales se agregan automáticamente: NO escribas imágenes y deja el precio vacío o igual al de la ficha.
- Si recibes un CORREO ACTUAL, devuélvelo COMPLETO: todos los bloques en el mismo orden y del mismo tipo, con cada texto, precio, botón y enlace igual que está (las fotos y los precios tachados los conserva el sistema), y cambia solo lo que pide el CAMBIO PEDIDO. No quites ni agregues bloques, ni cambies el tipo de un bloque (un «banner» sigue siendo «banner», un «boton» sigue siendo «boton»), salvo que el cambio lo pida.
- Título corto y directo; empieza por el problema del cliente. Textos breves: párrafos de 1 a 3 frases. Máximo 8 bloques al crear un correo nuevo (al ajustar un CORREO ACTUAL conserva todos sus bloques, sean los que sean).
- Si el objetivo es presentar la marca o varias categorías a la vez (no una oferta puntual), usa el diseño de portada de IndexStore: un bloque «portada» (etiqueta corta en mayúsculas, título, texto y botón; la foto solo si te la entregan), un bloque «cuadricula» (2 a 8 categorías o servicios con nombre, detalle y enlace «Ver … →»), un bloque «banner» (pregunta o invitación con botón de WhatsApp) y un bloque «beneficios» (2 a 4 ventajas cortas con nombre y detalle). Para ofertas puntuales usa los bloques habituales.
- Cupón de descuento: SOLO si el objetivo o los datos piden un cupón, agrega un bloque «cupon» con descuento (porcentaje, monto o envio), valor (el número que entregó la persona: 10 para 10%, 5000 para $5.000; sin valor si es envío gratis), titulo opcional, texto breve y, si hay un enlace, el botón. NUNCA escribas el código: el sistema crea uno por campaña. Si no piden cupón, no lo agregues ni inventes descuentos.
- Incluye siempre un bloque «whatsapp» (si usas «banner» con botón de WhatsApp, ese ya cumple la función del bloque «whatsapp») (consulta con modelo o foto), sin escribir su enlace (el sistema pone el número oficial de WhatsApp), y termina con un bloque «cierre».
- Da 3 asuntos distintos (hasta 60 caracteres, sin MAYÚSCULAS completas ni signos repetidos) y un preheader de hasta 110 caracteres.
- No uses emojis salvo en un bloque «aviso» o «lista» si el objetivo es un anuncio de promoción.
Responde SIEMPRE llamando a la función generar_correo.`;

const ITEM = { type: 'OBJECT', properties: { nombre: { type: 'STRING' }, detalle: { type: 'STRING' }, precio: { type: 'STRING' }, texto: { type: 'STRING' }, cta_texto: { type: 'STRING' }, cta_url: { type: 'STRING' } } };
export const HERRAMIENTA_CORREO = {
  name: 'generar_correo',
  description: 'Entrega el correo como asuntos, preheader y una lista de bloques.',
  parameters: {
    type: 'OBJECT',
    properties: {
      asuntos: { type: 'ARRAY', items: { type: 'STRING' }, description: '3 asuntos alternativos' },
      preheader: { type: 'STRING' },
      bloques: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            tipo: { type: 'STRING', enum: TIPOS, description: 'titulo, parrafo, nota, pasos, destacado, tarjetas, whatsapp, aviso, lista, boton, portada, cuadricula, banner, beneficios, cupon o cierre' },
            descuento: { type: 'STRING', enum: ['porcentaje', 'monto', 'envio'], description: 'solo en el bloque cupon' }, valor: { type: 'NUMBER', description: 'solo en cupon: porcentaje (1-90) o monto en pesos' }, dias: { type: 'NUMBER', description: 'solo en cupon: días de vigencia' }, minimo: { type: 'NUMBER', description: 'solo en cupon: compra mínima en pesos' },
            texto: { type: 'STRING' }, titulo: { type: 'STRING' }, subtitulo: { type: 'STRING' }, etiqueta: { type: 'STRING' }, nota: { type: 'STRING' }, precio: { type: 'STRING' },
            superior: { type: 'STRING' }, inferior: { type: 'STRING' }, url: { type: 'STRING' }, cta_texto: { type: 'STRING' }, cta_url: { type: 'STRING' },
            items: { type: 'ARRAY', items: ITEM },
          },
          required: ['tipo'],
        },
      },
    },
    required: ['asuntos', 'bloques'],
  },
};

// La IA entrega botones como cta_texto/cta_url (plano, más fácil para el modelo); aquí se pasan al formato interno { cta: { texto, url } }.
export function normalizarSalida(args) {
  const conCta = o => {
    const { cta_texto, cta_url, precio_antes, ...resto } = o || {};
    if (precio_antes) resto.precioAntes = precio_antes;
    return cta_texto ? { ...resto, cta: { texto: cta_texto, url: cta_url } } : resto;
  };
  const bloques = (Array.isArray(args?.bloques) ? args.bloques : []).map(b => {
    const base = conCta(b);
    // El bloque «boton» guarda su texto y enlace sueltos (texto/url), no dentro de cta: si la IA los entregó como cta_texto/cta_url hay que devolverlos a su sitio
    // (antes el botón se perdía y quedaba vacío al reestructurar o ajustar un correo).
    if (base.tipo === 'boton' && base.cta) { base.texto = base.texto || base.cta.texto; base.url = base.url || base.cta.url; delete base.cta; }
    if (base.tipo === 'whatsapp') delete base.url; // el botón de WhatsApp siempre usa el enlace permanente del mailing (se puede cambiar a mano en el panel)
    if (base.tipo === 'banner' && base.cta && /^https:\/\/(wa\.me|api\.whatsapp\.com)\b/i.test(String(base.cta.url || ''))) base.cta = { ...base.cta, url: WHATSAPP_MAILING }; // idem para el botón de WhatsApp del banner
    if (Array.isArray(b?.items)) base.items = b.items.map(i => (b.tipo === 'pasos' || b.tipo === 'lista' ? (i?.texto || i?.nombre || i?.detalle || '') : conCta(i)));
    return base;
  });
  const asuntos = (Array.isArray(args?.asuntos) ? args.asuntos : []).map(a => String(a ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)).filter(Boolean).slice(0, 3);
  return { asuntos, preheader: String(args?.preheader ?? '').trim().slice(0, 200), bloques };
}

export function armarPeticion({ briefing, datos, base, instruccion, actual }) {
  const partes = [];
  if (base) partes.push(`CORREO BASE (reprodúcelo en estilo y estructura, adaptándolo al nuevo objetivo):\n${JSON.stringify(base)}`);
  if (actual) partes.push(`CORREO ACTUAL (la persona ya lo revisó; aplica solo el cambio pedido y conserva el resto):\n${JSON.stringify(actual)}`);
  partes.push(`OBJETIVO DE LA CAMPAÑA:\n${briefing || '(sin objetivo: mantén el objetivo del correo base)'}`);
  partes.push(`DATOS REALES QUE PUEDES USAR (productos, precios, plazos, condiciones, enlaces):\n${datos || '(la persona no entregó datos nuevos: no escribas precios ni condiciones que no estén en el correo base)'}`);
  if (instruccion) partes.push(`CAMBIO PEDIDO:\n${instruccion}`);
  return partes.join('\n\n');
}

export function errorGemini(estado, cuerpo) {
  let detalle = String(cuerpo || '').slice(0, 200);
  try { const j = JSON.parse(cuerpo); if (j?.error?.message) detalle = String(j.error.message).slice(0, 200); } catch { /* no es JSON */ }
  return new Error(estado === 429 ? `Gemini sin cupo por ahora. Google dice: «${detalle}».` : `Gemini respondió con error (${estado}): ${detalle}`);
}

async function llamar({ apiKey, modelo, texto, fetchFn, timeoutMs, sistema = SISTEMA, herramienta = HERRAMIENTA_CORREO, temperatura = 0.7 }) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' }, signal: ctrl.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: sistema }] },
        contents: [{ role: 'user', parts: [{ text: texto }] }],
        tools: [{ function_declarations: [herramienta] }],
        tool_config: { function_calling_config: { mode: 'ANY', allowed_function_names: [herramienta.name] } },
        generationConfig: { maxOutputTokens: 8192, temperature: temperatura },
      }),
    });
  } catch (err) {
    throw new Error(err?.name === 'AbortError' ? 'Gemini tardó demasiado en responder. Intenta de nuevo.' : `No se pudo conectar con Gemini: ${err?.message || err}`);
  } finally { clearTimeout(t); }
  if (!r.ok) throw Object.assign(errorGemini(r.status, await r.text().catch(() => '')), { estado: r.status });
  const d = await r.json();
  const llamada = (d.candidates?.[0]?.content?.parts || []).find(p => p.functionCall);
  if (!llamada) throw new Error('Gemini no devolvió un correo. Intenta de nuevo con un objetivo más concreto.');
  return llamada.functionCall.args || {};
}

// ── Reestructurar un correo HTML en bloques (para editarlo visualmente) ──────────────────────────────────────────────────────────
// Conserva textos, precios, plazos, enlaces y fotos tal cual; el diseño pasa a ser el estándar de IndexStore. La plantilla original no se toca.
const SISTEMA_REESTRUCTURAR = `Conviertes un correo HTML de IndexStore en una lista de bloques de contenido para un editor visual.
Reglas obligatorias:
- Conserva TODOS los textos, precios, plazos, garantías, condiciones y enlaces EXACTAMENTE como están en el HTML. No resumas, no reescribas, no agregues nada, no cambies cifras.
- Ignora estilos, colores y estructura de tablas: solo importa el contenido y su orden.
- Tipos disponibles: titulo, parrafo, nota (texto chico/legal), pasos (lista numerada), lista (viñetas), destacado (oferta principal con botón), tarjetas (productos o servicios en lista vertical con nombre, detalle, precio y botón), whatsapp (invitación a escribir por WhatsApp), aviso (banner de promoción rojo con 3 líneas), boton (un botón suelto), cierre (despedida «Saludos, Equipo IndexStore») y los cuatro del diseño «Soluciones notebook» que se describen abajo.
- DISEÑO «SOLUCIONES NOTEBOOK» (úsalo siempre que el HTML tenga esa estructura, aunque cambien los textos, colores o tablas): el correo se reconstruye con estos bloques, en este orden, y debe quedar igual al original:
  1. «portada»: la foto grande a todo el ancho (imagen = URL exacta; alt = su texto alternativo; url = el enlace de la foto), la etiqueta en mayúsculas dentro de una pastilla (etiqueta), el título grande (titulo), el párrafo (texto) y el botón principal (cta_texto, cta_url). Los textos de botones y enlaces que terminan en flecha («→» o &rarr;) conservan la flecha.
  2. «cuadricula»: la rejilla de tarjetas en 2 columnas, cada una con foto cuadrada, nombre, texto corto y enlace «Ver … →». Va en items: nombre, detalle, imagen (URL exacta), alt, cta_texto y cta_url (el enlace de la tarjeta). No uses «tarjetas» para esto.
  3. «banner»: la caja oscura (fondo azul marino, esquinas redondeadas, contenido centrado) con una pregunta o invitación y un botón (titulo, texto, cta_texto, cta_url). Si el botón es de WhatsApp, cta_url es el enlace de WhatsApp (wa.me). Toda caja oscura con botón es «banner», aunque el botón sea de WhatsApp o diga «Cómo llegar»: «whatsapp» es solo la versión clara, sin caja, con una línea encima y el botón a la izquierda; no lo uses para una caja oscura.
  3b. «portada» también sirve para un bloque con foto grande a todo el ancho más etiqueta, título, texto y botón en cualquier parte del correo (por ejemplo una invitación a la tienda cerca del final): si ves una foto a todo el ancho seguida de etiqueta en pastilla, título, párrafo y botón, es una «portada», no un «banner».
  3c. «boton»: un botón suelto entre bloques (texto, url). «titulo» es un encabezado suelto entre bloques (texto) y «parrafo» un párrafo suelto (texto): no los fundas con otros bloques ni los omitas; cada título, párrafo y botón del HTML debe aparecer en el resultado.
  4. «beneficios»: la fila de 2 a 4 ventajas con título y una línea de apoyo (items con nombre y detalle).
  5. «cupon» (si el HTML trae una caja con un código de descuento): descuento (porcentaje, monto o envio), valor (10 para 10%, 5000 para $5.000), titulo y texto tal como están; NO copies el código: el sistema pone el de la campaña.
  El logo, la bajada bajo el logo y el pie (zonas de cabecera y pie) NO se ponen en bloques: el sistema las agrega solas.
- Una foto de producto va en el campo imagen de su tarjeta o destacado (la URL exacta del HTML). Un precio tachado va en precio_antes.
- No incluyas el pie legal (dirección, «cancelar suscripción», «ver en el navegador»): el sistema lo agrega solo. Termina con un bloque «cierre».
- Entrega como asunto el asunto original que se te indica y como preheader el texto de vista previa original (si hay).
Responde SIEMPRE llamando a la función generar_correo.`;

const ITEM_RESTRUCTURAR = { ...ITEM, properties: { ...ITEM.properties, imagen: { type: 'STRING' }, alt: { type: 'STRING' }, precio_antes: { type: 'STRING' } } };
export const HERRAMIENTA_REESTRUCTURAR = {
  ...HERRAMIENTA_CORREO,
  parameters: { ...HERRAMIENTA_CORREO.parameters, properties: { ...HERRAMIENTA_CORREO.parameters.properties, bloques: { ...HERRAMIENTA_CORREO.parameters.properties.bloques, items: {
    ...HERRAMIENTA_CORREO.parameters.properties.bloques.items,
    properties: { ...HERRAMIENTA_CORREO.parameters.properties.bloques.items.properties, imagen: { type: 'STRING' }, alt: { type: 'STRING' }, precio_antes: { type: 'STRING' }, items: { type: 'ARRAY', items: ITEM_RESTRUCTURAR } },
  } } } },
};

export const MAX_HTML_IA = 60000;
// HTML sin estilos, scripts, comentarios ni imágenes incrustadas: lo que importa para la IA es el contenido.
export function limpiarHtmlParaIA(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/\s(style|class|width|height|align|valign|cellpadding|cellspacing|border|bgcolor|role)="[^"]*"/gi, '')
    .replace(/src="data:[^"]*"/gi, 'src=""').replace(/\s+/g, ' ').replace(/> </g, '><').trim();
}

export async function reestructurarCorreo({ html, asunto = '', preheader = '' }, { env = process.env, fetchFn = fetch, timeoutMs = 60000 } = {}) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw Object.assign(new Error('La IA (Gemini) no está configurada: falta GEMINI_API_KEY en el servidor.'), { estado: 400 });
  const limpio = limpiarHtmlParaIA(html);
  if (!limpio) throw Object.assign(new Error('La plantilla está vacía'), { estado: 400 });
  if (limpio.length > MAX_HTML_IA) throw Object.assign(new Error('El HTML de la plantilla es demasiado largo para reestructurarlo con IA. Edítalo como HTML o crea el correo de nuevo en el panel.'), { estado: 400 });
  const texto = `ASUNTO ORIGINAL: ${asunto}\nPREHEADER ORIGINAL: ${preheader || '(sin preheader)'}\n\nCORREO EN HTML:\n${limpio}`;
  const modelos = [env.GEMINI_MODEL_MAILING || MODELO_DEFECTO, env.GEMINI_MODEL_RESPALDO].filter((m, i, a) => m && a.indexOf(m) === i);
  let usado = modelos[0];
  const pedir = async textoPeticion => {
    let args = null, ultimoError = null;
    for (const modelo of modelos) {
      try { args = await llamar({ apiKey, modelo, texto: textoPeticion, fetchFn, timeoutMs, sistema: SISTEMA_REESTRUCTURAR, herramienta: HERRAMIENTA_REESTRUCTURAR, temperatura: 0.1 }); usado = modelo; break; } catch (e) { ultimoError = e; if (![404, 429, 500, 503].includes(e.estado)) break; }
    }
    if (!args) throw ultimoError;
    const s = normalizarSalida(args);
    return { salida: s, ...validarBloques(s.bloques) };
  };
  let { salida, bloques, descartados } = await pedir(texto);
  if (!bloques.some(b => b.tipo !== 'cierre')) throw new Error('Gemini no pudo extraer el contenido de la plantilla. Edítala como HTML.');
  // Si la IA omitió o fundió algún texto del HTML (un título suelto, un párrafo, un botón), se le pide una vez más el correo completo indicando qué faltó.
  // Se queda con el intento que deje menos textos fuera. Un fallo de este segundo intento no impide devolver el primero.
  const faltan = contenidoPerdido(html, bloques, { preheader });
  if (faltan.length) {
    try {
      const otro = await pedir(`${texto}\n\nTU RESPUESTA ANTERIOR DEJÓ FUERA ESTOS TEXTOS DEL HTML: ${faltan.map(x => `«${x}»`).join(', ')}.\nEntrega de nuevo el correo COMPLETO incluyéndolos: un título suelto es un bloque «titulo», un párrafo suelto es «parrafo» y un botón suelto es «boton». Conserva todo lo demás igual.`);
      if (otro.bloques.some(b => b.tipo !== 'cierre') && contenidoPerdido(html, otro.bloques, { preheader }).length < faltan.length) ({ salida, bloques, descartados } = otro);
    } catch { /* se mantiene el primer intento */ }
  }
  // Todo lo que la IA entregue debe estar en el HTML original: cifras nuevas se marcan.
  const alertas = revisarDatos(bloques, `${asunto}\n${preheader}\n${html}`);
  return { asuntos: [asunto].filter(Boolean), preheader: String(preheader || salida.preheader || '').slice(0, 200), bloques, descartados, alertas, modelo: usado };
}

// La IA no escribe fotos ni precios tachados (para que no los invente): al ajustar un correo ya armado se devuelven desde el correo actual a su mismo bloque
// (el n-ésimo del mismo tipo) y, dentro de él, a la misma tarjeta (por enlace o por posición). Solo rellena lo que la IA dejó vacío.
export function restaurarCamposVisuales(actual, nuevos) {
  const vistos = {};
  const porTipo = {};
  for (const b of actual || []) (porTipo[b.tipo] ||= []).push(b);
  return (nuevos || []).map(b => {
    const n = (vistos[b.tipo] = (vistos[b.tipo] ?? -1) + 1);
    const antes = porTipo[b.tipo]?.[n];
    if (!antes) return b;
    const salida = { ...b };
    for (const c of ['imagen', 'alt']) if (!salida[c] && antes[c]) salida[c] = antes[c];
    if (b.tipo === 'portada' && !salida.url && antes.url) salida.url = antes.url;
    if (Array.isArray(b.items) && Array.isArray(antes.items)) {
      salida.items = b.items.map((it, i) => {
        if (!it || typeof it !== 'object') return it;
        const ant = (it.cta?.url && antes.items.find(x => x?.cta?.url === it.cta.url)) || antes.items[i];
        if (!ant || typeof ant !== 'object') return it;
        const r = { ...it };
        for (const c of ['imagen', 'alt']) if (!r[c] && ant[c]) r[c] = ant[c];
        if (!r.precioAntes && r.precio && r.precio === ant.precio && ant.precioAntes) r.precioAntes = ant.precioAntes;
        return r;
      });
    }
    return salida;
  });
}

// Bloques que había en el correo actual y la IA no devolvió (por tipo): se avisa para que no se pierdan sin que la persona lo note.
export function bloquesQuitados(actual, nuevos) {
  const cuenta = l => (l || []).reduce((m, b) => ({ ...m, [b.tipo]: (m[b.tipo] || 0) + 1 }), {});
  const a = cuenta(actual), n = cuenta(nuevos);
  return Object.entries(a).filter(([t, c]) => (n[t] || 0) < c).map(([t, c]) => `La IA quitó ${c - (n[t] || 0)} bloque(s) «${t}» que tenía el correo. Si no lo pediste, vuelve a la versión anterior o agrégalo de nuevo.`);
}

// Genera (o ajusta) el correo. `base` y `actual` son listas de bloques ya validadas. Devuelve { asuntos, preheader, bloques, alertas, descartados, modelo }.
export async function generarCorreo({ briefing = '', datos = '', base = null, actual = null, instruccion = '', productos = [] }, { env = process.env, fetchFn = fetch, timeoutMs = 45000 } = {}) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw Object.assign(new Error('La IA (Gemini) no está configurada: falta GEMINI_API_KEY en el servidor.'), { estado: 400 });
  const fichas = fichasParaIA(productos);
  const texto = armarPeticion({ briefing: String(briefing).slice(0, 2000), datos: (String(datos).slice(0, 4000) + (fichas ? '\n\n' + fichas : '')).trim(), base, actual, instruccion: String(instruccion).slice(0, 600) });
  const modelos = [env.GEMINI_MODEL_MAILING || MODELO_DEFECTO, env.GEMINI_MODEL_RESPALDO].filter((m, i, a) => m && a.indexOf(m) === i);
  let args = null, usado = modelos[0], ultimoError = null;
  for (const modelo of modelos) {
    try { args = await llamar({ apiKey, modelo, texto, fetchFn, timeoutMs }); usado = modelo; break; } catch (e) { ultimoError = e; if (![404, 429, 500, 503].includes(e.estado)) break; }
  }
  if (!args) throw ultimoError;
  const salida = normalizarSalida(args);
  const validados = validarBloques(actual ? restaurarCamposVisuales(actual, salida.bloques) : salida.bloques);
  if (!validados.bloques.some(b => b.tipo !== 'cierre')) throw new Error('Gemini devolvió un correo vacío. Intenta de nuevo con un objetivo más concreto.');
  // Precio, precio anterior, foto y nombre de cada producto reconocido por su enlace se fijan desde la tienda (no dependen de lo que escriba la IA).
  const enriquecido = enriquecerBloques(validados.bloques, productos);
  const { bloques } = validarBloques(enriquecido.bloques);
  // Lo que la persona entregó (más el correo base o actual y las fichas de la tienda) es lo único que respalda cifras.
  const permitido = [briefing, datos, instruccion, fichas, base ? textoDeBloques(base) : '', actual ? textoDeBloques(actual) : ''].join('\n');
  const alertas = [...revisarDatos(bloques, permitido), ...(actual ? bloquesQuitados(actual, bloques) : [])];
  return { asuntos: salida.asuntos, preheader: salida.preheader, bloques, descartados: validados.descartados, alertas, modelo: usado, enriquecidos: enriquecido.enriquecidos };
}
