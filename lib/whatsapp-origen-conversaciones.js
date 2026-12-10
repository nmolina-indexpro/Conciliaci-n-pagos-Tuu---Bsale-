// /lib/whatsapp-origen-conversaciones.js
// ══════════════════════════════════════════════════════════════════════
// De qué se compone el total de conversaciones de la Analítica de WhatsApp.
// ══════════════════════════════════════════════════════════════════════
// El gráfico «Evolución temporal» cuenta TODAS las filas de whatsapp_conversaciones del período, y una «conversación» es una sesión por contacto: si pasan más
// de 24 horas sin ningún mensaje, el siguiente abre otra. Por eso el total mezcla cosas muy distintas, y aquí se separan (cada conversación cae en UN solo grupo,
// en este orden de prioridad):
//   prueba      número de la lista de prueba del bot o contacto de demostración (no es un cliente);
//   vacia       sin ningún mensaje (la crea el botón «Contactar por WhatsApp» de Tickets: no envía nada);
//   equipo      el primer mensaje lo mandamos nosotros (desde el celular o el ERP): seguimientos y respuestas a quien contactó por otro canal;
//   recontacto  el cliente escribió primero y ese número ya tenía otra conversación con mensajes antes (volvió tras 24 h sin actividad);
//   nuevo       el cliente escribió primero y es la primera conversación con mensajes de ese número.
// A las dos de «cliente escribió primero» se les agrega de dónde vino: anuncio de Meta, sitio (código «ref», botón del sitio o texto que el sitio precarga) o sin origen.
// Solo cantidades; no se devuelve ningún dato de personas.

import { CON_CODIGO, TEXTO_DEL_SITIO } from './wa-toques-diagnostico.js';

const ZONA = 'America/Santiago';
export const GRUPOS = ['nuevo', 'recontacto', 'equipo', 'vacia', 'prueba'];
export const ORIGENES = ['anuncio', 'sitio', 'sin_origen'];

const vacio = () => ({ total: 0, prueba: 0, vacia: 0, equipo: 0, nuevo: 0, recontacto: 0, anuncio: 0, sitio: 0, sin_origen: 0 });

// Suma las filas (bucket, grupo, origen, n) del SQL en un resumen del período y una serie por bucket. Pura: se prueba sin base de datos.
export function armarDesgloseOrigen(filas) {
  const resumen = { ...vacio(), por_origen: { nuevo: { anuncio: 0, sitio: 0, sin_origen: 0 }, recontacto: { anuncio: 0, sitio: 0, sin_origen: 0 } } };
  const buckets = new Map();
  for (const f of filas || []) {
    const n = Number(f.n) || 0;
    if (!n || !GRUPOS.includes(f.grupo)) continue;
    const clave = new Date(f.bucket).getTime();
    if (!buckets.has(clave)) buckets.set(clave, { fecha: f.bucket, ...vacio() });
    const b = buckets.get(clave);
    for (const x of [resumen, b]) {
      x.total += n;
      x[f.grupo] += n;
      if ((f.grupo === 'nuevo' || f.grupo === 'recontacto') && ORIGENES.includes(f.origen)) x[f.origen] += n;
    }
    if ((f.grupo === 'nuevo' || f.grupo === 'recontacto') && ORIGENES.includes(f.origen)) resumen.por_origen[f.grupo][f.origen] += n;
  }
  const serie = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  return { resumen, serie };
}

// agrupacion: 'day' | 'week' | 'month' (la misma del gráfico). desde / hasta: límites del período (hasta exclusivo). numerosPrueba: lista de prueba del bot.
export async function desgloseOrigenConversaciones(sql, { desde, hasta, agrupacion = 'day', numerosPrueba = [] }) {
  const numeros = (numerosPrueba || []).map((n) => String(n).replace(/\D/g, '').slice(-9)).filter(Boolean);
  const { rows } = await sql.query(
    `SELECT date_trunc($1, x.iniciada_en, '${ZONA}') AS bucket, x.grupo, x.origen, COUNT(*)::int AS n
     FROM (
       SELECT c.iniciada_en,
              CASE
                WHEN COALESCE(ct.es_demo, false) OR COALESCE(right(regexp_replace(ct.whatsapp_id, '[^0-9]', '', 'g'), 9) = ANY($4::text[]), false) THEN 'prueba'
                WHEN c.cantidad_mensajes = 0 THEN 'vacia'
                WHEN pm.direccion = 'out' THEN 'equipo'
                WHEN EXISTS (SELECT 1 FROM whatsapp_conversaciones p
                              WHERE p.contacto_id = c.contacto_id AND p.id <> c.id AND p.iniciada_en < c.iniciada_en AND p.cantidad_mensajes > 0) THEN 'recontacto'
                ELSE 'nuevo'
              END AS grupo,
              CASE
                WHEN c.fuente_tipo IS NOT NULL AND c.fuente_tipo NOT IN ('boton_sitio', 'utm') THEN 'anuncio'
                WHEN c.fuente_tipo IN ('boton_sitio', 'utm') OR coalesce(pri.texto, '') ~* '${CON_CODIGO}' OR coalesce(pri.texto, '') ~* '${TEXTO_DEL_SITIO}' THEN 'sitio'
                ELSE 'sin_origen'
              END AS origen
         FROM whatsapp_conversaciones c
         JOIN whatsapp_contactos ct ON ct.id = c.contacto_id
         LEFT JOIN LATERAL (SELECT m.direccion FROM whatsapp_mensajes m WHERE m.conversacion_id = c.id ORDER BY m.marca_tiempo ASC, m.id ASC LIMIT 1) pm ON true
         LEFT JOIN LATERAL (SELECT m.contenido_texto AS texto FROM whatsapp_mensajes m WHERE m.conversacion_id = c.id AND m.direccion = 'in' ORDER BY m.marca_tiempo ASC, m.id ASC LIMIT 1) pri ON true
        WHERE c.iniciada_en >= $2 AND c.iniciada_en < $3
     ) x
     GROUP BY 1, 2, 3 ORDER BY 1`,
    [agrupacion, desde, hasta, numeros]
  );
  return armarDesgloseOrigen(rows);
}
