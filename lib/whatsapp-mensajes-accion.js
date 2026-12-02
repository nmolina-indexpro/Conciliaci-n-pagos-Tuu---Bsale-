// /lib/whatsapp-mensajes-accion.js
// Opciones del menú de cada mensaje del chat (Responder, Reaccionar, Descargar, Reenviar). Aquí solo hay lógica pura y probada: cómo se arma lo que se manda a
// la API de WhatsApp (Meta), qué emojis se pueden usar, cómo se resume un mensaje citado y cómo se llama el archivo al descargarlo.
// El envío, la descarga y el guardado viven en api/negocio.js (manejarWhatsappMensajeAccion y manejarWhatsappMedia).

// Reacciones que ofrece el menú (las mismas seis que WhatsApp muestra primero).
export const EMOJIS_REACCION = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

// Tipo del ERP -> tipo de la API de WhatsApp. Lo que no está acá (stickers, ubicaciones…) no se puede reenviar.
export const TIPO_META_DESDE_TIPO = { imagen: 'image', audio: 'audio', video: 'video', documento: 'document' };

// Imágenes pegadas desde el portapapeles (o elegidas con el clip): llegan como data URL en base64. WhatsApp acepta JPG y PNG (WebP solo como sticker, pero la
// API lo recibe como imagen) de hasta 5 MB; se corta en 4 MB porque las funciones de Vercel no reciben cuerpos mayores a ~4,5 MB.
export const IMAGEN_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGENES_POR_ENVIO_MAX = 5;

// Mira los primeros bytes (no confía en lo que diga el navegador): devuelve 'image/jpeg' | 'image/png' | 'image/webp' o null.
export function detectarMimeImagen(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// Acepta un data URL ("data:image/jpeg;base64,...") o el base64 solo. Devuelve { buffer, mime } o lanza un Error con un mensaje listo para mostrar.
export function decodificarImagenBase64(entrada) {
  const s = String(entrada ?? '').trim();
  const cabecera = /^data:[^,]*,/.exec(s);
  const b64 = (cabecera ? s.slice(cabecera[0].length) : s).replace(/\s+/g, '');
  if (!b64) throw new Error('Falta la imagen.');
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) throw new Error('La imagen está vacía.');
  if (buffer.length > IMAGEN_MAX_BYTES) throw new Error(`La imagen pesa más de ${IMAGEN_MAX_BYTES / 1024 / 1024} MB.`);
  const mime = detectarMimeImagen(buffer);
  if (!mime) throw new Error('Solo se pueden enviar imágenes JPG, PNG o WebP.');
  return { buffer, mime };
}

// Devuelve el emoji válido ('' quita la reacción) o lanza un Error con un mensaje listo para mostrar.
export function validarEmojiReaccion(entrada) {
  const e = String(entrada ?? '').trim();
  if (e === '') return '';
  if (!EMOJIS_REACCION.includes(e)) throw new Error('Esa reacción no está disponible.');
  return e;
}

// Qué se muestra como "mensaje citado" cuando una respuesta apunta a otro mensaje.
export function citaDeMensaje(m) {
  if (!m) return null;
  const texto = String(m.contenido_texto ?? m.texto ?? '').replace(/\s+/g, ' ').trim();
  const tipo = m.tipo || 'texto';
  const etiqueta = { imagen: '📷 Foto', audio: '🎤 Audio', video: '🎥 Video', documento: '📄 Documento' }[tipo];
  const cuerpo = texto ? (etiqueta ? `${etiqueta} · ${texto}` : texto) : (etiqueta || '[mensaje]');
  return { direccion: m.direccion === 'out' ? 'out' : 'in', texto: cuerpo.slice(0, 140), tipo };
}

