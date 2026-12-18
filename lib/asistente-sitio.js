// /lib/asistente-sitio.js
// ═════════════════════════════════════════════════════════════════
// Herramientas del Asistente del ERP sobre el SITIO WEB (indexstore.cl en Shopify) y lo que el ERP mide de él: pedidos de la tienda,
// uso de los filtros por marca, buscador con IA, botón de WhatsApp, formularios, chat en vivo, alertas del sitio, Search Console,
// descuentos por volumen, cotizaciones web y orden de colecciones.
//
// Todas son de SOLO LECTURA y entregan datos AGREGADOS: nunca nombres, correos ni teléfonos de clientes (ni formularios, cotizaciones,
// chats o pedidos individuales) y nunca costos ni márgenes. Reutilizan las mismas funciones que las páginas del ERP, así que las cifras
// coinciden con lo que se ve ahí. Lo que necesita credenciales (Shopify, Search Console) llega por `ctx.deps`, como en lib/asistente.js.
// ═════════════════════════════════════════════════════════════════
import { rangoDesdeHasta, esFechaDia, diaChile } from './rango-fechas.js';
import { resumenFiltrosUso } from './filtros-uso.js';
import { resumenWidget } from './wa-widget.js';
import { listarFormularios } from './formularios.js';
import { metricas as metricasChat } from './chat.js';
import { resumenUsoCotizacion } from './cotizacion-web-uso.js';
import { asegurarTablaBuscadorIa, asegurarTablaAlertasSitioWebCache } from './db.js';

const MAX_DIAS = 400;
const DIA_MS = 86400000;
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DIA_MS).toISOString().slice(0, 10);

// Rango pedido por el modelo (AAAA-MM-DD, hora de Chile); por defecto, los últimos 30 días hasta hoy.
export function rangoPedido(a, hoy, diasPorDefecto = 30) {
  const hasta = esFechaDia(a?.hasta) ? a.hasta : hoy;
  const desde = esFechaDia(a?.desde) ? a.desde : sumarDias(hasta, -(diasPorDefecto - 1));
  if (desde > hasta) return { error: 'La fecha «desde» es posterior a «hasta».' };
  if ((Date.parse(hasta) - Date.parse(desde)) / DIA_MS > MAX_DIAS) return { error: `El rango es demasiado largo (máximo ${MAX_DIAS} días).` };
  return { ...rangoDesdeHasta(desde, hasta), desde, hasta };
}

// Recorta las listas de un resultado para que quepa en lo que se le entrega al modelo.
function recortar(valor, max = 15, prof = 0) {
  if (Array.isArray(valor)) return valor.slice(0, max).map((x) => recortar(x, max, prof + 1));
  if (valor && typeof valor === 'object' && prof < 6) return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, recortar(v, max, prof + 1)]));
  return valor;
}
const solo = (obj, claves) => Object.fromEntries(claves.filter((k) => obj && obj[k] !== undefined).map((k) => [k, obj[k]]));
const periodo = (r) => ({ desde: r.desde, hasta: r.hasta });
const errorDe = (e) => ({ error: String(e?.message || e).slice(0, 300) });

const PROP_RANGO = {
  desde: { type: 'STRING', description: 'Primer día AAAA-MM-DD (hora de Chile). Por defecto, 30 días atrás.' },
  hasta: { type: 'STRING', description: 'Último día incluido AAAA-MM-DD. Por defecto, hoy.' },
};
const DECL_RANGO = { type: 'OBJECT', properties: PROP_RANGO };

