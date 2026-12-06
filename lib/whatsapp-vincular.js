// /lib/whatsapp-vincular.js
// Une un cliente (por su teléfono) con su conversación de WhatsApp del ERP. Lo usa el botón "Contactar por WhatsApp" de Tickets:
// si ya hay una conversación con ese número, se abre; si no, se puede crear (contacto + conversación vacía) para dejarla vinculada en el chat.
// Crear la conversación NO envía nada: WhatsApp solo deja escribir con texto libre dentro de las 24 h desde el último mensaje del cliente.

export const ultimos9 = (v) => String(v ?? '').replace(/\D/g, '').slice(-9);

// Número en el formato con que Meta identifica a los contactos (código de país + número, solo dígitos): "+56 9 5555 5000" / "955555000" -> "56955555000".
export function waIdDeTelefono(telefono) {
  const d = String(telefono ?? '').replace(/\D/g, '');
  if (d.length === 9) return '56' + d;
  if (d.length === 8) return '569' + d;
  return d;
}

// La conversación más reciente de ese número (abierta o cerrada). Cruza por los últimos 9 dígitos, como el resto del ERP.
export async function buscarConversacionDeTelefono(sql, telefono) {
  const u9 = ultimos9(telefono);
  if (u9.length < 8) return null;
  const { rows } = await sql.query(
    `SELECT c.id, c.estado, c.cantidad_mensajes, c.cerrada_en, c.updated_at, ct.id AS contacto_id, ct.nombre, ct.whatsapp_id,
            (SELECT MAX(m.marca_tiempo) FROM whatsapp_mensajes m WHERE m.conversacion_id = c.id AND m.direccion = 'in') AS ultimo_entrante
       FROM whatsapp_conversaciones c JOIN whatsapp_contactos ct ON ct.id = c.contacto_id
      WHERE right(regexp_replace(ct.whatsapp_id, '\\D', '', 'g'), 9) = $1 AND COALESCE(ct.es_demo, false) = false
      ORDER BY COALESCE(c.updated_at, c.iniciada_en) DESC, c.id DESC LIMIT 1`, [u9]);
  const c = rows[0];
  if (!c) return null;
  const ventanaAbierta = !!c.ultimo_entrante && new Date(c.ultimo_entrante).getTime() + 24 * 3600000 > Date.now();
  return { id: c.id, estado: c.estado, mensajes: Number(c.cantidad_mensajes) || 0, ventanaAbierta, contacto: c.nombre || null };
}

// Crea el contacto (si no existía) y una conversación vacía, asignada a quien la crea. Si ya había una con ese número, devuelve esa (no duplica).
export async function crearConversacionParaTelefono(sql, { telefono, nombre = null, usuarioId = null }) {
  const waId = waIdDeTelefono(telefono);
  if (waId.length < 10) { const e = new Error('El teléfono del cliente no es válido para WhatsApp'); e.status = 400; throw e; }
  const existente = await buscarConversacionDeTelefono(sql, telefono);
  if (existente) return { ...existente, creada: false };

  const u9 = ultimos9(telefono);
  const { rows: cts } = await sql.query(`SELECT id FROM whatsapp_contactos WHERE right(regexp_replace(whatsapp_id, '\\D', '', 'g'), 9) = $1 AND COALESCE(es_demo, false) = false ORDER BY id LIMIT 1`, [u9]);
  let contactoId = cts[0]?.id;
  if (!contactoId) {
    const { rows } = await sql.query(
      `INSERT INTO whatsapp_contactos (whatsapp_id, telefono, nombre, primera_conversacion_en) VALUES ($1, $1, $2, now()) RETURNING id`, [waId, nombre || null]);
    contactoId = rows[0].id;
  } else if (nombre) {
    await sql.query(`UPDATE whatsapp_contactos SET nombre = COALESCE(NULLIF(nombre, ''), $2), updated_at = now() WHERE id = $1`, [contactoId, nombre]);
  }
  const { rows: conv } = await sql.query(
    `INSERT INTO whatsapp_conversaciones (contacto_id, iniciada_en, estado, responsable_id) VALUES ($1, now(), 'abierta', $2) RETURNING id`, [contactoId, usuarioId || null]);
  await sql.query(`UPDATE whatsapp_contactos SET total_conversaciones = total_conversaciones + 1, ultima_conversacion_en = now(), updated_at = now() WHERE id = $1`, [contactoId]);
  return { id: conv[0].id, estado: 'abierta', mensajes: 0, ventanaAbierta: false, contacto: nombre || null, creada: true };
}