// Cuerpo de un mensaje normal (texto o archivo ya subido a Meta). respuestaAWaId = id de WhatsApp del mensaje que se cita.
export function armarCuerpoMensaje({ para, tipo, texto, mediaId, nombreArchivo, respuestaAWaId }) {
  if (!para) throw new Error('Falta el destinatario.');
  const cuerpo = { messaging_product: 'whatsapp', to: String(para) };
  if (tipo === 'texto' || !tipo) {
    const t = String(texto ?? '').trim().slice(0, 4096);
    if (!t) throw new Error('El mensaje está vacío.');
    cuerpo.type = 'text';
    cuerpo.text = { body: t };
  } else {
    const tipoMeta = TIPO_META_DESDE_TIPO[tipo];
    if (!tipoMeta) throw new Error('Ese tipo de mensaje no se puede reenviar.');
    if (!mediaId) throw new Error('Falta el archivo.');
    cuerpo.type = tipoMeta;
    cuerpo[tipoMeta] = { id: String(mediaId) };
    const pie = String(texto ?? '').trim().slice(0, 1024);
    if (pie && (tipoMeta === 'image' || tipoMeta === 'video' || tipoMeta === 'document')) cuerpo[tipoMeta].caption = pie;
    if (tipoMeta === 'document' && nombreArchivo) cuerpo[tipoMeta].filename = String(nombreArchivo).slice(0, 240);
  }
  if (respuestaAWaId) cuerpo.context = { message_id: String(respuestaAWaId) };
  return cuerpo;
}

// Reacción a un mensaje del cliente. emoji '' = quitar la reacción.
export function armarCuerpoReaccion({ para, mensajeWaId, emoji }) {
  if (!para || !mensajeWaId) throw new Error('Falta el mensaje al que se reacciona.');
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to: String(para), type: 'reaction', reaction: { message_id: String(mensajeWaId), emoji: validarEmojiReaccion(emoji) } };
}

// Quién puede eliminar (ocultar en el ERP) un mensaje: solo los enviados por el equipo o el bot (nunca los del cliente).
// El administrador puede ocultar cualquiera; los demás solo los que ellos mismos enviaron.
export function puedeEliminarMensaje({ mensaje, rol, usuarioId }) {
  if (!mensaje) return { ok: false, estado: 404, motivo: 'El mensaje ya no existe.' };
  if (mensaje.eliminado) return { ok: false, estado: 409, motivo: 'Ese mensaje ya estaba eliminado.' };
  if (mensaje.direccion !== 'out') return { ok: false, estado: 400, motivo: 'Solo se pueden eliminar los mensajes que enviamos nosotros, no los del cliente.' };
  if (rol === 'admin') return { ok: true };
  if (usuarioId && mensaje.autorUsuarioId && Number(mensaje.autorUsuarioId) === Number(usuarioId)) return { ok: true };
  return { ok: false, estado: 403, motivo: 'Solo puedes eliminar los mensajes que enviaste tú. Pídele a un administrador que elimine este.' };
}

// Texto que queda en la auditoría: qué se ocultó (el contenido se conserva en la base, solo deja de verse en el chat).
export function resumenMensajeEliminado(m) {
  const tipo = m?.tipo || 'texto';
  const texto = String(m?.contenido_texto ?? '').replace(/\s+/g, ' ').trim();
  const cuerpo = tipo === 'texto' ? `"${texto.slice(0, 120)}${texto.length > 120 ? '…' : ''}"` : `un archivo (${tipo})${texto ? ` con texto "${texto.slice(0, 80)}${texto.length > 80 ? '…' : ''}"` : ''}`;
  return `Eliminó del ERP ${cuerpo}${m?.origen === 'bot' ? ' (enviado por el bot)' : ''}. El cliente lo sigue viendo en su WhatsApp.`;
}

const EXTENSION_POR_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'application/zip': 'zip',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
export function extensionDeMime(mime) {
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  return EXTENSION_POR_MIME[base] || '';
}

// Nombre del archivo que baja el navegador: WhatsApp-<tipo>-<día>-<id>.<ext>, sin caracteres raros.
export function nombreArchivoDescarga({ tipo, mime, mensajeId, fecha }) {
  const dia = (fecha ? new Date(fecha) : new Date()).toISOString().slice(0, 10);
  const etiqueta = { imagen: 'imagen', audio: 'audio', video: 'video', documento: 'documento' }[tipo] || 'archivo';
  const ext = extensionDeMime(mime);
  const id = String(mensajeId ?? '').replace(/[^\w-]/g, '').slice(0, 12);
  return `WhatsApp-${etiqueta}-${dia}${id ? '-' + id : ''}${ext ? '.' + ext : ''}`;
}
