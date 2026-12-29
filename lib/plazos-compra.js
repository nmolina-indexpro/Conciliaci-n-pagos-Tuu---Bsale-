// /lib/plazos-compra.js
// Compras > Plazos de compra: datos (desde las tablas que ya llena el Stock histórico cada noche: stock de hoy, ventas, recepciones y consumos de Bsale, sin llamadas extra),
// lo que viene en camino (Productos en tránsito y pedidos marcados en la propia página), configuración y correo de aviso. El cálculo está en public/plazos-compra-calculo.js.
import PLAZOS from '../public/plazos-compra-calculo.js';
import { unaVez } from './una-vez.js';
import { asegurarTablaProductosTransito } from './db.js';
import { reposicionDeSku } from './frecuencia-precio.js';
import { reconstruirSerie, indiceDeInicio, fechasEntre } from './stock-historico.js';
import { armarCorreo, tarjetas, avisos, seccion, tabla, chip, esc, num, fechaCorta, fechaLarga, masEnElErp, vacio, plural } from './correo-base.js';

export async function asegurarTablasPlazos(sql) { return unaVez('asegurarTablasPlazos', () => _asegurarTablas(sql)); }
async function _asegurarTablas(sql) {
  await sql`CREATE TABLE IF NOT EXISTS plazos_compra_config (id INTEGER PRIMARY KEY, datos JSONB NOT NULL, aviso_firma TEXT, aviso_en TIMESTAMPTZ, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS plazos_compra_sku (sku TEXT PRIMARY KEY, excluido BOOLEAN NOT NULL DEFAULT false, pedido_cantidad NUMERIC, pedido_llega DATE, pedido_en TIMESTAMPTZ, por TEXT);`;
}

export async function leerConfig(sql) {
  await asegurarTablasPlazos(sql);
  const { rows } = await sql`SELECT datos FROM plazos_compra_config WHERE id = 1;`;
  return PLAZOS.normalizarConfig(rows[0]?.datos);
}

export async function guardarConfig(sql, config) {
  await asegurarTablasPlazos(sql);
  const limpia = PLAZOS.normalizarConfig(config);
  await sql.query(`INSERT INTO plazos_compra_config (id, datos) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET datos = EXCLUDED.datos, actualizado_en = now();`, [JSON.stringify(limpia)]);
  return limpia;
}

const limpiarSku = (s) => String(s || '').trim().toUpperCase().slice(0, 80);

// accion: 'excluir' | 'incluir' | 'pedido' ({ sku, cantidad, llega }) | 'quitar-pedido'
export async function guardarSku(sql, accion, datos, usuario) {
  await asegurarTablasPlazos(sql);
  const sku = limpiarSku(datos?.sku);
  if (!sku) return 'Falta el SKU';
  if (accion === 'excluir' || accion === 'incluir') {
    await sql.query(`INSERT INTO plazos_compra_sku (sku, excluido, por) VALUES ($1, $2, $3) ON CONFLICT (sku) DO UPDATE SET excluido = EXCLUDED.excluido, por = EXCLUDED.por;`, [sku, accion === 'excluir', usuario || null]);
  } else if (accion === 'pedido') {
    const cantidad = Math.round(Number(datos.cantidad)), llega = String(datos.llega || '');
    if (!(cantidad > 0 && cantidad <= 100000)) return 'La cantidad pedida no es válida';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(llega) || Number.isNaN(Date.parse(llega))) return 'La fecha de llegada no es válida';
    await sql.query(`INSERT INTO plazos_compra_sku (sku, pedido_cantidad, pedido_llega, pedido_en, por) VALUES ($1, $2, $3::date, now(), $4)
      ON CONFLICT (sku) DO UPDATE SET pedido_cantidad = EXCLUDED.pedido_cantidad, pedido_llega = EXCLUDED.pedido_llega, pedido_en = now(), por = EXCLUDED.por;`, [sku, cantidad, llega, usuario || null]);
  } else if (accion === 'quitar-pedido') {
    await sql.query(`UPDATE plazos_compra_sku SET pedido_cantidad = NULL, pedido_llega = NULL, pedido_en = NULL WHERE sku = $1;`, [sku]);
  } else return 'Acción desconocida';
  return null;
}

