import test from 'node:test';
import assert from 'node:assert/strict';
import { limpiarMensajeCliente, armarCorreoTicketTI } from '../../lib/tickets-aviso.js';

test('limpiarMensajeCliente deja solo el mensaje: sin firma ni enlaces entre <>', () => {
  const t = 'Ok RECIBIDO.\n\nAtte.\n\nNicolás Molina Olivares\nGerencia\n\nhttps://www.daxis.cl <https://www.daxis.cl/>\n\nLa Concepción 81';
  assert.equal(limpiarMensajeCliente(t), 'Ok RECIBIDO.');
});

test('limpiarMensajeCliente quita enlaces entre <> y conserva el texto si empieza con la despedida', () => {
  assert.equal(limpiarMensajeCliente('Saludos'), 'Saludos');
  assert.equal(limpiarMensajeCliente('Ver https://x.cl/a <https://x.cl/a>.'), 'Ver https://x.cl/a .');
});

test('el aviso muestra párrafos ordenados, sin firma, y avisa si el mensaje continúa', () => {
  const largo = 'Hola, tengo un problema.\n\n' + 'Detalle importante. '.repeat(80);
  const { html } = armarCorreoTicketTI({ evento: 'respuesta', ticketId: 630, numero: 26792, asunto: 'Orden de Servicio N°3176', tiquetera: 'Servicio técnico', cliente: { nombre: 'Nicolás', email: 'n@x.cl' }, texto: largo + '\n\nAtte.\nNicolás', fecha: new Date().toISOString() });
  assert.match(html, /<p style="margin:0 0 8px;">Hola, tengo un problema\.<\/p>/);
  assert.doesNotMatch(html, /Atte/);
  assert.match(html, /ábrelo completo en el ticket/);
  const corto = armarCorreoTicketTI({ evento: 'respuesta', ticketId: 1, numero: 2, asunto: 'x', cliente: { nombre: 'A' }, texto: 'Ok\n\nAtte.\nA\nGerencia', fecha: new Date().toISOString() }).html;
  assert.doesNotMatch(corto, /Gerencia|ábrelo completo/);
});

test('enviarConReintento: reintenta un envio que falla y avisa si no se pudo', async () => {
  const { enviarConReintento } = await import('../../lib/tickets-aviso.js');
  let n = 0;
  const casiSiempre = async () => (++n < 3 ? { enviado: false, motivo: 'error pasajero' } : { enviado: true });
  assert.deepEqual(await enviarConReintento(casiSiempre, {}, { esperaMs: 1 }), { enviado: true, intentos: 3 });
  const lanza = async () => { throw new Error('Brevo 500'); };
  const r = await enviarConReintento(lanza, {}, { intentos: 2, esperaMs: 1 });
  assert.equal(r.enviado, false); assert.equal(r.intentos, 2); assert.match(r.motivo, /Brevo 500/);
  const ok = await enviarConReintento(async () => ({ enviado: true }), {}, { esperaMs: 1 });
  assert.equal(ok.intentos, 1);
});
