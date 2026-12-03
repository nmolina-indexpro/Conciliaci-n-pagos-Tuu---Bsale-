// /lib/chat-resumen-correo.js
// Resumen semanal del Chat en vivo (notificación 'chat-resumen-semanal', los viernes). Lee de ch_sesiones / ch_mensajes / ch_ia_registro y arma el correo con el diseño estándar de
// lib/correo-base.js: chats, atendidos, tasa de conversión, leads, perdidos, tiempos, días, ejecutivos, qué buscaron, desde dónde escribieron y el uso del asistente con IA.
// SIN montos, ventas ni costos. La semana va de sábado a viernes (7 días terminando el día del envío) y se compara con los 7 días anteriores.
// Definiciones (también salen en el correo, en «Cómo leerlo»):
//   · Chat con conversación = el cliente escribió al menos un mensaje (se descartan quienes solo abrieron la ventana).
//   · Con necesidad = alcanzó a decir qué buscaba (tipo de producto o consulta).
//   · Conversión = de los chats con necesidad, los que terminaron con un ejecutivo atendiendo o con un lead en Tickets (dejó su WhatsApp o correo).
import { esc, num, plural, tarjetas, avisos, seccion, tabla, datos as tablaDatos, chip, armarCorreo, vacio, MESES_CORTOS } from './correo-base.js';
import { etiquetaTipo, NOMBRE_ASISTENTE } from './chat-bot.js';

export const TIPO_RESUMEN_CHAT = 'chat-resumen-semanal';
export const DIAS_SEMANA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const URL_BASE_ERP = 'https://erp.indexstore.cl';

// ---------------- Fechas (día de Chile, 'AAAA-MM-DD') ----------------
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const fechaCorta = (iso) => { const [, m, d] = iso.split('-'); return `${Number(d)} ${MESES_CORTOS[Number(m) - 1]}`; };
const diaSemanaDe = (iso) => DIAS_SEMANA[new Date(iso + 'T12:00:00Z').getUTCDay()];
// Los 7 días que terminan en `hoy` y los 7 anteriores.
export function rangoResumenChat(hoy) {
  const desde = sumarDias(hoy, -6);
  return { desde, hasta: hoy, previoDesde: sumarDias(desde, -7), previoHasta: sumarDias(desde, -1) };
}

// ---------------- Lectura de la base ----------------
const RANGO = (alias = 's') => `${alias}.creado_en >= ($1::date)::timestamp AT TIME ZONE 'America/Santiago' AND ${alias}.creado_en < (($2::date) + 1)::timestamp AT TIME ZONE 'America/Santiago'`;
const CONV = `EXISTS (SELECT 1 FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor = 'visitante')`;
const NECESIDAD = `s.datos->>'tipo' IS NOT NULL`;
const CONTACTO = `(s.tomado_en IS NOT NULL OR s.ticket_id IS NOT NULL)`;

