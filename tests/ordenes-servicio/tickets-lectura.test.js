// Lectura limpia del ticket: el ingreso sin términos y los correos con la firma plegada. Todos los datos son inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import LECTURA from '../../public/tickets-lectura.js';
import { CONDICIONES_OS_DEFECTO } from '../../lib/tickets.js';

const INGRESO = ['Este ticket contiene una ficha adjunta con la revisión física realizada por el técnico junto al cliente.', '',
  'Ficha de ingreso completada por el cliente en el formulario web (la ficha completa está en la pestaña "Ficha de ingreso").', '',
  'Datos del cliente:', '- Nombre y apellido: Ana Prueba', '- Teléfono: +56900000000', '- Fecha estimada de entrega: 01-feb-2030', '', CONDICIONES_OS_DEFECTO].join('\n');

test('del ingreso quedan los datos, sin el texto repetido ni los términos', () => {
  const f = LECTURA.leerIngreso(INGRESO);
  assert.equal(f.datos['Nombre y apellido'], 'Ana Prueba');
  assert.equal(f.datos['Fecha estimada de entrega'], '01-feb-2030');
  assert.equal(f.resto, '');
  assert.equal(LECTURA.leerIngreso('El equipo no enciende'), null);
  assert.equal(LECTURA.sinTerminos('El equipo no enciende\n\n' + CONDICIONES_OS_DEFECTO), 'El equipo no enciende');
  assert.equal(LECTURA.leerIngreso(INGRESO + '\n\nTraer cargador al retirar').resto, 'Traer cargador al retirar');
});

test('en un correo se pliega desde la despedida y se conserva todo el mensaje', () => {
  const p = LECTURA.partirCorreo('Correo enviado a ana@ejemplo.cl\nEstimado,\n\nLa reparación vale $10.000.\n\nQuedo atento.\n\n\n\nAtte.\nPersona de Prueba\nServicio Técnico\n\nNuestra Tienda: www.ejemplo.cl');
  assert.equal(p.cabecera, 'Correo enviado a ana@ejemplo.cl');
  assert.equal(p.visible, 'Estimado,\n\nLa reparación vale $10.000.\n\nQuedo atento.');
  assert.ok(p.oculto.startsWith('Atte.') && p.oculto.includes('www.ejemplo.cl'));
});

test('no pliega si la despedida es corta o si antes solo hay un saludo', () => {
  assert.equal(LECTURA.partirCorreo('Acepto el presupuesto.\nSaludos\nAna').oculto, '');
  assert.equal(LECTURA.partirCorreo('Hola,\nSaludos\nles escribo porque el equipo no enciende desde ayer.\nNecesito ayuda.\nGracias').oculto, '');
});
