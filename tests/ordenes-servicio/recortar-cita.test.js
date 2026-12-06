import test from 'node:test';
import assert from 'node:assert/strict';
import { recortarCita } from '../../lib/tickets.js';

const TERMINOS = 'Estos son los términos y condiciones que aceptaste al firmar tu orden de servicio:\n\nTÉRMINOS Y CONDICIONES (INDEXSTORE) INVENTARIO ADJUNTO: ...';

test('recortarCita quita los términos y condiciones citados sin marcas', () => {
  const t = `Acepto los términos, pueden comenzar.\n\nHola Nicolás,\n\nRecibimos tu equipo con la Orden de Servicio N°3176. Adjuntamos tu orden en PDF.\n\n${TERMINOS}`;
  assert.equal(recortarCita(t), 'Acepto los términos, pueden comenzar.');
});

test('recortarCita quita el bloque de Outlook "Enviado el:" y los términos', () => {
  const t = `Acepto.\n\nDe: Servicio Técnico <soporteapp@indexstore.cl>\nEnviado el: lunes, 5 de diciembre\nPara: x\n\n${TERMINOS}`;
  assert.equal(recortarCita(t), 'Acepto.');
});

test('recortarCita quita la cita con "escribió:" y las líneas con ">"', () => {
  const t = `Ok gracias\n\nEl lun, 5 dic 2026 a las 10:00, Servicio <soporteapp@indexstore.cl> escribió:\n> ${TERMINOS}`;
  assert.equal(recortarCita(t), 'Ok gracias');
});
