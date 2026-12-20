// /lib/asistente-precios.js
// ═════════════════════════════════════════════════════════════════
// Cambios de precio PROPUESTOS por el Asistente del ERP (solo administradores).
//
// El asistente nunca cambia un precio por su cuenta: la herramienta `precios_proponer` solo PREPARA la propuesta (lee los precios de hoy en Bsale y en
// Shopify, calcula los nuevos y los guarda); la persona revisa la tabla en pantalla y toca «Aplicar» (endpoint aparte, `aplicarPropuesta`). Así un error de
// interpretación de la IA nunca llega a un precio real. Todo queda registrado (quién, cuándo, antes y después) y se puede deshacer.
//
// Qué se cambia, por cada SKU:
//   1) Bsale: el valor del SKU en la «LISTA DE PRECIOS BASE» (PUT /price_lists/{lista}/details/{detalle}.json con variantValue NETO; el bruto con IVA lo calcula Bsale).
//   2) Shopify (precio con IVA = el mismo valor bruto de Bsale):
//        · las variantes cuyo SKU es ese (el producto real);
//        · los productos «de referencia» por modelo de notebook (pantalla / batería / cargador) que apuntan a ese SKU por metacampo
//          (custom.sku_base, sku_base_baterias, sku_base_pantallas o producto_real_bsale): nada los mantiene al día solos (ver api/negocio.js, alertas del sitio).
// El compare-at (precio tachado) de Shopify NO se toca: solo se avisa si queda por debajo del nuevo precio.
// ═════════════════════════════════════════════════════════════════
import crypto from 'crypto';
import { unaVez } from './una-vez.js';

export const PAGINA_PRECIOS = 'asistente-precios.html'; // página «virtual»: ningún perfil la tiene, solo el administrador (ver soloAdmin)
export const NOMBRE_LISTA_BASE = 'LISTA DE PRECIOS BASE';
const IVA = 1.19;
const MAX_SKUS = 10;                 // SKU por propuesta
const MAX_VARIANTES = 150;           // variantes de Shopify por propuesta
const MAX_LISTADOS_POR_VARIANTE = 3; // un producto de referencia con más variantes que esto es ambiguo: se omite
const VIGENCIA_MIN = 30;             // minutos que vive una propuesta sin aplicar
const ALERTA_PCT = 25;               // variación a partir de la cual se marca en rojo
const PLAZO_APLICAR_MS = 42000;      // la función de Vercel se corta a los 60 s
const LOTE_MUTACIONES = 15;          // productos por solicitud a Shopify (varias mutaciones con alias)
const TOLERANCIA = 1;                // $1 de diferencia por redondeos

const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CL');
const redondear10 = (n) => Math.round(n / 10) * 10;
const netoDe = (bruto) => Math.round((bruto / IVA) * 100) / 100;
const brutoDe = (neto) => Math.round(neto * IVA);
const txt = (v, max = 80) => String(v ?? '').trim().slice(0, max);
const RE_GID = /^gid:\/\/shopify\/(Product|ProductVariant)\/\d+$/;

// ── Tabla ────────────────────────────────────────────────────────────
export async function asegurarTablaPrecios(sql) { return unaVez('asegurarTablaPreciosAsistente', async () => {
  await sql`CREATE TABLE IF NOT EXISTS asistente_precios_propuestas (
    id TEXT PRIMARY KEY, usuario TEXT NOT NULL, usuario_nombre TEXT, motivo TEXT,
    estado TEXT NOT NULL DEFAULT 'pendiente', items JSONB NOT NULL, resultado JSONB,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), en_curso_desde TIMESTAMPTZ, aplicada_en TIMESTAMPTZ, aplicada_por TEXT, deshecha_en TIMESTAMPTZ);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_asistente_precios_creado ON asistente_precios_propuestas (creado_en DESC);`;
}); }

// ── Lectura de Bsale ─────────────────────────────────────────────────
// Valor con IVA de un detalle de lista: Bsale lo entrega en variantValueWithTaxes; si faltara, neto × 1,19.
const valorBruto = (d) => (d?.variantValueWithTaxes != null ? Math.round(Number(d.variantValueWithTaxes)) : (d?.variantValue != null ? brutoDe(Number(d.variantValue)) : null));

async function listaBase(bsale) {
  const j = await bsale('GET', '/price_lists.json?limit=50');
  const l = (j.items || []).find((x) => String(x.name || '').trim().toUpperCase() === NOMBRE_LISTA_BASE && !Number(x.state));
  return l ? String(l.id) : null;
}

