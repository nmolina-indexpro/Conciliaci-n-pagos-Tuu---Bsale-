// /lib/postventa-logistica.js
// Logística inversa, fase 1: etapa de la devolución, resultado de la revisión en tienda, causa de la resolución (obligatoria al cerrar) e informe por causa y producto.
// Los ESTADOS del ticket no cambian (abierto, designado, por_transferir, cerrado, abandonado): la etapa solo dice dónde está el producto.

const opciones = (pares) => pares.map(([clave, etiqueta]) => ({ clave, etiqueta }));

export const ETAPAS = opciones([['solicitada', 'Solicitada'], ['aprobada', 'Aprobada (con instrucciones)'], ['en_camino', 'En camino'], ['recibida', 'Recibida'], ['en_revision', 'En revisión'], ['resuelta', 'Resuelta']]);
// Mismas categorías del campo "Resumen Resolución" de Zoho Desk, para que el histórico y lo nuevo se puedan sumar.
export const CAUSAS = opciones([
  ['falla_garantia', 'Falla del producto (garantía)'], ['falla_llegada', 'Llegó defectuoso'], ['modelo_cliente', 'El cliente eligió mal el modelo'], ['modelo_vendedor', 'Se envió un modelo equivocado'],
  ['incompatible_garantia', 'Producto correcto, pero no es compatible'], ['computador', 'El problema es del computador'], ['retracto', 'Retracto o anulación'], ['consulta', 'Consulta de uso o técnica'],
  ['retraso', 'Retraso de envío'], ['no_recibido', 'Producto no recibido'], ['documento', 'Cambio de boleta o factura'], ['cobro', 'Error de cobro'], ['spam', 'Spam o no corresponde'], ['otra', 'Otra'],
]);
export const SOLUCIONES = opciones([['cambio', 'Cambio de producto'], ['reparacion', 'Reparación'], ['reembolso', 'Reembolso'], ['rechazada', 'Rechazada'], ['sin_devolucion', 'Sin devolución (orientación)']]);
export const SELLOS = opciones([['intacto', 'Intacto'], ['roto', 'Roto o alterado'], ['sin_sello', 'No aplica']]);
export const ESTADOS_PRODUCTO = opciones([['sin_uso', 'Sin uso'], ['con_uso', 'Con marcas de uso o instalación'], ['danado', 'Dañado']]);
export const EMBALAJES = opciones([['completo', 'Completo'], ['incompleto', 'Incompleto o dañado']]);

export const CAMPOS_LOGISTICA = [['etapa', ETAPAS, 'Etapa'], ['causa', CAUSAS, 'Causa'], ['solucion', SOLUCIONES, 'Solución'], ['revision_sello', SELLOS, 'Sello'], ['revision_estado', ESTADOS_PRODUCTO, 'Estado del producto'], ['revision_embalaje', EMBALAJES, 'Embalaje']];

export const claveValida = (lista, v) => (lista.some((o) => o.clave === v) ? v : null);
export const etiquetaDe = (lista, clave) => lista.find((o) => o.clave === clave)?.etiqueta || null;

const plano = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
// El orden importa: "Falla del Producto (Garantía)" antes que "Falla del Producto".
const PREFIJOS_ZOHO = [['falla del producto (garantia)', 'falla_garantia'], ['falla del producto', 'falla_llegada'], ['incompatibilidad (cliente)', 'modelo_cliente'], ['incompatibilidad (vendedor)', 'modelo_vendedor'],
  ['incompatibilidad del producto (garantia)', 'incompatible_garantia'], ['el problema es del computador', 'computador'], ['anulacion o retracto', 'retracto'], ['consulta de uso', 'consulta'], ['retraso de envio', 'retraso'],
  ['producto no recibido', 'no_recibido'], ['cambio documento', 'documento'], ['error financiero', 'cobro'], ['spam', 'spam']];
// Causa de un ticket copiado de Zoho, a partir de su texto "Resumen de resolución".
export function causaDesdeResumen(texto) {
  const t = plano(texto);
  return t ? PREFIJOS_ZOHO.find(([p]) => t.startsWith(p))?.[1] || null : null;
}
export const causaDe = (pv) => (pv ? pv.causa || causaDesdeResumen(pv.resumen_resolucion) : null);

