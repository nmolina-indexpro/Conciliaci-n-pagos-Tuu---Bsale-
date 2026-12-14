// /lib/postventa-transferencias.js
// Postventa > estado "Por transferir": cuando un ejecutivo deja un ticket en ese estado, IndexStore tiene como máximo 10 días CORRIDOS para devolverle el dinero al cliente.
// Dos notificaciones (Usuarios > Notificaciones), sin montos:
//   · 'postventa-por-transferir-aviso'        al instante, cuando un ticket de postventa pasa a "Por transferir" (dice cuál es la fecha límite).
//   · 'postventa-por-transferir-recordatorio' una vez al día, desde el día 7 desde que pasó a "Por transferir" y hasta que el ticket cambie de estado (pago hecho). Separa lo que
//                                             está "por vencer" (día 7 a 10) de lo vencido (más de 10 días).
// El día en que el ticket pasó a "Por transferir" sale del último evento de cambio de estado a ese estado (en los tickets que vienen de Zoho, de su historial: ver tickets-zoho.js).
// Funciones puras para armar los correos; el envío nunca hace fallar el cambio de estado que lo origina.

import { armarCorreo, datos, avisos, tabla, chip, esc, plural, hoyChile, MESES_CORTOS } from './correo-base.js';
import { enviarCorreo } from './mailer.js';
import { asegurarTablaNotificaciones } from './db.js';
import { notificacionDebeEnviarse, obtenerSuscriptoresEmail, marcarNotificacionEnviada } from './notificaciones.js';

export const TIPO_AVISO = 'postventa-por-transferir-aviso';
export const TIPO_RECORDATORIO = 'postventa-por-transferir-recordatorio';
export const PLAZO_DIAS = 10; // días corridos para devolver el dinero
export const DIA_RECORDATORIO = 7; // desde este día se avisa que el pago está pendiente
export const URL_ERP = 'https://erp.indexstore.cl';

const DIA_MS = 86400000;
const diaIso = (v) => hoyChile(new Date(v)); // 'AAAA-MM-DD' en Chile
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DIA_MS).toISOString().slice(0, 10);
const fechaCorta = (iso) => { const [a, m, d] = String(iso).slice(0, 10).split('-'); return `${Number(d)} ${MESES_CORTOS[Number(m) - 1]} ${a}`; };

// Días de calendario (Chile) desde que pasó a "Por transferir" hasta hoy: el mismo día = 0.
export function diasTranscurridos(desde, ahora = new Date()) {
  return Math.round((Date.parse(diaIso(ahora) + 'T00:00:00Z') - Date.parse(diaIso(desde) + 'T00:00:00Z')) / DIA_MS);
}
export const fechaLimite = (desde) => sumarDias(diaIso(desde), PLAZO_DIAS);
export const fechaRecordatorio = (desde) => sumarDias(diaIso(desde), DIA_RECORDATORIO);

// Tickets de postventa que hoy están en "Por transferir", con el día en que quedaron así.
export async function pendientesPorTransferir(sql, { ahora = new Date(), ticketId = null } = {}) {
  const { rows } = await sql.query(
    `SELECT t.id, t.numero, t.zoho_numero, t.asunto, t.ultimo_movimiento_en, COALESCE(NULLIF(u.nombre, ''), u.email) AS agente_nombre,
            c.nombre AS cliente_nombre, c.email AS cliente_email, p.numero_pedido, p.motivo,
            COALESCE((SELECT max(e.creado_en) FROM tk_eventos e WHERE e.ticket_id = t.id AND e.tipo = 'cambio_estado' AND e.estado_nuevo = 'por_transferir'), t.ultimo_movimiento_en) AS desde
       FROM tickets t
       LEFT JOIN usuarios u ON u.id = t.agente_id
       LEFT JOIN tk_clientes c ON c.id = t.cliente_id
       LEFT JOIN tk_postventa p ON p.ticket_id = t.id
      WHERE t.tipo = 'postventa' AND t.estado = 'por_transferir' AND ($1::int IS NULL OR t.id = $1::int)
      ORDER BY desde, t.numero`, [ticketId]);
  return rows.map((r) => {
    const dias = diasTranscurridos(r.desde, ahora);
    return { ...r, dias, limite: fechaLimite(r.desde), restan: PLAZO_DIAS - dias, vencido: dias > PLAZO_DIAS };
  });
}

