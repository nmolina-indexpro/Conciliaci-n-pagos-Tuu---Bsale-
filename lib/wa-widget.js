// /lib/wa-widget.js
// ══════════════════════════════════════════════════════════════════════
// Widget flotante de WhatsApp de IndexStore, administrado desde el ERP (reemplazo de la app de WhatsApp del tema de Shopify).
// ══════════════════════════════════════════════════════════════════════
// Qué hace este módulo:
//   1) Configuración del widget (número, texto del globo, mensajes que se precargan según la página). La lee el script público
//      /wa-widget.js al cargar y se edita en Análisis > Widget WhatsApp.
//   2) Medición de TODO el tráfico (no solo el de anuncios):
//        - "vista": una vez por visita en que el widget se dibujó (sirve de denominador para la tasa de toque).
//        - "toque": cada vez que alguien toca el botón. Lleva un código corto que el script agrega al mensaje precargado "(ref K7P4Q2)".
//   3) Cuando llega el mensaje de WhatsApp con ese código, se vincula con el toque y de ahí con la conversación del ERP.
// La conversión a Google Ads NO pasa por aquí: sigue en wa_clics_ads (lib/whatsapp-ads-conversiones.js). Esta medición usa tablas propias para no mezclar
// toques sin anuncio con los de Ads. Si el visitante viene de un anuncio, la etiqueta de GTM ya puso su propio código en el mensaje y el widget lo reutiliza.
// No se guarda IP ni nada personal: una visita se distingue por un identificador aleatorio de la pestaña (sessionStorage), que se pierde al cerrarla.

import { unaVez } from './una-vez.js';
import { cabecerasCors } from './tickets-entrada.js';
import { normalizarCodigo, extraerCodigoDeTexto } from './whatsapp-ads-conversiones.js';
import { asegurarTablaWhatsapp } from './db.js';

export const NUMERO_DEFECTO = '56993155114';
export const ORIGENES = ['anuncio', 'organico', 'social', 'correo', 'referido', 'directo'];
export const TIPOS_PAGINA = ['home', 'producto', 'coleccion', 'pagina', 'blog', 'busqueda', 'carrito', 'otro'];
export const DISPOSITIVOS = ['movil', 'escritorio'];
export const VENTANA_VINCULO_DIAS = 30;
export const RETENCION_DIAS = 400;
const ZONA = 'America/Santiago';

// ---------------- Configuración ----------------
export const CONFIG_DEFECTO = Object.freeze({
  activo: true, // interruptor general: en false el script no dibuja nada y la app antigua sigue visible
  numero: NUMERO_DEFECTO,
  color: '#25D366',
  lado: 'derecha', // derecha | izquierda
  globo_activo: true, // un globo corto que sale una sola vez por visitante
  globo_texto: '¿Buscas un repuesto? Escríbenos por WhatsApp',
  mensaje_general: 'Hola, necesito ayuda con mi notebook.\nMarca y modelo:',
  mensaje_producto: 'Hola, quiero consultar por este producto:\n{producto}\n{url}\nMi notebook es (marca y modelo):',
  mensaje_coleccion: 'Hola, estoy viendo {coleccion} y necesito ayuda para elegir.\nMi notebook es (marca y modelo):',
  ocultar_en: [], // rutas (por prefijo) donde no se muestra, por ejemplo /pages/orden-servicio
  // Prueba de textos: con prueba_activa, la mitad de los visitantes (fijo por navegador) ve el mensaje B en vez del A (los de arriba). Un mensaje B vacío usa el A.
  // Cada toque guarda su variante (A o B) y el panel compara cuántos terminaron en mensaje real.
  prueba_activa: false,
  b_mensaje_general: '',
  b_mensaje_producto: '',
  b_mensaje_coleccion: '',
});
const MARCADORES = ['producto', 'url', 'coleccion'];
export const VARIANTES = ['A', 'B'];
export const APERTURAS = ['app', 'web']; // cómo terminó el toque en Android: abrió la app de WhatsApp o hubo que caer a la página web de wa.me
// Día (hora de Chile) desde el que el botón abre la app de WhatsApp directo en Android (commit cc4c4d7). Sirve para comparar los celulares antes y después.
export const FECHA_APERTURA_DIRECTA = '2026-12-05';

function textoLimpio(v, max) {
  const t = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  return t ? t.slice(0, max) : '';
}
function soloDigitos(v) { return String(v ?? '').replace(/\D/g, ''); }

