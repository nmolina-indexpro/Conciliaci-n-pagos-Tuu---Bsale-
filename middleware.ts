// /middleware.ts
// Corre en el runtime Edge de Vercel, ANTES de servir cualquier página o
// función — es lo que realmente obliga a iniciar sesión para entrar. Usa
// Web Crypto (no el módulo "crypto" de Node, que no existe en Edge) para
// verificar la firma de la cookie de sesión.
//
// Requiere la misma variable de entorno AUTH_SECRET que usan las funciones
// de /api (lib/auth-node.js) — deben ser el mismo valor en ambos lados para
// que la firma calce.

// Sin "matcher": corre en TODAS las rutas por defecto (comportamiento base
// de Routing Middleware) — las excepciones (login, endpoints públicos) las
// filtra el propio código de abajo, así evitamos depender de la sintaxis
// exacta de un regex en el matcher.

// Rutas que se pueden ver SIN sesión (la propia página de login, y las
// llamadas que la hacen funcionar). Todo lo demás exige sesión válida.
const RUTAS_PUBLICAS = new Set([
  // Iconos del correo del cupón web (lib/cupon-web.js): los carga el programa de correo del cliente, sin sesión.
  '/correo/stock.png',
  '/correo/garantia.png',
  '/correo/soporte.png',
  '/login.html',
  '/api/auth-login',
  '/api/auth-bootstrap',
  '/captcha-acceso.js', // casilla «No soy un robot» del login y de recuperar contraseña
  '/recuperar-password.html',
  '/reset-password.html',
  '/cotizar-tienda.js',
  '/tickets-formulario.js', // script que conectan las landings y formularios del sitio al módulo de Tickets
  '/chat-widget.js', // widget del chat en vivo que carga indexstore.cl
  '/erp-formularios.js', // script de Formularios (Soporte > Formularios) que carga indexstore.cl
  '/wa-widget.js', // widget flotante de WhatsApp (Análisis > Widget WhatsApp) que carga indexstore.cl
  '/tienda-meson.js', // burbuja «Venta» del mesón en indexstore.cl (solo actúa si la tienda se abrió desde el ERP)
  '/formulario.html', // página pública de un formulario del ERP (enlace para compartir)
  '/mi-devolucion.html', // página pública «Mi devolución» (lib/devolucion-publica.js)
  '/resena.html', // página pública donde el cliente deja su reseña (lib/resenas.js)
  '/orden-servicio.html', // formulario público de la orden de servicio técnico (ficha de ingreso), también incrustado en indexstore.cl
]);

// Chat en vivo: lo llama el widget del sitio (sin sesión). Se distingue por ?recurso= (no se exime todo /api/negocio).
// La seguridad la hace el handler: origen permitido + campo trampa + tiempo mínimo + tope por IP, y el token aleatorio de cada conversación.
function esChatPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'chat-publico';
}
// Widget de WhatsApp del sitio: el script pide la configuración y avisa vistas y toques (sin sesión). Seguridad en el handler: origen permitido, validación y tope por IP.
function esWaWidgetPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'wa-widget-publico';
}

// Formularios públicos de Tickets (landings, postventa, NAS) y la tarea programada de carritos abandonados de Shopify. Se distinguen por
// ?recurso= (no se exime todo /api/negocio). La seguridad la hace cada handler: origen permitido + campo trampa + tope por IP, y CRON_SECRET.
function esTicketsPublicoPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'tickets-publico';
}
// Agenda de Servicio Técnico: el cliente agenda, cambia o anula su visita sin sesión (seguridad en el handler: campo trampa, tiempo mínimo, tope por IP y token).
function esAgendaServicioPublico(pathname, searchParams) {
  return pathname === '/agendar-servicio.html' || (pathname === '/api/negocio' && searchParams.get('recurso') === 'agenda-servicio-publico');
}
function esTicketsCarritosCronPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'tickets-carritos-cron';
}
// Copia periódica desde Zoho Desk durante la operación en paralelo (CRON_SECRET en el handler; no hace nada si el interruptor está apagado).
function esTicketsZohoSyncCronPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'tickets-zoho-sync-cron';
}
// Formularios del ERP: el script de la tienda pide la definición, envía respuestas y manda eventos de medición (sin sesión; seguridad en el handler:
// origen permitido, campo trampa, tiempo mínimo y tope por IP).
// Orden de servicio técnico (ficha de ingreso): la página pública pide la definición y envía la orden (seguridad en el handler: origen, campo trampa, tiempo mínimo, tope por IP).
function esOrdenServicioPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'orden-servicio-publico';
}
// Cupón de la ventana de la tienda: el pedido llega del navegador del visitante (origen, trampa y topes en el handler); el recordatorio usa CRON_SECRET.
function esCuponWebPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && ['cupon-web-publico', 'cupon-web-cron'].includes(searchParams.get('recurso'));
}
function esDevolucionPublica(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'devolucion-publico';
}
function esFormulariosPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'formularios-publico';
}
// Correo entrante de Soporte TI: lo llama un Google Apps Script (sin sesión). La seguridad la hace el handler con TICKETS_CORREO_KEY (x-api-key).
function esTicketsCorreoPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'tickets-correo';
}

