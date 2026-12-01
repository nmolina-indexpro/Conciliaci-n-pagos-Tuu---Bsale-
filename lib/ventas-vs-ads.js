// /lib/ventas-vs-ads.js
// ═════════════════════════════════════════════════════════════════════
// Página "Ventas vs Google Ads" (Análisis): cruza las ventas reales de Bsale (tabla ventas_detalle, la misma del Detalle de ventas) con lo que
// pasó en Google Ads (gasto, clics, conversiones) y con los mensajes reales de WhatsApp que confirma el ERP (tabla wa_clics_ads), semana a semana.
// Sirve para contestar "¿lo que mejoró en Ads se nota en la venta de verdad?" sin armar el cruce a mano cada vez.
//
// - Las semanas van de martes a lunes (se puede cambiar a lunes-domingo). La semana en curso queda marcada como PARCIAL y se compara
//   contra el MISMO tramo de la semana anterior (si hoy es martes, contra el martes anterior), no contra la semana entera.
// - Venta = lo que Bsale llama venta total: neto x 1,19 (IVA), con las notas de crédito restando. Los prepedidos no cuentan (ver detalle-ventas.js).
// - Unidades: solo productos físicos (sin servicios ni envíos).
// - Es solo lectura. El cruce muestra coincidencias, no causas: la venta de la tienda incluye mostrador, WhatsApp y web, no solo lo que trae Ads.
// Todo el armado son funciones puras exportadas (se prueban sin red ni base de datos): tests/ventas-vs-ads.test.js.
// ═════════════════════════════════════════════════════════════════════

export const IVA = 1.19;
export const MIN_SEMANAS = 2;
export const MAX_SEMANAS = 26;
export const DEFAULT_SEMANAS = 8;
export const DIAS_INICIO = { mar: 2, lun: 1 }; // getUTCDay(): 0 = domingo
export const NOMBRES_DIA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
export const LINEAS = ['Cargadores', 'Pantallas', 'Baterías', 'Servicios', 'Otros'];
const TIPOS_SIN_UNIDAD = new Set(['Servicios', 'Sin tipo']); // servicios y envíos no son unidades vendidas

const num = (v) => Number(v || 0);
const redondear = (n, d = 0) => { const f = 10 ** d; return Math.round(num(n) * f) / f; };
const dividir = (a, b, d = 0) => (num(b) > 0 ? redondear(num(a) / num(b), d) : null);
const variacion = (actual, previo) => (num(previo) > 0 ? redondear(num(actual) / num(previo) - 1, 4) : null);

// ── Fechas (ISO AAAA-MM-DD, calculadas en UTC al mediodía para no depender de la zona horaria del servidor) ──
export const sumarDias = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const diaDeSemana = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
export const diasEntre = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
export function inicioDeSemana(iso, inicio = 'mar') {
  const base = DIAS_INICIO[inicio] ?? DIAS_INICIO.mar;
  return sumarDias(iso, -((diaDeSemana(iso) - base + 7) % 7));
}
export function normalizarParametros({ semanas, inicio, ventana } = {}) {
  const s = Math.min(MAX_SEMANAS, Math.max(MIN_SEMANAS, Math.round(Number(semanas)) || DEFAULT_SEMANAS));
  const v = Math.min(14, Math.max(1, Math.round(Number(ventana)) || 2));
  return { semanas: s, inicio: inicio === 'lun' ? 'lun' : 'mar', ventana: v };
}
// Rango que hay que leer: desde el inicio de la semana más antigua que se muestra hasta hoy.
export function rangoDeLectura(hoy, { semanas, inicio }) {
  return { desde: sumarDias(inicioDeSemana(hoy, inicio), -7 * (semanas - 1)), hasta: hoy };
}

// ── Clasificación de producto ───────────────────────────────────────
export function lineaDeTipo(tipo) {
  const t = String(tipo || '');
  if (t === 'Servicios') return 'Servicios';
  if (/cargador/i.test(t)) return 'Cargadores';
  if (/pantalla/i.test(t)) return 'Pantallas';
  if (/bater/i.test(t)) return 'Baterías';
  return 'Otros';
}
export const esProductoFisico = (tipo) => !TIPOS_SIN_UNIDAD.has(String(tipo || ''));

// ── Un día en blanco y cómo se llena ────────────────────────────────
function diaVacio(fecha) {
  const lineas = {};
  for (const l of LINEAS) lineas[l] = { ventas: 0, unidades: 0 };
  return { fecha, dia: NOMBRES_DIA[diaDeSemana(fecha)], ventas: 0, docs: 0, unidades: 0, lineas, gasto: 0, clics: 0, conversiones: 0, toques: 0, mensajes: 0 };
}
export function crearDias(desde, hasta) {
  const dias = new Map();
  for (let f = desde; f <= hasta; f = sumarDias(f, 1)) dias.set(f, diaVacio(f));
  return dias;
}

