// /lib/gemini-presupuesto.js
// ══════════════════════════════════════════════════════════════════════
// Aviso de "queda poco presupuesto" en Gemini (la IA del bot de WhatsApp, del asistente del ERP y del resto de las funciones).
// ══════════════════════════════════════════════════════════════════════
// Google no entrega por API el saldo de la cuenta (solo se ve en AI Studio > Billing) ni avisa cuando queda poco. Por eso:
//   1. Se MIDE cada llamada a Gemini en un solo punto (se envuelve `fetch`, ver instalarMedidorGemini) con los tokens que informa Google en cada respuesta.
//   2. El gasto se ESTIMA con los precios publicados (PRECIOS) y se descuenta del saldo prepago o del presupuesto mensual que anota un administrador
//      (Usuarios > Notificaciones > "Gemini ... queda poco presupuesto" > Configurar presupuesto).
//   3. Se avisa por correo al bajar del umbral (o si al ritmo actual quedan pocos días), de nuevo cuando está casi en cero y, sin depender de la
//      estimación, apenas Google responde que no hay saldo (HTTP 402 o tope de gasto).
// La medición nunca debe romper una llamada a la IA: cualquier error al registrar se traga.
import { AsyncLocalStorage } from 'node:async_hooks';
import { getSql, asegurarTablasGemini, asegurarTablaNotificaciones } from './db.js';
import { obtenerSuscriptoresEmail, notificacionDebeEnviarse, marcarNotificacionEnviada } from './notificaciones.js';
import { armarCorreo, tarjetas, avisos, tabla, seccion, esc, hoyChile, fechaLarga, dec } from './correo-base.js';

export const TIPO_NOTIFICACION = 'gemini-saldo-bajo';
export const URL_FACTURACION = 'https://aistudio.google.com/billing';
export const DIAS_AVISO = 5; // avisa si al ritmo de los últimos 7 días quedan estos días o menos
export const PCT_CRITICO = 5;

// US$ por millón de tokens, modalidad estándar (aistudio.google.com/docs/pricing, leído el 22-12-2026). `desde` = fecha a partir de la cual rige.
export const PRECIOS = {
  'gemini-3.1-flash-lite': [{ entrada: 0.25, audio: 0.5, salida: 1.5 }],
  'gemini-3.5-flash-lite': [{ entrada: 0.3, audio: 0.3, salida: 2.5 }],
  'gemini-2.5-flash-lite': [{ entrada: 0.1, audio: 0.3, salida: 0.4 }],
  'gemini-3.6-flash': [{ entrada: 0.75, audio: 0.75, salida: 3.75 }, { desde: '2027-01-01', entrada: 1.5, audio: 1.5, salida: 7.5 }],
  'gemini-3.8-flash': [{ entrada: 0.75, audio: 0.75, salida: 3.75 }, { desde: '2027-01-01', entrada: 1.5, audio: 1.5, salida: 7.5 }],
};
const PRECIO_DESCONOCIDO = 'gemini-3.8-flash'; // modelo que no está en la tabla: se cobra como el Flash normal (mejor avisar antes que tarde)

export function precioDe(modelo, fecha = hoyChile()) {
  const tramos = PRECIOS[modelo] || PRECIOS[PRECIO_DESCONOCIDO];
  return tramos.filter(t => !t.desde || t.desde <= fecha).at(-1);
}

// usageMetadata de Gemini -> { entrada, audio, salida }. Los tokens de "pensamiento" se cobran como salida.
export function tokensDe(uso) {
  if (!uso) return null;
  const audio = (uso.promptTokensDetails || []).filter(d => d.modality === 'AUDIO').reduce((s, d) => s + (d.tokenCount || 0), 0);
  const entrada = uso.promptTokenCount || 0;
  const salida = (uso.candidatesTokenCount || 0) + (uso.thoughtsTokenCount || 0);
  return entrada || salida ? { entrada, audio: Math.min(audio, entrada), salida } : null;
}

export function costoUsd(modelo, t, fecha = hoyChile()) {
  const p = precioDe(modelo, fecha);
  return ((t.entrada - t.audio) * p.entrada + t.audio * p.audio + t.salida * p.salida) / 1e6;
}

// ── De qué parte del ERP viene la llamada ────────────────────────────────────────────────────────────────
const almacen = new AsyncLocalStorage();
export function areaDeRecurso(recurso) {
  const r = String(recurso || '');
  if (/^(whatsapp|wa-)/.test(r)) return 'WhatsApp';
  if (/^asistente/.test(r)) return 'Asistente del ERP';
  if (/^chat/.test(r)) return 'Chat en vivo';
  if (r === 'reuniones') return 'Reuniones';
  if (/^mk-/.test(r)) return 'Mailing';
  return 'Otras funciones';
}
export function marcarOrigenGemini(recurso) { almacen.enterWith(areaDeRecurso(recurso)); }
const areaActual = () => almacen.getStore() || 'Otras funciones';

