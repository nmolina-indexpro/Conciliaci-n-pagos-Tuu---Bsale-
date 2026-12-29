// /lib/asistente-inventario.js
// ═════════════════════════════════════════════════════════════════
// Análisis de inventario para el Asistente del ERP (herramienta `inventario_analisis`) y los TEMAS de la pantalla de inicio del asistente:
// cada tema agrupa las preguntas más importantes de un área (hoy «Stock e inventario»; después Ventas y Marketing) para que la persona
// parta con un clic. Las preguntas salen de los indicadores clásicos de la gestión de inventario y cadena de suministro (quiebres, cobertura,
// rotación, sobrestock, ABC, reposición), calculados con el stock de Bsale que lee el ERP y las ventas de Detalle de ventas.
// Solo lectura, sin costos ni márgenes (por eso no se calcula el valor del inventario).
// ═════════════════════════════════════════════════════════════════

const DIA_MS = 86400000;
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DIA_MS).toISOString().slice(0, 10);
const entero = (v, def, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def; };
const r1 = (n) => Math.round(Number(n) * 10) / 10;
const r0 = (n) => Math.round(Number(n) || 0);

const ANALISIS = ['resumen', 'quiebres', 'reposicion', 'cobertura', 'rotacion', 'sin_movimiento', 'sobrestock', 'abc'];

// Una fila por SKU con stock de hoy (todas las bodegas) y ventas netas del período.
async function leerBase(sql, desde, hasta) {
  const { rows } = await sql.query(
    `WITH st AS (SELECT sku, sum(cantidad)::float AS stock FROM stock_hist_actual GROUP BY sku),
          vt AS (SELECT sku, sum(cantidad)::float AS u, sum(monto)::float AS neto FROM ventas_detalle WHERE fecha >= $1::date AND fecha <= $2::date GROUP BY sku),
          ult AS (SELECT sku, max(fecha)::text AS ultima_venta FROM ventas_detalle WHERE cantidad > 0 GROUP BY sku),
          base AS (SELECT COALESCE(st.sku, vt.sku) AS sku, COALESCE(st.stock, 0) AS stock, COALESCE(vt.u, 0) AS u, COALESCE(vt.neto, 0) AS neto
                     FROM st FULL OUTER JOIN vt ON vt.sku = st.sku)
     SELECT b.sku, b.stock, b.u, b.neto, ult.ultima_venta,
            (SELECT nombre FROM ventas_detalle WHERE sku = b.sku ORDER BY fecha DESC LIMIT 1) AS nombre
       FROM base b LEFT JOIN ult ON ult.sku = b.sku
      WHERE b.stock <> 0 OR b.u > 0`, [desde, hasta]);
  return rows;
}

