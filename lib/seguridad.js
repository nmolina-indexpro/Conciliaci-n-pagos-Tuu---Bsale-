// /lib/seguridad.js
// Controles de seguridad compartidos por las funciones /api (runtime Node):
//   - sesionVigente: la sesión del token + el estado ACTUAL del usuario en la base (activo, vencimiento, rol).
//   - exigirAdmin: corta con 403 si la sesión no es de admin (el frontend solo oculta los botones; el servidor es quien manda).
//   - limitarMemoria / limitarDb: límites de uso por usuario o por IP.

import { getSql } from './db.js';
import { usuarioDesdeRequest } from './auth-node.js';
import { paginasEfectivas } from './paginas-perfil.js';

// ── Sesión vigente ───────────────────────────────────────────────────
// El token firmado dura 7 días y lleva el rol de cuando se inició sesión: sin esto, un usuario desactivado (o al que se le quitó el
// rol admin) seguiría con acceso hasta que venza el token. Se consulta la base con una caché corta por usuario (no una consulta por
// cada llamada). Si la base falla se deja pasar con lo que trae el token, igual que hace middleware.ts, para no dejar a todos afuera.
const TTL_ESTADO_MS = 60 * 1000;
const TTL_ESTADO_ERROR_MS = 10 * 1000;
const estadoPorUsuario = new Map();

export async function sesionVigente(req) {
  const s = usuarioDesdeRequest(req);
  if (!s) return null;
  if (!s.uid) return s;
  const ahora = Date.now();
  let c = estadoPorUsuario.get(s.uid);
  if (!c || ahora >= c.vence) {
    try {
      const sql = await getSql();
      // SELECT * a propósito: la columna sesiones_desde puede no existir todavía justo después de desplegar.
      const { rows } = await sql`SELECT * FROM usuarios WHERE id = ${s.uid};`;
      c = { vence: ahora + TTL_ESTADO_MS, ok: true, fila: rows[0] || null };
    } catch {
      c = { vence: ahora + TTL_ESTADO_ERROR_MS, ok: false, fila: null };
    }
    if (estadoPorUsuario.size > 500) estadoPorUsuario.clear();
    estadoPorUsuario.set(s.uid, c);
  }
  if (!c.ok) return s;
  const f = c.fila;
  if (!f || !f.activo) return null;
  if (f.expira_en && new Date(f.expira_en).getTime() <= ahora) return null;
  // Al cambiar la contraseña se marca sesiones_desde: las sesiones abiertas antes dejan de servir.
  if (f.sesiones_desde && (s.iat || 0) < new Date(f.sesiones_desde).getTime()) return null;
  return { ...s, rol: f.rol };
}

export function olvidarEstadoUsuario(uid) {
  estadoPorUsuario.delete(uid);
}

export function exigirAdmin(sesion, res) {
  if (sesion && sesion.rol === 'admin') return true;
  res.status(403).json({ error: 'Esta acción requiere rol de administrador' });
  return false;
}

// ── Permiso por página también en la API ─────────────────────────────
// middleware.ts solo restringe la navegación a las páginas .html: sin esto, un usuario con un perfil acotado podía leer o cambiar datos
// llamando a la API directo. Cada entrada lista las páginas que HOY usan ese recurso: basta tener una. Admin y usuarios sin perfil pasan siempre.
// Al usar un recurso desde una página nueva, agregarla aquí.
const PAGINAS_CHAT_WHATSAPP = ['clientes-whatsapp.html', 'configuracion-whatsapp.html', 'compra-agil.html', 'cotizaciones-clientes.html', 'google-analytics.html', 'metas-de-venta.html', 'oportunidades-comerciales.html']; // las que cargan clientes-whatsapp.js
export const PAGINAS_POR_RECURSO = {
  'calendario-pagos': ['index.html'],
  'saldo-bci': ['index.html'],
  'facturas-compra': ['index.html'],
  'alerta-conciliacion': ['conciliacion.html'],
  'comparativo-ventas': ['comparativo-ventas.html'],
  'envios-express': ['envios-express.html'],
  'atencion-meson': ['atencion-meson.html'],
  'resenas-clientes': ['resenas-clientes.html'],
  'envio-gratis-shopify': ['productos-estancados.html'],
  'tickets': ['tickets.html', 'formularios.html'],
  'chat': ['chat-en-vivo.html', 'bot-whatsapp.html', ...PAGINAS_CHAT_WHATSAPP],
  'whatsapp-enviar-mensaje': PAGINAS_CHAT_WHATSAPP,
  'whatsapp-enviar-imagen': PAGINAS_CHAT_WHATSAPP,
  'whatsapp-mensaje-accion': PAGINAS_CHAT_WHATSAPP,
  'whatsapp-recordatorios': PAGINAS_CHAT_WHATSAPP,
  'whatsapp-bot-ejemplos': ['bot-whatsapp.html'],
  'whatsapp-bot-aprendizaje': ['bot-whatsapp.html', ...PAGINAS_CHAT_WHATSAPP],
  'whatsapp-entrenador': ['bot-whatsapp.html', ...PAGINAS_CHAT_WHATSAPP],
};