// ── Estado y niveles ─────────────────────────────────────────────────────────────────────────────────────
const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const diasQueQuedanDelMes = hoy => new Date(Date.UTC(Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7)), 0)).getUTCDate() - Number(hoy.slice(8, 10)) + 1;

// fila = registro de gemini_presupuesto; promedio = gasto diario estimado de los últimos 7 días.
export function evaluarEstado(fila, promedio = 0, hoy = hoyChile()) {
  const tipo = fila?.tipo || 'prepago';
  const monto = fila?.monto_usd == null ? null : Number(fila.monto_usd);
  const otroMes = tipo === 'mensual' && fila?.periodo && fila.periodo !== hoy.slice(0, 7);
  const gastado = otroMes ? 0 : Number(fila?.gastado_usd || 0);
  const umbral = Number(fila?.umbral_pct || 20);
  const sinSaldo = Boolean(fila?.sin_saldo_en);
  const restante = monto == null ? null : Math.max(0, monto - gastado);
  const pct = monto > 0 ? Math.round((restante / monto) * 100) : null;
  const dias = restante != null && promedio > 0 ? Math.floor(restante / promedio) : null;
  // Con presupuesto mensual, "quedan pocos días" solo importa si se acaba antes de que termine el mes.
  const diasPocos = max => dias != null && dias <= max && (tipo !== 'mensual' || dias < diasQueQuedanDelMes(hoy));
  let nivel = 0;
  if (sinSaldo) nivel = 3;
  else if (pct != null && (pct <= PCT_CRITICO || diasPocos(1))) nivel = 2;
  else if (pct != null && (pct <= umbral || diasPocos(DIAS_AVISO))) nivel = 1;
  return { tipo, monto, gastado, restante, pct, dias, umbral, sinSaldo, nivel };
}

async function promedioDiario(sql, hoy) {
  const { rows } = await sql`SELECT COALESCE(SUM(costo_usd), 0) AS total, MIN(dia)::text AS primero FROM gemini_uso_diario WHERE dia >= ${sumarDias(hoy, -6)} AND dia <= ${hoy};`;
  if (!rows[0]?.primero) return 0;
  const dias = Math.round((Date.parse(hoy + 'T00:00:00Z') - Date.parse(rows[0].primero + 'T00:00:00Z')) / 86400000) + 1;
  return Number(rows[0].total) / Math.max(3, dias); // mínimo 3 días: con uno solo, un día cargado dispararía el aviso antes de tiempo
}

async function filaPresupuesto(sql) {
  const { rows } = await sql`SELECT * FROM gemini_presupuesto WHERE id = 1;`;
  return rows[0];
}

export async function registrarUso(sql, { modelo, area, tokens, hoy = hoyChile() }) {
  await asegurarTablasGemini(sql);
  const costo = costoUsd(modelo, tokens, hoy);
  await sql`
    INSERT INTO gemini_uso_diario (dia, modelo, area, llamadas, tokens_entrada, tokens_salida, costo_usd)
    VALUES (${hoy}, ${modelo}, ${area}, 1, ${tokens.entrada}, ${tokens.salida}, ${costo})
    ON CONFLICT (dia, modelo, area) DO UPDATE SET llamadas = gemini_uso_diario.llamadas + 1,
      tokens_entrada = gemini_uso_diario.tokens_entrada + EXCLUDED.tokens_entrada,
      tokens_salida = gemini_uso_diario.tokens_salida + EXCLUDED.tokens_salida,
      costo_usd = gemini_uso_diario.costo_usd + EXCLUDED.costo_usd;
  `;
  // Si la llamada respondió, ya hay saldo otra vez (se olvida el "sin saldo"). Con presupuesto mensual, al cambiar de mes parte de cero.
  const mes = hoy.slice(0, 7);
  await sql`
    UPDATE gemini_presupuesto SET
      gastado_usd = CASE WHEN tipo = 'mensual' AND periodo IS DISTINCT FROM ${mes} THEN ${costo}::numeric ELSE gastado_usd + ${costo}::numeric END,
      nivel_avisado = CASE WHEN tipo = 'mensual' AND periodo IS DISTINCT FROM ${mes} THEN 0
                           WHEN sin_saldo_en IS NOT NULL THEN LEAST(nivel_avisado, 2) ELSE nivel_avisado END,
      periodo = ${mes}, sin_saldo_en = NULL, sin_saldo_detalle = NULL
    WHERE id = 1;
  `;
  return costo;
}

