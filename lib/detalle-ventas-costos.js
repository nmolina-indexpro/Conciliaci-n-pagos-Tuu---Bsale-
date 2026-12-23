// /lib/detalle-ventas-costos.js
// Costos que le faltan al Detalle de ventas. Antes, un producto sin costo se volvía a preguntar recién a los 30 días; ahora se insiste pronto y, si la variante del
// catálogo no tiene costo (producto nuevo que aún no está en el catálogo, o un código repetido que apunta a una variante antigua), se busca en Bsale por su código.
// Las líneas sin código ("SIN-CODIGO: ...") no se preguntan: no pueden tener costo.

// SKU vendidos cuyo costo hay que (volver a) pedir: nunca leído, leído hace más de 30 días, o sin costo y leído hace más de `reintentoHoras`.
// `donde` es un filtro propio del servidor sobre ventas_detalle (nunca texto del usuario), con sus `params`. Primero los vendidos más recientemente.
export async function skusSinCosto(sql, { donde, params = [], reintentoHoras = 1, limite = null }) {
  const p = [...params, reintentoHoras];
  const { rows } = await sql.query(
    `SELECT s.sku, c.variante_id FROM (SELECT sku, max(fecha) AS ultima FROM ventas_detalle WHERE ${donde} AND sku NOT LIKE 'SIN-CODIGO:%' GROUP BY sku) s
       LEFT JOIN comparativo_catalogo c ON c.sku = s.sku LEFT JOIN comparativo_costos k ON k.sku = s.sku
      WHERE k.sku IS NULL OR k.leido_en < now() - interval '30 days' OR (k.sin_costo AND k.leido_en < now() - ($${p.length}::int * interval '1 hour'))
      ORDER BY s.ultima DESC, s.sku${limite ? ' LIMIT ' + Number(limite) : ''}`, p);
  return rows;
}

// Respuesta de variants/{id}/costs.json -> { promedio, historial, sin }
export function leerCosto(d) {
  const h = d ? (Array.isArray(d.history) ? d.history : (d.history && d.history.items) || []) : [];
  const historial = h.map((x) => ({ f: x.admissionDate ? new Date(x.admissionDate * 1000).toISOString().slice(0, 10) : null, c: Number(x.cost) || 0 })).filter((x) => x.f && x.c > 0);
  const promedio = d ? Number(d.averageCost) || null : null;
  return { promedio, historial, sin: !promedio && !historial.length };
}

const idProducto = (v) => Number(v && v.product && (v.product.id ?? String(v.product.href || '').split('/').pop().replace('.json', ''))) || null;

// Deja el producto en el catálogo compartido (con eso además deja de salir "Sin tipo").
async function catalogar(sql, sku, v) {
  const producto = idProducto(v);
  if (!producto) return;
  await sql.query(`INSERT INTO comparativo_catalogo (sku, producto_id, variante_id) VALUES ($1, $2, $3)
    ON CONFLICT (sku) DO UPDATE SET producto_id = EXCLUDED.producto_id, variante_id = EXCLUDED.variante_id`, [sku, producto, Number(v.id)]);
  const p = v.product || {};
  if (p.name) await sql.query(`INSERT INTO comparativo_productos (id, nombre, tipo_id, es_servicio) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
    [producto, p.name, Number((p.product_type && p.product_type.id) ?? p.productTypeId) || null, p.classification === 1]);
}

// Busca un SKU por su código (variantes activas primero, después las dadas de baja) y guarda el costo de la primera que lo tenga. pedir(ruta) -> JSON, o null si no existe.
export async function buscarCostoPorCodigo(sql, sku, pedir) {
  let primera = null;
  for (const estado of ['', '&state=1']) {
    const d = await pedir(`variants.json?code=${encodeURIComponent(sku)}&expand=[product]&limit=10${estado}`);
    const variantes = ((d && d.items) || []).filter((v) => v && v.id != null && String(v.code || '').trim().toUpperCase() === sku);
    for (const v of variantes) {
      primera = primera || v;
      const c = leerCosto(await pedir(`variants/${v.id}/costs.json`));
      if (c.sin) continue;
      await sql.query(`INSERT INTO comparativo_costos (sku, variante_id, promedio, historial, sin_costo, leido_en) VALUES ($1, $2, $3, $4::jsonb, false, now())
        ON CONFLICT (sku) DO UPDATE SET variante_id = EXCLUDED.variante_id, promedio = EXCLUDED.promedio, historial = EXCLUDED.historial, sin_costo = false, leido_en = now()`,
        [sku, Number(v.id), c.promedio, JSON.stringify(c.historial)]);
      await catalogar(sql, sku, v);
      return true;
    }
  }
  if (primera) await catalogar(sql, sku, primera);
  return false;
}

// Lee los costos pendientes. Primero por la variante del catálogo (leerCostos, de a 6); a los que siguen sin costo los busca por código mientras quede tiempo.
// Devuelve lo que informa leerCostos ({ completo, pendientes }): la búsqueda por código es un refuerzo y no atrasa el "completo".
export async function completarCostos(sql, pendientes, ctx, { leerCostos, pedir }) {
  if (!pendientes.length) return { completo: true, pendientes: 0 };
  const r = await leerCostos(sql, pendientes, ctx);
  const leidos = pendientes.slice(0, pendientes.length - r.pendientes).map((p) => p.sku);
  if (!leidos.length) return r;
  const { rows } = await sql.query('SELECT sku FROM comparativo_costos WHERE sku = ANY($1::text[]) AND sin_costo', [leidos]);
  const sin = new Set(rows.map((x) => x.sku));
  const sinBuscar = [];
  for (const sku of leidos) {
    if (!sin.has(sku)) continue;
    if (ctx.restante() <= 5000) { sinBuscar.push(sku); continue; }
    try { await buscarCostoPorCodigo(sql, sku, pedir); }
    catch (e) { console.warn('[costos] ' + sku + ':', e.message); }
  }
  // Los que no se alcanzaron a buscar por código no quedan como recién revisados: se intentan de nuevo en la próxima vuelta, no en un día.
  if (sinBuscar.length) await sql.query("UPDATE comparativo_costos SET leido_en = now() - interval '2 days' WHERE sku = ANY($1::text[]) AND sin_costo", [sinBuscar]);
  return r;
}
