// /lib/postventa-transferencias.js
// Postventa > estado "Por transferir": cuando un ejecutivo deja un ticket en ese estado, IndexStore tiene como máximo 10 días CORRIDOS para devolverle el dinero al cliente.
// Un solo correo (Usuarios > Notificaciones, 'postventa-por-transferir-recordatorio'): consolidado SEMANAL, los lunes, con todo lo que está en "Por transferir", su fecha límite y su monto.
// No hay aviso por ticket ni recordatorio diario (pedido del usuario, 28-dic-2026). Este correo lleva montos a propósito: es una excepción pedida a la regla "notificaciones sin montos".
// El día en que el ticket pasó a "Por transferir" sale del último evento de cambio de estado a ese estado (en los tickets que vienen de Zoho, de su historial: ver tickets-zoho.js).
// El monto sale, en este orden, de la nota de crédito, de la boleta o factura y del pedido (ficha de postventa, que solo da por bueno lo confirmado como del cliente del ticket).

import { armarCorreo, avisos, tabla, chip, esc, plural, hoyChile, MESES_CORTOS } from './correo-base.js';
import { fichaPostventa } from './tickets-postventa.js';
import { enviarCorreo } from './mailer.js';
import { asegurarTablaNotificaciones } from './db.js';
import { notificacionDebeEnviarse, obtenerSuscriptoresEmail, marcarNotificacionEnviada } from './notificaciones.js';

export const TIPO_RESUMEN = 'postventa-por-transferir-recordatorio'; // conserva la clave del antiguo recordatorio diario (destinatarios y configuración)
export const PLAZO_DIAS = 10; // días corridos para devolver el dinero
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

// Tickets de postventa que hoy están en "Por transferir", con el día en que quedaron así.
export async function pendientesPorTransferir(sql, { ahora = new Date() } = {}) {
  const { rows } = await sql.query(
    `SELECT t.id, t.numero, t.zoho_numero, t.asunto, t.ultimo_movimiento_en, c.nombre AS cliente_nombre, c.email AS cliente_email, p.numero_pedido,
            COALESCE((SELECT max(e.creado_en) FROM tk_eventos e WHERE e.ticket_id = t.id AND e.tipo = 'cambio_estado' AND e.estado_nuevo = 'por_transferir'), t.ultimo_movimiento_en) AS desde
       FROM tickets t
       LEFT JOIN tk_clientes c ON c.id = t.cliente_id
       LEFT JOIN tk_postventa p ON p.ticket_id = t.id
      WHERE t.tipo = 'postventa' AND t.estado = 'por_transferir'
      ORDER BY desde, t.numero`);
  return rows.map((r) => {
    const dias = diasTranscurridos(r.desde, ahora);
    return { ...r, dias, limite: fechaLimite(r.desde), restan: PLAZO_DIAS - dias, vencido: dias > PLAZO_DIAS };
  });
}

// Datos de ejemplo para el botón "Enviar prueba" cuando hoy no hay tickets reales que mostrar.
export function pendientesDeEjemplo(ahora = new Date()) {
  const base = (id, numero, zoho, cliente, dias, monto, origen_monto) => {
    const desde = new Date(Date.parse(diaIso(ahora) + 'T15:00:00Z') - dias * DIA_MS).toISOString();
    return { id, numero, zoho_numero: zoho, asunto: 'Problemas de pedidos/productos', ultimo_movimiento_en: desde, cliente_nombre: cliente, cliente_email: null,
      numero_pedido: String(40000 + id), desde, dias, limite: fechaLimite(desde), restan: PLAZO_DIAS - dias, vencido: dias > PLAZO_DIAS, monto, origen_monto };
  };
  return [base(1, 26845, 26972, 'Cliente de ejemplo', 12, 39990, 'nota de crédito N° 1001'), base(2, 26839, 27065, 'Otro cliente de ejemplo', 8, 24990, 'boleta N° 1002'), base(3, 26866, 26753, 'Tercer cliente de ejemplo', 3, null, null)];
}

const urlTicket = (id, urlBase) => `${urlBase}/tickets.html#t=${encodeURIComponent(id)}`;
const etiquetaTicket = (t) => `#${esc(t.numero)}${t.zoho_numero ? ` <span style="color:#64748b;">· Zoho #${esc(t.zoho_numero)}</span>` : ''}`;

