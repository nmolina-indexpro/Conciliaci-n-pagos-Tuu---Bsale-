// /lib/wa-toques-diagnostico.js
// ══════════════════════════════════════════════════════════════════════
// Por qué un toque al botón de WhatsApp no termina en mensaje (toques de anuncios de Google, tabla wa_clics_ads).
// ══════════════════════════════════════════════════════════════════════
// La tabla de «Últimos toques» cuenta TOQUES; una persona que toca dos veces porque WhatsApp no abrió cuenta dos y sale como «sin mensaje».
// Aquí se mide por PERSONA (el mismo clic de anuncio = el mismo identificador de Google) y se separan las causas que el sistema sí puede ver:
//   - personas que tocaron varias veces (señal de que el primer toque no abrió WhatsApp, o dudaron),
//   - toques recientes que todavía pueden terminar en mensaje (menos de 60 minutos),
//   - conversaciones nuevas cuyo primer mensaje llegó SIN código «ref» (el cliente lo borró, o vino por otro botón): el vínculo no las ve,
//   - en qué franja del día y en qué página se pierden más.
// Solo cantidades; sin identificadores de clic ni datos de personas.

import { asegurarTablaWaClicsAds } from './whatsapp-ads-conversiones.js';
import { asegurarTablaWhatsapp } from './db.js';

const ZONA = 'America/Santiago';
export const MINUTOS_EN_ESPERA = 60;
// Textos que el sitio precarga en el mensaje: si un primer mensaje sin código los trae, casi seguro salió de un botón del sitio.
export const TEXTO_DEL_SITIO = '(marca y modelo|quiero consultar por este producto|necesito ayuda con mi notebook|etiqueta de mi notebook|quiero cotizar|quiero pedir)';
export const CON_CODIGO = 'ref[[:space:]:#-]{0,3}[A-Za-z0-9]{6}';

export const FRANJAS = [
  { clave: 'madrugada', nombre: '00:00 a 08:59', desde: 0, hasta: 8 },
  { clave: 'manana', nombre: '09:00 a 13:59', desde: 9, hasta: 13 },
  { clave: 'tarde', nombre: '14:00 a 18:59', desde: 14, hasta: 18 },
  { clave: 'noche', nombre: '19:00 a 23:59', desde: 19, hasta: 23 },
];

const pct = (a, b) => (b > 0 ? a / b : null);

export async function diagnosticoToquesAds(sql, desde, hasta) {
  await asegurarTablaWaClicsAds(sql);
  await asegurarTablaWhatsapp(sql);
  const dia = `(creado_en AT TIME ZONE '${ZONA}')::date BETWEEN $1::date AND $2::date`;
  const p = [desde, hasta];
  const base = `SELECT creado_en, mensaje_id, pagina, COALESCE(gclid, gbraid, wbraid, codigo) AS persona FROM wa_clics_ads WHERE ${dia}`;

  const [per] = (await sql.query(
    `WITH t AS (${base}), g AS (
       SELECT persona, count(*) AS toques, count(mensaje_id) AS mensajes, max(creado_en) AS ultimo FROM t GROUP BY persona)
     SELECT count(*)::int AS personas,
            count(*) FILTER (WHERE mensajes > 0)::int AS con_mensaje,
            count(*) FILTER (WHERE toques > 1)::int AS con_varios_toques,
            count(*) FILTER (WHERE toques > 1 AND mensajes > 0)::int AS varios_y_escribieron,
            count(*) FILTER (WHERE toques > 1 AND mensajes = 0)::int AS varios_sin_mensaje,
            count(*) FILTER (WHERE mensajes = 0 AND ultimo > now() - make_interval(mins => ${MINUTOS_EN_ESPERA}))::int AS en_espera,
            coalesce(sum(toques - 1) FILTER (WHERE toques > 1), 0)::int AS toques_repetidos
     FROM g`, p)).rows;

  const horas = (await sql.query(
    `WITH t AS (${base}), h AS (SELECT EXTRACT(HOUR FROM creado_en AT TIME ZONE '${ZONA}')::int AS hora, mensaje_id FROM t)
     SELECT hora, count(*)::int AS toques, count(mensaje_id)::int AS con_mensaje FROM h GROUP BY 1`, p)).rows;
  const por_franja = FRANJAS.map((f) => {
    const x = horas.filter((h) => h.hora >= f.desde && h.hora <= f.hasta);
    const toques = x.reduce((a, h) => a + h.toques, 0), con_mensaje = x.reduce((a, h) => a + h.con_mensaje, 0);
    return { clave: f.clave, franja: f.nombre, toques, con_mensaje, tasa: pct(con_mensaje, toques) };
  }).filter((f) => f.toques);

  const por_pagina = (await sql.query(
    `WITH t AS (${base}) SELECT coalesce(pagina, '(sin página)') AS pagina, count(DISTINCT persona)::int AS personas,
            count(DISTINCT persona) FILTER (WHERE mensaje_id IS NOT NULL)::int AS con_mensaje, count(*)::int AS toques
     FROM t GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`, p)).rows.map((x) => ({ ...x, tasa: pct(x.con_mensaje, x.personas) }));

  // Conversaciones nuevas (no de pruebas internas) y si su primer mensaje trajo el código.
  const [nuevas] = (await sql.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE coalesce(texto, '') ~* '${CON_CODIGO}')::int AS con_codigo,
            count(*) FILTER (WHERE coalesce(texto, '') !~* '${CON_CODIGO}')::int AS sin_codigo,
            count(*) FILTER (WHERE coalesce(texto, '') !~* '${CON_CODIGO}' AND coalesce(texto, '') ~* '${TEXTO_DEL_SITIO}')::int AS sin_codigo_texto_sitio
     FROM (
       SELECT DISTINCT ON (c.id) c.id, m.contenido_texto AS texto
       FROM whatsapp_conversaciones c
       JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
       JOIN whatsapp_mensajes m ON m.conversacion_id = c.id AND m.direccion = 'in'
       WHERE (c.iniciada_en AT TIME ZONE '${ZONA}')::date BETWEEN $1::date AND $2::date
       ORDER BY c.id, m.marca_tiempo ASC, m.id ASC) x`, p)).rows;

  return {
    desde, hasta, minutos_en_espera: MINUTOS_EN_ESPERA,
    personas: { ...per, tasa_con_mensaje: pct(per.con_mensaje, per.personas) },
    por_franja, por_pagina,
    conversaciones_nuevas: nuevas,
  };
}