// Datos de ejemplo para el botón "Enviar prueba" cuando hoy no hay tickets reales que mostrar.
export function pendientesDeEjemplo(ahora = new Date()) {
  const base = (id, numero, zoho, cliente, correo, dias) => {
    const desde = new Date(Date.parse(diaIso(ahora) + 'T15:00:00Z') - dias * DIA_MS).toISOString();
    return { id, numero, zoho_numero: zoho, asunto: 'Problemas de pedidos/productos', ultimo_movimiento_en: desde, agente_nombre: 'Ejecutivo de ejemplo', cliente_nombre: cliente, cliente_email: correo,
      numero_pedido: String(40000 + id), motivo: 'Problemas de pedidos/productos', desde, dias, limite: fechaLimite(desde), restan: PLAZO_DIAS - dias, vencido: dias > PLAZO_DIAS };
  };
  return [base(1, 26845, 26972, 'Cliente de ejemplo', 'cliente@ejemplo.cl', 12), base(2, 26839, 27065, 'Otro cliente de ejemplo', 'otro@ejemplo.cl', 8), base(3, 26866, 26753, 'Tercer cliente de ejemplo', null, 3)];
}

const urlTicket = (id, urlBase) => `${urlBase}/tickets.html#t=${encodeURIComponent(id)}`;
const etiquetaTicket = (t) => `#${esc(t.numero)}${t.zoho_numero ? ` <span style="color:#64748b;">· Zoho #${esc(t.zoho_numero)}</span>` : ''}`;

// ── Aviso al instante ────────────────────────────────────────────────────────────────────────────────────────────────
// t: fila de pendientesPorTransferir (+ quien lo cambió en `cambiadoPor`).
export function armarCorreoAviso(t, { urlBase = URL_ERP, cambiadoPor = null, ejemplo = false } = {}) {
  const cliente = String(t.cliente_nombre || '').trim() || 'Cliente sin nombre';
  const asunto = `Por transferir · devolver a ${cliente} antes del ${fechaCorta(t.limite)} · #${t.numero}`;
  const cuerpo =
    avisos([{ tono: 'naranja', texto: `Hay que <b>devolverle el dinero al cliente</b> como máximo el <b>${fechaCorta(t.limite)}</b> (${PLAZO_DIAS} días corridos desde hoy). Si el ticket sigue en "Por transferir" el <b>${fechaCorta(fechaRecordatorio(t.desde))}</b>, te avisaré que el pago está pendiente.` }])
    + '<div style="height:10px;"></div>'
    + datos([
      ['Ticket', `<b>${etiquetaTicket(t)}</b>${t.asunto ? ` · ${esc(t.asunto)}` : ''}`],
      ['Cliente', `${esc(cliente)}${t.cliente_email ? ` · ${esc(t.cliente_email)}` : ''}`],
      ['Pedido, boleta o factura', t.numero_pedido ? esc(t.numero_pedido) : ''],
      ['Motivo', t.motivo ? esc(t.motivo) : ''],
      ['Pasó a Por transferir', cambiadoPor ? `${fechaCorta(diaIso(t.desde))} · por ${esc(cambiadoPor)}` : fechaCorta(diaIso(t.desde))],
      ['Fecha límite del pago', `<b>${fechaCorta(t.limite)}</b>`],
    ]);
  const html = armarCorreo({
    etiqueta: 'IndexStore · Postventa',
    titulo: 'Ticket en "Por transferir"',
    subtitulo: `Devolución pendiente a ${esc(cliente)}.`,
    cuerpo,
    boton: { url: urlTicket(t.id, urlBase), texto: 'Ver ticket' },
    leyenda: `Cuando un ejecutivo deja un ticket de postventa en "Por transferir", la devolución debe estar pagada dentro de ${PLAZO_DIAS} días corridos. El recordatorio sale cada día desde el día ${DIA_RECORDATORIO} hasta que el ticket cambie de estado.`,
  });
  return { asunto: ejemplo ? `[PRUEBA] ${asunto}` : asunto, html };
}

