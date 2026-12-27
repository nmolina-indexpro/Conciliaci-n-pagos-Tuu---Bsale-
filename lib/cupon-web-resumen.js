// /lib/cupon-web-resumen.js
// Notificación 'cupon-web-semanal': los lunes a las 14:00 (Chile), resultados del cupón de envío gratis de la semana anterior (lunes a domingo).
// La dispara el cron del cupón (cada 15 min), así la hora no se corre con el cambio de horario. Sin montos (regla de las notificaciones): la venta se ve en el ERP.
import { asegurarTablaNotificaciones } from './db.js';
import { obtenerSuscriptoresEmail, notificacionDebeEnviarse, marcarNotificacionEnviada } from './notificaciones.js';
import { armarCorreo, tarjetas, tabla, seccion, vacio, esc, num, hoyChile, fechaLarga } from './correo-base.js';
import { asegurarTablaCuponWeb, cruzarPedidos, pedidosDesde } from './cupon-web.js';

export const TIPO = 'cupon-web-semanal';
const URL_PANEL = 'https://erp.indexstore.cl/sitio-web.html#cupon';
const INTERNOS = /@(indexstore\.cl|indexpro\.cl|daxis\.cl)$/;

const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Lunes y domingo de la última semana completa, en fechas de Chile.
export function semanaAnterior(ahora = Date.now()) {
  const hoy = hoyChile(ahora);
  const diaSemana = (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7; // 0 = lunes
  const desde = sumarDias(hoy, -diaSemana - 7);
  return { desde, hasta: sumarDias(desde, 6) };
}

// Lunes desde las 14:00, hora de Chile.
export function esHoraDeEnvio(ahora = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ahora)).map((x) => [x.type, x.value]));
  return p.weekday === 'Mon' && Number(p.hour) >= 14;
}

export async function datosSemana(sql, { desde, hasta }) {
  const { rows } = await sql`SELECT correo, creado_en, recordatorio_en, usado_en, pedido, pedido_en, pedido_sin_cupon FROM cupon_web ORDER BY creado_en`;
  const { rows: vistas } = await sql`SELECT COALESCE(SUM(n), 0)::int AS n FROM cupon_web_vistas WHERE dia BETWEEN ${desde} AND ${hasta}`;
  const en = (v) => { if (!v) return false; const d = hoyChile(v); return d >= desde && d <= hasta; };
  const reales = rows.filter((f) => !INTERNOS.test(f.correo));
  const nuevos = reales.filter((f) => en(f.creado_en));
  const usados = reales.filter((f) => f.usado_en && en(f.pedido_en || f.usado_en));
  return {
    vistas: vistas[0]?.n || 0,
    correos: nuevos.length,
    usados: usados.length,
    trasRecordatorio: usados.filter((f) => f.recordatorio_en && new Date(f.pedido_en || f.usado_en) > new Date(f.recordatorio_en)).length,
    recordatorios: reales.filter((f) => en(f.recordatorio_en)).length,
    sinCupon: nuevos.filter((f) => !f.usado_en && f.pedido_sin_cupon).length,
    pedidos: usados.filter((f) => f.pedido).map((f) => ({ pedido: f.pedido, dia: hoyChile(f.pedido_en) })),
  };
}