// Valida lo que manda el administrador. Devuelve { ok:true, config } o { ok:false, error } (con el motivo, para mostrarlo tal cual).
export function validarConfig(entrada) {
  const b = entrada && typeof entrada === 'object' ? entrada : null;
  if (!b) return { ok: false, error: 'La configuración llegó vacía' };
  const c = { ...CONFIG_DEFECTO };
  if (b.activo !== undefined) c.activo = b.activo === true || b.activo === 'true';
  if (b.numero !== undefined) {
    const n = soloDigitos(b.numero);
    if (n.length < 8 || n.length > 15) return { ok: false, error: 'El número de WhatsApp debe tener entre 8 y 15 dígitos, con el código de país (por ejemplo 56993155114)' };
    c.numero = n;
  }
  if (b.color !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(String(b.color))) return { ok: false, error: 'El color debe tener el formato #RRGGBB (por ejemplo #25D366)' };
    c.color = String(b.color).toUpperCase();
  }
  if (b.lado !== undefined) {
    if (!['derecha', 'izquierda'].includes(b.lado)) return { ok: false, error: 'El lado debe ser derecha o izquierda' };
    c.lado = b.lado;
  }
  if (b.globo_activo !== undefined) c.globo_activo = b.globo_activo === true || b.globo_activo === 'true';
  if (b.globo_texto !== undefined) {
    const t = textoLimpio(b.globo_texto, 90);
    if (!t) return { ok: false, error: 'El texto del globo no puede quedar vacío (si no lo quieres, apaga el globo)' };
    c.globo_texto = t;
  }
  for (const [campo, etiqueta] of [['mensaje_general', 'general'], ['mensaje_producto', 'de producto'], ['mensaje_coleccion', 'de colección']]) {
    if (b[campo] === undefined) continue;
    const t = textoLimpio(b[campo], 500);
    if (!t) return { ok: false, error: `El mensaje ${etiqueta} no puede quedar vacío` };
    const malos = [...t.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((m) => !MARCADORES.includes(m));
    if (malos.length) return { ok: false, error: `El mensaje ${etiqueta} usa {${malos[0]}}, que no existe. Los marcadores válidos son {producto}, {url} y {coleccion}` };
    c[campo] = t;
  }
  if (b.prueba_activa !== undefined) c.prueba_activa = b.prueba_activa === true || b.prueba_activa === 'true';
  for (const [campo, etiqueta] of [['b_mensaje_general', 'B general'], ['b_mensaje_producto', 'B de producto'], ['b_mensaje_coleccion', 'B de colección']]) {
    if (b[campo] === undefined) continue;
    const t = textoLimpio(b[campo], 500); // vacío = se usa el mensaje A
    const malos = [...t.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((m) => !MARCADORES.includes(m));
    if (malos.length) return { ok: false, error: `El mensaje ${etiqueta} usa {${malos[0]}}, que no existe. Los marcadores válidos son {producto}, {url} y {coleccion}` };
    c[campo] = t;
  }
  if (c.prueba_activa && !c.b_mensaje_general && !c.b_mensaje_producto && !c.b_mensaje_coleccion) return { ok: false, error: 'Para activar la prueba de textos escribe al menos un mensaje B (los que dejes vacíos usan el A)' };
  if (b.ocultar_en !== undefined) {
    const lista = Array.isArray(b.ocultar_en) ? b.ocultar_en : String(b.ocultar_en || '').split(/[\n,]/);
    const rutas = lista.map((r) => String(r).trim()).filter(Boolean);
    if (rutas.length > 20) return { ok: false, error: 'Se pueden ocultar como máximo 20 rutas' };
    if (rutas.some((r) => !r.startsWith('/') || r.length > 100 || /[\s<>"']/.test(r))) return { ok: false, error: 'Cada ruta debe empezar con / y no llevar espacios (por ejemplo /pages/orden-servicio)' };
    c.ocultar_en = rutas;
  }
  return { ok: true, config: c };
}

// Lo guardado puede venir incompleto o de una versión anterior: se completa con los valores por defecto sin fallar nunca.
export function normalizarConfig(guardada) {
  const r = validarConfig(guardada);
  if (r.ok) return r.config;
  // Si algún campo guardado quedó inválido, se parte de los valores por defecto y se aplican solo los campos válidos uno por uno.
  let c = { ...CONFIG_DEFECTO };
  for (const k of Object.keys(CONFIG_DEFECTO)) {
    if (guardada && guardada[k] !== undefined) {
      const una = validarConfig({ [k]: guardada[k] });
      if (una.ok) c = { ...c, [k]: una.config[k] };
    }
  }
  return c;
}

// ---------------- Páginas y toques ----------------
export function tipoDePagina(ruta) {
  const p = String(ruta || '/').split(/[?#]/)[0].toLowerCase();
  if (p === '/' || p === '') return 'home';
  if (/\/products\/[^/]/.test(p)) return 'producto';
  if (/\/collections(\/|$)/.test(p)) return 'coleccion';
  if (/\/pages\/[^/]/.test(p)) return 'pagina';
  if (/\/blogs\//.test(p)) return 'blog';
  if (/\/search(\/|$)/.test(p)) return 'busqueda';
  if (/\/cart(\/|$)/.test(p)) return 'carrito';
  return 'otro';
}

function rutaDe(valor) {
  const s = String(valor ?? '').trim().slice(0, 400);
  if (!s) return '/';
  try { return new URL(s, 'https://indexstore.cl').pathname.slice(0, 200) || '/'; } catch { return '/'; }
}

function entero(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, Math.round(n)));
}

// Una búsqueda del cliente puede traer cualquier cosa: se recorta y se tapan correos y números largos (teléfonos, tarjetas).
export function limpiarBusqueda(v) {
  const t = textoLimpio(v, 80).replace(/\S+@\S+/g, '[correo]').replace(/\d{7,}/g, '#');
  return t || null;
}

function origenValido(v) { return ORIGENES.includes(v) ? v : 'directo'; }
function dispositivoValido(v) { return DISPOSITIVOS.includes(v) ? v : null; }

// body: { codigo, numero, pagina, producto, dispositivo, origen, campana, con_gclid, paginas_sesion, segundos_sesion, busqueda, sesion }
export function validarToque(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Cuerpo inválido' };
  const codigo = normalizarCodigo(body.codigo);
  if (!codigo) return { ok: false, error: 'Código inválido' };
  const ruta = rutaDe(body.pagina);
  const tipo = tipoDePagina(ruta);
  const m = tipo === 'producto' ? /\/products\/([a-z0-9][a-z0-9\-_%.]*)/i.exec(ruta) : null;
  const numero = soloDigitos(body.numero);
  const sesion = /^[A-Za-z0-9]{6,20}$/.test(String(body.sesion || '')) ? String(body.sesion) : null;
  return {
    ok: true,
    fila: {
      codigo,
      // 'widget' = el botón flotante; 'enlace' = cualquier otro botón de WhatsApp de la página (ficha, landing, pie, blog). Se cuentan por separado.
      ubicacion: body.ubicacion === 'enlace' ? 'enlace' : 'widget',
      etiqueta: body.ubicacion === 'enlace' ? (textoLimpio(body.etiqueta, 60).replace(/\d{7,}/g, '#') || null) : null,
      numero: numero.length >= 8 && numero.length <= 15 ? numero : null,
      pagina: ruta,
      tipo_pagina: tipo,
      producto_handle: m ? m[1].slice(0, 120) : null,
      producto: tipo === 'producto' ? (textoLimpio(body.producto, 120) || null) : null,
      dispositivo: dispositivoValido(body.dispositivo),
      origen: origenValido(body.origen),
      campana: textoLimpio(body.campana, 80) || null,
      con_gclid: body.con_gclid === true,
      paginas_sesion: entero(body.paginas_sesion, 0, 500),
      segundos_sesion: entero(body.segundos_sesion, 0, 86400),
      busqueda: tipo === 'busqueda' || body.busqueda ? limpiarBusqueda(body.busqueda) : null,
      sesion,
      variante: VARIANTES.includes(body.variante) ? body.variante : null,
    },
  };
}

// body: { codigo, apertura } -- lo manda el widget unos segundos después del toque, en Android, cuando sabe si la app de WhatsApp abrió.
export function validarApertura(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Cuerpo inválido' };
  const codigo = normalizarCodigo(body.codigo);
  if (!codigo) return { ok: false, error: 'Código inválido' };
  if (!APERTURAS.includes(body.apertura)) return { ok: false, error: 'Apertura inválida' };
  return { ok: true, fila: { codigo, apertura: body.apertura } };
}

// body: { pagina, dispositivo, origen }
export function validarVista(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Cuerpo inválido' };
  return { ok: true, fila: { tipo_pagina: tipoDePagina(rutaDe(body.pagina)), dispositivo: dispositivoValido(body.dispositivo) || 'otro', origen: origenValido(body.origen) } };
}

// ---------------- Tablas ----------------
export async function asegurarTablasWaWidget(sql) { return unaVez('asegurarTablasWaWidget', () => _asegurarTablas(sql)); }
async function _asegurarTablas(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS wa_widget_toques (
      id SERIAL PRIMARY KEY,
      codigo TEXT NOT NULL UNIQUE,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      ubicacion TEXT,
      numero TEXT,
      pagina TEXT,
      tipo_pagina TEXT,
      producto_handle TEXT,
      producto TEXT,
      dispositivo TEXT,
      origen TEXT,
      campana TEXT,
      con_gclid BOOLEAN NOT NULL DEFAULT false,
      paginas_sesion INTEGER,
      segundos_sesion INTEGER,
      busqueda TEXT,
      sesion TEXT,
      mensaje_id INTEGER,
      mensaje_en TIMESTAMPTZ
    );
  `;
  // Prueba de textos (A/B) y cómo terminó el toque en Android (abrió la app o cayó a la web de wa.me). Ver lib/wa-widget.js, VARIANTES y APERTURAS.
  await sql`ALTER TABLE wa_widget_toques ADD COLUMN IF NOT EXISTS variante TEXT;`;
  await sql`ALTER TABLE wa_widget_toques ADD COLUMN IF NOT EXISTS apertura TEXT;`;
  await sql`ALTER TABLE wa_widget_toques ADD COLUMN IF NOT EXISTS etiqueta TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS wa_widget_toques_creado ON wa_widget_toques (creado_en);`;
  await sql`CREATE INDEX IF NOT EXISTS wa_widget_toques_mensaje ON wa_widget_toques (mensaje_id) WHERE mensaje_id IS NOT NULL;`;
  await sql`
    CREATE TABLE IF NOT EXISTS wa_widget_vistas (
      dia DATE NOT NULL,
      tipo_pagina TEXT NOT NULL,
      dispositivo TEXT NOT NULL,
      origen TEXT NOT NULL,
      sesiones INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (dia, tipo_pagina, dispositivo, origen)
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS wa_widget_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      config JSONB NOT NULL,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      actualizado_por TEXT
    );
  `;
}

export async function leerConfig(sql) {
  await asegurarTablasWaWidget(sql);
  const r = await sql.query(`SELECT config FROM wa_widget_config WHERE id = 1`);
  return normalizarConfig(r.rows[0] ? r.rows[0].config : {});
}

export async function guardarConfig(sql, config, usuario) {
  await asegurarTablasWaWidget(sql);
  await sql.query(
    `INSERT INTO wa_widget_config (id, config, actualizado_en, actualizado_por) VALUES (1, $1::jsonb, now(), $2)
     ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, actualizado_en = now(), actualizado_por = EXCLUDED.actualizado_por`,
    [JSON.stringify(config), usuario ? String(usuario).slice(0, 120) : null],
  );
}

export async function guardarToque(sql, f) {
  await asegurarTablasWaWidget(sql);
  const r = await sql.query(
    `INSERT INTO wa_widget_toques (codigo, ubicacion, numero, pagina, tipo_pagina, producto_handle, producto, dispositivo, origen, campana, con_gclid, paginas_sesion, segundos_sesion, busqueda, sesion, variante, etiqueta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (codigo) DO NOTHING RETURNING id`,
    [f.codigo, f.ubicacion, f.numero, f.pagina, f.tipo_pagina, f.producto_handle, f.producto, f.dispositivo, f.origen, f.campana, f.con_gclid, f.paginas_sesion, f.segundos_sesion, f.busqueda, f.sesion, f.variante ?? null, f.etiqueta ?? null],
  );
  return r.rows.length > 0;
}

// Solo se anota la primera respuesta de un toque (el widget puede reintentar).
export async function guardarApertura(sql, f) {
  await asegurarTablasWaWidget(sql);
  const r = await sql.query(`UPDATE wa_widget_toques SET apertura = $2 WHERE codigo = $1 AND apertura IS NULL RETURNING id`, [f.codigo, f.apertura]);
  return r.rows.length > 0;
}

export async function sumarVista(sql, f) {
  await asegurarTablasWaWidget(sql);
  await sql.query(
    `INSERT INTO wa_widget_vistas (dia, tipo_pagina, dispositivo, origen, sesiones)
     VALUES ((now() AT TIME ZONE '${ZONA}')::date, $1, $2, $3, 1)
     ON CONFLICT (dia, tipo_pagina, dispositivo, origen) DO UPDATE SET sesiones = wa_widget_vistas.sesiones + 1`,
    [f.tipo_pagina, f.dispositivo, f.origen],
  );
}

// ---------------- Vínculo toque -> mensaje ----------------
// Busca en los mensajes recibidos los que traen el código de un toque todavía sin vincular. Se repite sin costo: solo mira lo pendiente.
export async function vincularToques(sql) {
  await asegurarTablasWaWidget(sql);
  const pendientes = await sql.query(
    `SELECT codigo FROM wa_widget_toques WHERE mensaje_id IS NULL AND creado_en >= now() - make_interval(days => $1)`,
    [VENTANA_VINCULO_DIAS],
  );
  if (!pendientes.rows.length) return { pendientes: 0, vinculados: 0 };
  await asegurarTablaWhatsapp(sql);
  const codigos = new Set(pendientes.rows.map((r) => r.codigo));
  const msgs = await sql.query(
    `SELECT id, marca_tiempo, contenido_texto FROM whatsapp_mensajes
     WHERE direccion = 'in' AND marca_tiempo >= now() - make_interval(days => $1) AND contenido_texto ~* 'ref[[:space:]:#-]{0,3}[A-Za-z0-9]{6}'
     ORDER BY marca_tiempo ASC LIMIT 3000`,
    [VENTANA_VINCULO_DIAS + 2],
  );
  let vinculados = 0;
  for (const m of msgs.rows) {
    const codigo = extraerCodigoDeTexto(m.contenido_texto);
    if (!codigo || !codigos.has(codigo)) continue;
    const r = await sql.query(
      `UPDATE wa_widget_toques SET mensaje_id = $1, mensaje_en = $2 WHERE codigo = $3 AND mensaje_id IS NULL RETURNING id`,
      [m.id, m.marca_tiempo, codigo],
    );
    if (r.rows.length) vinculados++;
    codigos.delete(codigo);
  }
  return { pendientes: pendientes.rows.length, vinculados };
}

export async function limpiarAntiguos(sql) {
  await asegurarTablasWaWidget(sql);
  const r = await sql.query(`DELETE FROM wa_widget_toques WHERE creado_en < now() - make_interval(days => $1)`, [RETENCION_DIAS]);
  await sql.query(`DELETE FROM wa_widget_vistas WHERE dia < (now() AT TIME ZONE '${ZONA}')::date - $1::int`, [RETENCION_DIAS]);
  return r.rowCount || 0;
}

// ---------------- Resumen para el panel ----------------
const RANGO = `creado_en >= ($1::date)::timestamp AT TIME ZONE '${ZONA}' AND creado_en < (($2::date + 1))::timestamp AT TIME ZONE '${ZONA}'`;
// Las cifras del botón flotante no incluyen los toques a otros botones de WhatsApp de la página (ubicacion = 'enlace'): esos van en su propio bloque.
const ENRANGO = `${RANGO} AND ubicacion IS DISTINCT FROM 'enlace'`;
const ENRANGO_W = ENRANGO.replace(/creado_en/g, 'w.creado_en').replace(/ubicacion/g, 'w.ubicacion'); // para las consultas con JOIN: whatsapp_mensajes también tiene columnas de fecha
const tasa = (a, b) => (b > 0 ? a / b : null);

export function hoyChile(ahora = new Date()) { return ahora.toLocaleDateString('en-CA', { timeZone: ZONA }); }
export function sumarDias(iso, n) { return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10); }
export function esFechaDia(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)); }

export async function resumenWidget(sql, { desde, hasta }) {
  await asegurarTablasWaWidget(sql);
  await asegurarTablaWhatsapp(sql);
  const p = [desde, hasta];
  const q = async (texto) => (await sql.query(texto, p)).rows;
  const [tot] = await q(`SELECT count(*)::int AS toques, count(mensaje_id)::int AS mensajes, count(DISTINCT sesion)::int AS visitas_con_toque FROM wa_widget_toques WHERE ${ENRANGO}`);
  const [vis] = await q(`SELECT coalesce(sum(sesiones),0)::int AS sesiones FROM wa_widget_vistas WHERE dia BETWEEN $1::date AND $2::date`);
  const [conv] = await sql.query(
    `SELECT count(DISTINCT c.id)::int AS conversaciones,
            count(DISTINCT c.id) FILTER (WHERE c.venta_detectada OR c.resultado IN ('venta','cotizacion'))::int AS con_venta_o_cotizacion
     FROM wa_widget_toques w
     JOIN whatsapp_mensajes m ON m.id = w.mensaje_id
     JOIN whatsapp_conversaciones c ON c.id = m.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     WHERE ${ENRANGO_W}`, p).then((r) => r.rows);

  const porDiaT = await q(`SELECT to_char((creado_en AT TIME ZONE '${ZONA}')::date, 'YYYY-MM-DD') AS dia, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} GROUP BY 1`);
  const porDiaV = await q(`SELECT to_char(dia, 'YYYY-MM-DD') AS dia, sum(sesiones)::int AS sesiones FROM wa_widget_vistas WHERE dia BETWEEN $1::date AND $2::date GROUP BY 1`);
  const dias = [];
  for (let d = desde; d <= hasta && dias.length < 400; d = sumarDias(d, 1)) {
    const t = porDiaT.find((x) => x.dia === d), v = porDiaV.find((x) => x.dia === d);
    dias.push({ dia: d, sesiones: v ? v.sesiones : 0, toques: t ? t.toques : 0, mensajes: t ? t.mensajes : 0 });
  }

  const porHora = await q(`SELECT EXTRACT(HOUR FROM creado_en AT TIME ZONE '${ZONA}')::int AS hora, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} GROUP BY 1 ORDER BY 1`);
  const horas = Array.from({ length: 24 }, (_, h) => { const x = porHora.find((r) => r.hora === h); return { hora: h, toques: x ? x.toques : 0, mensajes: x ? x.mensajes : 0 }; });

  // Cruza toques y sesiones por una dimensión (tipo de página, dispositivo, origen).
  async function porDimension(col, valores) {
    const t = await q(`SELECT coalesce(${col}, 'sin dato') AS clave, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} GROUP BY 1`);
    const v = await q(`SELECT ${col} AS clave, sum(sesiones)::int AS sesiones FROM wa_widget_vistas WHERE dia BETWEEN $1::date AND $2::date GROUP BY 1`);
    const claves = [...new Set([...valores, ...t.map((x) => x.clave), ...v.map((x) => x.clave)])];
    return claves.map((k) => {
      const a = t.find((x) => x.clave === k), b = v.find((x) => x.clave === k);
      const toques = a ? a.toques : 0, mensajes = a ? a.mensajes : 0, sesiones = b ? b.sesiones : 0;
      return { clave: k, sesiones, toques, mensajes, tasa_toque: tasa(toques, sesiones), tasa_mensaje: tasa(mensajes, toques) };
    }).filter((x) => x.sesiones || x.toques).sort((x, y) => y.toques - x.toques || y.sesiones - x.sesiones);
  }
  const por_tipo_pagina = await porDimension('tipo_pagina', TIPOS_PAGINA);
  const por_dispositivo = await porDimension('dispositivo', DISPOSITIVOS);
  const por_origen = await porDimension('origen', ORIGENES);

  const productos = await q(`SELECT producto_handle AS handle, max(producto) AS producto, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} AND producto_handle IS NOT NULL GROUP BY 1 ORDER BY 3 DESC, 1 LIMIT 15`);
  const campanas = await q(`SELECT campana, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} AND campana IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15`);
  const busquedas = await q(`SELECT lower(busqueda) AS busqueda, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} AND busqueda IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15`);
  const [comp] = await q(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY segundos_sesion)::float AS mediana_segundos,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY paginas_sesion)::float AS mediana_paginas,
            count(*) FILTER (WHERE paginas_sesion IS NOT NULL AND paginas_sesion <= 1)::int AS en_primera_pagina,
            count(*) FILTER (WHERE paginas_sesion IS NOT NULL)::int AS con_dato_paginas,
            count(*) FILTER (WHERE con_gclid)::int AS con_clic_anuncio
     FROM wa_widget_toques WHERE ${ENRANGO}`,
  );
  const resultados = await sql.query(
    `SELECT coalesce(c.resultado, 'sin analizar') AS resultado, count(DISTINCT c.id)::int AS conversaciones
     FROM wa_widget_toques w JOIN whatsapp_mensajes m ON m.id = w.mensaje_id JOIN whatsapp_conversaciones c ON c.id = m.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     WHERE ${ENRANGO_W} GROUP BY 1 ORDER BY 2 DESC`, p).then((r) => r.rows);
  const [ult] = await sql.query(`SELECT max(creado_en) AS ultimo_toque, (SELECT min(creado_en) FROM wa_widget_toques) AS primer_toque FROM wa_widget_toques`).then((r) => r.rows);

  // Por variante de texto (prueba A/B), por cómo abrió WhatsApp en Android, por visita (varios toques de la misma persona) y celulares antes/después de abrir la app directo.
  const por_variante = (await q(`SELECT variante, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} AND variante IS NOT NULL GROUP BY 1 ORDER BY 1`))
    .map((x) => ({ ...x, tasa_mensaje: tasa(x.mensajes, x.toques) }));
  const por_apertura = (await q(`SELECT apertura, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} AND apertura IS NOT NULL GROUP BY 1 ORDER BY 1`))
    .map((x) => ({ ...x, tasa_mensaje: tasa(x.mensajes, x.toques) }));
  const [vis_t] = await q(
    `SELECT count(*)::int AS visitas, count(*) FILTER (WHERE toques > 1)::int AS con_varios_toques, count(*) FILTER (WHERE mensajes > 0)::int AS con_mensaje,
            count(*) FILTER (WHERE toques > 1 AND mensajes = 0)::int AS varios_sin_mensaje
     FROM (SELECT coalesce(sesion, codigo) AS v, count(*) AS toques, count(mensaje_id) AS mensajes FROM wa_widget_toques WHERE ${ENRANGO} GROUP BY 1) x`,
  );
  const [ad] = await sql.query(
    `SELECT count(*) FILTER (WHERE creado_en < ($1::date)::timestamp AT TIME ZONE '${ZONA}')::int AS antes_toques,
            count(mensaje_id) FILTER (WHERE creado_en < ($1::date)::timestamp AT TIME ZONE '${ZONA}')::int AS antes_mensajes,
            count(*) FILTER (WHERE creado_en >= ($1::date)::timestamp AT TIME ZONE '${ZONA}')::int AS despues_toques,
            count(mensaje_id) FILTER (WHERE creado_en >= ($1::date)::timestamp AT TIME ZONE '${ZONA}')::int AS despues_mensajes
     FROM wa_widget_toques WHERE dispositivo = 'movil' AND ubicacion IS DISTINCT FROM 'enlace'
       AND creado_en >= ($2::date)::timestamp AT TIME ZONE '${ZONA}' AND creado_en < (($3::date + 1))::timestamp AT TIME ZONE '${ZONA}'`,
    [FECHA_APERTURA_DIRECTA, desde, hasta],
  ).then((r) => r.rows);

  // Otros botones de WhatsApp de las páginas (ficha de producto, landings, pie, blog): se registran igual, pero separados del botón flotante.
  const [en_t] = await q(`SELECT count(*)::int AS toques, count(mensaje_id)::int AS mensajes, count(DISTINCT sesion)::int AS visitas FROM wa_widget_toques WHERE ${RANGO} AND ubicacion = 'enlace'`);
  const en_pagina = await q(`SELECT coalesce(pagina, 'sin dato') AS pagina, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${RANGO} AND ubicacion = 'enlace' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15`);
  const en_boton = await q(`SELECT coalesce(etiqueta, 'sin texto') AS etiqueta, count(*)::int AS toques, count(mensaje_id)::int AS mensajes FROM wa_widget_toques WHERE ${RANGO} AND ubicacion = 'enlace' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15`);
  const enlaces = {
    toques: en_t.toques, mensajes: en_t.mensajes, visitas_con_toque: en_t.visitas, tasa_mensaje: tasa(en_t.mensajes, en_t.toques),
    por_pagina: en_pagina.map((x) => ({ ...x, tasa_mensaje: tasa(x.mensajes, x.toques) })),
    por_boton: en_boton.map((x) => ({ ...x, tasa_mensaje: tasa(x.mensajes, x.toques) })),
  };

  return {
    desde, hasta, enlaces,
    totales: {
      sesiones: vis.sesiones, toques: tot.toques, mensajes: tot.mensajes,
      tasa_toque: tasa(tot.toques, vis.sesiones), tasa_mensaje: tasa(tot.mensajes, tot.toques),
      conversaciones: conv ? conv.conversaciones : 0, con_venta_o_cotizacion: conv ? conv.con_venta_o_cotizacion : 0,
    },
    dias, horas, por_tipo_pagina, por_dispositivo, por_origen, productos, campanas, busquedas, resultados,
    por_variante, por_apertura,
    por_visita: { ...vis_t, tasa_mensaje: tasa(vis_t.con_mensaje, vis_t.visitas) },
    celular_apertura_directa: { desde: FECHA_APERTURA_DIRECTA, antes: { toques: ad.antes_toques, mensajes: ad.antes_mensajes, tasa_mensaje: tasa(ad.antes_mensajes, ad.antes_toques) }, despues: { toques: ad.despues_toques, mensajes: ad.despues_mensajes, tasa_mensaje: tasa(ad.despues_mensajes, ad.despues_toques) } },
    comportamiento: {
      mediana_segundos: comp.mediana_segundos, mediana_paginas: comp.mediana_paginas,
      pct_primera_pagina: tasa(comp.en_primera_pagina, comp.con_dato_paginas), con_clic_anuncio: comp.con_clic_anuncio,
    },
    primer_toque: ult ? ult.primer_toque : null, ultimo_toque: ult ? ult.ultimo_toque : null,
  };
}

