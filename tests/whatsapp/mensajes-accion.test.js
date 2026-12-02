// Opciones del menú de cada mensaje (responder, reaccionar, descargar, reenviar): lógica pura de lib/whatsapp-mensajes-accion.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMOJIS_REACCION, validarEmojiReaccion, citaDeMensaje, armarCuerpoMensaje, armarCuerpoReaccion, extensionDeMime, nombreArchivoDescarga,
  detectarMimeImagen, decodificarImagenBase64, IMAGEN_MAX_BYTES, puedeEliminarMensaje, resumenMensajeEliminado,
} from '../../lib/whatsapp-mensajes-accion.js';

test('eliminar mensaje: solo los enviados por nosotros; admin cualquiera, los demás solo los suyos', () => {
  const out = { direccion: 'out', autorUsuarioId: 7, eliminado: false };
  assert.equal(puedeEliminarMensaje({ mensaje: out, rol: 'admin', usuarioId: 1 }).ok, true);
  assert.equal(puedeEliminarMensaje({ mensaje: out, rol: 'usuario', usuarioId: 7 }).ok, true);
  const ajeno = puedeEliminarMensaje({ mensaje: out, rol: 'usuario', usuarioId: 8 });
  assert.equal(ajeno.ok, false); assert.equal(ajeno.estado, 403);
  // del bot o de la app del teléfono (sin autor): solo admin
  assert.equal(puedeEliminarMensaje({ mensaje: { ...out, autorUsuarioId: null }, rol: 'usuario', usuarioId: 7 }).ok, false);
  assert.equal(puedeEliminarMensaje({ mensaje: { ...out, autorUsuarioId: null }, rol: 'admin', usuarioId: 1 }).ok, true);
  // nunca los del cliente, ni dos veces
  const cliente = puedeEliminarMensaje({ mensaje: { direccion: 'in' }, rol: 'admin', usuarioId: 1 });
  assert.equal(cliente.ok, false); assert.equal(cliente.estado, 400);
  assert.equal(puedeEliminarMensaje({ mensaje: { ...out, eliminado: true }, rol: 'admin', usuarioId: 1 }).estado, 409);
  assert.equal(puedeEliminarMensaje({ mensaje: null, rol: 'admin' }).estado, 404);
});

test('eliminar mensaje: la auditoría dice qué se ocultó y que el cliente lo sigue viendo', () => {
  assert.match(resumenMensajeEliminado({ tipo: 'texto', contenido_texto: 'Hola  Juan' }), /Eliminó del ERP "Hola Juan"\. El cliente lo sigue viendo/);
  assert.match(resumenMensajeEliminado({ tipo: 'imagen', contenido_texto: 'Mira' }), /un archivo \(imagen\) con texto "Mira"/);
  assert.match(resumenMensajeEliminado({ tipo: 'texto', contenido_texto: 'x', origen: 'bot' }), /enviado por el bot/);
  assert.match(resumenMensajeEliminado({ tipo: 'texto', contenido_texto: 'a'.repeat(200) }), /…"/);
});

// Cabeceras mínimas de cada formato (suficientes para que se reconozcan por sus primeros bytes)
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0]);
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 0x49, 0x48, 0x44, 0x52]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

test('imagen pegada: se reconoce por los bytes, no por lo que diga el navegador', () => {
  assert.equal(detectarMimeImagen(JPEG), 'image/jpeg');
  assert.equal(detectarMimeImagen(PNG), 'image/png');
  assert.equal(detectarMimeImagen(WEBP), 'image/webp');
  assert.equal(detectarMimeImagen(Buffer.from('GIF89a......')), null);
  assert.equal(detectarMimeImagen(Buffer.from('<html>no soy una imagen</html>')), null);
  assert.equal(detectarMimeImagen(Buffer.alloc(3)), null);
  assert.equal(detectarMimeImagen(null), null);
});

test('imagen pegada: acepta data URL o base64 solo, y rechaza lo que no sirve', () => {
  const b64 = JPEG.toString('base64');
  assert.equal(decodificarImagenBase64(`data:image/jpeg;base64,${b64}`).mime, 'image/jpeg');
  assert.equal(decodificarImagenBase64(b64).buffer.length, JPEG.length);
  assert.equal(decodificarImagenBase64(`data:image/png;base64,${PNG.toString('base64')}`).mime, 'image/png');
  // un archivo que dice ser imagen pero es otra cosa (p. ej. un ejecutable o un html) no pasa
  assert.throws(() => decodificarImagenBase64(`data:image/png;base64,${Buffer.from('MZ-ejecutable-falso').toString('base64')}`), /JPG, PNG o WebP/);
  assert.throws(() => decodificarImagenBase64(''), /Falta la imagen/);
  assert.throws(() => decodificarImagenBase64('data:image/png;base64,'), /Falta la imagen/);
  assert.throws(() => decodificarImagenBase64(`data:image/jpeg;base64,${Buffer.concat([JPEG, Buffer.alloc(IMAGEN_MAX_BYTES)]).toString('base64')}`), /pesa más de 4 MB/);
});