// Totales de un rango (se usa para la semana y para la anterior).
export async function totalesChat(sql, desde, hasta) {
  const { rows: [t] } = await sql.query(
    `SELECT count(*)::int AS abiertos,
            count(*) FILTER (WHERE ${CONV})::int AS chats,
            count(*) FILTER (WHERE ${CONV} AND ${NECESIDAD})::int AS con_necesidad,
            count(*) FILTER (WHERE s.cola_desde IS NOT NULL)::int AS pidieron_ejecutivo,
            count(*) FILTER (WHERE s.tomado_en IS NOT NULL)::int AS atendidos,
            count(*) FILTER (WHERE s.estado = 'perdido')::int AS perdidos,
            count(*) FILTER (WHERE s.ticket_id IS NOT NULL)::int AS leads,
            count(*) FILTER (WHERE ${CONV} AND ${NECESIDAD} AND ${CONTACTO})::int AS contactados,
            count(*) FILTER (WHERE ${CONV} AND ${NECESIDAD} AND s.cola_desde IS NULL AND s.tomado_en IS NULL AND s.ticket_id IS NULL)::int AS solo_asistente,
            count(*) FILTER (WHERE s.atribucion->>'gclid' IS NOT NULL AND ${CONV})::int AS desde_anuncios,
            count(*) FILTER (WHERE s.atribucion->>'gclid' IS NOT NULL AND ${CONV} AND ${CONTACTO})::int AS anuncios_contactados,
            count(*) FILTER (WHERE s.dispositivo = 'movil' AND ${CONV})::int AS movil,
            round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.primera_respuesta_seg))::numeric)::int AS primera_respuesta_seg,
            round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (s.cerrado_en - s.creado_en))) FILTER (WHERE s.tomado_en IS NOT NULL AND s.cerrado_en IS NOT NULL))::numeric)::int AS duracion_seg
       FROM ch_sesiones s WHERE ${RANGO()}`, [desde, hasta]);
  const { rows: [ia] } = await sql.query(
    `SELECT count(*) FILTER (WHERE r.decision = 'responder')::int AS respondidas,
            count(*) FILTER (WHERE r.decision IN ('escalar', 'escalar_sin_mostrar'))::int AS escaladas,
            count(*) FILTER (WHERE r.decision = 'escalar_sin_mostrar')::int AS descartadas,
            count(*) FILTER (WHERE r.decision = 'error')::int AS errores
       FROM ch_ia_registro r WHERE NOT r.prueba AND ${RANGO('r')}`, [desde, hasta]);
  return { ...t, ia };
}

// Todo lo que lleva el correo de una semana: totales, los de la semana anterior y los desgloses.
export async function leerDatosResumenChat(sql, hoy) {
  const rg = rangoResumenChat(hoy);
  const p = [rg.desde, rg.hasta];
  const [actual, previo, dias, ejecutivos, asistente, tipos, paginas, horas] = await Promise.all([
    totalesChat(sql, rg.desde, rg.hasta), totalesChat(sql, rg.previoDesde, rg.previoHasta),
    sql.query(`SELECT to_char((s.creado_en AT TIME ZONE 'America/Santiago')::date, 'YYYY-MM-DD') AS dia, count(*) FILTER (WHERE ${CONV})::int AS chats,
                      count(*) FILTER (WHERE s.tomado_en IS NOT NULL)::int AS atendidos, count(*) FILTER (WHERE s.estado = 'perdido')::int AS perdidos, count(*) FILTER (WHERE s.ticket_id IS NOT NULL)::int AS leads
                 FROM ch_sesiones s WHERE ${RANGO()} GROUP BY 1 ORDER BY 1`, p),
    sql.query(`SELECT COALESCE(NULLIF(u.nombre, ''), u.email) AS nombre, count(*)::int AS chats, round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.primera_respuesta_seg))::numeric)::int AS primera_respuesta_seg
                 FROM ch_sesiones s JOIN usuarios u ON u.id = s.agente_id WHERE ${RANGO()} AND s.tomado_en IS NOT NULL GROUP BY 1 ORDER BY chats DESC LIMIT 8`, p),
    // El asistente (bot + IA) cuenta como un ejecutivo más: chats en que respondió al cliente (un mensaje suyo DESPUÉS del primero del cliente; el saludo inicial no cuenta),
    // cuántos resolvió solo (sin ejecutivo ni lead) y su primera respuesta (mediana, desde que el cliente escribe).
    sql.query(`SELECT count(*)::int AS chats, count(*) FILTER (WHERE s.cola_desde IS NULL AND s.tomado_en IS NULL AND s.ticket_id IS NULL)::int AS resueltos,
                      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (b.t - v.t))))::numeric)::int AS primera_respuesta_seg
                 FROM ch_sesiones s
                 CROSS JOIN LATERAL (SELECT min(m.creado_en) AS t FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor = 'visitante') v
                 CROSS JOIN LATERAL (SELECT min(m.creado_en) AS t FROM ch_mensajes m WHERE m.sesion_id = s.id AND m.autor = 'bot' AND m.creado_en >= v.t) b
                WHERE ${RANGO()} AND v.t IS NOT NULL AND b.t IS NOT NULL`, p),
    sql.query(`SELECT s.datos->>'tipo' AS tipo, count(*)::int AS chats, count(*) FILTER (WHERE ${CONTACTO})::int AS contactados
                 FROM ch_sesiones s WHERE ${RANGO()} AND ${CONV} AND ${NECESIDAD} GROUP BY 1 ORDER BY chats DESC LIMIT 8`, p),
    sql.query(`SELECT split_part(coalesce(s.pagina_inicial, '(sin dato)'), '?', 1) AS pagina, count(*)::int AS chats, count(*) FILTER (WHERE ${CONTACTO})::int AS contactados
                 FROM ch_sesiones s WHERE ${RANGO()} AND ${CONV} GROUP BY 1 ORDER BY chats DESC LIMIT 5`, p),
    sql.query(`SELECT extract(hour FROM s.creado_en AT TIME ZONE 'America/Santiago')::int AS hora, count(*)::int AS chats, count(*) FILTER (WHERE s.estado = 'perdido')::int AS perdidos
                 FROM ch_sesiones s WHERE ${RANGO()} AND ${CONV} GROUP BY 1 ORDER BY chats DESC, hora LIMIT 3`, p),
  ]);
  return { ...rg, hoy, actual, previo, dias: dias.rows, ejecutivos: ejecutivos.rows, asistente: asistente.rows[0] || { chats: 0, resueltos: 0, primera_respuesta_seg: null }, tipos: tipos.rows, paginas: paginas.rows, horas: horas.rows };
}

