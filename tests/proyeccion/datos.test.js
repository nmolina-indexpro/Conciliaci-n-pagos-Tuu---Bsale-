// Lectura de datos de la Proyección 2027 contra una base Postgres real en memoria (PGlite): las consultas, la lectura de supuestos y el manejador con su control de acceso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBase } from '../mailing/_pg.js';
import { asegurarTablaVentasDetalle } from '../../lib/detalle-ventas.js';
import { asegurarTablaComparativoVentas, asegurarTablaStockHistorico, asegurarTablaProductosTransito } from '../../lib/db.js';
import { leerDatosProyeccion, leerConfig, guardarConfig, guardarCompras, extraerCompras, cargarFacturas, manejarProyeccion } from '../../lib/proyeccion.js';
import PROY from '../../public/proyeccion-calculo.js';

async function sembrar() {
  const base = await crearBase();
  const { sql } = base;
  await asegurarTablaVentasDetalle(sql); await asegurarTablaComparativoVentas(sql); await asegurarTablaStockHistorico(sql); await asegurarTablaProductosTransito(sql);
  await sql`INSERT INTO comparativo_tipos (id, nombre) VALUES (1, 'Pantalla Notebook'), (2, 'Servicios')`;
  await sql`INSERT INTO comparativo_productos (id, nombre, tipo_id, es_servicio) VALUES (10, 'PANTALLA 15.6 LED', 1, false), (11, 'LIMPIEZA', 2, true)`;
  await sql`INSERT INTO comparativo_catalogo (sku, producto_id, variante_id) VALUES ('PAN1', 10, 100), ('SERV1', 11, 101)`;
  await sql`INSERT INTO comparativo_costos (sku, variante_id, promedio, historial) VALUES ('PAN1', 100, 31000, ${JSON.stringify([{ f: '2026-01-01', c: 30000 }, { f: '2026-06-01', c: 32000 }])}::jsonb)`;
  let doc = 1;
  const venta = async (sku, fecha, cantidad, monto, esNc = false) => {
    await sql`INSERT INTO ventas_detalle (documento_id, sku, periodo, fecha, nombre, cantidad, monto, es_nc) VALUES (${doc++}, ${sku}, ${fecha.slice(0, 7)}, ${fecha}, ${sku === 'PAN1' ? 'Pantalla 15.6' : 'Limpieza'}, ${cantidad}, ${monto}, ${esNc})`;
  };
  for (let m = 1; m <= 11; m++) await venta('PAN1', `2026-${String(m).padStart(2, '0')}-10`, 10, 500000);
  await venta('PAN1', '2026-12-05', 6, 300000); await venta('PAN1', '2026-12-18', 4, 200000);        // diciembre: 10 unidades hasta el día 18
  await venta('PAN1', '2026-11-20', -1, -50000, true);                                                 // nota de crédito: resta
  await venta('PAN1', '2025-12-05', 12, 600000); await venta('PAN1', '2025-12-28', 12, 600000);       // diciembre 2025: la mitad hasta el día 18
  await venta('PAN1', '2025-06-10', 5, 250000);
  await venta('SERV1', '2026-05-10', 3, 90000);                                                         // servicio: no entra
  await sql`INSERT INTO comparativo_estado (clave, completo) VALUES ('vd2-2025-12', true), ('vd2-2026-12', false)`;
  await sql`INSERT INTO stock_hist_actual (stock_id, sku, cantidad) VALUES (1, 'PAN1', 30), (2, 'PAN1', 12)`;
  await sql`INSERT INTO productos_transito_envios (referencia, estado, fecha_eta, productos) VALUES ('ENV1', 'en_transito', '2027-01-15', ${JSON.stringify([{ sku: 'PAN1', nombre: 'PAN1', cantidad: 20 }])}::jsonb), ('ENV0', 'entregado', '2026-03-01', '[]'::jsonb)`;
  return base;
}

const resp = () => { const r = { codigo: 200, cuerpo: null }; r.status = (c) => { r.codigo = c; return r; }; r.json = (b) => { r.cuerpo = b; return r; }; return r; };

