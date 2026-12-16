// Stock histórico (Compras): reconstruye cuánto stock hubo cada día de los últimos 24 meses.
// Bsale solo informa el stock de HOY; el pasado se calcula hacia atrás desde ese número:
//   stock al cierre del día anterior = stock al cierre del día + ventas + consumos − recepciones
// (las recepciones incluyen las notas de crédito, que devuelven mercadería). Mismo criterio que usa Alertas de Stock para los días en quiebre.
// Es una ESTIMACIÓN: un ajuste manual de stock que Bsale no deje como recepción o consumo no se ve. Desde que corre la página se guarda además una foto real de cada día,
// y esos días se muestran con el stock real (no el reconstruido).
// Todo son funciones puras (sin base de datos ni Bsale) para poder probarlas.

export const MESES_VENTANA = 24;

export const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Primer día de la ventana: el día 1 del mes de hace (meses − 1) meses (con 24: 23 meses atrás + el mes en curso = 24 meses calendario).
export function inicioVentana(hoy, meses = MESES_VENTANA) {
  let a = Number(hoy.slice(0, 4)), m = Number(hoy.slice(5, 7)) - (meses - 1);
  while (m < 1) { m += 12; a--; }
  return a + '-' + String(m).padStart(2, '0') + '-01';
}

// ['2025-01', ..., '2026-12']: los meses de la ventana, del más antiguo al más reciente.
export function mesesDeVentana(hoy, meses = MESES_VENTANA) {
  let a = Number(hoy.slice(0, 4)), m = Number(hoy.slice(5, 7));
  const l = [];
  for (let i = 0; i < meses; i++) { l.unshift(a + '-' + String(m).padStart(2, '0')); m--; if (m === 0) { m = 12; a--; } }
  return l;
}

export function fechasEntre(desde, hasta) {
  const l = [];
  for (let d = desde; d <= hasta; d = sumarDias(d, 1)) l.push(d);
  return l;
}

// Último día de cada mes de la ventana (el mes en curso termina hoy): son las columnas "stock al cierre de cada mes".
export function cierresDeMes(meses, hoy) {
  return meses.map((mes) => {
    if (hoy.startsWith(mes)) return hoy;
    const [a, m] = mes.split('-').map(Number);
    return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  });
}

// Stock al cierre de cada día de `fechas` (ascendente, la última es hoy) para un SKU.
// ventas / compras / consumos: { 'YYYY-MM-DD': unidades }. Devuelve un arreglo del mismo largo que fechas.
export function reconstruirSerie(stockHoy, fechas, ventas, compras, consumos) {
  const n = fechas.length;
  const serie = new Array(n);
  let stock = Number(stockHoy) || 0;
  for (let i = n - 1; i >= 0; i--) {
    serie[i] = stock;
    const d = fechas[i];
    stock = stock + ((ventas && ventas[d]) || 0) + ((consumos && consumos[d]) || 0) - ((compras && compras[d]) || 0);
  }
  return serie;
}

// Primer índice desde el que el SKU "existe" en la ventana: su primer movimiento (venta, recepción o consumo) o el primer día con stock. -1 si nunca.
// Sirve para no contar como "sin stock" los días anteriores a que el producto existiera.
export function indiceDeInicio(serie, fechas, ventas, compras, consumos) {
  const primera = (m) => { let min = null; for (const d in (m || {})) if (m[d] && (min == null || d < min)) min = d; return min; };
  const cand = [primera(ventas), primera(compras), primera(consumos)].filter(Boolean).sort()[0] || null;
  let i = cand ? fechas.findIndex((d) => d >= cand) : -1;
  const j = serie.findIndex((v) => v > 0);
  if (j >= 0 && (i < 0 || j < i)) i = j;
  return i;
}