export async function inventarioAnalisis(sql, a, ctx) {
  const analisis = ANALISIS.includes(a.analisis) ? a.analisis : 'resumen';
  // El análisis cruza stock con ventas: quien no tiene Detalle de ventas no ve las ventas (igual que en stock_buscar).
  if (ctx.paginas !== null && !ctx.paginas.includes('detalle-ventas.html')) return { error: 'Este análisis cruza el stock con las ventas y tu perfil no tiene acceso a Detalle de ventas. Puedes consultar el stock de un producto con stock_buscar.' };
  const dias = entero(a.dias, analisis === 'sin_movimiento' ? 180 : 90, 30, 365);
  const limite = entero(a.limite, 15, 1, 30);
  const hasta = ctx.hoy, desde = sumarDias(hasta, -(dias - 1));
  let filas;
  try { filas = await leerBase(sql, desde, hasta); }
  catch { return { error: 'Todavía no hay stock o ventas leídos desde Bsale en el ERP (Compras > Stock histórico y Comercial > Detalle de ventas).' }; }
  if (!filas.some((f) => f.stock > 0)) return { error: 'No hay stock leído desde Bsale: en Compras > Stock histórico hay que pulsar «Traer datos de Bsale».' };

  const con = filas.map((f) => {
    const vd = f.u / dias;                       // venta diaria promedio del período
    return { sku: f.sku, nombre: f.nombre || f.sku, stock: r1(f.stock), vendidas: r1(f.u), neto: f.neto, venta_diaria: vd, cobertura: f.stock > 0 && vd > 0 ? f.stock / vd : null, ultima_venta: f.ultima_venta || null, _stock: f.stock };
  });
  const limpia = (x) => ({ sku: x.sku, nombre: x.nombre, stock: x.stock, unidades_vendidas: x.vendidas, ...(x.cobertura != null ? { dias_de_cobertura: r0(x.cobertura) } : {}), ultima_venta: x.ultima_venta });
  const nota = `Stock de hoy leído desde Bsale (todas las bodegas) y ventas netas de los últimos ${dias} días (${desde} al ${hasta}). Cobertura = stock ÷ venta diaria promedio del período (días que alcanza el stock si se vende al mismo ritmo). No se calcula el valor en pesos del inventario.`;
  const salida = { analisis, periodo_ventas: { desde, hasta, dias }, nota };

  if (analisis === 'resumen') {
    const conStock = con.filter((x) => x._stock > 0);
    const vendedores = con.filter((x) => x.vendidas > 0);
    const quiebre = vendedores.filter((x) => x._stock <= 0);
    const sinMov = conStock.filter((x) => x.vendidas <= 0);
    const sobre = conStock.filter((x) => x.cobertura != null && x.cobertura > 180);
    const unidades = conStock.reduce((s, x) => s + x._stock, 0), vendidas = vendedores.reduce((s, x) => s + x.vendidas, 0);
    return { ...salida, resumen: {
      unidades_en_stock: r0(unidades), productos_con_stock: conStock.length, productos_vendidos_en_el_periodo: vendedores.length,
      cobertura_general_dias: vendidas > 0 ? r0(unidades / (vendidas / dias)) : null,
      rotacion_anual_estimada: unidades > 0 ? r1((vendidas / dias) * 365 / unidades) : null,
      productos_vendidos_sin_stock: quiebre.length,
      productos_con_menos_de_15_dias: conStock.filter((x) => x.cobertura != null && x.cobertura < 15).length,
      productos_con_stock_sin_ventas: sinMov.length, unidades_en_productos_sin_ventas: r0(sinMov.reduce((s, x) => s + x._stock, 0)),
      productos_con_mas_de_180_dias: sobre.length, unidades_en_sobrestock: r0(sobre.reduce((s, x) => s + x._stock, 0)),
    } };
  }
  if (analisis === 'quiebres') {
    const agotados = con.filter((x) => x.vendidas > 0 && x._stock <= 0).sort((x, y) => y.vendidas - x.vendidas);
    const criticos = con.filter((x) => x._stock > 0 && x.cobertura != null && x.cobertura < 15).sort((x, y) => y.vendidas - x.vendidas);
    return { ...salida, agotados_total: agotados.length, agotados_mas_vendidos: agotados.slice(0, limite).map(limpia), con_menos_de_15_dias_total: criticos.length, con_menos_de_15_dias: criticos.slice(0, limite).map(limpia) };
  }
  if (analisis === 'reposicion') {
    const objetivo = entero(a.dias_objetivo, 60, 15, 180);
    const lista = con.filter((x) => x.vendidas > 0 && (x._stock <= 0 || (x.cobertura != null && x.cobertura < objetivo)))
      .map((x) => ({ ...limpia(x), sugerencia_reponer: Math.max(0, Math.ceil(x.venta_diaria * objetivo - x._stock)) }))
      .sort((x, y) => (x.dias_de_cobertura ?? 0) - (y.dias_de_cobertura ?? 0) || y.unidades_vendidas - x.unidades_vendidas);
    return { ...salida, nota: nota + ` La sugerencia lleva el stock a ${objetivo} días de cobertura; no considera pedidos en camino ni plazos de proveedor.`, objetivo_dias: objetivo, productos_a_reponer: lista.length, primeros: lista.slice(0, limite) };
  }
  if (analisis === 'cobertura' || analisis === 'rotacion') {
    const top = con.filter((x) => x.vendidas > 0).sort((x, y) => y.vendidas - x.vendidas).slice(0, entero(a.limite, 20, 1, 30));
    return { ...salida, productos: top.map((x) => ({ ...limpia(x), venta_diaria: r1(x.venta_diaria), rotacion_anual_estimada: x._stock > 0 ? r1(x.venta_diaria * 365 / x._stock) : null })) };
  }
  if (analisis === 'sin_movimiento') {
    const lista = con.filter((x) => x._stock > 0 && x.vendidas <= 0).sort((x, y) => y._stock - x._stock);
    return { ...salida, productos_total: lista.length, unidades_total: r0(lista.reduce((s, x) => s + x._stock, 0)), productos: lista.slice(0, limite).map(limpia) };
  }
  if (analisis === 'sobrestock') {
    const umbral = entero(a.dias_objetivo, 180, 60, 720);
    const lista = con.filter((x) => x._stock > 0 && x.cobertura != null && x.cobertura > umbral).sort((x, y) => y._stock - x._stock);
    return { ...salida, umbral_dias: umbral, productos_total: lista.length, unidades_total: r0(lista.reduce((s, x) => s + x._stock, 0)), productos: lista.slice(0, limite).map(limpia) };
  }
  // abc: los productos que juntan el 80 % de la venta neta son A, hasta el 95 % B y el resto C.
  const vend = con.filter((x) => x.neto > 0).sort((x, y) => y.neto - x.neto);
  const total = vend.reduce((s, x) => s + x.neto, 0);
  let acum = 0; const clases = { A: [], B: [], C: [] };
  for (const x of vend) { const antes = acum / total; acum += x.neto; clases[antes < 0.8 ? 'A' : antes < 0.95 ? 'B' : 'C'].push(x); }
  const resumenClase = (l) => ({ productos: l.length, venta_neta: r0(l.reduce((s, x) => s + x.neto, 0)), unidades_en_stock: r0(l.reduce((s, x) => s + Math.max(0, x._stock), 0)) });
  return { ...salida, nota: nota + ' Clase A = productos que suman el 80 % de la venta neta; B = hasta el 95 %; C = el resto.', clases: { A: resumenClase(clases.A), B: resumenClase(clases.B), C: resumenClase(clases.C) },
    mayores_clase_A: clases.A.slice(0, limite).map((x) => ({ ...limpia(x), venta_neta: r0(x.neto), participacion_pct: r1((x.neto / total) * 100) })) };
}