// ---------------- Presentación ----------------
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
const fmtPct = (v) => (v == null ? '—' : `${v}%`);
const fmtSeg = (s) => { if (s == null) return '—'; const n = Math.round(s); return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${String(n % 60).padStart(2, '0')} s`; };
const rutaDe = (u) => { const t = String(u || '').replace(/^https?:\/\/[^/]+/, ''); return t || '/'; };
// Cambio contra la semana anterior: chip verde/rojo según convenga (masEsMejor=false para «perdidos» o «tiempos»).
function cambio(actual, previo, { masEsMejor = true, esPct = false } = {}) {
  if (previo == null || actual == null) return '<span style="color:#64748b;">sin semana anterior para comparar</span>';
  if (esPct) {
    const d = actual - previo;
    if (d === 0) return '<span style="color:#64748b;">igual que la semana anterior</span>';
    return `${chip(`${d > 0 ? '+' : '−'}${Math.abs(d)} pts`, (d > 0) === masEsMejor ? 'verde' : 'rojo')} <span style="color:#64748b;">vs ${fmtPct(previo)}</span>`;
  }
  if (previo === 0) return actual === 0 ? '<span style="color:#64748b;">igual que la semana anterior</span>' : `${chip('nuevo', 'azul')} <span style="color:#64748b;">la semana anterior: 0</span>`;
  const d = Math.round(((actual - previo) / previo) * 100);
  if (d === 0) return '<span style="color:#64748b;">igual que la semana anterior</span>';
  return `${chip(`${d > 0 ? '+' : '−'}${Math.abs(d)}%`, (d > 0) === masEsMejor ? 'verde' : 'rojo')} <span style="color:#64748b;">vs ${num(previo)}</span>`;
}

// Cifras derivadas de un total (conversión, atención…): en un solo lugar para que el correo y las pruebas usen lo mismo.
export function derivadas(t) {
  return {
    conversion: pct(t.contactados, t.con_necesidad), atencion: pct(t.atendidos, t.pidieron_ejecutivo), perdidasPct: pct(t.perdidos, t.pidieron_ejecutivo),
    anunciosConversion: pct(t.anuncios_contactados, t.desde_anuncios), solo: pct(t.solo_asistente, t.con_necesidad),
  };
}

export function armarResumenChatSemanal(d, { urlBase = URL_BASE_ERP, ejemplo = false } = {}) {
  const a = d.actual, p = d.previo, da = derivadas(a), dp = derivadas(p);
  const hayIA = (a.ia.respondidas + a.ia.escaladas + a.ia.errores) > 0;
  const kpis1 = tarjetas([
    { etiqueta: 'Chats con conversación', cifra: num(a.chats), sub: `${cambio(a.chats, p.chats)}${a.abiertos > a.chats ? `<br>${num(a.abiertos - a.chats)} solo abrieron la ventana` : ''}`, tono: 'azul' },
    { etiqueta: 'Atendidos por un ejecutivo', cifra: num(a.atendidos), sub: a.pidieron_ejecutivo ? `${fmtPct(da.atencion)} de los ${num(a.pidieron_ejecutivo)} que pidieron uno<br>${cambio(a.atendidos, p.atendidos)}` : cambio(a.atendidos, p.atendidos), tono: 'verde' },
    { etiqueta: 'Tasa de conversión', cifra: fmtPct(da.conversion), sub: `${num(a.contactados)} de ${num(a.con_necesidad)} chats con necesidad<br>${cambio(da.conversion, dp.conversion, { esPct: true })}`, tono: 'verde' },
    { etiqueta: 'Leads en Tickets', cifra: num(a.leads), sub: cambio(a.leads, p.leads), tono: 'azul' },
  ]);
  const kpis2 = tarjetas([
    { etiqueta: 'Perdidos', cifra: num(a.perdidos), sub: `nadie los tomó a tiempo${a.pidieron_ejecutivo ? ` (${fmtPct(da.perdidasPct)} de los que pidieron uno)` : ''}<br>${cambio(a.perdidos, p.perdidos, { masEsMejor: false })}`, tono: a.perdidos > 0 ? 'naranja' : 'gris' },
    { etiqueta: 'Primera respuesta', cifra: fmtSeg(a.primera_respuesta_seg), sub: `mediana, desde que entra a la cola<br>${a.primera_respuesta_seg != null && p.primera_respuesta_seg != null ? cambio(a.primera_respuesta_seg, p.primera_respuesta_seg, { masEsMejor: false }) : 'sin datos de comparación'}`, tono: 'gris' },
    { etiqueta: 'Resueltos por el asistente', cifra: num(a.solo_asistente), sub: `${fmtPct(da.solo)} de los chats con necesidad, sin ejecutivo ni lead`, tono: 'gris' },
    { etiqueta: 'Desde anuncios de Google', cifra: num(a.desde_anuncios), sub: a.desde_anuncios ? `${num(a.anuncios_contactados)} terminaron en contacto (${fmtPct(da.anunciosConversion)})` : 'ningún chat llegó por un anuncio', tono: 'gris' },
  ]);

  // Lo que destaca / requiere atención (solo lo que aplica esta semana).
  const notas = [];
  if (a.chats === 0) notas.push({ tono: 'gris', texto: '<b>Esta semana no hubo conversaciones en el chat.</b> Si el chat está publicado, revisa que el widget se vea en el sitio y que tenga visitas.' });
  if (a.perdidos > 0) notas.push({ tono: 'naranja', texto: `<b>${num(a.perdidos)} ${plural(a.perdidos, 'chat se perdió', 'chats se perdieron')}:</b> el cliente pidió un ejecutivo y nadie lo tomó. ${d.horas.some((h) => h.perdidos > 0) ? `Pasó sobre todo a las ${d.horas.filter((h) => h.perdidos > 0).map((h) => String(h.hora).padStart(2, '0') + ':00').join(' y ')}.` : ''} Quedaron como lead cuando dejaron su contacto.` });
  if (a.primera_respuesta_seg != null && a.primera_respuesta_seg > 60) notas.push({ tono: 'amarillo', texto: `<b>La primera respuesta de un ejecutivo tardó ${fmtSeg(a.primera_respuesta_seg)} (mediana).</b> Pasado el minuto el cliente suele irse: conviene tener la pestaña del Chat abierta y en Disponible.` });
  if (da.conversion != null && dp.conversion != null && Math.abs(da.conversion - dp.conversion) >= 5) notas.push({ tono: da.conversion > dp.conversion ? 'verde' : 'rojo', texto: `<b>La conversión ${da.conversion > dp.conversion ? 'subió' : 'bajó'} ${Math.abs(da.conversion - dp.conversion)} puntos</b> (de ${fmtPct(dp.conversion)} a ${fmtPct(da.conversion)}).` });
  const mejor = [...d.dias].sort((x, y) => y.chats - x.chats)[0];
  if (mejor && mejor.chats > 0 && a.chats >= 5) notas.push({ tono: 'azul', texto: `<b>El día con más conversaciones fue el ${diaSemanaDe(mejor.dia)} ${fechaCorta(mejor.dia)}</b> (${num(mejor.chats)} ${plural(mejor.chats, 'chat', 'chats')}).` });
  if (a.ia.errores > 0) notas.push({ tono: 'rojo', texto: `<b>El asistente con IA falló ${num(a.ia.errores)} ${plural(a.ia.errores, 'vez', 'veces')}.</b> En esos casos respondió el flujo guiado. Revisa el cupo y el saldo de Gemini.` });
  if (a.ia.descartadas > 0) notas.push({ tono: 'amarillo', texto: `<b>La revisión automática descartó ${num(a.ia.descartadas)} ${plural(a.ia.descartadas, 'respuesta', 'respuestas')} de la IA</b> por no poder verificar un precio, enlace u horario; el cliente pasó a un ejecutivo. Las notas internas de esos chats dicen cuál fue el dato.` });

  // Día por día (los 7 días, aunque no haya chats)
  const porDia = new Map(d.dias.map((x) => [x.dia, x]));
  const filasDias = Array.from({ length: 7 }, (_, i) => { const iso = sumarDias(d.desde, i); const x = porDia.get(iso) || { chats: 0, atendidos: 0, perdidos: 0, leads: 0 }; return [`${diaSemanaDe(iso)} ${fechaCorta(iso)}`, num(x.chats), num(x.atendidos), num(x.perdidos), num(x.leads)]; });
  const tablaDias = tabla([{ titulo: 'Día' }, { titulo: 'Chats', alinear: 'right', ancho: 70 }, { titulo: 'Atendidos', alinear: 'right', ancho: 85 }, { titulo: 'Perdidos', alinear: 'right', ancho: 80 }, { titulo: 'Leads', alinear: 'right', ancho: 70 }], filasDias);
  // El asistente va como una fila aparte, al final, para que se compare con las personas.
  const asist = d.asistente || { chats: 0, resueltos: 0, primera_respuesta_seg: null };
  const filasEjec = d.ejecutivos.map((e) => [esc(e.nombre), num(e.chats), fmtSeg(e.primera_respuesta_seg)]);
  if (asist.chats > 0) filasEjec.push([`${esc(NOMBRE_ASISTENTE)} <span style="color:#64748b;">(bot) · resolvió solo ${num(asist.resueltos)}</span>`, num(asist.chats), fmtSeg(asist.primera_respuesta_seg)]);
  const tablaEjec = filasEjec.length
    ? tabla([{ titulo: 'Ejecutivo' }, { titulo: 'Chats atendidos', alinear: 'right', ancho: 120 }, { titulo: '1ª respuesta (mediana)', alinear: 'right', ancho: 150 }], filasEjec)
    : vacio('Ningún ejecutivo ni el asistente atendieron chats esta semana.');
  const tablaTipos = d.tipos.length
    ? tabla([{ titulo: 'Qué necesitaban' }, { titulo: 'Chats', alinear: 'right', ancho: 70 }, { titulo: 'Con contacto', alinear: 'right', ancho: 100 }, { titulo: 'Conversión', alinear: 'right', ancho: 90 }], d.tipos.map((t) => [esc(etiquetaTipo(t.tipo) || t.tipo), num(t.chats), num(t.contactados), fmtPct(pct(t.contactados, t.chats))]))
    : vacio('Todavía no hay chats con una necesidad identificada.');
  const tablaPaginas = d.paginas.length
    ? tabla([{ titulo: 'Página donde empezó el chat' }, { titulo: 'Chats', alinear: 'right', ancho: 70 }, { titulo: 'Con contacto', alinear: 'right', ancho: 100 }], d.paginas.map((x) => [esc(rutaDe(x.pagina).slice(0, 70)), num(x.chats), num(x.contactados)]))
    : '';
  const horas = d.horas.length ? d.horas.map((h) => `${String(h.hora).padStart(2, '0')}:00 (${num(h.chats)})`).join(' · ') : '—';
  const cel = a.chats ? Math.round((a.movil / a.chats) * 100) : null;
  const sobreEllos = tablaDatos([
    ['Horas con más chats', esc(horas)], ['Desde celular', cel == null ? '' : `${cel}% de los chats`], ['Duración de un chat atendido', a.duracion_seg != null ? `${fmtSeg(a.duracion_seg)} (mediana)` : ''],
  ]);
  const bloqueIA = hayIA
    ? seccion('Asistente con IA', 'Lo que respondió solo y lo que pasó a una persona (no cuenta el probador).', tarjetas([
      { etiqueta: 'Respuestas que dio solo', cifra: num(a.ia.respondidas), tono: 'verde' }, { etiqueta: 'Pasó a una persona', cifra: num(a.ia.escaladas), tono: 'gris' },
      { etiqueta: 'Descartadas por la revisión', cifra: num(a.ia.descartadas), tono: a.ia.descartadas ? 'amarillo' : 'gris' }, { etiqueta: 'Errores', cifra: num(a.ia.errores), tono: a.ia.errores ? 'rojo' : 'gris' }]))
    : '';

  const cuerpo = kpis1 + kpis2 + avisos(notas, notas.length ? 'Lo que destaca' : null) +
    seccion('Día por día', 'Los 7 días de la semana (sábado a viernes).', tablaDias) +
    seccion('Ejecutivos', 'Quién atendió los chats (personas y el asistente) y qué tan rápido respondió. El asistente cuenta los chats en que le respondió al cliente.', tablaEjec) +
    seccion('Qué buscaban los clientes', 'Chats en que el cliente dijo qué necesitaba y cuántos terminaron en contacto.', tablaTipos) +
    (tablaPaginas ? seccion('Desde dónde escribieron', 'Las 5 páginas donde más empezaron chats.', tablaPaginas + '<div style="height:10px"></div>' + sobreEllos) : (sobreEllos ? seccion('Otros datos', '', sobreEllos) : '')) +
    bloqueIA;

  const rango = `${diaSemanaDe(d.desde)} ${fechaCorta(d.desde)} al ${diaSemanaDe(d.hasta)} ${fechaCorta(d.hasta)}`;
  const html = armarCorreo({
    etiqueta: 'IndexStore · Chat en vivo',
    titulo: 'Resumen semanal del chat web (ex Zoho SalesIQ)',
    subtitulo: `${esc(rango)}${ejemplo ? ' · EJEMPLO' : ''}`,
    cuerpo,
    boton: { url: `${urlBase}/chat-en-vivo.html`, texto: 'Ver las métricas del chat en el ERP' },
    leyenda: '«Chats con conversación» son los que escribieron al menos un mensaje (no cuentan quienes solo abrieron la ventana). «Chats con necesidad» son los que alcanzaron a decir qué buscaban. '
      + '<b>La conversión es la parte de esos chats que terminó con un ejecutivo atendiendo o con un lead en Tickets</b> (dejó su WhatsApp o correo); todavía no mide la compra. Se compara con los 7 días anteriores. '
      + 'Sale los viernes a la tarde, con los datos de sábado a viernes.',
  });
  const asunto = `Resumen semanal del chat web (ex Zoho SalesIQ) · ${num(a.chats)} ${plural(a.chats, 'chat', 'chats')}, ${num(a.atendidos)} ${plural(a.atendidos, 'atendido', 'atendidos')}${da.conversion != null ? `, conversión ${da.conversion}%` : ''} · ${fechaCorta(d.desde)} al ${fechaCorta(d.hasta)}${ejemplo ? ' · EJEMPLO' : ''}`;
  return { asunto, html, resumen: { desde: d.desde, hasta: d.hasta, chats: a.chats, atendidos: a.atendidos, perdidos: a.perdidos, leads: a.leads, conversion: da.conversion } };
}

// Datos de ejemplo para revisar el diseño (y para el botón «Enviar prueba» cuando la semana no tiene chats).
export function ejemploResumenChat(hoy) {
  const rg = rangoResumenChat(hoy);
  const dia = (i, chats, atendidos, perdidos, leads) => ({ dia: sumarDias(rg.desde, i), chats, atendidos, perdidos, leads });
  return { ...rg, hoy,
    actual: { abiertos: 61, chats: 48, con_necesidad: 41, pidieron_ejecutivo: 27, atendidos: 22, perdidos: 5, leads: 17, contactados: 29, solo_asistente: 12, desde_anuncios: 14, anuncios_contactados: 9, movil: 31, primera_respuesta_seg: 38, duracion_seg: 412,
      ia: { respondidas: 63, escaladas: 19, descartadas: 4, errores: 1 } },
    previo: { abiertos: 52, chats: 41, con_necesidad: 36, pidieron_ejecutivo: 24, atendidos: 17, perdidos: 7, leads: 14, contactados: 21, solo_asistente: 13, desde_anuncios: 10, anuncios_contactados: 5, movil: 24, primera_respuesta_seg: 52, duracion_seg: 380, ia: { respondidas: 0, escaladas: 0, descartadas: 0, errores: 0 } },
    dias: [dia(0, 6, 3, 1, 2), dia(1, 0, 0, 0, 0), dia(2, 9, 4, 1, 3), dia(3, 11, 5, 0, 4), dia(4, 8, 3, 2, 3), dia(5, 7, 4, 1, 3), dia(6, 7, 3, 0, 2)],
    ejecutivos: [{ nombre: 'Ejecutivo 1', chats: 9, primera_respuesta_seg: 31 }, { nombre: 'Ejecutivo 2', chats: 8, primera_respuesta_seg: 36 }, { nombre: 'Ejecutivo 3', chats: 5, primera_respuesta_seg: 52 }],
    asistente: { chats: 39, resueltos: 12, primera_respuesta_seg: 3 },
    tipos: [{ tipo: 'pantalla', chats: 14, contactados: 11 }, { tipo: 'cargador', chats: 10, contactados: 7 }, { tipo: 'bateria', chats: 8, contactados: 6 }, { tipo: 'servicio_tecnico', chats: 4, contactados: 3 }, { tipo: 'postventa', chats: 3, contactados: 2 }, { tipo: 'otra', chats: 2, contactados: 0 }],
    paginas: [{ pagina: 'https://www.indexstore.cl/collections/pantallas-notebook', chats: 12, contactados: 9 }, { pagina: 'https://www.indexstore.cl/', chats: 11, contactados: 6 }, { pagina: 'https://www.indexstore.cl/collections/cargadores-notebook', chats: 8, contactados: 6 }, { pagina: 'https://www.indexstore.cl/products/bateria-asus-x571gd', chats: 5, contactados: 4 }, { pagina: 'https://www.indexstore.cl/pages/postventa', chats: 3, contactados: 2 }],
    horas: [{ hora: 11, chats: 9, perdidos: 1 }, { hora: 16, chats: 8, perdidos: 2 }, { hora: 12, chats: 7, perdidos: 0 }] };
}