// Reseñas: el cliente responde con el token de su correo; el cron diario lleva CRON_SECRET (lib/resenas.js).
function esResenasPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && ['resenas-publico', 'resenas-cron'].includes(searchParams.get('recurso'));
}

// getSql también sirve en Edge (@vercel/postgres es fetch-based, sin nada
// de Node puro) -- se usa acá abajo para revisar en vivo, en cada
// navegación a una página .html, cuál es el perfil ACTUAL del usuario y
// qué páginas tiene permitidas ESE perfil ahora mismo (ver más abajo por
// qué: la sesión ya no confía en la foto que quedó guardada en el token
// al momento del login).
import { getSql } from './lib/db.js';
import { paginasEfectivas } from './lib/paginas-perfil.js';
import { duenosDePagina, normalizarCorreo, esDuenoProyeccion } from './lib/acceso-privado.js';

// El webhook de WhatsApp lo llama Meta directo, sin la cookie de sesión de
// esta app -> tiene que quedar público. Vive multiplexado dentro de
// /api/negocio (mismo motivo que todo lo demás: tope de 12 funciones
// serverless del plan Hobby de Vercel), así que NO se puede eximir la ruta
// completa (dejaría público todo lo demás que maneja ese archivo) -> se
// distingue por el query param ?recurso=whatsapp-webhook específicamente.
// La seguridad real de este endpoint puntual la hace la verificación de
// firma de Meta (X-Hub-Signature-256) dentro del propio handler, ver
// manejarWhatsappWebhook en api/negocio.js.
function esWebhookWhatsappPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'whatsapp-webhook';
}

// Mailing: el webhook de eventos de SES (lo llama SNS), el worker de envío (lo llama QStash) y la baja de suscripción (la abre el destinatario desde
// su correo; vercel.json reescribe /u/:token a ?recurso=mk-baja) no traen cookie de sesión. Se distinguen por ?recurso= (no se exime todo /api/negocio) y
// se autentican dentro del handler: firma SNS, firma QStash y token HMAC (lib/mailing/manejar.js). Los recursos mk-* con sesión (importar, lanzar) NO están aquí.
function esMailingPublico(pathname, searchParams) {
  if (pathname.startsWith('/u/')) return true;
  if (/^\/logos\/[0-9a-f-]{36}\.(png|jpg)$/i.test(pathname)) return true; // logos de la biblioteca de Mailing (los ve quien recibe el correo)
  const recurso = searchParams.get('recurso');
  return pathname === '/api/negocio' && (recurso === 'mk-logo' || recurso === 'mk-webhook-ses' || recurso === 'mk-worker-enviar-lote' || recurso === 'mk-baja' || recurso === 'mk-programadas-cron');
}

// El cron diario de alertas de Sitio Web (ver vercel.json y
// manejarAlertasSitioWebNotificar en api/negocio.js) lo dispara Vercel
// Cron, sin la cookie de sesión de esta app -> mismo motivo y mismo
// patrón que el webhook de WhatsApp arriba: se distingue por el query
// param puntual, no se exime la ruta completa. La seguridad real la hace
// el chequeo de CRON_SECRET dentro del propio handler.
function esAlertasSitioWebNotificarPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'alertas-sitio-web-notificar';
}