// ¿Las entradas a bodega de un SKU parecen la llegada de su línea en un envío? Bsale mezcla en las entradas compras chicas, devoluciones y traslados, así
// que no basta con sumar desde que el envío salió: cuentan las cercanas a la fecha estimada, o la cantidad completa en un solo día (llegó antes).
const DIAS_ANTES_ETA = 21;
function pareceLlegada(envio, cantidad, recepciones) {
  const salio = String(envio.fecha_salida || '').slice(0, 10) || String(envio.creado || '').slice(0, 10);
  if (!salio) return false;
  const eta = envio.fecha_eta ? String(envio.fecha_eta).slice(0, 10) : null;
  const cerca = eta ? PLAZOS.sumarDias(eta, -DIAS_ANTES_ETA) : salio;
  const desde = cerca > salio ? cerca : salio;
  let suma = 0;
  for (const [f, c] of Object.entries(recepciones || {})) {
    if (f >= salio && c >= cantidad * 0.9) return true;
    if (f >= desde) suma += c;
  }
  return suma >= cantidad * 0.5;
}

// Envíos que ya entraron a bodega aunque sigan sin marcarse como entregados. Un envío llega junto: tienen que parecer llegados los productos que suman al
// menos la mitad de sus unidades. skus: los SKU que pueden venir; recepciones: Map sku → { fecha: unidades }.
export function enviosLlegados({ envios, skus, recepciones }) {
  const llegados = new Set();
  for (const e of envios || []) {
    let total = 0, recibido = 0;
    for (const sku of skus) {
      const [linea] = reposicionDeSku([e], sku);
      if (!linea) continue;
      total += linea.cantidad;
      if (pareceLlegada(e, linea.cantidad, recepciones.get(sku))) recibido += linea.cantidad;
    }
    if (total > 0 && recibido >= total * 0.5) llegados.add(e);
  }
  return llegados;
}

// Lo que viene en camino de un SKU: envíos de Productos en tránsito no entregados (salvo que Bsale ya muestre la recepción) y el pedido marcado en esta página.
// recepciones: { 'AAAA-MM-DD': unidades } del SKU. llegados: de enviosLlegados (sin él, se decide solo con este SKU).
export function armarEnCamino({ hoy, sku, envios, marca, recepciones, llegados }) {
  const salida = [];
  const recibidoDesde = (fecha) => Object.entries(recepciones || {}).reduce((s, [f, c]) => (f >= fecha ? s + c : s), 0);
  let envioPosteriorAlPedido = false;
  for (const e of envios || []) {
    const [linea] = reposicionDeSku([e], sku);
    if (!linea) continue;
    const creado = String(e.creado || '').slice(0, 10);
    if (marca?.en && creado >= marca.en) envioPosteriorAlPedido = true; // el pedido marcado ya está registrado como envío: no se cuenta dos veces
    if (pareceLlegada(e, linea.cantidad, recepciones) && (!llegados || llegados.has(e))) continue; // ya entró a bodega
    let llega = linea.fechaEta, atrasado = false;
    if (!llega) llega = PLAZOS.sumarDias(hoy, 30);
    else if (llega < hoy) { llega = PLAZOS.sumarDias(hoy, 7); atrasado = true; }
    salida.push({ origen: 'transito', referencia: e.referencia, cantidad: linea.cantidad, llega, atrasado });
  }
  if (marca?.cantidad > 0 && !envioPosteriorAlPedido && recibidoDesde(PLAZOS.sumarDias(marca.en, 1)) < marca.cantidad * 0.5) {
    const atrasado = marca.llega < hoy;
    // Un pedido marcado que lleva más de 45 días sin llegar se deja de contar: probablemente se olvidó quitarlo y taparía un quiebre
    if (PLAZOS.diasEntre(marca.llega, hoy) <= 45) salida.push({ origen: 'pedido', referencia: 'Pedido marcado', cantidad: marca.cantidad, llega: atrasado ? PLAZOS.sumarDias(hoy, 7) : marca.llega, atrasado, pedidoEn: marca.en });
  }
  return salida;
}

// Estadística de los últimos 183 días de un SKU a partir de sus movimientos.
export function estadisticaSku({ hoy, stock, ventas, compras, consumos }) {
  const fechas = fechasEntre(PLAZOS.sumarDias(hoy, -PLAZOS.VENTANA_DIAS), hoy);
  const serie = reconstruirSerie(stock, fechas, ventas, compras, consumos);
  const ini = indiceDeInicio(serie, fechas, ventas, compras, consumos);
  const r = { ventas: 0, diasSin: 0, diasVida: 0, dudoso: false };
  if (ini < 0) return r;
  // Con movimiento antes de la mitad de la ventana no se sabe si el producto es nuevo o solo se vende poco: se toma la ventana completa salvo que haya empezado claramente después.
  const desde = ini <= 45 ? 1 : Math.max(1, ini);
  for (let i = desde; i < fechas.length; i++) {
    const v = (ventas && ventas[fechas[i]]) || 0;
    r.ventas += v; r.diasVida++;
    if (serie[i] <= 0 && !v && i < fechas.length - 1) r.diasSin++; // el día en que se vendió la última unidad sí tuvo stock
    if (serie[i] < 0) r.dudoso = true;
  }
  return r;
}

