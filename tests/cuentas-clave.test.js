import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armarCuentas, clasificarRubro, esClienteAjeno, esEmpresa, separarNombre } from '../lib/cuentas-clave.js';

// Datos inventados: el repositorio es público.
const fila = (clienteId, datos = {}) => ({
  clienteId, clienteNombre: `Empresa ${clienteId} Spa`, empresa: null, rut: `76000${String(clienteId).padStart(3, '0')}-1`, telefono: '', email: '', giro: '', comuna: '',
  numCompras: 2, montoTotal: 100000, montoServicios: 0, montoPantallas: 0, montoCargadores: 0, montoBaterias: 0,
  ultimaCompra: '2026-12-01', estado: 'sin_contactar', estadoEn: null, rubroManual: null, historial: [], ...datos,
});

test('clasifica por giro y por nombre', () => {
  assert.equal(clasificarRubro('Colegio de Prueba', ''), 'edu');
  assert.equal(clasificarRubro('Acme Informática Ltda', 'Venta al por mayor'), 'tec');
  assert.equal(clasificarRubro('Acme Ltda', 'Construcción de edificios'), 'con');
  assert.equal(clasificarRubro('Acme Ltda', 'Actividades de contabilidad'), 'pro');
  assert.equal(clasificarRubro('Transportes Acme', ''), 'com');
  assert.equal(clasificarRubro('Acme SpA', ''), 'sin');
});

test('separa empresa y contacto y quita nombres repetidos', () => {
  assert.deepEqual(separarNombre('ACME SPA (Ana Pérez)'), { titulo: 'ACME SPA', contacto: 'Ana Pérez' });
  assert.deepEqual(separarNombre('ACME SPA ACME SPA'), { titulo: 'ACME SPA', contacto: '' });
});

test('reconoce empresas, proveedores extranjeros y empresas propias', () => {
  assert.equal(esEmpresa({ rut: '12.345.678-5', nombre: 'Ana Pérez' }), false);
  assert.equal(esEmpresa({ rut: '76.000.000-1', nombre: 'Acme' }), true);
  assert.equal(esClienteAjeno({ rut: '59.000.000-1', nombre: 'Proveedor Inc' }), true);
  assert.equal(esClienteAjeno({ rut: '76.000.000-1', nombre: 'IndexStore SpA' }), true);
  assert.equal(esClienteAjeno({ rut: '76.000.000-1', nombre: 'Acme SpA' }), false);
});

test('une los registros del mismo RUT y conserva el estado más avanzado', () => {
  const cuentas = armarCuentas([
    fila(9, { rut: '76111111-1', montoTotal: 50000, numCompras: 1, historial: [{ id: 1, comentario: 'a', creadoEn: '2026-12-02' }] }),
    fila(4, { rut: '76.111.111-1', montoTotal: 70000, numCompras: 1, estado: 'contactado', estadoEn: '2026-12-03T10:00:00Z' }),
  ], '2026-12-27');
  assert.equal(cuentas.length, 1);
  assert.equal(cuentas[0].id, 4);
  assert.deepEqual(cuentas[0].ids, [4, 9]);
  assert.equal(cuentas[0].montoTotal, 120000);
  assert.equal(cuentas[0].numCompras, 2);
  assert.equal(cuentas[0].estado, 'contactado');
  assert.equal(cuentas[0].historial[0].clienteId, 9);
});

test('las personas quedan fuera salvo que se les asigne un rubro a mano', () => {
  const persona = { rut: '12345678-5', clienteNombre: 'Ana Pérez' };
  assert.equal(armarCuentas([fila(1, persona)], '2026-12-27').length, 0);
  assert.equal(armarCuentas([fila(1, { ...persona, rubroManual: 'tec' })], '2026-12-27')[0].rubro, 'tec');
});

test('30 cuentas A, 50 B, el resto C, y el plan parte por educación', () => {
  const filas = Array.from({ length: 100 }, (_, i) => fila(i + 1, { montoTotal: 500000 - i * 1000 }));
  filas[20].clienteNombre = 'Colegio de Prueba';
  filas.push(fila(500, { numCompras: 1, montoTotal: 1000 }));
  const cuentas = armarCuentas(filas, '2026-12-27');
  const contar = (p) => cuentas.filter((c) => c.prioridad === p).length;
  assert.deepEqual([contar('A'), contar('B'), contar('C'), contar(null)], [30, 50, 20, 1]);
  assert.equal(cuentas.find((c) => c.orden === 1).titulo, 'Colegio de Prueba');
  assert.equal(cuentas.filter((c) => c.orden).length, 80);
});
