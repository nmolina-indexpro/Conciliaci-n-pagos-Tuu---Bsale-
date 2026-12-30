// /lib/tickets-correo.js
// Correo entrante -> tickets de Soporte TI. Todo correo que llega a soporteti@indexpro.cl crea un ticket (o se suma al ticket de su conversación).
// Un Google Apps Script instalado en el buzón (ver docs/tickets-correo-soporte-ti.md y docs/apps-script-soporteti.gs) revisa los correos nuevos cada minuto y los envía acá.
// Seguridad: clave secreta TICKETS_CORREO_KEY (header x-api-key). Sin imports de red.

import crypto from 'crypto';
import { crearTicket, buscarOCrearCliente, normalizarEmail, recortarCita, asegurarTablasTickets, agregarAdjunto, registrarEvento, DIRECCION_SOPORTE_TI, DIRECCION_SERVICIO, TIPO_ETIQUETA, correosEn, esBuzonPropio, MAX_CORREOS_COPIA, MAX_ADJUNTOS_CORREO_BYTES, avisarCambioEstado } from './tickets.js';
import { responderJson } from './respuesta-grande.js';
import { REMITENTE_AUTOMATICO } from './tickets-aviso-estado.js';

// Dos buzones que lee el ERP (cada uno con su Apps Script, ver docs/tickets-correo-soporte-ti.md):
//   soporteti@indexpro.cl      -> SOLO Soporte TI: un correo nuevo crea ticket; una respuesta se suma a su ticket.
//   soporteapp@indexstore.cl   -> el resto de las tiqueteras (orden de servicio, postventa, lead): solo recibe las RESPUESTAS de clientes a correos que el ERP les envió; un correo que
//                                 no pertenece a ningún ticket no crea nada (queda ignorado).
export const DIRECCION_SOPORTE = DIRECCION_SOPORTE_TI;
export { DIRECCION_SERVICIO };
const MAX_CORREOS_POR_ENVIO = 5;