export async function leerDatos(sql, hoy) {
  await asegurarTablasPlazos(sql);
  await asegurarTablaProductosTransito(sql);
  const config = await leerConfig(sql);
  const categorias = Object.keys(config.lineas);
  const desde = PLAZOS.sumarDias(hoy, -PLAZOS.VENTANA_DIAS);
  const { rows: cat } = await sql.query(
    `SELECT c.sku, c.variante_id, p.nombre, t.nombre AS categoria,
            (SELECT l.nombre FROM comparativo_lineas l WHERE l.sku = c.sku ORDER BY l.fecha DESC LIMIT 1) AS detalle
       FROM comparativo_catalogo c JOIN comparativo_productos p ON p.id = c.producto_id JOIN comparativo_tipos t ON t.id = p.tipo_id
      WHERE t.nombre = ANY($1::text[]) AND NOT COALESCE(p.es_servicio, false);`, [categorias]);
  const skus = cat.map((r) => r.sku);
  const [stockQ, ventasQ, movQ, enviosQ, marcasQ, estadoQ, todasQ] = await Promise.all([
    sql.query(`SELECT sku, SUM(cantidad)::float AS c FROM stock_hist_actual WHERE sku = ANY($1::text[]) GROUP BY sku;`, [skus]),
    sql.query(`SELECT sku, fecha::text AS f, SUM(cantidad)::float AS c FROM comparativo_lineas WHERE sku = ANY($1::text[]) AND fecha >= $2::date GROUP BY sku, fecha;`, [skus, desde]),
    sql.query(`SELECT c.sku, m.tipo, m.fecha::text AS f, SUM(m.cantidad)::float AS c FROM stock_hist_mov m JOIN comparativo_catalogo c ON c.variante_id = m.variante_id
                WHERE c.sku = ANY($1::text[]) AND m.fecha >= $2::date GROUP BY c.sku, m.tipo, m.fecha;`, [skus, desde]),
    sql`SELECT referencia, estado, tipo_transporte, fecha_eta::text AS fecha_eta, fecha_salida::text AS fecha_salida, created_at AS creado, productos FROM productos_transito_envios WHERE estado <> 'entregado';`,
    sql`SELECT sku, excluido, pedido_cantidad::float AS cantidad, pedido_llega::text AS llega, pedido_en FROM plazos_compra_sku;`,
    sql.query(`SELECT actualizado_en FROM comparativo_estado WHERE clave = 'sh-stock' AND completo;`),
    sql.query(`SELECT DISTINCT nombre FROM comparativo_tipos WHERE nombre <> '' ORDER BY nombre;`),
  ]);
  const dia = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' }) : null);
  const stock = new Map(stockQ.rows.map((r) => [r.sku, Number(r.c) || 0]));
  const ventas = new Map(), compras = new Map(), consumos = new Map();
  const poner = (mapa, sku, f, c) => { let o = mapa.get(sku); if (!o) { o = {}; mapa.set(sku, o); } o[f] = (o[f] || 0) + Number(c); };
  for (const r of ventasQ.rows) poner(ventas, r.sku, r.f, r.c);
  for (const r of movQ.rows) poner(r.tipo === 'consumo' ? consumos : compras, r.sku, r.f, r.c);
  const marcas = new Map(marcasQ.rows.map((r) => [r.sku, { excluido: r.excluido, cantidad: r.cantidad, llega: r.llega, en: dia(r.pedido_en) }]));
  const envios = enviosQ.rows.map((e) => ({ ...e, creado: dia(e.creado) }));
  const llegados = enviosLlegados({ envios, skus, recepciones: compras });
  const productos = cat.filter((r) => ventas.has(r.sku)).map((r) => {
    const s = stock.get(r.sku) || 0, m = marcas.get(r.sku);
    return {
      sku: r.sku, nombre: [r.nombre, r.detalle].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim() || r.sku, categoria: r.categoria, stock: s,
      ...estadisticaSku({ hoy, stock: s, ventas: ventas.get(r.sku), compras: compras.get(r.sku), consumos: consumos.get(r.sku) }),
      excluido: !!m?.excluido, enCamino: armarEnCamino({ hoy, sku: r.sku, envios, marca: m, recepciones: compras.get(r.sku), llegados }),
    };
  });
  return { hoy, config, productos, categorias: todasQ.rows.map((r) => r.nombre), stockLeidoEn: estadoQ.rows[0]?.actualizado_en || null };
}