// ── Descarga a Excel: TODOS los productos (las listas del chat llegan a 30) ──────────────────────────────────────────────────
// Se entregan los datos base (stock y ventas de 30/90/180/365 días); las columnas calculadas las arma `public/inventario-excel.js` como FÓRMULAS, para que
// la persona pueda cambiar los supuestos y agregar las suyas. El perfil «usuario» no descarga información (ver public/restriccion-usuario.js).
export async function inventarioCompleto(sql, { sesion, paginas, hoy }) {
  if (sesion?.rol === 'usuario') return { codigo: 403, error: 'Tu perfil no tiene permiso para descargar información.' };
  if (paginas !== null && !(paginas.includes('detalle-ventas.html') && HERRAMIENTAS_INVENTARIO[0].paginas.some((p) => paginas.includes(p)))) return { codigo: 403, error: 'Tu perfil no tiene acceso a este análisis.' };
  const desde = (dias) => sumarDias(hoy, -(dias - 1));
  let filas, ventasDesde;
  try {
    ({ rows: filas } = await sql.query(
      `WITH st AS (SELECT sku, sum(cantidad)::float AS stock FROM stock_hist_actual GROUP BY sku),
            vt AS (SELECT sku,
                     COALESCE(sum(cantidad) FILTER (WHERE fecha >= $2::date), 0)::float AS u30,
                     COALESCE(sum(cantidad) FILTER (WHERE fecha >= $3::date), 0)::float AS u90,
                     COALESCE(sum(cantidad) FILTER (WHERE fecha >= $4::date), 0)::float AS u180,
                     sum(cantidad)::float AS u365,
                     COALESCE(sum(monto) FILTER (WHERE fecha >= $3::date), 0)::float AS neto90
                   FROM ventas_detalle WHERE fecha >= $5::date AND fecha <= $1::date GROUP BY sku),
            ult AS (SELECT sku, max(fecha)::text AS ultima_venta FROM ventas_detalle WHERE cantidad > 0 GROUP BY sku),
            base AS (SELECT COALESCE(st.sku, vt.sku) AS sku, COALESCE(st.stock, 0) AS stock, COALESCE(vt.u30, 0) AS u30, COALESCE(vt.u90, 0) AS u90,
                            COALESCE(vt.u180, 0) AS u180, COALESCE(vt.u365, 0) AS u365, COALESCE(vt.neto90, 0) AS neto90
                       FROM st FULL OUTER JOIN vt ON vt.sku = st.sku)
       SELECT b.*, ult.ultima_venta, (SELECT nombre FROM ventas_detalle WHERE sku = b.sku ORDER BY fecha DESC LIMIT 1) AS nombre
         FROM base b LEFT JOIN ult ON ult.sku = b.sku
        WHERE b.stock <> 0 OR b.u365 > 0`, [hoy, desde(30), desde(90), desde(180), desde(365)]));
    ({ rows: [{ d: ventasDesde }] } = await sql.query('SELECT min(fecha)::text AS d FROM ventas_detalle'));
  } catch { return { codigo: 409, error: 'Todavía no hay stock o ventas leídos desde Bsale en el ERP (Compras > Stock histórico y Comercial > Detalle de ventas).' }; }
  if (!filas.some((f) => f.stock > 0)) return { codigo: 409, error: 'No hay stock leído desde Bsale: en Compras > Stock histórico hay que pulsar «Traer datos de Bsale».' };

  // Clase ABC igual que en el chat: venta neta de 90 días; A suma el 80 %, B hasta el 95 %, C el resto.
  const clase = new Map(); const vend = filas.filter((f) => f.neto90 > 0).sort((x, y) => y.neto90 - x.neto90);
  const total = vend.reduce((s, f) => s + f.neto90, 0); let acum = 0;
  for (const f of vend) { const antes = acum / total; acum += f.neto90; clase.set(f.sku, antes < 0.8 ? 'A' : antes < 0.95 ? 'B' : 'C'); }

  return { ok: true, hoy, ventas_desde: ventasDesde, dias_objetivo: 60, periodo_dias: 90,
    filas: filas.sort((x, y) => y.u90 - x.u90 || y.stock - x.stock).map((f) => ({ sku: f.sku, nombre: f.nombre || f.sku, stock: r1(f.stock), u30: r1(f.u30), u90: r1(f.u90), u180: r1(f.u180), u365: r1(f.u365), neto90: r0(f.neto90), ultima_venta: f.ultima_venta || '', abc: clase.get(f.sku) || '' })) };
}