const paginasPorUsuario = new Map();
export async function tienePagina(sesion, paginas) {
  if (!sesion) return false;
  if (sesion.rol === 'admin') return true;
  const ahora = Date.now();
  let c = paginasPorUsuario.get(sesion.uid);
  if (!c || ahora >= c.vence) {
    try {
      const sql = await getSql();
      const { rows } = await sql`SELECT p.paginas FROM usuarios u LEFT JOIN perfiles p ON p.id = u.perfil_id WHERE u.id = ${sesion.uid};`;
      c = { vence: ahora + TTL_ESTADO_MS, paginas: rows[0] && Array.isArray(rows[0].paginas) ? paginasEfectivas(rows[0].paginas) : null };
    } catch {
      return false; // sin poder comprobar el permiso no se entrega el dato
    }
    if (paginasPorUsuario.size > 500) paginasPorUsuario.clear();
    paginasPorUsuario.set(sesion.uid, c);
  }
  return !Array.isArray(c.paginas) || paginas.some((p) => c.paginas.includes(p));
}

// Para las funciones de /api que no son negocio.js: devuelve la sesión si puede seguir; si no, responde y devuelve null.
export async function exigirPagina(req, res, paginas) {
  const sesion = await sesionVigente(req);
  if (!sesion) { res.status(401).json({ error: 'No hay sesión activa' }); return null; }
  if (!(await tienePagina(sesion, paginas))) { res.status(403).json({ error: 'Tu perfil no tiene acceso a esta información' }); return null; }
  return sesion;
}

// ── Límites de uso ───────────────────────────────────────────────────
// Memoria: sirve para frenar ráfagas desde una instancia (barato, sin base). No es exacto entre instancias distintas de Vercel.
const ventanasMemoria = new Map();

export function limitarMemoria(clave, max, ventanaMs) {
  const ahora = Date.now();
  let v = ventanasMemoria.get(clave);
  if (!v || ahora - v.inicio >= ventanaMs) {
    v = { inicio: ahora, n: 0 };
    ventanasMemoria.set(clave, v);
    if (ventanasMemoria.size > 5000) {
      for (const [k, x] of ventanasMemoria) if (ahora - x.inicio > 3600000) ventanasMemoria.delete(k);
    }
  }
  v.n++;
  return { permitido: v.n <= max, reintentarEnSeg: Math.max(1, Math.ceil((v.inicio + ventanaMs - ahora) / 1000)) };
}

// Base de datos: contador exacto entre instancias, para lo caro (IA, correos, mensajes de WhatsApp).
let tablaLimitesLista = false;
async function asegurarTablaLimites(sql) {
  if (tablaLimitesLista) return;
  await sql`
    CREATE TABLE IF NOT EXISTS limites_uso (
      clave TEXT NOT NULL,
      ventana BIGINT NOT NULL,
      cuenta INTEGER NOT NULL DEFAULT 0,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (clave, ventana)
    );
  `;
  tablaLimitesLista = true;
}

export async function limitarDb(sql, clave, max, ventanaSeg) {
  await asegurarTablaLimites(sql);
  const ventana = Math.floor(Date.now() / 1000 / ventanaSeg);
  const { rows } = await sql`
    INSERT INTO limites_uso (clave, ventana, cuenta) VALUES (${clave}, ${ventana}, 1)
    ON CONFLICT (clave, ventana) DO UPDATE SET cuenta = limites_uso.cuenta + 1
    RETURNING cuenta;
  `;
  if (Math.random() < 0.01) await sql`DELETE FROM limites_uso WHERE creado_en < now() - interval '2 days';`;
  const segundosRestantes = ventanaSeg - (Math.floor(Date.now() / 1000) % ventanaSeg);
  return { permitido: rows[0].cuenta <= max, reintentarEnSeg: Math.max(1, segundosRestantes) };
}

