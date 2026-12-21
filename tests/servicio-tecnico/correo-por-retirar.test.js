import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armarCorreoServicioTecnico, evaluarIndicadoresZoho, DIAS_MAX_POR_RETIRAR } from '../../lib/servicio-tecnico-correo.js';

const eq = (id, numero, dias) => ({ id, numero, asunto: 'Orden de Servicio N°' + numero, cliente: 'Persona ' + numero, url: 'https://desk.zoho.com/viejo/' + id, dias });
const zoho = () => ({
  backlog: { total: 6, vencidos: 0, porRetirar: { total: 4, conAcopio: 3, diasAcopio: 15, masAntiguos: [eq('z1', 1, 256), eq('z2', 2, 199)], lista: [eq('z1', 1, 256), eq('z2', 2, 199), eq('z3', 3, 30), eq('z4', 4, 17)] } },
  esperandoRespuesta: { total: 1, masDeDosDias: 1, lista: [{ ...eq('z5', 5, 3), agente: 'Ana' }] },
  flujo: { semanas: [], ingresados4: 1, cerrados4: 1, ingresadosPrev4: 1, cerradosPrev4: 1 }, resolucion: {}, porAgente: [],
});
const base = { semana: { cantidadTotal: 3, filas: [] }, semanaPrevia: { cantidadTotal: 3, filas: [] }, inicio: '2026-12-14', fin: '2026-12-20', urlBase: 'https://erp.ejemplo' };

test('no cuenta ni lista equipos por retirar con más de 30 días', () => {
  const ind = evaluarIndicadoresZoho(zoho());
  assert.equal(DIAS_MAX_POR_RETIRAR, 30);
  assert.equal(ind.porRetirar.total, 2);
  assert.equal(ind.porRetirar.conAcopio, 2); // 30 y 17 días, ambos con 15+
  const { html, asunto } = armarCorreoServicioTecnico({ ...base, zoho: zoho(), idsErp: {} });
  assert.ok(!html.includes('256 días') && !html.includes('199 días'));
  assert.ok(html.includes('30 días') && html.includes('17 días'));
  assert.match(asunto, /2 con acopio/);
});

test('sin equipos vigentes no hay alerta de acopio ni tabla', () => {
  const z = zoho(); z.backlog.porRetirar.lista = [eq('z1', 1, 256)];
  const { html } = armarCorreoServicioTecnico({ ...base, zoho: z });
  assert.ok(!html.includes('Equipos listos por retirar') && !html.includes('cobro de acopio. Avisa'));
});

test('los enlaces abren el ticket del ERP y nunca Zoho', () => {
  const { html } = armarCorreoServicioTecnico({ ...base, zoho: zoho(), idsErp: { z3: 777, z5: 888 } });
  assert.ok(html.includes('https://erp.ejemplo/tickets.html#t=777'));
  assert.ok(html.includes('https://erp.ejemplo/tickets.html#t=888'));
  assert.ok(!html.includes('desk.zoho'));
});