// ---------------- Endpoints ----------------
function cuerpoDe(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  const texto = typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : typeof req.rawBody === 'string' ? req.rawBody : '';
  try { return JSON.parse(texto); } catch { return null; }
}

// Público (sin sesión). GET = configuración que lee el script del sitio; POST = vista o toque (sendBeacon, texto plano con JSON).
// Nunca debe romper el sitio: ante cualquier falla responde sin error de cara al visitante.
export async function manejarWaWidgetPublico(req, res, { getSql }) {
  const permitido = cabecerasCors(req, res);
  if (req.method === 'OPTIONS') return res.status(permitido ? 204 : 403).end();
  if (req.headers?.origin && !permitido) return res.status(403).json({ error: 'Origen no permitido' });
  try {
    if (req.method === 'GET') {
      const sql = await getSql();
      const config = await leerConfig(sql);
      res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      return res.status(200).json({ ok: true, config });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = cuerpoDe(req);
    if (!b) return res.status(400).json({ error: 'Cuerpo inválido' });
    const sql = await getSql();
    if (b.accion === 'vista') {
      const v = validarVista(b);
      if (!v.ok) return res.status(400).json({ error: v.error });
      await sumarVista(sql, v.fila);
      return res.status(200).json({ ok: true });
    }
    if (b.accion === 'toque') {
      const v = validarToque(b);
      if (!v.ok) return res.status(400).json({ error: v.error });
      await guardarToque(sql, v.fila);
      return res.status(200).json({ ok: true });
    }
    if (b.accion === 'apertura') {
      const v = validarApertura(b);
      if (!v.ok) return res.status(400).json({ error: v.error });
      await guardarApertura(sql, v.fila);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (e) {
    if (req.method === 'GET') return res.status(200).json({ ok: false, config: CONFIG_DEFECTO });
    return res.status(200).json({ ok: false });
  }
}

// Con sesión. GET ?desde=&hasta= (sin fechas: últimos 30 días) = configuración + resumen. POST { accion:'guardar-config', config } = solo administradores
// (ver ESCRITURA_SOLO_ADMIN en lib/seguridad.js).
export async function manejarWaWidgetAdmin(req, res, sesion, { getSql }) {
  try {
    const sql = await getSql();
    if (req.method === 'POST') {
      const b = cuerpoDe(req) || {};
      if (b.accion !== 'guardar-config') return res.status(400).json({ error: 'Acción no válida' });
      const v = validarConfig(b.config);
      if (!v.ok) return res.status(400).json({ error: v.error });
      await guardarConfig(sql, v.config, sesion && (sesion.email || sesion.nombre));
      return res.status(200).json({ ok: true, config: v.config });
    }
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const hoy = hoyChile();
    const hasta = esFechaDia(req.query.hasta) ? req.query.hasta : hoy;
    const desde = esFechaDia(req.query.desde) ? req.query.desde : sumarDias(hasta, -29);
    if (desde > hasta) return res.status(400).json({ error: 'La fecha "desde" no puede ser posterior a "hasta"' });
    if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > 400) return res.status(400).json({ error: 'El período no puede superar 400 días' });
    let vinculo = null;
    try { vinculo = await vincularToques(sql); } catch (e) { vinculo = { error: String(e.message || e).slice(0, 160) }; }
    const [config, resumen] = await Promise.all([leerConfig(sql), resumenWidget(sql, { desde, hasta })]);
    return res.status(200).json({ config, defecto: CONFIG_DEFECTO, resumen, vinculo });
  } catch (err) {
    return res.status(200).json({ error: 'No se pudo leer el widget de WhatsApp', detail: String(err.message || err).slice(0, 200) });
  }
}