export function claveValida(recibida, esperada) {
  if (!esperada || !recibida) return false;
  const a = Buffer.from(String(recibida)), b = Buffer.from(String(esperada));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// "Re: RE: Fwd: Algo [#27010]" -> "Algo [#27010]"
export function limpiarAsunto(asunto) {
  let t = String(asunto ?? '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 6; i++) { const n = t.replace(/^(?:re|rv|fw|fwd|r)\s*:\s*/i, ''); if (n === t) break; t = n; }
  return t.slice(0, 200);
}
// Un correo que cita un ticket se suma a ese ticket. Referencias que se reconocen en el asunto:
//   "[#27010]"            N° del ticket en el ERP (lo agrega el ERP a todo lo que envía)
//   "[## 26995 ##]"       N° del ticket en Zoho Desk (respuestas a correos enviados desde Zoho antes del corte)
//   "Orden de Servicio N°3172"  N° de orden de servicio (respuesta al correo de confirmación de la orden)
//   "#27010"              suelto: puede ser del ERP o de Zoho
export function referenciasDeAsunto(asunto) {
  const s = String(asunto ?? '');
  const ref = { erp: null, zoho: null, os: null, suelto: null };
  let m = /\[##\s*(\d{4,7})\s*##\]/.exec(s); if (m) ref.zoho = Number(m[1]);
  m = /\[#\s*(\d{4,7})\s*\]/.exec(s); if (m) ref.erp = Number(m[1]);
  m = /orden\s+de\s+servicio\s*(?:n[°º.]|n[uú]mero|#)?\s*(\d{3,6})/i.exec(s); if (m) ref.os = Number(m[1]);
  m = /(?<![#\[])#\s*(\d{5,7})\b/.exec(s); if (m) ref.suelto = Number(m[1]);
  return ref;
}
export function numeroDeAsunto(asunto) { const r = referenciasDeAsunto(asunto); return r.erp ?? r.suelto ?? null; }

// Busca el ticket (de cualquier tiquetera) al que pertenece un correo: por las referencias del asunto y, si no hay, por el hilo de Gmail.
async function buscarTicketDeCorreo(sql, asunto, hilo) {
  const r = referenciasDeAsunto(asunto);
  const SEL = 'SELECT t.id, t.numero, t.estado, t.asunto, t.tipo FROM tickets t';
  if (r.erp) { const { rows } = await sql.query(`${SEL} WHERE t.numero = $1`, [r.erp]); if (rows[0]) return rows[0]; }
  if (r.zoho) { const { rows } = await sql.query(`${SEL} WHERE t.zoho_numero = $1 ORDER BY t.id DESC LIMIT 1`, [r.zoho]); if (rows[0]) return rows[0]; }
  if (r.suelto) {
    const { rows } = await sql.query(`${SEL} WHERE t.numero = $1 OR t.zoho_numero = $1 ORDER BY (t.numero = $1) DESC, t.id DESC LIMIT 1`, [r.suelto]);
    if (rows[0]) return rows[0];
  }
  if (hilo) { const { rows } = await sql.query(`${SEL} WHERE t.correo_hilo = $1 ORDER BY t.id DESC LIMIT 1`, [String(hilo)]); if (rows[0]) return rows[0]; }
  if (r.os) { const { rows } = await sql.query(`${SEL} JOIN tk_ordenes_servicio o ON o.ticket_id = t.id WHERE o.numero_os = $1 ORDER BY t.id DESC LIMIT 1`, [r.os]); if (rows[0]) return rows[0]; }
  return null;
}
// Respuestas automáticas, rebotes y avisos del propio buzón: no crean tickets.
export function esAutomatico(m) {
  const de = String(m.de?.email || '').toLowerCase();
  if (m.auto === true) return true;
  if (de === DIRECCION_SOPORTE || de === DIRECCION_SERVICIO) return true;
  if (/^(mailer-daemon|postmaster)@/i.test(de)) return true;
  return /^(delivery status notification|undeliverable|returned mail|automatic reply|respuesta autom[aá]tica|out of office|fuera de (la )?oficina|autoreply)/i.test(String(m.asunto || '').trim());
}

async function yaEstaEnElTicket(sql, ticketId, base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (!buf.length) return false;
  const { rows } = await sql.query('SELECT 1 FROM tk_adjuntos WHERE ticket_id = $1 AND bytes = $2 AND md5(contenido) = $3 LIMIT 1', [ticketId, buf.length, crypto.createHash('md5').update(buf).digest('hex')]);
  return !!rows[0];
}

async function sumarAdjuntos(sql, ticketId, m, autor) {
  let guardados = 0; const fallidos = [...(m.adjuntosOmitidos || [])];
  for (const a of m.adjuntos || []) {
    // Las imágenes pegadas dentro del correo vuelven en cada respuesta (firma, mensaje citado): la que el ticket ya tiene no se repite.
    if (/^image\//i.test(String(a.tipo)) && await yaEstaEnElTicket(sql, ticketId, a.base64)) continue;
    const r = await agregarAdjunto(sql, ticketId, { nombre: a.nombre, mime: a.tipo, datos: a.base64 }, autor).catch(() => ({ error: 'fallo' }));
    if (r.ok) guardados++; else fallidos.push(a.nombre);
  }
  return { guardados, fallidos };
}
const notaAdjuntos = (fallidos) => (fallidos.length ? `\n[No se pudieron guardar estos adjuntos (pesan más de 2 MB o no se pudieron leer): ${fallidos.join(', ').slice(0, 300)}]` : '');

// Un correo que Zoho ya recibió (soporteti@ se reenvía a Zoho) y que la copia ya trajo al ERP: mismo remitente, mismo asunto y creado el mismo día.
async function buscarEquivalenteZoho(sql, email, asuntoLimpio, fechaISO) {
  const { rows } = await sql.query(
    `SELECT t.id, t.numero, t.asunto FROM tickets t JOIN tk_clientes c ON c.id = t.cliente_id
     WHERE t.tipo = 'soporte_ti' AND t.zoho_ticket_id IS NOT NULL AND t.correo_hilo IS NULL AND c.email = $1 AND abs(extract(epoch FROM (t.creado_en - $2::timestamptz))) < 86400
     ORDER BY t.creado_en DESC LIMIT 20`, [email, fechaISO]);
  return rows.find((r) => limpiarAsunto(r.asunto).toLowerCase() === asuntoLimpio.toLowerCase()) || null;
}

// Deja constancia de qué se hizo con cada correo (quién lo envió, asunto, buzón y resultado): sirve para saber por qué un correo no aparece en un ticket.
async function anotarCorreo(sql, id, ticketId, resultado, m) {
  await sql.query(
    `INSERT INTO tk_correos (mensaje_id, ticket_id, resultado, remitente, asunto, buzon) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [id, ticketId, resultado, String(m?.de?.email || '').slice(0, 200) || null, String(m?.asunto || '').slice(0, 200) || null, m?.buzon === 'soporteapp' ? 'soporteapp' : 'soporteti']);
}

// Guarda quiénes van en copia de la conversación (para proponerlos al responder). Solo cambia si el correo trae a alguien además de quien lo envió:
// un "responder" a secas no borra a los que ya estaban.
async function anotarCopias(sql, ticketId, m, remitente) {
  const otros = correosEn(`${m.para || ''}, ${m.cc || ''}`).filter((e) => !esBuzonPropio(e) && e !== remitente);
  if (!otros.length) return;
  const todos = [remitente, ...otros].slice(0, MAX_CORREOS_COPIA + 1); // +1: al responder se quita a quien va en "Para"
  await sql.query('UPDATE tickets SET correo_cc = $2 WHERE id = $1', [ticketId, todos.join(', ')]);
}

// ---- Acuse de recibo (Soporte TI) ----
// Quien escribe a soporteti@ y abre un ticket NUEVO recibe un correo automático con su número. Sale por la misma cola que las respuestas del equipo (tk_salida).
// No se envía a remitentes automáticos (noreply, avisos, rebotes), ni a buzones propios, ni por correos de más de un día, y cada dirección recibe como máximo
// MAX_ACUSES_POR_DIA (corta un posible bucle con un contestador automático que no se identifique como tal).
export const MAX_ACUSES_POR_DIA = 3;
export function correspondeAcuse(email, fechaISO, ahora = Date.now()) {
  if (!email || esBuzonPropio(email) || REMITENTE_AUTOMATICO.test(email)) return false;
  return ahora - new Date(fechaISO).getTime() < 24 * 3600 * 1000;
}
export function textoAcuse({ numero, asunto, nombre }) {
  const saludo = nombre && !nombre.includes('@') ? `Hola ${nombre.slice(0, 60)}:` : 'Hola:';
  const resumen = String(asunto).slice(0, 120);
  return {
    asunto: `Recibimos tu solicitud [#${numero}]: ${resumen}`.slice(0, 220),
    cuerpo: `${saludo}\n\nRecibimos tu solicitud y quedó registrada con el número #${numero}:\n«${resumen}»\n\n`
      + 'Nuestro equipo la revisará y te responderá por este medio. Si quieres agregar información o archivos, responde este correo sin cambiar el asunto.\n\n'
      + 'Este es un aviso automático.\n\n--\nSoporte TI · IndexPro',
  };
}
async function encolarAcuse(sql, ticket, { email, nombre, asunto, fecha, hilo }) {
  if (!correspondeAcuse(email, fecha)) return false;
  const { rows: [{ n }] } = await sql.query(`SELECT count(*)::int AS n FROM tk_salida WHERE acuse AND para = $1 AND creado_en > now() - interval '24 hours'`, [email]);
  if (n >= MAX_ACUSES_POR_DIA) return false;
  const t = textoAcuse({ numero: ticket.numero, asunto, nombre });
  // Se anota como actividad y no como "contacto con cliente": un aviso automático no es la primera respuesta del equipo.
  const { rows: ev } = await sql.query(
    `INSERT INTO tk_eventos (ticket_id, tipo, autor_nombre, contenido) VALUES ($1, 'actualizacion', 'Acuse automático', $2) RETURNING id`,
    [ticket.id, `Acuse de recibo por correo a ${email}`]);
  await sql.query(
    `INSERT INTO tk_salida (ticket_id, evento_id, para, asunto, cuerpo, hilo, autor_nombre, nombre_remitente, acuse) VALUES ($1, $2, $3, $4, $5, $6, 'Acuse automático', 'Soporte TI · IndexPro', true)`,
    [ticket.id, ev[0].id, email, t.asunto, t.cuerpo, hilo || null]);
  return true;
}

// Procesa UN correo: lo crea como ticket nuevo o lo suma a uno existente. Devuelve { accion: creado | agregado | duplicado | ignorado | error, numero }.
export async function procesarCorreo(sql, m) {
  await asegurarTablasTickets(sql);
  const id = String(m?.id || '').slice(0, 200);
  const email = normalizarEmail(m?.de?.email);
  if (!id) return { accion: 'error', error: 'Falta el id del mensaje' };
  const { rows: previo } = await sql.query('SELECT t.numero FROM tk_correos c LEFT JOIN tickets t ON t.id = c.ticket_id WHERE c.mensaje_id = $1', [id]);
  if (previo[0]) return { accion: 'duplicado', numero: previo[0].numero ?? null };
  if (esAutomatico(m)) {
    await anotarCorreo(sql, id, null, 'ignorado', m);
    return { accion: 'ignorado' };
  }
  if (!email) return { accion: 'error', error: 'El correo no trae remitente válido' };

  const nombre = String(m.de?.nombre || '').replace(/["<>]/g, '').trim().slice(0, 200) || null;
  const cuerpo = recortarCita(m.texto).slice(0, 6000) || '(correo sin texto)';
  const asunto = limpiarAsunto(m.asunto) || 'Solicitud de soporte';
  const fecha = m.fecha && !Number.isNaN(new Date(m.fecha).getTime()) ? new Date(m.fecha).toISOString() : new Date().toISOString();
  const autor = { id: null, nombre: nombre || email };
  const avisoBase = { cliente: { nombre, email }, texto: cuerpo, fecha };

  // ¿Pertenece a un ticket que ya existe? Por el N° citado en el asunto o por el hilo de Gmail.
  const buzon = m.buzon === 'soporteapp' ? 'soporteapp' : 'soporteti';
  const ticket = await buscarTicketDeCorreo(sql, m.asunto, m.hilo);
  if (!ticket && buzon === 'soporteapp') {
    // Correo al buzón de las demás tiqueteras que no es respuesta a ningún ticket: no se crea nada.
    await anotarCorreo(sql, id, null, 'sin_ticket', m);
    return { accion: 'ignorado', motivo: 'no pertenece a ningún ticket' };
  }

  if (ticket) {
    // Primera respuesta por este hilo: se anota el hilo para que las siguientes se reconozcan aunque el cliente cambie el asunto.
    if (m.hilo) await sql.query(`UPDATE tickets SET correo_hilo = $2 WHERE id = $1 AND correo_hilo IS NULL`, [ticket.id, String(m.hilo)]);
    await sql.query(`INSERT INTO tk_eventos (ticket_id, tipo, autor_nombre, contenido, creado_en) VALUES ($1, 'contacto_cliente', $2, $3, $4::timestamptz)`,
      [ticket.id, autor.nombre, `Correo recibido de ${email}\n${cuerpo}`, fecha]);
    const adj = await sumarAdjuntos(sql, ticket.id, m, autor);
    if (adj.fallidos.length) await registrarEvento(sql, ticket.id, { tipo: 'actualizacion', autor, contenido: notaAdjuntos(adj.fallidos).trim() });
    // cliente_respondio_en enciende el aviso "el cliente respondió" en la bandeja hasta que alguien abra el ticket.
    await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now(), cliente_respondio_en = now() WHERE id = $1', [ticket.id]);
    const reabierto = ticket.estado === 'cerrado' || ticket.estado === 'abandonado';
    if (reabierto) {
      // El cliente escribió de nuevo sobre un ticket cerrado: se reabre.
      await sql.query(`UPDATE tickets SET estado = 'abierto', cerrado_en = NULL WHERE id = $1`, [ticket.id]);
      await registrarEvento(sql, ticket.id, { tipo: 'cambio_estado', autor, contenido: 'Reabierto: el cliente respondió por correo', estadoAnterior: ticket.estado, estadoNuevo: 'abierto' });
      await avisarCambioEstado(sql, ticket.id, ticket.estado, 'abierto');
    }
    await anotarCopias(sql, ticket.id, m, email);
    await anotarCorreo(sql, id, ticket.id, 'agregado', m);
    return { accion: 'agregado', numero: ticket.numero, aviso: { ...avisoBase, evento: 'respuesta', ticketId: ticket.id, numero: ticket.numero, asunto: ticket.asunto, tiquetera: TIPO_ETIQUETA[ticket.tipo] || 'Soporte TI', reabierto, adjuntos: adj.guardados + adj.fallidos.length } };
  }

  // ¿Ya existe el mismo correo copiado desde Zoho? Entonces es ese ticket (su texto ya está como descripción): solo se le anota el hilo, para que las respuestas se sumen a él.
  const gemelo = await buscarEquivalenteZoho(sql, email, asunto, fecha);
  if (gemelo) {
    if (m.hilo) await sql.query('UPDATE tickets SET correo_hilo = $2 WHERE id = $1', [gemelo.id, String(m.hilo)]);
    const adj = await sumarAdjuntos(sql, gemelo.id, m, autor);
    if (adj.fallidos.length) await registrarEvento(sql, gemelo.id, { tipo: 'actualizacion', autor, contenido: notaAdjuntos(adj.fallidos).trim() });
    await anotarCopias(sql, gemelo.id, m, email);
    await anotarCorreo(sql, id, gemelo.id, 'enlazado', m);
    return { accion: 'agregado', numero: gemelo.numero, enlazado: true, aviso: { ...avisoBase, evento: 'creado', ticketId: gemelo.id, numero: gemelo.numero, asunto: gemelo.asunto, adjuntos: adj.guardados + adj.fallidos.length } };
  }

  const r = await crearTicket(sql, { tipo: 'soporte_ti', origen: 'correo', asunto, descripcion: cuerpo, creado_en: fecha, cliente: { nombre, email } }, { id: null, nombre: 'Correo entrante' });
  if (r.error) return { accion: 'error', error: r.error };
  const t = r.ticket;
  if (m.hilo) await sql.query('UPDATE tickets SET correo_hilo = $2 WHERE id = $1', [t.id, String(m.hilo)]);
  const adj = await sumarAdjuntos(sql, t.id, m, autor);
  if (adj.fallidos.length) await registrarEvento(sql, t.id, { tipo: 'actualizacion', autor, contenido: notaAdjuntos(adj.fallidos).trim() });
  await anotarCopias(sql, t.id, m, email);
  await anotarCorreo(sql, id, t.id, 'creado', m);
  // El acuse nunca hace fallar la recepción: el ticket ya está creado.
  try { await encolarAcuse(sql, t, { email, nombre, asunto, fecha, hilo: m.hilo }); } catch (e) { console.warn('[tickets-correo] acuse:', e.message); }
  return { accion: 'creado', numero: t.numero, aviso:{ ...avisoBase, evento: 'creado', ticketId: t.id, numero: t.numero, asunto, adjuntos: adj.guardados + adj.fallidos.length } };
}

// ---- Respuestas escritas en el ERP: el script del buzón las pide y las envía desde soporteti@ ----
// salida_pendientes: entrega hasta 5 respuestas en cola (las marca "enviando"; si el script se cae a medias, a los 10 minutos vuelven a la cola).
// salida_resultado { id, ok, error }: ok -> "enviado"; error -> se reintenta hasta 3 veces y después queda en "error" con una nota en el ticket.
const MAX_INTENTOS_SALIDA = 3;
async function manejarSalida(res, getSql, b) {
  try {
    const sql = await getSql();
    await asegurarTablasTickets(sql);
    if (b.accion === 'salida_pendientes') {
      const porTomar = `(estado = 'pendiente' OR (estado = 'enviando' AND tomado_en < now() - interval '10 minutes'))`;
      // Van juntas hasta completar el tope de peso de un correo (siempre al menos una); las demás salen en la pasada siguiente, un minuto después.
      const { rows: cola } = await sql.query(
        `SELECT s.id, COALESCE((SELECT sum(a.bytes) FROM tk_adjuntos a WHERE a.ticket_id = s.ticket_id AND s.adjuntos @> to_jsonb(a.id)), 0) AS peso
         FROM tk_salida s WHERE ${porTomar} ORDER BY s.id LIMIT 5`);
      const elegidas = [];
      let peso = 0;
      for (const c of cola) {
        peso += Number(c.peso);
        if (elegidas.length && peso > MAX_ADJUNTOS_CORREO_BYTES) break;
        elegidas.push(c.id);
      }
      const { rows } = await sql.query(
        `UPDATE tk_salida SET estado = 'enviando', intentos = intentos + 1, tomado_en = now()
         WHERE id = ANY($1::int[]) AND ${porTomar}
         RETURNING id, ticket_id, para, cc, asunto, cuerpo, hilo, adjuntos, nombre_remitente`, [elegidas]);
      rows.sort((a, b2) => a.id - b2.id);
      // Los archivos elegidos viajan en base64 dentro de la misma respuesta (el ERP limita su peso al encolar).
      for (const m of rows) {
        const ids = Array.isArray(m.adjuntos) ? m.adjuntos : [];
        m.adjuntos = [];
        if (!ids.length) continue;
        const { rows: ad } = await sql.query('SELECT id, nombre, mime FROM tk_adjuntos WHERE ticket_id = $1 AND id = ANY($2::int[]) ORDER BY id', [m.ticket_id, ids]);
        for (const a of ad) {
          const { rows: bin } = await sql.query('SELECT contenido FROM tk_adjuntos WHERE id = $1', [a.id]);
          m.adjuntos.push({ nombre: a.nombre, tipo: a.mime, base64: Buffer.from(bin[0].contenido).toString('base64') });
        }
      }
      return responderJson(res, { ok: true, mensajes: rows.map(({ ticket_id, ...resto }) => resto) });
    }
    const id = Number(b.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Falta el id de la respuesta' });
    const { rows } = await sql.query('SELECT id, ticket_id, para, intentos FROM tk_salida WHERE id = $1', [id]);
    const s = rows[0];
    if (!s) return res.status(404).json({ error: 'Respuesta no encontrada' });
    if (b.ok === true) {
      await sql.query(`UPDATE tk_salida SET estado = 'enviado', enviado_en = now(), error = NULL WHERE id = $1`, [id]);
      return res.status(200).json({ ok: true, estado: 'enviado' });
    }
    const motivo = String(b.error || 'error desconocido').slice(0, 300);
    if (s.intentos < MAX_INTENTOS_SALIDA) {
      await sql.query(`UPDATE tk_salida SET estado = 'pendiente', error = $2 WHERE id = $1`, [id, motivo]);
      return res.status(200).json({ ok: true, estado: 'reintentar' });
    }
    await sql.query(`UPDATE tk_salida SET estado = 'error', error = $2 WHERE id = $1`, [id, motivo]);
    await registrarEvento(sql, s.ticket_id, { tipo: 'actualizacion', autor: { id: null, nombre: 'Correo saliente' }, contenido: `No se pudo enviar el correo a ${s.para}: ${motivo}` });
    return res.status(200).json({ ok: true, estado: 'error' });
  } catch (err) {
    return res.status(500).json({ error: 'No se pudo procesar la cola de salida', detail: String(err.message || err).slice(0, 200) });
  }
}

// Recurso público `tickets-correo` (POST, clave en x-api-key): { mensajes: [ { id, hilo, de: {nombre, email}, para, asunto, fecha, texto, auto, adjuntos: [{nombre, tipo, base64}], adjuntosOmitidos: [nombres] } ] }
export async function manejarTicketsCorreo(req, res, { getSql, notificar = null }) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const esperada = process.env.TICKETS_CORREO_KEY;
  if (!esperada) return res.status(200).json({ error: 'TICKETS_CORREO_KEY no está configurada en Vercel' });
  if (!claveValida(req.headers['x-api-key'], esperada)) return res.status(401).json({ error: 'Clave inválida' });
  const b = req.body || {};
  if (b.accion === 'salida_pendientes' || b.accion === 'salida_resultado') return manejarSalida(res, getSql, b);
  const lista = (Array.isArray(b.mensajes) ? b.mensajes : b.id ? [b] : []).slice(0, MAX_CORREOS_POR_ENVIO);
  if (!lista.length) return res.status(400).json({ error: 'No vino ningún mensaje' });
  try {
    const sql = await getSql();
    const resultados = [];
    for (const m of lista) {
      try {
        const { aviso, ...r } = await procesarCorreo(sql, m);
        resultados.push({ id: m.id, ...r });
        // Aviso al equipo (en español, desde el ERP). Nunca hace fallar la recepción del correo.
        if (aviso && notificar) { try { await notificar(sql, aviso); } catch (e) { console.warn('[tickets-correo] aviso:', e.message); } }
      }
      catch (e) {
        const motivo = String(e.message || e).slice(0, 150);
        resultados.push({ id: m?.id, accion: 'error', error: motivo });
        // El error queda en el registro de correos (con otra clave, para que el correo pueda reintentarse).
        try { await sql.query(`INSERT INTO tk_correos (mensaje_id, resultado, remitente, asunto, buzon) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [`error:${String(m?.id || '').slice(0, 100)}:${Date.now()}`, `error: ${motivo}`.slice(0, 200), String(m?.de?.email || '').slice(0, 200) || null, String(m?.asunto || '').slice(0, 200) || null, m?.buzon === 'soporteapp' ? 'soporteapp' : 'soporteti']); } catch { /* el registro es opcional */ }
      }
    }
    return res.status(200).json({ ok: true, resultados });
  } catch (err) {
    return res.status(500).json({ error: 'No se pudo procesar el correo', detail: String(err.message || err).slice(0, 200) });
  }
}
