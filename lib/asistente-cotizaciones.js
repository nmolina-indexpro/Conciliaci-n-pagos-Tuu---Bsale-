// /lib/asistente-cotizaciones.js
// ═════════════════════════════════════════════════════════════════
// Herramienta del Asistente: ¿qué cotizaciones de Bsale quedaron vinculadas a una factura o boleta y cuáles no? (solo lectura sobre Bsale)
//
// El vínculo REAL de Bsale (el que se ve en Documentos > Buscar > «Ver documentos relacionados») NO está en las referencias electrónicas (references.json solo trae
// las XML del SII). Está en las líneas: cuando se factura desde una cotización, cada línea del documento nuevo trae `relatedDetailId` = id de la línea de la
// cotización. El ERP (sincronización de Cotizaciones) vincula por «mismo cliente + monto + fecha», que es una aproximación; esto es el dato exacto.
//
// Para poder mirar hasta 24 meses (una consulta directa a Bsale se corta a los 60 s de Vercel) se guarda una copia COMPACTA, por «ventanas» de 10 días
// (días 1-10, 11-20 y 21-fin de mes): de cada documento solo lo necesario para cruzar (cotizaciones con los ids de sus líneas, documentos que nacen de una
// línea, y facturas/boletas por cliente). Una ventana se lee de Bsale una sola vez cuando ya cerró (el vínculo vive en el documento NUEVO, y ese cae en la
// ventana de su propia emisión); las recientes se vuelven a leer cada 2 horas. Si una consulta no alcanza a completar lo que falta, lo dice y se continúa
// en la siguiente (también hay un botón de mantenimiento para administradores: ?recurso=asistente&accion=cot-historial).
// ═════════════════════════════════════════════════════════════════
import { unaVez } from './una-vez.js';

export const PAGINA_COTIZACIONES = 'cotizaciones-clientes.html';
const MAX_DIAS = 800;                // ventana máxima por consulta (24 meses ≈ 730)
const POR_PAGINA = 50;
const TANDA = 6;                     // páginas pedidas en paralelo a Bsale
const MAX_DOCUMENTOS_VENTANA = 3000;
const PLAZO_MS = 40000;              // la función de Vercel se corta a los 60 s
const MAX_LISTA = 40;
const TTL_RECIENTE_MS = 2 * 3600 * 1000;   // una ventana abierta o recién cerrada se relee si tiene más de 2 horas
const CIERRE_MS = 3 * 86400000;            // una ventana es definitiva si se leyó 3 días después de su último día

const txt = (v, max = 80) => String(v ?? '').trim().slice(0, max);
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const p2 = (n) => String(n).padStart(2, '0');
const fechaDeEpoch = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : null);   // emissionDate de Bsale = medianoche UTC del día
const epochDeFecha = (f, finDelDia = false) => Math.floor(Date.parse(`${f}T${finDelDia ? '23:59:59' : '00:00:00'}Z`) / 1000);
const nombreCliente = (c) => txt(c?.company || [c?.firstName, c?.lastName].filter(Boolean).join(' ') || '', 60) || 'Sin nombre';
const esFacturaOBoleta = (nombre) => /factura|boleta/i.test(nombre || '') && !/cr[eé]dito|d[eé]bito|compra/i.test(nombre || '');
const entero = (n) => Math.round(Number(n) || 0);
const idONulo = (v) => (Number(v) > 0 ? Number(v) : null);

// ── Tablas ───────────────────────────────────────────────────────────
export async function asegurarTablasCotizaciones(sql) { return unaVez('asegurarTablasCotizacionesAsistente', async () => {
  await sql.query(`CREATE TABLE IF NOT EXISTS asistente_cot_cotizaciones (
    id BIGINT PRIMARY KEY, numero TEXT, fecha DATE NOT NULL, cliente_id BIGINT, cliente TEXT, monto INTEGER, neto INTEGER, anulada BOOLEAN NOT NULL DEFAULT false, lineas TEXT)`);
  await sql.query(`CREATE INDEX IF NOT EXISTS idx_asist_cot_fecha ON asistente_cot_cotizaciones (fecha)`);
  await sql.query(`CREATE TABLE IF NOT EXISTS asistente_cot_origen (
    linea_id BIGINT NOT NULL, doc_id BIGINT NOT NULL, tipo TEXT, numero TEXT, fecha DATE, monto INTEGER, anulada BOOLEAN NOT NULL DEFAULT false, PRIMARY KEY (linea_id, doc_id))`);
  await sql.query(`CREATE TABLE IF NOT EXISTS asistente_cot_ventas (
    doc_id BIGINT PRIMARY KEY, cliente_id BIGINT, fecha DATE NOT NULL, tipo TEXT, numero TEXT, monto INTEGER, anulada BOOLEAN NOT NULL DEFAULT false)`);
  await sql.query(`CREATE INDEX IF NOT EXISTS idx_asist_cot_ventas_cliente ON asistente_cot_ventas (cliente_id, fecha)`);
  await sql.query(`CREATE TABLE IF NOT EXISTS asistente_cot_ventanas (desde DATE PRIMARY KEY, hasta DATE NOT NULL, revisada_en TIMESTAMPTZ NOT NULL)`);
}); }