test('reacciones: solo los seis emojis del menú; vacío quita la reacción', () => {
  assert.equal(EMOJIS_REACCION.length, 6);
  for (const e of EMOJIS_REACCION) assert.equal(validarEmojiReaccion(e), e);
  assert.equal(validarEmojiReaccion(''), '');
  assert.equal(validarEmojiReaccion(null), '');
  assert.throws(() => validarEmojiReaccion('💩'), /no está disponible/);
});

test('cita: texto, foto con pie, documento sin texto y mensaje que no existe', () => {
  assert.deepEqual(citaDeMensaje({ direccion: 'in', tipo: 'texto', contenido_texto: '  Hola\n  buenas  ' }), { direccion: 'in', texto: 'Hola buenas', tipo: 'texto' });
  assert.equal(citaDeMensaje({ direccion: 'out', tipo: 'imagen', contenido_texto: 'mira' }).texto, '📷 Foto · mira');
  assert.equal(citaDeMensaje({ direccion: 'in', tipo: 'imagen', contenido_texto: null }).texto, '📷 Foto');
  assert.equal(citaDeMensaje({ direccion: 'in', tipo: 'documento' }).texto, '📄 Documento');
  assert.equal(citaDeMensaje({ direccion: 'in', tipo: 'texto', contenido_texto: 'x'.repeat(500) }).texto.length, 140);
  assert.equal(citaDeMensaje(undefined), null);
});

test('mensaje de texto: cuerpo de la API, con y sin cita', () => {
  assert.deepEqual(armarCuerpoMensaje({ para: '56912345678', tipo: 'texto', texto: ' Hola ' }),
    { messaging_product: 'whatsapp', to: '56912345678', type: 'text', text: { body: 'Hola' } });
  const conCita = armarCuerpoMensaje({ para: '56912345678', tipo: 'texto', texto: 'Sí', respuestaAWaId: 'wamid.ABC' });
  assert.deepEqual(conCita.context, { message_id: 'wamid.ABC' });
  assert.throws(() => armarCuerpoMensaje({ para: '56912345678', tipo: 'texto', texto: '   ' }), /vacío/);
  assert.throws(() => armarCuerpoMensaje({ tipo: 'texto', texto: 'x' }), /destinatario/);
  assert.equal(armarCuerpoMensaje({ para: '1', tipo: 'texto', texto: 'a'.repeat(5000) }).text.body.length, 4096);
});

test('reenviar archivos: imagen con pie, documento con nombre, audio sin pie y tipos no soportados', () => {
  assert.deepEqual(armarCuerpoMensaje({ para: '1', tipo: 'imagen', mediaId: '99', texto: 'etiqueta' }).image, { id: '99', caption: 'etiqueta' });
  assert.deepEqual(armarCuerpoMensaje({ para: '1', tipo: 'documento', mediaId: '7', texto: '', nombreArchivo: 'cotizacion.pdf' }).document, { id: '7', filename: 'cotizacion.pdf' });
  assert.deepEqual(armarCuerpoMensaje({ para: '1', tipo: 'audio', mediaId: '5', texto: 'no lleva pie' }).audio, { id: '5' });
  assert.throws(() => armarCuerpoMensaje({ para: '1', tipo: 'imagen', texto: 'x' }), /Falta el archivo/);
  assert.throws(() => armarCuerpoMensaje({ para: '1', tipo: 'sticker', mediaId: '1' }), /no se puede reenviar/);
});

test('reacción: cuerpo de la API, y quitarla con emoji vacío', () => {
  assert.deepEqual(armarCuerpoReaccion({ para: '56912345678', mensajeWaId: 'wamid.X', emoji: '👍' }),
    { messaging_product: 'whatsapp', recipient_type: 'individual', to: '56912345678', type: 'reaction', reaction: { message_id: 'wamid.X', emoji: '👍' } });
  assert.equal(armarCuerpoReaccion({ para: '1', mensajeWaId: 'wamid.X', emoji: '' }).reaction.emoji, '');
  assert.throws(() => armarCuerpoReaccion({ para: '1', emoji: '👍' }), /Falta el mensaje/);
  assert.throws(() => armarCuerpoReaccion({ para: '1', mensajeWaId: 'w', emoji: '🤡' }), /no está disponible/);
});

test('descarga: extensión según el tipo del archivo y nombre sin caracteres raros', () => {
  assert.equal(extensionDeMime('image/jpeg'), 'jpg');
  assert.equal(extensionDeMime('application/pdf; charset=binary'), 'pdf');
  assert.equal(extensionDeMime('algo/raro'), '');
  assert.equal(nombreArchivoDescarga({ tipo: 'imagen', mime: 'image/jpeg', mensajeId: 123, fecha: '2026-11-24T21:00:00Z' }), 'WhatsApp-imagen-2026-11-24-123.jpg');
  assert.equal(nombreArchivoDescarga({ tipo: 'documento', mime: 'application/pdf', mensajeId: '../../x y', fecha: '2026-11-24T21:00:00Z' }), 'WhatsApp-documento-2026-11-24-xy.pdf');
  assert.equal(nombreArchivoDescarga({ tipo: 'otro', mime: '', fecha: '2026-11-24T21:00:00Z' }), 'WhatsApp-archivo-2026-11-24');
});
