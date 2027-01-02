// Metas por agregados de "Atención en mesón": cálculo, confirmación contra Bsale (simulado), modelos enlazados y acceso privado. Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import A from '../../public/atencion-calculo.js';
import { manejarMetas, limpiarConfig } from '../../lib/atencion-metas.js';
import { manejarAtencionMeson } from '../../lib/atencion-meson.js';
import { duenosDePagina } from '../../lib/acceso-privado.js';
import { reiniciarUnaVez } from '../../lib/una-vez.js';

const item = (tipo, sku, precio = 1000) => ({ tipo, sku, nombre: tipo + ' ' + sku, precio });
const respuesta = () => ({ setHeader() {}, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } });

test('módulo privado: un administrador con otro correo recibe 403 y la página está en las privadas', async () => {
  const res = respuesta();
  await manejarAtencionMeson({ method: 'GET', query: { accion: 'metas' } }, res, { uid: 2, rol: 'admin', email: 'otra.persona@ejemplo.test' }, {});
  assert.equal(res.code, 403);
  assert.ok(duenosDePagina('/atencion-meson.html'));
});

test('lo que vino a buscar no cuenta y el documento manda sobre lo apretado', () => {
  const marcados = A.marcarPedido([item('cargador', 'C1'), item('pantalla', 'P1'), item('servicio', 'S1')], 'pantalla');
  assert.deepEqual(marcados.map((i) => i.base), [false, true, false]);
  const cruzado = A.cruzarBoleta(marcados.map((i) => ({ ...i, estado: 'por_confirmar' })), [{ sku: 'p1', cantidad: 1, monto: 5000 }, { sku: 'C1', cantidad: 2, monto: 1800 }]);
  assert.deepEqual(cruzado.map((i) => [i.estado, i.monto]), [['confirmado', 900], ['confirmado', 5000], ['no_esta', 0]]);
  const devuelto = A.aplicarDevoluciones(cruzado, [{ sku: 'C1', cantidad: 1, monto: 900 }]);
  assert.equal(devuelto[0].estado, 'devuelto');
  // Revisar dos veces no descuenta dos veces.
  assert.deepEqual(A.aplicarDevoluciones(devuelto, [{ sku: 'C1', cantidad: 1, monto: 900 }]).map((i) => i.estado), devuelto.map((i) => i.estado));
});

test('porcentaje por agregado y bono del nivel más alto, sin acumular', () => {
  const atencion = (n) => ({ items: [{ base: true, estado: 'confirmado', monto: 9999 }, ...Array.from({ length: n }, () => ({ base: false, estado: 'confirmado', monto: 10000 }))] });
  const r = A.resumenMetas([atencion(25), { items: [{ base: false, estado: 'por_confirmar', monto: 0 }] }]);
  assert.deepEqual([r.confirmados, r.porConfirmar, r.porAgregado, r.bono, r.total, r.nivel.n, r.siguiente.n], [25, 1, 25 * 300, 25000, 32500, 'Plata', 'Oro']);
});

test('cada agregado paga según lo que es: Daxis, pantalla, cargador, limpiezas, otros servicios y lo demás', () => {
  const items = [
    ['cargador', 'CARDXHP01', 'Cargador Daxis', 2], ['bateria', 'XX1', 'Batería Hp - Daxis', 2], ['bateria', 'XX2', 'Batería Alternativa Premium', 2],
    ['pantalla', 'P1', 'Pantalla', 1], ['cargador', 'C1', 'Cargador Original', 1], ['servicio', 'SER009', 'Limpieza interna estándar', 3],
    ['servicio', 'SER020', 'Limpieza avanzada', 5], ['servicio', 'SER010', 'Limpieza MacBook', 5], ['servicio', 'SER003', 'Formateo', 2],
    ['bateria', 'B1', 'Batería Original', 3], ['funda', 'F1', 'Funda 14"', 3], ['producto', 'X1', 'Mouse', 3],
  ];
  for (const [tipo, sku, nombre, pct] of items) assert.equal(A.porcentajeDe({ tipo, sku, nombre }), pct, sku);
  assert.equal(A.porcentajeDe({ tipo: 'pantalla', sku: 'P1' }, { porcentaje: 3, porcentajes: { pantalla: 4 } }), 4);
  const confirmados = items.map(([tipo, sku, nombre]) => ({ tipo, sku, nombre, base: false, estado: 'confirmado', monto: 10000 }));
  assert.equal(A.resumenMetas([{ items: confirmados }]).porAgregado, items.reduce((a, i) => a + i[3] * 100, 0));
});

