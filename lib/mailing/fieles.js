// /lib/mailing/fieles.js
// «Clientes fieles»: personas que hicieron al menos un CLIC VÁLIDO en alguna campaña. Se agregan solas a la lista «Clientes fieles» (y se etiquetan «cliente-fiel»)
// para trabajarlas aparte, con contenido y no solo ofertas.
//
// Clic válido = clic de una persona y no de un escáner de seguridad. Los escáneres (de las empresas y de los proveedores de correo) abren todos los enlaces segundos después de
// entregar el correo, así que NO cuenta el clic si:
//  - fue en los primeros 15 s tras la entrega,
//  - abrió 3 o más enlaces distintos en menos de 20 s, o 4 o más enlaces distintos del correo (cualquier lapso: un lector no abre casi todo el correo; son escáneres lentos), o el navegador es un programa (python, curl, bot, scanner, crawler, headless),
//  - el correo es de un dominio donde casi todos clican (≥ 50 % de al menos 20 entregados: el filtro de esa empresa u organización).
// Además debe haber clicado algún enlace del contenido, y quien tocó el enlace de «cancelar suscripción» no entra (estaba considerando irse).
// Es una estimación prudente: puede dejar fuera a alguna persona muy rápida, pero casi no deja pasar escáneres.

export const LISTA_FIELES = 'Clientes fieles';
export const ETIQUETA_FIEL = 'cliente-fiel';
const LISTA_INTERNA = 'Pruebas internas';
const DOMINIOS_INTERNOS = ['indexstore.cl', 'indexpro.cl'];
const DIAS_REVISION = 30;

// Clics válidos de una o varias campañas (por conjunto, para que el panel y los botones no consulten campaña por campaña).
// Cada fila es un envío con un clic de persona; `clic_baja` marca a quien alguna vez tocó «cancelar suscripción» en cualquier campaña (es una persona real, pero no entra a «Clientes fieles»).
export async function sendsValidos(sql, campanaIds, { conBajas = false } = {}) {
  const ids = [...new Set(campanaIds)];
  if (!ids.length) return [];
  const { rows } = await sql`
    WITH dominios_escaner AS (
      SELECT campaign_id, lower(split_part(email::text, '@', 2)) AS d FROM mk_sends WHERE campaign_id = ANY(${ids}::uuid[]) AND delivered_at IS NOT NULL
       GROUP BY 1, 2 HAVING count(*) >= 20 AND count(first_click_at)::float / count(*) >= 0.5
    ), automaticos AS (
      SELECT e.send_id FROM mk_events e JOIN mk_sends s ON s.id = e.send_id WHERE s.campaign_id = ANY(${ids}::uuid[]) AND e.type = 'click'
       GROUP BY e.send_id
      HAVING (count(DISTINCT e.url) >= 3 AND max(e.occurred_at) - min(e.occurred_at) <= interval '20 seconds') OR count(DISTINCT e.url) FILTER (WHERE e.url !~ '/u/') >= 4 OR bool_or(COALESCE(e.user_agent, '') ~* '(python|curl|bot|scanner|crawler|headless)')
    ), internos AS (
      SELECT m.contact_id FROM mk_list_members m JOIN mk_lists l ON l.id = m.list_id WHERE l.name = ${LISTA_INTERNA}
    )
    SELECT s.id AS send_id, s.campaign_id, s.contact_id, s.email::text AS email, c.first_name, c.last_name, c.company_name, c.status::text AS estado, s.first_click_at,
           (SELECT array_agg(DISTINCT e.url) FROM mk_events e WHERE e.send_id = s.id AND e.type = 'click' AND e.url IS NOT NULL) AS enlaces,
           (SELECT count(DISTINCT e.url) FROM mk_events e WHERE e.send_id = s.id AND e.type = 'click' AND e.url !~ '/u/')::int AS n_enlaces,
           (SELECT EXTRACT(EPOCH FROM max(e.occurred_at) - min(e.occurred_at)) FROM mk_events e WHERE e.send_id = s.id AND e.type = 'click')::int AS span_seg,
           EXISTS (SELECT 1 FROM mk_suppressions x WHERE x.email = s.email) AS suprimido,
           (lower(split_part(s.email::text, '@', 2)) = ANY(${DOMINIOS_INTERNOS}::text[]) OR s.contact_id IN (SELECT contact_id FROM internos)) AS interno,
           EXISTS (SELECT 1 FROM mk_list_members m JOIN mk_lists l ON l.id = m.list_id WHERE l.name = ${LISTA_FIELES} AND m.contact_id = s.contact_id) AS en_lista,
           EXISTS (SELECT 1 FROM mk_events e2 JOIN mk_sends s2 ON s2.id = e2.send_id WHERE s2.contact_id = s.contact_id AND e2.type = 'click' AND e2.url ~ '/u/') AS clic_baja
      FROM mk_sends s JOIN mk_contacts c ON c.id = s.contact_id
     WHERE s.campaign_id = ANY(${ids}::uuid[]) AND s.first_click_at IS NOT NULL
       AND NOT (s.delivered_at IS NOT NULL AND s.first_click_at - s.delivered_at <= interval '15 seconds')
       AND s.id NOT IN (SELECT send_id FROM automaticos)
       AND EXISTS (SELECT 1 FROM mk_events e WHERE e.send_id = s.id AND e.type = 'click' AND e.url !~ '/u/')
       AND NOT EXISTS (SELECT 1 FROM dominios_escaner d WHERE d.campaign_id = s.campaign_id AND d.d = lower(split_part(s.email::text, '@', 2)))
     ORDER BY s.first_click_at`;
  return conBajas ? rows : rows.filter(f => !f.clic_baja);
}

