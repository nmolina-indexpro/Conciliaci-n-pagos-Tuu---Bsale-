// /lib/tickets-st-semanal.js
// Correo semanal (viernes) de los tickets de Servicio Técnico (notificación 'tickets-st-semanal'): cifras de la semana y un resumen corto de cada ticket que se movió
// en los últimos 7 días; los abiertos sin movimiento van en una tabla aparte. El resumen de cada ticket es el mismo de la ficha (lib/tickets-resumen.js, Gemini).
// Reemplaza para quien lo recibe el aviso por cada respuesta de cliente en esas órdenes (ver lib/tickets-aviso.js). Sin montos.

import { armarCorreo, tarjetas, avisos, tabla, seccion, chip, enlace, vacio, masEnElErp, esc, num, plural, fechaCorta } from './correo-base.js';
import { asegurarTablasTickets, leerTicket, ESTADOS } from './tickets.js';
import { asegurarTablaResumenes, resumenDeTicket } from './tickets-resumen.js';

export const TIPO_ST_SEMANAL = 'tickets-st-semanal';
const DIA = 86400000;
const MAX_FICHAS = 60, MAX_QUIETOS = 40;
const CIERRAN = ESTADOS.servicio_tecnico.filter((e) => e.cierra).map((e) => e.clave);
const TONO_ESTADO = { abierto: 'naranja', designado: 'azul', extension: 'amarillo', por_retirar: 'verde', entregado: 'gris', cerrado: 'gris' };
const etiquetaEstado = (clave) => ESTADOS.servicio_tecnico.find((e) => e.clave === clave)?.etiqueta || clave;

// El correo no lleva montos: si el resumen (o el motivo de ingreso) menciona uno, se tapa.
export const sinMontos = (t) => String(t ?? '').replace(/\$\s?\d[\d.,]*/g, '(monto)').replace(/\b\d{1,3}(?:\.\d{3})+\b/g, '(monto)').replace(/\b\d+\s?(?:lucas|mil pesos|pesos)\b/gi, '(monto)');

// Tickets de la semana (nuevos, cerrados o con movimiento) y abiertos sin movimiento.
export async function leerTicketsSemana(sql, ahora = new Date()) {
  await asegurarTablasTickets(sql);
  const hasta = new Date(ahora).getTime(), desde = hasta - 7 * DIA;
  const { rows } = await sql.query(
    `SELECT t.id, t.numero, t.estado, t.asunto, t.creado_en, t.cerrado_en, t.ultimo_movimiento_en, t.cliente_respondio_en, t.cliente_visto_en,
            c.nombre AS cliente, o.numero_os, o.equipo_tipo, o.marca, o.modelo, o.motivo_ingreso
       FROM tickets t
       LEFT JOIN tk_clientes c ON c.id = t.cliente_id
       LEFT JOIN tk_ordenes_servicio o ON o.ticket_id = t.id
      WHERE t.tipo = 'servicio_tecnico'
        AND (t.creado_en >= $1 OR t.cerrado_en >= $1 OR t.ultimo_movimiento_en >= $1 OR t.estado <> ALL($2::text[]))
      ORDER BY t.ultimo_movimiento_en DESC, t.id DESC`,
    [new Date(desde).toISOString(), CIERRAN],
  );
  const enSemana = (v) => Boolean(v) && new Date(v).getTime() >= desde;
  const todos = rows.map((r) => ({
    ...r,
    abierto: !CIERRAN.includes(r.estado),
    nuevo: enSemana(r.creado_en),
    cerradoSemana: CIERRAN.includes(r.estado) && enSemana(r.cerrado_en),
    movido: enSemana(r.creado_en) || enSemana(r.cerrado_en) || enSemana(r.ultimo_movimiento_en),
    sinVer: !CIERRAN.includes(r.estado) && Boolean(r.cliente_respondio_en) && (!r.cliente_visto_en || new Date(r.cliente_visto_en) < new Date(r.cliente_respondio_en)),
    diasAbierto: Math.max(0, Math.floor((hasta - new Date(r.creado_en).getTime()) / DIA)),
    diasQuieto: Math.max(0, Math.floor((hasta - new Date(r.ultimo_movimiento_en).getTime()) / DIA)),
  }));
  return {
    desde: new Date(desde), hasta: new Date(hasta),
    semana: todos.filter((t) => t.movido),
    quietos: todos.filter((t) => !t.movido && t.abierto).sort((a, b) => b.diasQuieto - a.diasQuieto),
  };
}

