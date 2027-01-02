// /lib/atencion-metas.js
// Metas por agregados de "Atención en mesón" (?recurso=atencion-meson; acciones de abajo). Guarda cada atención y confirma lo agregado contra la boleta o
// factura en Bsale: apretar «Agregar» no paga, solo cuenta lo que aparece en el documento; una nota de crédito lo descuenta. Cálculo en public/atencion-calculo.js.
// Bsale llega inyectado (`bsaleGet(ruta)`, null si no está configurado): se prueba sin red.
import ATENCION from '../public/atencion-calculo.js';
import { documentoDeBsale } from './tickets-postventa.js';
import { unaVez } from './una-vez.js';

const TIPOS_DOC = { boleta: 'BO', factura: 'FA' };
const TIPOS_ITEM = ['cargador', 'bateria', 'pantalla', 'servicio', 'funda', 'producto'];
const DIAS_PLAZO = 7; // el documento debe ser del día de la atención o de los días siguientes (así no se reutiliza una boleta antigua)

export async function asegurarTablasMetas(sql) { return unaVez('asegurarTablasMesonMetas', async () => {
  await sql`CREATE TABLE IF NOT EXISTS meson_atenciones (
    id SERIAL PRIMARY KEY, creada_en TIMESTAMPTZ NOT NULL DEFAULT now(), fecha TEXT NOT NULL, vendedor_id TEXT NOT NULL, vendedor TEXT NOT NULL,
    equipo TEXT, pidio TEXT, estado TEXT NOT NULL, items JSONB NOT NULL, doc_tipo TEXT, doc_numero TEXT, doc_id TEXT, doc_fecha TEXT, revisada_en TIMESTAMPTZ);`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS meson_atenciones_doc ON meson_atenciones (doc_id) WHERE doc_id IS NOT NULL;`;
  await sql`CREATE TABLE IF NOT EXISTS meson_config (clave TEXT PRIMARY KEY, valor JSONB NOT NULL);`;
}); }

const entero = (v, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
export function limpiarConfig(b) {
  const pct = (v) => Math.round(Number(v) * 100) / 100, valido = (p) => p >= 0 && p <= 30;
  const porcentaje = pct(b?.porcentaje);
  // Una tarifa que no venga toma la de arranque.
  const porcentajes = Object.fromEntries(ATENCION.TARIFAS.map((t) => [t.clave, pct(b?.porcentajes?.[t.clave] ?? t.porcentaje)]));
  const metaDia = entero(b?.metaDia, 0, 100);
  const niveles = (Array.isArray(b?.niveles) ? b.niveles : []).slice(0, 6).map((n) => ({
    n: String(n?.n || '').trim().slice(0, 30), min: entero(n?.min, 1, 10000), bono: entero(n?.bono, 0, 10000000), ben: String(n?.ben || '').trim().slice(0, 120),
  }));
  const modelos = { meta: entero(b?.modelos?.meta, 1, 10000), bono: entero(b?.modelos?.bono, 0, 10000000) };
  if (!valido(porcentaje) || !Object.values(porcentajes).every(valido) || metaDia == null || !niveles.length || niveles.some((n) => !n.n || n.min == null || n.bono == null) || modelos.meta == null || modelos.bono == null) return null;
  return { porcentaje, porcentajes, metaDia, niveles: niveles.sort((a, b) => a.min - b.min), modelos };
}

// Todas las bonificaciones viven en meson_config (se editan en la pestaña Configurar); lo que no se haya guardado toma el valor de arranque.
export async function leerConfig(sql) {
  const { rows } = await sql`SELECT valor FROM meson_config WHERE clave = 'metas';`;
  return { ...ATENCION.CONFIG_METAS, ...(rows[0]?.valor || {}) };
}

// Propuestas de «Modelos compatibles» (la tabla puede no existir todavía en una base nueva).
async function leerPropuestas(sql) {
  try { return (await sql`SELECT tipo, marca, modelo, marca_norm, modelo_norm, creado_por, estado, creado_en FROM compat_propuestas WHERE estado <> 'rechazada';`).rows; } catch { return []; }
}

const hoyChile = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function limpiarItems(lista) {
  return (Array.isArray(lista) ? lista : []).slice(0, 20).map((i) => ({
    tipo: TIPOS_ITEM.includes(i?.tipo) ? i.tipo : null, sku: String(i?.sku || '').replace(/[^A-Za-z0-9._-]/g, '').toUpperCase().slice(0, 40),
    nombre: String(i?.nombre || '').trim().slice(0, 80), precio: entero(i?.precio, 0, 100000000) || 0,
  })).filter((i) => i.tipo && i.sku && i.nombre);
}

// Líneas de un documento (código, unidades y monto con IVA), recorriendo todas las páginas.
async function lineasDeDocumento(bsaleGet, id) {
  const lineas = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const r = await bsaleGet(`/documents/${encodeURIComponent(id)}/details.json?limit=50&offset=${offset}&expand=[variant]`);
    const items = r?.items || [];
    for (const d of items) lineas.push({ sku: d.variant?.code, cantidad: Number(d.quantity) || 0, monto: Number(d.totalAmount) || (Number(d.netUnitValue) || 0) * (Number(d.quantity) || 0) * 1.19 });
    if (items.length < 50) break;
  }
  return lineas;
}

// Verifica el documento y cruza sus líneas. Devuelve { datos } o { error }.
async function verificar(sql, bsaleGet, atencion, pedido) {
  const prefijo = TIPOS_DOC[String(pedido?.tipo || '')];
  const numero = /^\d{1,10}$/.test(String(pedido?.numero || '').trim()) ? String(Number(pedido.numero)) : null;
  const nombre = prefijo === 'FA' ? 'factura' : 'boleta';
  if (!prefijo) return { error: 'Indica si es boleta o factura.' };
  if (!numero || numero === '0') return { error: 'Escribe solo el número del documento.' };
  if (!bsaleGet) return { error: 'Bsale no está configurado en el servidor.' };
  let doc, lineas;
  try {
    doc = await documentoDeBsale(bsaleGet, numero, prefijo);
    if (!doc) return { error: `En Bsale no existe una ${nombre} con el N° ${numero}.` };
    if (doc.anulado) return { error: `La ${nombre} N° ${numero} está anulada en Bsale.` };
    const dias = doc.fecha ? diasEntre(atencion.fecha, doc.fecha) : 0;
    if (dias < -1 || dias > DIAS_PLAZO) return { error: `La ${nombre} N° ${numero} es del ${doc.fecha}: no corresponde a esta atención (${atencion.fecha}).` };
    const { rows } = await sql`SELECT id FROM meson_atenciones WHERE doc_id = ${doc.id} AND id <> ${atencion.id || 0};`;
    if (rows.length) return { error: `La ${nombre} N° ${numero} ya está registrada en otra atención.` };
    lineas = await lineasDeDocumento(bsaleGet, doc.id);
  } catch (e) {
    console.error('[atencion-metas] Bsale', e.message);
    return { error: 'Bsale no respondió. La venta queda por confirmar: intenta de nuevo en un momento.' };
  }
  return { datos: { items: ATENCION.cruzarBoleta(atencion.items, lineas), doc_tipo: pedido.tipo, doc_numero: numero, doc_id: doc.id, doc_fecha: doc.fecha } };
}

async function aplicarDocumento(sql, id, d) {
  await sql`UPDATE meson_atenciones SET estado = 'confirmada', items = ${JSON.stringify(d.items)}::jsonb, doc_tipo = ${d.doc_tipo}, doc_numero = ${d.doc_numero}, doc_id = ${d.doc_id}, doc_fecha = ${d.doc_fecha} WHERE id = ${id};`;
}
// Atención cerrada con un documento emitido desde aquí: se guarda con sus líneas, sin volver a leerlas de Bsale. Una cotización no es venta: no suma.
export async function registrarDocumentoEmitido(sql, sesion, { pidio, equipo, lineas, tipo, numero, docId, fecha }) {
  await asegurarTablasMetas(sql);
  const unidades = lineas.flatMap((l) => Array.from({ length: l.cantidad }, () => ({ tipo: l.tipo, sku: l.sku, nombre: l.nombre, precio: l.precio })));
  const pedidos = ATENCION.marcarPedido(limpiarItems(unidades), pidio);
  const venta = tipo !== 'cotizacion';
  const items = venta
    ? ATENCION.cruzarBoleta(pedidos, lineas.map((l) => ({ sku: l.sku, cantidad: l.cantidad, monto: l.precio * l.cantidad })))
    : pedidos.map((i) => ({ ...i, estado: 'cotizado', monto: 0 }));
  await sql`INSERT INTO meson_atenciones (fecha, vendedor_id, vendedor, equipo, pidio, estado, items, doc_tipo, doc_numero, doc_id, doc_fecha)
    VALUES (${fecha}, ${String(sesion.uid)}, ${String(sesion.nombre || sesion.email || sesion.uid)}, ${equipo || null}, ${pidio}, ${venta ? 'confirmada' : 'cotizada'}, ${JSON.stringify(items)}::jsonb, ${tipo}, ${numero}, ${docId}, ${fecha});`;
}
async function leerAtencion(sql, id) {
  const { rows } = await sql`SELECT * FROM meson_atenciones WHERE id = ${entero(id, 1, 2000000000) || 0};`;
  return rows[0] || null;
}
const faltantes = (items) => items.filter((i) => !i.base && i.estado === 'no_esta').map((i) => i.nombre);
const avisoFaltantes = (items) => (faltantes(items).length ? `Registrado. No está en el documento y no suma: ${faltantes(items).join(', ')}.` : null);

// Estado del mes: atenciones, config y cifras de cada vendedor.
export async function leerMes(sql, mes) {
  await asegurarTablasMetas(sql);
  const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(mes || '')) ? mes : hoyChile().slice(0, 7);
  const config = await leerConfig(sql);
  const { rows } = await sql`SELECT id, fecha, vendedor_id, vendedor, equipo, pidio, estado, items, doc_tipo, doc_numero FROM meson_atenciones WHERE fecha LIKE ${m + '-%'} ORDER BY id DESC;`;
  const modelos = ATENCION.modelosDelMes(await leerPropuestas(sql), m);
  // Las dos fuentes identifican a la persona por su nombre de usuario del ERP.
  const nombres = [...new Set([...rows.map((r) => r.vendedor), ...modelos.keys()])].filter(Boolean);
  const vendedores = nombres.map((nombre) => {
    const resumen = ATENCION.resumenMetas(rows.filter((r) => r.vendedor === nombre), config);
    const suyos = modelos.get(nombre) || { completos: [], porAprobar: [], aMedias: [] };
    const bonoModelos = ATENCION.bonoModelos(suyos.completos.length, config);
    return { nombre, ...resumen, modelos: suyos, bonoModelos, total: resumen.total + bonoModelos };
  });
  return { mes: m, hoy: hoyChile(), config, atenciones: rows, vendedores };
}

export async function manejarMetas(req, res, sesion, { sql, bsaleGet }) {
  const accion = String(req.query.accion || ''), b = req.body || {};
  await asegurarTablasMetas(sql);
  const yo = String(sesion.uid);
  const ok = async (extra = {}) => res.status(200).json({ ...(await leerMes(sql, b.mes || req.query.mes)), yo: String(sesion.nombre || sesion.email || yo), ...extra });
  if (req.method === 'GET' && accion === 'metas') return ok();
  if (req.method !== 'POST') return res.status(400).json({ error: 'Acción no válida.' });

  if (accion === 'venta' || accion === 'sin-compra') {
    const pidio = TIPOS_ITEM.includes(b.pidio) ? b.pidio : null;
    const items = accion === 'venta' ? ATENCION.marcarPedido(limpiarItems(b.items), pidio).map((i) => ({ ...i, estado: 'por_confirmar', monto: 0 })) : [];
    if (accion === 'venta' && (!items.length || !pidio)) return res.status(400).json({ error: 'Marca qué vino a buscar el cliente y agrega lo que se lleva.' });
    const atencion = { fecha: hoyChile(), items };
    let verificada = null;
    if (accion === 'venta' && String(b.doc?.numero || '').trim()) {
      const v = await verificar(sql, bsaleGet, atencion, b.doc);
      if (v.error) return res.status(400).json({ error: v.error });
      verificada = v.datos;
    }
    const estado = accion === 'sin-compra' ? 'sin_compra' : 'pendiente';
    const { rows } = await sql`INSERT INTO meson_atenciones (fecha, vendedor_id, vendedor, equipo, pidio, estado, items)
      VALUES (${atencion.fecha}, ${yo}, ${String(sesion.nombre || sesion.email || yo)}, ${String(b.equipo || '').slice(0, 80) || null}, ${pidio}, ${estado}, ${JSON.stringify(items)}::jsonb) RETURNING id;`;
    if (verificada) await aplicarDocumento(sql, rows[0].id, verificada);
    return ok({ aviso: verificada ? avisoFaltantes(verificada.items) : null });
  }
  if (accion === 'confirmar') {
    const a = await leerAtencion(sql, b.id);
    if (!a || !['pendiente', 'cotizada'].includes(a.estado)) return res.status(400).json({ error: 'Esa atención no está por confirmar.' }); // una cotizada que después compró
    const v = await verificar(sql, bsaleGet, a, b.doc);
    if (v.error) return res.status(400).json({ error: v.error });
    await aplicarDocumento(sql, a.id, v.datos);
    return ok({ aviso: avisoFaltantes(v.datos.items) });
  }
  if (accion === 'revisar') { // notas de crédito de una atención confirmada
    const a = await leerAtencion(sql, b.id);
    if (!a || !a.doc_id || !bsaleGet) return res.status(400).json({ error: 'No hay documento que revisar.' });
    const lineas = [];
    const r = await bsaleGet(`/returns.json?referencedocumentid=${encodeURIComponent(a.doc_id)}&expand=[credit_note]&limit=10`);
    for (const dev of r?.items || []) {
      // Si Bsale ignorara el filtro devolvería devoluciones ajenas: se descartan las que apunten a otro documento.
      if (dev.reference_document?.id != null && String(dev.reference_document.id) !== String(a.doc_id)) continue;
      const nc = dev.credit_note;
      if (!nc?.id || (nc.state != null && Number(nc.state) !== 0)) continue;
      lineas.push(...await lineasDeDocumento(bsaleGet, nc.id));
    }
    const items = ATENCION.aplicarDevoluciones(a.items, lineas);
    const devueltos = items.filter((i, n) => i.estado === 'devuelto' && a.items[n].estado !== 'devuelto').length;
    await sql`UPDATE meson_atenciones SET items = ${JSON.stringify(items)}::jsonb, revisada_en = now() WHERE id = ${a.id};`;
    return res.status(200).json({ ok: true, devueltos });
  }
  if (accion === 'borrar') {
    const a = await leerAtencion(sql, b.id);
    if (!a) return res.status(404).json({ error: 'No existe esa atención.' });
    await sql`DELETE FROM meson_atenciones WHERE id = ${a.id};`;
    return ok();
  }
  if (accion === 'config') {
    const config = limpiarConfig(b.config);
    if (!config) return res.status(400).json({ error: 'Revisa los valores: porcentajes entre 0 y 30, y cada nivel con nombre, cantidad y bono.' });
    await sql`INSERT INTO meson_config (clave, valor) VALUES ('metas', ${JSON.stringify(config)}::jsonb) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor;`;
    return ok();
  }
  return res.status(400).json({ error: 'Acción no válida.' });
}