// ── Recordatorio diario ─────────────────────────────────────────────────────────────────────────────────────────────
// pendientes: filas de pendientesPorTransferir. Solo entran las que llevan DIA_RECORDATORIO días o más. Devuelve null si no hay ninguna.
export function armarCorreoRecordatorio(pendientes, { urlBase = URL_ERP, ejemplo = false } = {}) {
  const lista = (pendientes || []).filter((t) => t.dias >= DIA_RECORDATORIO);
  if (!lista.length) return null;
  const vencidos = lista.filter((t) => t.vencido), porVencer = lista.filter((t) => !t.vencido);
  const enPlazo = (pendientes || []).length - lista.length;
  const fila = (t) => [
    `<b>${etiquetaTicket(t)}</b><br><span style="color:#64748b;font-size:12px;">${esc(t.numero_pedido ? `Pedido ${t.numero_pedido}` : t.asunto || '')}</span>`,
    `${esc(t.cliente_nombre || 'Sin nombre')}${t.cliente_email ? `<br><span style="color:#64748b;font-size:12px;">${esc(t.cliente_email)}</span>` : ''}`,
    esc(fechaCorta(diaIso(t.desde))),
    `<b>${esc(fechaCorta(t.limite))}</b>`,
    t.vencido ? chip(`Vencido hace ${t.dias - PLAZO_DIAS} ${plural(t.dias - PLAZO_DIAS, 'día', 'días')}`, 'rojo') : chip(t.restan === 0 ? 'Vence hoy' : `Quedan ${t.restan} ${plural(t.restan, 'día', 'días')}`, t.restan <= 1 ? 'naranja' : 'amarillo'),
    `<a href="${esc(urlTicket(t.id, urlBase))}" style="color:#0b57d0;text-decoration:none;font-weight:600;">Abrir ↗</a>`,
  ];
  const columnas = [{ titulo: 'Ticket' }, { titulo: 'Cliente' }, { titulo: 'Por transferir desde' }, { titulo: 'Fecha límite' }, { titulo: 'Plazo' }, { titulo: '' }];
  const total = lista.length;
  const asunto = vencidos.length
    ? `Devoluciones pendientes: ${vencidos.length} ${plural(vencidos.length, 'vencida', 'vencidas')}${porVencer.length ? ` y ${porVencer.length} por vencer` : ''}`
    : `Devolución pendiente: ${porVencer.length} ${plural(porVencer.length, 'ticket', 'tickets')} por transferir (día ${DIA_RECORDATORIO} o más)`;
  const cuerpo =
    avisos([
      vencidos.length ? { tono: 'rojo', texto: `<b>${vencidos.length} ${plural(vencidos.length, 'devolución vencida', 'devoluciones vencidas')}</b>: pasaron los ${PLAZO_DIAS} días corridos y el ticket sigue en "Por transferir".` } : null,
      porVencer.length ? { tono: 'naranja', texto: `<b>${porVencer.length} ${plural(porVencer.length, 'devolución pendiente', 'devoluciones pendientes')}</b> de pago: ya pasaron ${DIA_RECORDATORIO} días o más y queda poco plazo.` } : null,
    ])
    + (vencidos.length ? `<h3 style="margin:22px 0 6px;font-size:15px;color:#b91c1c;">Vencidas</h3>${tabla(columnas, vencidos.map(fila))}` : '')
    + (porVencer.length ? `<h3 style="margin:22px 0 6px;font-size:15px;color:#0b2a5b;">Por vencer</h3>${tabla(columnas, porVencer.map(fila))}` : '')
    + (enPlazo > 0 ? `<p style="margin:14px 0 0;font-size:12.5px;color:#64748b;">Hay además ${enPlazo} ${plural(enPlazo, 'ticket', 'tickets')} en "Por transferir" que aún no llega${enPlazo === 1 ? '' : 'n'} al día ${DIA_RECORDATORIO}.</p>` : '');
  const html = armarCorreo({
    etiqueta: 'IndexStore · Postventa',
    titulo: 'Devoluciones pendientes de pago',
    subtitulo: `${total} ${plural(total, 'ticket lleva', 'tickets llevan')} ${DIA_RECORDATORIO} días o más en "Por transferir".`,
    cuerpo,
    boton: { url: `${urlBase}/tickets.html`, texto: 'Abrir Tickets' },
    leyenda: `Plazo: ${PLAZO_DIAS} días corridos desde que el ticket pasó a "Por transferir". El correo sale cada día mientras haya tickets en ese estado desde el día ${DIA_RECORDATORIO}; cuando se paga y el ticket cambia de estado, deja de aparecer.`,
  });
  return { asunto: ejemplo ? `[PRUEBA] ${asunto}` : asunto, html, vencidos: vencidos.length, porVencer: porVencer.length };
}