// Arma todo lo que muestra la página.
// entrada: {
//   hoy, meses (opcional),
//   skus: [{ sku, nombre, categoria, stockHoy }]   (el universo: SKU con stock hoy o con movimiento)
//   ventas, compras, consumos: Map(sku -> { fecha: unidades })
// }
// Todo sale del cálculo hacia atrás desde el stock de hoy; las fotos reales de cada día (stock_hist_snapshot_dias) se comparan aparte, no se mezclan.
export function armarHistorico({ hoy, meses = MESES_VENTANA, skus, ventas, compras, consumos }) {
  const listaMeses = mesesDeVentana(hoy, meses);
  const fechas = fechasEntre(inicioVentana(hoy, meses), hoy);
  const cierres = cierresDeMes(listaMeses, hoy);
  const idxCierre = cierres.map((c) => fechas.indexOf(c));
  const n = fechas.length;
  const totalUnidades = new Array(n).fill(0), conStock = new Array(n).fill(0), activos = new Array(n).fill(0);
  const filas = [];
  for (const s of skus) {
    const v = ventas.get(s.sku), c = compras.get(s.sku), k = consumos.get(s.sku);
    const serie = reconstruirSerie(s.stockHoy, fechas, v, c, k);
    const ini = indiceDeInicio(serie, fechas, v, c, k);
    if (ini < 0) continue; // sin ningún movimiento ni stock en toda la ventana: no aporta
    let suma = 0, min = Infinity, max = -Infinity, sin = 0, neg = 0;
    for (let i = ini; i < n; i++) {
      const x = serie[i], xv = x > 0 ? x : 0;
      suma += xv; if (x < min) min = x; if (x > max) max = x;
      if (x <= 0) sin++;
      if (x < 0) neg++;
      totalUnidades[i] += xv; activos[i]++;
      if (x > 0) conStock[i]++;
    }
    const vida = n - ini;
    filas.push({
      sku: s.sku, nombre: s.nombre || s.sku, categoria: s.categoria || 'Sin categoría',
      hoy: serie[n - 1], cierres: idxCierre.map((i) => (i < 0 || i < ini ? null : serie[i])),
      promedio: Math.round((suma / vida) * 10) / 10, min, max, diasSin: sin, diasVida: vida,
      pctConStock: Math.round(((vida - sin) / vida) * 1000) / 10, negativos: neg,
      desde: fechas[ini],
    });
  }
  return {
    hoy, desde: fechas[0], fechas, meses: listaMeses, cierres,
    serie: { unidades: totalUnidades.map((x) => Math.round(x)), conStock, activos },
    skus: filas,
  };
}

// Serie diaria de un solo SKU (para el detalle): [{ fecha, stock, real, ventas, compras, consumos }]
// fotos: Map(fecha -> stock real de ese SKU ese día) con los días que tienen foto real (un día con foto y sin valor para el SKU = 0, por eso se pasa también diasConFoto).
export function detalleSku({ hoy, meses = MESES_VENTANA, stockHoy, ventas, compras, consumos, fotos, diasConFoto }) {
  const fechas = fechasEntre(inicioVentana(hoy, meses), hoy);
  const serie = reconstruirSerie(stockHoy, fechas, ventas, compras, consumos);
  return fechas.map((d, i) => {
    const conFoto = !!(diasConFoto && diasConFoto.has(d));
    return {
      fecha: d, stock: serie[i], real: conFoto ? ((fotos && fotos.get(d)) || 0) : null,
      ventas: (ventas && ventas[d]) || 0, compras: (compras && compras[d]) || 0, consumos: (consumos && consumos[d]) || 0,
    };
  });
}

// ---------- Lectura de Bsale ----------

// Fecha (YYYY-MM-DD) de una recepción o consumo: la fecha "cruda" que trae Bsale si existe; si no, el epoch (que Bsale guarda a medianoche UTC).
export function fechaDeBsale(cruda, epoch) {
  if (typeof cruda === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cruda)) return cruda.slice(0, 10);
  const n = Number(epoch);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString().slice(0, 10) : null;
}

// Filas { movId, varianteId, fecha, cantidad } de una lista de recepciones o consumos de Bsale (con sus líneas ya expandidas en .details.items).
// Un mismo movimiento con la misma variante en dos líneas se suma. Se descartan los anteriores a `desde`.
export function filasDeMovimientos(items, tipo, desde) {
  const filas = new Map();
  for (const m of items || []) {
    const fecha = tipo === 'consumo' ? fechaDeBsale(m.rawConsumptionDate, m.consumptionDate) : fechaDeBsale(m.rawAdmissionDate, m.admissionDate);
    if (!fecha || fecha < desde || m.id == null) continue;
    for (const det of m.details?.items || []) {
      const vid = det.variant?.id;
      const cant = Number(det.quantity) || 0;
      if (vid == null || !cant) continue;
      const k = m.id + '|' + vid;
      const f = filas.get(k) || { movId: m.id, varianteId: vid, fecha, cantidad: 0 };
      f.cantidad += cant;
      filas.set(k, f);
    }
  }
  return [...filas.values()];
}

// Todos los registros de stock de Bsale (uno por variante y bodega) -> { stockId, sku, varianteId, cantidad }. Se usa la misma cantidad que el resto del ERP (disponible).
export function filasDeStock(items) {
  const filas = [];
  for (const s of items || []) {
    const sku = String(s.variant?.code || '').trim().toUpperCase();
    if (!sku || s.id == null) continue;
    filas.push({ stockId: s.id, sku, varianteId: s.variant?.id ?? null, cantidad: Number(s.quantityAvailable ?? s.quantity ?? 0) || 0 });
  }
  return filas;
}
