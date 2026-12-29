// /lib/laboratorio-inventario.js
// ═════════════════════════════════════════════════════════════════
// Compras > Laboratorio de inventario (página aparte para analizar ventas y quiebres a fondo). Etapa 1: los datos por semana (52 semanas) o por mes (12 meses).
// Todo sale de tablas que el ERP ya llena desde Bsale, sin llamadas extra:
//   · ventas (unidades y neto): ventas_detalle = boletas y facturas menos notas de crédito (sin prepedidos), igual que Detalle de ventas;
//   · quiebres, stock al cierre y entradas: el mismo cálculo del Stock histórico (stock de hoy hacia atrás con comparativo_lineas y stock_hist_mov).
// Solo lectura. Sin costos ni márgenes.
// ═════════════════════════════════════════════════════════════════
import { sumarDias, fechasEntre, inicioVentana, reconstruirSerie, indiceDeInicio } from './stock-historico.js';
import { asegurarTablaComparativoVentas, asegurarTablaStockHistorico, asegurarTablaProductosTransito } from './db.js';
import { asegurarTablaVentasDetalle, marcaDeProducto, mesesEntre } from './detalle-ventas.js';
import { asegurarTablasPlazos, armarEnCamino, enviosLlegados, leerConfig } from './plazos-compra.js';
import { coincideSkuTransito, SEPARADORES_SKU } from './frecuencia-precio.js';

export const SEMANAS = 52;
export const MESES = 12;

// Líneas de envío o servicio que Bsale cobra como producto: no tienen inventario.
const RE_ENVIO_CODIGO = /^\d{8,}$/;
const RE_ENVIO_NOMBRE = /env[ií]o|despacho|chile\s*express|chilexpress|blue\s*express|bluexpress|starken|correos de chile|99\s*minutos|flete|courier|retiro en tienda|^pagado$|^rec[ií]belo$/i;