// ── Ventanas de 10 días ──────────────────────────────────────────────
function ventanasEntre(desde, hasta) {
  const out = [];
  let a = Number(desde.slice(0, 4)), m = Number(desde.slice(5, 7));
  const af = Number(hasta.slice(0, 4)), mf = Number(hasta.slice(5, 7));
  while (a < af || (a === af && m <= mf)) {
    const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
    for (const [d1, d2] of [[1, 10], [11, 20], [21, ultimo]]) {
      const v = { desde: `${a}-${p2(m)}-${p2(d1)}`, hasta: `${a}-${p2(m)}-${p2(d2)}` };
      if (v.hasta >= desde && v.desde <= hasta) out.push(v);
    }
    m += 1; if (m > 12) { m = 1; a += 1; }
  }
  return out;
}
const vigente = (v, revisadaMs, ahora) => revisadaMs >= Date.parse(`${v.hasta}T00:00:00Z`) + CIERRE_MS || revisadaMs > ahora - TTL_RECIENTE_MS;

async function ventanasPendientes(sql, desde, hoy, ahora) {
  const todas = ventanasEntre(desde, hoy);
  const { rows } = await sql.query(`SELECT desde::text AS desde, revisada_en FROM asistente_cot_ventanas WHERE desde >= $1`, [todas[0].desde]);
  const hechas = new Map(rows.map((r) => [r.desde, new Date(r.revisada_en).getTime()]));
  return { todas, pendientes: todas.filter((v) => !hechas.has(v.desde) || !vigente(v, hechas.get(v.desde), ahora)) };
}

async function pedirPaginas(bsale, rutaSinOffset, plazo) {
  const primera = await bsale('GET', `${rutaSinOffset}&limit=${POR_PAGINA}&offset=0`);
  const items = [...(primera.items || [])];
  const total = Number(primera.count) || items.length;
  if (total > MAX_DOCUMENTOS_VENTANA) throw new Error(`Una ventana de 10 días trae ${total} documentos: demasiados para guardarla.`);
  const offsets = []; for (let o = POR_PAGINA; o < total; o += POR_PAGINA) offsets.push(o);
  for (let i = 0; i < offsets.length; i += TANDA) {
    if (Date.now() > plazo) return null;
    const lote = await Promise.all(offsets.slice(i, i + TANDA).map((o) => bsale('GET', `${rutaSinOffset}&limit=${POR_PAGINA}&offset=${o}`)));
    for (const r of lote) items.push(...(r.items || []));
  }
  return items;
}

async function upsertLotes(sql, consulta, columnas, tam = 400) {
  for (let i = 0; i < (columnas[0] || []).length; i += tam) await sql.query(consulta, columnas.map((c) => c.slice(i, i + tam)));
}