async function detalleBsale(bsale, listaId, sku) {
  const j = await bsale('GET', `/price_lists/${listaId}/details.json?code=${encodeURIComponent(sku)}&expand=[variant]&limit=10`);
  const items = j.items || [];
  const exactos = items.filter((d) => String(d.variant?.code || '').trim().toUpperCase() === sku);
  const cand = exactos.length ? exactos : (items.length === 1 && !items[0].variant?.code ? items : []);
  if (!cand.length) return { error: 'No encontré ese SKU en la «Lista de precios base» de Bsale.' };
  if (cand.length > 1) return { error: 'Ese SKU aparece más de una vez en la lista de Bsale: no se puede cambiar con seguridad.' };
  return { detalle: cand[0] };
}

// ── Lectura de Shopify ───────────────────────────────────────────────
const Q_VARIANTES_POR_SKU = `query($q: String!) { productVariants(first: 50, query: $q) { nodes { id sku price compareAtPrice product { id title status } } } }`;
const CAMPOS_LISTADO = `id title status
  variants(first: ${MAX_LISTADOS_POR_VARIANTE + 2}) { nodes { id sku price compareAtPrice } }
  a: metafield(namespace: "custom", key: "sku_base") { value type } b: metafield(namespace: "custom", key: "sku_base_baterias") { value type } c: metafield(namespace: "custom", key: "sku_base_pantallas") { value type }
  real: metafield(namespace: "custom", key: "producto_real_bsale") { reference { ... on Product { variants(first: 1) { nodes { sku } } } } }`;
const Q_LISTADOS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { ${CAMPOS_LISTADO} } } }`;
// Búsqueda EN VIVO por metacampo (cargador: sku_base, batería: sku_base_baterias, pantalla: sku_base_pantallas; los tres son «filtrables» en Shopify).
const Q_POR_METACAMPO = `query($q: String!, $after: String) { products(first: 50, after: $after, query: $q) { nodes { ${CAMPOS_LISTADO} } pageInfo { hasNextPage endCursor } } }`;
const METACAMPOS_SKU = ['sku_base', 'sku_base_baterias', 'sku_base_pantallas'];
const MAX_PAGINAS_METACAMPO = 4;     // 200 productos por metacampo y SKU; más que eso no se toca con seguridad
const Q_PRECIOS_VARIANTES = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id price } } }`;

const valorMeta = (m) => { if (!m?.value) return null; try { return String(m.type || '').startsWith('list.') ? (JSON.parse(m.value)[0] || null) : m.value; } catch { return null; } };

const skuResuelto = (n) => String(n.real?.reference?.variants?.nodes?.[0]?.sku || valorMeta(n.a) || valorMeta(n.b) || valorMeta(n.c) || n.variants?.nodes?.find((v) => v.sku)?.sku || '').trim().toUpperCase();

// Productos de referencia por modelo que apuntan a `sku` (el «producto madre» tiene el SKU en la variante; estos lo guardan en un metacampo).
// Se buscan EN VIVO en Shopify por los tres metacampos de SKU; la lista guardada de «Modelos detectados» solo se suma como respaldo (se corta en 3.000
// productos y la colección de cargadores tiene más de 4.000, así que por sí sola deja fuera listados reales). Cada hallazgo se confirma con el SKU que
// resuelve (producto_real_bsale manda sobre el texto tipeado a mano) y los que no coinciden se omiten con aviso.
async function listadosDeReferencia(sql, gql, skus) {
  const porSku = {}; const errorPorSku = {};
  const vistos = new Map();                        // gid -> sku esperado (evita duplicados entre fuentes)
  const agregar = (sku, n) => { if (!n?.id || !RE_GID.test(n.id)) return; const clave = `${sku}|${n.id}`; if (vistos.has(clave)) return; vistos.set(clave, true); (porSku[sku] ||= []).push({ producto: n, resuelto: skuResuelto(n) }); };
  for (const sku of skus) {
    for (const meta of METACAMPOS_SKU) {
      let after = null;
      for (let pag = 0; ; pag++) {
        const r = await gql(Q_POR_METACAMPO, { q: `metafields.custom.${meta}:"${sku.replace(/["\\]/g, '')}"`, after });
        if (r.errors?.length) { errorPorSku[sku] = 'Shopify no pudo buscar los productos por modelo de este SKU: ' + txt(JSON.stringify(r.errors), 140); break; }
        const c = r.data?.products;
        for (const n of (c?.nodes || [])) agregar(sku, n);
        if (!c?.pageInfo?.hasNextPage) break;
        if (pag + 1 >= MAX_PAGINAS_METACAMPO) { errorPorSku[sku] = `Este SKU tiene más de ${MAX_PAGINAS_METACAMPO * 50} productos por modelo asociados (${meta}): son demasiados para cambiarlos con seguridad desde el asistente.`; break; }
        after = c.pageInfo.endCursor;
      }
    }
  }
  // Respaldo: productos que solo apuntan por «producto_real_bsale» (ese metacampo no se puede buscar) y figuran en la lista guardada de modelos.
  let datos = null;
  try { const { rows } = await sql.query('SELECT datos FROM modelos_notebook_cache WHERE id = 1'); datos = rows[0]?.datos || null; } catch { datos = null; }
  const extra = new Map();
  for (const cat of ['pantalla', 'bateria', 'cargador']) {
    for (const p of (datos?.[cat] || [])) {
      const ref = String(p.skuProductoReal || p.sku || '').trim().toUpperCase();
      const m = /\/products\/(\d+)/.exec(p.adminUrl || '');
      const gid = m && `gid://shopify/Product/${m[1]}`;
      if (ref && gid && skus.includes(ref) && !vistos.has(`${ref}|${gid}`)) extra.set(gid, ref);
    }
  }
  const todos = [...extra.keys()];
  for (let i = 0; i < todos.length; i += 50) {
    const r = await gql(Q_LISTADOS, { ids: todos.slice(i, i + 50) });
    for (const n of (r.data?.nodes || [])) if (n?.id) agregar(extra.get(n.id), n);
  }
  return { porSku, errorPorSku, aviso: null };
}