export function correoResumen(semana, actual, anterior) {
  const pct = (a, b) => (b && a <= b ? `${Math.round((a / b) * 100)} %` : '—');
  const antes = (clave) => `Semana anterior: ${num(anterior[clave])}`;
  const cuerpo = tarjetas([
    { etiqueta: 'Vieron la ventana', cifra: num(actual.vistas), sub: antes('vistas') },
    { etiqueta: 'Dejaron su correo', cifra: num(actual.correos), sub: antes('correos') },
    { etiqueta: 'Usaron el cupón', cifra: num(actual.usados), sub: antes('usados'), tono: actual.usados ? 'verde' : 'azul' },
    { etiqueta: 'Compraron sin usarlo', cifra: num(actual.sinCupon), sub: antes('sinCupon') },
  ])
    + seccion('Cómo avanzó', '', tabla([{ titulo: 'Paso' }, { titulo: 'Resultado', alinear: 'right' }], [
      ['De quienes vieron la ventana, dejaron su correo', pct(actual.correos, actual.vistas)],
      ['De quienes dejaron su correo, usaron el cupón', pct(actual.usados, actual.correos)],
      ['Recordatorios de 12 horas enviados', num(actual.recordatorios)],
      ['Cupones usados después del recordatorio', num(actual.trasRecordatorio)],
    ]))
    + (actual.pedidos.length
      ? seccion('Pedidos con cupón', '', tabla([{ titulo: 'Pedido' }, { titulo: 'Fecha', alinear: 'right' }], actual.pedidos.slice(0, 15).map((p) => [esc(p.pedido), fechaLarga(p.dia)]),
        { pie: actual.pedidos.length > 15 ? `… y ${num(actual.pedidos.length - 15)} más en el ERP.` : null }))
      : vacio('Esta semana no hubo pedidos con cupón.'));
  const rango = `${fechaLarga(semana.desde)} al ${fechaLarga(semana.hasta)}`;
  return {
    asunto: `Cupón de envío gratis · semana del ${rango}`,
    html: armarCorreo({
      etiqueta: 'IndexStore · Sitio web', titulo: 'Cupón de envío gratis', subtitulo: `Semana del ${rango}`, cuerpo,
      boton: { url: URL_PANEL, texto: 'Ver en el ERP · Cupón de envío' },
      leyenda: 'Semana de lunes a domingo. No cuentan las direcciones del equipo. Los porcentajes aparecen con «—» cuando no hay base para calcularlos.',
    }),
  };
}

export async function armarResumen(sql, { ahora = Date.now(), pedidos = pedidosDesde } = {}) {
  await asegurarTablaCuponWeb(sql);
  try {
    const { rows } = await sql`SELECT MIN(creado_en) AS desde FROM cupon_web WHERE pedido IS NULL`;
    if (rows[0]?.desde) await cruzarPedidos(sql, await pedidos(rows[0].desde));
  } catch (err) {
    console.error('cupon-web resumen, pedidos:', String(err.message || err).slice(0, 200)); // se envía con lo último guardado
  }
  const semana = semanaAnterior(ahora);
  const previa = { desde: sumarDias(semana.desde, -7), hasta: sumarDias(semana.hasta, -7) };
  return correoResumen(semana, await datosSemana(sql, semana), await datosSemana(sql, previa));
}

// Lo llama el cron del cupón: envía una sola vez, el lunes desde las 14:00.
export async function resumenSiToca(sql, { enviarCorreo, ahora = Date.now() }) {
  if (!esHoraDeEnvio(ahora)) return null;
  await asegurarTablaNotificaciones(sql);
  if (!(await notificacionDebeEnviarse(sql, TIPO))) return null;
  const { rows } = await sql`SELECT ultimo_envio_en FROM notificaciones_config WHERE tipo = ${TIPO}`;
  if (rows[0]?.ultimo_envio_en && hoyChile(rows[0].ultimo_envio_en) === hoyChile(ahora)) return null;
  const destinatarios = await obtenerSuscriptoresEmail(sql, TIPO);
  if (!destinatarios.length) return null;
  const { asunto, html } = await armarResumen(sql, { ahora });
  let enviados = 0;
  for (const para of destinatarios) if ((await enviarCorreo({ para, asunto, html }))?.enviado !== false) enviados++;
  if (enviados) await marcarNotificacionEnviada(sql, TIPO, { asunto, html });
  return { enviados };
}

// «Enviar prueba» de Usuarios > Notificaciones (?probar=1&para=): solo a quien lo pidió, sin marcar el envío.
export async function manejarCuponWebResumenPrueba(req, res, { getSql, enviarCorreo }) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || (req.headers.authorization || '') !== `Bearer ${secreto}`) return res.status(401).json({ error: 'No autorizado' });
  const para = String(req.query.para || '');
  if (req.query.probar !== '1' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(para)) return res.status(400).json({ error: 'Solo envío de prueba' });
  const { asunto, html } = await armarResumen(await getSql());
  const envio = await enviarCorreo({ para, asunto: `[PRUEBA] ${asunto}`, html });
  return res.status(200).json({ ok: envio?.enviado !== false, enviado: envio?.enviado !== false, motivo: envio?.motivo });
}