// Clics válidos de una campaña, con los datos para mostrarlos y para decidir si se pueden agregar a la lista.
export const clicsValidos = (sql, campanaId, opciones) => sendsValidos(sql, [campanaId], opciones);

const puedeEntrar = f => f.estado === 'subscribed' && !f.suprimido && !f.interno;

// Agrega a «Clientes fieles» a quienes hicieron un clic válido: en una campaña, o en todas las enviadas en los últimos 30 días. Es idempotente.
export async function sincronizarFieles(sql, { campanaId = null } = {}) {
  const { rows: [lista] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${LISTA_FIELES}, ${'Personas con al menos un clic válido en un correo (no escáneres). Se agregan solas después de cada campaña.'})
    ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  const campanas = campanaId ? [{ id: campanaId }]
    : (await sql`SELECT id FROM mk_campaigns WHERE status IN ('sent', 'sending', 'paused') AND COALESCE(started_at, created_at) > now() - ${DIAS_REVISION + ' days'}::interval ORDER BY created_at`).rows;
  let candidatos = 0; let excluidos = 0; const ids = new Set();
  for (const c of campanas) {
    for (const f of await clicsValidos(sql, c.id)) {
      candidatos++;
      if (puedeEntrar(f)) ids.add(f.contact_id); else excluidos++;
    }
  }
  const contactos = [...ids];
  let agregados = 0;
  if (contactos.length) {
    const r = await sql`INSERT INTO mk_list_members (list_id, contact_id) SELECT ${lista.id}, unnest(${contactos}::uuid[]) ON CONFLICT DO NOTHING RETURNING contact_id`;
    agregados = r.rows.length;
    await sql`UPDATE mk_contacts SET tags = array_append(tags, ${ETIQUETA_FIEL}), updated_at = now() WHERE id = ANY(${contactos}::uuid[]) AND NOT (${ETIQUETA_FIEL} = ANY(tags))`;
  }
  // Depuración: quien entró solo (lleva la etiqueta) y ya no es un clic válido en NINGUNA campaña enviada (por ejemplo, porque se afinó la detección de escáneres)
  // o tocó «cancelar suscripción» en cualquier correo, ya no es un cliente fiel. Lo que alguien agregó a mano a la lista (sin la etiqueta) no se toca.
  const { rows: enviadas } = await sql`SELECT id FROM mk_campaigns WHERE status IN ('sent', 'sending', 'paused')`;
  const vigentes = [...new Set((await sendsValidos(sql, enviadas.map(c => c.id))).map(f => f.contact_id))];
  const salen = await sql`DELETE FROM mk_list_members m WHERE m.list_id = ${lista.id}
      AND m.contact_id IN (SELECT id FROM mk_contacts WHERE ${ETIQUETA_FIEL} = ANY(tags))
      AND NOT (m.contact_id = ANY(${vigentes}::uuid[])) RETURNING m.contact_id`;
  const quitados = salen.rows.map(r => r.contact_id);
  if (quitados.length) await sql`UPDATE mk_contacts SET tags = array_remove(tags, ${ETIQUETA_FIEL}), updated_at = now() WHERE id = ANY(${quitados}::uuid[])`;
  const { rows: [t] } = await sql`SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = ${lista.id}`;
  return { lista_id: lista.id, campanas: campanas.length, clics_validos: candidatos, personas: contactos.length, agregados, quitados: quitados.length, excluidos, total_lista: t.n };
}
