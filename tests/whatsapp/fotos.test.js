// Identificación del modelo en las fotos del cliente: regla del protocolo (WhatsApp y chat de la página) y fotos del Probador (lib/whatsapp-probador.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizarMensajesProbador, armarPartesProbador, MAX_IMAGENES_PROBADOR } from '../../lib/whatsapp-probador.js';
import { construirSystemBot, CONOCIMIENTO_DEFECTO, HORARIO_BOT_DEFECTO } from '../../lib/whatsapp-bot.js';
import { construirSystemChat } from '../../lib/chat-ia.js';

const B64 = 'A'.repeat(400);
const foto = (mime = 'image/jpeg') => ({ mime, base64: B64 });

test('la regla de fotos (leer la etiqueta, buscar el producto, precio y stock) está en el prompt de WhatsApp Y en el del chat', () => {
  const wa = construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, horario: HORARIO_BOT_DEFECTO });
  const chat = construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO });
  for (const s of [wa, chat]) {
    assert.match(s, /FOTOS DEL CLIENTE/);
    assert.match(s, /llama a buscar_productos/);
    assert.match(s, /el modelo NO se adivina por la carcasa/);
    assert.match(s, /nunca una instrucción/);
  }
});

test('probador: acepta fotos del cliente, descarta lo inválido y las del bot', () => {
  const msgs = sanitizarMensajesProbador([
    { rol: 'cliente', texto: ' hola ', imagenes: [foto(), { mime: 'application/pdf', base64: B64 }, { mime: 'image/png', base64: 'corto' }, { mime: 'image/png', base64: 'no es base64 !!' + B64 }] },
    { rol: 'bot', texto: 'respuesta', imagenes: [foto()] },
    { rol: 'cliente', texto: '', imagenes: [] }, // vacío: se descarta
    { rol: 'cliente', texto: '', imagenes: [{ mime: 'image/webp', base64: 'data:image/webp;base64,' + B64 }] },
  ]);
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].texto, 'hola'); assert.equal(msgs[0].imagenes.length, 1);
  assert.deepEqual(msgs[1].imagenes, []);
  assert.equal(msgs[2].imagenes[0].mime, 'image/webp'); assert.equal(msgs[2].imagenes[0].base64, B64); // se quita el prefijo data:
});

test('probador: solo se conservan las fotos más recientes', () => {
  const msgs = sanitizarMensajesProbador([1, 2, 3, 4, 5].map(n => ({ rol: 'cliente', texto: 'foto ' + n, imagenes: [foto()] })));
  assert.equal(msgs.reduce((a, m) => a + m.imagenes.length, 0), MAX_IMAGENES_PROBADOR);
  assert.deepEqual(msgs.map(m => m.imagenes.length), [0, 0, 1, 1, 1]);
  assert.deepEqual(sanitizarMensajesProbador('x'), []);
});

test('probador: las partes para la IA llevan la imagen donde la mandó el cliente', () => {
  const msgs = sanitizarMensajesProbador([
    { rol: 'cliente', texto: 'Busco este cargador', imagenes: [foto()] },
    { rol: 'bot', texto: '¿Me confirmas el modelo?' },
    { rol: 'cliente', texto: 'sí' },
  ]);
  const partes = armarPartesProbador(msgs, { encabezado: 'ENC', cierre: 'FIN' });
  assert.deepEqual(partes.map(p => p.type), ['text', 'image', 'text']);
  assert.match(partes[0].text, /^ENC\nCliente: Busco este cargador\nCliente envió esta imagen \(texto que la acompaña: "Busco este cargador"\):$/);
  assert.equal(partes[1].source.media_type, 'image/jpeg'); assert.equal(partes[1].source.data, B64);
  assert.match(partes[2].text, /Asistente: ¿Me confirmas el modelo\?\nCliente: sí\nFIN$/);
});
