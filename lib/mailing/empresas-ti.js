// /lib/mailing/empresas-ti.js
// Lista «Empresas TI y revendedores»: clientes de Bsale que son del rubro informático/tecnológico (por nombre de la empresa, giro de Bsale o dominio del correo) o que compran
// repuestos todo el año (técnicos y tiendas, misma señal que usa IndexScale para NO ofrecerles un sitio web) y que además nos han comprado varias veces.
// Es la otra cara de IndexScale: allá se descartan; aquí se trabajan como socios (precios por volumen, repuestos, derivación de servicios).

import { rubroTecnologico, perfilRepuestos } from '../indexscale-plan.js';

export const LISTA_EMPRESAS_TI = 'Empresas TI y revendedores';
export const ETIQUETA_EMPRESA_TI = 'empresa-ti';
export const MIN_COMPRAS = 2;
export const MESES_VENTANA = 24;
const DOMINIOS_INTERNOS = ['indexstore.cl', 'indexpro.cl'];

// Ventas reales por cliente: sin notas de venta, pedidos, cotizaciones ni notas de crédito (los documentos sin tipo, de antes del cambio, cuentan).
export async function candidatosEmpresasTi(sql, { minCompras = MIN_COMPRAS, meses = MESES_VENTANA } = {}) {
  const { rows } = await sql`
    WITH compras AS (
      SELECT cliente_id,
             count(*) FILTER (WHERE fecha >= (now() AT TIME ZONE 'America/Santiago')::date - ${meses * 30}::int)::int AS compras_ventana,
             count(*)::int AS compras_total,
             max(fecha) AS ultima,
             COALESCE(sum(monto) FILTER (WHERE fecha >= (now() AT TIME ZONE 'America/Santiago')::date - 365), 0)::float AS monto_12m,
             COALESCE(sum(monto_pantallas + monto_cargadores + monto_baterias) FILTER (WHERE fecha >= (now() AT TIME ZONE 'America/Santiago')::date - 365), 0)::float AS repuestos_12m,
             count(*) FILTER (WHERE fecha >= (now() AT TIME ZONE 'America/Santiago')::date - 365 AND (monto_pantallas + monto_cargadores + monto_baterias) > 0)::int AS docs_repuestos_12m
        FROM analisis_compras
       WHERE COALESCE(tipo_documento, '') !~* '(nota.{0,4}venta|pedido|cotizaci|cr.dito)'
       GROUP BY cliente_id
    )
    SELECT k.cliente_id, k.compras_ventana, k.compras_total, k.ultima, k.monto_12m, k.repuestos_12m, k.docs_repuestos_12m,
           bp.empresa, bp.giro, c.id AS contact_id, c.email::text AS email, c.company_name, c.first_name, c.last_name, c.status::text AS estado,
           EXISTS (SELECT 1 FROM mk_suppressions x WHERE x.email = c.email) AS suprimido
      FROM compras k
      JOIN bsale_clientes_puntos bp ON bp.id = k.cliente_id
      JOIN mk_contacts c ON c.bsale_client_id = bp.id OR (bp.email IS NOT NULL AND bp.email <> '' AND c.email = lower(btrim(bp.email))::citext)
     WHERE k.compras_ventana >= ${minCompras}`;
  const vistos = new Set(); const salida = [];
  for (const r of rows) {
    if (vistos.has(r.contact_id)) continue;
    vistos.add(r.contact_id);
    const rubro = rubroTecnologico({ empresa: r.empresa || r.company_name, giro: r.giro, email: r.email });
    const perfil = perfilRepuestos({ docsRepuestos12m: r.docs_repuestos_12m, montoRepuestos12m: r.repuestos_12m, montoTotal12m: r.monto_12m });
    const motivo = rubro.nivel === 'fuerte' ? 'rubro' : perfil.tecnico ? 'repuestos' : null;
    if (!motivo) continue;
    const dom = String(r.email.split('@')[1] || '').toLowerCase();
    salida.push({
      contact_id: r.contact_id, email: r.email, nombre: [r.first_name, r.last_name].filter(Boolean).join(' ') || null, empresa: r.empresa || r.company_name || null, giro: r.giro || null,
      motivo, detalle: motivo === 'rubro' ? rubro.motivo : `compra repuestos casi todo el año (${r.docs_repuestos_12m} compras en 12 meses)`,
      compras: r.compras_ventana, ultima: r.ultima, entra: r.estado === 'subscribed' && !r.suprimido && !DOMINIOS_INTERNOS.includes(dom),
    });
  }
  return salida.sort((a, b) => b.compras - a.compras);
}

// Agrega a la lista a quienes cumplen (idempotente; no saca a nadie: quien ya estaba y dejó de cumplir se revisa a mano).
export async function sincronizarEmpresasTi(sql, opciones = {}) {
  const { rows: [lista] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${LISTA_EMPRESAS_TI}, ${'Clientes de rubro informático/tecnológico o que compran repuestos todo el año, con 2 o más compras en 24 meses. Se trabajan como socios (volumen, repuestos, derivación de servicios), no con ofertas masivas.'})
    ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  const cand = await candidatosEmpresasTi(sql, opciones);
  const entran = cand.filter(c => c.entra);
  let agregados = 0;
  if (entran.length) {
    const ids = entran.map(c => c.contact_id);
    const r = await sql`INSERT INTO mk_list_members (list_id, contact_id) SELECT ${lista.id}, unnest(${ids}::uuid[]) ON CONFLICT DO NOTHING RETURNING contact_id`;
    agregados = r.rows.length;
    await sql`UPDATE mk_contacts SET tags = array_append(tags, ${ETIQUETA_EMPRESA_TI}), updated_at = now() WHERE id = ANY(${ids}::uuid[]) AND NOT (${ETIQUETA_EMPRESA_TI} = ANY(tags))`;
    await sql`UPDATE mk_contacts c SET attributes = c.attributes || jsonb_build_object('segmento_ti', t.motivo, 'compras_24m', t.n)
              FROM unnest(${ids}::uuid[], ${entran.map(c => c.motivo)}::text[], ${entran.map(c => c.compras)}::int[]) AS t(id, motivo, n) WHERE c.id = t.id`;
  }
  const { rows: [t] } = await sql`SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = ${lista.id}`;
  return {
    lista_id: lista.id, candidatos: cand.length, agregados, no_entran: cand.length - entran.length, total_lista: t.n,
    por_motivo: { rubro: entran.filter(c => c.motivo === 'rubro').length, repuestos: entran.filter(c => c.motivo === 'repuestos').length },
    muestra: entran.slice(0, 40).map(({ contact_id, ...resto }) => resto),
  };
}