// Pone en cada ticket de la semana su resumen de IA (t.resumen). Si la IA falla o se acaba el tiempo, el ticket sale igual con su motivo de ingreso.
export async function resumirTickets(sql, lista, generar, { enParalelo = 5, presupuestoMs = 35000 } = {}) {
  if (!generar || !lista.length) return { conResumen: 0, sinResumen: lista.length };
  await asegurarTablaResumenes(sql);
  const limite = Date.now() + presupuestoMs;
  const cola = lista.slice(0, MAX_FICHAS);
  let conResumen = 0;
  const trabajar = async () => {
    for (let t = cola.shift(); t; t = cola.shift()) {
      if (Date.now() > limite) return;
      try {
        t.resumen = await resumenDeTicket(sql, await leerTicket(sql, t.id), generar);
        conResumen++;
      } catch (e) { console.warn(`[tickets-st-semanal] sin resumen del ticket #${t.numero}: ${e.message}`); }
    }
  };
  await Promise.all(Array.from({ length: enParalelo }, trabajar));
  return { conResumen, sinResumen: lista.length - conResumen };
}

const equipoDe = (t) => [t.equipo_tipo, t.marca, t.modelo].filter(Boolean).join(' ') || t.asunto || 'Sin equipo anotado';
const recorta = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n).trimEnd() + '…' : x; };
const urlTicket = (urlBase, t) => `${urlBase}/tickets.html#t=${encodeURIComponent(t.id)}`;

function fichaTicket(t, urlBase) {
  const r = t.resumen;
  const titulo = r?.titulo || equipoDe(t);
  const hitos = (r?.hitos || []).map((h) => `${h.fecha ? `<b>${esc(h.fecha)}</b> ` : ''}${esc(sinMontos(h.texto))}`).join(' · ');
  const detalle = r
    ? `${hitos ? `<div style="font-size:12.5px;color:#475569;margin-top:4px;">${hitos}</div>` : ''}${r.falta ? `<div style="font-size:12.5px;margin-top:4px;"><b>Falta:</b> ${esc(sinMontos(r.falta))}</div>` : ''}`
    : (t.motivo_ingreso ? `<div style="font-size:12.5px;color:#475569;margin-top:4px;"><b>Motivo de ingreso:</b> ${esc(sinMontos(recorta(t.motivo_ingreso, 160)))}</div>` : '');
  const marcas = [chip(esc(etiquetaEstado(t.estado)), TONO_ESTADO[t.estado] || 'gris'), t.nuevo ? chip('Nuevo', 'azul') : '', t.sinVer ? chip('Respuesta sin ver', 'rojo') : ''].filter(Boolean).join(' ');
  return `<div style="border:1px solid #d3dff3;border-radius:10px;padding:10px 12px;margin:8px 0;">
      <div style="font-size:12px;color:#64748b;">#${esc(t.numero)}${t.numero_os ? ` · OS N° ${esc(t.numero_os)}` : ''}${t.cliente ? ` · ${esc(t.cliente)}` : ''} · ${t.abierto ? `${num(t.diasAbierto)} ${plural(t.diasAbierto, 'día', 'días')} abierto` : `cerrado el ${fechaCorta(t.cerrado_en || t.ultimo_movimiento_en)}`}</div>
      <div style="font-size:14px;font-weight:700;color:#0b2a5b;margin:2px 0 4px;">${esc(sinMontos(recorta(titulo, 120)))}</div>
      <div>${marcas}</div>${detalle}
      <div style="margin-top:5px;font-size:12.5px;">${enlace(urlTicket(urlBase, t), 'Ver ticket')}</div></div>`;
}