test('lee las ventas netas por SKU y mes: resta notas de crédito y deja fuera servicios', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    const d = await leerDatosProyeccion(sql, { hoy: '2026-12-20', anioBase: 2026 });
    assert.equal(d.anioBase, 2026); assert.equal(d.anioObjetivo, 2027);
    assert.deepEqual(d.skus.map((s) => s.sku), ['PAN1']); // SERV1 es servicio
    const s = d.skus[0];
    assert.equal(s.cat, 'Pantalla Notebook'); assert.equal(s.costo, 32000); // último costo del historial, no el promedio
    assert.equal(s.stock, 42); assert.equal(s.camino, 20); assert.equal(s.transito, true);
    const nov = d.ventas.find((v) => v[1] === '2026-11');
    assert.equal(nov[2], 9); assert.equal(nov[3], 450000); // 10 vendidas - 1 devuelta
    const dic = d.ventas.find((v) => v[1] === '2026-12');
    assert.equal(dic[2], 10);
    assert.ok(d.ventas.some((v) => v[1] === '2025-06'));
  } finally { await cerrar(); }
});

test('cierre de diciembre: usa lo que pasó en diciembre del año anterior hasta el mismo día', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    const d = await leerDatosProyeccion(sql, { hoy: '2026-12-20', anioBase: 2026 });
    assert.equal(d.parcial.periodo, '2026-12'); assert.equal(d.parcial.diaDatos, 18); assert.equal(d.parcial.diasMes, 31);
    assert.equal(d.parcial.metodo, 'estacional'); // 2025: 1.200.000 en el mes y 600.000 hasta el día 18 -> x2
    assert.equal(d.parcial.factor, 2);
    assert.equal(d.cobertura['2025-12'].completo, true); assert.equal(d.cobertura['2026-12'].completo, false);
    // alimenta el cálculo de punta a punta
    const base = PROY.construirBase(d, {});
    assert.ok(Math.abs(base.skus[0].u0[11] - 20) < 1e-9);
  } finally { await cerrar(); }
});

test('proveedor de la última compra por SKU llega con la ficha', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    const variantes = new Map([[100, 'PAN1']]);
    await guardarCompras(sql, extraerCompras([
      { id: 1, rawAdmissionDate: '2026-03-01', note: 'daxis', document: 'Factura', details: { items: [{ variant: { id: 100 }, cost: 28000, quantity: 10 }] } },
      { id: 2, rawAdmissionDate: '2026-08-01', note: 'intcomex', document: 'Factura', details: { items: [{ variant: { id: 100 }, cost: 35000, quantity: 10 }] } },
    ], variantes));
    // una segunda lectura con una compra más vieja no pisa la más nueva
    await guardarCompras(sql, extraerCompras([{ id: 3, rawAdmissionDate: '2026-01-01', note: 'intcomex', document: 'Factura', details: { items: [{ variant: { id: 100 }, cost: 20000, quantity: 1 }] } }], variantes));
    const d = await leerDatosProyeccion(sql, { hoy: '2026-12-20', anioBase: 2026 });
    const s = d.skus[0];
    assert.deepEqual(s.prov.slice(0, 3), ['Intcomex', '2026-08-01', 35000]);
    assert.equal(s.compras.length, 2);
    assert.equal(d.origen.registros, 2);
    const base = PROY.construirBase(d, {});
    assert.equal(base.skus[0].origen, 'nacional'); assert.equal(base.skus[0].origenFuente, 'recepcion');
    const mp = PROY.mismoProducto(base);
    assert.equal(mp.length, 1); assert.equal(mp[0].costoNac, 35000); assert.equal(mp[0].costoImp, 28000);
  } finally { await cerrar(); }
});

test('supuestos: se guardan limpios y se leen', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    assert.equal((await leerConfig(sql)).config.crecimiento, 10); // sin nada guardado, rigen los de siempre
    const r = await guardarConfig(sql, { crecimiento: 15, coberturaMeses: 3, categorias: { 'Pantalla Notebook': { crecimiento: 25, origen: 'importado' } } }, 'dueno');
    assert.equal(r.ok, true);
    const l = await leerConfig(sql);
    assert.equal(l.config.crecimiento, 15); assert.equal(l.config.categorias['Pantalla Notebook'].crecimiento, 25); assert.equal(l.guardadoPor, 'dueno');
    await guardarConfig(sql, { crecimiento: 12 }, 'dueno');
    assert.equal((await leerConfig(sql)).config.crecimiento, 12); // se sobreescribe, un solo plan
  } finally { await cerrar(); }
});

