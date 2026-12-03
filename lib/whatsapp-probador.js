// /lib/whatsapp-probador.js
// Probador del bot (Bot WhatsApp > Probador) con FOTOS: el equipo adjunta una imagen como si la hubiera mandado el cliente y ve qué identifica el bot y qué responde.
// Aquí solo hay lógica pura (validar lo que llega del navegador y armar las partes {type:'text'|'image'} que entiende mapearContenidoAGemini), para probarla sin red.
export const MIMES_IMAGEN_PROBADOR = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_IMAGENES_PROBADOR = 3;      // como en las conversaciones reales (MAX_IMAGENES_IA): solo cuentan las más recientes
export const MAX_BASE64_IMAGEN = 1_400_000;  // ~1 MB por foto; el navegador la reduce a 1280 px antes de enviarla

const imagenValida = i => i && MIMES_IMAGEN_PROBADOR.includes(i.mime) && i.base64.length > 100 && i.base64.length <= MAX_BASE64_IMAGEN && /^[A-Za-z0-9+/]+={0,2}$/.test(i.base64);

// Mensajes de la prueba tal como llegan del navegador -> { rol, texto, imagenes:[{mime, base64}] }. Descarta lo inválido y deja solo las fotos más recientes.
export function sanitizarMensajesProbador(crudos) {
  const lista = Array.isArray(crudos) ? crudos.slice(-16) : [];
  const msgs = lista.map(m => {
    const rol = m?.rol === 'bot' ? 'bot' : 'cliente';
    const imagenes = rol === 'bot' ? [] : (Array.isArray(m?.imagenes) ? m.imagenes : [])
      .map(i => ({ mime: String(i?.mime || '').toLowerCase().trim(), base64: String(i?.base64 || '').replace(/^data:[^,]*,/, '').trim() }))
      .filter(imagenValida).slice(0, MAX_IMAGENES_PROBADOR);
    return { rol, texto: String(m?.texto || '').trim().slice(0, 1500), imagenes };
  }).filter(m => m.texto || m.imagenes.length);
  let cupo = MAX_IMAGENES_PROBADOR;
  for (let i = msgs.length - 1; i >= 0; i--) { msgs[i].imagenes = msgs[i].imagenes.slice(0, cupo); cupo -= msgs[i].imagenes.length; }
  return msgs;
}

// Conversación de la prueba en partes para la IA: el texto de cada mensaje y, donde el cliente adjuntó fotos, la imagen en su lugar (igual que en armarContenidoConversacionParaIA).
export function armarPartesProbador(mensajes, { encabezado = '', cierre = '' } = {}) {
  const partes = [];
  const texto = t => { const u = partes[partes.length - 1]; if (u && u.type === 'text') u.text += '\n' + t; else partes.push({ type: 'text', text: t }); };
  if (encabezado) texto(encabezado);
  for (const m of mensajes) {
    const quien = m.rol === 'bot' ? 'Asistente' : 'Cliente';
    if (m.texto && !m.imagenes?.length) { texto(`${quien}: ${m.texto}`); continue; }
    if (m.texto) texto(`${quien}: ${m.texto}`);
    for (const img of m.imagenes || []) {
      texto(`${quien} envió esta imagen${m.texto ? ` (texto que la acompaña: "${m.texto}")` : ''}:`);
      partes.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } });
    }
  }
  if (cierre) texto(cierre);
  return partes;
}