// ── Monto a devolver ───────────────────────────────────────────────────────────────────────────────────────────────
// De la ficha de postventa (lib/tickets-postventa.js). La nota de crédito es el monto exacto; la boleta, factura o pedido es el total de la compra (la devolución puede ser parcial).
export function montoDeFicha(f) {
  if (!f || f.error) return null;
  const nc = f.nota_credito && !f.nota_credito.deOtro && f.nota_credito.total ? [f.nota_credito] : (f.notas_credito || []).filter((x) => x.total && !x.porCliente);
  if (nc.length) return { monto: nc.reduce((s, x) => s + x.total, 0), origen: `nota de crédito N° ${nc.map((x) => x.numero).join(', ')}` };
  const docs = (f.documentos || []).filter((d) => d.total && !d.anulado && !d.sinConfirmar && !d.noEncontrado);
  const doc = docs.find((d) => /BOLETA|FACTURA/i.test(d.tipo || '')) || docs[0];
  if (doc) return { monto: doc.total, origen: `${String(doc.tipo || 'documento').toLowerCase()} N° ${doc.numero}` };
  if (f.pedido && !f.pedido.sinConfirmar && f.pedido.total) return { monto: Math.round(f.pedido.total), origen: `pedido ${f.pedido.nombre}` };
  return null;
}

// Completa `monto` y `origen_monto` en cada pendiente. Si Shopify o Bsale fallan, el correo sale igual y dice "Sin dato".
export async function agregarMontos(sql, pendientes, { gql = null, bsaleGet = null } = {}) {
  const salida = [];
  for (let i = 0; i < pendientes.length; i += 3) {
    salida.push(...await Promise.all(pendientes.slice(i, i + 3).map(async (t) => {
      try {
        const m = montoDeFicha(await fichaPostventa(sql, t.id, { gql, bsaleGet }));
        return { ...t, monto: m ? m.monto : null, origen_monto: m ? m.origen : null };
      } catch (e) {
        console.warn('[postventa-transferencias] monto', t.numero, e.message);
        return { ...t, monto: null, origen_monto: null };
      }
    })));
  }
  return salida;
}

const pesos = (n) => '$' + Math.round(n).toLocaleString('es-CL');

