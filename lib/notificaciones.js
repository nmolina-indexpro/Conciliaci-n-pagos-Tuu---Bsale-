// /lib/notificaciones.js
// ══════════════════════════════════════════════════════════════════════
// Notificaciones por correo -- suscriptores y frecuencia configurables
// ══════════════════════════════════════════════════════════════════════
// Pedido del usuario: un solo lugar (página Usuarios) para administrar
// quién recibe CADA notificación del sistema, en vez de listas de correos
// fijas en el código como antes (una por cron: alertas de sitio web,
// resumen semanal de Servicio Técnico, seguimiento de cotizaciones,
// cambios en productos estancados -- y la nueva de ejecutivos WhatsApp).
//
// Vive en lib/ (no en api/negocio.js) porque dos funciones serverless
// DISTINTAS lo necesitan: api/negocio.js (los crons que arman y mandan
// cada reporte) y api/usuarios.js (el CRUD que administra config +
// suscriptores desde la página Usuarios) -- importar un archivo de otro
// sería traer todo api/negocio.js (enorme) al bundle de api/usuarios.js
// sin necesidad.
//
// "tipo" es un id de texto fijo en el código (no una tabla aparte en la
// base) -- agregar un tipo de notificación nuevo siempre implica escribir
// el código que arma ese reporte, así que no tiene sentido que alguien
// pueda "crear un tipo" desde la UI sin ese código existiendo. La UI solo
// administra QUIÉN se suscribe a cada tipo YA EXISTENTE y con qué
// frecuencia se manda.
//
// Importante sobre "frecuencia": los crons de Vercel (ver vercel.json)
// siguen disparándose a la hora fija que ya tenían (una vez al día, plan
// Hobby) -- cambiar la frecuencia a "semanal" NO cambia CUÁNDO Vercel llama
// a la función, sino que hace que la función, al correr, revise si HOY le
// toca mandar algo (ver notificacionDebeEnviarseHoy) y si no, no haga nada.
// Lo mismo para "activa" (apagar una notificación sin borrar a sus
// suscriptores). No hay forma de que una página web cambie la hora exacta
// en que Vercel invoca un cron sin desplegar un vercel.json nuevo -- por
// eso NO se ofrece una hora configurable, solo frecuencia/día.
// Categorías para ordenar la lista de Usuarios > Notificaciones (el orden de esta lista es el que se muestra).
export const CATEGORIAS_NOTIFICACION = [
  { id: 'comercial', nombre: 'Comercial', icono: '💼' },
  { id: 'web', nombre: 'Sitio web', icono: '🌐' },
  { id: 'analisis', nombre: 'Análisis', icono: '📊' },
  { id: 'compras', nombre: 'Compras', icono: '📦' },
  { id: 'inventario', nombre: 'Inventario', icono: '📦' },
  { id: 'servicio', nombre: 'Servicio técnico', icono: '🛠️' },
  { id: 'postventa', nombre: 'Postventa', icono: '🧾' },
  { id: 'erp', nombre: 'ERP', icono: '⚙️' },
];
// REGLA DE DISEÑO: todo correo de notificación (los de esta lista, hoy y los que se agreguen) se arma con las piezas de lib/correo-base.js
// (encabezado azul, tarjetas de cifras, avisos "Requiere atención", tablas cortas, botón al ERP, leyenda "Cómo leerlo" y pie estándar) y sin montos,
// ventas ni costos de la empresa. Al crear un tipo nuevo: 1) agregarlo aquí con su categoría, 2) armar el correo con correo-base en una función pura
// (ejemplos: lib/correos-notificaciones.js, lib/servicio-tecnico-correo.js), 3) guardar el último correo con marcarNotificacionEnviada(sql, tipo, { asunto, html }).
export const TIPOS_NOTIFICACION = {
  'alertas-sitio-web': { categoria: 'web', nombre: 'Alertas de sitio web (precio/stock)', destinatariosPorDefecto: ['lcelis@indexstore.cl', 'nmolina@indexstore.cl'] },
  'servicio-tecnico-resumen-semanal': { categoria: 'servicio', nombre: 'Resumen semanal de Servicio Técnico', frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 1 }, destinatariosPorDefecto: ['nmolina@indexstore.cl', 'nathalia@indexstore.cl'] },
  'cotizaciones-seguimiento-diario': { categoria: 'comercial', nombre: 'Cotizaciones: qué hacer hoy, lunes y jueves (seguimiento, en riesgo y por recontactar, priorizado por monto y días)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'productos-estancados-flags': { categoria: 'analisis', nombre: 'Cambios en productos estancados', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'resumen-cambios-diario': { categoria: 'erp', nombre: 'Resumen diario de cambios (tienda, ERP, buscador)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'resumen-cambios-recordatorio': { categoria: 'erp', nombre: 'Recordatorio: generar y enviar el resumen de cambios (si hubo cambios en la web y en el ERP)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'whatsapp-ejecutivos-diario': { categoria: 'comercial', nombre: 'Resumen semanal de WhatsApp (viernes): ejecutivos y análisis de los últimos 7 días, incluye al asistente IA como un ejecutivo más', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'indexscale-lead-web': { categoria: 'comercial', nombre: 'Lead nuevo en el sitio indexscale.cl (formularios de contacto, demo y diagnóstico), al instante', destinatariosPorDefecto: ['nmolina@indexstore.cl', 'lcelis@indexstore.cl', 'nathalia@indexstore.cl'] },
  'modelos-compatibles-pendientes': { categoria: 'comercial', nombre: 'Modelos compatibles: propuestas creadas que siguen sin aprobar (lunes, solo si hay pendientes)', destinatariosPorDefecto: ['lcelis@indexstore.cl', 'nmolina@indexstore.cl', 'nathalia@indexstore.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 1 } },
  'transito-envio-nuevo': { categoria: 'compras', nombre: 'Envío nuevo en tránsito: carga en camino o en preparación (al instante, cuando el envío queda con sus productos)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  // Al instante, cada vez que un cliente crea una cotización en indexstore.cl (/pages/cotizar): quién es, qué cotizó y cómo contactarlo (lib/correo-cotizacion-web.js). Sin montos.
  'cotizacion-web-nueva': { categoria: 'comercial', nombre: 'Cotización web nueva: un cliente creó una cotización en indexstore.cl (al instante)', destinatariosPorDefecto: [], correosFijos: ['snunez@indexstore.cl', 'dtorres@indexstore.cl', 'nathalia@indexstore.cl', 'nmolina@indexpro.cl'] },
  'pedido-pantalla-nuevo': { categoria: 'compras', nombre: 'Producto a pedido nuevo: se anotó un pedido y hay que ejecutar la compra al proveedor (al instante)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl', 'nathalia@indexstore.cl'] },
  // Un vendedor anota un producto sin precio (estado "Consultar precio"): al instante, para que se cotice y se anote el precio con IVA. Sin montos.
  'producto-consulta-precio': { categoria: 'compras', nombre: 'Producto a pedido: consulta de precio nueva, un vendedor necesita el precio con IVA (al instante)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'] },
  // Cada cambio que se guarda en un pedido de Productos a pedido (estado, precio, foto o cualquier dato), al instante y sin montos: quienes estén inscritos aquí reciben un correo por cambio.
  'pedido-pantalla-cambio': { categoria: 'compras', nombre: 'Producto a pedido: cada cambio en un pedido (estado, precio, foto o cualquier dato), un correo por cambio (al instante)', destinatariosPorDefecto: ['nathalia@indexstore.cl'], correosFijos: ['nmolina@indexpro.cl'] },
  // Recordatorio diario (cron 13:10 UTC): pedidos de producto que llevan 3 o más días pendientes de compra; se repite cada 3 días hasta que se marquen como comprados. Solo sale si hay alguno.
  'pedido-pantalla-recordatorio': { categoria: 'compras', nombre: 'Producto a pedido sin comprar tras 3 días: recordatorio de la compra pendiente (cada 3 días, solo si hay pedidos pendientes)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl', 'nathalia@indexstore.cl'] },
  // Ingresos de Bsale (Stock > Recepciones) del día anterior, en un solo correo con proveedor, documento y cada producto con su miniatura. Sin montos.
  'recepciones-stock-diario': { categoria: 'compras', nombre: 'Ingresos de mercadería del día anterior (Bsale > Stock > Recepciones): proveedor, documento y productos con miniatura', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'] },
  // Ventas de Bsale pagadas (en todo o en parte) con EFECTIVO, de ayer y anteayer: documento, cliente, hora y monto cobrado en efectivo (excepción pedida: este aviso SÍ lleva montos).
  'ventas-efectivo-diario': { categoria: 'comercial', nombre: 'Ventas pagadas en efectivo (ayer y anteayer): documento, cliente, hora, monto y total recolectado', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl', 'polivares@indexstore.cl'] },
  // Resumen semanal de ventas (lib/ventas-resumen-correo.js): venta día por día, productos y servicios, comparativos, cómo va el mes y pronóstico de venta y margen a fin de mes.
  // EXCEPCIÓN pedida a la regla de sin montos (2026-11-15): SÍ lleva ventas y margen; por eso va solo a administradores (correosFijos). Si se agregan destinatarios, recordar que trae cifras de la empresa.
  'ventas-resumen-lunes': { categoria: 'comercial', nombre: 'Resumen de ventas de la semana anterior (lunes): día por día, productos y servicios, comparativos, y pronóstico de venta y margen del mes', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 1 } },
  'ventas-resumen-viernes': { categoria: 'comercial', nombre: 'Resumen de ventas de la semana hasta ayer (viernes): día por día, productos y servicios, comparativos, y pronóstico de venta y margen del mes', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 5 } },
  // Compras > Plazos de compra: hasta cuándo pagar y cuántas unidades pedir para no quedar sin stock. Sin montos. Cron diario; envía solo cuando aparece un producto nuevo con plazo cercano, o cada 7 días.
  // Los destinatarios se agregan desde Usuarios > Notificaciones.
  'plazos-compra': { categoria: 'compras', nombre: 'Plazos de compra: hasta cuándo pagar y cuántas unidades pedir para no quedar sin stock', destinatariosPorDefecto: [] },
  'traspaso-stock-modelos': { categoria: 'inventario', nombre: 'Traspaso de stock (lunes, miércoles y viernes): un modelo de pantalla no principal se agotó (traspasar desde el principal)', destinatariosPorDefecto: ['nathalia@indexstore.cl', 'nmolina@indexstore.cl'] },
  // correosFijos: direcciones que SIEMPRE reciben este aviso (además de quienes se agreguen en el panel); no tienen que ser usuarios del ERP.
  'insumos-stock-critico': { categoria: 'compras', nombre: 'Insumos de Servicio Técnico en stock crítico: UN solo aviso de compra (junta lo que el técnico marca en ~15 min), con el link y las unidades que sugiere', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl', 'lhernandez@indexstore.cl'] },
  // Copia de REVISIÓN del informe semanal de respaldos que se le envía al cliente (lunes 15:00): al cliente solo le llega cuando un admin lo aprueba en Soporte > IndexPro.
  'nas-informe-revision': { categoria: 'servicio', nombre: 'Informe semanal de respaldos del cliente: copia para revisar y aprobar antes de enviarlo (lunes 15:00)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'] },
  // Academia de Electrónica (Servicio Técnico > Electrónica): lunes y miércoles lección, viernes resumen; qué toca cada día sale de lib/electronica-datos.js. Sin destinatarios por defecto: se agregan en el panel.
  'electronica-leccion': { categoria: 'servicio', nombre: 'Academia de Electrónica: lección los lunes y miércoles y resumen los viernes, 08:00 (programa de 12 semanas desde el 16-11-2026)', destinatariosPorDefecto: [] },
  // Agenda de Servicio Técnico (lib/agenda-servicio.js): los técnicos se agregan como destinatarios en el panel.
  'agenda-servicio-nueva': { categoria: 'servicio', nombre: 'Agenda de visitas: un cliente agendó, cambió o anuló una visita a servicio técnico (al instante)', destinatariosPorDefecto: [] },
  // Reclutamiento (Electrónica > Postulantes): aviso al instante cuando un postulante elige, cambia o cancela su horario de entrevista. Los destinatarios se agregan en el panel.
  'entrevistas-reserva': { categoria: 'servicio', nombre: 'Entrevistas: un postulante eligió, cambió o canceló su horario de entrevista (al instante)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  'google-ads-resumen-semanal': { categoria: 'analisis', nombre: 'Resumen semanal de Google Ads (domingos, últimos 15 y 30 días)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  // Formularios (Soporte > Formularios, lib/formularios-correo.js): cada viernes, cuántos formularios se recibieron en los últimos 7 días, la conversión, el detalle por formulario frente a la
  // semana anterior, desde qué páginas y fuentes llegan y qué formularios nuevos se agregaron. Sin montos. Parte con quien lo pidió; el resto se agrega en el panel.
  'formularios-resumen-semanal': { categoria: 'web', nombre: 'Resumen semanal de Formularios (viernes): recibidos, conversión, detalle por formulario y formularios nuevos', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 5 } },
  // Soporte TI: un cliente escribió a soporteti@indexpro.cl (ticket nuevo o respuesta a uno existente), al instante y en español (lib/tickets-aviso.js). Reemplaza el aviso en inglés de Zoho Desk.
  // Solo parte con quien lo pidió; el resto del equipo se agrega en el panel (Usuarios > Notificaciones).
  'tickets-soporte-ti': { categoria: 'servicio', nombre: 'Soporte TI: un cliente creó un ticket o respondió uno por correo a soporteti@indexpro.cl (al instante)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  // Servicio Técnico (lib/tickets-st-semanal.js): los viernes, las cifras de la semana y un resumen corto de cada ticket. Quien lo recibe deja de recibir el aviso por cada respuesta de cliente
  // en las órdenes de servicio (lib/tickets-aviso.js). Sin montos. Parte con los mismos destinatarios que el aviso de tickets (se asignan bajo el objeto).
  'tickets-st-semanal': { categoria: 'servicio', nombre: 'Servicio Técnico: resumen semanal de los tickets (viernes), con un resumen de cada uno. Quien lo recibe no recibe además cada respuesta de cliente', destinatariosPorDefecto: [], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 5 } },
  // Postventa > "Por transferir" (lib/postventa-transferencias.js): hay 10 días corridos para devolverle el dinero al cliente. Un solo correo: consolidado semanal de los lunes, sin aviso por
  // ticket. Lleva montos por pedido expreso del usuario (excepción a la regla de notificaciones sin montos).
  'postventa-por-transferir-recordatorio': { categoria: 'postventa', nombre: 'Postventa: consolidado semanal de devoluciones en "Por transferir", con montos (lunes, solo si hay)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 1 } },
  // Chat en vivo (lib/correo-chat.js): un cliente lleva casi un minuto en la cola y nadie tomó el chat. Sale una sola vez por conversación y sin montos. Parte con quien lo pidió;
  // el resto del equipo que atiende el chat se agrega en el panel (Usuarios > Notificaciones).
  'chat-sin-tomar': { categoria: 'comercial', nombre: 'Chat en vivo: un cliente espera a un ejecutivo y nadie ha tomado el chat (al instante, una vez por conversación)', destinatariosPorDefecto: ['nmolina@indexstore.cl'] },
  // Resumen semanal del chat (lib/chat-resumen-correo.js): los viernes a la tarde, con los datos de sábado a viernes: chats, atendidos, tasa de conversión, leads, perdidos, tiempos, días,
  // ejecutivos, qué buscaban y el uso del asistente con IA. Sin montos. Parte con quien lo pidió; el resto se agrega en el panel.
  'chat-resumen-semanal': { categoria: 'comercial', nombre: 'Resumen semanal del chat web, ex Zoho SalesIQ (viernes): chats, atendidos, tasa de conversión, leads, perdidos, tiempos y uso del asistente', destinatariosPorDefecto: ['nmolina@indexstore.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 5 } },
  // Cupón de envío gratis de la tienda (lib/cupon-web-resumen.js): lunes 14:00, resultados de la semana anterior. Sin montos. Lo dispara el cron del cupón.
  'cupon-web-semanal': { categoria: 'web', nombre: 'Cupón de envío gratis (lunes 14:00): vistas, correos, cupones usados y pedidos de la semana anterior', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'], frecuenciaPorDefecto: { frecuencia: 'semanal', dia_semana: 1 } },
  // Presupuesto de la IA (lib/gemini-presupuesto.js): al instante, cuando queda poco saldo estimado o Google rechaza una llamada por falta de saldo. Sin montos.
  'gemini-saldo-bajo': { categoria: 'erp', nombre: 'Gemini (IA del bot de WhatsApp y del asistente): queda poco presupuesto o se agotó (al instante)', destinatariosPorDefecto: [], correosFijos: ['nmolina@indexpro.cl'] },
};
TIPOS_NOTIFICACION['tickets-st-semanal'].destinatariosPorDefecto = TIPOS_NOTIFICACION['tickets-soporte-ti'].destinatariosPorDefecto;

// PROGRAMACIÓN REAL de cada notificación (lo que fija vercel.json o el momento en que ocurre el evento). La frecuencia/día que se elige en Usuarios > Notificaciones
// solo sirve si la notificación corre TODOS los días: si el cron corre solo ciertos días y se elige otro, el correo no sale nunca (error real: el Resumen semanal de
// Servicio Técnico quedó en "Martes" con un cron que solo corre los lunes y dejó de enviarse). Por eso:
//   · 'instantanea' -> se envía cuando ocurre el evento; no tiene frecuencia (solo activa/inactiva);
//   · 'fija'        -> el cron corre en días fijos (texto); la frecuencia elegida se ignora (solo activa/inactiva);
//   · 'dias'        -> el cron corre solo esos días (0 = domingo ... 6 = sábado): la frecuencia semanal solo admite uno de ellos.
// Las que no figuran aquí corren todos los días y aceptan "diaria" o "semanal" con cualquier día. Al cambiar un cron en vercel.json, actualizar esta lista.
export const PROGRAMACION_NOTIFICACION = {
  'cotizaciones-seguimiento-diario': { modo: 'fija', texto: 'los lunes y jueves' },
  'whatsapp-ejecutivos-diario': { modo: 'fija', texto: 'los viernes' },
  'traspaso-stock-modelos': { modo: 'fija', texto: 'lunes, miércoles y viernes' },
  'insumos-stock-critico': { modo: 'dias', dias: [1, 2, 3, 4, 5, 6], texto: 'de lunes a sábado' },
  'indexscale-lead-web': { modo: 'instantanea', texto: 'al instante, cuando llega un lead' },
  'transito-envio-nuevo': { modo: 'instantanea', texto: 'al instante, cuando el envío queda con sus productos' },
  'cotizacion-web-nueva': { modo: 'instantanea', texto: 'al instante, cuando un cliente crea una cotización' },
  'pedido-pantalla-nuevo': { modo: 'instantanea', texto: 'al instante, cuando se anota un pedido' },
  'producto-consulta-precio': { modo: 'instantanea', texto: 'al instante, cuando un vendedor anota una consulta de precio' },
  'pedido-pantalla-cambio': { modo: 'instantanea', texto: 'al instante, con cada cambio que se guarda en un pedido' },
  'google-ads-resumen-semanal': { modo: 'fija', texto: 'los domingos' },
  'formularios-resumen-semanal': { modo: 'fija', texto: 'los viernes' },
  'nas-informe-revision': { modo: 'fija', texto: 'los lunes' },
  'electronica-leccion': { modo: 'fija', texto: 'lunes y miércoles (lección) y viernes (resumen)' },
  'entrevistas-reserva': { modo: 'instantanea', texto: 'al instante, cuando un postulante elige o cambia su horario de entrevista' },
  'agenda-servicio-nueva': { modo: 'instantanea', texto: 'al instante, cuando un cliente agenda, cambia o anula una visita' },
  'tickets-soporte-ti': { modo: 'instantanea', texto: 'al instante, cuando un cliente escribe a soporteti@indexpro.cl' },
  'postventa-por-transferir-recordatorio': { modo: 'fija', texto: 'los lunes' },
  'tickets-st-semanal': { modo: 'fija', texto: 'los viernes' },
  'chat-sin-tomar': { modo: 'instantanea', texto: 'al instante, cuando un cliente lleva casi un minuto esperando en la cola del chat' },
  'chat-resumen-semanal': { modo: 'fija', texto: 'los viernes' },
  'ventas-resumen-lunes': { modo: 'fija', texto: 'los lunes' },
  'ventas-resumen-viernes': { modo: 'fija', texto: 'los viernes' },
  'cupon-web-semanal': { modo: 'fija', texto: 'los lunes a las 14:00' },
  'gemini-saldo-bajo': { modo: 'instantanea', texto: 'al instante, cuando queda poco presupuesto de IA o se agota' },
};
const NOMBRES_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const programacionDe = tipo => PROGRAMACION_NOTIFICACION[tipo] || null;

// Texto de error si la frecuencia pedida no se puede cumplir con la programación real; null si está bien.
export function validarFrecuencia(tipo, frecuencia, dia) {
  const p = programacionDe(tipo);
  if (!p) return null;
  if (p.modo === 'instantanea' || p.modo === 'fija') return `Esta notificación se envía ${p.texto}: no tiene frecuencia que cambiar.`;
  if (p.modo === 'dias' && frecuencia === 'semanal' && !p.dias.includes(dia)) return `Esta notificación solo corre ${p.texto}: elige uno de esos días (no ${NOMBRES_DIA[dia] || 'ese día'}).`;
  return null;
}
// Advertencia si la configuración guardada hace que el correo no salga nunca; null si está bien.
export function advertenciaConfig(tipo, config) {
  const p = programacionDe(tipo);
  if (!p || p.modo !== 'dias' || !config || config.frecuencia !== 'semanal' || config.dia_semana == null) return null;
  return p.dias.includes(config.dia_semana) ? null : `El día configurado (${NOMBRES_DIA[config.dia_semana]}) no coincide con los días en que corre (${p.texto}): no se enviará. Elige otro día.`;
}

// La primera vez que corre un tipo (todavía sin fila de configuración ni
// suscriptores) se siembra con los destinatarios que antes estaban fijos
// en el código -- así este refactor no corta en seco un correo que ya se
// estaba mandando, mientras nadie entra a la página Usuarios a
// configurarlo de verdad. Una vez que alguien agrega o saca a un
// suscriptor (aunque sea el mismo que ya estaba), la siembra no se vuelve
// a aplicar -- ver el chequeo "ya tiene al menos uno" más abajo.
export async function asegurarConfigYSuscriptoresPorDefecto(sql, tipo) {
  const info = TIPOS_NOTIFICACION[tipo];
  if (!info) return;
  const { rows: filaNueva } = await sql`INSERT INTO notificaciones_config (tipo) VALUES (${tipo}) ON CONFLICT (tipo) DO NOTHING RETURNING tipo;`;
  const { rows: yaTiene } = await sql`SELECT 1 FROM notificaciones_suscriptores WHERE tipo = ${tipo} LIMIT 1;`;
  if (yaTiene.length > 0) return;
  // Frecuencia inicial (solo la primera vez, junto con los destinatarios): para que la lista muestre «Semanal · Lunes» y no «Diaria» en lo que corre una vez por semana.
  // Solo si la fila se acaba de crear: si no, quedarse sin destinatarios volvía a pisar la frecuencia que alguien había elegido.
  if (info.frecuenciaPorDefecto && filaNueva.length > 0) await sql`UPDATE notificaciones_config SET frecuencia = ${info.frecuenciaPorDefecto.frecuencia}, dia_semana = ${info.frecuenciaPorDefecto.dia_semana} WHERE tipo = ${tipo};`;
  for (const email of info.destinatariosPorDefecto || []) {
    const { rows: usuarioRows } = await sql`SELECT id FROM usuarios WHERE email = ${email};`;
    if (usuarioRows[0]) {
      await sql`INSERT INTO notificaciones_suscriptores (tipo, usuario_id) VALUES (${tipo}, ${usuarioRows[0].id}) ON CONFLICT DO NOTHING;`;
    }
  }
}

export function notificacionDebeEnviarseHoy(config) {
  if (!config || config.activa === false) return false;
  if (config.frecuencia === 'semanal' && config.dia_semana != null) {
    // Día de la semana en Chile, no UTC -- un cron que corre a las 13:00 UTC
    // (10am Chile en horario de verano, 9am en invierno) ya cae del lado
    // correcto del cambio de día en Chile de todas formas, pero se calcula
    // explícito para no depender de esa coincidencia.
    const hoyChile = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Santiago' }));
    if (hoyChile.getDay() !== config.dia_semana) return false;
  }
  return true;
}

// Devuelve los correos activos suscritos a "tipo" -- sembrando primero los
// destinatarios de antes si nadie ha configurado nada todavía.
export async function obtenerSuscriptoresEmail(sql, tipo) {
  await asegurarConfigYSuscriptoresPorDefecto(sql, tipo);
  const { rows } = await sql`
    SELECT u.email FROM notificaciones_suscriptores ns
    JOIN usuarios u ON u.id = ns.usuario_id AND u.activo = true
    WHERE ns.tipo = ${tipo};
  `;
  // Más las direcciones fijas del tipo (si las tiene), sin repetir ninguna.
  const info = TIPOS_NOTIFICACION[tipo];
  const vistos = new Set(), todos = [];
  for (const email of [...rows.map(r => r.email), ...((info && info.correosFijos) || [])]) {
    const k = String(email || '').trim().toLowerCase();
    if (k && !vistos.has(k)) { vistos.add(k); todos.push(String(email).trim()); }
  }
  return todos;
}

// true si corresponde mandar HOY según la frecuencia configurada (o true
// por defecto, diaria, si nadie ha tocado la configuración todavía).
export async function notificacionDebeEnviarse(sql, tipo) {
  await asegurarConfigYSuscriptoresPorDefecto(sql, tipo);
  const { rows } = await sql`SELECT frecuencia, dia_semana, activa FROM notificaciones_config WHERE tipo = ${tipo};`;
  // Instantáneas y de días fijos: la frecuencia/día guardados no cuentan (solo si está activa), así una configuración vieja o equivocada no las apaga en silencio.
  const p = programacionDe(tipo);
  if (p && (p.modo === 'instantanea' || p.modo === 'fija')) return Boolean(rows[0]) && rows[0].activa !== false;
  return notificacionDebeEnviarseHoy(rows[0]);
}

// contenido = { asunto, html } del correo que se mandó: se guarda como "último correo" para mostrarlo en la página Usuarios > Notificaciones.
const MAX_HTML_GUARDADO = 400000; // tope de seguridad por correo
export async function marcarNotificacionEnviada(sql, tipo, contenido) {
  const asunto = contenido && contenido.asunto ? String(contenido.asunto).slice(0, 300) : null;
  const html = contenido && contenido.html ? String(contenido.html).slice(0, MAX_HTML_GUARDADO) : null;
  await sql`UPDATE notificaciones_config SET ultimo_envio_en = now(),
    ultimo_asunto = COALESCE(${asunto}::text, ultimo_asunto), ultimo_html = COALESCE(${html}::text, ultimo_html) WHERE tipo = ${tipo};`;
}