// ── Preparar una propuesta (herramienta de lectura) ──────────────────
function normalizarPedidos(a) {
  const crudos = Array.isArray(a.cambios) ? a.cambios : [];
  if (!crudos.length) return { error: 'Indica al menos un cambio: {sku, precio_nuevo} o {sku, variacion_porcentaje}.' };
  if (crudos.length > MAX_SKUS) return { error: `Máximo ${MAX_SKUS} SKU por propuesta.` };
  const vistos = new Set(); const pedidos = [];
  for (const c of crudos) {
    const sku = txt(c?.sku, 40).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9._\-/ ]{1,39}$/.test(sku)) return { error: `El SKU «${txt(c?.sku, 40)}» no es válido.` };
    if (vistos.has(sku)) return { error: `El SKU ${sku} está repetido.` };
    vistos.add(sku);
    const nuevo = c.precio_nuevo != null && c.precio_nuevo !== '' ? Number(c.precio_nuevo) : null;
    const pct = c.variacion_porcentaje != null && c.variacion_porcentaje !== '' ? Number(c.variacion_porcentaje) : null;
    if ((nuevo == null) === (pct == null)) return { error: `Para ${sku} indica UNO de los dos: precio_nuevo (con IVA, en pesos) o variacion_porcentaje.` };
    if (nuevo != null && (!Number.isFinite(nuevo) || nuevo < 1 || nuevo > 50000000)) return { error: `El precio nuevo de ${sku} no es válido.` };
    if (pct != null && (!Number.isFinite(pct) || pct < -80 || pct > 300 || pct === 0)) return { error: `La variación de ${sku} debe estar entre -80% y +300% (y no ser 0).` };
    pedidos.push({ sku, nuevo: nuevo != null ? Math.round(nuevo) : null, pct });
  }
  return { pedidos };
}