export const HERRAMIENTAS_INVENTARIO = [{
  nombre: 'inventario_analisis', paginas: ['stock-historico.html', 'alertas-stock.html', 'compras.html', 'detalle-ventas.html'], etiqueta: 'Inventario',
  ejemplo: '¿Cuáles de mis productos más vendidos están agotados o por agotarse?',
  declaracion: {
    name: 'inventario_analisis',
    description: 'Análisis de inventario de TODA la tienda con el stock de hoy (Bsale) y las ventas del período: resumen (unidades, cobertura, rotación, quiebres, sin movimiento, sobrestock), quiebres (más vendidos agotados o con menos de 15 días), reposicion (qué reponer y cuánto), cobertura y rotacion de los más vendidos, sin_movimiento (stock sin ventas), sobrestock (más de X días de cobertura) y abc (concentración de la venta). Úsala para preguntas generales de inventario sin un producto específico; para un producto puntual usa stock_buscar o stock_historico.',
    parameters: { type: 'OBJECT', properties: {
      analisis: { type: 'STRING', description: 'resumen (por defecto), quiebres, reposicion, cobertura, rotacion, sin_movimiento, sobrestock o abc.' },
      dias: { type: 'INTEGER', description: 'Días de ventas a considerar (30 a 365). Por defecto 90; 180 para sin_movimiento.' },
      dias_objetivo: { type: 'INTEGER', description: 'reposicion: días de cobertura que se quiere tener (por defecto 60). sobrestock: umbral de días de cobertura (por defecto 180).' },
      limite: { type: 'INTEGER', description: 'Cantidad máxima de productos en las listas (1 a 30, por defecto 15; 20 en cobertura y rotación).' },
    } },
  },
  ejecutar: inventarioAnalisis,
}];

