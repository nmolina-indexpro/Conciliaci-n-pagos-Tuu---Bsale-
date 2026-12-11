import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizarTelefonoCL, direccionUber, estadoDesdeUber, comunaPermitida, faltantesDelPedido, armarCuerpoUber, montoDesdeUber, normalizarFranjas, estadoExpress, configParaTienda } from '../lib/envios-express.js';

test('teléfono chileno a formato internacional', () => {
  assert.equal(normalizarTelefonoCL('9 1234 5678'), '+56912345678');
  assert.equal(normalizarTelefonoCL('+56 9 1234 5678'), '+56912345678');
  assert.equal(normalizarTelefonoCL('56912345678'), '+56912345678');
  assert.equal(normalizarTelefonoCL('12345678'), '+56912345678');
  assert.equal(normalizarTelefonoCL('abc'), '');
  assert.equal(normalizarTelefonoCL(''), '');
});

test('dirección en el formato de Uber', () => {
  const d = JSON.parse(direccionUber({ direccion: 'Av. Providencia 1234, depto 5', comuna: 'Providencia' }));
  assert.deepEqual(d.street_address, ['Av. Providencia 1234, depto 5']);
  assert.equal(d.city, 'Providencia');
  assert.equal(d.country, 'CL');
  assert.equal(d.state, 'Región Metropolitana');
});

test('monto de Uber: viene multiplicado por 100', () => {
  assert.equal(montoDesdeUber(427500), 4275);
  assert.equal(montoDesdeUber('558'), 6);
  assert.equal(montoDesdeUber(null), null);
});

test('estado interno desde el estado de Uber', () => {
  assert.equal(estadoDesdeUber('pending'), 'courier_pedido');
  assert.equal(estadoDesdeUber('pickup'), 'courier_pedido');
  assert.equal(estadoDesdeUber('pickup_complete'), 'en_camino');
  assert.equal(estadoDesdeUber('dropoff'), 'en_camino');
  assert.equal(estadoDesdeUber('delivered'), 'entregado');
  assert.equal(estadoDesdeUber('canceled'), 'cancelado');
  assert.equal(estadoDesdeUber('returned'), 'fallido');
});

test('cobertura por comuna, sin tildes ni mayúsculas; lista vacía acepta todas', () => {
  assert.equal(comunaPermitida({ comunas: [] }, 'Cualquiera'), true);
  assert.equal(comunaPermitida({ comunas: ['Ñuñoa', 'Providencia'] }, 'nunoa'), true);
  assert.equal(comunaPermitida({ comunas: ['Ñuñoa'] }, 'Maipú'), false);
});

const CONFIG = { pickup_direccion: 'Calle 1', pickup_comuna: 'Santiago', pickup_telefono: '912345678', pickup_nombre: 'IndexStore' };
const PEDIDO = { id: 7, pedido_ref: '#1001', cliente_nombre: 'Ana', telefono: '987654321', direccion: 'Calle 2 45', comuna: 'Ñuñoa', items: [{ nombre: 'Cargador', cantidad: 2 }] };

test('faltantes del pedido', () => {
  assert.equal(faltantesDelPedido(PEDIDO, CONFIG), null);
  assert.match(faltantesDelPedido(PEDIDO, {}), /retiro/);
  assert.match(faltantesDelPedido({ ...PEDIDO, telefono: 'x' }, CONFIG), /teléfono del cliente/);
  assert.match(faltantesDelPedido({ ...PEDIDO, direccion: '' }, CONFIG), /dirección/);
});

test('cuerpo para Uber: direcciones, teléfonos, productos y coordenadas solo si existen', () => {
  const c = armarCuerpoUber(PEDIDO, CONFIG, 'dqt_1');
  assert.equal(c.quote_id, 'dqt_1');
  assert.equal(c.pickup_phone_number, '+56912345678');
  assert.equal(c.dropoff_phone_number, '+56987654321');
  assert.equal(c.external_id, '#1001');
  assert.deepEqual(c.manifest_items, [{ name: 'Cargador', quantity: 2, size: 'small' }]);
  assert.equal('pickup_latitude' in c, false);
  const conGeo = armarCuerpoUber({ ...PEDIDO, lat: -33.45, lng: -70.6 }, { ...CONFIG, pickup_lat: -33.4, pickup_lng: -70.5 });
  assert.equal(conGeo.dropoff_latitude, -33.45);
  assert.equal(conGeo.pickup_longitude, -70.5);
  assert.equal('quote_id' in armarCuerpoUber(PEDIDO, CONFIG), false);
});

test('franjas: se normalizan y se descartan las inválidas', () => {
  const f = normalizarFranjas([{ dia: 3, desde: '9:00', hasta: '15:30' }, { dia: 1, desde: '10:00', hasta: '09:00' }, { dia: 8, desde: '09:00', hasta: '10:00' }, { dia: 1, desde: '09:00', hasta: '12:00' }, null]);
  assert.deepEqual(f, [{ dia: 1, desde: '09:00', hasta: '12:00' }, { dia: 3, desde: '09:00', hasta: '15:30' }]);
  assert.deepEqual(normalizarFranjas('x'), []);
});

// 14-dic-2026 es lunes; en diciembre Chile está en UTC-3.
const LUN_12_00_CHILE = new Date('2026-12-14T15:00:00Z');
const LUN_16_00_CHILE = new Date('2026-12-14T19:00:00Z');
const DOM_12_00_CHILE = new Date('2026-12-13T15:00:00Z');
const FRANJAS_LV = [1, 2, 3, 4, 5].map(dia => ({ dia, desde: '09:00', hasta: '15:00' }));

test('estado del Envío Express: interruptor y franjas', () => {
  assert.deepEqual(estadoExpress({ activo: false, franjas: FRANJAS_LV }, LUN_12_00_CHILE), { abierto: false, motivo: 'apagado' });
  assert.equal(estadoExpress({ activo: true, franjas: FRANJAS_LV }, LUN_12_00_CHILE).abierto, true);
  assert.equal(estadoExpress({ activo: true, franjas: FRANJAS_LV }, LUN_16_00_CHILE).motivo, 'fuera_de_horario');
  assert.equal(estadoExpress({ activo: true, franjas: FRANJAS_LV }, DOM_12_00_CHILE).abierto, false);
  assert.equal(estadoExpress({ activo: true, franjas: [] }, DOM_12_00_CHILE).motivo, 'sin_horario');
  // el borde final es exclusivo: a las 15:00 en punto ya está cerrado
  assert.equal(estadoExpress({ activo: true, franjas: FRANJAS_LV }, new Date('2026-12-14T18:00:00Z')).abierto, false);
});

test('configuración que se escribe en la tienda', () => {
  const c = configParaTienda({ activo: true, franjas: FRANJAS_LV, comunas: ['Ñuñoa', 'Maipú'] }, LUN_12_00_CHILE);
  assert.deepEqual(c, { abierto: true, comunas: ['Maipú', 'Ñuñoa'], palabra: 'express' });
  assert.equal(configParaTienda({ activo: true, franjas: FRANJAS_LV, comunas: [] }, LUN_16_00_CHILE).abierto, false);
});