test('modelo completo: las tres categorías de la misma persona y aprobadas; cuenta el mes de la última', () => {
  const p = (tipo, modelo, quien, estado = 'aprobada', creado = '2027-01-10T15:00:00Z') => ({ tipo, marca: 'Acme', modelo, marca_norm: 'ACME', modelo_norm: modelo, creado_por: quien, estado, creado_en: creado });
  const filas = [
    p('cargador', 'M1', 'Ana', 'aprobada', '2026-12-20T15:00:00Z'), p('bateria', 'M1', 'Ana'), p('pantalla', 'M1', 'Ana'),
    p('cargador', 'M2', 'Ana'), p('bateria', 'M2', 'Ana'), p('pantalla', 'M2', 'Ana', 'pendiente'),
    p('cargador', 'M3', 'Ana'), p('bateria', 'M3', 'Beto'), p('pantalla', 'M3', 'Ana', 'rechazada'),
  ];
  const ana = A.modelosDelMes(filas, '2027-01').get('Ana');
  assert.deepEqual([ana.completos.length, ana.porAprobar.length, ana.aMedias[0].faltan], [1, 1, ['bateria', 'pantalla']]);
  assert.equal(A.modelosDelMes(filas, '2026-12').get('Ana'), undefined);
  assert.equal(A.bonoModelos(29), 0);
  assert.equal(A.bonoModelos(30), 20000);
});

test('configuración: se guardan solo valores válidos', () => {
  const buena = { porcentaje: '3', metaDia: '3', niveles: [{ n: 'B', min: '5', bono: '1000' }, { n: 'A', min: '2', bono: '500' }], modelos: { meta: '30', bono: '30000' } };
  assert.deepEqual(limpiarConfig(buena).niveles.map((n) => n.n), ['A', 'B']);
  assert.equal(limpiarConfig(buena).modelos.bono, 30000);
  assert.equal(limpiarConfig({ ...buena, porcentaje: 80 }), null);
  assert.deepEqual(limpiarConfig(buena).porcentajes, A.CONFIG_METAS.porcentajes);
  assert.equal(limpiarConfig({ ...buena, porcentajes: { pantalla: '1.5' } }).porcentajes.pantalla, 1.5);
  assert.equal(limpiarConfig({ ...buena, porcentajes: { daxis: 80 } }), null);
  assert.equal(limpiarConfig({ ...buena, modelos: { meta: 0, bono: 1 } }), null);
  assert.equal(limpiarConfig({ ...buena, niveles: [] }), null);
});

test('venta: se confirma contra Bsale, no se reutiliza el documento y la nota de crédito descuenta', async () => {
  reiniciarUnaVez();
  const db = new PGlite();
  const sql = async (trozos, ...v) => ({ rows: (await db.query(trozos.reduce((t, p, i) => t + p + (i < v.length ? `$${i + 1}` : ''), ''), v)).rows });
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
  const epoca = Date.parse(hoy + 'T00:00:00Z') / 1000;
  const detalle = (code, quantity, totalAmount) => ({ variant: { code }, quantity, totalAmount });
  let devoluciones = [];
  const bsaleGet = async (ruta) => {
    if (ruta.startsWith('/documents.json?number=100&')) return { items: [{ id: 7, number: 100, state: 0, emissionDate: epoca, document_type: { name: 'BOLETA ELECTRÓNICA' } }] };
    if (ruta.startsWith('/documents.json?number=')) return { items: [] };
    if (ruta.startsWith('/documents/7/details')) return { items: [detalle('PAN1', 1, 50000), detalle('CAR1', 1, 20000)] };
    if (ruta.startsWith('/documents/8/details')) return { items: [detalle('CAR1', 1, 20000)] };
    if (ruta.startsWith('/returns.json')) return { items: devoluciones };
    throw new Error('ruta no esperada ' + ruta);
  };
  const pedir = async (accion, body, method = 'POST') => {
    const res = respuesta();
    await manejarMetas({ method, query: { accion }, body }, res, { uid: 1, nombre: 'Ana' }, { sql, bsaleGet });
    return res;
  };
  const items = [item('pantalla', 'PAN1', 50000), item('cargador', 'CAR1', 22000), item('servicio', 'SER1', 9000)];
  assert.equal((await pedir('venta', { pidio: 'pantalla', items, doc: { tipo: 'boleta', numero: '999' } })).code, 400); // número que no existe
  const sinNumero = await pedir('venta', { pidio: 'pantalla', items });
  assert.equal(sinNumero.body.vendedores[0].porConfirmar, 2);
  const id = sinNumero.body.atenciones[0].id;
  const ok = await pedir('confirmar', { id, doc: { tipo: 'boleta', numero: '100' } });
  assert.deepEqual([ok.body.vendedores[0].confirmados, ok.body.vendedores[0].porAgregado], [1, 200]); // 1 % de lo cobrado por el cargador
  assert.match(ok.body.aviso, /servicio SER1/);
  assert.equal((await pedir('venta', { pidio: 'pantalla', items, doc: { tipo: 'boleta', numero: '100' } })).code, 400);
  devoluciones = [{ reference_document: { id: 7 }, credit_note: { id: 8, state: 0 } }];
  assert.equal((await pedir('revisar', { id })).body.devueltos, 1);
  assert.equal((await pedir('metas', {}, 'GET')).body.vendedores[0].porAgregado, 0);
  const guardada = await pedir('config', { config: { ...A.CONFIG_METAS, porcentaje: 5 } });
  assert.equal(guardada.body.config.porcentaje, 5);
  assert.equal((await pedir('sin-compra', { pidio: 'bateria' })).body.vendedores[0].atenciones, 2);
});
