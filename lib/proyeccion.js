// /lib/proyeccion.js
// ═════════════════════════════════════════════════════════════════
// Proyección 2027 (página privada: solo nmolina@indexpro.cl, ver lib/acceso-privado.js).
// Entrega al navegador los DATOS CRUDOS del año base (ventas netas por SKU y mes, costo, stock, lo que viene en camino, proveedor de las últimas compras) y los
// supuestos guardados; el cálculo (metas, presupuesto, nacional vs importado) lo hace public/proyeccion-calculo.js en la propia página para que los cambios sean instantáneos.
//
// Fuentes (todo ya existe en el ERP, nada se vuelve a pedir a Bsale al abrir la página):
//   - ventas_detalle (Comercial > Detalle de ventas): líneas netas por documento y SKU, con notas de crédito restando. Sin servicios.
//   - comparativo_* (catálogo, tipo de producto, marcas y costos de Bsale): categoría = tipo de producto; costo = última recepción de mercadería.
//   - stock_hist_actual (Compras > Stock histórico): stock de hoy. productos_transito_envios (Productos en tránsito): lo que viene en camino.
//   - proy_compras_sku: proveedor, fecha y costo de la última compra de cada SKU a cada proveedor (se lee de las recepciones de Bsale con "Leer compras de Bsale").
// Todo es NETO (sin IVA). Los montos de la pantalla son de la empresa: por eso el acceso es solo del dueño.
// ═════════════════════════════════════════════════════════════════
import PROY from '../public/proyeccion-calculo.js';
import { unaVez } from './una-vez.js';
import { asegurarTablaComparativoVentas, asegurarTablaStockHistorico, asegurarTablaProductosTransito, asegurarTablaContabilidad } from './db.js';
import { costoEnFecha } from './comparativo-ventas.js';
import { marcaDeProducto, estadoMeses, mesesEntre, SIN_TIPO } from './detalle-ventas.js';
import { reposicionDeSku } from './frecuencia-precio.js';
import { identificarProveedorRecepcion, fechaDeRecepcion, textoDocumento } from './recepciones-stock.js';
import { esDuenoProyeccion } from './acceso-privado.js';

export const CLAVE_PLAN = 'plan-2027';
export const CLAVE_ESTADO_COMPRAS = 'proy-recep';
export const ANIO_OBJETIVO_DEFECTO = 2027;
export const MESES_COMPRAS = 24; // las compras (proveedor y costo por origen) se miran 24 meses hacia atrás; lo más antiguo no cuenta
// 'AAAA-MM-DD' de hace n meses (mismo día, ajustado al fin de mes si hace falta).
export function desdeCompras(hoy, meses = MESES_COMPRAS) {
  const [a, m, d] = String(hoy).slice(0, 10).split('-').map(Number);
  const t = a * 12 + (m - 1) - meses, aa = Math.floor(t / 12), mm = (t % 12) + 1;
  const ultimo = new Date(Date.UTC(aa, mm, 0)).getUTCDate();
  return `${aa}-${String(mm).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`;
}