export async function registrarSinSaldo(sql, detalle) {
  await asegurarTablasGemini(sql);
  await sql`UPDATE gemini_presupuesto SET sin_saldo_en = now(), sin_saldo_detalle = ${String(detalle || '').slice(0, 300)} WHERE id = 1;`;
}

async function repartoPorArea(sql, desde) {
  const { rows } = await sql`SELECT area, SUM(llamadas)::int AS llamadas, SUM(costo_usd) AS costo FROM gemini_uso_diario WHERE dia >= ${desde} GROUP BY area ORDER BY costo DESC;`;
  const total = rows.reduce((s, r) => s + Number(r.costo), 0);
  return rows.map(r => ({ area: r.area, llamadas: r.llamadas, costo: Number(r.costo), pct: total ? Math.round((Number(r.costo) / total) * 100) : 0 }));
}

// ── Correo ───────────────────────────────────────────────────────────────────────────────────────────────
// Sin montos: solo porcentajes, días y llamadas (las cifras en dólares se ven en el panel, que es solo de administradores).
export function armarCorreoGemini({ estado, areas = [], urlBase, ahora = new Date(), ejemplo = false }) {
  const { nivel, pct, dias, sinSaldo, tipo } = estado;
  const que = tipo === 'mensual' ? 'presupuesto del mes' : 'saldo';
  const asunto = sinSaldo
    ? 'Gemini sin saldo: el bot de WhatsApp y el asistente no pueden responder'
    : `${nivel >= 2 ? 'Queda muy poco' : 'Queda poco'} ${que} de Gemini${pct != null ? ` (${pct} %)` : ''}`;
  const textoDias = dias == null ? 'sin dato todavía' : dias <= 0 ? 'menos de un día' : `${dias} ${dias === 1 ? 'día' : 'días'}`;
  const cuerpo = tarjetas([
    { etiqueta: `Queda del ${que}`, cifra: sinSaldo ? '0 %' : pct == null ? '—' : `${pct} %`, sub: 'estimado por el ERP', tono: nivel >= 2 ? 'rojo' : 'naranja' },
    { etiqueta: 'Alcanza para', cifra: sinSaldo ? '—' : textoDias, sub: 'al ritmo de los últimos 7 días', tono: nivel >= 2 ? 'rojo' : 'naranja' },
  ])
    + avisos([
      sinSaldo ? { tono: 'rojo', texto: 'Google respondió que <b>no hay saldo o se llegó al tope de gasto</b>. Mientras no se recargue, el bot de WhatsApp no responde solo y el asistente del ERP no funciona. <b>Los clientes deben atenderse a mano.</b>' }
        : { tono: nivel >= 2 ? 'rojo' : 'naranja', texto: 'Si se llega a cero, el bot de WhatsApp deja de responder y el asistente del ERP deja de funcionar.' },
      { tono: 'azul', texto: `Recarga en <a href="${URL_FACTURACION}" style="color:#0b57d0;font-weight:700;">AI Studio &gt; Billing</a> (conviene activar la recarga automática) y después <b>anota el nuevo saldo en el ERP</b>.` },
    ], 'Qué hacer')
    + (areas.length ? seccion('En qué se está usando', 'Reparto del consumo de los últimos 7 días.',
      tabla([{ titulo: 'Parte del ERP' }, { titulo: 'Llamadas', alinear: 'right' }, { titulo: 'Del consumo', alinear: 'right' }],
        areas.map(a => [esc(a.area), dec(a.llamadas, 0), `${a.pct} %`]))) : '');
  const html = armarCorreo({
    etiqueta: 'IndexStore · ERP',
    titulo: sinSaldo ? 'Gemini se quedó sin saldo' : `Queda poco ${que} de Gemini`,
    subtitulo: fechaLarga(hoyChile(ahora)) + (ejemplo ? ' · cifras de ejemplo (todavía no hay presupuesto anotado)' : ''),
    cuerpo,
    botones: [{ url: `${urlBase}/usuarios.html`, texto: 'Abrir Notificaciones en el ERP' }],
    leyenda: 'El porcentaje y los días son una estimación del ERP a partir de los tokens usados y los precios publicados por Google; el saldo exacto se ve en AI Studio. Se avisa una vez al bajar del umbral, otra cuando está casi en cero y otra si Google rechaza una llamada por falta de saldo.',
  });
  return { asunto, html };
}