// Líneas de leerDetalle (lib/detalle-ventas.js): [fecha, documento, índiceSku, índiceVendedor, índiceSucursal, banderas (4 = nota de crédito), cantidad, neto, ...]
export function aplicarVentas(dias, detalle) {
  if (!detalle || !Array.isArray(detalle.lineas)) return;
  const skus = detalle.dic?.skus || [];
  const docsPorDia = new Map();
  for (const l of detalle.lineas) {
    const d = dias.get(l[0]);
    if (!d) continue;
    const tipo = skus[l[2]]?.tipo;
    const venta = num(l[7]) * IVA;
    const esNc = (num(l[5]) & 4) === 4;
    const linea = d.lineas[lineaDeTipo(tipo)];
    d.ventas += venta; linea.ventas += venta;
    if (esProductoFisico(tipo)) { d.unidades += num(l[6]); linea.unidades += num(l[6]); }
    if (!esNc) { let s = docsPorDia.get(d.fecha); if (!s) docsPorDia.set(d.fecha, (s = new Set())); s.add(l[1]); }
  }
  for (const [fecha, s] of docsPorDia) dias.get(fecha).docs = s.size;
}

// Filas de la consulta GAQL por día: { segments: { date }, metrics: { costMicros, clicks, conversions } } (formato REST, camelCase).
export function consultaGastoDiario(desde, hasta) {
  return `SELECT segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions FROM customer WHERE segments.date BETWEEN '${desde}' AND '${hasta}'`;
}
export function aplicarAds(dias, filas) {
  for (const f of filas || []) {
    const d = dias.get(f.segments?.date);
    if (!d) continue;
    d.gasto += num(f.metrics?.costMicros) / 1e6; d.clics += num(f.metrics?.clicks); d.conversiones += num(f.metrics?.conversions);
  }
}
// Filas del ERP: [{ fecha, toques, mensajes }] (wa_clics_ads por día).
export function aplicarMensajes(dias, filas) {
  for (const f of filas || []) {
    const d = dias.get(String(f.fecha).slice(0, 10));
    if (!d) continue;
    d.toques += num(f.toques); d.mensajes += num(f.mensajes);
  }
}

// ── Totales y cifras derivadas de un grupo de días ──────────────────
export function totalizar(lista) {
  const t = { ventas: 0, docs: 0, unidades: 0, lineas: {}, gasto: 0, clics: 0, conversiones: 0, toques: 0, mensajes: 0 };
  for (const l of LINEAS) t.lineas[l] = { ventas: 0, unidades: 0 };
  for (const d of lista) {
    t.ventas += d.ventas; t.docs += d.docs; t.unidades += d.unidades; t.gasto += d.gasto; t.clics += d.clics; t.conversiones += d.conversiones; t.toques += d.toques; t.mensajes += d.mensajes;
    for (const l of LINEAS) { t.lineas[l].ventas += d.lineas[l].ventas; t.lineas[l].unidades += d.lineas[l].unidades; }
  }
  const lineas = {};
  for (const l of LINEAS) lineas[l] = { ventas: redondear(t.lineas[l].ventas), unidades: redondear(t.lineas[l].unidades) };
  return {
    dias: lista.length, desde: lista[0]?.fecha || null, hasta: lista[lista.length - 1]?.fecha || null,
    ventas: redondear(t.ventas), docs: t.docs, unidades: redondear(t.unidades), lineas,
    gasto: redondear(t.gasto), clics: redondear(t.clics), conversiones: redondear(t.conversiones, 1), toques: t.toques, mensajes: t.mensajes,
    ticket_promedio: dividir(t.ventas, t.docs),
    costo_por_conversion: dividir(t.gasto, t.conversiones),
    costo_por_mensaje: dividir(t.gasto, t.mensajes),
    ventas_por_peso_ads: dividir(t.ventas, t.gasto, 1),
  };
}
export function compararTotales(actual, previo) {
  if (!previo) return null;
  return {
    ventas: variacion(actual.ventas, previo.ventas), docs: variacion(actual.docs, previo.docs), unidades: variacion(actual.unidades, previo.unidades),
    gasto: variacion(actual.gasto, previo.gasto), clics: variacion(actual.clics, previo.clics), conversiones: variacion(actual.conversiones, previo.conversiones),
    mensajes: variacion(actual.mensajes, previo.mensajes),
    costo_por_conversion: variacion(actual.costo_por_conversion, previo.costo_por_conversion),
    ventas_por_peso_ads: variacion(actual.ventas_por_peso_ads, previo.ventas_por_peso_ads),
  };
}

