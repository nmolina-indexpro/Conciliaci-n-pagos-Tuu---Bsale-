// El código «(ref ABC123)» que agrega el sitio al mensaje del cliente es una clave interna: el bot y la IA nunca lo toman como dato (ni lo repiten).
// Caso real (17-dic-2026): «Mi notebook es (marca y modelo): (ref ZBXPKV)» -> el bot respondió «para tu equipo (ref ZBXPKV)». Ejecutar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { quitarCodigoReferencia, tieneCodigoReferencia } from '../../lib/codigo-referencia.js';
import { construirSystemBot, normalizarPropuesta, sanitizarSolicitud, PROTOCOLO_COMERCIAL } from '../../lib/whatsapp-bot.js';
import { construirSystemChat, armarPromptChat } from '../../lib/chat-ia.js';

test('quita el código con paréntesis y deja el resto del mensaje ordenado', () => {
  const msg = 'Hola, quiero consultar por este producto: Instalación y Cambio de Carcasa para Notebook\nhttps://www.indexstore.cl/products/servicio\nMi notebook es (marca y modelo): (ref ZBXPKV)';
  const sin = quitarCodigoReferencia(msg);
  assert.ok(!/ZBXPKV/.test(sin) && !/\bref\b/i.test(sin));
  assert.ok(sin.endsWith('Mi notebook es (marca y modelo):'));
  assert.ok(sin.includes('https://www.indexstore.cl/products/servicio'), 'el resto del mensaje no se toca');
});

test('quita variantes: con dos puntos, minúsculas, código de Meta (M-…) y sin paréntesis', () => {
  assert.equal(quitarCodigoReferencia('Hola (ref: K7P4Q2) gracias'), 'Hola gracias');
  assert.equal(quitarCodigoReferencia('Hola ( REF M-AB12CD ).'), 'Hola.');
  assert.equal(quitarCodigoReferencia('quiero cotizar ref K7P4Q2'), 'quiero cotizar');
  assert.equal(quitarCodigoReferencia('Hola (ref ABC123) y (ref XYZ789)'), 'Hola y');
});

test('no toca palabras normales que empiezan con «ref»', () => {
  for (const t of ['Necesito el refuerzo de la bisagra', 'busco una referencia de pantalla', 'ref pantalla HD', 'Mi notebook es un Lenovo 15IMH05']) {
    assert.equal(quitarCodigoReferencia(t), t);
    assert.equal(tieneCodigoReferencia(t), false);
  }
  assert.equal(tieneCodigoReferencia('Hola (ref ABC123)'), true);
});

test('la respuesta del bot nunca lleva el código, ni el resumen ni la ficha de la solicitud', () => {
  const p = normalizarPropuesta({
    texto: '¡Hola!\n\nPara tu equipo (ref ZBXPKV), he dejado tu solicitud pendiente.',
    confianza: 'alta', escalar: false,
    resumen_para_ejecutivo: 'Cliente pide cambio de carcasa, modelo (ref ZBXPKV)',
    solicitud: { producto: 'cambio de carcasa', modelo: '(ref ZBXPKV)', especificaciones: 'ref ZBXPKV' },
  });
  assert.ok(!/ZBXPKV/.test(p.texto), 'texto');
  assert.ok(!/ZBXPKV/.test(p.resumen), 'resumen');
  assert.equal(p.solicitud.modelo, '', 'el código no es el modelo del equipo');
  assert.equal(p.solicitud.especificaciones, '');
  assert.equal(p.solicitud.producto, 'cambio de carcasa');
  assert.equal(sanitizarSolicitud({ modelo: 'Lenovo 15IMH05 (ref ABC123)' }).modelo, 'Lenovo 15IMH05');
});

test('la regla queda en el prompt del bot de WhatsApp y en el del chat del sitio', () => {
  assert.match(PROTOCOLO_COMERCIAL, /CÓDIGO DE REFERENCIA INTERNO/);
  assert.match(construirSystemBot({ conocimiento: 'x' }), /CÓDIGO DE REFERENCIA INTERNO/);
  assert.match(construirSystemChat({ conocimiento: 'x' }), /CÓDIGO DE REFERENCIA INTERNO/);
});

test('el chat del sitio tampoco le muestra el código a la IA', () => {
  const partes = armarPromptChat({ mensajes: [{ autor: 'visitante', tipo: 'texto', texto: 'Mi notebook es (marca y modelo): (ref ZBXPKV)' }] });
  const todo = partes.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(!/ZBXPKV/.test(todo));
  assert.ok(todo.includes('Mi notebook es (marca y modelo):'));
});