// ── Temas de la pantalla de inicio ───────────────────────────────────────────────────────────────────────────────────────────
// `paginas`: perfiles que ven el tema (null = todos); en cada pregunta, `herramienta` es la que necesita: si la persona no la tiene, la pregunta no se muestra.
export const TEMAS = [
  {
    id: 'stock', nombre: 'Stock e inventario', descripcion: 'Quiebres, cobertura, rotación, sobrestock y reposición', paginas: ['stock-historico.html', 'alertas-stock.html', 'compras.html', 'detalle-ventas.html'],
    preguntas: [
      { q: 'Dame un resumen del estado del inventario hoy: unidades en stock, cobertura general, rotación, quiebres y stock sin movimiento.', herramienta: 'inventario_analisis' },
      { q: '¿Cuáles de mis productos más vendidos están agotados o por agotarse (menos de 15 días de cobertura)?', herramienta: 'inventario_analisis' },
      { q: '¿Qué productos debería reponer primero y cuántas unidades? Prioriza por ventas y días de cobertura.', herramienta: 'inventario_analisis' },
      { q: '¿Cuántos días de cobertura de stock tienen mis 20 productos más vendidos? Muéstralo en un gráfico.', herramienta: 'inventario_analisis' },
      { q: '¿Cuál es la rotación de inventario de mis productos más vendidos? ¿Cuáles rotan más lento?', herramienta: 'inventario_analisis' },
      { q: '¿Qué productos tienen stock pero no se han vendido en los últimos 180 días?', herramienta: 'inventario_analisis' },
      { q: '¿Dónde tengo sobrestock? Muéstrame los productos con más de 6 meses de cobertura.', herramienta: 'inventario_analisis' },
      { q: 'Haz un análisis ABC: qué productos concentran el 80% de la venta y cuánto stock tienen.', herramienta: 'inventario_analisis' },
      { q: '¿Cómo evolucionó el total de unidades en stock de la tienda en los últimos 6 meses? Muéstralo en un gráfico.', herramienta: 'stock_historico' },
      { q: '¿Qué productos tienen stock en Bsale pero no se están mostrando en la tienda web, o tienen precios distintos?', herramienta: 'sitio_alertas' },
    ],
  },
];

// Temas y preguntas que puede ver una persona según las herramientas que tiene disponibles.
export function temasPara(paginas, nombresHerramientas) {
  const tiene = new Set(nombresHerramientas);
  return TEMAS
    .filter((t) => t.paginas === null || paginas === null || t.paginas.some((p) => paginas.includes(p)))
    .map((t) => ({ id: t.id, nombre: t.nombre, descripcion: t.descripcion, preguntas: t.preguntas.filter((p) => tiene.has(p.herramienta)).map((p) => p.q) }))
    .filter((t) => t.preguntas.length);
}