// ── Envíos ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// Aviso al instante de un ticket (nunca lanza). `cambiadoPor`: nombre de quien lo cambió.
export async function notificarPorTransferir(sql, ticketId, { cambiadoPor = null, urlBase = URL_ERP, enviar = enviarCorreo, ahora = new Date() } = {}) {
  try {
    await asegurarTablaNotificaciones(sql);
    if (!(await notificacionDebeEnviarse(sql, TIPO_AVISO))) return { enviados: 0, motivo: 'notificación apagada' };
    const destinatarios = await obtenerSuscriptoresEmail(sql, TIPO_AVISO);
    if (!destinatarios.length) return { enviados: 0, motivo: 'sin destinatarios' };
    const [t] = await pendientesPorTransferir(sql, { ahora, ticketId });
    if (!t) return { enviados: 0, motivo: 'el ticket no está en Por transferir' };
    const { asunto, html } = armarCorreoAviso(t, { urlBase, cambiadoPor });
    let ok = 0;
    for (const para of destinatarios) { const r = await enviar({ para, asunto, html }); if (r && r.enviado) ok++; }
    if (ok > 0) await marcarNotificacionEnviada(sql, TIPO_AVISO, { asunto, html });
    return { enviados: ok, destinatarios: destinatarios.length };
  } catch (e) {
    console.warn('[postventa-transferencias]', e.message);
    return { enviados: 0, motivo: String(e.message || e).slice(0, 150) };
  }
}

// Recordatorio diario (lo llama el cron). Devuelve { enviado, motivo, ... }. `probar`/`para`: prueba a una sola dirección, aunque la notificación esté apagada.
export async function enviarRecordatorioPorTransferir(sql, { probar = false, para = null, soloVer = false, urlBase = URL_ERP, enviar = enviarCorreo, ahora = new Date() } = {}) {
  await asegurarTablaNotificaciones(sql);
  if (!probar && !soloVer && !(await notificacionDebeEnviarse(sql, TIPO_RECORDATORIO))) return { enviado: false, motivo: 'notificación inactiva o no corresponde hoy según su frecuencia' };
  const pendientes = await pendientesPorTransferir(sql, { ahora });
  const correo = armarCorreoRecordatorio(pendientes, { urlBase });
  if (!correo) return { enviado: false, motivo: pendientes.length ? `ningún ticket llega aún al día ${DIA_RECORDATORIO} en "Por transferir"` : 'no hay tickets en "Por transferir"', enPorTransferir: pendientes.length };
  if (soloVer) return { enviado: false, asunto: correo.asunto, html: correo.html };
  const destinatarios = probar && para ? [para] : await obtenerSuscriptoresEmail(sql, TIPO_RECORDATORIO);
  const envios = [];
  for (const d of destinatarios) envios.push({ para: d, ...(await enviar({ para: d, asunto: probar ? `[PRUEBA] ${correo.asunto}` : correo.asunto, html: correo.html })) });
  if (!probar && envios.some((e) => e.enviado !== false)) await marcarNotificacionEnviada(sql, TIPO_RECORDATORIO, { asunto: correo.asunto, html: correo.html });
  return { enviado: envios.some((e) => e.enviado !== false), vencidos: correo.vencidos, porVencer: correo.porVencer, envios };
}