// Lee una ventana de Bsale y guarda lo compacto. Devuelve false si no alcanzó el tiempo (no se marca como revisada).
async function leerVentana(sql, bsale, tipoCotId, v, plazo, ahora) {
  const buffer = 12 * 3600;
  const docs = await pedirPaginas(bsale, `/documents.json?emissiondaterange=[${epochDeFecha(v.desde) - buffer},${epochDeFecha(v.hasta, true) + buffer}]&expand=[document_type,client,details]`, plazo);
  if (!docs) return false;
  const cot = { id: [], numero: [], fecha: [], cliente_id: [], cliente: [], monto: [], neto: [], anulada: [], lineas: [] };
  const org = { linea: [], doc: [], tipo: [], numero: [], fecha: [], monto: [], anulada: [] };
  const ven = { doc: [], cliente_id: [], fecha: [], tipo: [], numero: [], monto: [], anulada: [] };
  for (const d of docs) {
    const fecha = fechaDeEpoch(d.emissionDate);
    if (!fecha || fecha < v.desde || fecha > v.hasta) continue;
    const anulada = d.state !== 0 || !!d.cancellationStatus;
    const tipo = txt(d.document_type?.name, 60), numero = d.number != null ? String(d.number) : '';
    if (d.document_type?.id === tipoCotId) {
      cot.id.push(d.id); cot.numero.push(numero); cot.fecha.push(fecha); cot.cliente_id.push(idONulo(d.client?.id)); cot.cliente.push(nombreCliente(d.client));
      cot.monto.push(entero(d.totalAmount)); cot.neto.push(entero(d.netAmount)); cot.anulada.push(anulada); cot.lineas.push(JSON.stringify((d.details?.items || []).map((l) => Number(l.id))));
      continue;
    }
    for (const l of (d.details?.items || [])) {
      if (Number(l.relatedDetailId) > 0) { org.linea.push(Number(l.relatedDetailId)); org.doc.push(d.id); org.tipo.push(tipo); org.numero.push(numero); org.fecha.push(fecha); org.monto.push(entero(d.totalAmount)); org.anulada.push(anulada); }
    }
    if (esFacturaOBoleta(tipo)) { ven.doc.push(d.id); ven.cliente_id.push(idONulo(d.client?.id)); ven.fecha.push(fecha); ven.tipo.push(tipo); ven.numero.push(numero); ven.monto.push(entero(d.totalAmount)); ven.anulada.push(anulada); }
  }
  await upsertLotes(sql, `INSERT INTO asistente_cot_cotizaciones (id, numero, fecha, cliente_id, cliente, monto, neto, anulada, lineas)
    SELECT t.id, t.numero, t.fecha::date, t.cliente_id, t.cliente, t.monto, t.neto, t.anulada, t.lineas
      FROM UNNEST($1::bigint[], $2::text[], $3::text[], $4::bigint[], $5::text[], $6::int[], $7::int[], $8::boolean[], $9::text[]) AS t(id, numero, fecha, cliente_id, cliente, monto, neto, anulada, lineas)
    ON CONFLICT (id) DO UPDATE SET numero = EXCLUDED.numero, fecha = EXCLUDED.fecha, cliente_id = EXCLUDED.cliente_id, cliente = EXCLUDED.cliente, monto = EXCLUDED.monto, neto = EXCLUDED.neto, anulada = EXCLUDED.anulada, lineas = EXCLUDED.lineas`,
  [cot.id, cot.numero, cot.fecha, cot.cliente_id, cot.cliente, cot.monto, cot.neto, cot.anulada, cot.lineas]);
  await upsertLotes(sql, `INSERT INTO asistente_cot_origen (linea_id, doc_id, tipo, numero, fecha, monto, anulada)
    SELECT t.linea, t.doc, t.tipo, t.numero, t.fecha::date, t.monto, t.anulada
      FROM UNNEST($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::int[], $7::boolean[]) AS t(linea, doc, tipo, numero, fecha, monto, anulada)
    ON CONFLICT (linea_id, doc_id) DO UPDATE SET tipo = EXCLUDED.tipo, numero = EXCLUDED.numero, fecha = EXCLUDED.fecha, monto = EXCLUDED.monto, anulada = EXCLUDED.anulada`,
  [org.linea, org.doc, org.tipo, org.numero, org.fecha, org.monto, org.anulada]);
  await upsertLotes(sql, `INSERT INTO asistente_cot_ventas (doc_id, cliente_id, fecha, tipo, numero, monto, anulada)
    SELECT t.doc, t.cliente_id, t.fecha::date, t.tipo, t.numero, t.monto, t.anulada
      FROM UNNEST($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::int[], $7::boolean[]) AS t(doc, cliente_id, fecha, tipo, numero, monto, anulada)
    ON CONFLICT (doc_id) DO UPDATE SET cliente_id = EXCLUDED.cliente_id, fecha = EXCLUDED.fecha, tipo = EXCLUDED.tipo, numero = EXCLUDED.numero, monto = EXCLUDED.monto, anulada = EXCLUDED.anulada`,
  [ven.doc, ven.cliente_id, ven.fecha, ven.tipo, ven.numero, ven.monto, ven.anulada]);
  await sql.query(`INSERT INTO asistente_cot_ventanas (desde, hasta, revisada_en) VALUES ($1, $2, $3::timestamptz)
    ON CONFLICT (desde) DO UPDATE SET hasta = EXCLUDED.hasta, revisada_en = EXCLUDED.revisada_en`, [v.desde, v.hasta, new Date(ahora).toISOString()]);
  return true;
}

