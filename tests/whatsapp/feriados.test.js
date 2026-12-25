// Feriados y horarios especiales (DIAS_ESPECIALES): el bot los dice, sabe cuándo vuelve el equipo y cubre lo que el equipo no atiende.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tiendaAbierta, atiendeBot, proximaAperturaEquipo, avisoDiasEspeciales, construirSystemBot, CONOCIMIENTO_DEFECTO } from '../../lib/whatsapp-bot.js';
import { construirSystemChat } from '../../lib/chat-ia.js';

const chile = s => new Date(`${s}:00-03:00`); // diciembre y enero: horario de verano

test('feriado: la tienda no abre, el bot atiende todo el día y el equipo vuelve el sábado a las 10:00', () => {
  const t = chile('2026-12-25T12:00');
  assert.equal(tiendaAbierta(t), false);
  assert.equal(atiendeBot(t), true);
  assert.deepEqual(proximaAperturaEquipo(t), { hora: '10:00', dia: 'mañana', diaSemana: 6 });
});

test('31 de diciembre: se atiende hasta las 14:00, después cubre el bot y el equipo vuelve el sábado 2', () => {
  assert.equal(tiendaAbierta(chile('2026-12-31T13:00')), true);
  assert.equal(atiendeBot(chile('2026-12-31T13:00')), false);
  assert.equal(tiendaAbierta(chile('2026-12-31T15:00')), false);
  assert.equal(atiendeBot(chile('2026-12-31T15:00')), true);
  assert.deepEqual(proximaAperturaEquipo(chile('2026-12-31T15:00')), { hora: '10:00', dia: 'el sábado', diaSemana: 6 });
});

test('los días normales no cambian', () => {
  assert.equal(tiendaAbierta(chile('2026-12-28T12:00')), true);
  assert.equal(atiendeBot(chile('2026-12-28T12:00')), false);
  assert.equal(atiendeBot(chile('2026-12-26T14:30')), false);
  assert.equal(avisoDiasEspeciales(chile('2027-01-05T12:00')), '');
});

test('el aviso de feriados está en el prompt de WhatsApp Y en el del chat', () => {
  const ahora = chile('2026-12-25T12:00');
  for (const s of [construirSystemBot({ conocimiento: CONOCIMIENTO_DEFECTO, ahora }), construirSystemChat({ conocimiento: CONOCIMIENTO_DEFECTO, ahora })]) {
    assert.match(s, /HOY viernes 25-12: feriado, NO atendemos/);
    assert.match(s, /MAÑANA sábado 26-12: atendemos de 10:00 a 14:00/);
    assert.match(s, /jueves 31-12: atendemos de 09:30 a 14:00/);
    assert.match(s, /viernes 01-01: feriado/);
    assert.match(s, /sábado 02-01: atendemos de 10:00 a 14:00/);
  }
});