// ── Semanas ─────────────────────────────────────────────────────────
// Cada semana lleva su variación contra la semana anterior TRUNCADA al mismo largo (una semana parcial se compara con el mismo tramo, no con la entera).
export function armarSemanas(dias, hoy, { semanas, inicio }) {
  const iniActual = inicioDeSemana(hoy, inicio);
  const lista = [];
  for (let i = semanas - 1; i >= 0; i--) {
    const ini = sumarDias(iniActual, -7 * i);
    const fin = sumarDias(ini, 6) > hoy ? hoy : sumarDias(ini, 6);
    const grupo = []; for (let f = ini; f <= fin; f = sumarDias(f, 1)) { const d = dias.get(f); if (d) grupo.push(d); }
    const t = totalizar(grupo);
    const iniPrevia = sumarDias(ini, -7);
    const previaDias = []; for (let f = iniPrevia; f <= sumarDias(iniPrevia, grupo.length - 1); f = sumarDias(f, 1)) { const d = dias.get(f); if (d) previaDias.push(d); }
    const previa = previaDias.length === grupo.length && grupo.length ? totalizar(previaDias) : null;
    lista.push({ ...t, inicio: ini, fin, parcial: grupo.length < 7, variacion: compararTotales(t, previa), previa_ventas: previa ? previa.ventas : null });
  }
  return lista;
}

// Los últimos N días contra los mismos N días de la semana anterior (por ejemplo "ayer y hoy" contra el lunes y martes anteriores).
export function armarVentana(dias, hoy, n) {
  const tomar = (fin) => { const g = []; for (let i = n - 1; i >= 0; i--) { const d = dias.get(sumarDias(fin, -i)); if (d) g.push(d); } return g; };
  const actual = tomar(hoy), previa = tomar(sumarDias(hoy, -7));
  if (actual.length !== n || previa.length !== n) return null;
  const a = totalizar(actual), p = totalizar(previa);
  return { dias: n, actual: a, previa: p, variacion: compararTotales(a, p) };
}

// Avisos de calidad de los datos para mostrar arriba de la página.
export function armarAvisos({ estadoMeses, hoy, desde, ultimaFechaVentas, errores }) {
  const avisos = [];
  for (const [mes, e] of Object.entries(estadoMeses || {})) {
    if (!e || !e.completo) avisos.push({ nivel: 'alerta', texto: `El mes ${mes} no está leído completo desde Bsale: las ventas de ese mes pueden estar incompletas (se completa en Detalle de ventas).` });
  }
  if (ultimaFechaVentas && ultimaFechaVentas < hoy) {
    const atraso = diasEntre(ultimaFechaVentas, hoy);
    avisos.push({ nivel: 'info', texto: `La última venta leída de Bsale es del ${ultimaFechaVentas.split('-').reverse().join('-')} (${atraso === 1 ? 'ayer' : `hace ${atraso} días`}). Hoy puede estar sin actualizar: la página lo pide a Bsale al abrirse.` });
  }
  for (const [fuente, msg] of Object.entries(errores || {})) if (msg) avisos.push({ nivel: 'error', texto: `No se pudo leer ${fuente}: ${msg}` });
  void desde;
  return avisos;
}

// Une todo. deps: { detalle (resultado de leerDetalle), adsFilas, mensajesFilas, estadoMeses, errores }
export function armarVentasVsAds({ hoy, parametros, detalle = null, adsFilas = null, mensajesFilas = null, estadoMeses = {}, errores = {} }) {
  const p = normalizarParametros(parametros);
  const { desde, hasta } = rangoDeLectura(hoy, p);
  const dias = crearDias(desde, hasta);
  aplicarVentas(dias, detalle);
  aplicarAds(dias, adsFilas);
  aplicarMensajes(dias, mensajesFilas);
  const ultimaFechaVentas = detalle && Array.isArray(detalle.lineas) && detalle.lineas.length ? detalle.lineas.reduce((m, l) => (l[0] > m ? l[0] : m), '') : null;
  const lista = [...dias.values()];
  const redondeado = lista.map((d) => ({ ...d, ventas: redondear(d.ventas), unidades: redondear(d.unidades), gasto: redondear(d.gasto), conversiones: redondear(d.conversiones, 1), lineas: Object.fromEntries(LINEAS.map((l) => [l, { ventas: redondear(d.lineas[l].ventas), unidades: redondear(d.lineas[l].unidades) }])) }));
  return {
    desde, hasta, hoy, parametros: p, lineas_nombres: LINEAS, moneda: 'CLP',
    fuentes: { ventas: !!detalle, ads: !!adsFilas, mensajes: !!mensajesFilas },
    semanas: armarSemanas(dias, hoy, p),
    ventana: armarVentana(dias, hoy, p.ventana),
    dias: redondeado,
    ultima_fecha_ventas: ultimaFechaVentas,
    avisos: armarAvisos({ estadoMeses, hoy, desde, ultimaFechaVentas, errores }),
    generado_en: new Date().toISOString(),
  };
}

// ── Lectura (red y base de datos) ───────────────────────────────────
export async function leerMensajesDiarios(sql, desde, hasta) {
  const r = await sql.query(
    `SELECT (creado_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, count(*)::int AS toques, count(mensaje_id)::int AS mensajes
       FROM wa_clics_ads WHERE (creado_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1::date AND $2::date GROUP BY 1`,
    [desde, hasta],
  );
  return r.rows;
}