// Qué hay que avisar hoy. Se manda cuando aparece un producto nuevo dentro del plazo de aviso, o cada 7 días mientras siga habiendo alguno.
export function decidirAviso({ plan, firmaAnterior, avisoEn, ahora = new Date() }) {
  const urgentes = plan.filas.filter((f) => f.cantidad > 0 && f.limite <= plan.config.aviso).map((f) => f.sku).sort();
  if (!urgentes.length) return { enviar: false, firma: '', motivo: 'ningún plazo de compra vence pronto' };
  const antes = new Set(String(firmaAnterior || '').split(',').filter(Boolean));
  const nuevos = urgentes.filter((s) => !antes.has(s)).length;
  const dias = avisoEn ? (ahora - new Date(avisoEn)) / 86400000 : Infinity;
  const enviar = nuevos > 0 || dias >= 6.5;
  return { enviar, firma: urgentes.join(','), nuevos, motivo: enviar ? null : 'sin productos nuevos desde el último aviso' };
}

// Correo sin montos: fechas y unidades.
export function armarCorreoPlazos(plan, { urlBase = 'https://erp.indexstore.cl', ejemplo = false } = {}) {
  const p = plan.proximo;
  const urgentes = plan.filas.filter((f) => f.cantidad > 0 && f.limite <= plan.config.aviso);
  const asunto = p ? (p.dias === 0 ? `Compras: hay que pagar hoy ${p.productos} ${plural(p.productos, 'producto', 'productos')} para no quedar sin stock` : `Compras: paga antes del ${fechaCorta(p.fecha)} para no quedar sin stock`) : 'Compras: no hay plazos de compra pendientes';
  let cuerpo = '';
  if (p) {
    cuerpo += tarjetas([
      { etiqueta: 'Pagar antes del', cifra: p.dias === 0 ? 'Hoy' : fechaCorta(p.fecha), sub: p.dias === 0 ? 'el plazo ya venció' : `en ${num(p.dias)} ${plural(p.dias, 'día', 'días')}`, tono: p.dias === 0 ? 'rojo' : p.dias <= 7 ? 'naranja' : 'azul' },
      { etiqueta: 'Pedir', cifra: num(p.unidades), sub: `unidades de ${num(p.productos)} ${plural(p.productos, 'producto', 'productos')}`, tono: 'azul' },
      { etiqueta: 'Ya van a quebrar', cifra: num(p.conQuiebre), sub: 'aunque pagues ese día', tono: p.conQuiebre ? 'rojo' : 'verde' },
    ]);
    cuerpo += avisos([
      p.conQuiebre ? { tono: 'rojo', texto: `<b>${num(p.conQuiebre)}</b> ${plural(p.conQuiebre, 'producto se agota', 'productos se agotan')} antes de que llegue la compra. Conviene ver si parte puede venir por aire o comprarse en Chile.` } : null,
    ], 'Requiere atención');
  }
  const pedido = plan.filas.filter((f) => f.enPedido);
  if (pedido.length) {
    cuerpo += seccion('Pedido propuesto', 'Cantidades para cubrir los meses configurados desde que llega.', tabla(
      [{ titulo: 'Producto' }, { titulo: 'Stock', alinear: 'right' }, { titulo: 'Se agota' }, { titulo: 'Pedir', alinear: 'right' }],
      pedido.slice(0, 25).map((f) => [`<b>${esc(f.sku)}</b><br>${esc(f.nombre.slice(0, 70))}`, num(f.stock), chip(fechaCorta(f.fechaAgota), f.diasSinStockSiPaga > 0 ? 'rojo' : f.limite <= plan.config.aviso ? 'naranja' : 'gris'), `<b>${num(f.cantidad)}</b>`]),
      { pie: pedido.length > 25 ? masEnElErp(pedido.length - 25) : null }));
  } else cuerpo += vacio('No hay productos que necesiten una compra por ahora.', 'verde');
  const html = armarCorreo({
    etiqueta: 'IndexStore · Compras', titulo: 'Plazos de compra', subtitulo: `${fechaLarga(plan.hoy)} · ${num(urgentes.length)} ${plural(urgentes.length, 'producto con plazo', 'productos con plazo')} en los próximos ${num(plan.config.aviso)} días${ejemplo ? ' · EJEMPLO' : ''}`,
    cuerpo, boton: { url: `${urlBase}/plazos-compra.html`, texto: 'Ver plazos en el ERP' },
    leyenda: 'El ritmo de venta es el de los últimos 6 meses. «Pagar antes del» descuenta los días que demora en llegar y el colchón. Si ya compraste, márcalo como pedido en el ERP para que deje de avisar.',
  });
  return { asunto, html };
}