// Deja al día el historial desde `desde` hasta hoy, en el tiempo disponible. Devuelve cuántas ventanas faltan.
export async function avanzarHistorial(sql, bsale, { desde, hoy, ahora = Date.now(), plazoMs = PLAZO_MS }) {
  await asegurarTablasCotizaciones(sql);
  const plazo = Date.now() + plazoMs;
  const { todas, pendientes } = await ventanasPendientes(sql, desde, hoy, ahora);
  if (!pendientes.length) return { total: todas.length, pendientes: 0 };
  const tipos = await bsale('GET', '/document_types.json?limit=50');
  const tipoCot = (tipos.items || []).find((t) => /cotizaci[oó]n/i.test(t.name || ''));
  if (!tipoCot) throw new Error('No encontré el tipo de documento «Cotización» en Bsale.');
  let faltan = pendientes.length;
  for (const v of pendientes) {
    if (Date.now() > plazo) break;
    if (!(await leerVentana(sql, bsale, tipoCot.id, v, plazo, ahora))) break;
    faltan -= 1;
  }
  return { total: todas.length, pendientes: faltan };
}

// ── La herramienta ───────────────────────────────────────────────────
async function cotizacionesVinculo(sql, a, ctx) {
  const bsale = ctx.deps?.bsale;
  if (!bsale) return { error: 'Falta la conexión con Bsale en el servidor.' };
  const hoy = ctx.hoy, ahora = ctx.ahora || Date.now();
  const hasta = RE_FECHA.test(a.hasta || '') ? a.hasta : hoy;
  const desde = RE_FECHA.test(a.desde || '') ? a.desde : `${hasta.slice(0, 8)}01`;
  if (desde > hasta) return { error: 'La fecha «desde» es posterior a «hasta».' };
  if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > MAX_DIAS) return { error: `El período máximo es de ${MAX_DIAS} días (unos 26 meses) por consulta.` };
  const estado = ['sin_factura', 'con_factura', 'todas'].includes(a.estado) ? a.estado : 'sin_factura';

  let avance;
  try { avance = await avanzarHistorial(sql, bsale, { desde, hoy, ahora }); } catch (e) { return { error: 'No pude leer Bsale: ' + txt(e.message, 200) }; }
  if (avance.pendientes) {
    return { incompleto: true, ventanas_pendientes: avance.pendientes, ventanas_total: avance.total, avance_pct: Math.round(((avance.total - avance.pendientes) / avance.total) * 100),
      nota: 'Estoy cargando desde Bsale el historial de ese período (se guarda, así que la próxima vez es instantáneo). Todavía no hay cifras: vuelve a llamar esta herramienta con exactamente los mismos parámetros para continuar, hasta que deje de decir «incompleto». No des números hasta entonces.' };
  }

  const { rows: cots } = await sql.query(`SELECT id, numero, fecha::text AS fecha, cliente_id, cliente, monto, neto, lineas FROM asistente_cot_cotizaciones
    WHERE fecha BETWEEN $1 AND $2 AND NOT anulada`, [desde, hasta]);
  const { rows: [{ n: anuladas }] } = await sql.query(`SELECT count(*)::int AS n FROM asistente_cot_cotizaciones WHERE fecha BETWEEN $1 AND $2 AND anulada`, [desde, hasta]);
  if (!cots.length) return { desde, hasta, total_cotizaciones: 0, aviso: 'No hay cotizaciones vigentes en ese período.' };

  const lineasDe = new Map(cots.map((c) => [c.id, JSON.parse(c.lineas || '[]')]));
  const ids = [...new Set([...lineasDe.values()].flat())];
  const origen = new Map();                                 // id de línea de la cotización -> documentos que nacieron de ella
  if (ids.length) {
    const { rows } = await sql.query(`SELECT linea_id, tipo, numero, fecha::text AS fecha, monto FROM asistente_cot_origen WHERE linea_id = ANY($1::bigint[]) AND NOT anulada`, [ids]);
    for (const r of rows) (origen.get(Number(r.linea_id)) || origen.set(Number(r.linea_id), []).get(Number(r.linea_id))).push(r);
  }
  const clientes = [...new Set(cots.map((c) => c.cliente_id).filter(Boolean).map(Number))];
  const ventasDe = new Map();                               // cliente -> fechas de sus facturas/boletas
  if (clientes.length) {
    const { rows } = await sql.query(`SELECT cliente_id, fecha::text AS fecha FROM asistente_cot_ventas WHERE NOT anulada AND cliente_id = ANY($1::bigint[]) AND fecha >= $2`, [clientes, desde]);
    for (const r of rows) (ventasDe.get(Number(r.cliente_id)) || ventasDe.set(Number(r.cliente_id), []).get(Number(r.cliente_id))).push(r.fecha);
  }

  const filas = cots.map((c) => {
    const vistos = new Map();
    for (const id of lineasDe.get(c.id)) for (const o of (origen.get(id) || [])) vistos.set(`${o.tipo}|${o.numero}`, o);
    const asociados = [...vistos.values()];
    const posteriores = c.cliente_id ? (ventasDe.get(Number(c.cliente_id)) || []).filter((f) => f >= c.fecha).length : 0;
    return {
      numero: c.numero, fecha: c.fecha, cliente: c.cliente, monto_con_iva: c.monto, monto_neto: c.neto,
      vinculada: asociados.length > 0, documentos: asociados.map((o) => `${o.tipo} ${o.numero} (${o.fecha}, $${Number(o.monto).toLocaleString('es-CL')} con IVA)`),
      // Sin vínculo pero el cliente sí tiene facturas/boletas desde esa fecha: puede haberse facturado desde OTRA cotización del mismo cliente
      cliente_con_compras_posteriores: asociados.length ? undefined : posteriores,
    };
  }).sort((x, y) => (y.fecha > x.fecha ? 1 : y.fecha < x.fecha ? -1 : Number(y.numero) - Number(x.numero)));

  const con = filas.filter((f) => f.vinculada), sin = filas.filter((f) => !f.vinculada);
  const porMes = new Map();
  for (const f of filas) {
    const m = porMes.get(f.fecha.slice(0, 7)) || porMes.set(f.fecha.slice(0, 7), { mes: f.fecha.slice(0, 7), cotizaciones: 0, con_factura: 0, sin_factura: 0, monto_neto_sin_factura: 0, monto_con_iva_sin_factura: 0 }).get(f.fecha.slice(0, 7));
    m.cotizaciones += 1; if (f.vinculada) m.con_factura += 1; else { m.sin_factura += 1; m.monto_neto_sin_factura += f.monto_neto; m.monto_con_iva_sin_factura += f.monto_con_iva; }
  }
  const elegidas = estado === 'con_factura' ? con : estado === 'sin_factura' ? sin : filas;
  return {
    desde, hasta, total_cotizaciones: filas.length, con_factura: con.length, sin_factura: sin.length, anuladas_omitidas: anuladas,
    monto_neto_sin_factura: sin.reduce((s, f) => s + f.monto_neto, 0), monto_con_iva_sin_factura: sin.reduce((s, f) => s + f.monto_con_iva, 0),
    sin_factura_con_compras_posteriores_del_cliente: sin.filter((f) => f.cliente_con_compras_posteriores > 0).length,
    por_mes: [...porMes.values()].sort((x, y) => (x.mes < y.mes ? -1 : 1)),
    lista: elegidas.slice(0, MAX_LISTA), lista_completa: elegidas.length <= MAX_LISTA, mostrando: estado,
    nota: 'Vínculo exacto de Bsale (el mismo de «Ver documentos relacionados»). «Sin factura» = no se generó ningún documento desde esa cotización; puede estar sin facturar o haberse facturado desde otra cotización del mismo cliente (ver cliente_con_compras_posteriores). Para evolución por mes usa por_mes.',
  };
}