export async function asegurarColumnasLogistica(sql) {
  for (const c of ['etapa', 'causa', 'solucion', 'sku', 'revision_sello', 'revision_estado', 'revision_embalaje', 'revision_notas', 'revision_por']) {
    await sql.query(`ALTER TABLE tk_postventa ADD COLUMN IF NOT EXISTS ${c} TEXT`);
  }
  await sql.query('ALTER TABLE tk_postventa ADD COLUMN IF NOT EXISTS revision_en TIMESTAMPTZ');
  // Avance de la página pública «Mi devolución» (lib/devolucion-publica.js).
  await sql.query(`CREATE TABLE IF NOT EXISTS tk_devolucion_avance (
    id TEXT PRIMARY KEY, pedido TEXT NOT NULL, email TEXT, telefono TEXT, verificado BOOLEAN NOT NULL DEFAULT false, datos JSONB, paso INTEGER NOT NULL DEFAULT 1,
    motivo TEXT, opcion TEXT, ticket_numero INTEGER, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
}

// ---------------- Informe ----------------
const TZ = 'America/Santiago';
const mediana = (l) => { if (!l.length) return null; const s = [...l].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dias = (n) => (n == null ? null : Math.round(n * 10) / 10);

// Tickets de postventa CREADOS en el rango, agrupados por causa, tipo de producto y SKU. El spam no cuenta.
export async function informePostventa(sql, { desde, hasta }) {
  const { rows } = await sql.query(
    `SELECT t.estado, t.creado_en, t.cerrado_en, p.causa, p.resumen_resolucion, p.solucion, p.tipo_producto, p.sku, p.nota_credito_numero
     FROM tickets t JOIN tk_postventa p ON p.ticket_id = t.id
     WHERE t.tipo = 'postventa' AND t.creado_en >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND t.creado_en < (($2::date + 1))::timestamp AT TIME ZONE '${TZ}'`, [desde, hasta]);
  const filas = rows.map((r) => ({ ...r, causaFinal: causaDe(r) })).filter((r) => r.causaFinal !== 'spam');
  const agrupar = (clave) => {
    const g = new Map();
    for (const f of filas) { const k = clave(f); if (k == null) continue; (g.get(k) || g.set(k, []).get(k)).push(f); }
    return [...g].sort((a, b) => b[1].length - a[1].length);
  };
  const resumen = (l) => ({
    casos: l.length, conNotaCredito: l.filter((f) => f.nota_credito_numero).length,
    diasCierre: dias(mediana(l.filter((f) => f.estado === 'cerrado' && f.cerrado_en).map((f) => (new Date(f.cerrado_en) - new Date(f.creado_en)) / 86400000))),
  });
  const principal = (l) => {
    const c = new Map(); for (const f of l) if (f.causaFinal) c.set(f.causaFinal, (c.get(f.causaFinal) || 0) + 1);
    const top = [...c].sort((a, b) => b[1] - a[1])[0];
    return top ? { causaPrincipal: etiquetaDe(CAUSAS, top[0]), casosCausa: top[1] } : { causaPrincipal: null, casosCausa: 0 };
  };
  // Quienes entraron a «Mi devolución» y no enviaron la solicitud (un caso por pedido: el avance más lejano y reciente).
  const { rows: sinTerminar } = await sql.query(
    `SELECT * FROM (SELECT DISTINCT ON (a.pedido) a.pedido, a.email, a.telefono, a.verificado, a.paso, a.motivo, a.actualizado_en FROM tk_devolucion_avance a
       WHERE a.ticket_numero IS NULL AND a.creado_en >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND a.creado_en < (($2::date + 1))::timestamp AT TIME ZONE '${TZ}'
         AND NOT EXISTS (SELECT 1 FROM tk_devolucion_avance e WHERE e.pedido = a.pedido AND e.ticket_numero IS NOT NULL)
       ORDER BY a.pedido, a.paso DESC, a.actualizado_en DESC) x ORDER BY actualizado_en DESC LIMIT 50`, [desde, hasta]);
  const clasificados = filas.filter((f) => f.causaFinal).length;
  return {
    sinTerminar, desde, hasta, total: filas.length, clasificados, sinClasificar: filas.length - clasificados, spam: rows.length - filas.length,
    porCausa: agrupar((f) => f.causaFinal).map(([k, l]) => ({ causa: k, etiqueta: etiquetaDe(CAUSAS, k), ...resumen(l) })),
    porTipo: agrupar((f) => f.tipo_producto || '').map(([k, l]) => ({ tipo: k || null, ...resumen(l), ...principal(l) })),
    porSku: agrupar((f) => f.sku || null).slice(0, 25).map(([k, l]) => ({ sku: k, ...resumen(l), ...principal(l) })),
    porSolucion: agrupar((f) => f.solucion || null).map(([k, l]) => ({ solucion: k, etiqueta: etiquetaDe(SOLUCIONES, k), casos: l.length })),
  };
}