// Borra el contador de una clave (p. ej. después de un inicio de sesión correcto).
export async function limpiarLimite(sql, clave) {
  await asegurarTablaLimites(sql);
  await sql`DELETE FROM limites_uso WHERE clave = ${clave};`;
}

export function ipCliente(req) {
  const h = req.headers || {};
  const xff = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  return String(h['x-real-ip'] || xff || 'desconocida').slice(0, 64);
}

// Responde 429 y devuelve true si el límite se pasó.
export function respuestaLimite(res, resultado, mensaje = 'Demasiadas solicitudes. Espera un momento antes de volver a intentar.') {
  res.setHeader('Retry-After', String(resultado.reintentarEnSeg));
  res.status(429).json({ error: mensaje, reintentar_en_segundos: resultado.reintentarEnSeg });
}

// ── Reglas por recurso de api/negocio.js ─────────────────────────────
// Escrituras que el frontend ya ofrece SOLO a admin (botones ocultos con rolActual === 'admin'): aquí el servidor las exige también.
// Forma: { recurso: ['POST', 'PUT', ...] }. Una acción que cualquier usuario ve en pantalla NO va aquí.
export const ESCRITURA_SOLO_ADMIN = {
  'transito-envios': ['POST', 'PUT', 'DELETE'],
  'transito-envio-eventos': ['POST', 'DELETE'],
  'formularios': ['POST', 'PUT', 'DELETE'],
  'wa-widget': ['POST'], // guardar la configuración del widget de WhatsApp del sitio
  // Mailing (mk-*) NO va aquí: lo puede usar un administrador o un perfil que incluya mailing.html; lo valida lib/mailing/manejar.js (tieneAccesoMailing).
};

// Recursos que gastan dinero o cuota (IA, correos, mensajes de WhatsApp, APIs externas): tope por usuario, contado en la base.
// Forma: { recurso: [máximo, ventana en segundos] }.
export const RECURSOS_COSTOSOS = {
  'whatsapp-analizar': [60, 300],
  'whatsapp-analizar-pendientes': [60, 300],
  'whatsapp-reanalizar-desactualizadas': [30, 300],
  'whatsapp-enviar-mensaje': [60, 300],
  'whatsapp-mensaje-accion': [60, 300],
  'whatsapp-enviar-imagen': [60, 300],
  'whatsapp-recordatorios': [120, 300],
  'whatsapp-pendientes': [120, 300], // incluye «sugerir_ia» (una llamada a Gemini por vez)
  'comparador-cotizacion-imagen': [30, 300],
  'identificacion-modelo-foto': [30, 300],
  'indexpro-enviar-presentacion': [30, 300],
  'indexscale-enviar-presentacion': [30, 300],
  'indexscale-enviar-recontacto': [30, 300],
  'insumos-st-avisar': [30, 300],
  'notificacion-probar': [20, 300],
  'google-ads-analisis': [30, 300],
  'ventas-vs-ads': [30, 300],
  'search-console': [60, 300],
  'instagram': [60, 300],
  'ventas-detalle-ia': [20, 300],
  'atencion-meson': [120, 300], // solo los POST: año del modelo y lectura de etiquetas (Gemini), y registro de atenciones (consulta Bsale)
  'tickets-resumen': [150, 300], // una llamada corta a Gemini por ticket nuevo o con novedades
  'ventas-detalle-hoy': [60, 300],
  'ventas-detalle-conciliar': [20, 300],
  'mk-contactos-importar': [60, 300],
  'mk-campana-lanzar': [10, 300],
  'mk-campana-probar': [30, 300],
  'mk-diseno': [40, 300], // panel de diseño con IA: cada «generar» es una llamada a Gemini
  'reuniones': [300, 300], // Reuniones: el audio sube en partes (una reunión larga son decenas de peticiones) más las llamadas a Gemini
  'asistente': [30, 300],// Asistente del ERP: cada pregunta son 1 a 5 llamadas a Gemini (el tope diario está en lib/asistente.js)
};