// Manda el aviso si el nivel subió. Se "reclama" el nivel antes de enviar para que varias llamadas a la vez no manden el mismo correo; si no sale, se libera.
export async function avisarSiCorresponde(sql, { enviar, urlBase, ahora = new Date() }) {
  const hoy = hoyChile(ahora);
  const fila = await filaPresupuesto(sql);
  if (!fila || (fila.monto_usd == null && !fila.sin_saldo_en)) return null;
  const estado = evaluarEstado(fila, await promedioDiario(sql, hoy), hoy);
  if (!estado.nivel || estado.nivel <= fila.nivel_avisado) return null;
  const { rows } = await sql`UPDATE gemini_presupuesto SET nivel_avisado = ${estado.nivel} WHERE id = 1 AND nivel_avisado < ${estado.nivel} RETURNING id;`;
  if (!rows.length) return null;
  let enviados = 0;
  try {
    await asegurarTablaNotificaciones(sql);
    if (await notificacionDebeEnviarse(sql, TIPO_NOTIFICACION)) {
      const { asunto, html } = armarCorreoGemini({ estado, areas: await repartoPorArea(sql, sumarDias(hoy, -6)), urlBase, ahora });
      for (const para of await obtenerSuscriptoresEmail(sql, TIPO_NOTIFICACION)) {
        const e = await enviar({ para, asunto, html });
        if (e?.enviado !== false) enviados++;
      }
      if (enviados) await marcarNotificacionEnviada(sql, TIPO_NOTIFICACION, { asunto, html });
    }
  } catch (e) {
    console.error('[gemini-saldo] no se pudo enviar el aviso', e);
  }
  if (!enviados) await sql`UPDATE gemini_presupuesto SET nivel_avisado = ${fila.nivel_avisado} WHERE id = 1;`;
  return { nivel: estado.nivel, enviados };
}

// ── Medidor ──────────────────────────────────────────────────────────────────────────────────────────────
const RE_LLAMADA = /generativelanguage\.googleapis\.com\/[^?]*\/models\/([^:/?]+):(streamGenerateContent|generateContent)/;
const RE_SIN_SALDO = /spend(ing)?[ _-]?cap|monthly cap|prepay|credit balance|credits? (is |are )?(depleted|exhausted)|billing (account )?(is )?(disabled|inactive|closed|delinquent)/i;
export const esFaltaDeSaldo = (estado, texto) => estado === 402 || ((estado === 403 || estado === 429) && RE_SIN_SALDO.test(String(texto || '')));

const conTope = (promesa, ms = 8000) => {
  let t;
  return Promise.race([promesa, new Promise(ok => { t = setTimeout(ok, ms); })]).finally(() => clearTimeout(t));
};
const copiaDe = (r, cuerpo) => new Response(cuerpo, { status: r.status, statusText: r.statusText, headers: r.headers });

export function crearFetchMedido(fetchBase, { obtenerSql = getSql, enviar, urlBase }) {
  const anotar = (fn) => conTope((async () => {
    try {
      const sql = await obtenerSql();
      await fn(sql);
      await avisarSiCorresponde(sql, { enviar, urlBase });
    } catch (e) { console.error('[gemini-uso] no se pudo registrar el consumo', e?.message || e); }
  })());

  return async function fetchMedido(entrada, init) {
    const url = typeof entrada === 'string' ? entrada : entrada?.url || String(entrada);
    const m = url.match(RE_LLAMADA);
    if (!m) return fetchBase(entrada, init);
    const [, modelo, metodo] = m;
    const area = areaActual();
    const r = await fetchBase(entrada, init);
    const registrar = uso => { const tokens = tokensDe(uso); return tokens ? anotar(sql => registrarUso(sql, { modelo, area, tokens })) : null; };

    if (!r.ok) {
      const texto = await r.text().catch(() => '');
      if (esFaltaDeSaldo(r.status, texto)) await anotar(sql => registrarSinSaldo(sql, `HTTP ${r.status}: ${texto.slice(0, 200)}`));
      return copiaDe(r, texto);
    }
    if (metodo === 'generateContent') {
      // Se lee completa antes de registrar: así el tope de tiempo de quien llama no corta la respuesta mientras se anota.
      const texto = await r.text();
      let datos = null;
      try { datos = JSON.parse(texto); } catch { /* respuesta que no es JSON: la maneja quien llama */ }
      await registrar(datos?.usageMetadata);
      return copiaDe(r, texto);
    }
    // En tiempo real (SSE): se deja pasar cada trozo y se anota el último usageMetadata antes de cerrar el flujo.
    if (!r.body) return r;
    const dec_ = new TextDecoder();
    let resto = '', uso = null;
    const leer = linea => {
      if (!linea.startsWith('data:') || !linea.includes('usageMetadata')) return;
      try { uso = JSON.parse(linea.slice(5)).usageMetadata || uso; } catch { /* fragmento raro */ }
    };
    const paso = new TransformStream({
      transform(trozo, control) {
        control.enqueue(trozo);
        const lineas = (resto + dec_.decode(trozo, { stream: true })).split(/\r?\n/);
        resto = lineas.pop();
        lineas.forEach(leer);
      },
      async flush() { leer(resto); await registrar(uso); },
    });
    return copiaDe(r, r.body.pipeThrough(paso));
  };
}