test('el manejador es solo del dueño: otro usuario, aunque sea admin, recibe 403', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    const deps = { getSql: async () => sql, fechaHoy: () => '2026-12-20' };
    const otro = resp();
    await manejarProyeccion({ method: 'GET', query: {} }, otro, { email: 'otra@indexstore.cl', rol: 'admin' }, deps);
    assert.equal(otro.codigo, 403);
    const sinSesion = resp();
    await manejarProyeccion({ method: 'GET', query: {} }, sinSesion, null, deps);
    assert.equal(sinSesion.codigo, 403);
    const dueno = resp();
    await manejarProyeccion({ method: 'GET', query: {} }, dueno, { email: 'NMolina@indexpro.cl', rol: 'admin' }, deps);
    assert.equal(dueno.codigo, 200); assert.equal(dueno.cuerpo.ok, true); assert.equal(dueno.cuerpo.datos.skus.length, 1); assert.equal(dueno.cuerpo.config.crecimiento, 10);
    const guardar = resp();
    await manejarProyeccion({ method: 'POST', query: { accion: 'guardar' }, body: { config: { crecimiento: 20 } } }, guardar, { email: 'nmolina@indexpro.cl', rol: 'admin' }, deps);
    assert.equal(guardar.cuerpo.config.crecimiento, 20);
    const guardarAjeno = resp();
    await manejarProyeccion({ method: 'POST', query: { accion: 'guardar' }, body: { config: { crecimiento: 99 } } }, guardarAjeno, { email: 'otra@indexstore.cl', rol: 'admin' }, deps);
    assert.equal(guardarAjeno.codigo, 403);
    assert.equal((await leerConfig(sql)).config.crecimiento, 20); // lo del ajeno no se guardó
  } finally { await cerrar(); }
});

test('compras: contrasta con las facturas de Contabilidad y guarda documento y costo de Bsale', async () => {
  const { sql, cerrar } = await sembrar();
  try {
    const rec = { id: 1, rawAdmissionDate: '2026-11-03', note: 'Laptop Center', document: 'Factura Electrónica', documentNumber: '4500', details: { items: [{ variant: { id: 100 }, cost: 14500, quantity: 10 }] } };
    assert.equal((await cargarFacturas(sql, [rec])).size, 0, 'sin facturas leídas no hay con qué contrastar');
    await sql.query(`INSERT INTO contabilidad_dte (id, clave, proveedor, numero, codigo_sii, fecha, periodo, neto) VALUES
      (1, 'x', 'LAPTOP CENTER SPA', '4500', '33', '2026-11-02', '2026-11', 290000), (2, 'x', 'LAPTOP CENTER SPA', '4500', '61', '2026-11-05', '2026-11', 50000)`);
    const facturas = await cargarFacturas(sql, [rec]);
    assert.equal(facturas.get('4500').length, 1, 'la nota de crédito no cuenta como factura');
    await guardarCompras(sql, extraerCompras([rec], new Map([[100, 'PAN1']]), { facturas }));
    const { rows } = await sql.query('SELECT ultimo_costo::float AS costo, costo_bsale::float AS bsale, verificado, documento, unidades::float AS unidades FROM proy_compras_sku');
    assert.equal(rows[0].costo, 29000); assert.equal(rows[0].bsale, 14500); assert.equal(rows[0].verificado, 'ajustado'); assert.match(rows[0].documento, /4500/); assert.equal(rows[0].unidades, 10);
    const d = await leerDatosProyeccion(sql, { hoy: '2026-12-20', anioBase: 2026 });
    assert.equal(d.skus.find((x) => x.sku === 'PAN1').compras[0][6], 10, 'las unidades llegan en la ficha');
  } finally { await cerrar(); }
});
