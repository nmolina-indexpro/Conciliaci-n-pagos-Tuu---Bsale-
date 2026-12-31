import { test } from 'node:test';
import assert from 'node:assert/strict';
import H from '../../public/atencion-hoja.js';

const item = (calidad, sku, precio, stock, repuesto = 'Repuesto de prueba') => ({ calidad, sku, precio, stock, repuesto });
const EQUIPO = {
  modelo: 'HP 999 Z1',
  ficha: {
    cargador: [item('alternativo', 'CAR-B', 1000, 2), item('original', 'CAR-A', 3000, 1, 'Cargador de prueba - DM'), item('daxis', 'CAR-C', 2000, 0)],
    bateria: [item('daxis', 'BAT-A', 5000, 3)],
    pantalla: [item(undefined, 'PAN-A', 7000, 0)],
  },
  servicios: [{ clave: 'limpieza', sku: 'SRV1', nombre: 'Limpieza de prueba', precio: 900 }, { clave: 'bisagra', sku: 'SRV2', nombre: 'Bisagra', precio: 900 }],
};

test('hoja: solo lo que hay en stock, original primero, con lo elegido marcado y la mantención', () => {
  const h = H.armar(EQUIPO, [{ id: 'bateria|BAT-A' }]);
  assert.deepEqual(h.secciones.map((s) => s.clave), ['cargador', 'bateria', 'mantencion']);
  assert.deepEqual(h.secciones[0].opciones.map((o) => [o.sku, o.nombre, o.elegido]), [['CAR-A', 'Original', false], ['CAR-B', 'Alternativo', false]]);
  assert.equal(h.secciones[0].opciones[0].detalle, 'Cargador de prueba');
  assert.equal(h.secciones[1].opciones[0].elegido, true);
  assert.deepEqual(h.secciones[2].opciones.map((o) => o.sku), ['SRV1']);
  assert.ok(h.secciones.every((s) => s.porque));
});

test('hoja: la impresa no trae botones y la de pantalla sí; el texto se escapa', () => {
  const h = H.armar({ ...EQUIPO, modelo: 'HP <b>9</b>' }, []);
  const impresa = H.html(h, { fecha: '01-01-2027' });
  assert.ok(!impresa.includes('<button'));
  assert.ok(impresa.includes('HP &lt;b&gt;9&lt;/b&gt;'));
  assert.ok(impresa.includes('Precios con IVA al 01-01-2027'));
  assert.ok(H.html(h, { pantalla: true }).includes('data-hoja-agregar="cargador|CAR-A"'));
  assert.ok(H.html(H.armar({ modelo: 'HP 1', ficha: {}, servicios: [] })).includes('no tenemos repuestos en stock'));
});