export const HERRAMIENTAS_COTIZACIONES = [{
  nombre: 'cotizaciones_vinculo',
  paginas: [PAGINA_COTIZACIONES],
  etiqueta: 'cotizaciones vinculadas',
  ejemplo: '¿Cuántas cotizaciones de diciembre no tienen factura asociada?',
  declaracion: {
    name: 'cotizaciones_vinculo',
    description: 'Cuenta y lista las cotizaciones de Bsale de un período que quedaron vinculadas (o no) a una factura o boleta, usando el vínculo exacto de Bsale («documentos relacionados»). Úsala para «¿cuántas cotizaciones no se facturaron?», «¿cuáles sí?» o la evolución mes a mes (campo por_mes). Cubre hasta unos 26 meses en UNA sola llamada (no la dividas por períodos): la primera vez puede responder «incompleto» mientras carga el historial; en ese caso vuelve a llamarla igual hasta que entregue cifras. Por defecto, el mes en curso. No entrega costos ni datos de contacto.',
    parameters: { type: 'OBJECT', properties: {
      desde: { type: 'STRING', description: 'Fecha inicial de emisión de la cotización, AAAA-MM-DD (por defecto, el día 1 del mes de «hasta»).' },
      hasta: { type: 'STRING', description: 'Fecha final, AAAA-MM-DD (por defecto, hoy).' },
      estado: { type: 'STRING', enum: ['sin_factura', 'con_factura', 'todas'], description: 'Qué cotizaciones listar (los totales y por_mes siempre van completos). Por defecto sin_factura.' },
    } },
  },
  ejecutar: cotizacionesVinculo,
}];