// ── Consolidado semanal ────────────────────────────────────────────────────────────────────────────────────────────
// pendientes: filas de pendientesPorTransferir con monto. Devuelve null si no hay ninguna.
export function armarCorreoResumen(pendientes, { urlBase = URL_ERP, ejemplo = false } = {}) {
  const lista = pendientes || [];
  if (!lista.length) return null;
  const vencidos = lista.filter((t) => t.vencido), porVencer = lista.filter((t) => !t.vencido);
  const conMonto = lista.filter((t) => t.monto), sinMonto = lista.length - conMonto.length;
  const total = conMonto.reduce((s, t) => s + t.monto, 0);
  const gris = (texto) => `<span style="color:#64748b;font-size:12px;">${texto}</span>`;
  const fila = (t) => [
    `<b>${etiquetaTicket(t)}</b><br>${gris(esc(t.numero_pedido ? `Pedido ${t.numero_pedido}` : t.asunto || ''))}`,
    `${esc(t.cliente_nombre || 'Sin nombre')}${t.cliente_email ? `<br>${gris(esc(t.cliente_email))}` : ''}`,
    t.monto ? `<b>${pesos(t.monto)}</b><br>${gris(esc(t.origen_monto || ''))}` : gris('Sin dato'),
    `<b>${esc(fechaCorta(t.limite))}</b><br>${gris(`desde ${esc(fechaCorta(diaIso(t.desde)))}`)}`,
    t.vencido ? chip(`Vencido hace ${t.dias - PLAZO_DIAS} ${plural(t.dias - PLAZO_DIAS, 'día', 'días')}`, 'rojo') : chip(t.restan === 0 ? 'Vence hoy' : `Quedan ${t.restan} ${plural(t.restan, 'día', 'días')}`, t.restan <= 1 ? 'naranja' : 'amarillo'),
    `<a href="${esc(urlTicket(t.id, urlBase))}" style="color:#0b57d0;text-decoration:none;font-weight:600;">Abrir ↗</a>`,
  ];
  const columnas = [{ titulo: 'Ticket' }, { titulo: 'Cliente' }, { titulo: 'Monto', alinear: 'right' }, { titulo: 'Fecha límite' }, { titulo: 'Plazo' }, { titulo: '' }];
  const nTickets = `${lista.length} ${plural(lista.length, 'devolución pendiente', 'devoluciones pendientes')}`;
  const asunto = `Por transferir · ${nTickets}${total ? ` · ${pesos(total)}` : ''}${vencidos.length ? ` · ${vencidos.length} ${plural(vencidos.length, 'vencida', 'vencidas')}` : ''}`;
  const cuerpo =
    avisos([
      { tono: vencidos.length ? 'rojo' : 'naranja', texto: `<b>${nTickets}</b>${total ? ` por <b>${pesos(total)}</b>` : ''}${sinMonto && total ? ` (sin contar ${sinMonto} sin monto)` : ''}.${vencidos.length ? ` <b>${vencidos.length} ${plural(vencidos.length, 'ya pasó', 'ya pasaron')}</b> los ${PLAZO_DIAS} días corridos.` : ''}` },
    ])
    + (vencidos.length ? `<h3 style="margin:22px 0 6px;font-size:15px;color:#b91c1c;">Vencidas</h3>${tabla(columnas, vencidos.map(fila))}` : '')
    + (porVencer.length ? `<h3 style="margin:22px 0 6px;font-size:15px;color:#0b2a5b;">En plazo</h3>${tabla(columnas, porVencer.map(fila))}` : '');
  const html = armarCorreo({
    etiqueta: 'IndexStore · Postventa',
    titulo: 'Devoluciones por transferir',
    subtitulo: 'Consolidado semanal de los tickets en "Por transferir".',
    cuerpo,
    boton: { url: `${urlBase}/tickets.html`, texto: 'Abrir Tickets' },
    leyenda: `Plazo: ${PLAZO_DIAS} días corridos desde que el ticket pasó a "Por transferir". El monto es el de la nota de crédito; si aún no está en el ticket, es el total de la boleta, factura o pedido (revisar si la devolución es parcial). Sale los lunes mientras haya tickets en ese estado.`,
  });
  return { asunto: ejemplo ? `[PRUEBA] ${asunto}` : asunto, html, vencidos: vencidos.length, porVencer: porVencer.length, total, sinMonto };
}

// ── Envío ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// Lo llama el cron de los lunes. Devuelve { enviado, motivo, ... }. `probar`/`para`: prueba a una sola dirección, aunque la notificación esté apagada.
export async function enviarResumenPorTransferir(sql, { probar = false, para = null, soloVer = false, urlBase = URL_ERP, enviar = enviarCorreo, ahora = new Date(), gql = null, bsaleGet = null } = {}) {
  await asegurarTablaNotificaciones(sql);
  if (!probar && !soloVer && !(await notificacionDebeEnviarse(sql, TIPO_RESUMEN))) return { enviado: false, motivo: 'notificación inactiva' };
  const pendientes = await pendientesPorTransferir(sql, { ahora });
  if (!pendientes.length) return { enviado: false, motivo: 'no hay tickets en "Por transferir"', enPorTransferir: 0 };
  const correo = armarCorreoResumen(await agregarMontos(sql, pendientes, { gql, bsaleGet }), { urlBase });
  if (soloVer) return { enviado: false, asunto: correo.asunto, html: correo.html };
  const destinatarios = probar && para ? [para] : await obtenerSuscriptoresEmail(sql, TIPO_RESUMEN);
  const envios = [];
  for (const d of destinatarios) envios.push({ para: d, ...(await enviar({ para: d, asunto: probar ? `[PRUEBA] ${correo.asunto}` : correo.asunto, html: correo.html })) });
  if (!probar && envios.some((e) => e.enviado !== false)) await marcarNotificacionEnviada(sql, TIPO_RESUMEN, { asunto: correo.asunto, html: correo.html });
  return { enviado: envios.some((e) => e.enviado !== false), vencidos: correo.vencidos, porVencer: correo.porVencer, sinMonto: correo.sinMonto, envios };
}