async function armarItem(pedido, ctx) {
  const { bsale, gql, listaId, listados } = ctx;
  const { sku } = pedido;
  if (listados.errorPorSku?.[sku]) return { sku, error: listados.errorPorSku[sku] };
  const r = await detalleBsale(bsale, listaId, sku);
  if (r.error) return { sku, error: r.error };
  const d = r.detalle; const brutoAntes = valorBruto(d);
  if (!brutoAntes) return { sku, error: 'Bsale no tiene un precio cargado para ese SKU.' };
  const brutoNuevo = pedido.nuevo != null ? pedido.nuevo : redondear10(brutoAntes * (1 + pedido.pct / 100));
  if (brutoNuevo < 1) return { sku, error: 'El precio nuevo sale en cero o negativo.' };
  const ratio = brutoNuevo / brutoAntes;
  if (ratio > 3 || ratio < 0.2) return { sku, error: `El precio nuevo (${pesos(brutoNuevo)}) es muy distinto al actual (${pesos(brutoAntes)}): parece un error de tipeo. Revísalo.` };
  const advertencias = [];
  const variacion = Math.round((ratio - 1) * 1000) / 10;
  if (Math.abs(variacion) >= ALERTA_PCT) advertencias.push(`Variación grande: ${variacion > 0 ? '+' : ''}${variacion}%.`);

  // Shopify: variantes con ese SKU + productos de referencia por modelo
  const idsVistos = new Set(); let archivados = 0;
  const porSku = await gql(Q_VARIANTES_POR_SKU, { q: `sku:"${sku.replace(/"/g, '')}"` });
  const porProducto = new Map();
  for (const v of (porSku.data?.productVariants?.nodes || [])) {
    if (String(v.sku || '').trim().toUpperCase() !== sku || idsVistos.has(v.id) || !RE_GID.test(v.id) || !RE_GID.test(v.product?.id || '')) continue;
    idsVistos.add(v.id);
    if (v.product.status === 'ARCHIVED') { archivados++; continue; }   // un producto archivado no se vende: su precio no importa
    if (!porProducto.has(v.product.id)) porProducto.set(v.product.id, { producto_id: v.product.id, producto: v.product.title, estado: v.product.status, tipo: 'producto real', variantes: [] });
    porProducto.get(v.product.id).variantes.push({ id: v.id, precio_antes: Math.round(Number(v.price) || 0), compare_antes: v.compareAtPrice != null ? Math.round(Number(v.compareAtPrice)) : null, estado: 'pendiente' });
  }
  for (const l of (listados.porSku[sku] || [])) {
    const n = l.producto;
    if (porProducto.has(n.id)) continue;
    if (n.status === 'ARCHIVED') { archivados++; continue; }
    if (l.resuelto !== sku) { advertencias.push(`«${txt(n.title, 60)}» apunta a otro SKU (${l.resuelto || 'sin SKU'}) según su producto real, no a ${sku}: no se toca. Revísalo en Shopify.`); continue; }
    const vs = (n.variants?.nodes || []).filter((v) => RE_GID.test(v.id));
    if (!vs.length || vs.length > MAX_LISTADOS_POR_VARIANTE) { advertencias.push(`«${txt(n.title, 60)}» tiene ${vs.length} variantes: es ambiguo, no se toca.`); continue; }
    porProducto.set(n.id, { producto_id: n.id, producto: n.title, estado: n.status, tipo: 'listado de modelo', variantes: vs.map((v) => ({ id: v.id, precio_antes: Math.round(Number(v.price) || 0), compare_antes: v.compareAtPrice != null ? Math.round(Number(v.compareAtPrice)) : null, estado: 'pendiente' })) });
  }
  for (const p of porProducto.values()) {
    for (const v of p.variantes) {
      if (v.compare_antes != null && v.compare_antes <= brutoNuevo && v.compare_antes > 0) { advertencias.push(`«${txt(p.producto, 50)}»: el precio tachado (${pesos(v.compare_antes)}) queda igual o bajo el nuevo precio; la ficha ya no mostrará oferta.`); break; }
    }
  }
  const productos = [...porProducto.values()];
  if (archivados) advertencias.push(`${archivados} publicación(es) archivada(s) en Shopify no se tocan.`);
  if (listados.aviso) advertencias.push(listados.aviso);
  const nombre = productos.find((p) => p.tipo === 'producto real')?.producto || d.variant?.description || sku;
  return {
    sku, nombre: txt(nombre, 120), variacion_pct: variacion, advertencias,
    bsale: { lista_id: listaId, detalle_id: d.id, variante_id: d.variant?.id ?? null, cambia: brutoNuevo !== brutoAntes, neto_antes: Number(d.variantValue), bruto_antes: brutoAntes, neto_nuevo: netoDe(brutoNuevo), bruto_nuevo: brutoNuevo, estado: 'pendiente' },
    shopify: productos.map((p) => ({ ...p, precio_nuevo: brutoNuevo })),
  };
}