const primerDiaMes = (iso) => iso.slice(0, 7) + '-01';
const mesAnterior = (inicioMes) => primerDiaMes(sumarDias(inicioMes, -1));
const lunesDe = (iso) => sumarDias(iso, -((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7));
const diasEntreFechas = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

// Los períodos completos más el que está en curso (enCurso: true, termina hoy). semana = lunes a domingo.
export function armarPeriodos(hoy, tipo) {
  const lista = [];
  if (tipo === 'mes') {
    let ini = primerDiaMes(hoy);
    for (let i = 0; i <= MESES; i++) {
      const fin = i === 0 ? hoy : sumarDias(lista[0].ini, -1);
      lista.unshift({ ini, fin, enCurso: i === 0, dias: diasEntreFechas(ini, fin) });
      ini = mesAnterior(ini);
    }
  } else {
    const lunes = lunesDe(hoy);
    for (let i = 0; i <= SEMANAS; i++) {
      const ini = sumarDias(lunes, -7 * i);
      const fin = i === 0 ? hoy : sumarDias(ini, 6);
      lista.unshift({ ini, fin, enCurso: i === 0, dias: diasEntreFechas(ini, fin) });
    }
  }
  return lista;
}

// Las series por período de un producto.
// fechas: todos los días desde los que hay movimientos hasta hoy; ventasStock/compras/consumos: { fecha: unidades } (para reconstruir el stock);
// ventas/neto: { fecha: valor } (lo que se muestra como venta); periodos: de armarPeriodos, todos dentro de `fechas`.
export function seriesProducto({ fechas, indice, periodos, stockHoy, ventasStock, compras, consumos, ventas, neto }) {
  const serie = reconstruirSerie(stockHoy, fechas, ventasStock, compras, consumos);
  const ini = indiceDeInicio(serie, fechas, ventasStock, compras, consumos);
  const hoyIdx = fechas.length - 1;
  // Un día es de quiebre si cerró sin stock y no se vendió nada (el día en que se vendió la última unidad sí tuvo stock). Hoy no cuenta: todavía no termina.
  const enQuiebre = (i) => ini >= 0 && i >= ini && i < hoyIdx && serie[i] <= 0 && !(ventasStock && ventasStock[fechas[i]]);
  const s = { v: [], q: [], st: [], e: [], n: [] };
  for (const p of periodos) {
    const a = indice.get(p.ini), b = indice.get(p.fin);
    let v = 0, n = 0, e = 0, q = 0;
    for (let i = a; i <= b; i++) {
      const d = fechas[i];
      v += (ventas && ventas[d]) || 0;
      n += (neto && neto[d]) || 0;
      e += (compras && compras[d]) || 0;
      if (enQuiebre(i)) q++;
    }
    const existia = ini >= 0 && b >= ini;
    s.v.push(r1(v)); s.n.push(Math.round(n)); s.e.push(r1(e));
    s.q.push(existia ? q : null); s.st.push(existia ? r1(serie[b]) : null);
  }
  // Veces que se quedó sin stock dentro del rango mostrado: cada racha de días en quiebre cuenta una vez.
  let quiebres = 0;
  for (let i = indice.get(periodos[0].ini); i < hoyIdx; i++) if (enQuiebre(i) && !(i > 0 && enQuiebre(i - 1))) quiebres++;
  return { ...s, quiebres, activoDesde: ini >= 0 ? fechas[ini] : null };
}

// Qué falta por leer de Bsale para que las cifras estén completas.
async function estadoDatos(sql, desde, hoy) {
  const { rows } = await sql.query('SELECT clave, completo, actualizado_en FROM comparativo_estado');
  const por = new Map(rows.map((r) => [r.clave, r]));
  const meses = mesesEntre(desde, hoy);
  const ventasMesesFaltan = meses.filter((m) => !por.get('vd2-' + m)?.completo);
  // El stock histórico reconstruye con 24 meses de ventas (docs-AAAA-MM), recepciones, consumos y el stock de hoy.
  const stockFalta = [];
  if (!por.get('sh-stock')?.completo) stockFalta.push('el stock de hoy');
  if (!por.get('sh-recepciones')?.completo) stockFalta.push('las recepciones de mercadería');
  if (!por.get('sh-consumos')?.completo) stockFalta.push('los consumos de stock');
  const docsFaltan = meses.filter((m) => !por.get('docs-' + m)?.completo).length;
  if (docsFaltan) stockFalta.push(`los movimientos de venta de ${docsFaltan} ${docsFaltan === 1 ? 'mes' : 'meses'}`);
  const { rows: [u] } = await sql.query('SELECT max(sincronizado_en) AS ventas FROM ventas_detalle');
  return {
    ventasMesesFaltan, stockFalta, completo: !ventasMesesFaltan.length && !stockFalta.length,
    ventasLeidasEn: u?.ventas || null, stockLeidoEn: por.get('sh-stock')?.completo ? por.get('sh-stock').actualizado_en : null,
  };
}

// Con qué SKU de Bsale calza cada línea de cada envío (la misma regla de reposicionDeSku, sin recorrer todo el catálogo por línea).
// Las filas «Total» que vienen al pegar desde Excel no son productos.
export function cruzarSkus(envios, skus) {
  const porCodigo = new Map();
  for (const s of skus) { const k = String(s).trim().toUpperCase(); if (!porCodigo.has(k)) porCodigo.set(k, []); porCodigo.get(k).push(s); }
  const de = (texto) => {
    const a = String(texto || '').trim().toUpperCase();
    if (!a) return [];
    return [a, ...a.split(SEPARADORES_SKU).filter((t) => t.length >= 4)].flatMap((c) => porCodigo.get(c) || []).filter((s) => coincideSkuTransito(texto, s));
  };
  return (envios || []).map((envio) => ({
    envio,
    lineas: (Array.isArray(envio.productos) ? envio.productos : [])
      .filter((p) => Number(p.cantidad) > 0 && !(!p.sku && /^\s*(sub)?total(es)?\s*:?\s*$/i.test(p.nombre || '')))
      .map((p) => ({ sku: p.sku || '', nombre: p.nombre || '', cantidad: Number(p.cantidad), skus: [...new Set([...de(p.sku), ...de(p.nombre)])] })),
  }));
}

const opcional = async (sql, texto, params = []) => { try { return (await sql.query(texto, params)).rows; } catch { return []; } };

export async function leerLaboratorio(sql, { hoy, periodo = 'semana' }) {
  await asegurarTablaComparativoVentas(sql);
  await asegurarTablaStockHistorico(sql);
  await asegurarTablaVentasDetalle(sql);
  const tipo = periodo === 'mes' ? 'mes' : 'semana';
  const periodos = armarPeriodos(hoy, tipo);
  const desde = periodos[0].ini;
  const desdeStock = inicioVentana(hoy); // 24 meses: así se sabe desde cuándo existe cada producto
  const fechas = fechasEntre(desdeStock, hoy);
  const indice = new Map(fechas.map((d, i) => [d, i]));
  const estado = await estadoDatos(sql, desde, hoy);

  const [stockQ, movVentaQ, movQ, ventasQ, catQ, nombresQ] = await Promise.all([
    sql.query('SELECT sku, sum(cantidad)::float AS c FROM stock_hist_actual GROUP BY sku'),
    sql.query('SELECT sku, fecha::text AS f, sum(cantidad)::float AS c FROM comparativo_lineas WHERE fecha >= $1::date GROUP BY sku, fecha', [desdeStock]),
    sql.query('SELECT c.sku, m.tipo, m.fecha::text AS f, sum(m.cantidad)::float AS c FROM stock_hist_mov m JOIN comparativo_catalogo c ON c.variante_id = m.variante_id WHERE m.fecha >= $1::date GROUP BY c.sku, m.tipo, m.fecha', [desdeStock]),
    sql.query('SELECT sku, fecha::text AS f, sum(cantidad)::float AS c, sum(monto)::float AS n FROM ventas_detalle WHERE fecha >= $1::date AND fecha <= $2::date GROUP BY sku, fecha', [desde, hoy]),
    sql.query(`SELECT c.sku, p.nombre, t.nombre AS categoria, COALESCE(p.es_servicio, false) AS es_servicio FROM comparativo_catalogo c
                 LEFT JOIN comparativo_productos p ON p.id = c.producto_id LEFT JOIN comparativo_tipos t ON t.id = p.tipo_id`),
    sql.query('SELECT DISTINCT ON (sku) sku, nombre FROM ventas_detalle ORDER BY sku, fecha DESC'),
  ]);

  // Datos de apoyo: si alguna de estas tablas todavía no existe, el laboratorio funciona igual.
  const marcas = new Map((await opcional(sql, 'SELECT sku, marca FROM comparativo_marcas_sku')).map((r) => [r.sku, r.marca]));
  const proveedores = new Map((await opcional(sql, 'SELECT DISTINCT ON (sku) sku, proveedor, ultima_fecha::text AS fecha FROM proy_compras_sku ORDER BY sku, ultima_fecha DESC')).map((r) => [r.sku, r]));
  let envios = [], marcasPedido = new Map();
  try {
    await asegurarTablaProductosTransito(sql);
    await asegurarTablasPlazos(sql);
    envios = (await sql.query("SELECT referencia, estado, fecha_eta::text AS fecha_eta, fecha_salida::text AS fecha_salida, created_at::text AS creado, productos FROM productos_transito_envios WHERE estado <> 'entregado'")).rows;
    marcasPedido = new Map((await sql.query('SELECT sku, pedido_cantidad::float AS cantidad, pedido_llega::text AS llega, pedido_en::text AS en FROM plazos_compra_sku WHERE pedido_cantidad > 0')).rows.map((r) => [r.sku, { ...r, en: String(r.en || '').slice(0, 10) }]));
  } catch (e) { console.warn('[laboratorio] en camino:', e.message); }

  const poner = (mapa, sku, f, c) => { let o = mapa.get(sku); if (!o) { o = {}; mapa.set(sku, o); } o[f] = (o[f] || 0) + Number(c); };
  const ventasStock = new Map(), compras = new Map(), consumos = new Map(), ventas = new Map(), neto = new Map();
  for (const r of movVentaQ.rows) poner(ventasStock, r.sku, r.f, r.c);
  for (const r of movQ.rows) poner(r.tipo === 'consumo' ? consumos : compras, r.sku, r.f, r.c);
  for (const r of ventasQ.rows) { poner(ventas, r.sku, r.f, r.c); poner(neto, r.sku, r.f, r.n); }
  const stock = new Map(stockQ.rows.map((r) => [r.sku, Number(r.c) || 0]));
  const catalogo = new Map(catQ.rows.map((r) => [r.sku, r]));
  const nombres = new Map(nombresQ.rows.map((r) => [r.sku, r.nombre]));

  // Universo: lo que hoy tiene stock o se vendió en el rango mostrado.
  const universo = new Set(ventas.keys());
  for (const [sku, n] of stock) if (n !== 0) universo.add(sku);
  // Lo que viene en camino entra al análisis aunque hoy no tenga stock ni ventas.
  const cruce = cruzarSkus(envios, new Set([...universo, ...catalogo.keys()]));
  const enEnvios = new Set(cruce.flatMap((c) => c.lineas.flatMap((l) => l.skus)));
  for (const sku of enEnvios) universo.add(sku);
  const llegados = enviosLlegados({ envios, skus: enEnvios, recepciones: compras });
  const productos = [];
  for (const sku of universo) {
    const cat = catalogo.get(sku), detalle = String(nombres.get(sku) || '').replace(/\s+/g, ' ').trim();
    const base = String(cat?.nombre || '').replace(/\s+/g, ' ').trim();
    if (sku.startsWith('SIN-CODIGO:') || cat?.es_servicio || RE_ENVIO_CODIGO.test(sku) || RE_ENVIO_NOMBRE.test(base || detalle)) continue;
    const nombre = base && detalle && !detalle.toLowerCase().includes(base.toLowerCase()) ? `${base} · ${detalle}` : detalle || base || sku;
    const s = stock.get(sku) || 0;
    const series = seriesProducto({
      fechas, indice, periodos, stockHoy: s,
      ventasStock: ventasStock.get(sku), compras: compras.get(sku), consumos: consumos.get(sku), ventas: ventas.get(sku), neto: neto.get(sku),
    });
    const prov = proveedores.get(sku);
    const enCamino = armarEnCamino({ hoy, sku, envios, marca: marcasPedido.get(sku), recepciones: compras.get(sku), llegados });
    productos.push({
      sku, nombre, categoria: cat?.categoria || 'Sin categoría',
      marca: marcas.get(sku) || marcaDeProducto({ producto: base, nombre: detalle || sku, tipo: cat?.categoria }),
      proveedor: prov?.proveedor || '', ultimaCompra: prov?.fecha || null,
      stock: r1(s), enCamino: r1(enCamino.reduce((t, x) => t + (Number(x.cantidad) || 0), 0)),
      llegadas: enCamino.map((x) => ({ origen: x.origen, referencia: x.referencia, cantidad: r1(x.cantidad), llega: x.llega, atrasado: !!x.atrasado })),
      ...series,
    });
  }
  productos.sort((a, b) => a.sku.localeCompare(b.sku));
  // Plazo de reposición por categoría, el mismo de Compras > Plazos de compra.
  let lineas = {};
  try { lineas = (await leerConfig(sql)).lineas; } catch (e) { console.warn('[laboratorio] plazos:', e.message); }
  // El detalle del cruce, para mostrar qué se contó de cada envío y qué quedó fuera.
  const transito = cruce.map(({ envio: e, lineas: filas }) => ({
    referencia: e.referencia, estado: e.estado, eta: e.fecha_eta || null, salida: e.fecha_salida || null, llego: llegados.has(e),
    lineas: filas.map((l) => ({
      sku: l.sku, nombre: l.nombre, cantidad: l.cantidad,
      cruces: l.skus.map((s) => ({ sku: s, contado: armarEnCamino({ hoy, sku: s, envios: [e], recepciones: compras.get(s), llegados }).length > 0 })),
    })),
  }));
  return { hoy, periodo: tipo, periodos, estado, lineas, productos, transito };
}