// Cron semanal (lunes) del resumen de Servicio Técnico -- mismo motivo y
// mismo patrón que el de arriba.
function esServicioTecnicoResumenSemanalPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'servicio-tecnico-resumen-semanal';
}

// Cron diario (lunes a viernes) de seguimiento de cotizaciones -- mismo
// motivo y mismo patrón que los de arriba.
function esCotizacionesSeguimientoDiarioPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'cotizaciones-seguimiento-diario';
}

// Cron diario (todos los días) de cambios en los checkboxes de "Productos
// estancados" -- mismo motivo y mismo patrón que los de arriba.
function esProductosEstancadosFlagsNotificarPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'productos-estancados-flags-notificar';
}

// Cron diario (todos los días) de correspondencia de correo con clientes
// de Cotizaciones -- mismo motivo y mismo patrón que los de arriba.
function esCotizacionesCorreosSyncPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'cotizaciones-correos-sync';
}

// Cron de respaldo (diario) que analiza con IA las respuestas de clientes
// que nadie abrió a mano -- mismo motivo y mismo patrón que el de arriba.
function esCotizacionesCorreosAnalizarRespuestasPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'cotizaciones-correos-analizar-respuestas';
}

// Cron diario con el resumen de ejecutivos de WhatsApp -- mismo motivo y
// mismo patrón que los de arriba.
function esWhatsappEjecutivosNotificarDiarioPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'whatsapp-ejecutivos-notificar-diario';
}

// Cron semanal (domingo) del resumen de Google Ads -- mismo motivo y mismo
// patrón que los de arriba (la seguridad real es el CRON_SECRET del handler).
// Cron semanal (lunes) del recordatorio de propuestas de Modelos compatibles sin aprobar -- mismo patrón (la seguridad real es el CRON_SECRET del handler).
function esModelosCompatiblesRecordatorioPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && ['modelos-compatibles-recordatorio', 'modelos-meta-indice-cron', 'insumos-st-avisar-cron', 'nas-backup-correos-sync', 'nas-backup-informe-cron', 'ventas-resumen-semanal', 'chat-resumen-semanal', 'tickets-st-semanal', 'envios-express-cron', 'redes-sociales-cron', 'redes-media'].includes(searchParams.get('recurso'));
}

// Fotos de las lecciones de Electrónica (public/img-electronica/): los correos las cargan desde el ERP, sin sesión. Solo imágenes con nombre simple.
function esImagenElectronicaPublica(pathname) {
  return /^\/img-electronica\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(pathname);
}

// Agenda de entrevistas (Electrónica > Postulantes): el postulante abre su enlace personal (agendar.html?t=TOKEN) sin iniciar sesión. La API (recurso agenda-publica) solo
// entrega el nombre de pila y los espacios libres, y se protege con el token de cada postulante y un tope por IP (lib/seguridad.js).
function esAgendaPublica(pathname, searchParams) {
  return pathname === '/agendar.html' || (pathname === '/api/negocio' && searchParams.get('recurso') === 'agenda-publica');
}

// Cron (lunes, miércoles y viernes) de la Academia de Electrónica -- mismo patrón que los de arriba (CRON_SECRET, sin sesión).
function esElectronicaEnviarPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'electronica-enviar';
}

function esGoogleAdsResumenSemanalPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'google-ads-resumen-semanal';
}
// Correo semanal de Formularios (viernes): cron con CRON_SECRET, sin sesión (el handler lo exige).
function esFormulariosResumenSemanalPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'formularios-resumen-semanal';
}

// El píxel de seguimiento de apertura de los correos de IndexScale (ver
// manejarIndexscalePixel en api/negocio.js) lo carga el cliente de correo
// del destinatario directo, sin ninguna cookie de sesión -> mismo motivo y
// mismo patrón que los de arriba. La seguridad real la hace el token
// aleatorio por fila (?t=) que se valida dentro del propio handler, no
// algo que dependa de la sesión.
function esIndexscalePixelPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'indexscale-pixel';
}