// Se instala una sola vez por instancia: todas las llamadas a Gemini del ERP (las de hoy y las que se agreguen) quedan medidas.
export function instalarMedidorGemini(deps) {
  if (globalThis.fetch.medidorGemini) return;
  const medido = crearFetchMedido(globalThis.fetch.bind(globalThis), deps);
  medido.medidorGemini = true;
  globalThis.fetch = medido;
}

// ── Panel (Usuarios > Notificaciones) y correo de prueba ─────────────────────────────────────────────────
export async function resumenPresupuesto(sql, hoy = hoyChile()) {
  await asegurarTablasGemini(sql);
  const fila = await filaPresupuesto(sql);
  const promedio = await promedioDiario(sql, hoy);
  const [areas7, areas30] = [await repartoPorArea(sql, sumarDias(hoy, -6)), await repartoPorArea(sql, sumarDias(hoy, -29))];
  const suma = a => a.reduce((s, x) => s + x.costo, 0);
  const { rows: modelos } = await sql`SELECT modelo, SUM(llamadas)::int AS llamadas, SUM(costo_usd) AS costo FROM gemini_uso_diario WHERE dia >= ${sumarDias(hoy, -29)} GROUP BY modelo ORDER BY costo DESC;`;
  return {
    estado: evaluarEstado(fila, promedio, hoy),
    desde: fila.desde, actualizadoPor: fila.actualizado_por, sinSaldoEn: fila.sin_saldo_en, sinSaldoDetalle: fila.sin_saldo_detalle,
    promedio, gasto7: suma(areas7), gasto30: suma(areas30), areas7, areas30,
    modelos: modelos.map(m => ({ modelo: m.modelo, llamadas: m.llamadas, costo: Number(m.costo), precioConocido: Boolean(PRECIOS[m.modelo]) })),
  };
}

export async function guardarPresupuesto(sql, { tipo, monto, umbral }, usuario, hoy = hoyChile()) {
  await asegurarTablasGemini(sql);
  const t = tipo === 'mensual' ? 'mensual' : 'prepago';
  const m = Number(String(monto ?? '').replace(',', '.'));
  const u = Math.round(Number(umbral));
  if (!(m > 0 && m <= 100000)) return { error: 'Anota un monto en dólares mayor que cero.' };
  if (!(u >= 5 && u <= 80)) return { error: 'El porcentaje de aviso debe estar entre 5 y 80.' };
  // Prepago: el saldo anotado es el de ahora, así que lo gastado parte de cero. Mensual: cuenta lo ya medido en el mes.
  let gastado = 0;
  if (t === 'mensual') {
    const { rows } = await sql`SELECT COALESCE(SUM(costo_usd), 0) AS total FROM gemini_uso_diario WHERE dia >= ${hoy.slice(0, 7) + '-01'};`;
    gastado = Number(rows[0].total);
  }
  await sql`
    UPDATE gemini_presupuesto SET tipo = ${t}, monto_usd = ${m}, umbral_pct = ${u}, gastado_usd = ${gastado}, periodo = ${hoy.slice(0, 7)},
      desde = now(), nivel_avisado = 0, sin_saldo_en = NULL, sin_saldo_detalle = NULL, actualizado_por = ${usuario || null}, actualizado_en = now()
    WHERE id = 1;
  `;
  return { ok: true };
}

// Correo de prueba: con las cifras reales si hay presupuesto anotado; si no, con cifras de ejemplo (y lo dice).
export async function correoGeminiDePrueba(sql, urlBase) {
  const r = await resumenPresupuesto(sql);
  const ejemplo = r.estado.monto == null && !r.estado.sinSaldo;
  const estado = ejemplo ? { ...r.estado, nivel: 1, pct: 18, dias: 4 } : { ...r.estado, nivel: r.estado.nivel || 1 };
  return armarCorreoGemini({ estado, areas: r.areas7, urlBase, ejemplo });
}
