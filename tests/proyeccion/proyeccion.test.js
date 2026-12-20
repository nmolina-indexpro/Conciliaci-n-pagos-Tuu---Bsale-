import { test } from 'node:test';
import assert from 'node:assert/strict';
import PROY from '../../public/proyeccion-calculo.js';
import { esDuenoProyeccion, duenosDePagina, normalizarCorreo } from '../../lib/acceso-privado.js';
import { calcularFactorCierre, extraerCompras, anioBaseDefecto, desdeCompras, esIngresoNoCompra, numeroFactura } from '../../lib/proyeccion.js';

const cerca = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} no está cerca de ${b}`);

// 1.000 pantallas al año, parejo (1.000/12 por mes), precio neto 50.000 y costo 30.000.
function datosPantallas({ stock = 0, camino = 0, costo = 30000, extra = [] } = {}) {
  const ventas = [];
  for (let m = 1; m <= 12; m++) ventas.push([0, `2026-${String(m).padStart(2, '0')}`, 1000 / 12, (1000 / 12) * 50000]);
  return {
    anioBase: 2026, parcial: null,
    skus: [{ sku: 'PAN15', nombre: 'Pantalla 15.6', cat: 'Pantalla Notebook', marca: 'Pantalla', costo, stock, camino, ult: '2026-12-10', prov: null, compras: [], transito: false }, ...extra],
    ventas,
  };
}

test('acceso privado: solo el dueño, sin importar mayúsculas ni espacios', () => {
  assert.equal(esDuenoProyeccion('nmolina@indexpro.cl'), true);
  assert.equal(esDuenoProyeccion('  NMolina@IndexPro.cl '), true);
  assert.equal(esDuenoProyeccion('nmolina@indexstore.cl'), false);
  assert.equal(esDuenoProyeccion('otro@indexpro.cl'), false);
  assert.equal(esDuenoProyeccion(null), false);
  assert.equal(normalizarCorreo(' A@B.cl '), 'a@b.cl');
  assert.ok(duenosDePagina('/proyeccion-2027.html'));
  assert.equal(duenosDePagina('/home.html'), null);
  assert.equal(duenosDePagina('constructor'), null); // no se puede colar una propiedad heredada
});

test('meta de unidades: 1.000 pantallas con +10 % son 1.100 y con +15 % son 1.150', () => {
  const base = PROY.construirBase(datosPantallas(), { crecimiento: 10, coberturaMeses: 0 });
  const p = PROY.planificar(base);
  cerca(p.total.U0, 1000); cerca(p.total.U1, 1100); cerca(p.total.V1, 1100 * 50000, 1);
  const p15 = PROY.planificar(base, { crecimientoGlobal: 15 });
  cerca(p15.total.U1, 1150);
});

test('presupuesto: sin stock ni cobertura se compra lo que se vende; la inversión es unidades x costo', () => {
  const base = PROY.construirBase(datosPantallas(), { crecimiento: 10, coberturaMeses: 0 });
  const t = PROY.planificar(base).total;
  cerca(t.comprasU, 1100); cerca(t.inversion, 1100 * 30000, 1);
  cerca(t.M1, 1100 * 20000, 1); // margen de la meta
  cerca(t.margenPct1, 40);
});

test('presupuesto: la cobertura pide stock al cierre y el stock existente lo descuenta', () => {
  const sinStock = PROY.planificar(PROY.construirBase(datosPantallas(), { crecimiento: 10, coberturaMeses: 2 })).total;
  cerca(sinStock.comprasU, 1100 + 2 * (1100 / 12), 0.5); // vende 1.100 y termina con 2 meses de cobertura
  const conStock = PROY.planificar(PROY.construirBase(datosPantallas({ stock: 100, camino: 50 }), { crecimiento: 10, coberturaMeses: 2 })).total;
  cerca(sinStock.comprasU - conStock.comprasU, 150, 0.5);
  const sobrado = PROY.planificar(PROY.construirBase(datosPantallas({ stock: 5000 }), { crecimiento: 10, coberturaMeses: 2 })).total;
  assert.equal(sobrado.comprasU, 0); // el stock de hoy cubre todo el año
});

test('crecer cuesta más que mantener: la inversión extra y el retorno salen de comparar con 0 %', () => {
  const base = PROY.construirBase(datosPantallas(), { coberturaMeses: 0 });
  const [e0, e5, e10, e15] = PROY.escenarios(base, [0, 5, 10, 15]);
  cerca(e0.inversionExtra, 0); cerca(e10.inversionExtra, 100 * 30000, 1); cerca(e15.inversionExtra, 150 * 30000, 1);
  cerca(e10.margenExtra, 100 * 20000, 1);
  cerca(e10.retornoExtra, 20000 / 30000, 0.001);
  assert.ok(e5.inversion < e10.inversion && e10.inversion < e15.inversion);
});

test('crecimiento distinto por categoría manda sobre el global, y una categoría se puede excluir', () => {
  const extra = [{ sku: 'CAR1', nombre: 'Cargador', cat: 'Cargador', marca: 'HP', costo: 10000, stock: 0, camino: 0, prov: null, compras: [], transito: false }];
  const d = datosPantallas({ extra });
  for (let m = 1; m <= 12; m++) d.ventas.push([1, `2026-${String(m).padStart(2, '0')}`, 10, 10 * 20000]);
  const cfg = { crecimiento: 10, coberturaMeses: 0, categorias: { 'Pantalla Notebook': { crecimiento: 30 }, Cargador: { excluida: true } } };
  const p = PROY.planificar(PROY.construirBase(d, cfg));
  const pan = p.categorias.find((c) => c.nombre === 'Pantalla Notebook'), car = p.categorias.find((c) => c.nombre === 'Cargador');
  cerca(pan.U1, 1300); assert.equal(car.U1, 0); assert.equal(car.excluida, true);
});

test('mes en curso incompleto: se completa con el factor de cierre y el stock descuenta lo que falta vender', () => {
  const d = datosPantallas({ stock: 100 });
  d.ventas = d.ventas.filter((v) => v[1] !== '2026-12'); d.ventas.push([0, '2026-12', 50, 50 * 50000]); // diciembre lleva 50 unidades
  d.parcial = { periodo: '2026-12', factor: 2 };
  const base = PROY.construirBase(d, { coberturaMeses: 0 });
  const s = base.skus[0];
  cerca(s.u0[11], 100); cerca(s.restoMes, 50); // 50 reales + 50 estimadas
  cerca(s.U0, (1000 / 12) * 11 + 100, 0.5);
  const sinCompletar = PROY.construirBase(d, { coberturaMeses: 0, completarMesActual: false });
  cerca(sinCompletar.skus[0].u0[11], 50);
});

test('factor de cierre: estacional si hay año anterior completo, lineal si no', () => {
  const lineal = calcularFactorCierre({ diasMes: 31, diaDatos: 20, prevMesTotal: 0, prevHastaDia: 0, prevMesCompleto: false });
  assert.equal(lineal.metodo, 'lineal'); cerca(lineal.factor, 31 / 20, 0.001);
  const estacional = calcularFactorCierre({ diasMes: 31, diaDatos: 20, prevMesTotal: 1000, prevHastaDia: 500, prevMesCompleto: true });
  assert.equal(estacional.metodo, 'estacional'); cerca(estacional.factor, 2, 0.001);
  const absurdo = calcularFactorCierre({ diasMes: 31, diaDatos: 20, prevMesTotal: 1000, prevHastaDia: 100, prevMesCompleto: true }); // 10x: no se confía
  assert.equal(absurdo.metodo, 'lineal');
  assert.equal(calcularFactorCierre({ diasMes: 31, diaDatos: 31, prevMesTotal: 1, prevHastaDia: 1, prevMesCompleto: true }).factor, 1);
  assert.equal(anioBaseDefecto('2026-12-20'), 2026); assert.equal(anioBaseDefecto('2027-01-10'), 2026);
});

test('origen: manual manda, luego el proveedor de la última compra, el tránsito y Daxis; sin datos se supone nacional', () => {
  const cfg = PROY.normalizarConfig({ proveedoresImportados: ['Daxis'], skus: { A: { origen: 'importado' } }, categorias: { Bat: { origen: 'nacional' } } });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'A', cat: 'X', prov: ['Coimco', '2026-01-01', 1] }, cfg), { origen: 'importado', fuente: 'manual' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'B', cat: 'Bat', prov: ['Daxis', '2026-01-01', 1] }, cfg), { origen: 'nacional', fuente: 'manual' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'C', cat: 'X', prov: ['Daxis SpA', '2026-01-01', 1] }, cfg), { origen: 'importado', fuente: 'recepcion' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'D', cat: 'X', prov: ['Intcomex', '2026-01-01', 1] }, cfg), { origen: 'nacional', fuente: 'recepcion' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'E', cat: 'X', transito: true }, cfg), { origen: 'importado', fuente: 'transito' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'F', cat: 'Cargador Daxis' }, cfg), { origen: 'importado', fuente: 'nombre' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'G', cat: 'X' }, cfg), { origen: 'nacional', fuente: 'supuesto' });
});

function datosDosOrigenes() {
  const skus = [
    { sku: 'NAC', nombre: 'Pantalla nacional', cat: 'Pantalla Notebook', costo: 40000, stock: 0, camino: 0, prov: ['Coimco', '2026-10-01', 40000], compras: [['Coimco', '2026-10-01', 40000], ['Daxis', '2026-08-01', 30000]] },
    { sku: 'IMP', nombre: 'Pantalla importada', cat: 'Pantalla Notebook', costo: 30000, stock: 0, camino: 0, prov: ['Daxis', '2026-09-01', 30000], compras: [['Daxis', '2026-09-01', 30000]] },
  ];
  const ventas = [];
  for (let m = 1; m <= 12; m++) { ventas.push([0, `2026-${String(m).padStart(2, '0')}`, 50, 50 * 70000]); ventas.push([1, `2026-${String(m).padStart(2, '0')}`, 50, 50 * 60000]); }
  return { anioBase: 2026, parcial: null, skus, ventas };
}

test('comparativa nacional vs importado: costo, precio y margen de cada origen', () => {
  const base = PROY.construirBase(datosDosOrigenes(), {});
  const c = PROY.comparativaOrigen(base);
  const f = c.filas[0];
  assert.equal(f.ambos, true);
  cerca(f.nacional.costo, 40000); cerca(f.importado.costo, 30000);
  cerca(f.difCostoPct, -25); // lo importado cuesta 25 % menos
  cerca(f.nacional.margenPct, (70000 - 40000) / 70000 * 100, 0.01);
  cerca(f.importado.margenPct, (65000 - 30000) / 65000 * 100, 0.01); // el costo importado incluye la compra importada de NAC (precio medio 65.000)
  cerca(f.pctImportado, 50);
  const mp = PROY.mismoProducto(base);
  assert.equal(mp.length, 1); assert.equal(mp[0].sku, 'NAC'); cerca(mp[0].difPct, -25);
});

test('el recargo de importación sube el costo importado en todo el plan', () => {
  const sin = PROY.comparativaOrigen(PROY.construirBase(datosDosOrigenes(), {})).filas[0].importado.costo;
  const con = PROY.comparativaOrigen(PROY.construirBase(datosDosOrigenes(), { recargoImportacion: 20 })).filas[0].importado.costo;
  cerca(con / sin, 1.2, 0.0001);
});

test('simular mezcla: importar más baja el costo del presupuesto si lo importado es más barato', () => {
  const base0 = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0 })).total;
  const mix80 = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0, categorias: { 'Pantalla Notebook': { mixImportado: 80 } } })).total;
  const mix0 = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0, categorias: { 'Pantalla Notebook': { mixImportado: 0 } } })).total;
  assert.ok(mix80.inversion < base0.inversion && base0.inversion < mix0.inversion);
  // con el mismo % de hoy (50 %) no cambia nada
  const mix50 = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0, categorias: { 'Pantalla Notebook': { mixImportado: 50 } } })).total;
  cerca(mix50.inversion, base0.inversion, 1);
});

test('variación de costos esperada: el dólar sube solo lo importado', () => {
  const sin = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0 })).skus;
  const con = PROY.planificar(PROY.construirBase(datosDosOrigenes(), { crecimiento: 0, coberturaMeses: 0, costoImportadoVar: 10 })).skus;
  cerca(con.find((s) => s.sku === 'IMP').c1 / sin.find((s) => s.sku === 'IMP').c1, 1.1, 0.0001);
  cerca(con.find((s) => s.sku === 'NAC').c1, sin.find((s) => s.sku === 'NAC').c1, 0.0001);
});

test('SKU sin costo: usa el promedio de su categoría y queda marcado; sin categoría con costo, no suma inversión', () => {
  const d = datosPantallas({ extra: [{ sku: 'SIN', nombre: 'Sin costo', cat: 'Pantalla Notebook', costo: null, stock: 0, camino: 0, prov: null, compras: [], transito: false }, { sku: 'SOLO', nombre: 'Solo', cat: 'Otra', costo: null, stock: 0, camino: 0 }] });
  for (let m = 1; m <= 12; m++) { d.ventas.push([1, `2026-${String(m).padStart(2, '0')}`, 10, 10 * 40000]); d.ventas.push([2, `2026-${String(m).padStart(2, '0')}`, 10, 10 * 40000]); }
  const p = PROY.planificar(PROY.construirBase(d, { crecimiento: 0, coberturaMeses: 0 }));
  const sin = p.skus.find((s) => s.sku === 'SIN'), solo = p.skus.find((s) => s.sku === 'SOLO');
  cerca(sin.c0, 30000); assert.equal(sin.costoEstimado, true);
  assert.equal(solo.sinCosto, true); assert.equal(solo.inversion, 0);
  assert.ok(p.total.coberturaCosto < 100); // lo sin costo se informa, no se esconde
});

test('estacionalidad: la compra sigue la curva de ventas de la categoría', () => {
  const d = datosPantallas();
  d.ventas = [[0, '2026-03', 100, 100 * 50000], [0, '2026-11', 500, 500 * 50000], [0, '2026-12', 400, 400 * 50000]];
  const p = PROY.planificar(PROY.construirBase(d, { crecimiento: 0, coberturaMeses: 0 }));
  const cat = p.categorias[0];
  cerca(cat.meses.compraUnid[10], 500); cerca(cat.meses.compraUnid[2], 100); cerca(cat.meses.compraUnid[0], 0);
});

test('configuración: valores fuera de rango o raros se corrigen', () => {
  const c = PROY.normalizarConfig({ crecimiento: 99999, coberturaMeses: -3, precioVar: 'abc', categorias: { X: { crecimiento: 'x', costoNac: -5, mixImportado: 150 }, Y: null }, skus: { Z: { origen: 'marciano' } } });
  assert.equal(c.crecimiento, 500); assert.equal(c.coberturaMeses, 0); assert.equal(c.precioVar, 0);
  assert.deepEqual(c.categorias, { X: { mixImportado: 100 } }); assert.deepEqual(c.skus, {});
  assert.equal(PROY.normalizarConfig(null).crecimiento, 10);
});

test('meses faltantes: avisa los meses del año base y del anterior que no están completos en Bsale', () => {
  const cob = { '2025-12': { completo: true }, '2026-01': { completo: true }, '2026-02': { completo: false } };
  const f = PROY.mesesFaltantes(cob, 2026, '2026-03');
  assert.ok(f.includes('2025-01') && f.includes('2026-02') && f.includes('2026-03'));
  assert.ok(!f.includes('2025-12') && !f.includes('2026-01') && !f.includes('2026-04'));
});

test('compras por proveedor: última compra, sin notas de crédito ni ingresos internos', () => {
  const variantes = new Map([[1, 'SKU1'], [2, 'SKU2']]);
  const rec = (id, fecha, nota, doc, items) => ({ id, rawAdmissionDate: fecha, note: nota, document: doc, documentNumber: String(id), details: { items } });
  const mapa = extraerCompras([
    rec(1, '2026-01-10', 'intcomex', 'Factura', [{ variant: { id: 1 }, cost: 100, quantity: 5 }]),
    rec(2, '2026-03-10', 'intcomex', 'Factura', [{ variant: { id: 1 }, cost: 120, quantity: 5 }, { variant: { id: 2 }, cost: 50, quantity: 1 }]),
    rec(3, '2026-02-10', 'Daxis', 'Factura', [{ variant: { id: 1 }, cost: 80, quantity: 5 }]),
    rec(4, '2026-04-10', 'intcomex', 'Nota de crédito', [{ variant: { id: 1 }, cost: 1, quantity: 5 }]),
    rec(5, '2026-04-11', 'servicio técnico', 'Sin documento', [{ variant: { id: 2 }, cost: 3, quantity: 5 }]),
    rec(6, '2026-04-12', 'intcomex', 'Factura', [{ variant: { id: 99 }, cost: 3, quantity: 5 }, { variant: { id: 2 }, cost: 0, quantity: 5 }]),
  ], variantes);
  const intcomex = mapa.get('SKU1|Intcomex'), daxis = mapa.get('SKU1|Daxis');
  assert.equal(intcomex.costo, 120); assert.equal(intcomex.fecha, '2026-03-10'); assert.equal(intcomex.compras, 2);
  assert.equal(daxis.costo, 80);
  assert.equal(mapa.size, 3); // SKU1|Intcomex, SKU1|Daxis, SKU2|Intcomex (la NC, el ingreso interno, la variante desconocida y el costo 0 no cuentan)
});

test('importación directa: sin referencia o con guía MTJ cuenta como importado, solo donde se importa', () => {
  const variantes = new Map([[1, 'PANT1'], [2, 'SSD1']]);
  const item = (id, cost) => [{ variant: { id }, cost, quantity: 5 }];
  const mapa = extraerCompras([
    { id: 1, rawAdmissionDate: '2026-11-12', document: 'Sin Documento', documentNumber: '11997', details: { items: item(1, 37540) } },
    { id: 2, rawAdmissionDate: '2026-11-23', document: 'Guía', documentNumber: 'MTJZH3175', details: { items: item(1, 34630) } },
    { id: 3, rawAdmissionDate: '2026-11-24', document: 'Factura', documentNumber: '20994', note: 'Intcomex', details: { items: item(1, 40000) } },
    { id: 4, rawAdmissionDate: '2026-11-25', document: 'Sin Documento', documentNumber: 'Laptop Center', details: { items: item(2, 22000) } },
    { id: 5, rawAdmissionDate: '2026-11-26', document: 'Factura', documentNumber: '555', details: { items: item(2, 21000) } },
  ], variantes);
  assert.equal(mapa.get('PANT1|Importación directa').compras, 2);
  assert.equal(mapa.get('PANT1|Importación directa').costo, 34630); // la más nueva
  assert.ok(mapa.get('PANT1|Intcomex'));
  assert.ok(mapa.get('SSD1|Laptop Center'), 'con texto en el número manda ese nombre'); // proveedor nombrado
  assert.ok(!mapa.has('SSD1|Importación directa'), 'una factura con número no es importación directa');
  assert.equal(PROY.PROV_DIRECTA, 'Importación directa');
});

test('importación directa: reglas por tipo de producto (pantallas, cargadores originales sin Asus, baterías originales HP/Dell)', () => {
  const ok = (s) => PROY.aplicaImportacionDirecta(s);
  assert.equal(ok({ cat: 'Pantalla Notebook', nombre: 'Pantalla 15.6 LED' }), true);
  assert.equal(ok({ cat: 'Pantalla All in One', nombre: 'Pantalla 21.5' }), true);
  assert.equal(ok({ cat: 'Pantalla Celular', nombre: 'Pantalla iPhone' }), false);
  assert.equal(ok({ cat: 'Cargador Original', nombre: 'Cargador original HP 65W', marca: 'HP' }), true);
  assert.equal(ok({ cat: 'Cargador Original', nombre: 'Cargador original Asus 65W', marca: 'Asus' }), false);
  assert.equal(ok({ cat: 'Cargador Daxis', nombre: 'Cargador genérico 65W', marca: 'Daxis' }), true); // línea Daxis: importado igual
  assert.equal(ok({ cat: 'Batería Original', nombre: 'Batería original Dell', marca: 'Dell' }), true);
  assert.equal(ok({ cat: 'Batería Original', nombre: 'Batería original HP', marca: 'HP' }), true);
  assert.equal(ok({ cat: 'Batería Original', nombre: 'Batería original Lenovo', marca: 'Lenovo' }), false);
  assert.equal(ok({ cat: 'Disco SSD', nombre: 'SSD 480GB' }), false);
  const dir = ['Importación directa', '2026-11-23', 34630];
  // pantalla: la compra directa la vuelve importada; SSD: se ignora y queda nacional por su otra compra
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'P', cat: 'Pantalla Notebook', prov: dir, compras: [dir] }, PROY.CONFIG_DEFECTO), { origen: 'importado', fuente: 'recepcion' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'S', cat: 'Disco SSD', prov: dir, compras: [dir] }, PROY.CONFIG_DEFECTO), { origen: 'nacional', fuente: 'supuesto' });
  assert.deepEqual(PROY.clasificarOrigen({ sku: 'A', cat: 'Cargador Original', nombre: 'Cargador original Asus', marca: 'Asus', prov: dir, compras: [dir] }, PROY.CONFIG_DEFECTO), { origen: 'nacional', fuente: 'supuesto' });
});

test('comparativa: solo las 6 líneas que se importan; el resto queda fuera', () => {
  const g = PROY.grupoProducto;
  assert.equal(g({ cat: 'Pantalla Notebook' }), 'Pantallas notebook');
  assert.equal(g({ cat: 'Pantalla All In One' }), 'Pantallas all-in-one');
  assert.equal(g({ cat: 'Cargador Original', nombre: 'Cargador original Asus' }), 'Cargadores originales');
  assert.equal(g({ cat: 'Batería Original', nombre: 'Batería original HP' }), 'Baterías originales');
  assert.equal(g({ cat: 'Cargador Daxis' }), 'Cargadores Daxis');
  assert.equal(g({ cat: 'Batería Daxis' }), 'Baterías Daxis');
  for (const cat of ['Disco SSD', 'Teclado Notebook', 'Pantalla Celular', 'Cargador Genérico', 'Batería Notebook']) assert.equal(g({ cat }), null, cat);
  assert.equal(PROY.GRUPOS_COMPARABLES.length, 6);
  const datos = { anioBase: 2026, parcial: null, ventas: [], skus: [
    { sku: 'PN', nombre: 'Pantalla 15.6', cat: 'Pantalla Notebook', costo: 40000, prov: ['Coimco', '2026-10-01', 40000], compras: [['Coimco', '2026-10-01', 40000]] },
    { sku: 'SSD', nombre: 'SSD 480', cat: 'Disco SSD', costo: 20000, prov: ['Daxis', '2026-10-01', 20000], compras: [['Daxis', '2026-10-01', 20000], ['Intcomex', '2026-09-01', 22000]] }] };
  for (let m = 1; m <= 12; m++) { const p = `2026-${String(m).padStart(2, '0')}`; datos.ventas.push([0, p, 10, 700000], [1, p, 10, 400000]); }
  const cmp = PROY.comparativaOrigen(PROY.construirBase(datos, {}));
  assert.deepEqual(cmp.filas.map((f) => f.cat), ['Pantalla Notebook']);
  assert.equal(cmp.total.importado.U0, 0); // el SSD (importado por Daxis) no entra
  assert.equal(PROY.mismoProducto(PROY.construirBase(datos, {})).length, 0); // tampoco en «mismo producto»
});

test('costo por origen: un modelo importado usa su última compra importada, no el último costo de cualquier origen', () => {
  const datos = { anioBase: 2026, parcial: null, ventas: [], skus: [
    // el último costo de Bsale (45.000) es de una compra nacional reciente; la importación directa más barata (34.630) es su origen actual
    { sku: 'PN', nombre: 'Pantalla 15.6', cat: 'Pantalla Notebook', costo: 45000, prov: ['Coimco', '2026-12-01', 45000],
      compras: [['Coimco', '2026-12-01', 45000], ['Importación directa', '2026-11-23', 34630]] },
    { sku: 'PN2', nombre: 'Pantalla 14', cat: 'Pantalla Notebook', costo: 30000, prov: ['Coimco', '2026-10-01', 30000], compras: [['Coimco', '2026-10-01', 30000]] },
    { sku: 'PN3', nombre: 'Pantalla 13', cat: 'Pantalla Notebook', costo: null, prov: null, compras: [] }] };
  for (let m = 1; m <= 12; m++) { const p = `2026-${String(m).padStart(2, '0')}`; datos.ventas.push([0, p, 10, 700000], [1, p, 10, 700000], [2, p, 10, 600000]); }
  const base = PROY.construirBase(datos, {});
  const [pn, pn2, pn3] = base.skus;
  // PN: la última compra de Bsale es nacional, pero su origen (por esa última compra) es nacional → costo 45.000; sin embargo con origen manual importado usa 34.630
  assert.equal(pn.origen, 'nacional'); assert.equal(pn.costoBase, 45000);
  const manual = PROY.construirBase(datos, { skus: { PN: { origen: 'importado' } } }).skus[0];
  assert.equal(manual.origen, 'importado'); assert.equal(manual.costoBase, 34630); assert.equal(manual.costoFuente, 'compra');
  assert.equal(pn2.costoBase, 30000);
  assert.ok(pn3.costoEstimado && pn3.costoFuente === 'promedio'); // sin costo: promedio de su categoría y origen (nacional)
});

test('ventana de compras de 24 meses', () => {
  assert.equal(desdeCompras('2026-12-20'), '2024-12-20');
  assert.equal(desdeCompras('2026-02-28'), '2024-02-28');
  assert.equal(desdeCompras('2028-02-29'), '2026-02-28');
  const variantes = new Map([[1, 'SKU1']]);
  const rec = (id, fecha, nota) => ({ id, rawAdmissionDate: fecha, note: nota, document: 'Factura', documentNumber: String(id), details: { items: [{ variant: { id: 1 }, cost: 100, quantity: 1 }] } });
  const m = extraerCompras([rec(1, '2024-11-01', 'intcomex'), rec(2, '2025-03-01', 'coimco')], variantes, { desde: desdeCompras('2026-12-20') });
  assert.equal(m.size, 1); assert.ok(m.get('SKU1|COIMCO'));
});

test('compras: garantías y recepciones manuales no son compra', () => {
  const variantes = new Map([[1, 'BAT1']]);
  const item = (cost) => [{ variant: { id: 1 }, cost, quantity: 2 }];
  assert.equal(esIngresoNoCompra({ note: 'garantía laptop', document: 'Sin Documento', documentNumber: '' }), true);
  assert.equal(esIngresoNoCompra({ note: 'Recepcion / NICOLAS MOLINA', document: 'Sin Documento' }), true);
  assert.equal(esIngresoNoCompra({ note: '', document: 'Sin Documento', documentNumber: 'Recepcion / NICOLAS MOLINA' }), true);
  assert.equal(esIngresoNoCompra({ note: 'Laptop Center', document: 'Factura', documentNumber: '4500' }), false);
  const mapa = extraerCompras([
    { id: 1, rawAdmissionDate: '2026-09-10', note: 'Recepcion / NICOLAS MOLINA', document: 'Sin Documento', documentNumber: '1', details: { items: item(16500) } },
    { id: 2, rawAdmissionDate: '2026-11-03', note: 'garantía laptop', document: 'Sin Documento', documentNumber: '2', details: { items: item(20500) } },
    { id: 3, rawAdmissionDate: '2026-05-03', note: 'Laptop Center', document: 'Factura Electrónica', documentNumber: '4500', details: { items: item(31000) } },
  ], variantes);
  assert.equal(mapa.size, 1);
  assert.equal(mapa.get('BAT1|Laptop Center').costo, 31000); // la garantía y la recepción manual, aunque más nuevas, no pisan la compra real
});

test('compras: el costo se contrasta con la factura de compra y manda la factura', () => {
  const variantes = new Map([[1, 'BAT1'], [2, 'BAT2'], [3, 'BAT3']]);
  const rec = (id, num, cost, nota = 'Laptop Center') => ({ id, rawAdmissionDate: '2026-11-03', note: nota, document: 'Factura Electrónica', documentNumber: num, details: { items: [{ variant: { id }, cost, quantity: 10 }] } });
  assert.equal(numeroFactura({ document: 'Factura Electrónica', documentNumber: '004500' }), '4500');
  assert.equal(numeroFactura({ document: 'Sin Documento', documentNumber: '11997' }), null);
  assert.equal(numeroFactura({ document: 'Guía', documentNumber: '123' }), null);
  const facturas = new Map([
    ['4500', [{ proveedor: 'LAPTOP CENTER SPA', neto: 290000 }]],   // recepción: 10 x 14.500 = 145.000 -> la factura es casi el doble
    ['4501', [{ proveedor: 'Laptop Center Spa', neto: 155000 }]],   // 10 x 15.500 = 155.000 -> calza
    ['4502', [{ proveedor: 'Laptop Center Spa', neto: 9000000 }]],  // incoherente (más de 5 veces): no se corrige
  ]);
  const mapa = extraerCompras([rec(1, '4500', 14500), rec(2, '4501', 15500), rec(3, '4502', 15500), rec(1, '9999', 7000, 'Intcomex')], variantes, { facturas });
  const a = mapa.get('BAT1|Laptop Center');
  assert.equal(a.verificado, 'ajustado'); assert.equal(a.costo, 29000); assert.equal(a.costoBsale, 14500); assert.match(a.documento, /4500/);
  assert.equal(mapa.get('BAT2|Laptop Center').verificado, 'factura'); assert.equal(mapa.get('BAT2|Laptop Center').costo, 15500);
  assert.equal(mapa.get('BAT3|Laptop Center').verificado, 'revisar'); assert.equal(mapa.get('BAT3|Laptop Center').costo, 15500);
  assert.equal(mapa.get('BAT1|Intcomex').verificado, 'sin factura');
  // sin facturas cargadas no se contrasta
  assert.equal(extraerCompras([rec(1, '4500', 14500)], variantes).get('BAT1|Laptop Center').verificado, null);
});

test('comparativa: el costo importado cuenta aunque hoy el producto se compre en Chile; los sin tipo quedan fuera', () => {
  const skus = [
    { sku: 'CARG1', nombre: 'Cargador original Dell 65W', cat: 'CARGADOR ORIGINAL', stock: 0, camino: 0, prov: ['Laptop Center', '2026-11-03', 20000], compras: [['Laptop Center', '2026-11-03', 20000], ['Importación directa', '2026-09-10', 9000]] },
    { sku: 'SINTIPO', nombre: 'Pantalla notebook 15.6', cat: 'Sin tipo', costo: 500, stock: 0, camino: 0, compras: [] },
  ];
  const ventas = [[0, '2026-05', 10, 10 * 40000], [1, '2026-05', 3, 3 * 50000]];
  const base = PROY.construirBase({ anioBase: 2026, parcial: null, skus, ventas }, {});
  assert.equal(base.skus[0].origen, 'nacional'); // su última compra fue en Chile
  const c = PROY.comparativaOrigen(base);
  assert.equal(c.filas.length, 1, 'Sin tipo no entra');
  assert.equal(c.filas[0].cat, 'CARGADOR ORIGINAL');
  cerca(c.filas[0].nacional.costo, 20000); cerca(c.filas[0].importado.costo, 9000);
  assert.equal(c.filas[0].importado.U0, 0); // las unidades siguen el origen de la última compra
  assert.equal(c.filas[0].ambos, true);
  assert.equal(PROY.grupoProducto({ cat: 'Sin tipo', nombre: 'Pantalla notebook' }), null);
});

test('reparto de unidades: un producto comprado en los dos orígenes se reparte según lo comprado en cada uno', () => {
  // CARG1: 300 u. nacionales (última compra en Chile) y 100 importadas -> 25 % importado; CARG2 solo se compró en Chile
  const skus = [
    { sku: 'CARG1', nombre: 'Cargador original HP 65W', cat: 'CARGADOR ORIGINAL', stock: 0, camino: 0, prov: ['Laptop Center', '2026-09-08', 20000],
      compras: [['Laptop Center', '2026-09-08', 20000, null, null, null, 300], ['Importación directa', '2025-02-17', 10000, null, null, null, 100]] },
    { sku: 'CARG2', nombre: 'Cargador original Dell', cat: 'CARGADOR ORIGINAL', stock: 0, camino: 0, prov: ['Coimco', '2026-10-01', 18000], compras: [['Coimco', '2026-10-01', 18000, null, null, null, 50]] },
  ];
  const ventas = [[0, '2026-05', 100, 100 * 40000], [1, '2026-05', 50, 50 * 36000]];
  const base = PROY.construirBase({ anioBase: 2026, parcial: null, skus, ventas }, {});
  assert.equal(base.skus[0].dividido, true); cerca(base.skus[0].shareImp, 0.25);
  assert.equal(base.skus[1].dividido, false); assert.equal(base.skus[1].shareImp, 0);
  const f = PROY.comparativaOrigen(base).filas[0];
  cerca(f.importado.U0, 25); cerca(f.nacional.U0, 125); cerca(f.pctImportado, 25 / 150 * 100);
  cerca(f.importado.costo, 10000); // la compra importada de CARG1
  cerca(f.nacional.costo, (20000 * 75 + 18000 * 50) / 125);
  // el costo de reposición del producto mixto es el promedio de sus dos últimas compras según el reparto
  const plan = PROY.planificar(base);
  cerca(plan.skus.find((x) => x.sku === 'CARG1').c0, 20000 * 0.75 + 10000 * 0.25);
  cerca(plan.categorias[0].pctImportado, 25 / 150 * 100);
  // un origen marcado a mano manda sobre el reparto
  const manual = PROY.construirBase({ anioBase: 2026, parcial: null, skus, ventas }, { skus: { CARG1: { origen: 'nacional' } } });
  assert.equal(manual.skus[0].dividido, false); assert.equal(manual.skus[0].shareImp, 0);
});