const LIMITE_GENERAL = [600, 60000]; // llamadas por minuto y usuario (una página normal hace decenas, no cientos)

// Se llama justo después de validar la sesión. Devuelve null si puede seguir, o { status, cuerpo, reintentarEnSeg } si se debe cortar.
export async function controlarAcceso(req, sesion, recurso) {
  const clave = String(sesion.uid || sesion.email);
  const general = limitarMemoria('u:' + clave, LIMITE_GENERAL[0], LIMITE_GENERAL[1]);
  if (!general.permitido) {
    return { status: 429, reintentarEnSeg: general.reintentarEnSeg, cuerpo: { error: 'Demasiadas solicitudes. Espera un momento antes de volver a intentar.', reintentar_en_segundos: general.reintentarEnSeg } };
  }

  const metodosAdmin = ESCRITURA_SOLO_ADMIN[recurso];
  if (metodosAdmin && metodosAdmin.includes(req.method) && sesion.rol !== 'admin') {
    return { status: 403, cuerpo: { error: 'Esta acción requiere rol de administrador' } };
  }

  const paginas = PAGINAS_POR_RECURSO[recurso];
  if (paginas && !(await tienePagina(sesion, paginas))) {
    return { status: 403, cuerpo: { error: 'Tu perfil no tiene acceso a esta función' } };
  }

  const costoso = RECURSOS_COSTOSOS[recurso];
  if (costoso && req.method !== 'GET') {
    try {
      const sql = await getSql();
      const r = await limitarDb(sql, `${recurso}:${clave}`, costoso[0], costoso[1]);
      if (!r.permitido) {
        return { status: 429, reintentarEnSeg: r.reintentarEnSeg, cuerpo: { error: 'Se alcanzó el límite de uso de esta acción. Intenta de nuevo en unos minutos.', reintentar_en_segundos: r.reintentarEnSeg } };
      }
    } catch { /* si la base falla, no se bloquea la acción por el contador */ }
  }
  return null;
}

// Recursos públicos (sin sesión) y su tope por IP en memoria: [máximo, ventana en ms]. Solo los que NO llevan clave de servicio: los que
// llama el Worker de Cloudflare llegan todos desde las mismas IP de Cloudflare y un tope por IP cortaría a visitantes legítimos.
export const LIMITES_PUBLICOS_POR_IP = {
  'auth-recuperar-password': [10, 15 * 60000],
  'auth-resetear-password': [10, 15 * 60000],
  'cotizacion-web': [60, 60000],
  'senaletica-tv-publico': [30, 60000], // lo pide el canal Roku de la pantalla del local al arrancar o relanzar; el tope frena solo abusos de volumen
  'indexscale-pixel': [300, 60000],
  'resenas-publico': [30, 60000],
  'mk-baja': [120, 60000], // baja de suscripción: el token firmado ya la protege; el tope frena solo abusos de volumen (el webhook de SNS y el worker de QStash se autentican por firma y no llevan tope)
  'wa-widget-publico': [120, 60000], // widget de WhatsApp del sitio: 1 petición de configuración por página + 1 aviso por visita + 1 por toque; el tope deja pasar oficinas tras la misma IP y frena el relleno de datos a mano
  'chat-publico': [240, 60000], // chat en vivo: un visitante consulta cada 3 s (20/min); el tope deja pasar oficinas con varias personas tras la misma IP. Las sesiones nuevas tienen su propio tope (lib/chat.js)
  'agenda-publica': [90, 10 * 60000], // agenda de entrevistas del postulante: cada visita son 1 o 2 peticiones; el token (24 caracteres aleatorios) ya protege cada enlace y este tope frena el adivinar enlaces
  'tickets-publico': [30, 10 * 60000], // formularios públicos de leads y postventa: ~15 envíos cada 10 minutos por IP (cada envío son 2 peticiones: aviso previo + envío)
};

export function controlarPublicoPorIp(req, recurso) {
  const regla = LIMITES_PUBLICOS_POR_IP[recurso];
  if (!regla) return null;
  const r = limitarMemoria(`ip:${recurso}:${ipCliente(req)}`, regla[0], regla[1]);
  return r.permitido ? null : r;
}