// El registro de búsquedas del Buscador con IA del home de indexstore.cl
// (ver manejarBuscadorIaRegistrar en api/negocio.js) lo llama el Worker de
// Cloudflare, sin cookie de sesión -> mismo motivo y mismo patrón que los de
// arriba. Se distingue por el query param puntual, no se exime la ruta
// completa. La seguridad real la hace la clave BUSCADOR_IA_KEY (header
// x-api-key) dentro del propio handler.
function esBuscadorIaRegistrarPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && ['buscador-ia-registrar', 'buscador-ia-evento', 'buscador-ia-ranking', 'buscador-ia-envio', 'buscador-ia-embudo', 'buscador-ia-filtro', 'buscador-ia-descuento', 'buscador-ia-modelos', 'wa-clic-ads', 'wa-clic-ads-cron', 'descuentos-web-aviso', 'descuentos-web-cron', 'orden-colecciones-cron', 'stock-historico-cron', 'plazos-compra-cron','resumen-cambios-enviar', 'resumen-cambios-recordatorio', 'resumen-cambios-proponer', 'traspaso-stock-notificar', 'pedidos-pantalla-recordatorio', 'postventa-por-transferir', 'recepciones-stock-notificar', 'ventas-efectivo-notificar', 'notas-aviso-cron', 'mercadolibre-sync', 'cambio-imagen', 'bsale-webhook', 'indexscale-lead-web-registrar', 'cotizacion-web', 'senaletica-tv-publico'].includes(searchParams.get('recurso'));
}

// Recuperación de contraseña (ver recuperar-password.html /
// reset-password.html y manejarAuthRecuperarPassword /
// manejarAuthResetearPassword en api/negocio.js) -- por definición corre
// SIN sesión, ya que quien la usa es justamente alguien que no puede
// entrar. Mismo patrón de "distinguir por ?recurso=" que los de arriba. La
// seguridad real la hace el token aleatorio de un solo uso que llega solo
// al correo registrado, no algo ligado a la cookie de sesión.
function esAuthRecuperarPasswordPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'auth-recuperar-password';
}
function esAuthResetearPasswordPublico(pathname, searchParams) {
  return pathname === '/api/negocio' && searchParams.get('recurso') === 'auth-resetear-password';
}

// Páginas que un usuario con un perfil restringido puede ver SIEMPRE, sin
// importar qué páginas le haya marcado el administrador -- reportar-error
// es la vía de ayuda/soporte, no tendría sentido poder bloquearla (y sirve
// de destino de respaldo si un perfil quedara sin ninguna página marcada).
const PAGINAS_SIEMPRE_PERMITIDAS = new Set(['/reportar-error.html']);

function base64UrlABytes(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const base64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const binaria = atob(base64);
  const bytes = new Uint8Array(binaria.length);
  for (let i = 0; i < binaria.length; i++) bytes[i] = binaria.charCodeAt(i);
  return bytes;
}

async function verificarSesionEdge(token, secret) {
  if (!token || !secret) return null;
  try {
    const [data, firma] = token.split('.');
    if (!data || !firma) return null;

    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const valido = await crypto.subtle.verify('HMAC', key, base64UrlABytes(firma), new TextEncoder().encode(data));
    if (!valido) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlABytes(data)));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// Estado ACTUAL del usuario (activo, vencimiento y sesiones cerradas por cambio de contraseña). El token dura 7 días: sin esto, una cuenta
// desactivada o con la clave cambiada seguiría entrando hasta que expire. Caché corta por instancia para no consultar la base en cada
// llamada; si la consulta falla se deja pasar (mismo criterio que el perfil de páginas más abajo: una caída de la base no deja a todos afuera).
const estadoUsuarios = new Map();
async function usuarioSigueVigente(sesion) {
  const uid = sesion.uid;
  if (!uid) return true;
  const ahora = Date.now();
  let c = estadoUsuarios.get(uid);
  if (!c || ahora >= c.vence) {
    c = { vigente: true, sesionesDesde: 0, vence: ahora + 10000 };
    try {
      const sql = await getSql();
      // SELECT * a propósito: la columna sesiones_desde puede no existir todavía justo después de desplegar.
      const { rows } = await sql`SELECT * FROM usuarios WHERE id = ${uid};`;
      const f = rows[0];
      c = {
        vigente: Boolean(f && f.activo && !(f.expira_en && new Date(f.expira_en).getTime() <= ahora)),
        sesionesDesde: f && f.sesiones_desde ? new Date(f.sesiones_desde).getTime() : 0,
        vence: ahora + 60000,
      };
    } catch {
      // Se usa el valor por defecto de arriba, por 10 segundos.
    }
    if (estadoUsuarios.size > 500) estadoUsuarios.clear();
    estadoUsuarios.set(uid, c);
  }
  return c.vigente && !(c.sesionesDesde && (sesion.iat || 0) < c.sesionesDesde);
}