export function armarCorreoStSemanal(datos, { urlBase = 'https://erp.indexstore.cl', ejemplo = false } = {}) {
  const { semana, quietos } = datos;
  const periodo = `${fechaCorta(datos.desde)} al ${fechaCorta(datos.hasta)}`;
  const nuevos = semana.filter((t) => t.nuevo).length, cerrados = semana.filter((t) => t.cerradoSemana).length;
  const abiertos = [...semana.filter((t) => t.abierto), ...quietos];
  const porRetirar = abiertos.filter((t) => t.estado === 'por_retirar').length;
  const sinVer = abiertos.filter((t) => t.sinVer).length;
  // Primero lo abierto (lo que hay que hacer) y después lo que se cerró.
  const orden = [...semana.filter((t) => t.abierto), ...semana.filter((t) => !t.abierto)];
  const cuerpo = tarjetas([
    { etiqueta: 'Ingresados', cifra: num(nuevos), sub: 'en la semana', tono: 'azul' },
    { etiqueta: 'Cerrados', cifra: num(cerrados), sub: 'en la semana', tono: 'verde' },
    { etiqueta: 'Abiertos', cifra: num(abiertos.length), sub: 'al día de hoy', tono: 'naranja' },
    { etiqueta: 'Sin movimiento', cifra: num(quietos.length), sub: '7 días o más', tono: quietos.length ? 'rojo' : 'gris' },
  ])
    + avisos([
      sinVer ? { tono: 'rojo', texto: `<b>${num(sinVer)}</b> ${plural(sinVer, 'ticket tiene una respuesta del cliente que nadie ha abierto', 'tickets tienen respuestas de clientes que nadie ha abierto')}.` } : null,
      porRetirar ? { tono: 'amarillo', texto: `<b>${num(porRetirar)}</b> ${plural(porRetirar, 'equipo está listo y espera retiro', 'equipos están listos y esperan retiro')}.` } : null,
    ], sinVer || porRetirar ? 'Requiere atención' : null)
    + (orden.length
      ? seccion('Tickets de la semana', 'Los que ingresaron, se cerraron o tuvieron movimiento; primero los abiertos.', orden.slice(0, MAX_FICHAS).map((t) => fichaTicket(t, urlBase)).join('')
        + (orden.length > MAX_FICHAS ? `<p style="font-size:12px;color:#64748b;">${masEnElErp(orden.length - MAX_FICHAS)}</p>` : ''))
      : vacio('Esta semana no hubo tickets de Servicio Técnico con movimiento.'))
    + (quietos.length
      ? seccion('Abiertos sin movimiento en la semana', 'Los más detenidos primero.', tabla(
        [{ titulo: 'Ticket' }, { titulo: 'Equipo' }, { titulo: 'Estado' }, { titulo: 'Días quieto', alinear: 'right' }],
        quietos.slice(0, MAX_QUIETOS).map((t) => [enlace(urlTicket(urlBase, t), `#${esc(t.numero)}`), esc(sinMontos(recorta(equipoDe(t), 60))), chip(esc(etiquetaEstado(t.estado)), TONO_ESTADO[t.estado] || 'gris'), num(t.diasQuieto)]),
        { pie: quietos.length > MAX_QUIETOS ? masEnElErp(quietos.length - MAX_QUIETOS) : null },
      ))
      : '');
  const html = armarCorreo({
    etiqueta: 'IndexStore · Servicio Técnico',
    titulo: 'Tickets de la semana',
    subtitulo: `Semana del ${periodo}`,
    cuerpo,
    boton: { url: `${urlBase}/tickets.html`, texto: 'Abrir los tickets' },
    leyenda: 'El resumen de cada ticket lo escribe la IA a partir de su conversación; ante una duda, manda lo que dice el ticket. «Sin movimiento» son tickets abiertos sin cambios ni mensajes en 7 días.',
  });
  const asunto = `${ejemplo ? '[PRUEBA] ' : ''}Servicio Técnico, semana del ${periodo}: ${num(nuevos)} ${plural(nuevos, 'ingreso', 'ingresos')}, ${num(abiertos.length)} ${plural(abiertos.length, 'abierto', 'abiertos')}`;
  return { asunto, html, resumen: { nuevos, cerrados, abiertos: abiertos.length, sinMovimiento: quietos.length, deLaSemana: semana.length } };
}