async function proponer(sql, a, ctx) {
  if (ctx.sesion?.rol !== 'admin') return { error: 'Solo los administradores pueden proponer cambios de precio.' };
  const { bsale, shopifyGql } = ctx.deps || {};
  if (!bsale || !shopifyGql) return { error: 'Falta la conexión con Bsale o Shopify en el servidor.' };
  const n = normalizarPedidos(a); if (n.error) return n;
  await asegurarTablaPrecios(sql);
  const listaId = await listaBase(bsale);
  if (!listaId) return { error: `No encontré la lista «${NOMBRE_LISTA_BASE}» activa en Bsale: no se prepara nada.` };
  const gql = await shopifyGql();
  const listados = await listadosDeReferencia(sql, gql, n.pedidos.map((p) => p.sku));
  const items = [];
  for (const p of n.pedidos) items.push(await armarItem(p, { bsale, gql, listaId, listados }));
  const viables = items.filter((i) => !i.error);
  const variantes = viables.reduce((s, i) => s + i.shopify.reduce((t, p) => t + p.variantes.length, 0), 0);
  if (variantes > MAX_VARIANTES) return { error: `Esto tocaría ${variantes} publicaciones en Shopify (máximo ${MAX_VARIANTES} por propuesta). Pídelo con menos SKU.` };
  const resumen = items.map((i) => i.error ? { sku: i.sku, error: i.error } : {
    sku: i.sku, nombre: i.nombre, bsale_antes: i.bsale.bruto_antes, bsale_nuevo: i.bsale.bruto_nuevo, variacion_pct: i.variacion_pct,
    publicaciones_shopify: i.shopify.reduce((t, p) => t + p.variantes.length, 0), advertencias: i.advertencias,
  });
  if (!viables.length) return { error: 'No hay nada que proponer.', items: resumen };
  const id = crypto.randomUUID();
  await sql.query(`INSERT INTO asistente_precios_propuestas (id, usuario, usuario_nombre, motivo, items) VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [id, String(ctx.sesion.uid ?? ctx.sesion.email), ctx.sesion.nombre || ctx.sesion.email || null, txt(a.motivo, 200) || null, JSON.stringify(items)]);
  ctx.registrar?.(id);
  return {
    propuesta_id: id, estado: 'pendiente', items: resumen,
    aviso: `NO se cambió nada todavía. En pantalla aparece la tabla con un botón «Aplicar»: la persona debe revisarla y confirmarla (vence en ${VIGENCIA_MIN} minutos). No digas que ya se cambió; resume en 2 o 3 líneas qué se cambiaría y menciona las advertencias y los SKU con error.`,
  };
}

export const HERRAMIENTAS_PRECIOS = [{
  nombre: 'precios_proponer', paginas: [PAGINA_PRECIOS], soloAdmin: true, etiqueta: 'Precios',
  ejemplo: 'Sube un 5% el precio del cargador Lenovo 65W en Bsale y en la tienda web.',
  declaracion: {
    name: 'precios_proponer',
    description: 'PREPARA (no aplica) un cambio de precio de uno o más SKU en la «Lista de precios base» de Bsale y en Shopify (el producto real y los listados por modelo de notebook que apuntan a ese SKU). Precios con IVA incluido, en pesos chilenos. Guarda una propuesta que la persona revisa y confirma con un botón en pantalla. Primero identifica el SKU exacto (producto_buscar o stock_buscar); si hay duda de cuál es, pregunta antes.',
    parameters: { type: 'OBJECT', properties: {
      cambios: { type: 'ARRAY', description: `Un elemento por SKU (máximo ${MAX_SKUS}).`, items: { type: 'OBJECT', properties: {
        sku: { type: 'STRING', description: 'SKU exacto del producto en Bsale.' },
        precio_nuevo: { type: 'NUMBER', description: 'Precio nuevo CON IVA, en pesos (por ejemplo 74900). Usa este o variacion_porcentaje, no ambos.' },
        variacion_porcentaje: { type: 'NUMBER', description: 'Variación sobre el precio actual en Bsale (por ejemplo 5 para +5% o -10 para -10%). Se redondea a la decena de pesos.' },
      }, required: ['sku'] } },
      motivo: { type: 'STRING', description: 'Motivo del cambio, en pocas palabras (opcional).' },
    }, required: ['cambios'] },
  },
  ejecutar: proponer,
}];

// ── Leer / descartar ─────────────────────────────────────────────────
export async function leerPropuesta(sql, id) {
  await asegurarTablaPrecios(sql);
  const { rows: [f] } = await sql.query('SELECT id, usuario_nombre, motivo, estado, items, resultado, creado_en, aplicada_en, aplicada_por, deshecha_en FROM asistente_precios_propuestas WHERE id = $1', [txt(id, 64)]);
  if (!f) return null;
  const vence = new Date(new Date(f.creado_en).getTime() + VIGENCIA_MIN * 60000).toISOString();
  return { ...f, vence_en: f.estado === 'pendiente' ? vence : null, vigencia_min: VIGENCIA_MIN };
}

export async function descartarPropuesta(sql, id, sesion) {
  if (sesion.rol !== 'admin') return { codigo: 403, error: 'Solo los administradores pueden hacerlo.' };
  const { rowCount } = await sql.query(`UPDATE asistente_precios_propuestas SET estado = 'descartada' WHERE id = $1 AND estado = 'pendiente'`, [txt(id, 64)]);
  if (!rowCount) return { codigo: 409, error: 'Esa propuesta ya no está pendiente.' };
  return { ok: true, propuesta: await leerPropuesta(sql, id) };
}

// ── Aplicar ──────────────────────────────────────────────────────────
// Reclama la propuesta (un solo aplicador a la vez; si una ejecución anterior se cortó, se puede retomar pasados 2 minutos).
async function reclamar(sql, id, estadosOk) {
  const { rows } = await sql.query(
    `UPDATE asistente_precios_propuestas SET estado = 'aplicando', en_curso_desde = now()
      WHERE id = $1 AND (estado = ANY($2::text[]) OR (estado = 'aplicando' AND en_curso_desde < now() - interval '2 minutes'))
      RETURNING items, creado_en, estado`, [id, estadosOk]);
  return rows[0] || null;
}

async function guardar(sql, id, items, estado, extra = {}) {
  await sql.query(
    `UPDATE asistente_precios_propuestas SET items = $2::jsonb, estado = $3, resultado = COALESCE($4::jsonb, resultado),
       aplicada_en = COALESCE($5::timestamptz, aplicada_en), aplicada_por = COALESCE($6, aplicada_por), deshecha_en = COALESCE($7::timestamptz, deshecha_en) WHERE id = $1`,
    [id, JSON.stringify(items), estado, extra.resultado ? JSON.stringify(extra.resultado) : null, extra.aplicada_en || null, extra.aplicada_por || null, extra.deshecha_en || null]);
}

// Lee el precio actual de variantes de Shopify (id -> precio entero).
async function preciosActuales(gql, ids) {
  const mapa = {};
  for (let i = 0; i < ids.length; i += 100) {
    const r = await gql(Q_PRECIOS_VARIANTES, { ids: ids.slice(i, i + 100) });
    for (const n of (r.data?.nodes || [])) if (n?.id) mapa[n.id] = Math.round(Number(n.price) || 0);
  }
  return mapa;
}

// Cambia precios en Shopify: varias mutaciones por solicitud (una por producto). Devuelve id de variante -> null (ok) o mensaje de error.
async function escribirPreciosShopify(gql, cambios) { // cambios: [{ producto_id, variante_id, precio }]
  const porProducto = new Map();
  for (const c of cambios) { if (!RE_GID.test(c.producto_id) || !RE_GID.test(c.variante_id) || !Number.isInteger(c.precio) || c.precio < 1) throw new Error('Dato no válido para Shopify.'); (porProducto.get(c.producto_id) || porProducto.set(c.producto_id, []).get(c.producto_id)).push(c); }
  const grupos = [...porProducto.entries()]; const salida = {};
  for (let i = 0; i < grupos.length; i += LOTE_MUTACIONES) {
    const lote = grupos.slice(i, i + LOTE_MUTACIONES);
    const query = 'mutation { ' + lote.map(([pid, vs], k) => `m${k}: productVariantsBulkUpdate(productId: "${pid}", variants: [${vs.map((v) => `{id: "${v.variante_id}", price: "${v.precio}"}`).join(', ')}]) { productVariants { id price } userErrors { field message } }`).join(' ') + ' }';
    try {
      const r = await gql(query, {});
      lote.forEach(([, vs], k) => {
        const c = r.data?.[`m${k}`]; const err = c?.userErrors?.[0]?.message;
        for (const v of vs) salida[v.variante_id] = err ? txt(err, 160) : (c ? null : 'Shopify no respondió ese cambio.');
      });
    } catch (e) { for (const [, vs] of lote) for (const v of vs) salida[v.variante_id] = txt(e.message || e, 160); }
  }
  return salida;
}

const piezasAplicables = (items) => items.filter((i) => !i.error && !i.omitido);
const estaCompleto = (it) => (!it.bsale.cambia || it.bsale.estado === 'aplicado') && it.shopify.every((p) => p.variantes.every((v) => v.estado === 'aplicado'));

export async function aplicarPropuesta(sql, id, sesion, deps) {
  if (sesion.rol !== 'admin') return { codigo: 403, error: 'Solo los administradores pueden aplicar cambios de precio.' };
  const { bsale, shopifyGql } = deps || {};
  if (!bsale || !shopifyGql) return { codigo: 200, error: 'Falta la conexión con Bsale o Shopify en el servidor.' };
  await asegurarTablaPrecios(sql); id = txt(id, 64);
  const f = await leerPropuesta(sql, id);
  if (!f) return { codigo: 404, error: 'No encontré esa propuesta.' };
  if (f.estado === 'pendiente' && Date.now() - new Date(f.creado_en).getTime() > VIGENCIA_MIN * 60000) {
    await sql.query(`UPDATE asistente_precios_propuestas SET estado = 'vencida' WHERE id = $1 AND estado = 'pendiente'`, [id]);
    return { codigo: 409, error: `La propuesta venció (más de ${VIGENCIA_MIN} minutos). Pídele al asistente que la prepare de nuevo para usar los precios de hoy.` };
  }
  const tomada = await reclamar(sql, id, ['pendiente', 'parcial', 'fallida']);
  if (!tomada) return { codigo: 409, error: f.estado === 'aplicando' ? 'Esta propuesta se está aplicando en este momento.' : `Esta propuesta ya está «${f.estado}».` };
  const items = tomada.items; const gql = await shopifyGql(); const limite = Date.now() + PLAZO_APLICAR_MS;
  let cortado = false;
  try {
    for (const it of piezasAplicables(items)) {
      if (Date.now() > limite) { cortado = true; break; }
      if (estaCompleto(it)) continue;
      // 1) Bsale
      if (it.bsale.cambia && it.bsale.estado !== 'aplicado') {
        try {
          const ruta = `/price_lists/${it.bsale.lista_id}/details/${it.bsale.detalle_id}.json`;
          const actual = valorBruto(await bsale('GET', ruta));
          if (actual != null && Math.abs(actual - it.bsale.bruto_nuevo) <= TOLERANCIA && Math.abs(actual - it.bsale.bruto_antes) > TOLERANCIA) {
            it.bsale.estado = 'aplicado'; it.bsale.bruto_final = actual; it.bsale.nota = 'Ya tenía ese precio (un intento anterior alcanzó a escribirlo).'; delete it.bsale.error;
          } else if (actual == null || Math.abs(actual - it.bsale.bruto_antes) > TOLERANCIA) {
            it.bsale.estado = 'omitido'; it.bsale.error = `El precio en Bsale cambió desde la propuesta (ahora ${pesos(actual)}). No se tocó nada de este SKU: pide una propuesta nueva.`; it.omitido = true; continue;
          } else {
            const r = await bsale('PUT', ruta, { variantValue: it.bsale.neto_nuevo, id: it.bsale.detalle_id });
            const final = valorBruto(r);
            if (final == null || Math.abs(final - it.bsale.bruto_nuevo) > TOLERANCIA) {
              try { await bsale('PUT', ruta, { variantValue: it.bsale.neto_antes, id: it.bsale.detalle_id }); } catch { /* se informa abajo */ }
              it.bsale.estado = 'error'; it.bsale.error = `Bsale dejó ${pesos(final)} en vez de ${pesos(it.bsale.bruto_nuevo)} (redondeo); se intentó restaurar el precio anterior.`; it.omitido = true; continue;
            }
            it.bsale.estado = 'aplicado'; it.bsale.bruto_final = final; delete it.bsale.error;
          }
        } catch (e) { it.bsale.estado = 'error'; it.bsale.error = txt(e.message || e, 200); continue; }   // falla de red u otra: se puede reintentar
      }
      // 2) Shopify (solo si Bsale quedó bien o no cambiaba)
      const pendientes = it.shopify.flatMap((p) => p.variantes.filter((v) => v.estado !== 'aplicado').map((v) => ({ p, v })));
      if (pendientes.length) {
        const actuales = await preciosActuales(gql, pendientes.map((x) => x.v.id)).catch(() => null);
        const aEscribir = [];
        for (const { p, v } of pendientes) {
          const hoy = actuales ? actuales[v.id] : undefined;
          if (hoy === undefined) { v.estado = 'error'; v.error = 'No pude leer su precio actual en Shopify.'; continue; }
          if (hoy === p.precio_nuevo) { v.estado = 'aplicado'; v.nota = 'Ya tenía ese precio.'; continue; }
          if (Math.abs(hoy - v.precio_antes) > TOLERANCIA) { v.estado = 'omitido'; v.error = `Su precio cambió desde la propuesta (ahora ${pesos(hoy)}).`; continue; }
          aEscribir.push({ producto_id: p.producto_id, variante_id: v.id, precio: p.precio_nuevo, v });
        }
        if (aEscribir.length) {
          const res = await escribirPreciosShopify(gql, aEscribir);
          for (const c of aEscribir) { const e = res[c.variante_id]; if (e) { c.v.estado = 'error'; c.v.error = e; } else { c.v.estado = 'aplicado'; delete c.v.error; } }
        }
      }
      await guardar(sql, id, items, 'aplicando');
    }
  } catch (e) {
    await guardar(sql, id, items, 'parcial', { resultado: { error: txt(e.message || e, 200) } });
    return { codigo: 200, error: 'Se cortó a mitad: ' + txt(e.message || e, 160) + ' Revisa la tabla y reintenta los pendientes.', propuesta: await leerPropuesta(sql, id) };
  }
  const tot = { aplicados: 0, pendientes: 0 };
  for (const it of piezasAplicables(items)) {
    if (it.bsale.cambia) it.bsale.estado === 'aplicado' ? tot.aplicados++ : tot.pendientes++;
    for (const p of it.shopify) for (const v of p.variantes) v.estado === 'aplicado' ? tot.aplicados++ : tot.pendientes++;
  }
  const hayAplicado = tot.aplicados > 0 || items.some((i) => i.shopify?.some((p) => p.variantes.some((v) => v.estado === 'aplicado')));
  const estado = !tot.pendientes && !items.some((i) => i.omitido) ? 'aplicada' : (hayAplicado ? 'parcial' : 'fallida');
  await guardar(sql, id, items, estado, { aplicada_en: new Date().toISOString(), aplicada_por: String(sesion.nombre || sesion.email || sesion.uid), resultado: { ...tot, cortado } });
  return { ok: true, propuesta: await leerPropuesta(sql, id), cortado };
}

// ── Deshacer ─────────────────────────────────────────────────────────
export async function deshacerPropuesta(sql, id, sesion, deps) {
  if (sesion.rol !== 'admin') return { codigo: 403, error: 'Solo los administradores pueden deshacer cambios de precio.' };
  const { bsale, shopifyGql } = deps || {};
  if (!bsale || !shopifyGql) return { codigo: 200, error: 'Falta la conexión con Bsale o Shopify en el servidor.' };
  await asegurarTablaPrecios(sql); id = txt(id, 64);
  const f = await leerPropuesta(sql, id);
  if (!f) return { codigo: 404, error: 'No encontré esa propuesta.' };
  const tomada = await reclamar(sql, id, ['aplicada', 'parcial', 'fallida', 'deshecha_parcial']);
  if (!tomada) return { codigo: 409, error: `Esta propuesta está «${f.estado}»: no hay nada que deshacer.` };
  const items = tomada.items; const gql = await shopifyGql(); const limite = Date.now() + PLAZO_APLICAR_MS; let sinTocar = 0;
  try {
    for (const it of items.filter((i) => !i.error)) {
      if (Date.now() > limite) { sinTocar++; continue; }
      if (it.bsale.estado === 'aplicado') {
        const actual = valorBruto(await bsale('GET', `/price_lists/${it.bsale.lista_id}/details/${it.bsale.detalle_id}.json`));
        if (actual != null && Math.abs(actual - it.bsale.bruto_nuevo) <= TOLERANCIA) {
          const r = await bsale('PUT', `/price_lists/${it.bsale.lista_id}/details/${it.bsale.detalle_id}.json`, { variantValue: it.bsale.neto_antes, id: it.bsale.detalle_id });
          it.bsale.estado = Math.abs((valorBruto(r) ?? -9) - it.bsale.bruto_antes) <= TOLERANCIA ? 'revertido' : 'error_revertir'; if (it.bsale.estado === 'error_revertir') it.bsale.error = 'Bsale no dejó el precio anterior al deshacer.';
        } else { it.bsale.estado = 'cambio_posterior'; it.bsale.error = `Bsale ya tiene otro precio (${pesos(actual)}): no se tocó.`; }
      }
      const aplicadas = it.shopify.flatMap((p) => p.variantes.filter((v) => v.estado === 'aplicado').map((v) => ({ p, v })));
      if (aplicadas.length) {
        const actuales = await preciosActuales(gql, aplicadas.map((x) => x.v.id)).catch(() => ({}));
        const aEscribir = [];
        for (const { p, v } of aplicadas) {
          const hoy = actuales[v.id];
          if (hoy === p.precio_nuevo) aEscribir.push({ producto_id: p.producto_id, variante_id: v.id, precio: v.precio_antes, v });
          else { v.estado = 'cambio_posterior'; v.error = hoy === undefined ? 'No pude leer su precio.' : `Ya tiene otro precio (${pesos(hoy)}): no se tocó.`; }
        }
        if (aEscribir.length) { const res = await escribirPreciosShopify(gql, aEscribir); for (const c of aEscribir) { const e = res[c.variante_id]; if (e) { c.v.estado = 'error_revertir'; c.v.error = e; } else { c.v.estado = 'revertido'; delete c.v.error; } } }
      }
      await guardar(sql, id, items, 'aplicando');
    }
  } catch (e) {
    await guardar(sql, id, items, 'deshecha_parcial');
    return { codigo: 200, error: 'Se cortó a mitad: ' + txt(e.message || e, 160) + ' Vuelve a tocar «Deshacer» para seguir.', propuesta: await leerPropuesta(sql, id) };
  }
  // Queda algo aplicado si alguna pieza sigue «aplicada» (no alcanzó el tiempo) o falló al revertirse.
  const sigueAplicado = (e) => e === 'aplicado' || e === 'error_revertir';
  const quedaAplicado = items.some((i) => !i.error && (sigueAplicado(i.bsale.estado) || i.shopify.some((p) => p.variantes.some((v) => sigueAplicado(v.estado)))));
  await guardar(sql, id, items, quedaAplicado || sinTocar ? 'deshecha_parcial' : 'deshecha', { deshecha_en: new Date().toISOString() });
  return { ok: true, propuesta: await leerPropuesta(sql, id) };
}
