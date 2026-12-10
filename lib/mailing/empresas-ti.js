// /lib/mailing/empresas-ti.js
// Lista «Empresas TI y revendedores»: clientes de Bsale que son del rubro informático/tecnológico (por nombre de la empresa, giro de Bsale o dominio del correo) o que compran
// repuestos todo el año (técnicos y tiendas, misma señal que usa IndexScale para NO ofrecerles un sitio web) y que además nos han comprado varias veces.
// Es la otra cara de IndexScale: allá se descartan; aquí se trabajan como socios (precios por volumen, repuestos, derivación de servicios).

// Quien compra repuestos todo el año y NO es del rubro TI se separa en dos:
//  - técnico / revendedor (persona o negocio con correo personal): sigue en «Empresas TI y revendedores»;
//  - comprador corporativo (empresa constituida —SpA, Ltda., S.A., corporación, municipalidad…— con correo de dominio propio, típicamente su área de TI interna):
//    va a «Compradores corporativos de repuestos», que se trabaja con otra estrategia (convenios, compras recurrentes), no como socio técnico.
import { rubroTecnologico, perfilRepuestos, esDominioPersonal } from '../indexscale-plan.js';

export const LISTA_EMPRESAS_TI = 'Empresas TI y revendedores';
export const ETIQUETA_EMPRESA_TI = 'empresa-ti';
export const LISTA_CORPORATIVOS = 'Compradores corporativos de repuestos';
export const ETIQUETA_CORPORATIVO = 'comprador-corporativo';
const FORMA_SOCIETARIA = /(\bspa\b|\bs\.?\s?a\.?(\s|$)|\bltda\b|\blimitada\b|\be\.?i\.?r\.?l\b|sociedad|corporaci|fundaci|municipal|compa[nñ]ia|\bcia\b|\binc\b)/i;
export const esCorporativo = ({ empresa, email }) => {
  const dom = String(email || '').split('@')[1] || '';
  return !!dom && !esDominioPersonal(dom) && FORMA_SOCIETARIA.test(String(empresa || ''));
};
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
    const empresa = r.empresa || r.company_name;
    const motivo = rubro.nivel === 'fuerte' ? 'rubro' : perfil.tecnico ? (esCorporativo({ empresa, email: r.email }) ? 'corporativo' : 'repuestos') : null;
    if (!motivo) continue;
    const dom = String(r.email.split('@')[1] || '').toLowerCase();
    salida.push({
      contact_id: r.contact_id, email: r.email, nombre: [r.first_name, r.last_name].filter(Boolean).join(' ') || null, empresa: r.empresa || r.company_name || null, giro: r.giro || null,
      motivo, detalle: motivo === 'rubro' ? rubro.motivo : `${motivo === 'corporativo' ? 'empresa que' : ''} compra repuestos casi todo el año (${r.docs_repuestos_12m} compras en 12 meses)`.trim(),
      compras: r.compras_ventana, ultima: r.ultima, entra: r.estado === 'subscribed' && !r.suprimido && !DOMINIOS_INTERNOS.includes(dom),
    });
  }
  return salida.sort((a, b) => b.compras - a.compras);
}

// Agrega a las dos listas a quienes cumplen (idempotente). Un contacto que antes entró a «Empresas TI y revendedores» y hoy se clasifica como comprador corporativo se MUEVE a la otra
// lista (solo si lleva la etiqueta que puso este proceso: nunca toca lo que alguien agregó a mano).
async function asegurarLista(sql, nombre, descripcion) {
  const { rows: [l] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${nombre}, ${descripcion}) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  return l.id;
}
async function agregar(sql, listaId, etiqueta, items) {
  if (!items.length) return 0;
  const ids = items.map(c => c.contact_id);
  const r = await sql`INSERT INTO mk_list_members (list_id, contact_id) SELECT ${listaId}, unnest(${ids}::uuid[]) ON CONFLICT DO NOTHING RETURNING contact_id`;
  await sql`UPDATE mk_contacts SET tags = array_append(tags, ${etiqueta}), updated_at = now() WHERE id = ANY(${ids}::uuid[]) AND NOT (${etiqueta} = ANY(tags))`;
  await sql`UPDATE mk_contacts c SET attributes = c.attributes || jsonb_build_object('segmento_ti', t.motivo, 'compras_24m', t.n)
            FROM unnest(${ids}::uuid[], ${items.map(c => c.motivo)}::text[], ${items.map(c => c.compras)}::int[]) AS t(id, motivo, n) WHERE c.id = t.id`;
  return r.rows.length;
}

export async function sincronizarEmpresasTi(sql, opciones = {}) {
  const listaTi = await asegurarLista(sql, LISTA_EMPRESAS_TI, 'Clientes de rubro informático/tecnológico o técnicos y revendedores que compran repuestos todo el año, con 2 o más compras en 24 meses. Se trabajan como socios (volumen, repuestos, derivación de servicios), no con ofertas masivas.');
  const listaCorp = await asegurarLista(sql, LISTA_CORPORATIVOS, 'Empresas (SpA, Ltda., S.A., corporaciones…) con correo propio que compran repuestos casi todo el año, con 2 o más compras en 24 meses: suelen ser su área de TI interna. Se trabajan con convenios y compras recurrentes.');
  const cand = await candidatosEmpresasTi(sql, opciones);
  const entran = cand.filter(c => c.entra);
  const ti = entran.filter(c => c.motivo !== 'corporativo');
  const corp = entran.filter(c => c.motivo === 'corporativo');
  const agregados = await agregar(sql, listaTi, ETIQUETA_EMPRESA_TI, ti);
  const agregadosCorp = await agregar(sql, listaCorp, ETIQUETA_CORPORATIVO, corp);
  // Mover: los corporativos que habían entrado a la lista TI salen de ella.
  let movidos = 0;
  if (corp.length) {
    const ids = corp.map(c => c.contact_id);
    const r = await sql`DELETE FROM mk_list_members m WHERE m.list_id = ${listaTi} AND m.contact_id = ANY(${ids}::uuid[])
        AND m.contact_id IN (SELECT id FROM mk_contacts WHERE ${ETIQUETA_EMPRESA_TI} = ANY(tags)) RETURNING m.contact_id`;
    movidos = r.rows.length;
    if (movidos) await sql`UPDATE mk_contacts SET tags = array_remove(tags, ${ETIQUETA_EMPRESA_TI}), updated_at = now() WHERE id = ANY(${r.rows.map(x => x.contact_id)}::uuid[])`;
  }
  const total = async id => (await sql`SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = ${id}`).rows[0].n;
  return {
    lista_id: listaTi, lista_corporativos_id: listaCorp, candidatos: cand.length, agregados, agregados_corporativos: agregadosCorp, movidos_a_corporativos: movidos,
    no_entran: cand.length - entran.length, total_lista: await total(listaTi), total_corporativos: await total(listaCorp),
    por_motivo: { rubro: ti.filter(c => c.motivo === 'rubro').length, repuestos: ti.filter(c => c.motivo === 'repuestos').length, corporativo: corp.length },
    muestra: entran.slice(0, 60).map(({ contact_id, ...resto }) => resto),
  };
}