export async function asegurarTablasProyeccion(sql) { return unaVez('asegurarTablasProyeccion', () => _asegurarTablasProyeccion(sql)); }
async function _asegurarTablasProyeccion(sql) {
  // Supuestos del plan (un solo plan, se sobreescribe) y su historial corto de cambios.
  await sql.query(`CREATE TABLE IF NOT EXISTS proyeccion_config (clave TEXT PRIMARY KEY, valor JSONB NOT NULL DEFAULT '{}'::jsonb, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // Última compra de cada SKU a cada proveedor, leída de las recepciones de Bsale: de ahí sale si un producto es nacional o importado y su costo por origen.
  await sql.query(`CREATE TABLE IF NOT EXISTS proy_compras_sku (
    sku TEXT NOT NULL, proveedor TEXT NOT NULL, ultima_fecha DATE NOT NULL, ultimo_costo NUMERIC, compras INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (sku, proveedor))`);
  await sql.query(`CREATE INDEX IF NOT EXISTS idx_proy_compras_sku_sku ON proy_compras_sku (sku)`);
  // Documento de la última compra, si su costo se contrastó con la factura de compra y el costo que traía la recepción de Bsale (si se corrigió con la factura).
  await sql.query(`ALTER TABLE proy_compras_sku ADD COLUMN IF NOT EXISTS documento TEXT`);
  await sql.query(`ALTER TABLE proy_compras_sku ADD COLUMN IF NOT EXISTS verificado TEXT`);
  await sql.query(`ALTER TABLE proy_compras_sku ADD COLUMN IF NOT EXISTS costo_bsale NUMERIC`);
  // Unidades compradas a ese proveedor en la ventana de 24 meses: con ellas se reparten las ventas de un producto entre nacional e importado.
  await sql.query(`ALTER TABLE proy_compras_sku ADD COLUMN IF NOT EXISTS unidades NUMERIC`);
}

// ---------------------------------------------------------------- supuestos guardados
export async function leerConfig(sql) {
  await asegurarTablasProyeccion(sql);
  const { rows } = await sql.query('SELECT valor, actualizado_por, actualizado_en FROM proyeccion_config WHERE clave = $1', [CLAVE_PLAN]);
  const f = rows[0];
  return { config: PROY.normalizarConfig(f ? f.valor : null), guardadoPor: f ? f.actualizado_por : null, guardadoEn: f ? f.actualizado_en : null };
}
export async function guardarConfig(sql, config, usuario) {
  await asegurarTablasProyeccion(sql);
  const limpia = PROY.normalizarConfig(config);
  const texto = JSON.stringify(limpia);
  if (texto.length > 200000) return { error: 'Los supuestos son demasiado grandes', status: 400 };
  await sql.query(
    `INSERT INTO proyeccion_config (clave, valor, actualizado_por, actualizado_en) VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`, [CLAVE_PLAN, texto, usuario || null]);
  return { ok: true, config: limpia };
}

// ---------------------------------------------------------------- cierre del mes en curso
const diasDelMes = (periodo) => { const [a, m] = periodo.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };
// Cuánto hay que multiplicar lo vendido hasta hoy para estimar el mes completo.
//  - lineal: días del mes / días transcurridos.
//  - estacional: lo que vendió el MISMO mes del año anterior completo / lo que llevaba hasta ese mismo día (si hay datos de los dos). Se usa solo si es razonable.
export function calcularFactorCierre({ diasMes, diaDatos, prevMesTotal, prevHastaDia, prevMesCompleto }) {
  if (!(diaDatos > 0) || diaDatos >= diasMes) return { factor: 1, metodo: 'ninguno', lineal: 1, estacional: null };
  const lineal = diasMes / diaDatos;
  let estacional = null;
  if (prevMesCompleto && prevHastaDia > 0 && prevMesTotal > 0) estacional = prevMesTotal / prevHastaDia;
  if (estacional != null && estacional >= 1 && estacional <= lineal * 2) return { factor: Math.min(estacional, 4), metodo: 'estacional', lineal, estacional };
  return { factor: Math.min(lineal, 4), metodo: 'lineal', lineal, estacional };
}

// ---------------------------------------------------------------- datos del año base
export function anioBaseDefecto(hoy) {
  const a = Number(hoy.slice(0, 4)), m = Number(hoy.slice(5, 7));
  return m <= 2 ? a - 1 : a; // en enero y febrero el año base es el que acaba de cerrar
}

export async function leerDatosProyeccion(sql, { hoy, anioBase } = {}) {
  await asegurarTablasProyeccion(sql);
  await asegurarTablaComparativoVentas(sql);
  const anio = anioBase || anioBaseDefecto(hoy);
  const desde = `${anio - 1}-01-01`, hasta = `${anio}-12-31`;
  const advertencias = [];

  // 1) ventas netas por SKU y mes (sin servicios: las líneas sin código se conservan agrupadas por su nombre)
  const { rows: ventas } = await sql.query(
    `SELECT v.sku, v.periodo, sum(v.cantidad)::float AS u, sum(v.monto)::float AS m
       FROM ventas_detalle v
       LEFT JOIN comparativo_catalogo c ON c.sku = v.sku LEFT JOIN comparativo_productos p ON p.id = c.producto_id
      WHERE v.fecha >= $1::date AND v.fecha <= $2::date AND COALESCE(p.es_servicio, false) = false
      GROUP BY v.sku, v.periodo`, [desde, hasta]);
  const skus = [...new Set(ventas.map((r) => r.sku))];

  // 2) ficha de cada SKU: último nombre y última venta, tipo (categoría), marca y costo
  const { rows: nombres } = await sql.query(`SELECT DISTINCT ON (sku) sku, nombre FROM ventas_detalle WHERE fecha >= $1::date AND fecha <= $2::date ORDER BY sku, fecha DESC`, [desde, hasta]);
  const { rows: ultimas } = await sql.query(`SELECT sku, max(fecha)::text AS ult FROM ventas_detalle WHERE fecha >= $1::date AND fecha <= $2::date GROUP BY sku`, [desde, hasta]);
  const nombrePor = new Map(nombres.map((r) => [r.sku, r.nombre])), ultPor = new Map(ultimas.map((r) => [r.sku, r.ult]));
  let tipoPor = new Map(), productoPor = new Map(), marcaPor = new Map(), costoPor = new Map();
  if (skus.length) {
    try {
      const { rows: t } = await sql.query(
        `SELECT c.sku, ti.nombre AS tipo, p.nombre AS producto FROM comparativo_catalogo c JOIN comparativo_productos p ON p.id = c.producto_id LEFT JOIN comparativo_tipos ti ON ti.id = p.tipo_id WHERE c.sku = ANY($1::text[])`, [skus]);
      tipoPor = new Map(t.map((x) => [x.sku, x.tipo])); productoPor = new Map(t.filter((x) => x.producto).map((x) => [x.sku, String(x.producto).replace(/\s+/g, ' ').trim()]));
      const { rows: m } = await sql.query('SELECT sku, marca FROM comparativo_marcas_sku WHERE sku = ANY($1::text[])', [skus]);
      marcaPor = new Map(m.map((x) => [x.sku, x.marca]));
      const { rows: k } = await sql.query('SELECT sku, promedio::float AS promedio, historial FROM comparativo_costos WHERE sku = ANY($1::text[]) AND NOT sin_costo', [skus]);
      costoPor = new Map(k.map((x) => [x.sku, { promedio: x.promedio, historial: Array.isArray(x.historial) ? x.historial : [] }]));
    } catch (e) { advertencias.push('El catálogo y los costos de Bsale todavía no se leen: las categorías quedan "Sin tipo" y sin costo.'); }
  }

  // 3) stock de hoy y lo que viene en camino
  let stockPor = new Map(), stockDisponible = true;
  try {
    await asegurarTablaStockHistorico(sql);
    const { rows } = await sql.query('SELECT sku, SUM(cantidad)::float AS stock FROM stock_hist_actual GROUP BY sku');
    stockPor = new Map(rows.map((r) => [r.sku, Math.max(0, r.stock)]));
    if (!rows.length) { stockDisponible = false; advertencias.push('Todavía no hay stock leído de Bsale (Compras > Stock histórico): el presupuesto supone stock cero.'); }
  } catch (e) { stockDisponible = false; advertencias.push('No se pudo leer el stock: el presupuesto supone stock cero.'); }
  let envios = [], enviosActivos = [];
  try {
    await asegurarTablaProductosTransito(sql);
    const { rows } = await sql.query(`SELECT referencia, estado, tipo_transporte, fecha_eta::text AS fecha_eta, productos FROM productos_transito_envios`);
    envios = rows; enviosActivos = rows.filter((e) => e.estado !== 'entregado');
  } catch (e) { /* sin productos en tránsito */ }

  // 4) proveedores de las últimas compras (de las recepciones de Bsale)
  const comprasPor = new Map();
  let comprasRegistros = 0;
  try {
    const { rows } = await sql.query(`SELECT sku, proveedor, ultima_fecha::text AS fecha, ultimo_costo::float AS costo, documento, verificado, costo_bsale::float AS costo_bsale, unidades::float AS unidades FROM proy_compras_sku WHERE sku = ANY($1::text[]) AND ultima_fecha >= $2::date ORDER BY ultima_fecha DESC`, [skus, desdeCompras(hoy)]);
    for (const r of rows) { if (!comprasPor.has(r.sku)) comprasPor.set(r.sku, []); comprasPor.get(r.sku).push([r.proveedor, r.fecha, r.costo, r.documento || null, r.verificado || null, r.costo_bsale, r.unidades]); }
    const { rows: c } = await sql.query('SELECT count(*)::int AS n FROM proy_compras_sku WHERE ultima_fecha >= $1::date', [desdeCompras(hoy)]);
    comprasRegistros = c[0].n;
  } catch (e) { /* aún no se leen */ }
  const { rows: est } = await sql.query('SELECT offset_a, total_a, completo, actualizado_en FROM comparativo_estado WHERE clave = $1', [CLAVE_ESTADO_COMPRAS]);
  const origen = { registros: comprasRegistros, completo: !!(est[0] && est[0].completo), hecho: est[0] ? est[0].offset_a : 0, total: est[0] ? est[0].total_a : null, leidoEn: est[0] ? est[0].actualizado_en : null };

  // 5) fichas para el navegador (SKU = índice en `skus`; las ventas apuntan a ese índice)
  const indice = new Map();
  const fichas = skus.map((sku, i) => {
    indice.set(sku, i);
    const tipo = tipoPor.get(sku) || SIN_TIPO, nombre = nombrePor.get(sku) || sku, producto = productoPor.get(sku);
    const marca = marcaPor.get(sku) || marcaDeProducto({ producto, nombre, tipo });
    const k = costoPor.get(sku);
    const hist = k && k.historial.filter((x) => x && Number(x.c) > 0 && x.f).sort((a, b) => String(a.f).localeCompare(String(b.f)));
    const costo = k ? (hist && hist.length ? Number(hist[hist.length - 1].c) : (Number(k.promedio) > 0 ? Number(k.promedio) : null)) : null;
    const compras = (comprasPor.get(sku) || []).slice(0, 6);
    return {
      sku, nombre, cat: tipo, marca, costo: costo != null ? Math.round(costo * 100) / 100 : null, ult: ultPor.get(sku) || null,
      stock: Math.round((stockPor.get(sku) || 0) * 100) / 100,
      camino: reposicionDeSku(enviosActivos, sku).reduce((s, l) => s + (Number(l.cantidad) || 0), 0),
      transito: envios.length ? reposicionDeSku(envios, sku).length > 0 : false,
      prov: compras[0] || null, compras,
    };
  });
  const filasVentas = ventas.map((r) => [indice.get(r.sku), r.periodo, Math.round(r.u * 100) / 100, Math.round(r.m)]);

  // 6) cierre del mes en curso (solo si el mes en curso es del año base)
  let parcial = null;
  const mesHoy = hoy.slice(0, 7);
  if (mesHoy.startsWith(String(anio))) {
    const { rows: u } = await sql.query(`SELECT max(fecha)::text AS ult FROM ventas_detalle WHERE periodo = $1`, [mesHoy]);
    const ultimoDia = u[0] && u[0].ult ? u[0].ult : null;
    const diaDatos = ultimoDia ? Number(ultimoDia.slice(8, 10)) : 0, diasMes = diasDelMes(mesHoy);
    const prevMes = `${anio - 1}-${mesHoy.slice(5, 7)}`;
    const { rows: pv } = await sql.query(
      `SELECT COALESCE(sum(monto), 0)::float AS total, COALESCE(sum(monto) FILTER (WHERE fecha <= $2::date), 0)::float AS hasta FROM ventas_detalle WHERE periodo = $1`, [prevMes, `${prevMes}-${String(Math.min(diaDatos || 1, diasDelMes(prevMes))).padStart(2, '0')}`]);
    const estPrev = await estadoMeses(sql, [prevMes]);
    const f = calcularFactorCierre({ diasMes, diaDatos, prevMesTotal: pv[0].total, prevHastaDia: pv[0].hasta, prevMesCompleto: !!(estPrev[prevMes] && estPrev[prevMes].completo) });
    parcial = { periodo: mesHoy, diaDatos, diasMes, ultimoDia, factor: Math.round(f.factor * 1000) / 1000, metodo: f.metodo, lineal: Math.round(f.lineal * 1000) / 1000, estacional: f.estacional != null ? Math.round(f.estacional * 1000) / 1000 : null };
  }

  const cobertura = await estadoMeses(sql, mesesEntre(desde, hasta < hoy ? hasta : hoy));
  return { anioBase: anio, anioObjetivo: anio + 1, hoy, parcial, cobertura, origen, stockDisponible, advertencias, skus: fichas, ventas: filasVentas };
}

// ---------------------------------------------------------------- compras por proveedor (de las recepciones de Bsale)
// recepciones: recepciones de Bsale con details expandido. variantes: Map(variante_id -> sku). Devuelve Map("sku|proveedor" -> { sku, proveedor, fecha, costo, compras }).
// Se saltan las notas de crédito (reversan stock, no son compras) y los ingresos internos (servicio técnico, insumos, vitrina).
// Una compra internacional directa entra a Bsale SIN número de referencia («Sin Documento Nº 11997»: solo el correlativo, sin texto ni nota) o con una guía MTJ («Guía Nº MTJZH3175», código del
// proveedor): se guarda con el proveedor «Importación directa». Si la recepción nombra a otro proveedor (Daxis, Coimco…) manda ese nombre. Qué productos pueden ser importación directa lo decide
// el cálculo (PROY.aplicaImportacionDirecta): pantallas de notebook/all-in-one, cargadores originales (no Asus) y baterías originales HP/Dell.
export function esImportacionDirecta(rec) {
  const nota = String((rec && rec.note) || '').trim();
  const documento = String((rec && rec.document) || '').trim();
  const numero = String((rec && rec.documentNumber) || '').trim();
  const texto = `${nota} ${documento} ${numero}`;
  if (/daxis/i.test(texto)) return false; // Daxis ya es el importador conocido
  if (/\bMTJ/i.test(texto)) return true;
  return !nota && (!documento || /^sin documento/i.test(documento)) && /^\d*$/.test(numero);
}
// Ingresos que NO son una compra: garantías (el proveedor repone o devuelve un producto: su costo no es el de compra), devoluciones y recepciones manuales hechas por una persona
// («Recepcion / NOMBRE», sin proveedor ni factura). No cuentan como compra ni para el origen ni para el costo.
const RE_NO_COMPRA = /garant[ií]a|\bRMA\b|devoluci[oó]n/i;
const RE_RECEPCION_MANUAL = /^\s*recepci[oó]n\s*\//i;
export function esIngresoNoCompra(rec) {
  const nota = String((rec && rec.note) || '').trim(), documento = String((rec && rec.document) || '').trim(), numero = String((rec && rec.documentNumber) || '').trim();
  return RE_NO_COMPRA.test(`${nota} ${documento} ${numero}`) || RE_RECEPCION_MANUAL.test(nota) || RE_RECEPCION_MANUAL.test(numero);
}

// El costo que trae una recepción de Bsale lo escribe (o arrastra) quien la ingresa: la FACTURA del proveedor es la que manda. Una recepción con número de factura se contrasta con la
// factura de compra (DTE recibido, tabla contabilidad_dte): si el neto de la recepción (suma de costo x cantidad) no coincide con el neto de la factura, los costos de la recepción se corrigen
// proporcionalmente al neto de la factura (queda marcada «ajustado» con el costo que traía Bsale). Sin factura para contrastar queda «sin factura».
export function numeroFactura(rec) {
  const doc = String((rec && rec.document) || ''), num = String((rec && rec.documentNumber) || '').trim();
  if (/^sin documento/i.test(doc) || /gu[ií]a/i.test(doc) || !/^\d+$/.test(num)) return null;
  return String(Number(num));
}
const normNombre = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function mismoProveedor(a, b) {
  const x = normNombre(a), y = normNombre(b);
  return x.length >= 4 && y.length >= 4 && (x === y || x.includes(y) || y.includes(x));
}
export const TOLERANCIA_FACTURA = 0.03; // diferencia aceptada entre el neto de la recepción y el de la factura
export const FACTOR_FACTURA_MIN = 0.2, FACTOR_FACTURA_MAX = 5; // fuera de esto no se corrige (la recepción es parcial o no es esa factura): queda «revisar»
// facturas: Map(numero sin ceros -> [{ proveedor, neto }]). Devuelve { estado, factor }.
export function contrastarConFactura(rec, proveedor, totalRecepcion, facturas) {
  if (!facturas) return { estado: null, factor: 1 };
  const nf = numeroFactura(rec);
  const candidatas = nf ? (facturas.get(nf) || []).filter((f) => mismoProveedor(f.proveedor, proveedor)) : [];
  if (candidatas.length !== 1 || !(totalRecepcion > 0) || !(candidatas[0].neto > 0)) return { estado: 'sin factura', factor: 1 };
  const factor = candidatas[0].neto / totalRecepcion;
  if (Math.abs(factor - 1) <= TOLERANCIA_FACTURA) return { estado: 'factura', factor: 1 };
  if (factor < FACTOR_FACTURA_MIN || factor > FACTOR_FACTURA_MAX) return { estado: 'revisar', factor: 1 };
  return { estado: 'ajustado', factor };
}
// Lee de contabilidad_dte las facturas de compra con los números de esas recepciones (si Contabilidad aún no leyó esos meses, simplemente no hay con qué contrastar).
export async function cargarFacturas(sql, recepciones) {
  const numeros = [...new Set((recepciones || []).filter((r) => !esIngresoNoCompra(r)).map(numeroFactura).filter(Boolean))];
  const mapa = new Map();
  if (!numeros.length) return mapa;
  try {
    await asegurarTablaContabilidad(sql);
    const { rows } = await sql.query(
      `SELECT ltrim(numero, '0') AS numero, proveedor, neto::float AS neto FROM contabilidad_dte
        WHERE ltrim(numero, '0') = ANY($1::text[]) AND NOT anulado AND incluir AND COALESCE(codigo_sii, '') NOT IN ('55', '56', '60', '61')`, [numeros]);
    for (const r of rows) { if (!mapa.has(r.numero)) mapa.set(r.numero, []); mapa.get(r.numero).push({ proveedor: r.proveedor, neto: r.neto }); }
  } catch (e) { /* sin Contabilidad: no se contrasta */ }
  return mapa;
}
export function extraerCompras(recepciones, variantes, { desde = null, facturas = null } = {}) {
  const salida = new Map();
  for (const rec of recepciones || []) {
    if (/nota de cr[eé]dito/i.test(String(rec.document || ''))) continue;
    if (esIngresoNoCompra(rec)) continue;
    const prov = identificarProveedorRecepcion(rec);
    if (prov.interno) continue;
    const fecha = fechaDeRecepcion(rec);
    if (!fecha || (desde && fecha < desde)) continue; // solo la ventana de compras (24 meses)
    const proveedor = esImportacionDirecta(rec) ? PROY.PROV_DIRECTA : String(prov.nombre || 'Proveedor no indicado').replace(/\s+/g, ' ').trim().slice(0, 80);
    const items = (rec.details && rec.details.items) || [];
    const totalRecepcion = items.reduce((s, d) => s + (Number(d.cost) > 0 && Number(d.quantity) > 0 ? Number(d.cost) * Number(d.quantity) : 0), 0);
    const { estado, factor } = contrastarConFactura(rec, prov.nombre, totalRecepcion, facturas);
    const documento = textoDocumento(rec).slice(0, 60);
    for (const det of items) {
      const sku = variantes.get(Number(det.variant && det.variant.id));
      const costoBsale = Number(det.cost);
      if (!sku || !(costoBsale > 0)) continue;
      const costo = factor === 1 ? costoBsale : Math.round(costoBsale * factor);
      const k = `${sku}|${proveedor}`, x = salida.get(k);
      const datos = { fecha, costo, documento, verificado: estado, costoBsale };
      const cant = Number(det.quantity) > 0 ? Number(det.quantity) : 0;
      if (!x) salida.set(k, { sku, proveedor, compras: 1, unidades: cant, ...datos });
      else { x.compras++; x.unidades += cant; if (fecha >= x.fecha) Object.assign(x, datos); }
    }
  }
  return salida;
}
export async function guardarCompras(sql, mapa) {
  const l = [...mapa.values()];
  await asegurarTablasProyeccion(sql);
  for (let i = 0; i < l.length; i += 1000) {
    const t = l.slice(i, i + 1000);
    await sql.query(
      `INSERT INTO proy_compras_sku (sku, proveedor, ultima_fecha, ultimo_costo, compras, documento, verificado, costo_bsale, unidades)
       SELECT * FROM UNNEST ($1::text[], $2::text[], $3::date[], $4::numeric[], $5::int[], $6::text[], $7::text[], $8::numeric[], $9::numeric[])
       ON CONFLICT (sku, proveedor) DO UPDATE SET
         unidades = COALESCE(proy_compras_sku.unidades, 0) + COALESCE(EXCLUDED.unidades, 0),
         ultimo_costo = CASE WHEN EXCLUDED.ultima_fecha >= proy_compras_sku.ultima_fecha THEN EXCLUDED.ultimo_costo ELSE proy_compras_sku.ultimo_costo END,
         documento = CASE WHEN EXCLUDED.ultima_fecha >= proy_compras_sku.ultima_fecha THEN EXCLUDED.documento ELSE proy_compras_sku.documento END,
         verificado = CASE WHEN EXCLUDED.ultima_fecha >= proy_compras_sku.ultima_fecha THEN EXCLUDED.verificado ELSE proy_compras_sku.verificado END,
         costo_bsale = CASE WHEN EXCLUDED.ultima_fecha >= proy_compras_sku.ultima_fecha THEN EXCLUDED.costo_bsale ELSE proy_compras_sku.costo_bsale END,
         ultima_fecha = GREATEST(proy_compras_sku.ultima_fecha, EXCLUDED.ultima_fecha),
         compras = proy_compras_sku.compras + EXCLUDED.compras`,
      [t.map((x) => x.sku), t.map((x) => x.proveedor), t.map((x) => x.fecha), t.map((x) => x.costo), t.map((x) => x.compras), t.map((x) => x.documento || null), t.map((x) => x.verificado || null), t.map((x) => x.costoBsale ?? null), t.map((x) => x.unidades ?? null)]);
  }
}
export async function mapaVariantes(sql) {
  await asegurarTablaComparativoVentas(sql);
  const { rows } = await sql.query('SELECT variante_id, sku FROM comparativo_catalogo WHERE variante_id IS NOT NULL');
  return new Map(rows.map((r) => [Number(r.variante_id), r.sku]));
}

// ---------------------------------------------------------------- manejador ?recurso=proyeccion
// GET                    -> { datos, config, ... } (todo lo que necesita la página)
// POST ?accion=guardar   -> guarda los supuestos { config }
// El acceso es solo del dueño (correo en lib/acceso-privado.js), aunque otra persona sea administradora.
export async function manejarProyeccion(req, res, sesion, { getSql, fechaHoy }) {
  if (!esDuenoProyeccion(sesion && sesion.email)) return res.status(403).json({ error: 'Esta página es privada' });
  try {
    const sql = await getSql();
    if (req.method === 'POST' && req.query.accion === 'guardar') {
      const r = await guardarConfig(sql, (req.body || {}).config, sesion.email);
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      return res.status(200).json({ ok: true, config: r.config });
    }
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const hoy = fechaHoy();
    const a = Number(req.query.anio);
    const anioBase = Number.isInteger(a) && a >= 2020 && a <= 2100 ? a : anioBaseDefecto(hoy);
    const [datos, cfg] = await Promise.all([leerDatosProyeccion(sql, { hoy, anioBase }), leerConfig(sql)]);
    return res.status(200).json({ ok: true, ...cfg, datos });
  } catch (err) {
    return res.status(200).json({ error: 'No se pudo armar la proyección', detail: String(err.message || err).slice(0, 240) });
  }
}