// ── Pedidos de la tienda (Shopify, en vivo) ──────────────────────────────────────────────────────────────────────────────────
const CONSULTA_PEDIDOS = `
  query($q: String!, $cursor: String) {
    orders(first: 50, after: $cursor, query: $q, sortKey: CREATED_AT) {
      edges { node {
        createdAt cancelledAt test displayFinancialStatus displayFulfillmentStatus
        currentSubtotalPriceSet { shopMoney { amount } }
        lineItems(first: 10) { edges { node { quantity title sku } } }
      } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

async function pedidosShopify(sql, a, ctx) {
  const hoy = ctx.hoy;
  const r = rangoPedido(a, hoy);
  if (r.error) return r;
  if (typeof ctx.deps?.shopifyGql !== 'function') return { error: 'La consulta a Shopify no está disponible en este momento.' };
  let gql;
  try { gql = await ctx.deps.shopifyGql(); } catch (e) { return errorDe(e); }
  const t0 = Date.now();
  const dias = {}, envio = {}, pago = {}, prod = {};
  let pedidos = 0, cancelados = 0, bruto = 0, unidades = 0, cursor = null, truncado = false;
  try {
    for (let i = 0; i < 14; i++) {
      if (Date.now() - t0 > 30000) { truncado = true; break; }
      const resp = await gql(CONSULTA_PEDIDOS, { q: `created_at:>=${r.desdeISO} created_at:<${r.hastaISO}`, cursor });
      const c = resp.data?.orders;
      if (!c) break;
      for (const { node: o } of c.edges) {
        if (o.test) continue;
        if (o.cancelledAt) { cancelados++; continue; }
        pedidos++;
        const m = Number(o.currentSubtotalPriceSet?.shopMoney?.amount) || 0;
        bruto += m;
        const dia = diaChile(Date.parse(o.createdAt));
        const d = (dias[dia] ||= { dia, pedidos: 0, monto_con_iva: 0 });
        d.pedidos++; d.monto_con_iva += m;
        envio[o.displayFulfillmentStatus || 'sin dato'] = (envio[o.displayFulfillmentStatus || 'sin dato'] || 0) + 1;
        pago[o.displayFinancialStatus || 'sin dato'] = (pago[o.displayFinancialStatus || 'sin dato'] || 0) + 1;
        for (const { node: li } of o.lineItems.edges) {
          const q = Number(li.quantity) || 0;
          unidades += q;
          const k = li.sku || li.title || '(sin nombre)';
          const p = (prod[k] ||= { sku: li.sku || null, producto: li.title || null, unidades: 0, pedidos: 0 });
          p.unidades += q; p.pedidos++;
        }
      }
      if (!c.pageInfo.hasNextPage) break;
      if (i === 13) truncado = true;
      cursor = c.pageInfo.endCursor;
    }
  } catch (e) {
    const msg = String(e?.message || e);
    if (/access denied|read_orders|scope|permission/i.test(msg)) return { error: 'La app de Shopify no tiene el permiso para leer pedidos (read_orders). Hay que dárselo en Shopify.' };
    return errorDe(e);
  }
  const redondear = (n) => Math.round(n);
  const serie = Object.values(dias).sort((x, y) => x.dia.localeCompare(y.dia)).map((d) => ({ ...d, monto_con_iva: redondear(d.monto_con_iva) }));
  return {
    ...periodo(r),
    nota: 'Pedidos de la tienda web en Shopify (sin pruebas ni cancelados). Montos en pesos chilenos: subtotal de los productos con descuentos, SIN envío y CON IVA (el neto es ese monto dividido por 1,19). Es solo la tienda web, no incluye las ventas de mostrador ni de Mercado Libre.',
    pedidos, cancelados, unidades, monto_con_iva: redondear(bruto), monto_neto_sin_iva: redondear(bruto / 1.19),
    ticket_promedio_con_iva: pedidos ? redondear(bruto / pedidos) : 0,
    por_estado_envio: envio, por_estado_pago: pago,
    top_productos: Object.values(prod).sort((x, y) => y.unidades - x.unidades).slice(0, 15),
    por_dia: serie.length > 45 ? undefined : serie, ...(serie.length > 45 ? { aviso_por_dia: 'Rango largo: pide menos días para ver el detalle por día.' } : {}),
    ...(truncado ? { aviso: 'Había más pedidos de los que se alcanzaron a leer: las cifras son parciales. Pide un rango más corto.' } : {}),
    ...(unidades ? { aviso_productos: 'En cada pedido se leen hasta 10 líneas de producto.' } : {}),
  };
}

// ── Uso de los filtros por marca (Sitio Web > Filtros) ───────────────────────────────────────────────────────────────────────
async function filtrosUso(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await resumenFiltrosUso(sql, r);
    for (const o of x.origenes || []) {
      if (o.valores) for (const k of Object.keys(o.valores)) o.valores[k] = (o.valores[k] || []).slice(0, 12);
    }
    return { ...periodo(r), nota: 'Cómo usan los visitantes los filtros por marca/modelo en colecciones y en el inicio (datos anónimos; los bots se cuentan aparte).', ...recortar(x, 12) };
  } catch (e) { return errorDe(e); }
}

// ── Buscador con IA de la tienda ─────────────────────────────────────────────────────────────────────────────────────────────
async function buscadorIa(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    await asegurarTablaBuscadorIa(sql);
    const p = [r.desde, r.hasta];
    const f = `(creado_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1::date AND $2::date AND ua_tipo = 'navegador' AND coalesce(centro_datos, false) = false`;
    const q = async (t) => (await sql.query(t, p)).rows;
    const [tot] = await q(`SELECT count(*)::int AS busquedas, count(DISTINCT vid)::int AS visitantes, count(*) FILTER (WHERE sin_resultado)::int AS sin_resultado,
        count(*) FILTER (WHERE error IS NOT NULL)::int AS con_error, count(*) FILTER (WHERE desde_cache)::int AS desde_cache,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY ms))::int AS mediana_ms FROM buscador_ia_consultas WHERE ${f}`);
    const top = await q(`SELECT consulta_norm AS consulta, count(*)::int AS veces FROM buscador_ia_consultas WHERE ${f} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 25`);
    const sinRes = await q(`SELECT consulta_norm AS consulta, count(*)::int AS veces FROM buscador_ia_consultas WHERE ${f} AND sin_resultado GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 25`);
    const porDia = await q(`SELECT to_char((creado_en AT TIME ZONE 'America/Santiago')::date, 'YYYY-MM-DD') AS dia, count(*)::int AS busquedas, count(*) FILTER (WHERE sin_resultado)::int AS sin_resultado FROM buscador_ia_consultas WHERE ${f} GROUP BY 1 ORDER BY 1`);
    let clics = null;
    try { clics = await q(`SELECT tipo, count(*)::int AS veces FROM buscador_ia_eventos WHERE (creado_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY 2 DESC`); } catch { /* sin tabla de eventos todavía */ }
    return { ...periodo(r), nota: 'Búsquedas hechas por personas (se excluyen bots y centros de datos) en el buscador con IA de indexstore.cl.', resumen: tot, mas_buscadas: top, sin_resultado: sinRes, por_dia: porDia.length > 45 ? undefined : porDia, ...(clics ? { clics_y_acciones: clics } : {}) };
  } catch (e) { return errorDe(e); }
}

// ── Botón flotante de WhatsApp del sitio ─────────────────────────────────────────────────────────────────────────────────────
async function widgetWhatsapp(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await resumenWidget(sql, { desde: r.desde, hasta: r.hasta });
    const { dias, horas, ...resto } = x;
    return { ...periodo(r), nota: 'Visitas, toques en el botón de WhatsApp y mensajes que llegaron de verdad (un toque no siempre termina en mensaje). tasa_toque = toques/sesiones; tasa_mensaje = mensajes/toques.',
      ...recortar(resto, 12), por_dia: dias.length > 45 ? undefined : dias, horas_con_toques: horas.filter((h) => h.toques > 0) };
  } catch (e) { return errorDe(e); }
}

// ── Formularios del sitio ────────────────────────────────────────────────────────────────────────────────────────────────────
async function formularios(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await listarFormularios(sql, { desde: r.desde, hasta: r.hasta, estado: a.estado === 'todos' ? 'todos' : 'activo' });
    return {
      ...periodo(r), nota: 'Vistas, inicios y envíos de cada formulario del sitio, sin el contenido de las respuestas (son datos de clientes).', resumen: x.resumen,
      formularios: x.formularios.slice(0, 25).map((f) => ({ ...solo(f, ['nombre', 'tipo', 'estado', 'vistas', 'visitantes', 'inicios', 'envios', 'abandonos', 'errores', 'conversion', 'ultima_vista', 'ultimo_envio', 'lugares_14d']), paginas_donde_se_ve: (f.paginas || []).slice(0, 3) })),
    };
  } catch (e) { return errorDe(e); }
}

// ── Chat en vivo del sitio ───────────────────────────────────────────────────────────────────────────────────────────────────
async function chatEnVivo(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await metricasChat(sql, { desde: r.desde, hasta: r.hasta });
    return { ...periodo(r), nota: 'Métricas del chat en vivo de indexstore.cl (conversaciones, atendidos, perdidos, IA). Sin el texto de las conversaciones.', ...recortar(x, 12) };
  } catch (e) { return errorDe(e); }
}

// ── Alertas del sitio: productos con stock en Bsale pero ocultos en Shopify y diferencias de precio ───────────────────────────
async function alertasSitio(sql) {
  try {
    await asegurarTablaAlertasSitioWebCache(sql);
    const { rows } = await sql.query('SELECT datos, calculado_en FROM alertas_sitio_web_cache WHERE id = 1');
    if (!rows.length || !rows[0].datos) return { error: 'Todavía no hay datos guardados de las alertas del sitio: hay que calcularlas en Sitio Web > Alertas.' };
    const d = rows[0].datos;
    const contar = (v) => (Array.isArray(v) ? v.length : v);
    return {
      calculado_en: rows[0].calculado_en,
      nota: 'Último cálculo guardado de Sitio Web > Alertas (puede tener horas de antigüedad). Se muestran los primeros casos de cada lista y el total.',
      totales: Object.fromEntries(Object.entries(d).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, contar(v)])),
      ...recortar(d, 15),
    };
  } catch (e) { return errorDe(e); }
}

// ── Search Console (clics e impresiones en Google) ───────────────────────────────────────────────────────────────────────────
const SECCIONES_SC = ['resumen', 'consultas', 'paginas', 'oportunidades', 'landings'];
async function searchConsole(sql, a, ctx) {
  if (typeof ctx.deps?.searchConsole !== 'function') return { error: 'Search Console no está disponible en este momento.' };
  const seccion = SECCIONES_SC.includes(a.seccion) ? a.seccion : 'resumen';
  const r = rangoPedido(a, ctx.hoy, 28);
  if (r.error) return r;
  try {
    const x = await ctx.deps.searchConsole({ seccion, desde: r.desde, hasta: r.hasta, pais: 'CHL', consulta: a.consulta ? String(a.consulta).slice(0, 120) : undefined });
    if (x?.sin_configurar) return { error: 'Search Console no está configurado en el servidor.' };
    return { ...periodo(r), seccion, nota: 'Datos de Google Search Console de indexstore.cl (Chile). Search Console tiene un retraso de 2 a 3 días: los últimos días pueden venir vacíos.', ...recortar(x, 20) };
  } catch (e) { return errorDe(e); }
}

// ── Descuentos por volumen de la tienda ──────────────────────────────────────────────────────────────────────────────────────
async function descuentosVolumen(sql, a, ctx) {
  if (typeof ctx.deps?.descuentosResultados !== 'function') return { error: 'Los resultados de descuentos no están disponibles en este momento.' };
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await ctx.deps.descuentosResultados(sql, r.desde, r.hasta);
    return { ...periodo(r), nota: 'Resultados de los descuentos por volumen de la tienda (ventas con descuento, unidades y monto descontado) y el interés medido en las fichas. Montos en pesos chilenos.', ...recortar(x, 15) };
  } catch (e) { return errorDe(e); }
}

// ── Cotizaciones web (uso del enlace de la ficha) ────────────────────────────────────────────────────────────────────────────
async function cotizacionesWeb(sql, a, ctx) {
  const r = rangoPedido(a, ctx.hoy);
  if (r.error) return r;
  try {
    const x = await resumenUsoCotizacion(sql, { desdeISO: r.desdeISO, hastaISO: r.hastaISO });
    return { ...periodo(r), nota: 'Uso de las cotizaciones web de indexstore.cl (cuántas personas las abren y las completan), sin datos de clientes.', ...recortar(x, 12) };
  } catch (e) { return errorDe(e); }
}

// ── Orden de colecciones por stock ───────────────────────────────────────────────────────────────────────────────────────────
async function ordenColecciones(sql) {
  try {
    const [cfg] = (await sql.query('SELECT activo FROM orden_colecciones_config WHERE id = 1')).rows;
    const [t] = (await sql.query(`SELECT count(*)::int AS colecciones, count(*) FILTER (WHERE error IS NOT NULL)::int AS con_error, count(*) FILTER (WHERE NOT completa)::int AS incompletas,
        coalesce(sum(productos),0)::int AS productos, coalesce(sum(movimientos),0)::int AS movimientos_pendientes, coalesce(sum(hechos),0)::int AS movimientos_hechos,
        min(revisada_en) AS revision_mas_antigua, max(revisada_en) AS ultima_revision FROM orden_colecciones_estado`)).rows;
    const fallas = (await sql.query('SELECT handle, titulo, error, revisada_en FROM orden_colecciones_estado WHERE error IS NOT NULL ORDER BY revisada_en DESC LIMIT 10')).rows;
    return { nota: 'Ordenamiento automático de las colecciones de la tienda (más stock primero, agotados al final). Se revisa varias veces al día.', activo: cfg ? cfg.activo : null, resumen: t, colecciones_con_error: fallas };
  } catch (e) { return { error: 'Todavía no hay datos del orden de colecciones.' }; }
}

const P_SITIO = ['sitio-web.html'];
export const HERRAMIENTAS_SITIO = [
  {
    nombre: 'sitio_pedidos_shopify', paginas: ['sitio-web.html', 'descuentos-web.html', 'detalle-ventas.html'], etiqueta: 'Pedidos web',
    ejemplo: '¿Cuántos pedidos tuvo la tienda web esta semana y cuáles fueron los productos más vendidos?',
    declaracion: { name: 'sitio_pedidos_shopify', description: 'Pedidos de la tienda web (Shopify) en un rango, consultados en vivo: cantidad, monto, ticket promedio, estado de envío y pago, productos más vendidos y detalle por día. Sin datos de clientes. Para ventas de toda la empresa (mostrador, web, Mercado Libre) usa ventas_resumen.', parameters: DECL_RANGO },
    ejecutar: pedidosShopify,
  },
  {
    nombre: 'sitio_filtros_uso', paginas: P_SITIO, etiqueta: 'Filtros del sitio',
    ejemplo: '¿Qué marcas y modelos filtran más los visitantes del sitio este mes?',
    declaracion: { name: 'sitio_filtros_uso', description: 'Uso de los filtros por marca/modelo de las colecciones y del inicio del sitio: cuántos los ven, cuántos los usan y qué valores eligen más.', parameters: DECL_RANGO },
    ejecutar: filtrosUso,
  },
  {
    nombre: 'sitio_buscador_ia', paginas: ['buscador-ia.html', 'sitio-web.html'], etiqueta: 'Buscador IA',
    ejemplo: '¿Qué buscan más en el buscador con IA y qué búsquedas no encuentran resultados?',
    declaracion: { name: 'sitio_buscador_ia', description: 'Búsquedas del buscador con IA de la tienda: total, más buscadas, las que no dieron resultado, evolución por día y clics/acciones posteriores. Solo personas, sin bots.', parameters: DECL_RANGO },
    ejecutar: buscadorIa,
  },
  {
    nombre: 'sitio_widget_whatsapp', paginas: ['widget-whatsapp.html', 'sitio-web.html'], etiqueta: 'Botón WhatsApp',
    ejemplo: 'Muéstrame en un gráfico los toques al botón de WhatsApp del sitio por día en el último mes.',
    declaracion: { name: 'sitio_widget_whatsapp', description: 'Medición del botón de WhatsApp del sitio: sesiones, toques, mensajes reales, tasas, por día, hora, tipo de página, dispositivo, origen, productos y campañas que más lo activan, y cuántos terminaron en venta o cotización.', parameters: DECL_RANGO },
    ejecutar: widgetWhatsapp,
  },
  {
    nombre: 'sitio_formularios', paginas: ['formularios.html', 'sitio-web.html'], etiqueta: 'Formularios',
    ejemplo: '¿Cómo van los formularios del sitio? ¿Cuál convierte mejor?',
    declaracion: { name: 'sitio_formularios', description: 'Rendimiento de los formularios del sitio: vistas, inicios, envíos, abandonos y conversión de cada uno, y en qué páginas se ven. No entrega el contenido de las respuestas.', parameters: { type: 'OBJECT', properties: { ...PROP_RANGO, estado: { type: 'STRING', description: 'activo (por defecto) o todos.' } } } },
    ejecutar: formularios,
  },
  {
    nombre: 'sitio_chat_en_vivo', paginas: ['chat-en-vivo.html'], etiqueta: 'Chat en vivo',
    ejemplo: '¿Cuántos chats tuvo el sitio esta semana y cuántos se perdieron?',
    declaracion: { name: 'sitio_chat_en_vivo', description: 'Métricas del chat en vivo del sitio: conversaciones, atendidas, perdidas, por hora, por agente, por página, tiempos y rol de la IA. Sin el texto de las conversaciones.', parameters: DECL_RANGO },
    ejecutar: chatEnVivo,
  },
  {
    nombre: 'sitio_alertas', paginas: ['sitio-web.html', 'alertas-stock.html'], etiqueta: 'Alertas del sitio',
    ejemplo: '¿Qué productos con stock en Bsale no se están mostrando en la tienda web?',
    declaracion: { name: 'sitio_alertas', description: 'Último cálculo de las alertas del sitio web: productos con stock en Bsale pero archivados o no visibles en Shopify, diferencias de precio entre Bsale y Shopify y otras inconsistencias.', parameters: { type: 'OBJECT', properties: {} } },
    ejecutar: alertasSitio,
  },
  {
    nombre: 'sitio_search_console', paginas: ['search-console.html'], etiqueta: 'Search Console',
    ejemplo: '¿Cuáles son las búsquedas de Google que más clics nos dieron en los últimos 28 días?',
    declaracion: { name: 'sitio_search_console', description: 'Datos de Google Search Console de indexstore.cl (Chile): resumen de clics e impresiones, consultas, páginas y oportunidades SEO.', parameters: { type: 'OBJECT', properties: { ...PROP_RANGO, seccion: { type: 'STRING', description: 'resumen (por defecto), consultas, paginas, oportunidades o landings.' }, consulta: { type: 'STRING', description: 'Opcional: filtra por una consulta de búsqueda.' } } } },
    ejecutar: searchConsole,
  },
  {
    nombre: 'sitio_descuentos_volumen', paginas: ['descuentos-web.html'], etiqueta: 'Descuentos web',
    ejemplo: '¿Cómo han funcionado los descuentos por volumen este mes?',
    declaracion: { name: 'sitio_descuentos_volumen', description: 'Resultados de los descuentos por volumen de la tienda web (pedidos con descuento, unidades, monto descontado por tramo) y el interés que generan en las fichas de producto.', parameters: DECL_RANGO },
    ejecutar: descuentosVolumen,
  },
  {
    nombre: 'sitio_cotizaciones_web', paginas: ['cotizaciones-web.html'], etiqueta: 'Cotizaciones web',
    ejemplo: '¿Cuánta gente usó las cotizaciones web este mes?',
    declaracion: { name: 'sitio_cotizaciones_web', description: 'Uso de las cotizaciones web del sitio (cuántas personas abren y completan la cotización desde la ficha del producto). Sin datos de clientes.', parameters: DECL_RANGO },
    ejecutar: cotizacionesWeb,
  },
  {
    nombre: 'sitio_orden_colecciones', paginas: ['sitio-web.html', 'productos-estancados.html'], etiqueta: 'Orden de colecciones',
    ejemplo: '¿Está funcionando el orden automático de colecciones por stock?',
    declaracion: { name: 'sitio_orden_colecciones', description: 'Estado del orden automático de las colecciones de la tienda por stock: cuántas colecciones, cuándo se revisaron por última vez y cuáles fallaron.', parameters: { type: 'OBJECT', properties: {} } },
    ejecutar: ordenColecciones,
  },
];