// Una petición que cambia datos y viene de OTRO origen (p. ej. otro subdominio de indexstore.cl, que comparte la cookie por ser el mismo
// «sitio») se rechaza: así una página ajena no puede actuar con la sesión de quien la visita.
function vieneDeOtroOrigen(req, url) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const origen = req.headers.get('origin');
  if (!origen) return false;
  try {
    return new URL(origen).host !== (req.headers.get('host') || url.host);
  } catch {
    return true;
  }
}

export default async function middleware(req) {
  const url = new URL(req.url);
  const { pathname } = url;
  console.log('[middleware] request a', pathname); // visible en Vercel > Logs, para confirmar que esto SI esta corriendo

  if (
    RUTAS_PUBLICAS.has(pathname) ||
    esDevolucionPublica(pathname, url.searchParams) ||
    esCuponWebPublico(pathname, url.searchParams) ||
    esWebhookWhatsappPublico(pathname, url.searchParams) ||
    esMailingPublico(pathname, url.searchParams) ||
    esAlertasSitioWebNotificarPublico(pathname, url.searchParams) ||
    esServicioTecnicoResumenSemanalPublico(pathname, url.searchParams) ||
    esCotizacionesSeguimientoDiarioPublico(pathname, url.searchParams) ||
    esProductosEstancadosFlagsNotificarPublico(pathname, url.searchParams) ||
    esCotizacionesCorreosSyncPublico(pathname, url.searchParams) ||
    esCotizacionesCorreosAnalizarRespuestasPublico(pathname, url.searchParams) ||
    esWhatsappEjecutivosNotificarDiarioPublico(pathname, url.searchParams) ||
    esGoogleAdsResumenSemanalPublico(pathname, url.searchParams) ||
    esFormulariosResumenSemanalPublico(pathname, url.searchParams) ||
    esElectronicaEnviarPublico(pathname, url.searchParams) ||
    esImagenElectronicaPublica(pathname) ||
    esAgendaPublica(pathname, url.searchParams) ||
    esAgendaServicioPublico(pathname, url.searchParams) ||
    esModelosCompatiblesRecordatorioPublico(pathname, url.searchParams) ||
    esIndexscalePixelPublico(pathname, url.searchParams) ||
    esBuscadorIaRegistrarPublico(pathname, url.searchParams) ||
    esTicketsPublicoPublico(pathname, url.searchParams) ||
    esTicketsCarritosCronPublico(pathname, url.searchParams) ||
    esTicketsZohoSyncCronPublico(pathname, url.searchParams) ||
    esTicketsCorreoPublico(pathname, url.searchParams) ||
    esChatPublico(pathname, url.searchParams) ||
    esWaWidgetPublico(pathname, url.searchParams) ||
    esFormulariosPublico(pathname, url.searchParams) ||
    esOrdenServicioPublico(pathname, url.searchParams) ||
    esResenasPublico(pathname, url.searchParams) ||
    esAuthRecuperarPasswordPublico(pathname, url.searchParams) ||
    esAuthResetearPasswordPublico(pathname, url.searchParams)
  ) return; // deja pasar sin exigir sesión

  const cookieHeader = req.headers.get('cookie') || '';
  const match = cookieHeader.split(';').map(c => c.trim()).find(c => c.startsWith('session='));
  const token = match ? match.slice('session='.length) : null;

  const sesion = await verificarSesionEdge(token, process.env.AUTH_SECRET);

  if (!sesion) {
    // Para llamadas a /api/* devolvemos 401 en vez de redirigir (no tiene
    // sentido "redirigir" un fetch hecho desde JS).
    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'No hay sesión activa' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const destino = new URL('/login.html', req.url);
    destino.searchParams.set('next', pathname);
    return Response.redirect(destino, 302);
  }
  if (pathname.startsWith('/api/') && vieneDeOtroOrigen(req, url)) {
    return new Response(JSON.stringify({ error: 'Origen no permitido' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  if (!(await usuarioSigueVigente(sesion))) {
    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'La sesión ya no es válida. Vuelve a iniciar sesión.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' },
      });
    }
    return new Response(null, {
      status: 302,
      headers: { Location: new URL('/login.html', req.url).toString(), 'Set-Cookie': 'session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' },
    });
  }
  // Páginas privadas de una sola persona (lib/acceso-privado.js): las ve solo ese correo, aunque otra persona sea administradora, y el perfil no cuenta
  // (no se pueden repartir desde Usuarios). Quien no es el dueño vuelve al inicio. La API de la página repite la misma regla.
  // Mis notas (public/notas.html, lib/notas.js): notas personales, privadas del dueño con la misma regla que las páginas de arriba.
  if (pathname === '/notas.html' && !esDuenoProyeccion(sesion.email)) return Response.redirect(new URL('/home.html', req.url), 302);
  if (pathname === '/notas.html') return;
  const duenos = duenosDePagina(pathname);
  if (duenos) {
    if (!duenos.includes(normalizarCorreo(sesion.email))) return Response.redirect(new URL('/home.html', req.url), 302);
    return;
  }
  // Perfil de acceso a páginas (ver lib/db.js -> asegurarTablaPerfiles).
  // Solo aplica a navegación de páginas .html -- no a assets (css/js/
  // imágenes) ni a /api/*, para no romper que la página cargue sus propios
  // recursos ni llamadas de fondo. Un admin nunca queda restringido por
  // perfil (mismo criterio que api/auth-login.js).
  //
  // IMPORTANTE: acá NO se usa sesion.paginas tal cual viene en el token.
  // Ese valor es solo la foto de qué perfil/páginas tenía el usuario al
  // momento de iniciar sesión -- si un admin después edita ese perfil (o le
  // cambia el perfil asignado al usuario), un usuario que ya estaba logueado
  // seguía viendo las páginas viejas hasta por 7 días, porque nadie volvía a
  // mirar la base de datos (bug real reportado: a una vendedora con perfil
  // "Ventas" le seguía apareciendo Flujo de Caja después de sacárselo del
  // perfil). Por eso acá se vuelve a consultar en vivo cuál es el perfil
  // ACTUAL del usuario y qué páginas tiene permitidas ESE perfil ahora mismo,
  // usando sesion.uid -- sesion.paginas queda solo como respaldo por si la
  // consulta falla (BD caída, etc.), para no dejar a todo el mundo sin poder
  // navegar por un problema de infraestructura puntual.
  if (pathname.endsWith('.html') && sesion.rol !== 'admin' && !PAGINAS_SIEMPRE_PERMITIDAS.has(pathname)) {
    let paginas = sesion.paginas;
    try {
      const sql = await getSql();
      const { rows } = await sql`
        SELECT p.paginas FROM usuarios u LEFT JOIN perfiles p ON p.id = u.perfil_id
        WHERE u.id = ${sesion.uid};
      `;
      paginas = rows[0] && Array.isArray(rows[0].paginas) ? rows[0].paginas : null;
    } catch {
      // Se sigue con lo que trae el token (ver comentario de arriba).
    }
    paginas = paginasEfectivas(paginas);
    if (Array.isArray(paginas)) {
      const permitido = paginas.some(p => `/${p}` === pathname);
      if (!permitido) {
        const destino = paginas.length > 0 ? `/${paginas[0]}` : '/reportar-error.html';
        // Si el destino de respaldo también fuera la página actual (no
        // debería pasar, pero por seguridad ante loops) se deja pasar.
        if (destino !== pathname) return Response.redirect(new URL(destino, req.url), 302);
      }
    }
  }

  // Sesión válida -> continúa normalmente (no se devuelve nada).
}
