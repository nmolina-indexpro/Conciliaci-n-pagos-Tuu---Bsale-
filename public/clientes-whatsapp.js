// public/clientes-whatsapp.js
// Módulo "Clientes WhatsApp" — CRM de conversaciones. Ver api/negocio.js
// (recurso whatsapp-*) para los endpoints y lib/db.js (asegurarTablaWhatsapp)
// para el esquema. Sin framework, igual que el resto del panel.

let rolActual = null;
let usuariosActivos = []; // [{id,nombre}] para el selector de Responsable

const ESTADO_LABEL = {
  nueva: 'Nueva', abierta: 'Abierta', esperando_cliente: 'Esperando cliente',
  seguimiento: 'Seguimiento', cerrada: 'Cerrada', sin_respuesta: 'Sin respuesta',
};
const ESTADO_BADGE = {
  nueva: 'b-azul', abierta: 'b-verde', esperando_cliente: 'b-ambar',
  seguimiento: 'b-morado', cerrada: 'b-gris', sin_respuesta: 'b-rojo',
};
const RESULTADO_LABEL = {
  venta: 'Venta', cotizacion: 'Cotización', seguimiento: 'Seguimiento', sin_stock: 'Sin stock',
  cliente_no_responde: 'Cliente dejó de responder', no_interesado: 'No interesado', consulta_resuelta: 'Consulta resuelta', otro: 'Otro',
};
const INTENCION_LABEL = {
  compra: 'Compra', consulta: 'Consulta', postventa: 'Postventa',
  servicio_tecnico: 'Servicio técnico', garantia: 'Garantía', seguimiento: 'Seguimiento',
};
const CATEGORIA_LABEL = {
  pantalla: 'Pantallas notebook', cargador: 'Cargadores', bateria: 'Baterías',
  servicio_tecnico: 'Servicio técnico', repuestos: 'Repuestos', cotizacion: 'Cotización',
  compatibilidad: 'Compatibilidad', garantia: 'Garantía', estado_pedido: 'Estado de pedido',
  postventa: 'Postventa', otra: 'Otra (la IA no la clasificó)', sin_categoria: 'Sin categorizar (sin análisis IA)',
};
const MOTIVO_PERDIDA_LABEL = {
  cliente_no_responde: 'Cliente dejó de responder', sin_stock: 'Sin stock', precio: 'Precio',
  respuesta_lenta: 'Respuesta demasiado lenta', producto_incompatible: 'Producto incompatible',
  producto_no_disponible: 'Producto/marca que no vendemos',
  sin_seguimiento: 'No se realizó seguimiento', compro_en_otro_lugar: 'Compró en la competencia', otro: 'Otro',
};
// Recomendación fija por motivo (pedido del usuario) -- pensada para el
// negocio real de IndexStore (venta de repuestos/accesorios de notebook por
// WhatsApp). "venta" y "no_interesado" no son motivos reales de
// motivo_perdida -- son valores de "resultado" que se cuelan en esta tabla
// porque el query los usa como comodín cuando falta el motivo específico
// (ver conversación con el usuario sobre el bug de manejarWhatsappAnalitica);
// quedan con su propia recomendación mientras no se corrija ese filtro.
const MOTIVO_PERDIDA_RECOMENDACION = {
  cliente_no_responde: 'Enviar un mensaje de reenganche a las 24-48h (pregunta simple o una oferta puntual) en vez de dejar la conversación morir sola.',
  sin_stock: 'Cruzar estos SKU con Alertas de Stock para priorizar reposición si son de alta demanda, y ofrecer una alternativa compatible en el momento en vez de solo decir "no hay".',
  precio: 'Revisar si hay margen para un descuento puntual en los productos que más se repiten acá, o reforzar el argumento de valor (garantía, original vs. alternativo) frente a la competencia.',
  respuesta_lenta: 'Revisar carga de vendedores en los horarios con más consultas y reforzar dotación ahí -- ver "Tiempo prom. 1ª respuesta" del dashboard para confirmar si coincide con un horario puntual.',
  producto_incompatible: 'Reforzar el uso de "Modelos de Notebook" (compatibilidad) ANTES de cotizar, para no ofrecer un repuesto que no calza con el equipo del cliente.',
  producto_no_disponible: 'Revisar estas conversaciones para detectar marcas/productos que piden seguido y hoy no se venden, y evaluar si conviene sumarlos al catálogo -- mientras tanto, seguir derivando a Aliexpress/Mercado Libre para no dejar al cliente sin alternativa.',
  sin_seguimiento: 'Activar un recordatorio automático para cotizaciones sin respuesta después de X días, y asignar responsable explícito a cada conversación para que no quede sin dueño.',
  compro_en_otro_lugar: 'Revisar precio y tiempo de respuesta de estas conversaciones puntuales para identificar si fue velocidad o precio lo que decidió la venta de la competencia.',
  otro: 'Es la categoría más grande -- vale la pena revisar estas conversaciones a mano, probablemente esconden un motivo recurrente que todavía no está en la lista.',
  venta: 'No es una pérdida real: la IA detectó que terminó en venta pero nadie la confirmó con el botón "Asociar venta". Revisar y asociarlas para que no sigan contando como pérdida.',
  no_interesado: 'Falta completar el motivo específico de pérdida en estas conversaciones (quedó solo el resultado general) -- revisar y clasificar a mano.',
};
const SEGUIMIENTO_ESTADO_LABEL = { pendiente: 'Pendiente', contactado: 'Contactado', venta: 'Venta', cerrado: 'Cerrado', no_interesado: 'No interesado' };
const SEGUIMIENTO_ESTADO_BADGE = { pendiente: 'b-ambar', contactado: 'b-azul', venta: 'b-verde', cerrado: 'b-gris', no_interesado: 'b-rojo' };

// ================= Rediseño bandeja: estado de atención / resultado =================
// Pedido del usuario: separar "estado de atención" (4 valores: Pendiente,
// En atención, Esperando al cliente, Resuelta) de "resultado comercial" (5
// valores) -- calculados a partir de DATOS REALES (último mensaje,
// primera_respuesta_segundos) en vez de depender del enum "estado" de
// whatsapp_conversaciones, que tiene 6 valores históricos ('seguimiento' y
// 'sin_respuesta' se solapan en significado con lo de acá) y puede quedar
// desactualizado si nadie lo toca a mano. No se migra ni se reescribe ese
// enum (dato histórico intacto) -- esto es solo una capa de
// visualización que nunca vuelve a escribir 'seguimiento'/'sin_respuesta'
// como estado nuevo (ver WHATSAPP_ESTADOS_ATENCION_EDITABLES más abajo).
const INTENCIONES_NO_COMERCIALES = ['postventa', 'servicio_tecnico', 'garantia'];
function esConversacionComercial(c){
  if (c.intencion) return !INTENCIONES_NO_COMERCIALES.includes(c.intencion);
  return true; // todavía sin intención detectada -- se trata como comercial hasta saber más
}
// Solo estos 4 valores se pueden ELEGIR desde la bandeja nueva (el select
// de "Estado" sigue aceptando los 6 de siempre por compatibilidad con
// datos viejos, pero un cambio manual desde acá nunca vuelve a escribir
// 'seguimiento' ni 'sin_respuesta' -- esos quedan como quedaron, sin
// reclasificar nada existente).
const WHATSAPP_ESTADOS_ATENCION_EDITABLES = ['nueva', 'abierta', 'esperando_cliente', 'cerrada'];
function estadoAtencionInfo(c){
  if (c.estado === 'cerrada') return { clave: 'resuelta', label: 'Resuelta', badge: 'b-gris' };
  if (!c.cantidadMensajes) return { clave: 'pendiente', label: 'Pendiente', badge: 'b-ambar' };
  if (c.primeraRespuestaSegundos == null) {
    // Nunca se respondió -- "Pendiente" (accionable) solo mientras siga
    // abierta la ventana de 24h de WhatsApp (mismo corte que
    // condicionPendienteSQL en el backend, para que el badge de cada fila
    // coincida con los contadores de arriba). Pasado eso, ya no se puede
    // responder con texto libre -- queda "Vencida", no desaparece ni se
    // cuenta como tarea del día.
    const dentroDeVentana = c.ultimoMensajeEn && (Date.now() - new Date(c.ultimoMensajeEn).getTime()) < 24 * 3600000;
    return dentroDeVentana
      ? { clave: 'pendiente', label: 'Pendiente', badge: 'b-ambar' }
      : { clave: 'vencida', label: 'Vencida sin responder', badge: 'b-rojo' };
  }
  if (c.ultimoMensajeDireccion === 'out') return { clave: 'esperando_cliente', label: 'Esperando al cliente', badge: 'b-azul' };
  return { clave: 'en_atencion', label: 'En atención', badge: 'b-verde' };
}
// "Venta" de resultado solo cuenta como confirmada si hay una venta
// REALMENTE asociada (c.venta, botón "Confirmar/Asociar venta") -- si la
// IA clasificó resultado='venta' pero nadie la confirmó todavía, se
// muestra como "En seguimiento" (pendiente de confirmar), nunca como
// "Venta confirmada" ni como "Venta perdida".
function resultadoComercialInfo(c){
  if (!esConversacionComercial(c)) return { clave: 'no_aplica', label: 'No aplica', badge: 'b-gris' };
  if (c.venta) return { clave: 'venta_confirmada', label: 'Venta confirmada', badge: 'b-verde' };
  if (!c.resultado) return { clave: 'sin_definir', label: 'Sin definir', badge: 'b-gris' };
  if (c.resultado === 'cotizacion' || c.resultado === 'seguimiento') return { clave: 'en_seguimiento', label: 'En seguimiento', badge: 'b-azul' };
  if (c.resultado === 'venta') return { clave: 'en_seguimiento', label: 'Venta sin confirmar', badge: 'b-azul' };
  return { clave: 'venta_perdida', label: 'Venta perdida', badge: 'b-rojo' };
}
// Probabilidad: "No aplica" en postventa/servicio técnico/garantía (no
// "0%"), "Por confirmar" si es comercial pero la IA nunca la calculó
// (nunca un porcentaje inventado), y siempre marcada como estimación de
// IA -- no existe en este sistema una probabilidad "confirmada" a mano.
function probabilidadDisplayHtml(c){
  if (!esConversacionComercial(c)) return '<span class="badge b-gris">No aplica</span>';
  if (c.probabilidadCompra == null) return '<span class="badge b-gris">Por confirmar</span>';
  return semaforoHtml(c.probabilidadCompra) + ' <span class="sub" style="font-size:10px;">estimación IA</span>';
}
// Origen de un campo "de trabajo" (intención/producto/marca/modelo/
// resultado/motivo de pérdida): si una persona ya lo editó a mano queda en
// campos_editados_manualmente (ver api/negocio.js) y la IA nunca lo vuelve
// a tocar -- si no, sigue siendo una sugerencia de IA sin validar.
function origenCampoLabel(c, campoSnake){
  return (c.camposEditadosManualmente || []).includes(campoSnake) ? '👤 agente' : '✨ IA · sin validar';
}
function fmtMinutos(min){
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
// Alerta principal de una conversación (una sola, la más relevante) -- a
// partir de datos reales (último mensaje real, fecha de seguimiento), no
// de un enum que pueda quedar desactualizado. Nunca marca "pendiente de
// respuesta del agente" una conversación donde el último mensaje es
// nuestro (esperando al cliente) -- justo la regla que pidió el usuario.
function alertaPrincipalInfo(c){
  const info = estadoAtencionInfo(c);
  if (info.clave === 'vencida') {
    const horas = c.ultimoMensajeEn ? Math.round((Date.now() - new Date(c.ultimoMensajeEn).getTime()) / 3600000) : null;
    return { texto: `Sin responder hace ${horas != null ? horas + 'h' : 'más de 24h'} — ventana de WhatsApp cerrada`, clase: 'critica', icono: '⚠️' };
  }
  if (info.clave === 'pendiente' && c.cantidadMensajes > 0) {
    const minutos = c.ultimoMensajeEn ? Math.round((Date.now() - new Date(c.ultimoMensajeEn).getTime()) / 60000) : null;
    return { texto: `Pendiente de primera respuesta${minutos != null ? ' · ' + fmtMinutos(Math.max(0,minutos)) : ''}`, clase: 'critica', icono: '⛔' };
  }
  if (info.clave === 'en_atencion') {
    const minutos = c.ultimoMensajeEn ? Math.round((Date.now() - new Date(c.ultimoMensajeEn).getTime()) / 60000) : null;
    if (minutos != null && minutos > 30) return { texto: `Esperando respuesta hace ${fmtMinutos(minutos)}`, clase: 'demorada', icono: '🟠' };
  }
  if (c.requiereSeguimiento && c.seguimientoEn) {
    const hoyStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
    const segStr = String(c.seguimientoEn).slice(0, 10);
    if (segStr <= hoyStr) return { texto: `Seguimiento ${segStr === hoyStr ? 'para hoy' : 'vencido'}`, clase: 'seguimiento', icono: '📌' };
  }
  if (!c.responsableId && !c.vendedorDetectado) return { texto: 'Sin asignar', clase: 'seguimiento', icono: '👤' };
  return null;
}
function alertaPrincipalHtml(c){
  const a = alertaPrincipalInfo(c);
  return a ? `<span class="alerta-chip ${a.clase}">${a.icono} ${escapeHtml(a.texto)}</span>` : '<span class="sub">—</span>';
}

function $(id){ return document.getElementById(id); }
function escapeHtml(s){
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// Solo http(s) o rutas relativas para href/src con datos externos (bloquea javascript:, data:, etc.)
function urlHttpSegura(u){
  const t = String(u == null ? '' : u).trim();
  return /^(https?:\/\/|\/(?!\/))/i.test(t) ? t : '';
}
function fmtNum(n){ return new Intl.NumberFormat('es-CL').format(n || 0); }
function fmtMoneda(n){ return '$' + new Intl.NumberFormat('es-CL').format(Math.round(n || 0)); }
function fmtFecha(iso){
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function fmtFechaHora(iso){
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' +
    d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
}
function fmtHora(iso){
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
}
// Punto 20: formatos amigables (43 segundos, 2m 14s, 7m 32s, 1h 14m)
function fmtDuracion(seg){
  if (seg === null || seg === undefined) return null;
  seg = Number(seg);
  if (seg < 60) return `${seg} segundos`;
  if (seg < 3600) {
    const m = Math.floor(seg / 60), s = seg % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
// Responsable real (usuario del ERP) si ya está asignado; si no, muestra
// el vendedor que la IA detectó firmando el mensaje (todavía sin cuenta
// creada) como pista visual mientras tanto.
function responsableCellHtml(c){
  if (c.responsableNombre) return escapeHtml(c.responsableNombre);
  if (c.vendedorDetectado) return `<span class="sub">${escapeHtml(c.vendedorDetectado)} <span title="Detectado por IA, todavía sin cuenta de usuario">🤖</span></span>`;
  return 'Sin asignar';
}
// "Pantalla HP 250 G8": categoría/producto detectado + marca + modelo, en
// vez de mostrar solo la marca+modelo (sin contexto de qué se pedía).
function productoDisplayHtml(c){
  const partes = [c.producto || (c.categoria ? CATEGORIA_LABEL[c.categoria] : null), c.marca, c.modelo].filter(Boolean);
  return partes.length ? escapeHtml(partes.join(' ')) : '—';
}
function shopifyCellHtml(c){
  if (!c.shopifyProductoUrl) return '—';
  // La confianza es una heurística (qué tan específica fue la búsqueda
  // que encontró el producto), no una probabilidad real -- se muestra
  // igual para que quien lo use sepa cuándo conviene confirmar a mano.
  const conf = c.shopifyProductoConfianza;
  const etiquetaConf = conf == null ? '' : conf >= 85 ? ' (alta confianza)' : conf >= 65 ? ` (${conf}% aprox.)` : ` (${conf}% — revisar)`;
  const tooltip = `${c.shopifyProductoTitulo || ''}${conf != null ? ` — confianza aprox. ${conf}%` : ''}`;
  return `<a href="${escapeHtml(urlHttpSegura(c.shopifyProductoUrl))}" target="_blank" rel="noopener" onclick="event.stopPropagation();" title="${escapeHtml(tooltip)}" class="btn-ghost btn-compact" style="text-decoration:none;white-space:nowrap;">🛒 Ver${escapeHtml(etiquetaConf)}</a>`;
}
// Venta confirmada a mano (prioridad) o, si no hay, sugerencia detectada
// automáticamente por teléfono contra Bsale (ver buscarVentaBsalePorTelefono)
// -- se distingue con "🧾 sugerido" para que quede claro que no es una
// confirmación humana, solo una pista para revisar.
function ventaCellHtml(c){
  if (c.venta) return fmtMoneda(c.montoVenta);
  if (c.bsaleDocumentoNumero) {
    const tooltip = `Detectado automáticamente por teléfono — ${c.bsaleDocumentoTipo || 'documento'} ${c.bsaleDocumentoNumero}${c.bsaleDocumentoFecha ? ', ' + fmtFecha(c.bsaleDocumentoFecha) : ''}. No es una confirmación manual.`;
    const contenido = `🧾 ${fmtMoneda(c.bsaleDocumentoMonto)} <span class="sub">(sugerido)</span>`;
    return c.bsaleDocumentoUrl
      ? `<a href="${escapeHtml(urlHttpSegura(c.bsaleDocumentoUrl))}" target="_blank" rel="noopener" onclick="event.stopPropagation();" title="${escapeHtml(tooltip)}" style="text-decoration:none;color:inherit;">${contenido}</a>`
      : `<span title="${escapeHtml(tooltip)}">${contenido}</span>`;
  }
  return '—';
}
function debounce(fn, ms){
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
// Origen de la conversación: anuncio pagado de Meta (referral) o un link
// con UTM que el cliente pegó en el chat (ver extraerUtmDeTexto) -- dos
// fuentes distintas, mismo juego de campos (fuenteTipo/Titulo/Url/Id).
const NOM_RED_ADS = { SEARCH: 'Búsqueda', CONTENT: 'Display', YOUTUBE: 'YouTube', YOUTUBE_SEARCH: 'YouTube', YOUTUBE_WATCH: 'YouTube', SEARCH_PARTNERS: 'Socios de búsqueda' };
function fuenteInfo(c){
  // Medido por el ERP: el cliente tocó un botón de WhatsApp tras un clic en un anuncio de Google y su mensaje trajo el código "ref".
  if (c.googleAds && c.googleAds.campana) {
    const g = c.googleAds;
    return { icono: '📣', texto: `Google Ads — ${g.campana}${g.red ? ' · ' + (NOM_RED_ADS[g.red] || g.red) : ''}${g.palabra ? ' · «' + g.palabra + '»' : ''}`, esSub: false };
  }
  if (c.googleAds) return { icono: '📣', texto: 'Google Ads (campaña por identificar)', esSub: false };
  if (!c.fuenteTipo) return { icono: '❓', texto: 'Origen desconocido', esSub: true };
  if (c.fuenteTipo === 'boton_sitio') return { icono: '📎', texto: `Botón WhatsApp del sitio (sin campaña)${c.fuenteTitulo ? ' — ' + c.fuenteTitulo : ''}`, esSub: false };
  if (c.fuenteTipo === 'utm') {
    const esGoogle = (c.fuenteUtmSource || '').toLowerCase().includes('google');
    return { icono: esGoogle ? '🔍' : '🔗', texto: `${esGoogle ? 'Google Ads' : 'Link con UTM'}${c.fuenteTitulo ? ' — ' + c.fuenteTitulo : ''}`, esSub: false };
  }
  return { icono: '📢', texto: `Anuncio${c.fuenteTitulo ? ' — ' + c.fuenteTitulo : ''}`, esSub: false };
}

// ---- Semáforo comercial (punto 14): color + texto, nunca solo color ----
function semaforoHtml(prob){
  if (prob === null || prob === undefined) return '<span class="semaforo b-gris" style="background:var(--surface-2);color:var(--muted);">— Sin dato</span>';
  prob = Number(prob);
  if (prob >= 76) return `<span class="semaforo alta">🟢 Alta (${prob}%)</span>`;
  if (prob >= 51) return `<span class="semaforo media">🟡 Media (${prob}%)</span>`;
  if (prob >= 26) return `<span class="semaforo baja">🟠 Baja (${prob}%)</span>`;
  return `<span class="semaforo muybaja">🔴 Muy baja (${prob}%)</span>`;
}

function badgeEstado(estado){
  return `<span class="badge ${ESTADO_BADGE[estado] || 'b-gris'}">${escapeHtml(ESTADO_LABEL[estado] || estado || '—')}</span>`;
}
function badgeResultado(resultado){
  if (!resultado) return '<span class="badge b-gris">—</span>';
  const clase = (resultado === 'venta' || resultado === 'consulta_resuelta') ? 'b-verde' : (resultado === 'cotizacion' || resultado === 'seguimiento') ? 'b-azul' : 'b-rojo';
  return `<span class="badge ${clase}">${escapeHtml(RESULTADO_LABEL[resultado] || resultado)}</span>`;
}
// Alertas visuales (punto 27)
function alertasConversacion(c){
  const chips = [];
  if (c.primeraRespuestaSegundos === null && c.cantidadMensajes > 0 && c.estado !== 'cerrada') {
    chips.push('<span class="alerta-chip critica">⛔ Sin respuesta</span>');
  } else if (c.primeraRespuestaSegundos !== null) {
    if (c.primeraRespuestaSegundos > 600) chips.push('<span class="alerta-chip critica">🔴 Atención crítica</span>');
    else if (c.primeraRespuestaSegundos > 300) chips.push('<span class="alerta-chip demorada">🟠 Atención demorada</span>');
  }
  if (c.intencion === 'compra' && !c.venta && (c.primeraRespuestaSegundos === null || c.probabilidadCompra >= 51)) {
    chips.push('<span class="alerta-chip oportunidad">💡 Oportunidad comercial</span>');
  }
  if (c.requiereSeguimiento) chips.push('<span class="alerta-chip seguimiento">📌 Seguimiento pendiente</span>');
  return chips.join('');
}

// ================= Sesión / navegación entre pestañas =================
async function cargarSesionUsuario(){
  try{
    const res = await fetch('/api/auth-session');
    if(!res.ok) return;
    const u = await res.json();
    rolActual = u.rol;
    paginasPermitidas = u.paginas;
    const userBox = $('userBox'); // solo existe en Configuración WhatsApp: el chat no tiene encabezado
    if (userBox) userBox.innerHTML = `<span>Hola, <b>${escapeHtml(u.nombre || u.email)}</b></span>`;
    if (typeof aplicarRestriccionesUsuario === 'function') aplicarRestriccionesUsuario(u.rol);
    if (typeof aplicarRestriccionPaginas === 'function') aplicarRestriccionPaginas(u.paginas);
    if(u.rol === 'admin'){
      const nav = $('navUsuarios');
      if (nav) nav.style.display = '';
      const acciones = $('accionesDemo');
      if (acciones) acciones.style.display = '';
    }
    cargarUsuariosActivos();
    cargarRespuestasRapidas();
    cargarEtiquetasWa();
    if (u.rol === 'admin') cargarEntrenador(false); // chat fijado "Entrenar a la IA" (solo administradores)
    const params = new URLSearchParams(location.search);
    if (esPaginaChat()) {
      // Página del chat (pantalla completa). ?abrirConversacion=123 (vínculo desde Cotizaciones y ventas, por teléfono) abre esa conversación;
      // ?motivoPerdida=... llega desde Analítica (en Configuración WhatsApp) y filtra por ese motivo de pérdida.
      const motivo = params.get('motivoPerdida');
      if (motivo) { convState.filtros = { motivoPerdida: motivo }; convState.filtroMotivoLabel = params.get('motivoLabel') || MOTIVO_PERDIDA_LABEL[motivo] || motivo; }
      cambiarVistaModulo('conversaciones');
      const idDesdeUrl = params.get('abrirConversacion');
      // ?texto= (desde el botón "Contactar por WhatsApp" de Tickets): mensaje sugerido; queda escrito en la caja si se puede responder, o se ofrece enviarlo desde WhatsApp.
      textoSugeridoWa = (params.get('texto') || '').slice(0, 1000);
      if (idDesdeUrl && textoSugeridoWa && !borradoresComposer[idDesdeUrl + ':responder']) borradoresComposer[idDesdeUrl + ':responder'] = textoSugeridoWa;
      if (idDesdeUrl) seleccionarConversacionBandeja(Number(idDesdeUrl));
    } else {
      // Configuración WhatsApp: Dashboard, Clientes, Analítica y Configuración (el # de la dirección elige la pestaña)
      const hash = (location.hash || '').replace('#', '');
      cambiarVistaModulo(['dashboard', 'clientes', 'analitica', 'configuracion'].includes(hash) ? hash : 'dashboard');
    }
  }catch(err){ /* silencioso */ }
}
let paginasPermitidas = null; // páginas del perfil del usuario (null = sin restricción)
const paginaPermitida = href => !Array.isArray(paginasPermitidas) || paginasPermitidas.includes(href);
// El chat (clientes-whatsapp.html) y la configuración (configuracion-whatsapp.html) comparten este archivo: el chat es la página que tiene la bandeja.
const esPaginaChat = () => !!document.getElementById('vistaConversaciones');
async function cerrarSesion(){
  await fetch('/api/auth-session', { method: 'DELETE' });
  location.href = '/login.html';
}
async function cargarUsuariosActivos(){
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-usuarios');
    const data = await res.json();
    if (res.ok) usuariosActivos = data.usuarios || [];
  }catch(err){ /* silencioso */ }
}
function opcionesResponsable(seleccionadoId, incluirTodos){
  let out = incluirTodos ? '<option value="">Todos</option><option value="sin_asignar">Sin asignar</option>' : '<option value="">Sin asignar</option>';
  for (const u of usuariosActivos) {
    out += `<option value="${u.id}" ${Number(seleccionadoId) === u.id ? 'selected' : ''}>${escapeHtml(u.nombre)}</option>`;
  }
  return out;
}

// Teléfono como enlace al chat de WhatsApp (se abre en otra pestaña). Chile: un número de 9 dígitos se completa con el 56.
function enlaceWhatsappTelefono(telefono){
  const texto = String(telefono || '').trim();
  if(!texto) return '—';
  let d = texto.replace(/\D/g, '');
  if(d.length < 8) return escapeHtml(texto);
  if(d.length === 9) d = '56' + d;
  return `<a href="https://wa.me/${d}" target="_blank" rel="noopener noreferrer" title="Abrir el chat en WhatsApp" onclick="event.stopPropagation()">${escapeHtml(texto)} ↗</a>`;
}

const vistasCargadas = new Set();
function cambiarVistaModulo(vista){
  document.querySelectorAll('.tab-modulo').forEach(b => b.classList.toggle('activo', b.dataset.vista === vista));
  document.querySelectorAll('.vista-modulo').forEach(v => v.classList.remove('activa'));
  const nombreVista = 'vista' + vista.charAt(0).toUpperCase() + vista.slice(1);
  const elVista = $(nombreVista);
  if (!elVista) return; // esa vista no existe en esta página (cada página tiene las suyas)
  elVista.classList.add('activa');
  if (!vistasCargadas.has(vista)) {
    vistasCargadas.add(vista);
    if (vista === 'dashboard') initDashboard();
    if (vista === 'conversaciones') initConversaciones();
    if (vista === 'clientes') initClientes();
    if (vista === 'analitica') initAnalitica();
  }
}

// ================= DASHBOARD =================
// Fechas del dashboard en hora de Chile (el servidor corta los días igual).
function hoyChileDash(){ return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' }); }
function addDiasDash(dateStr, dias){
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d)); dt.setUTCDate(dt.getUTCDate() + dias);
  return dt.toISOString().slice(0, 10);
}
function fmtNum1(n){ return Number(n || 0).toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
function initDashboard(){
  $('vistaDashboard').innerHTML = `
    <div class="seccion">
      <div class="seccion-head"><div><h2>Resumen general</h2><div class="sub" id="dashSubtitulo">Comparado con el período anterior de igual duración.</div></div></div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;" class="dash-filtros">
        <div class="date-field"><label for="dashDesde">Desde</label><input type="date" id="dashDesde" onchange="dashCambioManual()"></div>
        <div class="date-field"><label for="dashHasta">Hasta</label><input type="date" id="dashHasta" onchange="dashCambioManual()"></div>
        <button class="btn-ghost btn-compact" data-dash-rango="hoy" onclick="setRangoRapidoDash('hoy')">Hoy</button>
        <button class="btn-ghost btn-compact" data-dash-rango="semana" onclick="setRangoRapidoDash('semana')">Semana</button>
        <button class="btn-ghost btn-compact" data-dash-rango="mes" onclick="setRangoRapidoDash('mes')">Mes actual</button>
        <button class="btn-ghost btn-compact" data-dash-rango="mes_anterior" onclick="setRangoRapidoDash('mes_anterior')">Mes anterior</button>
        <button class="btn-ghost btn-compact" data-dash-rango="limpiar" onclick="setRangoRapidoDash('limpiar')">✕ Limpiar</button>
      </div>
      <div class="sub" id="dashAviso" style="margin-bottom:14px;"></div>
      <div id="kpisConversaciones" class="grid" style="margin-bottom:18px;"></div>
      <div id="kpisAtencion" class="grid" style="margin-bottom:18px;"></div>
      <div id="kpisComercial" class="grid"></div>
    </div>
  `;
  setRangoRapidoDash('mes'); // arranca en el mes actual, como Cotizaciones
}
function setRangoRapidoDash(tipo){
  const hoy = hoyChileDash();
  const [y, m] = hoy.split('-').map(Number);
  const primeroMes = `${y}-${String(m).padStart(2, '0')}-01`;
  let desde = '', hasta = '';
  if (tipo === 'hoy') { desde = hoy; hasta = hoy; }
  else if (tipo === 'semana') { desde = addDiasDash(hoy, -6); hasta = hoy; }
  else if (tipo === 'mes') { desde = primeroMes; hasta = hoy; }
  else if (tipo === 'mes_anterior') { hasta = addDiasDash(primeroMes, -1); desde = hasta.slice(0, 8) + '01'; }
  // 'limpiar' deja ambos vacíos = todo el historial
  $('dashDesde').value = desde; $('dashHasta').value = hasta;
  document.querySelectorAll('[data-dash-rango]').forEach(b => b.classList.toggle('activo', b.dataset.dashRango === tipo));
  cargarDashboard();
}
function dashCambioManual(){
  document.querySelectorAll('[data-dash-rango]').forEach(b => b.classList.remove('activo'));
  const d = $('dashDesde').value, h = $('dashHasta').value;
  if (d && h && d > h) { $('dashAviso').textContent = '"Desde" no puede ser posterior a "Hasta".'; return; }
  cargarDashboard();
}
function cmpHtml(pct){
  if (pct === null || pct === undefined) return '';
  if (pct === Infinity) return `<div class="cmp up">▲ nuevo</div>`;
  const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const flecha = pct > 0 ? '▲' : pct < 0 ? '▼' : '—';
  return `<div class="cmp ${cls}">${flecha} ${pct > 0 ? '+' : ''}${pct}% vs. período anterior</div>`;
}
let dashPeticion = 0; // descarta respuestas viejas si el usuario cambia el rango rápido
async function cargarDashboard(){
  const desde = $('dashDesde')?.value || '', hasta = $('dashHasta')?.value || '';
  if ((desde && hasta && desde > hasta) || (!desde) !== (!hasta)) {
    // rango a medias: se espera a que estén las dos fechas (o ninguna)
    if (!desde !== !hasta) { $('dashAviso').textContent = 'Elige las dos fechas (Desde y Hasta) o usa "Limpiar" para ver todo el historial.'; }
    return;
  }
  const mia = ++dashPeticion;
  $('dashAviso').textContent = 'Cargando...';
  try{
    const qs = desde && hasta ? `&desde=${desde}&hasta=${hasta}` : '';
    const res = await fetch('/api/negocio?recurso=whatsapp-dashboard' + qs);
    const data = await res.json();
    if (mia !== dashPeticion) return;
    if (!res.ok || data.error) { $('dashAviso').textContent = ''; $('kpisConversaciones').innerHTML = `<p class="empty-note">${escapeHtml(data.error || 'No se pudo cargar el dashboard.')}</p>`; return; }
    const c = data.conversaciones, a = data.atencion, com = data.comercial;
    const r = data.rango;
    $('dashAviso').textContent = r
      ? `Mostrando conversaciones iniciadas del ${r.desde} al ${r.hasta} (${r.dias} día${r.dias === 1 ? '' : 's'}); la variación compara con ${r.dias === 1 ? 'el día anterior' : `los ${r.dias} días anteriores`}.`
      : 'Mostrando todo el historial (sin comparación con un período anterior).';
    $('dashSubtitulo').textContent = r ? 'Comparado con el período anterior de igual duración.' : 'Sin rango de fechas: se muestra todo el historial.';

    $('kpisConversaciones').innerHTML = `
      <div class="card"><div class="lbl">Conversaciones hoy</div><div class="big">${fmtNum(c.hoy)}</div></div>
      <div class="card"><div class="lbl">Conversaciones del período</div><div class="big">${fmtNum(c.periodo)}</div>${cmpHtml(c.periodoVariacion)}</div>
      <div class="card"><div class="lbl">Clientes únicos del período</div><div class="big">${fmtNum(c.clientesUnicos)}</div>${cmpHtml(c.clientesUnicosVariacion)}</div>
      <div class="card"><div class="lbl">Promedio por día</div><div class="big">${c.promedioDiario != null ? fmtNum1(c.promedioDiario) : '—'}</div></div>
    `;
    $('kpisAtencion').innerHTML = `
      <div class="card"><div class="lbl">Tiempo prom. 1ª respuesta</div><div class="big">${a.promedioSegundos != null ? fmtDuracion(a.promedioSegundos) : '—'}</div></div>
      <div class="card"><div class="lbl">Mediana 1ª respuesta</div><div class="big">${a.medianaSegundos != null ? fmtDuracion(a.medianaSegundos) : '—'}</div></div>
      <div class="card"><div class="lbl">Respondidas &lt;5min / 5-10min / &gt;10min</div><div class="big" style="font-size:16px;">${a.pctBajo5min}% / ${a.pctEntre5y10min}% / ${a.pctSobre10min}%</div></div>
      <div class="card ${a.sinRespuesta > 0 ? 'destacada' : ''}"><div class="lbl">Sin respuesta</div><div class="big">${fmtNum(a.sinRespuesta)}</div></div>
    `;
    $('kpisComercial').innerHTML = `
      <div class="card"><div class="lbl">Con intención de compra</div><div class="big">${fmtNum(com.conIntencionCompra)}</div></div>
      <div class="card"><div class="lbl">Cotizaciones detectadas</div><div class="big">${fmtNum(com.cotizaciones)}</div></div>
      <div class="card destacada"><div class="lbl">Ventas detectadas</div><div class="big">${fmtNum(com.ventas)}</div><div class="cmp flat">${fmtMoneda(com.montoTotalVentas)}</div></div>
      <div class="card"><div class="lbl">Conversión WhatsApp → Venta</div><div class="big">${com.conversionVenta}%</div></div>
      <div class="card"><div class="lbl">Requieren seguimiento</div><div class="big">${fmtNum(com.requierenSeguimiento)}</div></div>
    `;
  }catch(err){
    $('kpisConversaciones').innerHTML = `<p class="empty-note">Error: ${escapeHtml(err.message)}</p>`;
  }
}

// ================= CONVERSACIONES =================
// Rediseño: bandeja de 3 paneles (lista / chat / ficha) como vista
// principal de atención, con un selector "Bandeja / Tabla" para seguir
// teniendo la tabla de supervisión de siempre (ver renderTablaConv más
// abajo, ahora con columnas por defecto reducidas). Ambas vistas comparten
// el mismo estado de filtros/búsqueda/orden y el mismo fetch
// (cargarConversaciones) -- cambiar de vista nunca vuelve a pedir datos al
// servidor, solo re-renderiza lo ya cargado (convState.ultimaData).
let convState = {
  page: 1, pageSize: 200, q: '', filtros: {}, orden: 'fecha_desc', total: 0, totalPaginas: 1,
  archivadas: false, // true: la bandeja muestra solo los chats archivados
  etiqueta: null, // id de la etiqueta por la que se filtra la bandeja
  vista: 'todas', // pestaña de la bandeja (arranca en Todas): pendientes | mias | todas
  vistaUI: 'bandeja', // bandeja | tabla
  columnasExtendidas: false,
  contadores: {},
};
let conversacionSeleccionadaId = null;
let detalleBandejaActual = null;
let composerModoActual = {}; // {[conversacionId]: 'responder'|'nota'}
let textoSugeridoWa = ''; // mensaje sugerido que llega en la dirección (?texto=) desde Tickets
const borradoresComposer = {}; // {[conversacionId+':'+modo]: texto} -- sobrevive a cambios de vista/ficha mientras la pestaña siga abierta
let sugerenciaIaActual = null; // {conversacionId, texto} -- se descarta al cambiar de conversación
let botModo = null; // modo del bot nocturno ('sombra' | 'apagado' | null si no se pudo leer)
let botBorradorActual = null; // borrador pendiente del bot para la conversación abierta
const botInsertado = {}; // {[conversacionId]: {id}} -- borrador del bot insertado en el compositor, para registrar cómo salió

// ---------------- Estilo WhatsApp Business: íconos y utilidades ----------------
// Íconos en SVG (trazos de Material Design, mismo aspecto que los de WhatsApp Web) y la silueta gris que WhatsApp muestra cuando un contacto no tiene foto.
const WA_ICONO = {
  buscar: '<svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>',
  filtro: '<svg viewBox="0 0 24 24"><path d="M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z"/></svg>',
  tabla: '<svg viewBox="0 0 24 24"><path d="M10 10.02h5V21h-5zM17 21h3c1.1 0 2-.9 2-2v-9h-5v11zm3-18H5c-1.1 0-2 .9-2 2v3h19V5c0-1.1-.9-2-2-2zM3 19c0 1.1.9 2 2 2h3V10H3v9z"/></svg>',
  bot: '<svg viewBox="0 0 24 24"><path d="M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3zM7.5 11.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5S9.83 13 9 13s-1.5-.67-1.5-1.5zM16 17H8v-2h8v2zm-1-4c-.83 0-1.5-.67-1.5-1.5S14.17 10 15 10s1.5.67 1.5 1.5S15.83 13 15 13z"/></svg>',
  pendientes: '<svg viewBox="0 0 24 24"><path d="M19 3h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm-2 14-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z"/></svg>',
  info: '<svg viewBox="0 0 24 24"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>',
  resolver: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
  cerrar: '<svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
  volver: '<svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>',
  enviar: '<svg viewBox="0 0 24 24"><path d="M1.101 21.757 23.8 12.028 1.101 2.3l.011 7.912 13.623 1.816-13.623 1.817-.011 7.912z"/></svg>',
  adjuntar: '<svg viewBox="0 0 24 24"><path d="M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5a2.5 2.5 0 0 1 5 0v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5a2.5 2.5 0 0 0 5 0V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z"/></svg>',
  rapidas: '<svg viewBox="0 0 24 24"><path d="M7 2v11h3v9l7-12h-4l4-8z"/></svg>',
  sugerir: '<svg viewBox="0 0 24 24"><path d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"/></svg>',
  nota: '<svg viewBox="0 0 24 24"><path d="M19 3H4.99C3.89 3 3 3.9 3 5l.01 14c0 1.1.89 2 1.99 2h10l6-6V5c0-1.1-.9-2-2-2zM7 8h10v2H7V8zm5 6H7v-2h5v2zm2 5.5V14h5.5L14 19.5z"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/></svg>',
  etiqueta: '<svg viewBox="0 0 24 24"><path d="M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16z"/></svg>',
  archivar: '<svg viewBox="0 0 24 24"><path d="M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.16.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM12 17.5L6.5 12H10v-2h4v2h3.5L12 17.5zM5.12 5l.81-1h12l.94 1H5.12z"/></svg>',
  desarchivar: '<svg viewBox="0 0 24 24"><path d="M20.55 5.22l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.15.55L3.46 5.22C3.17 5.57 3 6.01 3 6.5V19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.49-.17-.93-.45-1.28zM12 9.5l5.5 5.5H14v2h-4v-2H6.5L12 9.5zM5.12 5l.82-1h12l.93 1H5.12z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z"/></svg>',
  menu: '<svg viewBox="0 0 24 24"><path d="M12 7a2 2 0 1 0-.001-4.001A2 2 0 0 0 12 7zm0 2a2 2 0 1 0-.001 3.999A2 2 0 0 0 12 9zm0 6a2 2 0 1 0-.001 3.999A2 2 0 0 0 12 15z"/></svg>',
  fijar: '<svg viewBox="0 0 24 24"><path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/></svg>',
  responder: '<svg viewBox="0 0 24 24"><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z"/></svg>',
  reaccion: '<svg viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm3.5-9c.83 0 1.5-.67 1.5-1.5S16.33 8 15.5 8 14 8.67 14 9.5s.67 1.5 1.5 1.5zm-7 0c.83 0 1.5-.67 1.5-1.5S9.33 8 8.5 8 7 8.67 7 9.5 7.67 11 8.5 11zm3.5 6.5c2.33 0 4.31-1.46 5.11-3.5H6.89c.8 2.04 2.78 3.5 5.11 3.5z"/></svg>',
  descargar: '<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>',
  reenviar: '<svg viewBox="0 0 24 24"><path d="M14 9V5l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11z"/></svg>',
  eliminar: '<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
};
const WA_AVATAR ='<svg viewBox="0 0 212 212"><path d="M106 106c-17.5 0-31.7-14.2-31.7-31.7S88.5 42.6 106 42.6s31.7 14.2 31.7 31.7S123.5 106 106 106zm0 15.8c-29.4 0-88.9 14.8-88.9 44.4v22.2h177.8v-22.2c0-29.6-59.5-44.4-88.9-44.4z"/></svg>';
const WA_TICK = {
  enviado: '<svg viewBox="0 0 16 11" class="tick" aria-label="Enviado"><path d="M1.5 5.8 4.8 9 10.5 1.8"/></svg>',
  entregado: '<svg viewBox="0 0 16 11" class="tick" aria-label="Entregado"><path d="M1 5.8 4.2 9 9.8 1.8M6 7.4 7.2 9 13.5 1.2"/></svg>',
  leido: '<svg viewBox="0 0 16 11" class="tick leido" aria-label="Leído"><path d="M1 5.8 4.2 9 9.8 1.8M6 7.4 7.2 9 13.5 1.2"/></svg>',
  fallo: '<svg viewBox="0 0 16 11" class="tick fallo" aria-label="No se pudo enviar"><path d="M8 1.5v5M8 9v.2"/></svg>',
};
// Tick de un mensaje que enviamos, según el estado que informa WhatsApp (sent / delivered / read / failed)
function tickMensajeHtml(estado){
  const e = String(estado || '').toLowerCase();
  if (e === 'read') return WA_TICK.leido;
  if (e === 'delivered') return WA_TICK.entregado;
  if (e === 'failed') return WA_TICK.fallo;
  return WA_TICK.enviado;
}
const TZ_CHILE = 'America/Santiago';
const claveDiaChile = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ_CHILE });
// Hora de la lista de chats como en WhatsApp: hoy la hora, ayer "Ayer", esta semana el día, antes la fecha
function horaLista(iso){
  if (!iso) return '';
  const d = new Date(iso), k = claveDiaChile(iso), hoy = claveDiaChile(new Date()), ayer = claveDiaChile(Date.now() - 86400000);
  if (k === hoy) return d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ_CHILE });
  if (k === ayer) return 'Ayer';
  const dias = Math.round((Date.parse(hoy) - Date.parse(k)) / 86400000);
  if (dias > 0 && dias < 7) return d.toLocaleDateString('es-CL', { weekday: 'long', timeZone: TZ_CHILE });
  return d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TZ_CHILE });
}
// Etiqueta del separador de día dentro del chat: HOY, AYER, el día de la semana o la fecha completa
function etiquetaDia(iso){
  const k = claveDiaChile(iso), hoy = claveDiaChile(new Date()), ayer = claveDiaChile(Date.now() - 86400000);
  if (k === hoy) return 'Hoy';
  if (k === ayer) return 'Ayer';
  const dias = Math.round((Date.parse(hoy) - Date.parse(k)) / 86400000);
  const d = new Date(iso);
  if (dias > 0 && dias < 7) return d.toLocaleDateString('es-CL', { weekday: 'long', timeZone: TZ_CHILE });
  return d.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ_CHILE });
}
const SIN_SELECCION_HTML = `<div class="sin-seleccion">${WA_ICONO.chat}<div class="sin-titulo">Conversaciones de WhatsApp</div><div>Selecciona un chat de la lista para ver los mensajes y responder.</div></div>`;

// ---------------- Bandeja: archivados, etiquetas y menú del chat (como en WhatsApp Business) ----------------
let etiquetasWa = [], coloresEtiqueta = [], bandejaEsAdmin = false;
let ewFormAbierto = false, ewEditandoId = null, ewBorrador = { nombre: '', color: '#3FC1B0' };
let menuFlotantePos = { x: 0, y: 0 };

async function cargarEtiquetasWa(){
  try{
    const r = await fetch('/api/negocio?recurso=whatsapp-bandeja');
    const d = await r.json();
    if (r.ok && !d.error) { etiquetasWa = d.etiquetas || []; coloresEtiqueta = d.colores || []; bandejaEsAdmin = !!d.esAdmin; }
  }catch(err){ /* sin etiquetas: la bandeja funciona igual */ }
  if ($('listaIndicadores')) renderListaIndicadores(convState.contadores);
  if (!ewFormAbierto) renderPanelEtiquetasWa(); // no se redibuja mientras alguien edita una etiqueta
}
async function bandejaPost(cuerpo){
  const res = await fetch('/api/negocio?recurso=whatsapp-bandeja', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudo completar la acción.');
  if (d.etiquetas) { etiquetasWa = d.etiquetas; coloresEtiqueta = d.colores || coloresEtiqueta; }
  return d;
}
// La conversación puede estar en la lista, en el detalle abierto o en las dos: se busca en ambos sitios
const convPorId = id => (convState.ultimaData || []).find(c => c.id === id) || (detalleBandejaActual && detalleBandejaActual.conversacion.id === id ? detalleBandejaActual.conversacion : null);
// Aplica un cambio a la conversación en pantalla (lista y detalle) sin esperar al servidor
function cambiarLocal(id, cambios){
  const enLista = (convState.ultimaData || []).find(c => c.id === id);
  if (enLista) Object.assign(enLista, cambios);
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id) Object.assign(detalleBandejaActual.conversacion, cambios);
  repintarFila(id);
}
function repintarFila(id){
  const c = (convState.ultimaData || []).find(x => x.id === id);
  const fila = document.querySelector(`#listaItemsBandeja .item-conv[data-id="${id}"]`);
  if (c && fila) fila.outerHTML = itemConvHtml(c);
}

// ---- Menú flotante (clic derecho o flecha de la fila, selector de etiquetas, filtro de etiquetas) ----
function cerrarMenuFlotante(){ const m = document.getElementById('menuFlotante'); if (m) m.remove(); }
function mostrarMenuFlotante(x, y, html){
  cerrarMenuFlotante();
  menuFlotantePos = { x, y };
  const m = document.createElement('div');
  m.id = 'menuFlotante'; m.className = 'menu-flotante'; m.innerHTML = html;
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
}
document.addEventListener('mousedown', e => { if (!(e.target.closest && e.target.closest('#menuFlotante, .item-menu-btn, #chipEtiquetas, .btn-etiquetar-wa, .btn-menu-wa'))) cerrarMenuFlotante(); });

// Menú de tres puntos del chat: el chat ocupa toda la pantalla y no tiene el menú del ERP, así que desde acá se sale a las otras secciones.
function abrirMenuPrincipalWa(ev){
  ev.stopPropagation();
  if (document.getElementById('menuFlotante')) { cerrarMenuFlotante(); return; }
  const r = ev.currentTarget.getBoundingClientRect();
  const enlace = (href, emoji, texto) => paginaPermitida(href.split('#')[0]) ? `<button onclick="location.href='${href}'"><span class="menu-emoji">${emoji}</span><span>${texto}</span></button>` : '';
  mostrarMenuFlotante(r.right - 260, r.bottom + 6, `
    ${enlace('configuracion-whatsapp.html', '⚙️', 'Configuración, dashboard y analítica')}
    ${enlace('bot-whatsapp.html', '🤖', 'Bot de WhatsApp')}
    <div class="menu-sep"></div>
    ${enlace('home.html', '🏠', 'Volver al ERP')}
    <button onclick="cerrarSesion()"><span class="menu-emoji">🚪</span><span>Cerrar sesión</span></button>`);
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarMenuFlotante(); });
document.addEventListener('scroll', e => { if (!(e.target && e.target.closest && e.target.closest('#menuFlotante'))) cerrarMenuFlotante(); }, true);

function abrirMenuChat(ev, id){
  if (ev.preventDefault) ev.preventDefault();
  if (ev.stopPropagation) ev.stopPropagation();
  const c = convPorId(id);
  if (!c) return;
  const noLeida = conversacionNoLeida(c);
  mostrarMenuFlotante(ev.clientX, ev.clientY, `
    <button onclick="accionChat(${id}, '${c.archivada ? 'desarchivar' : 'archivar'}')">${c.archivada ? WA_ICONO.desarchivar : WA_ICONO.archivar}<span>${c.archivada ? 'Desarchivar chat' : 'Archivar chat'}</span></button>
    <button onclick="accionChat(${id}, '${noLeida ? 'leida' : 'no_leida'}')">${WA_ICONO.chat}<span>${noLeida ? 'Marcar como leído' : 'Marcar como no leído'}</span></button>
    <button onclick="abrirSelectorEtiquetas(${id}, menuFlotantePos.x, menuFlotantePos.y)">${WA_ICONO.etiqueta}<span>Etiquetar chat</span><span class="flecha">›</span></button>`);
}
async function accionChat(id, accion, sinAviso){
  cerrarMenuFlotante();
  if (accion === 'leida') { marcarLeidaConversacion(id); return; }
  if (accion === 'no_leida') {
    cambiarLocal(id, { noLeidaManual: true });
    try{ await bandejaPost({ accion: 'no_leida', id }); }
    catch(err){ cambiarLocal(id, { noLeidaManual: false }); alert(err.message); }
    return;
  }
  const archivar = accion === 'archivar';
  // La fila sale (o entra) de la lista al instante; el servidor confirma y se vuelve a pedir la lista en silencio
  const fila = document.querySelector(`#listaItemsBandeja .item-conv[data-id="${id}"]`);
  if (fila) fila.remove();
  convState.contadores = { ...convState.contadores, archivadas: Math.max(0, ((convState.contadores || {}).archivadas || 0) + (archivar ? 1 : -1)) };
  cambiarLocal(id, { archivada: archivar });
  if (id === conversacionSeleccionadaId && detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
  try{
    await bandejaPost({ accion, id });
    if (!sinAviso) mostrarToast(archivar ? 'Chat archivado' : 'Chat desarchivado', 'Deshacer', () => accionChat(id, archivar ? 'desarchivar' : 'archivar', true));
  }catch(err){ alert(err.message); }
  cargarConversaciones({ silencioso: true });
}
function mostrarToast(texto, accionTexto, accionFn){
  const previo = document.getElementById('toastWa'); if (previo) previo.remove();
  const t = document.createElement('div');
  t.id = 'toastWa'; t.className = 'toast-wa';
  t.innerHTML = `<span>${escapeHtml(texto)}</span>${accionTexto ? `<button type="button">${escapeHtml(accionTexto)}</button>` : ''}`;
  if (accionTexto) t.querySelector('button').onclick = () => { t.remove(); accionFn(); };
  document.body.appendChild(t);
  setTimeout(() => { if (t.parentNode) t.remove(); }, 6000);
}

// ---- Etiquetar un chat ----
function abrirSelectorEtiquetas(id, x, y){
  const c = convPorId(id);
  if (!c) return;
  if (!etiquetasWa.length) { mostrarMenuFlotante(x, y, '<div class="menu-vacio">Todavía no hay etiquetas. Un administrador las crea en Configuración, al final de la página.</div>'); return; }
  const marcadas = new Set((c.etiquetas || []).map(e => e.id));
  mostrarMenuFlotante(x, y, `<div class="menu-titulo">Etiquetar chat</div>` + etiquetasWa.map(e => `
    <button class="menu-etiqueta" onclick="alternarEtiquetaChat(${id}, ${e.id})"><span class="punto-etiqueta" style="background:${escapeHtml(e.color)};"></span><span class="nom">${escapeHtml(e.nombre)}</span><span class="check">${marcadas.has(e.id) ? '✓' : ''}</span></button>`).join(''));
}
function abrirSelectorEtiquetasDesdeBoton(ev, id){
  ev.stopPropagation();
  if (document.getElementById('menuFlotante')) { cerrarMenuFlotante(); return; }
  const r = ev.currentTarget.getBoundingClientRect();
  abrirSelectorEtiquetas(id, r.right - 240, r.bottom + 6);
}
async function alternarEtiquetaChat(id, etiquetaId){
  const c = convPorId(id), e = etiquetasWa.find(x => x.id === etiquetaId);
  if (!c || !e) return;
  const antes = c.etiquetas || [];
  const tiene = antes.some(x => x.id === etiquetaId);
  const orden = x => etiquetasWa.findIndex(y => y.id === x.id);
  const despues = (tiene ? antes.filter(x => x.id !== etiquetaId) : [...antes, { id: e.id, nombre: e.nombre, color: e.color }]).sort((a, b) => orden(a) - orden(b));
  cambiarLocal(id, { etiquetas: despues });
  abrirSelectorEtiquetas(id, menuFlotantePos.x, menuFlotantePos.y);
  refrescarFichaEtiquetas(id);
  try{
    const d = await bandejaPost({ accion: 'etiqueta', id, etiquetaId, asignar: !tiene });
    cambiarLocal(id, { etiquetas: d.etiquetasConversacion || despues });
  }catch(err){
    cambiarLocal(id, { etiquetas: antes });
    alert(err.message);
  }
  if (document.getElementById('menuFlotante')) abrirSelectorEtiquetas(id, menuFlotantePos.x, menuFlotantePos.y);
  refrescarFichaEtiquetas(id);
}
// La ficha ("Info. del contacto") muestra las etiquetas del chat abierto: se vuelve a dibujar cuando cambian
function refrescarFichaEtiquetas(id){
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id && id === conversacionSeleccionadaId) renderFichaBandeja(detalleBandejaActual);
}

// ---- Filtrar la bandeja por etiqueta ----
function abrirMenuFiltroEtiquetas(ev){
  ev.stopPropagation();
  if (document.getElementById('menuFlotante')) { cerrarMenuFlotante(); return; }
  const r = ev.currentTarget.getBoundingClientRect();
  mostrarMenuFlotante(r.left, r.bottom + 6, `<div class="menu-titulo">Filtrar por etiqueta</div>` +
    (convState.etiqueta ? `<button onclick="filtrarPorEtiqueta(null)">${WA_ICONO.cerrar}<span>Quitar filtro</span></button>` : '') +
    (etiquetasWa.length ? etiquetasWa.map(e => `
      <button class="menu-etiqueta ${convState.etiqueta === e.id ? 'activa' : ''}" onclick="filtrarPorEtiqueta(${e.id})"><span class="punto-etiqueta" style="background:${escapeHtml(e.color)};"></span><span class="nom">${escapeHtml(e.nombre)}</span><span class="n">${fmtNum(e.total)}</span></button>`).join('')
      : '<div class="menu-vacio">Todavía no hay etiquetas.</div>'));
}
function filtrarPorEtiqueta(id){
  cerrarMenuFlotante();
  convState.etiqueta = id; convState.page = 1;
  cargarConversaciones();
}

// ---- Administración de etiquetas (sección Configuración) ----
function renderPanelEtiquetasWa(){
  const p = $('panelEtiquetasWa');
  if (!p) return;
  const filas = etiquetasWa.map(e => `
    <tr>
      <td>${chipEtiquetaHtml(e)}</td>
      <td data-valor="${e.total}">${fmtNum(e.total)}</td>
      ${bandejaEsAdmin ? `<td style="white-space:nowrap;"><button class="btn-ghost btn-compact" onclick="editarEtiquetaWa(${e.id})">✏️ Editar</button> <button class="btn-ghost btn-compact" onclick="eliminarEtiquetaWa(${e.id})">🗑️ Eliminar</button></td>` : ''}
    </tr>`).join('');
  const tabla = etiquetasWa.length ? `
    <div class="tabla-wrap"><table class="rr-tabla">
      <thead><tr><th>Etiqueta</th><th>Chats</th>${bandejaEsAdmin ? '<th data-sin-orden>Acciones</th>' : ''}</tr></thead>
      <tbody>${filas}</tbody>
    </table></div>` : '<p class="sub">Todavía no hay etiquetas.</p>';
  const form = bandejaEsAdmin ? (ewFormAbierto ? `
    <div class="rr-form" id="ewForm">
      <b>${ewEditandoId ? 'Editar etiqueta' : 'Nueva etiqueta'}</b>
      <div><label class="sub">Nombre</label><input type="text" id="ewNombre" maxlength="40" placeholder="Garantía" value="${escapeHtml(ewBorrador.nombre)}" oninput="ewBorrador.nombre = this.value; actualizarVistaPreviaEtiqueta()"></div>
      <div><label class="sub">Color</label>
        <div class="swatches">${coloresEtiqueta.map(c => `<button type="button" class="swatch ${c.toUpperCase() === ewBorrador.color.toUpperCase() ? 'sel' : ''}" style="background:${c};" title="${c}" onclick="elegirColorEtiquetaWa('${c}')"></button>`).join('')}</div></div>
      <div><span class="sub">Así se verá: </span><span id="ewVistaPrevia"></span></div>
      <div class="rr-acciones">
        <button class="btn-primary btn-compact" id="btnEwGuardar" onclick="guardarEtiquetaWa()">Guardar</button>
        <button class="btn-ghost btn-compact" onclick="cerrarFormEtiquetaWa()">Cancelar</button>
        <span id="ewMensaje" class="sub" style="align-self:center;"></span>
      </div>
    </div>` : `<div style="margin-top:12px;"><button class="btn-primary btn-compact" onclick="nuevaEtiquetaWa()">➕ Nueva etiqueta</button></div>`)
    : '<p class="sub" style="margin-top:10px;">Solo un administrador puede crear o editar etiquetas. Cualquier ejecutivo puede etiquetar un chat desde el menú del chat (flecha ˅ o clic derecho).</p>';
  p.innerHTML = tabla + form;
  actualizarVistaPreviaEtiqueta();
}
function actualizarVistaPreviaEtiqueta(){
  const v = $('ewVistaPrevia');
  if (v) v.innerHTML = chipEtiquetaHtml({ nombre: ewBorrador.nombre.trim() || 'Etiqueta', color: ewBorrador.color });
}
function abrirFormEtiquetaWa(){
  ewFormAbierto = true;
  renderPanelEtiquetasWa();
  const f = $('ewForm'); if (f) f.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const i = $('ewNombre'); if (i) i.focus();
}
function nuevaEtiquetaWa(){ ewEditandoId = null; ewBorrador = { nombre: '', color: coloresEtiqueta[4] || '#3FC1B0' }; abrirFormEtiquetaWa(); }
function editarEtiquetaWa(id){
  const e = etiquetasWa.find(x => x.id === id);
  if (!e) return;
  ewEditandoId = id; ewBorrador = { nombre: e.nombre, color: e.color };
  abrirFormEtiquetaWa();
}
function cerrarFormEtiquetaWa(){ ewFormAbierto = false; ewEditandoId = null; renderPanelEtiquetasWa(); }
function elegirColorEtiquetaWa(color){
  ewBorrador.color = color;
  document.querySelectorAll('#ewForm .swatch').forEach(b => b.classList.toggle('sel', b.title.toUpperCase() === color.toUpperCase()));
  actualizarVistaPreviaEtiqueta();
}
async function guardarEtiquetaWa(){
  const btn = $('btnEwGuardar'), msg = $('ewMensaje');
  if (btn) btn.disabled = true;
  if (msg) { msg.textContent = 'Guardando…'; msg.style.color = ''; }
  try{
    await bandejaPost({ accion: ewEditandoId ? 'etiqueta-editar' : 'etiqueta-crear', etiquetaId: ewEditandoId, nombre: ewBorrador.nombre, color: ewBorrador.color });
    ewFormAbierto = false; ewEditandoId = null;
    renderPanelEtiquetasWa();
    renderListaIndicadores(convState.contadores);
    cargarConversaciones({ silencioso: true }); // las filas muestran el nombre y el color nuevos
  }catch(err){
    if (msg) { msg.textContent = err.message; msg.style.color = 'var(--red, #D93025)'; }
    if (btn) btn.disabled = false;
  }
}
async function eliminarEtiquetaWa(id){
  const e = etiquetasWa.find(x => x.id === id);
  if (!e || !confirm(`¿Eliminar la etiqueta «${e.nombre}»? Se quita de ${e.total} chat(s). Esta acción no se puede deshacer.`)) return;
  try{
    await bandejaPost({ accion: 'etiqueta-eliminar', etiquetaId: id });
    if (convState.etiqueta === id) convState.etiqueta = null;
    if (ewEditandoId === id) { ewFormAbierto = false; ewEditandoId = null; }
    renderPanelEtiquetasWa();
    renderListaIndicadores(convState.contadores);
    cargarConversaciones({ silencioso: true });
  }catch(err){ alert(err.message); }
}

// ---------------- Chat "Entrenar a la IA" (fijado arriba de la lista; solo administradores) ----------------
// El administrador le manda textos y capturas; Gemini responde qué aprendió y cada aprendizaje queda como caso por aprobar en Bot WhatsApp > Aprendizaje.
// Nada llega al bot sin aprobación (se puede aprobar acá mismo si la revisión automática no encontró problemas).
const ENTRENADOR_ID = 'entrenador';
let entrenador = { mensajes: [], resumen: null, cargado: false, enviando: false, borrador: '', imagenPendiente: null };
const entrenadorActivo = () => conversacionSeleccionadaId === ENTRENADOR_ID;
const mostrarEntrenadorEnLista = () => rolActual === 'admin' && !convState.archivadas && !convState.q && !convState.etiqueta && convState.vista === 'todas';
const urlImagenEntrenador = id => '/api/negocio?recurso=whatsapp-entrenador&imagen=' + encodeURIComponent(id);

function entrenadorFilaHtml(){
  const r = entrenador.resumen || {};
  const pend = r.pendientes || 0;
  const previa = r.ultimoTexto ? `${r.ultimoRol === 'usuario' ? WA_TICK.enviado : ''}<span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.ultimoTexto)}</span>` : '<span style="overflow:hidden;text-overflow:ellipsis;">Enséñale con textos y capturas de pantalla</span>';
  return `
    <div class="item-conv item-entrenador ${entrenadorActivo() ? 'seleccionado' : ''}" data-id="${ENTRENADOR_ID}" onclick="abrirEntrenador()">
      <div class="avatar-chip avatar-ia">${WA_ICONO.bot}</div>
      <div class="item-cuerpo">
        <div class="item-top-row"><span class="item-nombre">Entrenar a la IA</span><span class="item-tiempo">${r.ultimoEn ? horaLista(r.ultimoEn) : ''}</span></div>
        <div class="item-fila2">
          <div class="item-mensaje">${previa}</div>
          <div class="item-indicadores">${pend > 0 ? `<span class="item-contador" title="${pend} aprendizaje(s) esperan tu aprobación">${pend}</span>` : ''}<span class="item-fijado" title="Chat fijado">${WA_ICONO.fijar}</span></div>
        </div>
        <div class="item-etiquetas"><span class="chip-etiqueta" style="background:#00A884;color:#fff;">IA</span><span class="item-etiquetas-txt">Lo que aprende queda para tu aprobación</span></div>
      </div>
    </div>`;
}
function repintarFilaEntrenador(){
  const fila = document.querySelector('#listaItemsBandeja .item-entrenador');
  if (fila) fila.outerHTML = entrenadorFilaHtml();
}

async function cargarEntrenador(dibujar, forzarScroll = true){
  try{
    const r = await fetch('/api/negocio?recurso=whatsapp-entrenador');
    const d = await r.json();
    if (r.ok && !d.error) { entrenador.mensajes = d.mensajes || []; entrenador.resumen = d.resumen || null; entrenador.cargado = true; entrenador.apiKey = d.apiKeyConfigurada !== false; }
  }catch(err){ /* sin conexión: se muestra lo que haya */ }
  repintarFilaEntrenador();
  if (dibujar && entrenadorActivo()) { renderEntrenador({ forzarScroll }); renderFichaEntrenador(); }
}

async function abrirEntrenador(){
  conversacionSeleccionadaId = ENTRENADOR_ID;
  detalleBandejaActual = null; sugerenciaIaActual = null;
  cerrarMenuRapidas(); cerrarMenuFlotante();
  document.querySelectorAll('#listaItemsBandeja .item-conv').forEach(el => el.classList.toggle('seleccionado', el.dataset.id === ENTRENADOR_ID));
  if (window.matchMedia('(max-width:860px)').matches) mostrarPanelMovil('chat');
  renderEntrenador({ forzarScroll: true });
  renderFichaEntrenador();
  await cargarEntrenador(true);
}

function entrenadorBurbujaHtml(m, cola){
  const hora = `<span class="hora">${fmtHora(m.creadoEn)}</span>`;
  if (m.rol === 'usuario') {
    const img = m.conImagen ? `<img class="ent-img" src="${m.urlLocal ? m.urlLocal : urlImagenEntrenador(m.id)}" alt="Captura" loading="lazy" onclick="event.stopPropagation(); abrirImagenAmpliada(this.src)">` : '';
    return `<div class="burbuja out${cola ? ' cola' : ''}">${m.usuario ? `<span class="ent-autor">${escapeHtml(m.usuario)}</span>` : ''}${img}${m.texto ? `<span class="ent-texto">${escapeHtml(m.texto)}</span>` : ''}${hora}</div>`;
  }
  const tarjetas = (m.aprendizajes || []).map(entrenadorAprendizajeHtml).join('');
  return `<div class="burbuja in ent-ia${cola ? ' cola' : ''}${m.esError ? ' ent-error' : ''}"><span class="ent-texto">${escapeHtml(m.texto)}</span>${tarjetas}${hora}</div>`;
}
function entrenadorAprendizajeHtml(a){
  const pend = a.estado === 'pendiente';
  const estado = a.estado === 'aprobado' ? '<span class="ent-estado ok">✓ Aprobada: el asistente ya la usa</span>' : a.estado === 'rechazado' ? '<span class="ent-estado no">Descartada</span>' : '<span class="ent-estado">Por aprobar</span>';
  const acciones = !pend ? '' : (a.alertas && a.alertas.length
    ? `<div class="ent-ap-acciones"><a href="bot-whatsapp.html#aprendizaje" target="_blank" rel="noopener">Corregir y aprobar en Aprendizaje ↗</a></div>`
    : `<div class="ent-ap-acciones"><button type="button" onclick="decidirAprendizajeEntrenador(${a.id}, 'aprobar')">✓ Aprobar</button><button type="button" class="sec" onclick="decidirAprendizajeEntrenador(${a.id}, 'rechazar')">✕ Descartar</button><a href="bot-whatsapp.html#aprendizaje" target="_blank" rel="noopener">Editar ↗</a></div>`);
  return `
    <div class="ent-aprendizaje ${escapeHtml(a.estado)}">
      <div class="ent-ap-cab">${a.categoria ? `<span class="ent-chip">${escapeHtml(a.categoria)}</span>` : ''}${a.riesgo ? `<span class="ent-chip riesgo-${escapeHtml(a.riesgo)}">Riesgo ${escapeHtml(a.riesgo)}</span>` : ''}${estado}</div>
      <div class="ent-ap-p"><b>Cliente pregunta:</b> ${escapeHtml(a.pregunta)}</div>
      <div class="ent-ap-r"><b>Respuesta modelo:</b>\n${escapeHtml(a.respuesta)}</div>
      ${a.regla ? `<div class="ent-ap-regla">📌 ${escapeHtml(a.regla)}</div>` : ''}
      ${a.alertas && a.alertas.length ? `<div class="ent-ap-alerta">⚠ Revisión automática: ${escapeHtml(a.alertas.join('; '))}</div>` : ''}
      ${acciones}
    </div>`.replace(/>\s+</g, '><').trim(); // sin saltos de línea sueltos entre etiquetas (la burbuja respeta los saltos de línea del texto)
}
function entrenadorHiloHtml(){
  const lista = entrenador.mensajes;
  const bienvenida = `<div class="ent-bienvenida">
    <div class="ent-bienvenida-ico">${WA_ICONO.bot}</div>
    <b>Entrena a tu asistente</b>
    <div>Mándale textos o capturas de pantalla (conversaciones reales, páginas de productos, políticas) y dile qué está bien, qué está mal y cómo se debe responder. Él te cuenta qué aprendió y lo que propone queda <b>pendiente de tu aprobación</b>: nada llega a los clientes sin que lo apruebes.</div>
    <div class="ent-consejo">Pega una captura con Ctrl+V, arrástrala aquí o usa el clip. Evita incluir datos personales de clientes.</div>
  </div>`;
  let diaPrevio = null, rolPrevio = null;
  const burbujas = lista.map(m => {
    let sep = '';
    const dia = claveDiaChile(m.creadoEn);
    if (dia !== diaPrevio) { sep = `<div class="fecha-sep">${escapeHtml(etiquetaDia(m.creadoEn))}</div>`; diaPrevio = dia; rolPrevio = null; }
    const cola = m.rol !== rolPrevio; rolPrevio = m.rol;
    return sep + entrenadorBurbujaHtml(m, cola);
  }).join('');
  const pensando = entrenador.enviando ? `<div class="burbuja in cola ent-pensando"><span class="puntos"><i></i><i></i><i></i></span></div>` : '';
  return (lista.length ? '' : bienvenida) + burbujas + pensando;
}
function entrenadorPreviaHtml(){
  const img = entrenador.imagenPendiente;
  return img ? `<div class="ent-previa"><img src="${img.url}" alt="Captura adjunta"><span>Captura lista para enviar</span><button type="button" class="wa-icono" onclick="quitarImagenEntrenador()" title="Quitar la captura" aria-label="Quitar la captura">${WA_ICONO.cerrar}</button></div>` : '';
}
function renderEntrenador(opts){
  opts = opts || {};
  const viejo = $('chatHiloWrap');
  const alFondo = !viejo || (viejo.scrollTop + viejo.clientHeight >= viejo.scrollHeight - 60);
  const scrollViejo = viejo ? viejo.scrollTop : 0;
  const ta0 = $('entrenadorTexto');
  const teniaFoco = !!ta0 && document.activeElement === ta0;
  if (ta0) entrenador.borrador = ta0.value;
  $('panelChat').innerHTML = `
    <div class="chat-head">
      <button class="wa-icono btn-volver-lista" onclick="mostrarPanelMovil('lista')" title="Volver a la lista" aria-label="Volver a la lista">${WA_ICONO.volver}</button>
      <div class="chat-head-id" onclick="toggleFicha()" title="Ver cómo funciona">
        <div class="avatar-chip avatar-ia">${WA_ICONO.bot}</div>
        <div style="min-width:0;"><h2>Entrenar a la IA</h2><div class="chat-head-sub">Enséñale con textos y capturas · lo que aprende queda para tu aprobación</div></div>
      </div>
      <div class="chat-head-acciones">
        <a class="wa-icono" href="bot-whatsapp.html#aprendizaje" target="_blank" rel="noopener" title="Revisar todo lo aprendido (Bot WhatsApp > Aprendizaje)" aria-label="Revisar lo aprendido">${WA_ICONO.resolver}</a>
        <button class="wa-icono ${fichaAbierta() ? 'activo' : ''}" id="btnInfoWa" onclick="toggleFicha()" title="Cómo funciona" aria-label="Cómo funciona">${WA_ICONO.info}</button>
      </div>
    </div>
    ${entrenador.apiKey === false ? '<div class="chat-alerta-pendiente">⚠️ Falta la clave de Gemini en el servidor: la IA no puede responder todavía.</div>' : ''}
    <div class="chat-hilo-wrap" id="chatHiloWrap">${entrenadorHiloHtml()}</div>
    ${entrenadorPreviaHtml()}
    <div class="chat-composer-wrap" id="entrenadorComposer">
      <div class="composer-herramientas"><button class="wa-icono" onclick="document.getElementById('entrenadorArchivo').click()" title="Adjuntar una captura (también puedes pegarla con Ctrl+V o arrastrarla)" aria-label="Adjuntar una captura">${WA_ICONO.adjuntar}</button></div>
      <div class="composer-caja"><textarea id="entrenadorTexto" rows="1" placeholder="Escribe, o pega una captura con Ctrl+V…" oninput="autoAltoComposer(this)" onkeydown="if(event.key==='Enter' && !event.shiftKey){event.preventDefault(); enviarEntrenador();}" onpaste="pegarEnEntrenador(event)" ${entrenador.enviando ? 'disabled' : ''}>${escapeHtml(entrenador.borrador)}</textarea></div>
      <button class="wa-icono verde composer-enviar" id="btnEntrenadorEnviar" onclick="enviarEntrenador()" ${entrenador.enviando ? 'disabled' : ''} title="Enviar" aria-label="Enviar">${WA_ICONO.enviar}</button>
      <input type="file" id="entrenadorArchivo" accept="image/*" style="display:none;" onchange="adjuntarArchivoEntrenador(this.files[0]); this.value='';">
    </div>`;
  const hilo = $('chatHiloWrap');
  if (hilo) hilo.scrollTop = (opts.forzarScroll || alFondo) ? hilo.scrollHeight : scrollViejo;
  const ta = $('entrenadorTexto');
  if (ta) { autoAltoComposer(ta); if (teniaFoco && !entrenador.enviando) ta.focus(); }
}
// Ficha ("Info. del contacto") del chat de entrenamiento: cómo funciona y el estado de lo aprendido
function renderFichaEntrenador(){
  const r = entrenador.resumen || {};
  $('panelFichaBandeja').innerHTML = `
    <div class="ficha-bandeja-head">
      <button class="wa-icono" title="Cerrar" aria-label="Cerrar" onclick="toggleFicha(false)">${WA_ICONO.cerrar}</button>
      <h2>Entrenar a la IA</h2>
    </div>
    <div class="ficha-bandeja-body">
      <div class="wa-perfil"><div class="avatar-grande avatar-ia">${WA_ICONO.bot}</div><div class="nombre">Asistente IA</div><div class="telefono">Chat de entrenamiento</div></div>
      <div class="ficha-grupo">
        <h3>Cómo funciona</h3>
        <ol class="ent-pasos">
          <li>Escríbele o mándale una captura (una conversación real, una página de producto, una política).</li>
          <li>Él responde qué entendió y propone <b>preguntas y respuestas modelo</b> con su regla.</li>
          <li>Tú las apruebas (acá mismo o en <a href="bot-whatsapp.html#aprendizaje" target="_blank" rel="noopener">Aprendizaje</a>). Recién ahí el asistente las usa en sus borradores.</li>
        </ol>
      </div>
      <div class="ficha-grupo">
        <h3>Estado</h3>
        <div class="ficha-fila"><span>Por aprobar</span><b>${fmtNum(r.pendientes || 0)}</b></div>
        <div class="ficha-fila"><span>Aprobadas</span><b>${fmtNum(r.aprobados || 0)}</b></div>
        <a class="btn-ghost btn-compact" style="display:inline-block;margin-top:8px;text-decoration:none;" href="bot-whatsapp.html#aprendizaje" target="_blank" rel="noopener">Abrir Aprendizaje ↗</a>
      </div>
      <div class="ficha-grupo">
        <h3>Consejos</h3>
        <ul class="ent-pasos">
          <li>Una cosa por mensaje; dile qué estaba mal y cómo debió responder.</li>
          <li>Los precios y enlaces de productos no se guardan: el asistente los consulta en vivo.</li>
          <li>Se quitan teléfonos, correos y nombres, pero evita mandar capturas con datos personales.</li>
          <li>Las capturas se guardan en este chat; las ve solo un administrador.</li>
        </ul>
      </div>
    </div>`;
}

// ---- Capturas: pegar, arrastrar o adjuntar; se reducen en el navegador antes de enviarlas ----
async function prepararImagenEntrenador(archivo){
  if (!archivo || !/^image\//.test(archivo.type)) throw new Error('Adjunta una imagen (JPG, PNG o WebP).');
  let origen, ancho, alto;
  try { origen = await createImageBitmap(archivo); ancho = origen.width; alto = origen.height; }
  catch (e) {
    origen = await new Promise((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error('No se pudo leer la imagen.')); i.src = URL.createObjectURL(archivo); });
    ancho = origen.naturalWidth; alto = origen.naturalHeight;
  }
  const escala = Math.min(1, 1600 / Math.max(ancho, alto));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(ancho * escala)); c.height = Math.max(1, Math.round(alto * escala));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(origen, 0, 0, c.width, c.height);
  let calidad = 0.85, url;
  do { url = c.toDataURL('image/jpeg', calidad); calidad -= 0.1; } while (url.length * 0.75 > 1000000 && calidad > 0.3);
  if (url.length * 0.75 > 1150000) throw new Error('La imagen es demasiado pesada incluso reducida. Recórtala e inténtalo de nuevo.');
  return { mime: 'image/jpeg', datos: url.split(',')[1], url };
}
async function adjuntarArchivoEntrenador(archivo){
  if (!archivo || entrenador.enviando) return;
  try{ entrenador.imagenPendiente = await prepararImagenEntrenador(archivo); renderEntrenador(); const t = $('entrenadorTexto'); if (t) t.focus(); }
  catch(err){ alert(err.message); }
}
function pegarEnEntrenador(ev){
  const item = [...(ev.clipboardData?.items || [])].find(i => i.kind === 'file' && /^image\//.test(i.type));
  if (!item) return; // texto normal: se pega como siempre
  ev.preventDefault();
  adjuntarArchivoEntrenador(item.getAsFile());
}
function quitarImagenEntrenador(){ entrenador.imagenPendiente = null; renderEntrenador(); }
// Arrastrar imágenes sobre el chat (arrastrar-archivos.js): quedan listas para enviar, no se envían solas.
function chatBandejaParaImagenes(){
  const d = detalleBandejaActual, id = d && d.conversacion && d.conversacion.id;
  const caja = id ? $('composerBandeja' + id) : null;
  return caja && d.ventanaAbierta && !caja.dataset.nota ? id : null; // en nota interna o con la ventana de 24 h cerrada no se envían imágenes
}
(window.zonasArchivos = window.zonasArchivos || []).push(
  { selector: '#panelChat', nombre: 'el chat', acepta: 'image/*', multiple: false, activa: () => entrenadorActivo(), recibir: (f) => adjuntarArchivoEntrenador(f[0]) },
  { selector: '#panelChat', nombre: 'el chat', acepta: 'image/jpeg,image/png,image/webp', activa: () => !entrenadorActivo() && !!chatBandejaParaImagenes(), recibir: (f) => agregarImagenesAlComposer(chatBandejaParaImagenes(), f) },
);

async function enviarEntrenador(){
  if (entrenador.enviando) return;
  const ta = $('entrenadorTexto');
  const texto = ((ta && ta.value) || '').trim();
  const img = entrenador.imagenPendiente;
  if (!texto && !img) return;
  entrenador.enviando = true; entrenador.borrador = ''; entrenador.imagenPendiente = null;
  if (ta) ta.value = ''; // si no, el redibujado volvería a leer lo escrito
  entrenador.mensajes.push({ id: 'tmp', rol: 'usuario', texto, conImagen: !!img, urlLocal: img ? img.url : null, creadoEn: new Date().toISOString(), aprendizajes: [] });
  renderEntrenador({ forzarScroll: true });
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-entrenador', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texto, imagen: img ? { mime: img.mime, datos: img.datos } : undefined }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo enviar el mensaje.');
    entrenador.mensajes = d.mensajes || []; entrenador.resumen = d.resumen || null;
  }catch(err){
    // el mensaje no llegó a guardarse: se devuelve lo escrito para reintentar
    entrenador.mensajes = entrenador.mensajes.filter(m => m.id !== 'tmp');
    entrenador.borrador = texto; entrenador.imagenPendiente = img;
    alert(err.message);
  }
  entrenador.enviando = false;
  repintarFilaEntrenador();
  if (entrenadorActivo()) { renderEntrenador({ forzarScroll: true }); renderFichaEntrenador(); const t = $('entrenadorTexto'); if (t) t.focus(); }
}
// Aprobar o descartar un aprendizaje sin salir del chat (usa el mismo flujo de Bot WhatsApp > Aprendizaje)
async function decidirAprendizajeEntrenador(id, accion){
  let cuerpo = { accion, id };
  if (accion === 'aprobar') {
    const a = entrenador.mensajes.flatMap(m => m.aprendizajes || []).find(x => x.id === id);
    if (!a) return;
    cuerpo = { accion, id, pregunta: a.pregunta, respuesta: a.respuesta };
  }
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-bot-aprendizaje', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo completar la acción.');
  }catch(err){ alert(err.message); }
  await cargarEntrenador(true, false);
}

// ---------------- Respuestas rápidas ("/" en la conversación, como en WhatsApp Business) ----------------
// Se guardan en la base (tabla whatsapp_respuestas_rapidas) y se administran en la sección Configuración, al final de la página.
let respuestasRapidas = [];
let rrEsAdmin = false;
let rrFormAbierto = false, rrEditandoId = null, rrBorrador = { atajo: '', texto: '' };
let menuRapidasEstado = { ta: null, items: [], activa: 0 };
const sinTildes = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function cargarRespuestasRapidas(){
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-respuestas-rapidas');
    const d = await res.json();
    if (res.ok && !d.error) { respuestasRapidas = d.respuestas || []; rrEsAdmin = !!d.esAdmin; }
  }catch(err){ /* sin respuestas: el módulo funciona igual */ }
  renderPanelRespuestasRapidas();
}
const contenedorComposer = ta => ta ? ta.closest('.chat-composer-wrap, .composer-hilo') : null;
const textoEsAtajo = v => v.startsWith('/') && !/\s/.test(v); // "/algo" sin espacios: todavía se está escribiendo el atajo
function cerrarMenuRapidas(){
  document.querySelectorAll('.menu-rapidas').forEach(m => m.remove());
  menuRapidasEstado = { ta: null, items: [], activa: 0 };
}
function filtrarRapidas(q){
  const n = sinTildes(q);
  if (!n) return [...respuestasRapidas];
  const primeras = [], resto = [];
  for (const r of respuestasRapidas) {
    const a = sinTildes(r.atajo);
    if (a.startsWith(n)) primeras.push(r);
    else if (a.includes(n) || sinTildes(r.texto).includes(n)) resto.push(r);
  }
  return primeras.concat(resto);
}
// Se llama en cada tecla: el menú se abre mientras el texto sea solo "/" + atajo (en las notas internas no aplica)
function revisarMenuRapidas(ta){
  const v = ta.value;
  if (!textoEsAtajo(v) || ta.dataset.nota === '1') { cerrarMenuRapidas(); return; }
  abrirMenuRapidas(ta, v.slice(1));
}
function abrirMenuRapidas(ta, q){
  menuRapidasEstado = { ta, items: filtrarRapidas(q), activa: 0, q };
  pintarMenuRapidas();
}
function pintarMenuRapidas(){
  const { ta, items, activa, q } = menuRapidasEstado;
  const cont = contenedorComposer(ta);
  if (!cont) return;
  let m = cont.querySelector('.menu-rapidas');
  if (!m) { m = document.createElement('div'); m.className = 'menu-rapidas'; m.setAttribute('role', 'listbox'); cont.appendChild(m); }
  const vacio = respuestasRapidas.length
    ? `No hay respuestas rápidas que coincidan con «/${escapeHtml(q || '')}». Presiona Esc para escribir normal.`
    : 'Todavía no hay respuestas rápidas. Un administrador las crea en Configuración, al final de esta página.';
  m.innerHTML = `<div class="menu-rapidas-titulo">${WA_ICONO.rapidas} Respuestas rápidas</div>` + (items.length
    ? items.map((r, i) => `<button type="button" class="rapida-item ${i === activa ? 'activa' : ''}" role="option" onmousedown="event.preventDefault(); elegirRespuestaRapida(${i})"><span class="rapida-atajo">/${escapeHtml(r.atajo)}</span><span class="rapida-texto">${escapeHtml(r.texto.replace(/\n\s*\n/g, '\n'))}</span></button>`).join('')
    : `<div class="menu-rapidas-vacio">${vacio}</div>`);
  const a = m.querySelector('.rapida-item.activa'); if (a) a.scrollIntoView({ block: 'nearest' });
}
function elegirRespuestaRapida(i){
  const { ta, items } = menuRapidasEstado;
  const r = items[i];
  if (!ta || !r) return;
  // Reemplaza el "/atajo" tecleado; si ya había texto escrito (menú abierto con el ícono ⚡), la respuesta va en una línea nueva
  const base = textoEsAtajo(ta.value) ? '' : ta.value.replace(/\s+$/, '');
  ta.value = base ? base + '\n' + r.texto : r.texto;
  cerrarMenuRapidas();
  if (/^composerBandeja\d+$/.test(ta.id)) guardarBorradorComposer(Number(ta.id.replace('composerBandeja', '')));
  autoAltoComposer(ta);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.scrollTop = ta.scrollHeight;
}
// Teclado con el menú abierto: flechas para moverse, Enter o Tab para elegir, Esc para cerrar. Devuelve true si la tecla ya se usó.
function teclaRapidas(ev, ta){
  if (menuRapidasEstado.ta !== ta || !contenedorComposer(ta)?.querySelector('.menu-rapidas')) return false;
  const n = menuRapidasEstado.items.length;
  if (ev.key === 'Escape') { ev.preventDefault(); cerrarMenuRapidas(); return true; }
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (n) { menuRapidasEstado.activa = (menuRapidasEstado.activa + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n; pintarMenuRapidas(); }
    return true;
  }
  if (ev.key === 'Enter' || ev.key === 'Tab') {
    if (n) { ev.preventDefault(); elegirRespuestaRapida(menuRapidasEstado.activa); return true; }
    if (ev.key === 'Enter') { ev.preventDefault(); return true; } // sin coincidencias: no se envía "/algo" por error
  }
  return false;
}
// Ícono ⚡ junto a la caja de texto: abre (o cierra) la lista completa
function abrirRapidasDesdeBoton(id){
  const ta = $('composerBandeja' + id);
  if (!ta) return;
  if (menuRapidasEstado.ta === ta) { cerrarMenuRapidas(); return; }
  ta.focus();
  abrirMenuRapidas(ta, textoEsAtajo(ta.value) ? ta.value.slice(1) : '');
}
document.addEventListener('mousedown', e => { if (menuRapidasEstado.ta && !e.target.closest('.menu-rapidas, .btn-rapidas-wa, textarea')) cerrarMenuRapidas(); });

// ---- Administración (sección Configuración) ----
function renderPanelRespuestasRapidas(){
  const p = $('panelRespuestasRapidas');
  if (!p) return;
  const filas = respuestasRapidas.map(r => `
    <tr>
      <td class="rr-atajo">/${escapeHtml(r.atajo)}</td>
      <td><div class="rr-texto">${escapeHtml(r.texto)}</div></td>
      <td data-valor="${escapeHtml(r.actualizadoEn || '')}">${r.actualizadoEn ? fmtFecha(r.actualizadoEn) : '—'}${r.actualizadoPor ? `<div class="sub" style="font-size:11px;">${escapeHtml(r.actualizadoPor)}</div>` : ''}</td>
      ${rrEsAdmin ? `<td style="white-space:nowrap;"><button class="btn-ghost btn-compact" onclick="editarRespuestaRapida(${r.id})">✏️ Editar</button> <button class="btn-ghost btn-compact" onclick="eliminarRespuestaRapida(${r.id})">🗑️ Eliminar</button></td>` : ''}
    </tr>`).join('');
  const tabla = respuestasRapidas.length ? `
    <div class="tabla-wrap"><table class="rr-tabla">
      <thead><tr><th>Atajo</th><th>Texto</th><th>Actualizada</th>${rrEsAdmin ? '<th data-sin-orden>Acciones</th>' : ''}</tr></thead>
      <tbody>${filas}</tbody>
    </table></div>` : '<p class="sub">Todavía no hay respuestas rápidas.</p>';
  const form = rrEsAdmin ? (rrFormAbierto ? `
    <div class="rr-form" id="rrForm">
      <b>${rrEditandoId ? 'Editar respuesta rápida' : 'Nueva respuesta rápida'}</b>
      <div><label class="sub">Atajo (sin espacios; se usa escribiendo / y el atajo)</label>
        <div class="rr-atajo-caja"><span>/</span><input type="text" id="rrAtajo" maxlength="40" placeholder="bisagras" value="${escapeHtml(rrBorrador.atajo)}" style="flex:1;"></div></div>
      <div><label class="sub">Texto que se inserta (puedes usar *negrita*, emojis y saltos de línea)</label>
        <textarea id="rrTexto" maxlength="4000" oninput="actualizarContadorRr()">${escapeHtml(rrBorrador.texto)}</textarea>
        <div class="rr-contador" id="rrContador"></div></div>
      <div class="rr-acciones">
        <button class="btn-primary btn-compact" id="btnRrGuardar" onclick="guardarRespuestaRapida()">Guardar</button>
        <button class="btn-ghost btn-compact" onclick="cerrarFormRespuestaRapida()">Cancelar</button>
        <span id="rrMensaje" class="sub" style="align-self:center;"></span>
      </div>
    </div>` : `<div style="margin-top:12px;"><button class="btn-primary btn-compact" onclick="nuevaRespuestaRapida()">➕ Nueva respuesta rápida</button></div>`)
    : '<p class="sub" style="margin-top:10px;">Solo un administrador puede crear o editar respuestas rápidas.</p>';
  p.innerHTML = tabla + form;
  actualizarContadorRr();
}
function actualizarContadorRr(){
  const t = $('rrTexto'), c = $('rrContador');
  if (t && c) c.textContent = `${t.value.length} / 4000 caracteres`;
}
function abrirFormRespuestaRapida(){
  rrFormAbierto = true;
  renderPanelRespuestasRapidas();
  const f = $('rrForm'); if (f) f.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const i = $('rrAtajo'); if (i) i.focus();
}
function nuevaRespuestaRapida(){ rrEditandoId = null; rrBorrador = { atajo: '', texto: '' }; abrirFormRespuestaRapida(); }
function editarRespuestaRapida(id){
  const r = respuestasRapidas.find(x => x.id === id);
  if (!r) return;
  rrEditandoId = id; rrBorrador = { atajo: r.atajo, texto: r.texto };
  abrirFormRespuestaRapida();
}
function cerrarFormRespuestaRapida(){ rrFormAbierto = false; rrEditandoId = null; renderPanelRespuestasRapidas(); }
function rrMensaje(texto, error){
  const m = $('rrMensaje'); if (!m) return;
  m.textContent = texto; m.style.color = error ? 'var(--red, #D93025)' : 'var(--green, #1A7F37)';
}
async function llamarRespuestasRapidas(metodo, cuerpo, query){
  const res = await fetch('/api/negocio?recurso=whatsapp-respuestas-rapidas' + (query || ''), {
    method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudo completar la acción.');
  respuestasRapidas = d.respuestas || [];
  rrEsAdmin = !!d.esAdmin;
}
async function guardarRespuestaRapida(){
  const atajo = $('rrAtajo').value, texto = $('rrTexto').value;
  rrBorrador = { atajo, texto };
  const btn = $('btnRrGuardar'); if (btn) btn.disabled = true;
  rrMensaje('Guardando…', false);
  try{
    await llamarRespuestasRapidas(rrEditandoId ? 'PUT' : 'POST', { id: rrEditandoId, atajo, texto });
    rrFormAbierto = false; rrEditandoId = null;
    renderPanelRespuestasRapidas();
  }catch(err){
    rrMensaje(err.message, true);
    if (btn) btn.disabled = false;
  }
}
async function eliminarRespuestaRapida(id){
  const r = respuestasRapidas.find(x => x.id === id);
  if (!r || !confirm(`¿Eliminar la respuesta rápida /${r.atajo}? Esta acción no se puede deshacer.`)) return;
  try{
    await llamarRespuestasRapidas('DELETE', null, '&id=' + id);
    if (rrEditandoId === id) { rrFormAbierto = false; rrEditandoId = null; }
    renderPanelRespuestasRapidas();
  }catch(err){ alert(err.message); }
}

function initConversaciones(){
  $('vistaConversaciones').innerHTML = `
    <div class="bandeja-toolbar" id="barraVistaConv" style="display:none;">
      <div class="view-toggle">
        <button id="btnVistaBandeja" class="activo" onclick="cambiarVistaConv('bandeja')">📥 Bandeja</button>
        <button id="btnVistaTabla" onclick="cambiarVistaConv('tabla')">📋 Tabla</button>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <select id="selVistaTablaRapida" style="display:none;font-size:12px;" onchange="cambiarTabBandeja(this.value)"></select>
        <button class="btn-ghost btn-compact" id="btnBotNocturno" onclick="abrirPanelBot()" title="Bot que redacta respuestas fuera del horario de atención (modo sombra: tú revisas y envías)">🤖 Bot nocturno</button>
        <button class="btn-ghost btn-compact" id="btnToggleFiltrosConv" onclick="toggleFiltrosConv()">🔎 Filtros</button>
      </div>
    </div>
    <div id="chipFiltroMotivo"></div>
    <div class="filtros-panel" id="panelFiltrosConv" style="display:none;">
      <div class="campo"><label>Fecha desde</label><input type="date" id="fDesde"></div>
      <div class="campo"><label>Fecha hasta</label><input type="date" id="fHasta"></div>
      <div class="campo"><label>Estado</label><select id="fEstado"><option value="">Todos</option>${WHATSAPP_ESTADOS_OPT()}</select></div>
      <div class="campo"><label>Resultado</label><select id="fResultado"><option value="">Todos</option>${WHATSAPP_RESULTADOS_OPT()}</select></div>
      <div class="campo"><label>Intención</label><select id="fIntencion"><option value="">Todas</option>${WHATSAPP_INTENCIONES_OPT()}</select></div>
      <div class="campo"><label>Categoría</label><select id="fProducto"><option value="">Todas</option>${WHATSAPP_CATEGORIAS_OPT()}</select></div>
      <div class="campo"><label>1ª respuesta</label><select id="fRespuesta">
        <option value="">Todas</option>
        <option value="menos1">&lt; 1 min</option><option value="menos5">&lt; 5 min</option>
        <option value="5a10">5-10 min</option><option value="10a30">10-30 min</option>
        <option value="mas30">&gt; 30 min</option><option value="sin_respuesta">Sin respuesta</option>
      </select></div>
      <div class="campo"><label>Prob. de compra</label><select id="fProbabilidad">
        <option value="">Todas</option>
        <option value="0a25">0-25%</option><option value="26a50">26-50%</option>
        <option value="51a75">51-75%</option><option value="76a100">76-100%</option>
      </select></div>
      <div class="campo"><label>Venta</label><select id="fVenta"><option value="">Todas</option><option value="con_venta">Con venta</option><option value="sin_venta">Sin venta</option></select></div>
      <div class="campo"><label>Seguimiento</label><select id="fSeguimiento"><option value="">Todas</option><option value="requiere">Requiere</option><option value="no_requiere">No requiere</option></select></div>
      <div class="campo"><label>Responsable</label><select id="fResponsable">${opcionesResponsable(null, true)}</select></div>
      <div class="campo"><label title="Todavía no es un campo propio del sistema -- no existe una columna de prioridad en los datos de WhatsApp, así que no se puede filtrar por algo que no se guarda. Queda documentado como limitación pendiente.">Prioridad (pendiente)</label><select disabled><option>No disponible todavía</option></select></div>
      <div style="display:flex;gap:8px;">
        <button class="btn-primary btn-compact" onclick="aplicarFiltrosConv()">Aplicar</button>
        <button class="btn-ghost btn-compact" onclick="limpiarFiltrosConv()">Limpiar</button>
      </div>
    </div>

    <div id="vistaBandejaConv" class="bandeja-layout wa-app">
      <div class="panel-lista activa" id="panelLista">
        <div class="wa-header">
          <div style="display:flex;align-items:center;gap:4px;min-width:0;">
            <button class="wa-icono" id="btnVolverArchivadas" style="display:none;" onclick="cerrarArchivadas()" title="Volver a los chats" aria-label="Volver a los chats">${WA_ICONO.volver}</button>
            <span class="wa-titulo" id="waTituloLista">Chat WhatsApp</span>
          </div>
          <div class="wa-acciones" id="accionesListaWa">
            <button class="wa-icono wa-icono-beta" id="btnPendientesWa" onclick="abrirPendientes()" title="Pendientes (beta): conversaciones que necesitan a una persona, con sugerencias del asistente" aria-label="Pendientes (beta)">${WA_ICONO.pendientes}<span class="wa-beta-n" id="pendientesN" style="display:none;"></span></button>
            <button class="wa-icono" id="btnFiltrosWa" onclick="toggleFiltrosConv()" title="Filtros" aria-label="Filtros">${WA_ICONO.filtro}</button>
            <button class="wa-icono" id="btnBotWa" onclick="abrirPanelBot()" title="Bot nocturno: redacta respuestas fuera del horario de atención (modo sombra: tú revisas y envías)" aria-label="Bot nocturno">${WA_ICONO.bot}</button>
            <button class="wa-icono" id="btnTablaWa" onclick="cambiarVistaConv('tabla')" title="Ver como tabla (supervisión)" aria-label="Ver como tabla">${WA_ICONO.tabla}</button>
            <button class="wa-icono btn-menu-wa" id="btnMenuWa" onclick="abrirMenuPrincipalWa(event)" title="Menú" aria-label="Menú">${WA_ICONO.menu}</button>
          </div>
        </div>
        <div class="wa-buscador">
          <div class="wa-buscador-caja">${WA_ICONO.buscar}<input type="text" id="buscadorBandeja" placeholder="Buscar un chat o iniciar uno nuevo" title="Busca por nombre, teléfono, mensaje, producto, modelo o ID"></div>
        </div>
        <div class="wa-chips">
          <div class="lista-tabs" id="listaTabs"></div>
          <div class="lista-indicadores" id="listaIndicadores"></div>
        </div>
        <div class="lista-items" id="listaItemsBandeja"><p class="empty-note" style="padding:16px;">Cargando…</p></div>
        <div class="lista-paginacion" id="listaPaginacionBandeja"></div>
      </div>
      <div class="panel-chat" id="panelChat">${SIN_SELECCION_HTML}</div>
      <div class="panel-ficha-bandeja" id="panelFichaBandeja"></div>
    </div>
    <div class="overlay-ficha-movil" id="overlayFichaMovil" onclick="cerrarFichaMovil()"></div>

    <div id="vistaTablaConv" style="display:none;">
      <div class="seccion">
        <div class="seccion-head">
          <div><h2>Tabla de conversaciones</h2><div class="sub">Vista de supervisión. Columnas reducidas por defecto -- usa "Más columnas" o abre la conversación para ver todo el detalle.</div></div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <div class="buscador-wrap" style="min-width:260px;">
              <span class="icono-buscar">🔍</span>
              <input type="text" id="buscadorConv" placeholder="Buscar por nombre, teléfono, texto, marca, modelo, pedido o ID...">
            </div>
            <button class="btn-ghost btn-compact" id="btnColumnasExtendidas" onclick="toggleColumnasExtendidas()">➕ Más columnas</button>
          </div>
        </div>
        <div class="tabla-wrap">
          <table>
            <thead><tr id="theadConv"></tr></thead>
            <tbody id="tablaConv"><tr><td colspan="6" class="empty-note">Cargando…</td></tr></tbody>
          </table>
        </div>
        <div id="paginacionConv" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12.5px;color:var(--muted);"></div>
      </div>
    </div>
  `;
  renderTheadConv();
  // La ficha ("Info. del contacto") queda como la dejó el ejecutivo la última vez (cerrada por defecto, como en WhatsApp)
  try { if (localStorage.getItem('wa_ficha_abierta') === '1') $('vistaBandejaConv').classList.add('ficha-abierta'); } catch (e) { /* sin almacenamiento */ }
  $('buscadorBandeja').addEventListener('input', debounce(() => { convState.q = $('buscadorBandeja').value.trim(); convState.page = 1; cargarConversaciones(); }, 350));
  $('buscadorConv').addEventListener('input', debounce(() => { convState.q = $('buscadorConv').value.trim(); convState.page = 1; cargarConversaciones(); }, 350));
  cargarConversaciones();
  iniciarActualizacionEnVivo();
}

function cambiarVistaConv(vistaUI){
  convState.vistaUI = vistaUI;
  $('btnVistaBandeja').classList.toggle('activo', vistaUI === 'bandeja');
  $('btnVistaTabla').classList.toggle('activo', vistaUI === 'tabla');
  // La barra de vistas solo se muestra en la tabla; en la bandeja esos botones viven en la cabecera de la lista (como en WhatsApp)
  $('barraVistaConv').style.display = vistaUI === 'tabla' ? '' : 'none';
  $('vistaBandejaConv').style.display = vistaUI === 'bandeja' ? '' : 'none';
  $('vistaTablaConv').style.display = vistaUI === 'tabla' ? '' : 'none';
  // Mismo texto de búsqueda en ambos inputs al cambiar de vista -- el
  // usuario no pierde lo que ya había escrito (punto "conserva la
  // selección al cambiar de vista").
  if (vistaUI === 'tabla') {
    $('buscadorConv').value = convState.q;
    renderTablaConv(convState.ultimaDataOrdenada || convState.ultimaData || []);
    renderPaginacionConv();
  } else {
    $('buscadorBandeja').value = convState.q;
    actualizarListaBandeja({ conversaciones: convState.ultimaData || [], contadores: convState.contadores });
    cargarConversaciones({ silencioso: true }); // al volver a la bandeja se trae lo que pasó mientras estaba en la tabla
  }
}

function WHATSAPP_ESTADOS_OPT(){ return WHATSAPP_ESTADOS.map(e => `<option value="${e}">${ESTADO_LABEL[e]}</option>`).join(''); }
function WHATSAPP_RESULTADOS_OPT(){ return WHATSAPP_RESULTADOS.map(r => `<option value="${r}">${RESULTADO_LABEL[r]}</option>`).join(''); }
function WHATSAPP_INTENCIONES_OPT(){ return WHATSAPP_INTENCIONES.map(i => `<option value="${i}">${INTENCION_LABEL[i]}</option>`).join(''); }
function WHATSAPP_CATEGORIAS_OPT(){ return WHATSAPP_CATEGORIAS.map(c => `<option value="${c}">${CATEGORIA_LABEL[c]}</option>`).join(''); }

const WHATSAPP_ESTADOS = ['nueva', 'abierta', 'esperando_cliente', 'seguimiento', 'cerrada', 'sin_respuesta'];
const WHATSAPP_RESULTADOS = ['venta', 'cotizacion', 'seguimiento', 'sin_stock', 'cliente_no_responde', 'no_interesado', 'consulta_resuelta', 'otro'];
const WHATSAPP_INTENCIONES = ['compra', 'consulta', 'postventa', 'servicio_tecnico', 'garantia', 'seguimiento'];
const WHATSAPP_CATEGORIAS = ['pantalla', 'cargador', 'bateria', 'servicio_tecnico', 'repuestos', 'cotizacion', 'compatibilidad', 'garantia', 'estado_pedido', 'postventa', 'otra'];

function toggleFiltrosConv(){
  const panel = $('panelFiltrosConv');
  panel.style.display = panel.style.display === 'none' ? 'flex' : 'none';
}
function aplicarFiltrosConv(){
  convState.filtros = {
    desde: $('fDesde').value || undefined, hasta: $('fHasta').value || undefined,
    estado: $('fEstado').value || undefined, resultado: $('fResultado').value || undefined,
    intencion: $('fIntencion').value || undefined, producto: $('fProducto').value || undefined,
    respuesta: $('fRespuesta').value || undefined, probabilidad: $('fProbabilidad').value || undefined,
    venta: $('fVenta').value || undefined, seguimiento: $('fSeguimiento').value || undefined,
    responsableId: $('fResponsable').value || undefined,
  };
  convState.page = 1;
  cargarConversaciones();
}
function limpiarFiltrosConv(){
  ['fDesde','fHasta','fEstado','fResultado','fIntencion','fProducto','fRespuesta','fProbabilidad','fVenta','fSeguimiento','fResponsable'].forEach(id => $(id).value = '');
  convState.filtros = {};
  convState.filtroMotivoLabel = null;
  convState.page = 1;
  cargarConversaciones();
}
function filtrarSinAsignar(){
  convState.filtros.responsableId = 'sin_asignar';
  const sel = $('fResponsable'); if (sel) sel.value = 'sin_asignar';
  convState.page = 1;
  cargarConversaciones();
}
// El indicador de seguimientos (hoy/vencidos) manda directo a la pestaña
// "Seguimientos" de este mismo módulo -- ya existe esa vista dedicada, no
// hace falta duplicar su lógica acá.

// Chip visible arriba cuando se llega filtrado por un motivo de pérdida
// (ver irAConversacionesConMotivo, en Analítica) -- sin esto el filtro
// queda invisible, no se entiende por qué aparecen menos conversaciones.
function renderChipFiltroMotivo(){
  const el = $('chipFiltroMotivo');
  if (!el) return;
  if (!convState.filtros.motivoPerdida) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div style="display:inline-flex;align-items:center;gap:8px;background:var(--surface-2);border:1px solid var(--line);border-radius:20px;padding:4px 6px 4px 12px;margin-bottom:12px;font-size:12.5px;">
      Motivo de pérdida: <b>${escapeHtml(convState.filtroMotivoLabel || convState.filtros.motivoPerdida)}</b>
      <button class="btn-icono" title="Quitar filtro" onclick="limpiarFiltrosConv()">✕</button>
    </div>`;
}

// opts.silencioso: actualización automática en segundo plano -- si falla no se toca lo que ya se ve (no se reemplaza la lista por un mensaje de error)
async function cargarConversaciones(opts){
  const silencioso = !!(opts && opts.silencioso === true);
  const params = new URLSearchParams({ page: convState.page, pageSize: convState.pageSize, q: convState.q });
  if (convState.vista) params.set('vista', convState.vista);
  if (convState.vistaUI === 'bandeja') { // la bandeja esconde los archivados (se ven en "Archivadas"); la tabla de supervisión ve todo
    params.set('bandeja', '1');
    if (convState.archivadas) params.set('archivadas', '1');
    if (convState.etiqueta) params.set('etiqueta', convState.etiqueta);
  }
  for (const [k, v] of Object.entries(convState.filtros)) if (v) params.set(k, v);
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-conversaciones&' + params.toString());
    const data = await res.json();
    if (silencioso && (!res.ok || data.error)) return;
    if (!res.ok || data.error) {
      const msg = escapeHtml(data.error || 'Error al cargar.');
      $('tablaConv').innerHTML = `<tr><td colspan="17" class="empty-note">${msg}</td></tr>`;
      $('listaItemsBandeja').innerHTML = `<p class="empty-note" style="padding:16px;">${msg}</p>`;
      return;
    }
    convState.total = data.total; convState.totalPaginas = data.totalPaginas;
    convState.ultimaData = data.conversaciones; convState.contadores = data.contadores || {};
    if (convState.vistaUI === 'tabla') { renderTablaConv(data.conversaciones); renderPaginacionConv(); }
    else { actualizarListaBandeja(data); }
    renderChipFiltroMotivo();
  }catch(err){
    if (silencioso) return;
    const msg = 'Error: ' + escapeHtml(err.message);
    $('tablaConv').innerHTML = `<tr><td colspan="17" class="empty-note">${msg}</td></tr>`;
    $('listaItemsBandeja').innerHTML = `<p class="empty-note" style="padding:16px;">${msg}</p>`;
  }
}
function irPaginaConv(p){ convState.page = p; cargarConversaciones(); }

// ---------------- Bandeja: lista (izquierda) ----------------
function renderListaIndicadores(contadores){
  const c = contadores || {};
  const et = convState.etiqueta ? etiquetasWa.find(e => e.id === convState.etiqueta) : null;
  $('listaIndicadores').innerHTML = `
    <button class="wa-chip" onclick="filtrarSinAsignar()" title="Conversaciones sin responsable asignado">Sin asignar <span class="n">${fmtNum(c.sinAsignar)}</span></button>
    <button class="wa-chip ${et ? 'activo' : ''}" id="chipEtiquetas" onclick="abrirMenuFiltroEtiquetas(event)" title="Filtrar por etiqueta">${et ? `<span class="punto-etiqueta" style="background:${et.color};"></span>${escapeHtml(et.nombre)}` : `${WA_ICONO.etiqueta} Etiquetas`}</button>
    <button class="wa-chip" id="chipRecordatorios" onclick="abrirRecordatorios()" title="Clientes de hoy a quienes les dijimos que tenemos el producto y no han vuelto a escribir">Recordatorios${recordatorios.n ? ` <span class="n">${fmtNum(recordatorios.n)}</span>` : ''}</button>
  `;
}
function renderListaTabs(contadores){
  const c = contadores || {};
  const tabs = [['todas', 'Todas', c.todas], ['pendientes', 'Pendientes', c.pendientes], ['mias', 'Mías', c.mias]];
  $('listaTabs').innerHTML = tabs.map(([clave, label, n]) => `
    <button class="wa-chip ${clave === 'pendientes' ? 'rojo' : ''} ${convState.vista === clave ? 'activo' : ''}" onclick="cambiarTabBandeja('${clave}')" ${clave === 'pendientes' ? 'title="Conversaciones sin ninguna respuesta todavía"' : ''}>${label} <span class="n">${fmtNum(n)}</span></button>
  `).join('');
  const sel = $('selVistaTablaRapida');
  if (sel) {
    sel.style.display = '';
    sel.innerHTML = tabs.map(([clave, label, n]) => `<option value="${clave}" ${convState.vista === clave ? 'selected' : ''}>${label} (${fmtNum(n)})</option>`).join('');
  }
}
function cambiarTabBandeja(vista){
  convState.vista = vista;
  convState.page = 1;
  cargarConversaciones();
}
function iniciales(nombre){
  if (!nombre) return '?';
  const partes = String(nombre).trim().split(/\s+/);
  return ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '?';
}
// Tiempo relativo compacto para la fila de la lista (igual criterio visual
// que cualquier bandeja de mensajería) -- fmtFecha/fmtFechaHora (arriba)
// siguen existiendo para fechas completas en la ficha y la tabla.
function tiempoRelativo(iso){
  if (!iso) return '';
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return 'ahora';
  if (diffMin < 60) return `${diffMin} min`;
  const h = Math.round(diffMin / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d`;
  return fmtFecha(iso);
}
// Teléfono legible para la lista: el número viene como wa_id (solo dígitos,
// con código de país). Móviles chilenos: +56 9 1234 5678; el resto: +dígitos.
function fmtTelefonoLista(tel){
  const d = String(tel || '').replace(/\D/g, '');
  if (!d) return '';
  const m = /^56(9)(\d{4})(\d{4})$/.exec(d);
  return m ? `+56 ${m[1]} ${m[2]} ${m[3]}` : '+' + d;
}
// Sin leer = mensajes del cliente que nadie abrió ni respondió (el servidor los cuenta), o marcada a mano como "no leída"
function conversacionNoLeida(c){ return (c.noLeidos || 0) > 0 || c.noLeidaManual === true; }
// Da por leída la conversación: se refleja al instante en la lista (sin esperar al servidor) y se guarda para todo el equipo
function marcarLeidaConversacion(id){
  const c = convPorId(id);
  leidaLocal[id] = Date.now();
  if (c && conversacionNoLeida(c)) cambiarLocal(id, { noLeidos: 0, noLeidaManual: false, leidaHasta: new Date().toISOString() });
  fetch('/api/negocio?recurso=whatsapp-marcar-leida', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    .then(r => r.json()).then(d => { if (d && d.leidaHasta && c) c.leidaHasta = d.leidaHasta; }).catch(() => { /* se reintenta al abrirla de nuevo */ });
}
// Texto legible (oscuro o blanco) sobre el color de una etiqueta
function colorTextoSobre(hex){
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  if (!m) return '#fff';
  const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? '#111B21' : '#fff';
}
const chipEtiquetaHtml = e => `<span class="chip-etiqueta" style="background:${escapeHtml(e.color)};color:${colorTextoSobre(e.color)};" title="${escapeHtml(e.nombre)}">${escapeHtml(e.nombre)}</span>`;
function itemConvHtml(c){
  const alerta = alertaPrincipalInfo(c);
  const seleccionado = conversacionSeleccionadaId === c.id;
  const noLeido = conversacionNoLeida(c);
  const nombre = c.clienteNombre || fmtTelefonoLista(c.clienteTelefono) || 'Sin nombre';
  const responsable = c.responsableNombre || (c.vendedorDetectado ? c.vendedorDetectado + ' 🤖' : 'Sin asignar');
  const detalle = [responsable, c.categoria ? (CATEGORIA_LABEL[c.categoria] || c.categoria) : '', c.googleAds ? 'Google Ads' : ''].filter(Boolean).join(' · ');
  const et = c.etiquetas || [];
  const chips = et.slice(0, 2).map(chipEtiquetaHtml).join('') + (et.length > 2 ? `<span class="chip-etiqueta mas" title="${escapeHtml(et.slice(2).map(e => e.nombre).join(', '))}">+${et.length - 2}</span>` : '');
  const bot = c.botEstado ? `<span class="item-bot ${c.botEstado === 'en_curso' ? 'en-curso' : 'respondida'}" title="${c.botEstado === 'en_curso' ? 'El bot preparó una respuesta que está pendiente de revisión' : 'Respondida con ayuda del bot'}">${WA_ICONO.bot}</span>` : '';
  const contador = c.noLeidos > 0
    ? `<span class="item-contador" title="${c.noLeidos} mensaje(s) sin leer">${c.noLeidos > 99 ? '99+' : c.noLeidos}</span>`
    : (c.noLeidaManual ? '<span class="item-contador punto" title="Marcada como no leída"></span>' : '');
  return `
    <div class="item-conv ${seleccionado ? 'seleccionado' : ''} ${noLeido ? 'no-leido' : ''}" data-id="${c.id}" onclick="seleccionarConversacionBandeja(${c.id})" oncontextmenu="abrirMenuChat(event, ${c.id}); return false;">
      <div class="avatar-chip">${WA_AVATAR}</div>
      <div class="item-cuerpo">
        <div class="item-top-row">
          <span class="item-nombre">${escapeHtml(nombre)}</span>
          <span class="item-tiempo">${horaLista(c.ultimoMensajeEn || c.fecha)}</span>
        </div>
        <div class="item-fila2">
          <div class="item-mensaje">${c.ultimoMensajeDireccion === 'out' ? WA_TICK.enviado : ''}<span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.ultimoMensaje || 'Sin mensajes')}</span></div>
          <div class="item-indicadores">${bot}${contador}<button class="item-menu-btn" onclick="abrirMenuChat(event, ${c.id})" title="Más opciones" aria-label="Más opciones del chat">${WA_ICONO.chevron}</button></div>
        </div>
        <div class="item-etiquetas">${chips}<span class="item-etiquetas-txt" ${alerta ? `style="color:${alerta.clase === 'critica' ? '#D93025' : '#8A5A00'};"` : ''} title="${escapeHtml(alerta ? alerta.texto : detalle)}">${alerta ? `${alerta.icono} ${escapeHtml(alerta.texto)}` : escapeHtml(detalle)}</span></div>
      </div>
    </div>
  `;
}
function actualizarCabeceraLista(){
  const arch = convState.archivadas;
  const t = $('waTituloLista'), b = $('btnVolverArchivadas'), a = $('accionesListaWa'), chips = document.querySelector('#panelLista .wa-chips');
  if (t) t.textContent = arch ? 'Archivadas' : 'Chat WhatsApp';
  if (b) b.style.display = arch ? '' : 'none';
  if (a) a.style.display = arch ? 'none' : '';
  if (chips) chips.style.display = arch ? 'none' : '';
}
function abrirArchivadas(){ convState.archivadas = true; convState.page = 1; cargarConversaciones(); }
function cerrarArchivadas(){ convState.archivadas = false; convState.page = 1; cargarConversaciones(); }
function actualizarListaBandeja(data){
  renderListaIndicadores(data.contadores);
  refrescarConteoRecordatorios(false); // cuántos recordatorios hay hoy (se consulta como mucho cada 3 minutos)
  refrescarConteoPendientes();         // número del icono «Pendientes (beta)» (misma frecuencia)
  renderListaTabs(data.contadores);
  actualizarCabeceraLista();
  const lista = data.conversaciones || [];
  const nArch = (data.contadores || {}).archivadas || 0;
  // Como en WhatsApp: arriba de la lista, la fila "Archivadas" con su cantidad
  const filaArch = (!convState.archivadas && nArch > 0)
    ? `<div class="item-archivadas" onclick="abrirArchivadas()" title="Chats archivados: vuelven solos a la bandeja si el cliente escribe">${WA_ICONO.archivar}<span class="txt">Archivadas</span><span class="n">${fmtNum(nArch)}</span></div>` : '';
  const vacio = convState.archivadas ? 'No hay chats archivados.' : (convState.etiqueta ? 'No hay chats con esa etiqueta.' : 'No hay conversaciones que calcen con los filtros.');
  $('listaItemsBandeja').innerHTML = filaArch + (mostrarEntrenadorEnLista() ? entrenadorFilaHtml() : '') + (lista.length ? lista.map(itemConvHtml).join('') : `<p class="empty-note" style="padding:16px;">${vacio}</p>`);
  $('listaPaginacionBandeja').innerHTML = `
    <span>${fmtNum(convState.total)} conversación(es)${convState.totalPaginas > 1 ? ` · pág. ${convState.page}/${convState.totalPaginas}` : ''}</span>
    <span>
      <button class="btn-ghost btn-compact" style="padding:4px 9px;" ${convState.page <= 1 ? 'disabled' : ''} title="Página anterior" aria-label="Página anterior" onclick="irPaginaConv(${convState.page - 1})">←</button>
      <button class="btn-ghost btn-compact" style="padding:4px 9px;" ${convState.page >= convState.totalPaginas ? 'disabled' : ''} title="Página siguiente" aria-label="Página siguiente" onclick="irPaginaConv(${convState.page + 1})">→</button>
    </span>
  `;
}

// ---------------- Bandeja: selección + chat (centro) ----------------
async function seleccionarConversacionBandeja(id){
  conversacionSeleccionadaId = id;
  sugerenciaIaActual = null;
  cerrarMenuRapidas();
  // Respuesta inmediata al clic: la fila queda marcada, pasa a leída y (en el celular) se abre el panel del chat sin esperar al servidor
  document.querySelectorAll('#listaItemsBandeja .item-conv').forEach(el => el.classList.toggle('seleccionado', Number(el.dataset.id) === id));
  $('panelChat').innerHTML = '<div class="sin-seleccion">Cargando conversación…</div>';
  marcarLeidaConversacion(id);
  if (window.matchMedia('(max-width:860px)').matches) mostrarPanelMovil('chat');
  await cargarDetalleBandeja(id, { forzarScroll: true });
}
const leidaLocal = {}; // {[conversacionId]: ms} -- última vez que este navegador dio por leída la conversación
// Si llegó un mensaje del cliente mientras la conversación está abierta y a la vista, se da por leído (como en WhatsApp)
function revisarLeidaAbierta(){
  const d = detalleBandejaActual;
  if (!d || document.hidden || d.conversacion.id !== conversacionSeleccionadaId) return;
  const ult = (d.mensajes || [])[(d.mensajes || []).length - 1];
  if (!ult || ult.direccion !== 'in') return;
  const t = new Date(ult.marcaTiempo).getTime();
  const vista = Math.max(d.conversacion.leidaHasta ? new Date(d.conversacion.leidaHasta).getTime() : 0, leidaLocal[d.conversacion.id] || 0);
  if (t > vista) marcarLeidaConversacion(d.conversacion.id);
}
async function cargarDetalleBandeja(id, opts){
  try{
    // El borrador del bot se pide a la vez que la conversación (antes esperaba a que terminara la primera para empezar la segunda)
    const [res] = await Promise.all([fetch('/api/negocio?recurso=whatsapp-conversacion-detalle&id=' + id), cargarBorradorBot(id)]);
    const data = await res.json();
    if (id !== conversacionSeleccionadaId) return; // mientras cargaba se abrió otra conversación: esta respuesta ya no corresponde
    if (!res.ok || data.error) { $('panelChat').innerHTML = `<div class="sin-seleccion">${escapeHtml(data.error || 'No se pudo cargar.')}</div>`; return; }
    detalleBandejaActual = data;
    renderChatBandeja(data, opts || {});
    renderFichaBandeja(data);
    revisarLeidaAbierta();
    document.querySelectorAll('#listaItemsBandeja .item-conv').forEach(el => el.classList.toggle('seleccionado', Number(el.dataset.id) === id));
  }catch(err){
    if (id === conversacionSeleccionadaId) $('panelChat').innerHTML = `<div class="sin-seleccion">Error: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------------- Actualización automática (la bandeja se mantiene al día sin recargar la página) ----------------
// Cada 15 s se pide una "huella" liviana; solo si cambió (mensaje nuevo, edición, lectura) se recarga la lista y, si hay un mensaje nuevo en la
// conversación abierta, esa conversación. Se pausa con la pestaña oculta, en otra vista del módulo o en la vista Tabla.
let huellaConversaciones = null, actualizandoEnVivo = false;
async function actualizarConversacionesEnVivo(){
  if (actualizandoEnVivo || document.hidden || convState.vistaUI !== 'bandeja') return;
  const vista = $('vistaConversaciones');
  if (!vista || !vista.classList.contains('activa')) return;
  actualizandoEnVivo = true;
  try{
    const r = await fetch('/api/negocio?recurso=whatsapp-conversaciones&ping=1');
    const d = await r.json();
    if (!r.ok || !d.huella) return;
    const cambio = huellaConversaciones !== null && d.huella !== huellaConversaciones;
    huellaConversaciones = d.huella;
    if (!cambio) return;
    await cargarConversaciones({ silencioso: true });
    cargarEtiquetasWa(); // cantidades de chats por etiqueta y cambios que hizo otra persona
    const id = conversacionSeleccionadaId, det = detalleBandejaActual;
    const enLista = id && (convState.ultimaData || []).find(c => c.id === id);
    const ultimoVisto = det && det.mensajes && det.mensajes.length ? new Date(det.mensajes[det.mensajes.length - 1].marcaTiempo).getTime() : 0;
    if (enLista && enLista.ultimoMensajeEn && new Date(enLista.ultimoMensajeEn).getTime() > ultimoVisto) await cargarDetalleBandeja(id, {});
  }catch(err){ /* sin conexión por un momento: se reintenta en el próximo ciclo */ }
  finally{ actualizandoEnVivo = false; }
}
function iniciarActualizacionEnVivo(){
  if (window.__waEnVivo) return;
  // Cada consulta despierta la base de datos (Neon cobra horas de cómputo): con sondeoActivo solo se consulta con la pestaña a la vista y si alguien usó
  // el chat en los últimos 10 minutos, así una pantalla olvidada abierta no mantiene la base encendida. Al volver a usarla se refresca de inmediato.
  window.__waEnVivo = typeof window.sondeoActivo === 'function'
    ? window.sondeoActivo(actualizarConversacionesEnVivo, { ms: 15000, inactividadMin: 10 })
    : setInterval(actualizarConversacionesEnVivo, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { actualizarConversacionesEnVivo(); revisarLeidaAbierta(); } });
}
// Mezcla mensajes reales + notas internas en un solo hilo cronológico --
// las notas se distinguen visualmente (fondo ámbar punteado) y nunca se
// mandan por WhatsApp (ver whatsapp_notas_internas en lib/db.js).
function hiloCombinadoHtml(mensajes, notas, conMenu){
  const items = [
    ...(mensajes || []).map(m => ({ t: new Date(m.marcaTiempo).getTime(), iso: m.marcaTiempo, dir: m.direccion === 'out' ? 'out' : 'in', nota: false, html: m })),
    ...(notas || []).map(n => ({ t: new Date(n.fecha).getTime(), iso: n.fecha, dir: 'nota', nota: true, html: n })),
  ].sort((a, b) => a.t - b.t);
  if (!items.length) return '<p class="empty-note" style="align-self:center;background:#fff;padding:6px 12px;border-radius:7.5px;">Sin mensajes registrados.</p>';
  // Como en WhatsApp: separador con el día cuando cambia, y la "cola" de la burbuja solo en el primer mensaje de cada tanda del mismo lado
  let diaPrevio = null, dirPrevia = null;
  return items.map(it => {
    let sep = '';
    const dia = claveDiaChile(it.iso);
    if (dia !== diaPrevio) { sep = `<div class="fecha-sep">${escapeHtml(etiquetaDia(it.iso))}</div>`; diaPrevio = dia; dirPrevia = null; }
    const cola = it.dir !== dirPrevia;
    dirPrevia = it.dir;
    return sep + (it.nota ? notaInternaHtml(it.html) : burbujaMensaje(it.html, cola, conMenu === true));
  }).join('');
}
function notaInternaHtml(n){
  return `<div class="nota-interna-burbuja"><span class="nota-autor">${WA_ICONO.nota.replace('<svg', '<svg style="width:14px;height:14px;fill:#7A5209;vertical-align:-2px;margin-right:4px;"')}Nota interna — ${escapeHtml(n.autor)}</span>${escapeHtml(n.texto)}<span class="hora">${fmtHora(n.fecha)}</span></div>`;
}
function renderChatBandeja(data, opts){
  opts = opts || {};
  const c = data.conversacion, ct = data.contacto;
  const info = estadoAtencionInfo(c);
  const alerta = alertaPrincipalInfo(c);
  const modo = composerModoActual[c.id] || 'responder';

  // Conserva la posición de lectura: si el usuario estaba leyendo mensajes
  // antiguos (no al fondo), el re-render no lo manda al final -- solo se
  // fuerza el scroll al fondo al abrir la conversación o justo después de
  // mandar algo (opts.forzarScroll), o si ya estaba al fondo de todas
  // formas (igual que cualquier chat).
  const hiloViejo = $('chatHiloWrap');
  const scrollViejo = hiloViejo ? hiloViejo.scrollTop : null;
  const alFondoAntes = hiloViejo ? (hiloViejo.scrollTop + hiloViejo.clientHeight >= hiloViejo.scrollHeight - 60) : true;

  // Si se está escribiendo y la conversación se redibuja (mensaje nuevo, por ejemplo), el cursor y el foco se quedan donde estaban
  const taActiva = document.activeElement;
  const teniaFoco = !!taActiva && taActiva.id === 'composerBandeja' + c.id;
  const selIni = teniaFoco ? taActiva.selectionStart : 0, selFin = teniaFoco ? taActiva.selectionEnd : 0;

  const hilo = hiloCombinadoHtml(data.mensajes, data.notasInternas, true);

  const sugerenciaHtml = (sugerenciaIaActual && sugerenciaIaActual.conversacionId === c.id) ? `
    <div class="chat-ia-sugerencia">
      <div class="txt"><b>✨ Sugerencia IA — revisa antes de enviar</b>${escapeHtml(sugerenciaIaActual.texto)}</div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button class="btn-primary btn-compact" onclick="insertarSugerenciaIA(${c.id})">Insertar</button>
        <button class="btn-ghost btn-compact" onclick="descartarSugerenciaIA()">Descartar</button>
      </div>
    </div>` : '';

  // Barra para escribir al estilo WhatsApp: herramientas a la izquierda, caja blanca al centro, enviar a la derecha.
  // La "nota interna" (nunca se manda al cliente) es el ícono de nota; al activarlo la barra se pone amarilla.
  const btnNota = `<button class="wa-icono ${modo === 'nota' ? 'nota-activa' : ''}" onclick="cambiarComposerModo(${c.id}, '${modo === 'nota' ? 'responder' : 'nota'}')" title="${modo === 'nota' ? 'Volver a responder al cliente' : 'Nota interna: solo la ve el equipo, no se envía al cliente'}" aria-label="Nota interna">${WA_ICONO.nota}</button>`;
  const btnEnviar = textoBtn => `<button class="wa-icono verde composer-enviar" id="btnComposerBandeja${c.id}" onclick="accionComposerBandeja(${c.id})" title="${textoBtn}" aria-label="${textoBtn}">${WA_ICONO.enviar}</button>`;
  const cajaTexto = (placeholder, clave) => `<div class="composer-caja"><textarea id="composerBandeja${c.id}" rows="1" ${clave === 'nota' ? 'data-nota="1"' : `onpaste="pegarEnComposer(event, ${c.id})"`} placeholder="${placeholder}" oninput="guardarBorradorComposer(${c.id}); autoAltoComposer(this); revisarMenuRapidas(this)" onkeydown="if(teclaRapidas(event,this)) return; if(event.key==='Enter' && !event.shiftKey){event.preventDefault(); accionComposerBandeja(${c.id});}">${escapeHtml(borradoresComposer[c.id + ':' + clave] || '')}</textarea></div>`;

  let composerClase = '', composerHtml;
  if (modo === 'nota') {
    composerClase = 'modo-nota';
    composerHtml = `<div class="composer-herramientas">${btnNota}</div>${cajaTexto('Escribe una nota interna (no se envía al cliente)', 'nota')}${btnEnviar('Guardar nota')}`;
  } else if (data.ventanaAbierta) {
    composerHtml = `
      <div class="composer-herramientas">
        <button class="wa-icono" onclick="elegirImagenesConClip(${c.id})" title="Adjuntar imágenes (también puedes pegar una con Ctrl+V en la caja de texto)" aria-label="Adjuntar imágenes">${WA_ICONO.adjuntar}</button>
        <button class="wa-icono btn-rapidas-wa" onclick="abrirRapidasDesdeBoton(${c.id})" title="Respuestas rápidas (también puedes escribir / en la caja de texto)" aria-label="Respuestas rápidas">${WA_ICONO.rapidas}</button>
        <button class="wa-icono" onclick="pedirSugerenciaIA(${c.id})" id="btnSugerirIA${c.id}" title="Sugerir respuesta con IA (tú la revisas antes de enviar)" aria-label="Sugerir respuesta">${WA_ICONO.sugerir}</button>
        ${botModo && botModo !== 'apagado' ? `<button class="wa-icono" onclick="prepararRespuestaBot(${c.id}, false)" id="btnBot${c.id}" title="Preparar con bot: busca el producto en el catálogo (precio, stock, enlace) y redacta la respuesta" aria-label="Preparar con bot">${WA_ICONO.bot}</button>` : ''}
        ${btnNota}
      </div>
      ${cajaTexto('Escribe un mensaje o pega una imagen', 'responder')}${btnEnviar('Enviar')}`;
  } else {
    composerClase = 'cerrado';
    const telWa = String(ct?.telefono || '').replace(/\D/g, '');
    const sinMensajes = !(data.mensajes || []).length;
    composerHtml = `<div class="composer-cerrado">🔒 ${sinMensajes ? 'Todavía no hay mensajes del cliente en esta conversación' : 'Pasaron más de 24h desde el último mensaje del cliente'} — WhatsApp no permite escribir texto libre desde acá (se necesita una plantilla pre-aprobada, no disponible todavía).<br>
      <button class="btn-ghost btn-compact" style="margin-top:8px;" onclick="cambiarComposerModo(${c.id}, 'nota')">Escribir una nota interna</button>
      ${telWa ? `<button class="btn-ghost btn-compact" style="margin-top:8px;" onclick="window.open('https://wa.me/${telWa}${textoSugeridoWa ? '?text=' + encodeURIComponent(textoSugeridoWa) : ''}', '_blank', 'noopener')" title="Abre WhatsApp para escribirle desde la aplicación del negocio">Escribir desde WhatsApp</button>` : ''}</div>`;
  }

  const nombreChat = ct?.nombre || fmtTelefonoLista(ct?.telefono) || 'Sin nombre';
  $('panelChat').innerHTML = `
    <div class="chat-head">
      <button class="wa-icono btn-volver-lista" onclick="mostrarPanelMovil('lista')" title="Volver a la lista" aria-label="Volver a la lista">${WA_ICONO.volver}</button>
      <div class="chat-head-id" onclick="toggleFicha()" title="Ver info. del contacto">
        <div class="avatar-chip">${WA_AVATAR}</div>
        <div style="min-width:0;">
          <h2>${escapeHtml(nombreChat)}</h2>
          <div class="chat-head-sub">${escapeHtml(ct?.nombre ? fmtTelefonoLista(ct?.telefono) : '')}${ct?.nombre && ct?.telefono ? ' · ' : ''}#${c.id}${c.categoria ? ' · ' + escapeHtml(CATEGORIA_LABEL[c.categoria] || c.categoria) : ''}${c.botEstado ? ` · <span class="chat-head-bot ${c.botEstado === 'en_curso' ? 'en-curso' : 'respondida'}">${WA_ICONO.bot}${c.botEstado === 'en_curso' ? 'Bot: borrador pendiente' : 'Respondida con el bot'}</span>` : ''}</div>
        </div>
      </div>
      <div class="chat-head-acciones">
        <button class="wa-icono btn-etiquetar-wa" onclick="abrirSelectorEtiquetasDesdeBoton(event, ${c.id})" title="Etiquetas del chat" aria-label="Etiquetas del chat">${WA_ICONO.etiqueta}</button>
        <button class="wa-icono" onclick="accionChat(${c.id}, '${c.archivada ? 'desarchivar' : 'archivar'}')" title="${c.archivada ? 'Desarchivar chat' : 'Archivar chat'}" aria-label="${c.archivada ? 'Desarchivar chat' : 'Archivar chat'}">${c.archivada ? WA_ICONO.desarchivar : WA_ICONO.archivar}</button>
        ${info.clave !== 'resuelta'
          ? `<button class="wa-icono" onclick="guardarCampoConvBandeja(${c.id}, 'estado', 'cerrada')" title="Marcar como resuelta" aria-label="Resolver conversación">${WA_ICONO.resolver}</button>`
          : `<span class="badge b-gris" style="margin-right:6px;">Resuelta</span>`}
        <button class="wa-icono ${fichaAbierta() ? 'activo' : ''}" id="btnInfoWa" onclick="toggleFicha()" title="Info. del contacto" aria-label="Info. del contacto">${WA_ICONO.info}</button>
      </div>
    </div>
    ${alerta ? `<div class="chat-alerta-pendiente">${alerta.icono} ${escapeHtml(alerta.texto)}</div>` : ''}
    <div class="chat-hilo-wrap" id="chatHiloWrap">${hilo}</div>
    ${botBorradorHtml(c.id)}
    ${sugerenciaHtml}
    ${data.ventanaAbierta ? barraRespuestaHtml(c.id, modo) : ''}
    ${data.ventanaAbierta ? barraAdjuntosHtml(c.id, modo) : ''}
    <div class="chat-composer-wrap ${composerClase}">${composerHtml}</div>
  `;
  const taNueva = $('composerBandeja' + c.id);
  if (taNueva) autoAltoComposer(taNueva);
  if (teniaFoco && taNueva) { taNueva.focus(); try { taNueva.setSelectionRange(selIni, selFin); } catch (e) { /* sin selección */ } }

  const hiloNuevo = $('chatHiloWrap');
  if (hiloNuevo) {
    if (opts.forzarScroll || alFondoAntes) hiloNuevo.scrollTop = hiloNuevo.scrollHeight;
    else if (scrollViejo != null) hiloNuevo.scrollTop = scrollViejo;
  }
}
// La caja de texto crece con lo que se escribe (hasta ~5 líneas), como en WhatsApp
function autoAltoComposer(el){
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 100) + 'px';
}
function cambiarComposerModo(id, modo){
  composerModoActual[id] = modo;
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id) renderChatBandeja(detalleBandejaActual, {});
}
function guardarBorradorComposer(id){
  const modo = composerModoActual[id] || 'responder';
  const el = $('composerBandeja' + id);
  if (el) borradoresComposer[id + ':' + modo] = el.value;
}
// Responder y Nota interna comparten el mismo botón de acción (cambia de
// texto/endpoint según la pestaña activa) para no duplicar el composer --
// nunca se confunden entre sí porque solo uno de los dos está visible a la
// vez y usan endpoints distintos (whatsapp-enviar-mensaje vs.
// whatsapp-nota-interna, ver api/negocio.js).
async function accionComposerBandeja(id){
  const modo = composerModoActual[id] || 'responder';
  const el = $('composerBandeja' + id);
  const btn = $('btnComposerBandeja' + id);
  const texto = (el?.value || '').trim();
  const imagenes = modo === 'nota' ? [] : (adjuntosComposer[id] || []); // imágenes pegadas o elegidas con el clip, pendientes de enviar
  if ((!texto && !imagenes.length) || !el) return;
  el.disabled = true; if (btn) btn.disabled = true;
  try{
    if (imagenes.length) { await enviarImagenesBandeja(id, texto); return; }
    const recurso = modo === 'nota' ? 'whatsapp-nota-interna' : 'whatsapp-enviar-mensaje';
    const cuerpo = { conversacionId: id, texto };
    if (modo !== 'nota' && respondiendoA[id]) cuerpo.responderAMensajeId = respondiendoA[id].id; // "Responder" del menú del mensaje: sale citando ese mensaje
    const res = await fetch('/api/negocio?recurso=' + recurso, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo completar la acción.'); return; }
    borradoresComposer[id + ':' + modo] = '';
    if (modo !== 'nota') delete respondiendoA[id];
    if(modo !== 'nota' && botInsertado[id]){ registrarEnvioBot(id, texto); }
    await cargarDetalleBandeja(id, { forzarScroll: true });
    cargarConversaciones();
  }catch(err){ alert('Error: ' + err.message); }
  finally{
    const el2 = $('composerBandeja' + id); if (el2) el2.disabled = false;
    const btn2 = $('btnComposerBandeja' + id); if (btn2) btn2.disabled = false;
  }
}
// ---------------- Imágenes en el compositor (portapapeles y clip) ----------------
// Ctrl+V sobre la caja de texto con una imagen copiada (captura de pantalla, "Copiar imagen" de una página, una foto del explorador) la deja como miniatura
// sobre la caja; se pueden juntar varias y salen una tras otra (lo que esté escrito va de pie de foto en la primera). El navegador la achica antes de subirla.
const adjuntosComposer = {}; // {[conversacionId]: [{ dataUrl }]}
const IMAGENES_POR_ENVIO_MAX = 5;
const LADO_MAX_IMAGEN = 1600; // píxeles del lado más largo: sobra para ver un producto o una etiqueta y mantiene la foto liviana
const MAX_CARACTERES_BASE64 = 3 * 1024 * 1024; // ~2,2 MB reales: bajo el límite de 4 MB del servidor
async function prepararImagenParaEnviar(archivo){
  const bmp = await createImageBitmap(archivo);
  let escala = Math.min(1, LADO_MAX_IMAGEN / Math.max(bmp.width, bmp.height));
  for (let intento = 0; intento < 4; intento++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * escala)); canvas.height = Math.max(1, Math.round(bmp.height * escala));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // fondo blanco: un PNG transparente no queda negro al pasar a JPG
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    for (const calidad of [0.88, 0.75, 0.6]) {
      const dataUrl = canvas.toDataURL('image/jpeg', calidad);
      if (dataUrl.length <= MAX_CARACTERES_BASE64) { if (bmp.close) bmp.close(); return dataUrl; }
    }
    escala *= 0.75; // sigue pesando mucho: se achica un poco más y se reintenta
  }
  if (bmp.close) bmp.close();
  throw new Error('La imagen es demasiado pesada incluso achicada.');
}
async function agregarImagenesAlComposer(id, archivos){
  const lista = adjuntosComposer[id] || (adjuntosComposer[id] = []);
  const libres = IMAGENES_POR_ENVIO_MAX - lista.length;
  if (libres <= 0) { alert(`Se pueden enviar hasta ${IMAGENES_POR_ENVIO_MAX} imágenes juntas.`); return; }
  if (archivos.length > libres) alert(`Solo caben ${libres} imagen(es) más: se agregan las primeras.`);
  for (const f of archivos.slice(0, libres)) {
    try{ lista.push({ dataUrl: await prepararImagenParaEnviar(f) }); }
    catch(err){ alert('No se pudo usar la imagen: ' + err.message); }
  }
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id) renderChatBandeja(detalleBandejaActual, {});
  const ta = $('composerBandeja' + id); if (ta) ta.focus();
}
// Ctrl+V en la caja de texto: si lo copiado es una imagen (y no un texto), se agrega como adjunto; un texto se pega normal
function pegarEnComposer(ev, id){
  const items = Array.from((ev.clipboardData && ev.clipboardData.items) || []);
  if (items.some(i => i.kind === 'string' && i.type === 'text/plain')) return; // trae texto (p. ej. celdas de Excel con su imagen): se pega el texto
  const imagenes = items.filter(i => i.kind === 'file' && /^image\//.test(i.type)).map(i => i.getAsFile()).filter(Boolean);
  if (!imagenes.length) return;
  ev.preventDefault();
  agregarImagenesAlComposer(id, imagenes);
}
function elegirImagenesConClip(id){
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/jpeg,image/png,image/webp'; inp.multiple = true;
  inp.onchange = () => { const f = Array.from(inp.files || []).filter(a => /^image\//.test(a.type)); if (f.length) agregarImagenesAlComposer(id, f); };
  inp.click();
}
function quitarImagenDelComposer(id, i){
  if (adjuntosComposer[id]) adjuntosComposer[id].splice(i, 1);
  if (adjuntosComposer[id] && !adjuntosComposer[id].length) delete adjuntosComposer[id];
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id) renderChatBandeja(detalleBandejaActual, {});
}
function barraAdjuntosHtml(id, modo){
  const lista = adjuntosComposer[id];
  if (!lista || !lista.length || modo === 'nota') return '';
  return `<div class="barra-adjuntos">${lista.map((a, i) => `<div class="miniatura"><img src="${a.dataUrl}" alt="Imagen ${i + 1} para enviar"><button onclick="quitarImagenDelComposer(${id}, ${i})" title="Quitar esta imagen" aria-label="Quitar esta imagen">×</button></div>`).join('')}<span class="leyenda">${lista.length === 1 ? '1 imagen lista para enviar' : lista.length + ' imágenes listas para enviar'}${lista.length > 1 ? ' (el texto va en la primera)' : ''}</span></div>`;
}
// Envía las imágenes pendientes una tras otra; si una falla se detiene y quedan las que faltan en la barra
async function enviarImagenesBandeja(id, texto){
  let primera = true;
  while ((adjuntosComposer[id] || []).length) {
    const cuerpo = { conversacionId: id, imagen: adjuntosComposer[id][0].dataUrl, texto: primera ? texto : '' };
    if (primera && respondiendoA[id]) cuerpo.responderAMensajeId = respondiendoA[id].id;
    let data;
    try{
      const res = await fetch('/api/negocio?recurso=whatsapp-enviar-imagen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
      data = await res.json().catch(() => ({ error: 'La respuesta del servidor no se pudo leer (¿la imagen es muy pesada?).' }));
      if (!res.ok && !data.error) data.error = 'No se pudo enviar la imagen.';
    }catch(err){ data = { error: err.message }; }
    if (data.error) { alert(data.error); break; }
    adjuntosComposer[id].shift();
    if (primera) { borradoresComposer[id + ':responder'] = ''; delete respondiendoA[id]; primera = false; } // el pie de foto y la cita ya salieron con la primera
  }
  if (adjuntosComposer[id] && !adjuntosComposer[id].length) delete adjuntosComposer[id];
  await cargarDetalleBandeja(id, { forzarScroll: true });
  cargarConversaciones();
}
// ---------------- Recordatorios de hoy ----------------
// Clientes de hoy a quienes les dijimos que tenemos el producto, cuyo último mensaje es nuestro y que no han vuelto a escribir (reglas en
// lib/whatsapp-recordatorios.js). Cada tarjeta trae un mensaje preparado y editable; se envía de a uno con el botón. Nada sale solo.
const recordatorios = { n: null, ts: 0, cargando: false, datos: null };
async function pedirRecordatorios(){
  const res = await fetch('/api/negocio?recurso=whatsapp-recordatorios');
  const d = await res.json();
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudieron cargar los recordatorios.');
  recordatorios.datos = d; recordatorios.n = d.resumen.total; recordatorios.ts = Date.now();
  return d;
}
function refrescarConteoRecordatorios(forzar){
  if (recordatorios.cargando || (!forzar && Date.now() - recordatorios.ts < 180000)) return;
  recordatorios.cargando = true;
  pedirRecordatorios().then(() => renderListaIndicadores(convState.contadores)).catch(() => { /* sin conteo: el botón se muestra igual */ }).finally(() => { recordatorios.cargando = false; });
}
const duracionCorta = min => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h${m ? ' ' + m + ' min' : ''}` : `${m} min`; };
function tarjetaRecordatorioHtml(c){
  const quedan = Math.max(0, Math.round((new Date(c.ventanaExpiraEn).getTime() - Date.now()) / 60000));
  const nombre = c.nombre || fmtTelefonoLista(c.telefono) || 'Sin nombre';
  return `<div class="rec-tarjeta" id="recTarjeta${c.conversacionId}">
    <div class="rec-cab"><b>${escapeHtml(nombre)}</b><span class="rec-sub">${escapeHtml(c.nombre ? fmtTelefonoLista(c.telefono) : '')}${c.producto ? ' · ' + escapeHtml(c.producto) : ''}</span></div>
    <div class="rec-meta">Les escribimos hace ${duracionCorta(c.minutosDesdeUltimo)} · la ventana de 24 h se cierra en ${duracionCorta(quedan)}</div>
    <div class="rec-oferta"><span>Les dijimos:</span> ${escapeHtml(c.ofertaTexto)}</div>
    <textarea id="recTexto${c.conversacionId}" rows="3" aria-label="Mensaje del recordatorio">${escapeHtml(c.mensaje)}</textarea>
    <div class="rec-acciones">
      <button class="btn-primary btn-compact" id="recEnviar${c.conversacionId}" onclick="enviarRecordatorio(${c.conversacionId})">Enviar recordatorio</button>
      <button class="btn-ghost btn-compact" onclick="abrirChatDesdeRecordatorio(${c.conversacionId})">Abrir chat</button>
      <button class="btn-ghost btn-compact" onclick="descartarRecordatorio(${c.conversacionId})" title="No volver a mostrarlo hoy">Descartar</button>
      <span class="rec-error" id="recError${c.conversacionId}"></span>
    </div>
  </div>`;
}
function pintarRecordatorios(d){
  const lista = $('recLista'), resumen = $('recResumen');
  if (!lista || !resumen) return;
  const r = d.resumen || {};
  const partes = [`${fmtNum(r.total)} listo${r.total === 1 ? '' : 's'} para recordar`];
  if (r.esperando) partes.push(`${fmtNum(r.esperando)} todavía dentro de las ${duracionCorta(d.esperaMinutos)} de espera`);
  if (r.fueraDeVentana) partes.push(`${fmtNum(r.fueraDeVentana)} fuera de las 24 h (WhatsApp ya no permite escribirles)`);
  resumen.textContent = partes.join(' · ');
  lista.innerHTML = d.candidatos.length ? d.candidatos.map(tarjetaRecordatorioHtml).join('') : '<div class="rec-vacio">No hay clientes para recordar por ahora.</div>';
}
async function abrirRecordatorios(){
  cerrarRecordatorios();
  const el = document.createElement('div');
  el.id = 'modalRecordatorios';
  el.innerHTML = `<div class="caja" role="dialog" aria-label="Recordatorios de hoy">
    <div class="cab"><span>Recordatorios de hoy</span><button onclick="cerrarRecordatorios()" aria-label="Cerrar">×</button></div>
    <div class="rec-intro">Clientes de hoy a quienes les dijimos que tenemos el producto y no han vuelto a escribir. Revisa el mensaje, cámbialo si quieres y envíalo. Nada se envía solo.</div>
    <div class="rec-resumen" id="recResumen">Buscando…</div>
    <div class="rec-lista" id="recLista"></div>
  </div>`;
  el.addEventListener('mousedown', e => { if (e.target === el) cerrarRecordatorios(); });
  document.body.appendChild(el);
  try{ pintarRecordatorios(await pedirRecordatorios()); renderListaIndicadores(convState.contadores); }
  catch(err){ if ($('recLista')) $('recLista').innerHTML = `<div class="rec-vacio">${escapeHtml(err.message)}</div>`; }
}
function cerrarRecordatorios(){ const el = document.getElementById('modalRecordatorios'); if (el) el.remove(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarRecordatorios(); });
function quitarTarjetaRecordatorio(id){
  const t = $('recTarjeta' + id); if (t) t.remove();
  if (recordatorios.datos) recordatorios.datos.candidatos = recordatorios.datos.candidatos.filter(c => c.conversacionId !== id);
  recordatorios.n = Math.max(0, (recordatorios.n || 1) - 1);
  if (recordatorios.datos) recordatorios.datos.resumen.total = recordatorios.n;
  renderListaIndicadores(convState.contadores);
  if ($('recResumen') && recordatorios.datos) pintarRecordatorios(recordatorios.datos);
}
async function postRecordatorio(cuerpo){
  const res = await fetch('/api/negocio?recurso=whatsapp-recordatorios', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const d = await res.json().catch(() => ({ error: 'No se pudo leer la respuesta del servidor.' }));
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudo completar la acción.');
  return d;
}
async function enviarRecordatorio(id){
  const ta = $('recTexto' + id), btn = $('recEnviar' + id), err = $('recError' + id);
  if (!ta || !btn) return;
  const texto = ta.value.trim();
  if (!texto) { err.textContent = 'Escribe el mensaje.'; return; }
  err.textContent = ''; btn.disabled = true; btn.textContent = 'Enviando…';
  try{
    await postRecordatorio({ accion: 'enviar', conversacionId: id, texto });
    quitarTarjetaRecordatorio(id);
    cargarConversaciones();
    if (id === conversacionSeleccionadaId) cargarDetalleBandeja(id, { forzarScroll: true });
  }catch(e){ err.textContent = e.message; btn.disabled = false; btn.textContent = 'Enviar recordatorio'; }
}
async function descartarRecordatorio(id){
  const err = $('recError' + id);
  try{ await postRecordatorio({ accion: 'descartar', conversacionId: id }); quitarTarjetaRecordatorio(id); }
  catch(e){ if (err) err.textContent = e.message; }
}
function abrirChatDesdeRecordatorio(id){ cerrarRecordatorios(); seleccionarConversacionBandeja(id); }

// ---------------- Pendientes (beta) ----------------
// Checklist de conversaciones que necesitan a una persona (lib/whatsapp-pendientes.js): el cliente escribió y espera, el asistente pidió que intervengas, o el
// asistente preguntó y el cliente no contestó. Cada una trae mensajes sugeridos (editables). Nada se envía solo: se revisa y se envía de a uno.
const pendientes = { datos: null, filtro: 'todas', ts: 0, cargando: false, ia: {} };
async function pedirPendientes(){
  const res = await fetch('/api/negocio?recurso=whatsapp-pendientes');
  const d = await res.json().catch(() => ({ error: 'No se pudo leer la respuesta del servidor.' }));
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudieron cargar los pendientes.');
  pendientes.datos = d; pendientes.ts = Date.now();
  pintarContadorPendientes();
  return d;
}
function pintarContadorPendientes(){
  const n = pendientes.datos ? pendientes.datos.resumen.total : 0, el = $('pendientesN');
  if (!el) return;
  el.style.display = n ? '' : 'none';
  el.textContent = n > 99 ? '99+' : String(n);
}
function refrescarConteoPendientes(){
  if (pendientes.cargando || Date.now() - pendientes.ts < 180000) return;
  pendientes.cargando = true;
  pedirPendientes().catch(() => { /* sin conteo: el icono se muestra igual */ }).finally(() => { pendientes.cargando = false; });
}
const ETQ_PEND = { cliente_espera: 'Esperan respuesta', escalada: 'Pidió persona', sin_contestar: 'Sin contestar' };
function tarjetaPendienteHtml(c){
  const id = c.conversacionId;
  const nombre = c.nombre || fmtTelefonoLista(c.telefono) || 'Sin nombre';
  const v = c.ventana || {};
  const ventana = v.abierta ? `<span class="pd-chip ${v.minutosRestantes <= 180 ? 'pd-chip-alerta' : ''}">Ventana de 24 h: cierra en ${duracionCorta(v.minutosRestantes)}</span>` : '<span class="pd-chip pd-chip-gris" title="WhatsApp ya no permite escribirle texto libre desde el ERP">Ventana de 24 h cerrada</span>';
  const de = { cliente: 'Cliente', asistente: 'Asistente', equipo: 'Equipo' }[c.ultimoMensaje.de] || '';
  const sugerencias = (c.sugerencias || []).map(s => sugerenciaPendienteHtml(c, s)).join('');
  return `<div class="pd-tarjeta pd-${c.categoria}" id="pdTarjeta${id}">
    <div class="pd-cab">
      <b>${escapeHtml(nombre)}</b><span class="pd-sub">${escapeHtml(c.nombre ? fmtTelefonoLista(c.telefono) : '')}${c.producto ? ' · ' + escapeHtml(c.producto) : ''}</span>
      <button class="btn-ghost btn-compact pd-hecho" onclick="marcarPendienteUI(${id}, 'hecho')" title="Ya lo resolví (por teléfono, en tienda…): sale de la lista hasta que haya un mensaje nuevo">✓ Hecho</button>
    </div>
    <div class="pd-chips">
      <span class="pd-chip pd-chip-${c.categoria}">${escapeHtml(c.categoriaEtiqueta)}</span>
      ${c.escribioFueraDeHorario ? `<span class="pd-chip pd-chip-noche" title="Escribió con la tienda cerrada">${escapeHtml(c.momento)} · tienda cerrada</span>` : `<span class="pd-chip pd-chip-gris">${escapeHtml(c.momento)}</span>`}
      ${ventana}
      ${c.etapa ? `<span class="pd-chip pd-chip-gris">${escapeHtml(c.etapa)}</span>` : ''}
    </div>
    <div class="pd-ultimo"><span>${escapeHtml(de)}, hace ${duracionCorta(c.minutosSinNovedad)}:</span> ${escapeHtml(c.ultimoMensaje.texto)}</div>
    ${c.motivoEscalamiento ? `<div class="pd-nota"><b>Motivo:</b> ${escapeHtml(c.motivoEscalamiento)}</div>` : ''}
    ${c.resumen ? `<div class="pd-nota"><b>Resumen del asistente:</b> ${escapeHtml(c.resumen)}</div>` : ''}
    ${c.datosFaltantes && c.datosFaltantes.length ? `<div class="pd-nota"><b>Falta saber:</b> ${escapeHtml(c.datosFaltantes.join(' · '))}</div>` : ''}
    <div class="pd-sugerencias" id="pdSug${id}">${sugerencias}</div>
    <div class="pd-pie">
      <button class="btn-ghost btn-compact" onclick="abrirChatDesdePendiente(${id})">Abrir chat</button>
      <button class="btn-ghost btn-compact" onclick="marcarPendienteUI(${id}, 'descartar')" title="No requiere acción: sale de la lista hasta que haya un mensaje nuevo">Descartar</button>
      <span class="rec-error" id="pdError${id}"></span>
    </div>
  </div>`;
}
function sugerenciaPendienteHtml(c, s){
  const id = c.conversacionId, k = `${id}_${s.clave}`;
  let acciones = '';
  if (s.accion === 'enviar') acciones = `<button class="btn-primary btn-compact" id="pdEnviar${k}" onclick="enviarSugerenciaPendiente(${id}, '${s.clave}')">Enviar</button>`;
  else if (s.accion === 'copiar') acciones = `<button class="btn-primary btn-compact" onclick="copiarSugerenciaPendiente(${id}, '${s.clave}')" title="WhatsApp no permite texto libre fuera de las 24 h: cópialo y envíalo desde el celular de la tienda">Copiar</button>`;
  else if (s.accion === 'abrir') acciones = `<button class="btn-primary btn-compact" onclick="abrirChatDesdePendiente(${id})">Abrir chat</button>`;
  else if (s.accion === 'borrador') acciones = `<button class="btn-primary btn-compact" id="pdBorrador${id}" onclick="prepararBorradorPendiente(${id})">Redactar con el asistente</button>`;
  else if (s.accion === 'ia') acciones = `<button class="btn-primary btn-compact" id="pdIA${id}" onclick="sugerirConIAPendiente(${id})">Proponer mensajes</button>`;
  return `<div class="pd-sug" id="pdS${k}">
    <div class="pd-sug-tit">${escapeHtml(s.titulo)}</div>
    <div class="pd-sug-exp">${escapeHtml(s.explicacion || '')}</div>
    ${s.mensaje ? `<textarea id="pdTxt${k}" rows="3" aria-label="${escapeHtml(s.titulo)}">${escapeHtml(s.mensaje)}</textarea>` : ''}
    <div class="rec-acciones">${acciones}</div>
  </div>`;
}
function pintarPendientes(){
  const d = pendientes.datos, lista = $('pdLista'), resumen = $('pdResumen'), chips = $('pdFiltros');
  if (!d || !lista || !resumen) return;
  const r = d.resumen || {}, pc = r.porCategoria || {};
  resumen.textContent = r.total
    ? `Tienes ${fmtNum(r.total)} conversación${r.total === 1 ? '' : 'es'} pendiente${r.total === 1 ? '' : 's'}: ${fmtNum(pc.cliente_espera)} esperan respuesta, ${fmtNum(pc.escalada)} pidió persona, ${fmtNum(pc.sin_contestar)} sin contestar. ${fmtNum(r.fueraDeHorario)} ${r.fueraDeHorario === 1 ? 'escribió' : 'escribieron'} con la tienda cerrada${r.ventanaPorCerrar ? ` · ${fmtNum(r.ventanaPorCerrar)} con la ventana de 24 h por cerrarse (3 h o menos)` : ''}${r.ventanaCerrada ? ` · ${fmtNum(r.ventanaCerrada)} con la ventana cerrada` : ''}.`
    : 'No hay conversaciones pendientes por ahora.';
  chips.innerHTML = [['todas', 'Todas', r.total], ['cliente_espera', ETQ_PEND.cliente_espera, pc.cliente_espera], ['escalada', ETQ_PEND.escalada, pc.escalada], ['sin_contestar', ETQ_PEND.sin_contestar, pc.sin_contestar]]
    .map(([k, l, n]) => `<button class="wa-chip ${pendientes.filtro === k ? 'activo' : ''}" onclick="filtrarPendientes('${k}')">${l} <span class="n">${fmtNum(n)}</span></button>`).join('');
  const visibles = d.items.filter(c => pendientes.filtro === 'todas' || c.categoria === pendientes.filtro);
  lista.innerHTML = visibles.length ? visibles.map(tarjetaPendienteHtml).join('') : '<div class="rec-vacio">Nada pendiente en esta categoría.</div>';
}
function filtrarPendientes(k){ pendientes.filtro = k; pintarPendientes(); }
async function abrirPendientes(){
  cerrarPendientes();
  const el = document.createElement('div');
  el.id = 'modalPendientes';
  el.innerHTML = `<div class="caja" role="dialog" aria-label="Pendientes (beta)">
    <div class="cab"><span>Pendientes <span class="pd-beta">BETA</span></span><button class="pd-recargar" onclick="recargarPendientes()" title="Volver a buscar" aria-label="Actualizar">↻</button><button onclick="cerrarPendientes()" aria-label="Cerrar">×</button></div>
    <div class="rec-intro">Conversaciones en las que tiene que intervenir una persona (sobre todo las de noches y fines de semana). Revisa cada una, elige o edita un mensaje y envíalo. Nada se envía solo. Marca «Hecho» a medida que avances.</div>
    <div class="rec-resumen" id="pdResumen">Buscando…</div>
    <div class="pd-filtros" id="pdFiltros"></div>
    <div class="rec-lista" id="pdLista"></div>
  </div>`;
  el.addEventListener('mousedown', e => { if (e.target === el) cerrarPendientes(); });
  document.body.appendChild(el);
  await recargarPendientes();
}
async function recargarPendientes(){
  try{ await pedirPendientes(); pintarPendientes(); }
  catch(err){ if ($('pdLista')) { $('pdResumen').textContent = ''; $('pdLista').innerHTML = `<div class="rec-vacio">${escapeHtml(err.message)}</div>`; } }
}
function cerrarPendientes(){ const el = document.getElementById('modalPendientes'); if (el) el.remove(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarPendientes(); });
function quitarTarjetaPendiente(id){
  if (pendientes.datos) {
    pendientes.datos.items = pendientes.datos.items.filter(c => c.conversacionId !== id);
    const r = pendientes.datos.resumen; // se recalcula con lo que queda para que el resumen no quede desfasado
    const pc = { cliente_espera: 0, escalada: 0, sin_contestar: 0 }; let fuera = 0, cerrada = 0, porCerrar = 0;
    for (const c of pendientes.datos.items) { pc[c.categoria]++; if (c.escribioFueraDeHorario) fuera++; if (!c.ventana.abierta) cerrada++; else if (c.ventana.minutosRestantes <= 180) porCerrar++; }
    Object.assign(r, { total: pendientes.datos.items.length, porCategoria: pc, fueraDeHorario: fuera, ventanaCerrada: cerrada, ventanaPorCerrar: porCerrar });
  }
  pintarContadorPendientes(); pintarPendientes();
}
async function postPendientes(cuerpo){
  const res = await fetch('/api/negocio?recurso=whatsapp-pendientes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const d = await res.json().catch(() => ({ error: 'No se pudo leer la respuesta del servidor.' }));
  if (!res.ok || d.error) throw new Error(d.error || 'No se pudo completar la acción.');
  return d;
}
async function marcarPendienteUI(id, accion){
  const err = $('pdError' + id);
  try{ await postPendientes({ accion, conversacionId: id }); quitarTarjetaPendiente(id); }
  catch(e){ if (err) err.textContent = e.message; }
}
function abrirChatDesdePendiente(id){ cerrarPendientes(); seleccionarConversacionBandeja(id); }
function buscarSugerenciaPendiente(id, clave){
  const c = pendientes.datos && pendientes.datos.items.find(x => x.conversacionId === id);
  return { c, s: c && c.sugerencias.find(x => x.clave === clave) };
}
async function enviarSugerenciaPendiente(id, clave){
  const ta = $(`pdTxt${id}_${clave}`), btn = $(`pdEnviar${id}_${clave}`), err = $('pdError' + id);
  if (!ta || !btn) return;
  const texto = ta.value.trim();
  if (!texto) { err.textContent = 'Escribe el mensaje.'; return; }
  if (!confirm('¿Enviar este mensaje por WhatsApp?\n\n' + texto)) return;
  err.textContent = ''; btn.disabled = true; btn.textContent = 'Enviando…';
  try{
    await fetch('/api/negocio?recurso=whatsapp-enviar-mensaje', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacionId: id, texto }) })
      .then(async res => { const d = await res.json().catch(() => ({ error: 'No se pudo leer la respuesta del servidor.' })); if (!res.ok || d.error) throw new Error(d.error || 'No se pudo enviar el mensaje.'); });
    quitarTarjetaPendiente(id); // ahora el último mensaje es nuestro: ya no está pendiente
    cargarConversaciones();
    if (id === conversacionSeleccionadaId) cargarDetalleBandeja(id, { forzarScroll: true });
  }catch(e){ err.textContent = e.message; btn.disabled = false; btn.textContent = 'Enviar'; }
}
async function copiarSugerenciaPendiente(id, clave){
  const ta = $(`pdTxt${id}_${clave}`), err = $('pdError' + id);
  if (!ta) return;
  try{ await navigator.clipboard.writeText(ta.value); err.textContent = 'Copiado: pégalo en el chat de WhatsApp del celular.'; }
  catch(e){ ta.select(); err.textContent = 'Selecciona el texto y cópialo (Ctrl+C).'; }
}
async function prepararBorradorPendiente(id){
  const btn = $('pdBorrador' + id), err = $('pdError' + id);
  if (btn) { btn.disabled = true; btn.textContent = 'Redactando…'; }
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-bot-generar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacionId: id, forzar: true }) });
    const d = await res.json().catch(() => ({ error: 'No se pudo leer la respuesta del servidor.' }));
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo preparar la respuesta.');
    abrirChatDesdePendiente(id); // el borrador aparece en el chat para revisarlo, editarlo y enviarlo
  }catch(e){ if (err) err.textContent = e.message; if (btn) { btn.disabled = false; btn.textContent = 'Redactar con el asistente'; } }
}
async function sugerirConIAPendiente(id){
  const btn = $('pdIA' + id), err = $('pdError' + id), cont = $('pdSug' + id);
  if (btn) { btn.disabled = true; btn.textContent = 'Pensando…'; }
  try{
    const d = await postPendientes({ accion: 'sugerir_ia', conversacionId: id });
    const { c } = buscarSugerenciaPendiente(id, 'sugerir_ia');
    if (!c) return;
    const nuevas = d.opciones.map(o => ({ ...o, accion: d.ventanaAbierta ? 'enviar' : 'copiar', clave: o.clave }));
    c.sugerencias = c.sugerencias.filter(s => !/^ia_/.test(s.clave)).concat(nuevas);
    const previas = c.sugerencias.filter(s => s.clave !== 'sugerir_ia');
    c.sugerencias = [...previas, ...c.sugerencias.filter(s => s.clave === 'sugerir_ia')];
    if (cont) cont.innerHTML = c.sugerencias.map(s => sugerenciaPendienteHtml(c, s)).join('');
    const nuevo = $(`pdTxt${id}_${nuevas[0].clave}`); if (nuevo) nuevo.focus();
  }catch(e){ if (err) err.textContent = e.message; if (btn) { btn.disabled = false; btn.textContent = 'Proponer mensajes'; } }
}
async function guardarCampoConvBandeja(id, campo, valor){
  try{
    const body = { id }; body[campo] = valor;
    const res = await fetch('/api/negocio?recurso=whatsapp-conversaciones', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo guardar el cambio.'); return; }
    await cargarDetalleBandeja(id, {});
    cargarConversaciones();
  }catch(err){ alert('Error: ' + err.message); }
}
function programarSeguimientoBandeja(id){
  const fecha = prompt('Fecha del seguimiento (AAAA-MM-DD):', new Date().toISOString().slice(0, 10));
  if (!fecha) return;
  (async () => {
    try{
      const res = await fetch('/api/negocio?recurso=whatsapp-conversaciones', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, requiereSeguimiento: true, seguimientoEn: fecha + 'T12:00:00', seguimientoEstado: 'pendiente' }),
      });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo programar el seguimiento.'); return; }
      await cargarDetalleBandeja(id, {});
      cargarConversaciones();
    }catch(err){ alert('Error: ' + err.message); }
  })();
}
// Sugerencia de respuesta de IA (botón manual, no automático -- ver
// manejarWhatsappSugerirRespuesta): SIEMPRE requiere clic explícito de
// "Insertar" para llegar al composer, y clic en "Enviar" para salir de
// verdad -- nunca se manda sola.
async function pedirSugerenciaIA(id){
  const btn = $('btnSugerirIA' + id);
  if (btn) { btn.disabled = true; btn.classList.add('pensando'); btn.title = 'Pensando…'; }
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-sugerir-respuesta', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacionId: id }),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo generar una sugerencia.'); return; }
    sugerenciaIaActual = { conversacionId: id, texto: data.borrador };
    if (detalleBandejaActual && detalleBandejaActual.conversacion.id === id) renderChatBandeja(detalleBandejaActual, {});
  }catch(err){ alert('Error: ' + err.message); }
  finally{ const b = $('btnSugerirIA' + id); if (b) { b.disabled = false; b.classList.remove('pensando'); b.title = 'Sugerir respuesta con IA (tú la revisas antes de enviar)'; } }
}
function insertarSugerenciaIA(id){
  if (!sugerenciaIaActual || sugerenciaIaActual.conversacionId !== id) return;
  composerModoActual[id] = 'responder';
  borradoresComposer[id + ':responder'] = sugerenciaIaActual.texto;
  sugerenciaIaActual = null;
  if (detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
  const el = $('composerBandeja' + id); if (el) el.focus();
}
// ---- Bot nocturno (modo sombra): el borrador queda guardado, el ejecutivo lo inserta, lo edita y lo envía como cualquier respuesta ----
async function cargarBorradorBot(id){
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-bot-borrador&conversacionId=' + id);
    const d = await res.json();
    if(res.ok && !d.error){ botModo = d.modo; botBorradorActual = d.borrador || null; return; }
  }catch(err){ /* sin bot: la bandeja funciona igual */ }
  botModo = null; botBorradorActual = null;
}
// Etapa comercial y ficha de la solicitud que el bot dedujo de la conversación (solo lo que el cliente dijo; lo demás queda como «falta»).
function botSolicitudHtml(b){
  const s = b.solicitud;
  if(!b.etapaEtiqueta && !s) return '';
  const nd = v => v && v !== 'no_definido';
  const dato = (etq, v) => nd(v) ? `<span class="badge b-gris" title="${escapeHtml(etq)}">${escapeHtml(etq)}: ${escapeHtml(String(v).replace('_', ' '))}</span>` : '';
  const chips = s ? [
    dato('Pedido', s.pedido), dato('Producto', s.producto), dato('Marca', s.marca), dato('Modelo', s.modelo), dato('Detalles', s.especificaciones), dato('Para cuándo', s.urgencia),
    dato('Entrega', s.entrega), dato('Prefiere', s.preferencia), dato('Cliente', s.tipo_cliente), dato('Nombre', s.nombre),
  ].join('') : '';
  const falta = s && (s.datos_faltantes || []).length ? `<div class="sub" style="font-size:11.5px;margin-top:3px;">❓ Falta preguntar: ${escapeHtml(s.datos_faltantes.join(', '))}</div>` : '';
  const consulta = (b.consultasPedido || []).length
    ? `<div class="sub" style="font-size:11.5px;margin-top:3px;">📦 Consultó en Shopify: ${b.consultasPedido.map(p => `pedido ${escapeHtml(String(p.numero || '?'))} → ${p.verificado ? (p.seguimiento ? 'verificado, con seguimiento' : 'verificado, sin seguimiento') : 'no verificado (no se entregó ningún dato)'}`).join(' · ')}</div>` : '';
  return `<div style="margin-top:6px;">
    ${b.etapaEtiqueta ? `<span class="badge b-azul" title="Etapa comercial propuesta por el bot">📍 ${escapeHtml(b.etapaEtiqueta)}</span>` : ''}
    ${chips ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px;">${chips}</div>` : ''}${falta}${consulta}
  </div>`;
}
function botBorradorHtml(convId){
  const b = botBorradorActual;
  if(!b || b.conversacionId !== convId) return '';
  const conf = { alta: ['b-verde', 'Confianza alta'], media: ['b-ambar', 'Confianza media'], baja: ['b-rojo', 'Confianza baja'] }[b.confianza] || ['b-gris', b.confianza || ''];
  const productos = (b.productos || []).slice(0, 5).map(p => `<li>${escapeHtml(p.titulo)} — ${p.precio != null ? '$' + fmtNum(p.precio) : 'sin precio'} · stock: ${escapeHtml(String(p.stock))}${p.publicado ? '' : ' · <b>no publicado</b>'}</li>`).join('');
  return `
    <div class="chat-ia-sugerencia chat-bot-borrador ${b.escalar ? 'escala' : ''}">
      <div class="txt">
        <b>🤖 Bot nocturno — borrador, revisa antes de enviar</b>
        <div style="margin:4px 0 6px;display:flex;gap:6px;flex-wrap:wrap;"><span class="badge ${conf[0]}">${escapeHtml(conf[1])}</span>${b.escalar ? '<span class="badge b-rojo">👤 Requiere ejecutivo</span>' : ''}</div>
        <div style="white-space:pre-wrap;">${escapeHtml(b.texto)}</div>
        ${b.resumen ? `<div class="sub" style="margin-top:6px;font-size:11.5px;">📝 ${escapeHtml(b.resumen)}</div>` : ''}
        ${botSolicitudHtml(b)}
        ${b.motivo ? `<div class="sub" style="margin-top:4px;font-size:11.5px;color:var(--red);">⚠ ${escapeHtml(b.motivo)}</div>` : ''}
        ${productos ? `<details style="margin-top:6px;font-size:11.5px;"><summary>Productos que consultó en el catálogo</summary><ul style="margin:4px 0 0 16px;padding:0;">${productos}</ul></details>` : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
        <button class="btn-primary btn-compact" onclick="insertarBorradorBot(${convId})">Insertar</button>
        <button class="btn-ghost btn-compact" onclick="prepararRespuestaBot(${convId}, true)" title="Pedirle al bot una nueva versión">↻ Regenerar</button>
        <button class="btn-ghost btn-compact" onclick="descartarBorradorBot(${convId})">Descartar</button>
      </div>
    </div>`;
}
function actualizarEstadoBot(id, accion, textoFinal){
  fetch('/api/negocio?recurso=whatsapp-bot-estado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, accion, textoFinal }) }).catch(() => {});
}
async function prepararRespuestaBot(convId, forzar){
  const btn = $('btnBot' + convId);
  if(btn){ btn.disabled = true; btn.classList.add('pensando'); btn.title = 'Pensando…'; }
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-bot-generar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacionId: convId, forzar: !!forzar }) });
    const d = await res.json();
    if(!res.ok || d.error){ alert(d.error || 'No se pudo preparar la respuesta.'); return; }
    botBorradorActual = d.borrador;
    if(detalleBandejaActual && detalleBandejaActual.conversacion.id === convId) renderChatBandeja(detalleBandejaActual, {});
  }catch(err){ alert('Error: ' + err.message); }
  finally{ const b = $('btnBot' + convId); if(b){ b.disabled = false; b.classList.remove('pensando'); b.title = 'Preparar con bot: busca el producto en el catálogo (precio, stock, enlace) y redacta la respuesta'; } }
}
function insertarBorradorBot(convId){
  const b = botBorradorActual;
  if(!b || b.conversacionId !== convId) return;
  composerModoActual[convId] = 'responder';
  borradoresComposer[convId + ':responder'] = b.texto;
  botInsertado[convId] = { id: b.id };
  actualizarEstadoBot(b.id, 'insertado');
  botBorradorActual = null;
  if(detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
  const el = $('composerBandeja' + convId); if(el) el.focus();
}
function descartarBorradorBot(convId){
  const b = botBorradorActual;
  if(!b || b.conversacionId !== convId) return;
  actualizarEstadoBot(b.id, 'descartado');
  botBorradorActual = null;
  if(detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
}
// Al enviar lo que salió del bot, se guarda el texto final: sirve para medir cuántos borradores salen tal cual y cuántos editados.
function registrarEnvioBot(convId, textoFinal){
  const reg = botInsertado[convId];
  if(!reg) return;
  actualizarEstadoBot(reg.id, 'enviado', textoFinal);
  delete botInsertado[convId];
}
function descartarSugerenciaIA(){
  sugerenciaIaActual = null;
  if (detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
}

// ---------------- Bandeja: ficha contextual (derecha) ----------------
// Coincidencia con Bsale: SIEMPRE heurística por teléfono, nunca verificada
// a mano (ver buscarClienteBsalePorTelefono en api/negocio.js) -- se marca
// explícitamente "por confirmar", nunca como identidad confirmada.
function fichaBsaleHtml(clienteBsale){
  if (!clienteBsale) return '<div class="ficha-fila"><span>Bsale</span><b class="sub">Sin coincidencia</b></div>';
  return `<div class="ficha-fila"><span>Bsale</span><b><span class="badge b-ambar" title="Coincidencia automática por teléfono -- todavía sin confirmar a mano">🔍 ${escapeHtml(clienteBsale.nombre)} (por confirmar)</span></b></div>`;
}
// Cotizaciones del cliente y si ya están asociadas a una boleta/factura. Coincidencia por cliente de Bsale o por teléfono (no es un vínculo guardado).
const COTIZACION_ESTADO_LABEL = {
  sin_contactar: 'Sin contactar', cotizacion_enviada: 'Cotización enviada', cliente_respondio: 'Cliente respondió', contactado: 'Contactado',
  contactado_no_responde: 'Contactado, sin respuesta', contactado_segunda_vez: 'Contactado 2ª vez', mercado_publico: 'Mercado Público', perdida: 'Perdida', facturada: 'Facturada',
};
const fmtFechaDia = s => { const m = String(s || '').match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})/); return m ? m[3] + '/' + m[2] + '/' + m[1] : fmtFecha(s); }; // fecha de solo día: sin corrimiento por zona horaria
function fichaCotizacionesHtml(lista){
  const cab = '<div class="ficha-grupo"><h3>Cotizaciones y ventas</h3>';
  if (!lista || !lista.length) return cab + '<div class="ficha-fila"><span>Cotizaciones</span><b class="sub">Sin cotizaciones asociadas</b></div></div>';
  const fila = q => {
    const num = q.url ? `<a href="${escapeHtml(urlHttpSegura(q.url))}" target="_blank" rel="noopener">#${escapeHtml(q.numero || q.id)} ↗</a>` : `#${escapeHtml(q.numero || q.id)}`;
    const d = q.documentoAsociado;
    const doc = d
      ? `<span class="badge b-verde" title="Cotización asociada a una venta">✔ ${escapeHtml(d.tipo)} ${d.url ? `<a href="${escapeHtml(urlHttpSegura(d.url))}" target="_blank" rel="noopener">N° ${escapeHtml(d.numero)} ↗</a>` : 'N° ' + escapeHtml(d.numero)}${d.fecha ? ' · ' + escapeHtml(fmtFechaDia(d.fecha)) : ''}</span>`
      : '<span class="badge b-ambar" title="No hay una boleta/factura asociada a esta cotización">Sin venta asociada</span>';
    return `<div style="padding:6px 0;border-top:1px solid var(--line);">
      <div class="ficha-fila"><span>${num}</span><b>${fmtMoneda(q.monto)}</b></div>
      <div class="ficha-fila"><span>${q.fecha ? escapeHtml(fmtFechaDia(q.fecha)) : '—'}${q.vendedor ? ' · ' + escapeHtml(q.vendedor) : ''}</span><b><span class="badge b-gris">${escapeHtml(COTIZACION_ESTADO_LABEL[q.estado] || q.estado || '—')}</span></b></div>
      <div style="padding:2px 0;">${doc}</div>
    </div>`;
  };
  return cab + lista.map(fila).join('') + '<div class="sub" style="font-size:10px;margin-top:4px;">Coincidencia por cliente de Bsale o teléfono, no un vínculo confirmado.</div></div>';
}
function renderFichaBandeja(data){
  const c = data.conversacion, ct = data.contacto, ai = data.analisisIa;
  const resInfo = resultadoComercialInfo(c);

  let proximaAccionHtml;
  if (c.requiereSeguimiento) {
    proximaAccionHtml = `
      <div class="ficha-fila"><span>Acción pendiente</span><b style="text-align:left;max-width:200px;">${escapeHtml(c.seguimientoObservaciones || 'Hacer seguimiento')}</b></div>
      <div class="ficha-fila"><span>Fecha</span><b>${c.seguimientoEn ? fmtFecha(c.seguimientoEn) : '—'}</b></div>
      <div class="ficha-fila"><span>Estado</span><b><span class="badge ${SEGUIMIENTO_ESTADO_BADGE[c.seguimientoEstado] || 'b-gris'}">${escapeHtml(SEGUIMIENTO_ESTADO_LABEL[c.seguimientoEstado] || c.seguimientoEstado || 'Pendiente')}</span></b></div>`;
  } else if (resInfo.clave === 'en_seguimiento' && c.bsaleDocumentoNumero && !c.venta) {
    proximaAccionHtml = `<div class="ficha-fila"><span>Acción pendiente</span><b style="text-align:left;">Confirmar venta sugerida (Bsale)</b></div>`;
  } else {
    proximaAccionHtml = `<div class="ficha-fila"><span>Acción pendiente</span><b class="sub">Ninguna registrada</b></div>`;
  }

  $('panelFichaBandeja').innerHTML = `
    <div class="ficha-bandeja-head">
      <button class="wa-icono" title="Cerrar" aria-label="Cerrar info. del contacto" onclick="toggleFicha(false)">${WA_ICONO.cerrar}</button>
      <h2>Info. del contacto</h2>
    </div>
    <div class="ficha-bandeja-body">
      <div class="wa-perfil">
        <div class="avatar-grande">${WA_AVATAR}</div>
        <div class="nombre">${escapeHtml(ct?.nombre || fmtTelefonoLista(ct?.telefono) || 'Sin nombre')}</div>
        <div class="telefono">${enlaceWhatsappTelefono(ct?.telefono)}</div>
      </div>
      <div class="ficha-grupo">
        <h3>Cliente</h3>
        <div class="ficha-fila"><span>1ª conversación</span><b>${fmtFecha(ct?.primeraConversacionEn)}</b></div>
        <div class="ficha-fila"><span>Última conversación</span><b>${fmtFecha(ct?.ultimaConversacionEn)}</b></div>
        ${fichaBsaleHtml(data.clienteBsale)}
      </div>
      ${fichaCotizacionesHtml(data.cotizaciones)}
      <div class="ficha-grupo">
        <h3>Gestión</h3>
        <div class="ficha-fila"><span>Estado</span><b><select onchange="guardarCampoConvBandeja(${c.id}, 'estado', this.value)" style="font-size:12px;">${WHATSAPP_ESTADOS_ATENCION_EDITABLES.map(e => `<option value="${e}" ${e === c.estado ? 'selected' : ''}>${ESTADO_LABEL[e]}</option>`).join('')}</select></b></div>
        <div class="ficha-fila"><span>Responsable</span><b><select onchange="guardarCampoConvBandeja(${c.id}, 'responsableId', this.value)" style="font-size:12px;">${opcionesResponsable(c.responsableId, false)}</select></b></div>
        <div class="ficha-fila"><span>Prioridad</span><b><select disabled style="font-size:12px;" title="Todavía no es un campo propio del sistema -- no se guarda ninguna prioridad hoy, así que no se puede editar algo que no existe."><option>Normal</option></select></b></div>
      </div>
      <div class="ficha-grupo">
        <h3>Resumen IA</h3>
        ${ai ? `
          <div class="ficha-fila"><span>Resumen</span><b style="text-align:left;max-width:200px;">${escapeHtml(ai.resumen || 'Por confirmar')}</b></div>
          <div class="ficha-fila"><span>Intención</span><b>${ai.intencion ? escapeHtml(INTENCION_LABEL[ai.intencion] || ai.intencion) : 'Por confirmar'} <span class="sub" style="font-size:9.5px;">(${origenCampoLabel(c, 'intencion')})</span></b></div>
          <div class="ficha-fila"><span>Categoría</span><b>${ai.categoria ? escapeHtml(CATEGORIA_LABEL[ai.categoria] || ai.categoria) : 'Por confirmar'}</b></div>
          <div class="ficha-fila"><span>Producto/modelo</span><b>${productoDisplayHtml(c)} <span class="sub" style="font-size:9.5px;">(${origenCampoLabel(c, 'modelo')})</span></b></div>
          <div class="ficha-fila"><span>Prob. de compra</span><b>${probabilidadDisplayHtml(c)}</b></div>
        ` : `<p class="sub">Sin análisis todavía. <button class="btn-ghost btn-compact" onclick="analizarConversacionIA(${c.id})">🤖 Analizar con IA</button></p>`}
      </div>
      <div class="ficha-grupo">
        <h3>Próxima acción</h3>
        ${proximaAccionHtml}
        <button class="btn-ghost btn-compact" style="margin-top:8px;" onclick="programarSeguimientoBandeja(${c.id})">📅 Programar seguimiento</button>
      </div>
      <details class="ficha-colapsable">
        <summary>Compras y pedidos</summary>
        <div class="ficha-fila"><span>Resultado comercial</span><b><span class="badge ${resInfo.badge}">${resInfo.label}</span></b></div>
        ${c.shopifyProductoUrl ? `<div class="ficha-fila"><span>Shopify</span><b>${shopifyCellHtml(c)}</b></div>` : ''}
        <div class="ficha-fila"><span>Venta</span><b>${ventaCellHtml(c)}</b></div>
        ${!c.venta ? `<div class="ficha-fila"><span></span><b><button class="btn-ghost btn-compact" onclick="abrirAsociarVenta(${c.id}, ${Number(c.bsaleDocumentoMonto) || 0}, ${escapeHtml(JSON.stringify(String(c.bsaleDocumentoNumero || '')))})">${c.bsaleDocumentoNumero ? 'Confirmar esta venta' : 'Asociar venta'}</button></b></div>` : ''}
        ${c.motivoPerdida ? `<div class="ficha-fila"><span>Motivo de pérdida</span><b>${MOTIVO_PERDIDA_LABEL[c.motivoPerdida] || escapeHtml(c.motivoPerdida)} <span class="sub" style="font-size:9.5px;">(${origenCampoLabel(c, 'motivo_perdida')})</span></b></div>` : ''}
      </details>
      <div class="ficha-grupo">
        <h3>Etiquetas</h3>
        <div class="ficha-etiquetas">${(c.etiquetas || []).map(chipEtiquetaHtml).join('') || '<span class="sub">Sin etiquetas.</span>'}</div>
        <button class="btn-ghost btn-compact btn-etiquetar-wa" style="margin-top:8px;" onclick="abrirSelectorEtiquetasDesdeBoton(event, ${c.id})">${WA_ICONO.etiqueta} Editar etiquetas</button>
      </div>
      <details class="ficha-colapsable">
        <summary>Historial y auditoría</summary>
        <div style="padding:6px 0;">
          ${(data.auditoria || []).slice(0, 8).map(a => `<div class="ficha-fila"><span>${fmtFechaHora(a.fecha)}</span><b style="text-align:left;max-width:200px;">${escapeHtml(a.detalle)}</b></div>`).join('') || '<span class="sub">Sin registros.</span>'}
        </div>
      </details>
    </div>
  `;
}

// ---------------- Responsive: navegación lista/chat/ficha en pantallas chicas ----------------
// "Info. del contacto" (la ficha): en pantalla ancha es una tercera columna que se abre y se cierra (y se recuerda); en pantallas más angostas se abre encima, como en WhatsApp.
const FICHA_ANGOSTA = '(max-width:1280px)';
function fichaAbierta(){
  const f = $('panelFichaBandeja'), l = $('vistaBandejaConv');
  if (!f || !l) return false;
  return window.matchMedia(FICHA_ANGOSTA).matches ? f.classList.contains('abierta-movil') : l.classList.contains('ficha-abierta');
}
function toggleFicha(abrir){
  const f = $('panelFichaBandeja'), l = $('vistaBandejaConv');
  if (!f || !l) return;
  if (abrir === undefined) abrir = !fichaAbierta();
  if (window.matchMedia(FICHA_ANGOSTA).matches) {
    if (abrir) mostrarPanelMovil('ficha'); else cerrarFichaMovil();
  } else {
    l.classList.toggle('ficha-abierta', !!abrir);
    try { localStorage.setItem('wa_ficha_abierta', abrir ? '1' : '0'); } catch (e) { /* sin almacenamiento: no se recuerda */ }
  }
  const b = $('btnInfoWa'); if (b) b.classList.toggle('activo', !!abrir);
}
function mostrarPanelMovil(cual){
  if (cual === 'ficha') {
    $('panelFichaBandeja').classList.add('abierta-movil');
    const o = $('overlayFichaMovil'); if (o) o.classList.add('abierto');
    return;
  }
  cerrarFichaMovil();
  const lista = $('panelLista'), chat = $('panelChat');
  if (lista) lista.classList.toggle('activa', cual === 'lista');
  if (chat) chat.classList.toggle('activa', cual === 'chat');
}
function cerrarFichaMovil(){
  const f = $('panelFichaBandeja'); if (f) f.classList.remove('abierta-movil');
  const o = $('overlayFichaMovil'); if (o) o.classList.remove('abierto');
  const b = $('btnInfoWa'); if (b && window.matchMedia(FICHA_ANGOSTA).matches) b.classList.remove('activo');
}

// ---------------- Tabla de supervisión (columnas reducidas por defecto) ----------------
// Ordena solo las filas de la página actual (esta tabla pagina server-side
// y ordenar el dataset completo implicaría un cambio de API más grande) --
// mismo criterio de siempre, extendido a las columnas nuevas.
function flechaConv(campo){
  if (convState.orden === campo + '_asc') return ' ▲';
  if (convState.orden === campo + '_desc') return ' ▼';
  return '';
}
function ordenarConv(campo){
  convState.orden = convState.orden === campo + '_desc' ? campo + '_asc' : campo + '_desc';
  renderTheadConv();
  renderTablaConv(convState.ultimaData || []);
}
function toggleColumnasExtendidas(){
  convState.columnasExtendidas = !convState.columnasExtendidas;
  $('btnColumnasExtendidas').textContent = convState.columnasExtendidas ? '➖ Menos columnas' : '➕ Más columnas';
  renderTheadConv();
  renderTablaConv(convState.ultimaDataOrdenada || convState.ultimaData || []);
}
function renderTheadConv(){
  const ext = convState.columnasExtendidas;
  $('theadConv').innerHTML = `
    <th>Cliente</th>
    <th class="ordenable" onclick="ordenarConv('fecha')">Última interacción${flechaConv('fecha')}</th>
    <th class="ordenable" onclick="ordenarConv('estado')">Estado de atención${flechaConv('estado')}</th>
    <th class="ordenable" onclick="ordenarConv('responsable')">Responsable${flechaConv('responsable')}</th>
    <th>Próxima acción</th>
    <th>Alerta principal</th>
    ${ext ? `
      <th>Teléfono</th>
      <th>Último mensaje</th>
      <th class="ordenable" onclick="ordenarConv('intencion')">Intención${flechaConv('intencion')}</th>
      <th>Producto</th><th>Shopify</th>
      <th class="ordenable" onclick="ordenarConv('respuesta')">1ª respuesta${flechaConv('respuesta')}</th>
      <th class="ordenable" onclick="ordenarConv('probabilidad')">Prob. compra${flechaConv('probabilidad')}</th>
      <th class="ordenable" onclick="ordenarConv('resultado')">Resultado comercial${flechaConv('resultado')}</th>
      <th class="amount ordenable" onclick="ordenarConv('venta')">Venta${flechaConv('venta')}</th>
      <th>IA</th>
    ` : ''}
  `;
}
function renderTablaConv(lista){
  const colspan = convState.columnasExtendidas ? 17 : 6;
  if (!lista.length) { $('tablaConv').innerHTML = `<tr><td colspan="${colspan}" class="empty-note">No hay conversaciones que calcen con los filtros.</td></tr>`; return; }
  let ordenada = [...lista];
  const VALOR_ORDEN_CONV = {
    fecha: c => new Date(c.ultimoMensajeEn || c.fecha).getTime(),
    respuesta: c => c.primeraRespuestaSegundos ?? Infinity,
    estado: c => estadoAtencionInfo(c).label,
    intencion: c => (c.intencion ? (INTENCION_LABEL[c.intencion] || c.intencion) : ''),
    probabilidad: c => c.probabilidadCompra ?? -1,
    resultado: c => resultadoComercialInfo(c).label,
    venta: c => c.montoVenta || c.bsaleDocumentoMonto || 0,
    responsable: c => c.responsableNombre || c.vendedorDetectado || '',
  };
  const [, campo, dir] = convState.orden.match(/^(.+)_(asc|desc)$/) || [];
  if (campo && VALOR_ORDEN_CONV[campo]) {
    const valor = VALOR_ORDEN_CONV[campo];
    ordenada.sort((a, b) => {
      const av = valor(a), bv = valor(b);
      const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
      return dir === 'asc' ? cmp : -cmp;
    });
  }
  convState.ultimaDataOrdenada = ordenada; // orden realmente mostrado -- lo usa la navegación "Anterior/Siguiente" del modal de detalle

  $('tablaConv').innerHTML = ordenada.map(c => {
    const info = estadoAtencionInfo(c);
    const proxima = c.requiereSeguimiento ? `📅 ${c.seguimientoEn ? fmtFecha(c.seguimientoEn) : 'Seguimiento'}` : '<span class="sub">—</span>';
    return `
    <tr class="fila-clic" onclick="abrirConversacion(${c.id}, 'conversaciones')">
      <td>${escapeHtml(c.clienteNombre || 'Sin nombre')}${c.cantidadImagenes > 0 ? ' 📷' : ''}</td>
      <td>${fmtFechaHora(c.ultimoMensajeEn || c.fecha)}</td>
      <td><span class="badge ${info.badge}">${info.label}</span></td>
      <td>${responsableCellHtml(c)}</td>
      <td>${proxima}</td>
      <td>${alertaPrincipalHtml(c)}</td>
      ${convState.columnasExtendidas ? `
        <td>${escapeHtml(c.clienteTelefono || '—')}</td>
        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(c.ultimoMensaje || '—')}</td>
        <td>${c.intencion ? escapeHtml(INTENCION_LABEL[c.intencion] || c.intencion) : '—'}</td>
        <td>${productoDisplayHtml(c)}</td>
        <td>${shopifyCellHtml(c)}</td>
        <td>${c.primeraRespuestaSegundos != null ? fmtDuracion(c.primeraRespuestaSegundos) : (c.cantidadMensajes > 0 ? '<span class="badge b-rojo">Sin respuesta</span>' : '—')}</td>
        <td>${probabilidadDisplayHtml(c)}</td>
        <td>${(() => { const r = resultadoComercialInfo(c); return `<span class="badge ${r.badge}">${r.label}</span>`; })()}</td>
        <td class="amount">${ventaCellHtml(c)}</td>
        <td>${c.analisisDesactualizado ? `<button class="btn-ghost btn-compact" title="Nunca analizada, o llegaron mensajes nuevos después del último análisis" onclick="event.stopPropagation(); analizarDesdeListado(${c.id}, this)">🤖 Analizar</button>` : ''}</td>
      ` : ''}
    </tr>
  `;}).join('');
}
// Analizar con IA una conversación directo desde el listado (sin tener que
// abrirla) -- botón solo visible si analisisDesactualizado (ver
// mapearConversacionWhatsapp). event.stopPropagation() en el onclick evita
// que dispare también el click de la fila (que abre el detalle).
async function analizarDesdeListado(conversacionId, btn){
  btn.disabled = true; btn.textContent = 'Analizando…';
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-analizar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversacionId }),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo analizar la conversación.'); btn.disabled = false; btn.textContent = '🤖 Analizar'; return; }
    cargarConversaciones();
  }catch(err){
    alert('Error: ' + err.message);
    btn.disabled = false; btn.textContent = '🤖 Analizar';
  }
}
function renderPaginacionConv(){
  $('paginacionConv').innerHTML = `
    <span>${fmtNum(convState.total)} conversación(es) — página ${convState.page} de ${convState.totalPaginas}</span>
    <span>
      <button class="btn-ghost btn-compact" ${convState.page <= 1 ? 'disabled' : ''} onclick="irPaginaConv(${convState.page - 1})">← Anterior</button>
      <button class="btn-ghost btn-compact" ${convState.page >= convState.totalPaginas ? 'disabled' : ''} onclick="irPaginaConv(${convState.page + 1})">Siguiente →</button>
    </span>
  `;
}

// ---- Detalle de conversación (modal, punto 11/12/13) ----
let conversacionAbiertaId = null;
// Lista para los botones "← Anterior"/"Siguiente →" del modal -- solo
// tiene sentido cuando se abre desde la tabla de Conversaciones (mismo
// orden que se ve ahí, filtros y ordenamiento incluidos); si se abre
// desde Seguimientos o el historial de un Cliente, queda null y los
// botones se ocultan (no hay una "lista" clara de la cual sea obvio
// cuál es la anterior/siguiente en esos contextos).
let listaNavegacionConv = null;

async function abrirConversacion(id, origenLista){
  conversacionAbiertaId = id;
  listaNavegacionConv = origenLista === 'conversaciones' ? (convState.ultimaDataOrdenada || null) : null;
  $('modalConvTitulo').textContent = 'Conversación #' + id;
  $('modalConvBody').innerHTML = '<p class="empty-note">Cargando…</p>';
  $('modalConversacion').classList.add('abierto');
  actualizarBotonesNavegacionConv();
  await refrescarConversacionAbierta(id);
}
function actualizarBotonesNavegacionConv(){
  const btnAnt = $('btnConvAnterior'), btnSig = $('btnConvSiguiente');
  if (!listaNavegacionConv || !listaNavegacionConv.length) {
    btnAnt.style.display = 'none'; btnSig.style.display = 'none';
    return;
  }
  btnAnt.style.display = ''; btnSig.style.display = '';
  const idx = listaNavegacionConv.findIndex(c => c.id === conversacionAbiertaId);
  btnAnt.disabled = idx <= 0;
  btnSig.disabled = idx === -1 || idx >= listaNavegacionConv.length - 1;
}
function irConversacionAdyacente(delta){
  if (!listaNavegacionConv) return;
  const idx = listaNavegacionConv.findIndex(c => c.id === conversacionAbiertaId);
  const nuevoIdx = idx + delta;
  if (idx === -1 || nuevoIdx < 0 || nuevoIdx >= listaNavegacionConv.length) return;
  abrirConversacion(listaNavegacionConv[nuevoIdx].id, 'conversaciones');
}
// Vuelve a pedir el detalle y repinta el contenido, SIN pasar por el
// estado de "Cargando…" ni tocar la clase "abierto" -- eso es lo que
// causaba el parpadeo/minimizado al enviar un mensaje: abrirConversacion
// reseteaba el modal entero aunque ya estuviera abierto y mostrando algo.
async function refrescarConversacionAbierta(id){
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-conversacion-detalle&id=' + id);
    const data = await res.json();
    if (!res.ok || data.error) { $('modalConvBody').innerHTML = `<p class="empty-note">${escapeHtml(data.error || 'No se pudo cargar.')}</p>`; return; }
    renderDetalleConversacion(data);
  }catch(err){
    $('modalConvBody').innerHTML = `<p class="empty-note">Error: ${escapeHtml(err.message)}</p>`;
  }
}
function cerrarModalConversacion(){ $('modalConversacion').classList.remove('abierto'); }

function abrirImagenAmpliada(src){
  $('lightboxImagenImg').src = src;
  $('lightboxImagen').classList.add('abierto');
}
function cerrarImagenAmpliada(){
  $('lightboxImagen').classList.remove('abierto');
  $('lightboxImagenImg').src = '';
}
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') cerrarImagenAmpliada(); });

// ---------------- Menú de cada mensaje (Responder / Reaccionar / Descargar / Reenviar) ----------------
// La flecha aparece al pasar el mouse sobre la burbuja (como en WhatsApp). Responder cita el mensaje al enviar, Reaccionar pone un emoji en un mensaje del
// cliente, Descargar baja el archivo original y Reenviar lo manda a otro chat. Todo lo que manda algo a WhatsApp solo vale con la ventana de 24 h abierta.
const EMOJIS_REACCION = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const respondiendoA = {}; // {[conversacionId]: {id, direccion, texto}} -- el mensaje que se está citando en el compositor
const mensajeBandeja = id => ((detalleBandejaActual && detalleBandejaActual.mensajes) || []).find(x => x.id === id) || null;
function textoCitaMensaje(m){
  const t = String(m.texto || '').replace(/\s+/g, ' ').trim();
  const et = { imagen: '📷 Foto', audio: '🎤 Audio', video: '🎥 Video', documento: '📄 Documento' }[m.tipo];
  return (t ? (et ? et + ' · ' + t : t) : (et || '[mensaje]')).slice(0, 140);
}
function abrirMenuMensaje(ev, id){
  ev.stopPropagation(); ev.preventDefault();
  const m = mensajeBandeja(id);
  if (!m || !detalleBandejaActual) return;
  const ventana = !!detalleBandejaActual.ventanaAbierta, conId = !!m.conIdWhatsapp;
  const botones = [];
  if (ventana && conId) botones.push(`<button onclick="responderAMensaje(${id})">${WA_ICONO.responder}<span>Responder</span></button>`);
  if (ventana && conId && m.direccion === 'in') botones.push(`<button onclick="abrirReaccionesMensaje(${id})">${WA_ICONO.reaccion}<span>Reaccionar</span><span class="flecha">›</span></button>`);
  if (m.mediaUrl) {
    // Descargar información está restringido al administrador (ver restriccion-usuario.js): el perfil "usuario" ve la opción desactivada
    botones.push(rolActual === 'usuario'
      ? `<button class="btn-exportar" disabled title="Tu perfil no tiene permiso para descargar información.">${WA_ICONO.descargar}<span>Descargar</span></button>`
      : `<button class="btn-exportar" onclick="descargarMensaje(${id})">${WA_ICONO.descargar}<span>Descargar</span></button>`);
  }
  const reenviable = m.tipo === 'texto' ? !!String(m.texto || '').trim() : (!!m.mediaUrl && ['imagen', 'audio', 'video', 'documento'].includes(m.tipo));
  if (reenviable) botones.push(`<button onclick="abrirReenviar(${id})">${WA_ICONO.reenviar}<span>Reenviar</span></button>`);
  // Eliminar: solo mensajes enviados por nosotros. El servidor decide quién puede (administrador: cualquiera; los demás: solo los suyos).
  if (m.direccion === 'out') botones.push(`<button class="opcion-eliminar" onclick="eliminarMensaje(${id})">${WA_ICONO.eliminar}<span>Eliminar</span></button>`);
  if (!botones.length) return;
  const r = ev.currentTarget.getBoundingClientRect();
  mostrarMenuFlotante(r.left, r.bottom + 4, botones.join(''));
}
function responderAMensaje(id){
  cerrarMenuFlotante();
  const m = mensajeBandeja(id);
  if (!m || !detalleBandejaActual) return;
  const cid = detalleBandejaActual.conversacion.id;
  composerModoActual[cid] = 'responder';
  respondiendoA[cid] = { id, direccion: m.direccion === 'out' ? 'out' : 'in', texto: textoCitaMensaje(m) };
  renderChatBandeja(detalleBandejaActual, {});
  const el = $('composerBandeja' + cid); if (el) el.focus();
}
function cancelarRespuesta(cid){
  delete respondiendoA[cid];
  if (detalleBandejaActual && detalleBandejaActual.conversacion.id === cid) renderChatBandeja(detalleBandejaActual, {});
}
function barraRespuestaHtml(cid, modo){
  const r = respondiendoA[cid];
  if (!r || modo === 'nota') return '';
  return `<div class="barra-respuesta"><div class="cuerpo de-${r.direccion}"><span class="quien">${r.direccion === 'out' ? 'Tú' : 'Cliente'}</span>${escapeHtml(r.texto)}</div><button class="wa-icono" onclick="cancelarRespuesta(${cid})" title="Cancelar la respuesta" aria-label="Cancelar la respuesta">${WA_ICONO.cerrar}</button></div>`;
}
function abrirReaccionesMensaje(id){
  const m = mensajeBandeja(id);
  if (!m) return;
  mostrarMenuFlotante(menuFlotantePos.x, menuFlotantePos.y, `<div class="menu-reacciones">${EMOJIS_REACCION.map(e => `<button class="${e === m.reaccionEquipo ? 'activa' : ''}" onclick="reaccionarMensaje(${id}, '${e}')" aria-label="Reaccionar con ${e}">${e}</button>`).join('')}</div>${m.reaccionEquipo ? `<button onclick="reaccionarMensaje(${id}, '')"><span>Quitar mi reacción</span></button>` : ''}`);
}
async function reaccionarMensaje(id, emoji){
  cerrarMenuFlotante();
  const m = mensajeBandeja(id);
  if (!m || !detalleBandejaActual) return;
  if (emoji && emoji === m.reaccionEquipo) emoji = ''; // tocar la misma reacción otra vez la quita, como en WhatsApp
  const antes = m.reaccionEquipo;
  m.reaccionEquipo = emoji || null; renderChatBandeja(detalleBandejaActual, {});
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-mensaje-accion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'reaccionar', mensajeId: id, emoji }) });
    const d = await res.json();
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo enviar la reacción.');
  }catch(err){
    m.reaccionEquipo = antes; if (detalleBandejaActual) renderChatBandeja(detalleBandejaActual, {});
    alert(err.message);
  }
}
async function eliminarMensaje(id){
  cerrarMenuFlotante();
  const m = mensajeBandeja(id);
  if (!m || !detalleBandejaActual) return;
  if (!confirm('¿Eliminar este mensaje del chat del ERP?\n\nOJO: el cliente lo seguirá viendo en su WhatsApp. WhatsApp no permite borrar un mensaje ya enviado desde el sistema; solo se oculta aquí y queda registrado en el historial.')) return;
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-mensaje-accion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'eliminar', mensajeId: id }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo eliminar el mensaje.');
    detalleBandejaActual.mensajes = detalleBandejaActual.mensajes.filter(x => x.id !== id);
    renderChatBandeja(detalleBandejaActual, {});
  }catch(err){ alert(err.message); }
}
async function descargarMensaje(id){
  cerrarMenuFlotante();
  const m = mensajeBandeja(id);
  if (!m || !m.mediaUrl) return;
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-media&descargar=1&ref=' + encodeURIComponent(m.mediaUrl) + '&tipo=' + encodeURIComponent(m.tipo) + '&mensajeId=' + id);
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'No se pudo descargar el archivo.'); }
    const blob = await res.blob();
    const nombre = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'archivo';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nombre;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }catch(err){ alert(err.message); }
}
// Reenviar: ventana para elegir el chat de destino (busca por nombre o teléfono entre las conversaciones)
let reenvioMensajeId = null, reenvioTimer = null, reenvioBusqueda = 0;
function abrirReenviar(id){
  cerrarMenuFlotante();
  const m = mensajeBandeja(id);
  if (!m) return;
  reenvioMensajeId = id;
  cerrarReenviar();
  const el = document.createElement('div');
  el.id = 'modalReenviar';
  el.innerHTML = `<div class="caja" role="dialog" aria-label="Reenviar mensaje a">
    <div class="cab"><span>Reenviar mensaje a</span><button onclick="cerrarReenviar()" aria-label="Cerrar">×</button></div>
    <div class="previa">${escapeHtml(textoCitaMensaje(m))}</div>
    <input id="reenvioBuscar" type="search" placeholder="Buscar un chat por nombre o teléfono" autocomplete="off" oninput="buscarDestinosReenvio(this.value)">
    <div class="lista" id="reenvioLista"><div class="vacio">Cargando chats…</div></div>
  </div>`;
  el.addEventListener('mousedown', e => { if (e.target === el) cerrarReenviar(); });
  document.body.appendChild(el);
  $('reenvioBuscar').focus();
  buscarDestinosReenvio('');
}
function cerrarReenviar(){ const el = document.getElementById('modalReenviar'); if (el) el.remove(); clearTimeout(reenvioTimer); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarReenviar(); });
function buscarDestinosReenvio(q){
  clearTimeout(reenvioTimer);
  reenvioTimer = setTimeout(async () => {
    const mi = ++reenvioBusqueda;
    const caja = $('reenvioLista');
    if (!caja) return;
    try{
      const params = new URLSearchParams({ page: 1, pageSize: 25, q: String(q || '').trim(), bandeja: '1' });
      const res = await fetch('/api/negocio?recurso=whatsapp-conversaciones&' + params.toString());
      const d = await res.json();
      if (mi !== reenvioBusqueda || !$('reenvioLista')) return; // llegó tarde: ya se escribió otra búsqueda
      if (!res.ok || d.error) { caja.innerHTML = `<div class="vacio">${escapeHtml(d.error || 'No se pudieron cargar los chats.')}</div>`; return; }
      const lista = d.conversaciones || [];
      caja.innerHTML = lista.length ? lista.map(c => {
        const nombre = c.clienteNombre || fmtTelefonoLista(c.clienteTelefono) || 'Sin nombre';
        return `<button class="destino" onclick="reenviarMensaje(${c.id})"><div class="avatar-chip">${WA_AVATAR}</div><div><span class="nom">${escapeHtml(nombre)}</span><span class="sub">${escapeHtml(c.clienteNombre ? fmtTelefonoLista(c.clienteTelefono) : '')}${c.id === conversacionSeleccionadaId ? ' · este mismo chat' : ''}</span></div></button>`;
      }).join('') : '<div class="vacio">No hay chats que calcen con la búsqueda.</div>';
    }catch(err){ if (mi === reenvioBusqueda && $('reenvioLista')) $('reenvioLista').innerHTML = `<div class="vacio">Error: ${escapeHtml(err.message)}</div>`; }
  }, q ? 300 : 0);
}
async function reenviarMensaje(destinoId){
  if (!reenvioMensajeId) return;
  const caja = $('reenvioLista');
  if (caja) caja.innerHTML = '<div class="vacio">Reenviando…</div>';
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-mensaje-accion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'reenviar', mensajeId: reenvioMensajeId, conversacionDestinoId: destinoId }) });
    const d = await res.json();
    if (!res.ok || d.error) throw new Error(d.error || 'No se pudo reenviar el mensaje.');
    cerrarReenviar();
    cargarConversaciones();
    if (destinoId === conversacionSeleccionadaId) cargarDetalleBandeja(destinoId, { forzarScroll: true });
  }catch(err){
    cerrarReenviar();
    alert(err.message);
  }
}

function burbujaMensaje(m, cola, conMenu){
  const clase = m.direccion === 'in' ? 'in' : 'out';
  let contenido;
  if (m.tipo === 'texto') {
    contenido = escapeHtml(m.texto || '');
  } else if (m.tipo === 'imagen' && m.mediaUrl) {
    const src = '/api/negocio?recurso=whatsapp-media&ref=' + encodeURIComponent(m.mediaUrl);
    contenido = `<img src="${src}" loading="lazy" alt="Imagen" style="max-width:300px;width:100%;max-height:300px;border-radius:6px;display:block;object-fit:cover;cursor:zoom-in;" onclick="event.stopPropagation(); abrirImagenAmpliada('${src.replace(/'/g, "\\'")}')" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'tipo-media',textContent:'📎 [imagen no disponible]'}))">`
      // Pie de foto: el texto que se escribió junto con la imagen (nuestro o del cliente)
      + (m.texto ? `<span class="pie-imagen">${escapeHtml(m.texto)}</span>` : '');
  } else {
    contenido = `<span class="tipo-media">📎 [${escapeHtml(m.tipo)}]${m.texto ? ' — ' + escapeHtml(m.texto) : ''}</span>`;
  }
  // Los mensajes que enviamos muestran el tick según el estado que informa WhatsApp (enviado / entregado / leído / falló)
  const tick = clase === 'out' ? tickMensajeHtml(m.estado) : '';
  const cita = m.respuestaA ? `<span class="cita de-${m.respuestaA.direccion}"><span class="quien">${m.respuestaA.direccion === 'out' ? 'Tú' : 'Cliente'}</span>${escapeHtml(m.respuestaA.texto)}</span>` : '';
  const reaccion = [m.reaccionCliente, m.reaccionEquipo].filter(Boolean);
  const reaccionHtml = reaccion.length ? `<span class="reacciones" title="${[m.reaccionCliente ? 'El cliente reaccionó ' + m.reaccionCliente : '', m.reaccionEquipo ? 'Reaccionaste ' + m.reaccionEquipo : ''].filter(Boolean).join(' · ')}">${reaccion.join('')}</span>` : '';
  const menu = conMenu && m.id ? `<button class="btn-msg-menu" onclick="abrirMenuMensaje(event, ${m.id})" title="Opciones del mensaje" aria-label="Opciones del mensaje">${WA_ICONO.chevron}</button>` : '';
  return `<div class="burbuja ${clase}${cola === true ? ' cola' : ''}${reaccion.length ? ' con-reaccion' : ''}">${menu}${cita}${contenido}<span class="hora">${fmtHora(m.marcaTiempo)}${tick}</span>${reaccionHtml}</div>`;
}

function bsaleMatchHtml(clienteBsale){
  if (!clienteBsale) return '<div class="ficha-fila"><span>Cliente Bsale</span><b class="sub">No identificado</b></div>';
  return `<div class="ficha-fila"><span>Cliente Bsale</span><b><span class="badge b-verde">✓ ${escapeHtml(clienteBsale.nombre)}</span>${clienteBsale.rut ? ' <span class="sub">' + escapeHtml(clienteBsale.rut) + '</span>' : ''}</b></div>`;
}

function renderDetalleConversacion(data){
  const c = data.conversacion, ct = data.contacto, ai = data.analisisIa;
  $('modalConvTitulo').innerHTML = `Conversación con ${escapeHtml(ct?.nombre || 'Sin nombre')} <span class="badge b-gris">#${c.id}</span>`;

  const hilo = hiloCombinadoHtml(data.mensajes, []);

  const etiquetasHtml = (data.etiquetas || []).map(e => `<span class="etiqueta-chip">${escapeHtml(e)}</span>`).join('') || '<span class="sub">Sin etiquetas</span>';

  const botonAnalizar = `<button class="btn-ghost btn-compact" id="btnAnalizarIA" onclick="analizarConversacionIA(${c.id})">${ai ? '🔄 Volver a analizar' : '🤖 Analizar con IA'}</button>`;
  const analisisHtml = ai ? `
    <div class="ficha-grupo">
      <h3 style="display:flex;justify-content:space-between;align-items:center;">Análisis IA ${botonAnalizar}</h3>
      <div class="ficha-fila"><span>Resumen</span><b style="text-align:left;max-width:220px;">${escapeHtml(ai.resumen || '—')}</b></div>
      <div class="ficha-fila"><span>Categoría</span><b>${escapeHtml(CATEGORIA_LABEL[ai.categoria] || ai.categoria || '—')}</b></div>
      <div class="ficha-fila"><span>Problema del cliente</span><b style="text-align:left;max-width:220px;">${escapeHtml(ai.problemaCliente || '—')}</b></div>
      ${ai.especificaciones ? `<div class="ficha-fila"><span>Especificaciones</span><b style="text-align:left;max-width:220px;">${escapeHtml(ai.especificaciones)}</b></div>` : ''}
      <div class="ficha-fila"><span>Sentimiento</span><b>${escapeHtml(ai.sentimiento || '—')}</b></div>
      <div class="ficha-fila"><span>Calidad de atención</span><b>${ai.calidadAtencionScore != null ? ai.calidadAtencionScore + '/100' : '—'}</b></div>
      <div class="ficha-fila"><span>¿IA sugiere seguimiento?</span><b>${ai.requiereSeguimiento ? 'Sí' : 'No'}</b></div>
      <div class="ficha-fila"><span>Observaciones IA</span><b style="text-align:left;max-width:220px;">${escapeHtml(ai.observaciones || '—')}</b></div>
    </div>
  ` : `<div class="ficha-grupo"><h3 style="display:flex;justify-content:space-between;align-items:center;">Análisis IA ${botonAnalizar}</h3><p class="sub">Sin análisis todavía.</p></div>`;

  // Origen REAL según Shopify (customerJourneySummary del pedido) -- cómo
  // llegó el cliente al sitio ANTES de comprar (Google Ads, orgánico,
  // directo, etc.), distinto de "Fuente de ingreso" (que es sobre el clic
  // en WhatsApp). Solo existe cuando la venta se vinculó a un pedido de
  // Shopify con tracking disponible.
  const origenRealHtml = (c.shopifyJourneyFuente || c.shopifyJourneyMedio || c.shopifyJourneyCampana)
    ? `<div class="ficha-fila"><span>Origen real (Shopify)</span><b>${[c.shopifyJourneyFuente, c.shopifyJourneyMedio, c.shopifyJourneyCampana].filter(Boolean).map(escapeHtml).join(' / ')}</b></div>`
    : '';

  let ventaHtml;
  if (c.venta) {
    ventaHtml = `<div class="ficha-fila"><span>Venta</span><b>${fmtMoneda(c.montoVenta)}${c.pedidoAsociado ? ' — Pedido ' + escapeHtml(c.pedidoAsociado) : ''}</b></div>${origenRealHtml}`;
  } else if (c.bsaleDocumentoNumero) {
    // Sugerencia automática (por teléfono, ver buscarVentaBsalePorTelefono)
    // -- todavía no es una venta confirmada, solo una pista para revisar.
    ventaHtml = `
      <div class="ficha-fila"><span>Venta</span><b>
        <span class="sub">🧾 Sugerido: ${fmtMoneda(c.bsaleDocumentoMonto)} — ${escapeHtml(c.bsaleDocumentoTipo || 'Documento')} ${escapeHtml(c.bsaleDocumentoNumero)}${c.bsaleDocumentoUrl ? ` <a href="${escapeHtml(urlHttpSegura(c.bsaleDocumentoUrl))}" target="_blank" rel="noopener">(ver)</a>` : ''}</span>
      </b></div>
      <div class="ficha-fila"><span></span><b>
        <button class="btn-ghost btn-compact" onclick="abrirAsociarVenta(${c.id}, ${Number(c.bsaleDocumentoMonto) || 0}, ${escapeHtml(JSON.stringify(String(c.bsaleDocumentoNumero)))})">Confirmar esta venta</button>
      </b></div>${origenRealHtml}`;
  } else {
    ventaHtml = `<div class="ficha-fila"><span>Venta</span><b><button class="btn-ghost btn-compact" onclick="abrirAsociarVenta(${c.id})">Asociar venta</button></b></div>`;
  }

  // Responder desde el ERP: solo texto libre, y solo dentro de la ventana
  // de 24h desde el último mensaje del cliente (WhatsApp exige plantillas
  // pre-aprobadas fuera de eso, no implementado todavía). ventanaAbierta
  // la calcula el servidor (fuente de verdad real), no este JS.
  const composerHtml = data.ventanaAbierta
    ? `<div class="composer-hilo">
         <textarea id="composerTexto${c.id}" rows="1" placeholder="Escribe una respuesta… (con / usas una respuesta rápida)" oninput="revisarMenuRapidas(this); autoAltoComposer(this)" onkeydown="if(teclaRapidas(event,this)) return; if(event.key==='Enter' && !event.shiftKey){event.preventDefault(); enviarMensajeWhatsapp(${c.id});}"></textarea>
         <button class="btn-primary btn-compact btn-enviar" id="btnEnviarMensaje" onclick="enviarMensajeWhatsapp(${c.id})">Enviar</button>
       </div>`
    : `<div class="composer-cerrado">🔒 Pasaron más de 24h desde el último mensaje del cliente — WhatsApp ya no permite texto libre acá (se necesita una plantilla pre-aprobada, no disponible todavía).</div>`;

  $('modalConvBody').innerHTML = `
    <div class="detalle-conv">
      <div class="columna-hilo">
        <div class="panel-hilo" id="panelHilo">${hilo}</div>
        ${composerHtml}
      </div>
      <div class="panel-ficha">
        <div class="ficha-grupo">
          <h3>Cliente</h3>
          <div class="ficha-fila"><span>Nombre</span><b>${escapeHtml(ct?.nombre || 'Sin nombre')}</b></div>
          <div class="ficha-fila"><span>Teléfono</span><b>${enlaceWhatsappTelefono(ct?.telefono)}</b></div>
          <div class="ficha-fila"><span>Primera conversación</span><b>${fmtFecha(ct?.primeraConversacionEn)}</b></div>
          <div class="ficha-fila"><span>Última conversación</span><b>${fmtFecha(ct?.ultimaConversacionEn)}</b></div>
          <div class="ficha-fila"><span>Total conversaciones</span><b>${fmtNum(ct?.totalConversaciones)}</b></div>
          ${bsaleMatchHtml(data.clienteBsale)}
        </div>
        <div class="ficha-grupo">
          <h3>Conversación actual</h3>
          <div class="ficha-fila"><span>Fecha inicio</span><b>${fmtFechaHora(c.fecha)}</b></div>
          <div class="ficha-fila"><span>Origen</span><b>${(() => { const f = fuenteInfo(c); const contenido = `${f.icono} ${escapeHtml(f.texto)}${c.fuenteUrl ? ` <a href="${escapeHtml(urlHttpSegura(c.fuenteUrl))}" target="_blank" rel="noopener">(ver)</a>` : ''}`; const conRef = contenido + (c.fuenteRef ? ` · <span title="Número de referencia de esta conversación (viene de un anuncio o publicación de Meta). Se puede buscar en el buscador de la bandeja.">ref <b>${escapeHtml(c.fuenteRef)}</b></span>` : ''); return f.esSub ? `<span class="sub">${conRef}</span>` : conRef; })()}</b></div>
          <div class="ficha-fila"><span>Cantidad de mensajes</span><b>${fmtNum(c.cantidadMensajes)}</b></div>
          <div class="ficha-fila"><span>1ª respuesta</span><b>${c.primeraRespuestaSegundos != null ? fmtDuracion(c.primeraRespuestaSegundos) : 'Sin respuesta'}</b></div>
          <div class="ficha-fila"><span>Estado</span><b><select id="editEstado" onchange="guardarCampoConv(${c.id}, 'estado', this.value)">${WHATSAPP_ESTADOS.map(e => `<option value="${e}" ${e===c.estado?'selected':''}>${ESTADO_LABEL[e]}</option>`).join('')}</select></b></div>
          <div class="ficha-fila"><span>Responsable</span><b><select id="editResponsable" onchange="guardarCampoConv(${c.id}, 'responsableId', this.value)">${opcionesResponsable(c.responsableId, false)}</select></b></div>
          ${c.vendedorDetectado ? `<div class="ficha-fila"><span>Vendedor detectado (IA)</span><b>${escapeHtml(c.vendedorDetectado)}${!c.responsableId ? ' <span class="sub">(sin cuenta todavía)</span>' : ''}</b></div>` : ''}
        </div>
        <div class="ficha-grupo">
          <h3>Comercial</h3>
          <div class="ficha-fila"><span>Intención</span><b>${c.intencion ? escapeHtml(INTENCION_LABEL[c.intencion]||c.intencion) : '—'}</b></div>
          <div class="ficha-fila"><span>Producto / marca / modelo</span><b>${productoDisplayHtml(c)}</b></div>
          ${c.shopifyProductoUrl ? `<div class="ficha-fila"><span>Shopify</span><b>${shopifyCellHtml(c)}</b></div>` : ''}
          <div class="ficha-fila"><span>Probabilidad de compra</span><b>${semaforoHtml(c.probabilidadCompra)}</b></div>
          <div class="ficha-fila"><span>Resultado</span><b><select id="editResultado" onchange="guardarCampoConv(${c.id}, 'resultado', this.value)"><option value="">—</option>${WHATSAPP_RESULTADOS.map(r => `<option value="${r}" ${r===c.resultado?'selected':''}>${RESULTADO_LABEL[r]}</option>`).join('')}</select></b></div>
          ${c.motivoPerdida ? `<div class="ficha-fila"><span>Motivo de pérdida</span><b>${MOTIVO_PERDIDA_LABEL[c.motivoPerdida] || escapeHtml(c.motivoPerdida)}</b></div>` : ''}
          ${ventaHtml}
        </div>
        <div class="ficha-grupo">
          <h3>Seguimiento</h3>
          <div class="ficha-fila"><span>Requiere seguimiento</span><b>${c.requiereSeguimiento ? 'Sí' : 'No'}</b></div>
        </div>
        ${analisisHtml}
        <div class="ficha-grupo">
          <h3>Etiquetas</h3>
          <div>${etiquetasHtml}</div>
        </div>
        ${data.auditoria && data.auditoria.length ? `
        <div class="ficha-grupo">
          <h3>Auditoría</h3>
          ${data.auditoria.slice(0,8).map(a => `<div class="ficha-fila"><span>${fmtFechaHora(a.fecha)}</span><b style="text-align:left;max-width:220px;">${escapeHtml(a.detalle)}</b></div>`).join('')}
        </div>` : ''}
      </div>
    </div>
  `;
  const panelHilo = $('panelHilo');
  if (panelHilo) panelHilo.scrollTop = panelHilo.scrollHeight;
}
async function guardarCampoConv(id, campo, valor){
  try{
    const body = { id };
    body[campo] = valor;
    const res = await fetch('/api/negocio?recurso=whatsapp-conversaciones', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo guardar el cambio.'); return; }
    cargarConversaciones();
  }catch(err){ alert('Error: ' + err.message); }
}
async function enviarMensajeWhatsapp(conversacionId){
  const textarea = $('composerTexto' + conversacionId);
  const btn = $('btnEnviarMensaje');
  const texto = textarea.value.trim();
  if (!texto) return;
  textarea.disabled = true;
  if (btn) btn.disabled = true;
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-enviar-mensaje', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversacionId, texto }),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo enviar el mensaje.'); return; }
    await refrescarConversacionAbierta(conversacionId); // recarga el hilo con el mensaje ya enviado, sin parpadeo
    cargarConversaciones();
  }catch(err){ alert('Error: ' + err.message); }
  finally{
    // El textarea puede ya no existir si abrirConversacion recargó el modal.
    const t = $('composerTexto' + conversacionId);
    if (t) t.disabled = false;
    const b = $('btnEnviarMensaje');
    if (b) b.disabled = false;
  }
}
function abrirAsociarVenta(conversacionId, montoSugerido, pedidoSugerido){
  const monto = prompt('Monto de la venta (CLP):', montoSugerido != null ? String(montoSugerido) : '');
  if (!monto || isNaN(Number(monto))) return;
  const pedido = prompt('Número de pedido asociado (opcional):', pedidoSugerido || '') || null;
  (async () => {
    try{
      const res = await fetch('/api/negocio?recurso=whatsapp-venta', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversacionId, monto: Number(monto), pedidoExterno: pedido }),
      });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo asociar la venta.'); return; }
      abrirConversacion(conversacionId);
      cargarConversaciones();
    }catch(err){ alert('Error: ' + err.message); }
  })();
}

async function analizarConversacionIA(conversacionId){
  const btn = $('btnAnalizarIA');
  if (btn){ btn.disabled = true; btn.textContent = 'Analizando…'; }
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-analizar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversacionId }),
    });
    const data = await res.json();
    if (!res.ok || data.error) { alert(data.error || 'No se pudo analizar la conversación.'); if (btn){ btn.disabled = false; btn.textContent = '🤖 Analizar con IA'; } return; }
    abrirConversacion(conversacionId);
    cargarConversaciones();
  }catch(err){
    alert('Error: ' + err.message);
    if (btn){ btn.disabled = false; btn.textContent = '🤖 Analizar con IA'; }
  }
}

// ================= CLIENTES =================
// orden/ordenAsc viajan al backend (la tabla pagina server-side, así que
// no alcanza con reordenar solo las filas ya traídas) -- ver
// ORDEN_CLIENTES_WHATSAPP en negocio.js para la whitelist de columnas.
let clientesState = { page: 1, pageSize: 500, q: '', orden: 'ultimaConversacion', ordenAsc: false, recurrencia: '', ventas: '' };
function flechaClientes(col){ return clientesState.orden === col ? (clientesState.ordenAsc ? ' ▲' : ' ▼') : ''; }
function cambiarOrdenClientes(col){
  if(clientesState.orden === col) clientesState.ordenAsc = !clientesState.ordenAsc;
  else { clientesState.orden = col; clientesState.ordenAsc = false; }
  clientesState.page = 1;
  renderTheadClientes(); // solo las flechas -- cargarClientes() no toca el thead, para no perder el foco del buscador
  cargarClientes();
}
function renderTheadClientes(){
  $('theadClientes').innerHTML = `
    <th>Cliente</th><th>Teléfono</th><th>Correo</th><th>Atendido por</th>
    <th class="ordenable" onclick="cambiarOrdenClientes('primeraConversacion')">1ª conversación${flechaClientes('primeraConversacion')}</th>
    <th class="ordenable" onclick="cambiarOrdenClientes('ultimaConversacion')">Última conversación${flechaClientes('ultimaConversacion')}</th>
    <th class="ordenable" onclick="cambiarOrdenClientes('numConversaciones')">Nº conversaciones${flechaClientes('numConversaciones')}</th>
    <th>Productos consultados</th>
    <th class="ordenable" onclick="cambiarOrdenClientes('numVentas')">Nº ventas${flechaClientes('numVentas')}</th>
    <th class="amount ordenable" onclick="cambiarOrdenClientes('totalComprado')">Total comprado${flechaClientes('totalComprado')}</th>
    <th>Última intención</th>
    <th class="ordenable" onclick="cambiarOrdenClientes('estado')">Estado${flechaClientes('estado')}</th>
  `;
}
function initClientes(){
  $('vistaClientes').innerHTML = `
    <div class="seccion">
      <div class="seccion-head"><div><h2>Clientes</h2><div class="sub">Clientes únicos que han escrito por WhatsApp (no conversaciones individuales).</div></div></div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
        <div class="buscador-wrap" style="margin:0;flex:1 1 280px;max-width:420px;"><span class="icono-buscar">🔍</span><input type="text" id="buscadorClientes" placeholder="Buscar por nombre, teléfono o correo..."></div>
        <select id="filtroRecurrenciaClientes" onchange="cambiarFiltroClientes()" title="Recurrentes: clientes con 2 o más conversaciones">
          <option value="">Conversaciones: todos</option><option value="recurrentes">Recurrentes (2 o más)</option><option value="nuevos">Nuevos (1 conversación)</option>
        </select>
        <select id="filtroVentasClientes" onchange="cambiarFiltroClientes()" title="Ventas confirmadas o vinculadas a un documento de Bsale/Shopify">
          <option value="">Ventas: todos</option><option value="con">Con ventas</option><option value="sin">Sin ventas</option>
        </select>
        <button class="btn-ghost btn-compact" onclick="limpiarFiltrosClientes()">✕ Limpiar</button>
      </div>
      <div class="tabla-wrap">
        <table>
          <thead><tr id="theadClientes"></tr></thead>
          <tbody id="tablaClientes"><tr><td colspan="12" class="empty-note">Cargando…</td></tr></tbody>
        </table>
      </div>
      <div id="paginacionClientes" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12.5px;color:var(--muted);"></div>
    </div>
  `;
  renderTheadClientes();
  $('buscadorClientes').addEventListener('input', debounce(() => { clientesState.q = $('buscadorClientes').value.trim(); clientesState.page = 1; cargarClientes(); }, 350));
  cargarClientes();
}
function cambiarFiltroClientes(){
  clientesState.recurrencia = $('filtroRecurrenciaClientes').value;
  clientesState.ventas = $('filtroVentasClientes').value;
  clientesState.page = 1;
  cargarClientes();
}
function limpiarFiltrosClientes(){
  $('filtroRecurrenciaClientes').value = ''; $('filtroVentasClientes').value = ''; $('buscadorClientes').value = '';
  clientesState.recurrencia = ''; clientesState.ventas = ''; clientesState.q = ''; clientesState.page = 1;
  cargarClientes();
}
function atendidoPorHtml(lista){
  const nombres = lista || [];
  if(!nombres.length) return '<span class="empty-note">—</span>';
  const resto = nombres.length > 2 ? ` <span class="badge b-gris" title="${escapeHtml(nombres.join(', '))}">+${nombres.length - 2}</span>` : '';
  return escapeHtml(nombres.slice(0, 2).join(', ')) + resto;
}
async function cargarClientes(){
  const params = new URLSearchParams({ page: clientesState.page, pageSize: clientesState.pageSize, q: clientesState.q, orden: clientesState.orden, ordenAsc: clientesState.ordenAsc ? '1' : '0', recurrencia: clientesState.recurrencia, ventas: clientesState.ventas });
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-clientes&' + params.toString());
    const data = await res.json();
    if (!res.ok || data.error) { $('tablaClientes').innerHTML = `<tr><td colspan="12" class="empty-note">${escapeHtml(data.error || 'Error al cargar.')}</td></tr>`; return; }
    if (!data.clientes.length) { $('tablaClientes').innerHTML = '<tr><td colspan="12" class="empty-note">No hay clientes que calcen con la búsqueda y los filtros.</td></tr>'; $('paginacionClientes').innerHTML = ''; return; }
    $('tablaClientes').innerHTML = data.clientes.map(c => `
      <tr class="fila-clic" onclick="abrirCliente(${c.id})">
        <td>${escapeHtml(c.nombre || 'Sin nombre')}${c.bsaleClienteId ? ' <span class="badge b-verde" title="Cliente Bsale: ' + escapeHtml(c.bsaleClienteNombre) + '">✓ Bsale</span>' : ''}</td>
        <td>${enlaceWhatsappTelefono(c.telefono)}</td>
        <td>${c.correo ? `<a href="mailto:${escapeHtml(c.correo)}" onclick="event.stopPropagation()">${escapeHtml(c.correo)}</a>` : '<span class="empty-note">—</span>'}</td>
        <td>${atendidoPorHtml(c.atendidoPor)}</td>
        <td>${fmtFecha(c.primeraConversacion)}</td>
        <td>${fmtFecha(c.ultimaConversacion)}</td>
        <td>${fmtNum(c.numConversaciones)}${c.numConversaciones >= 2 ? ' <span class="badge b-azul">Recurrente</span>' : ''}</td>
        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((c.productosConsultados||[]).map(p => CATEGORIA_LABEL[p]||p).join(', ') || '—')}</td>
        <td>${fmtNum(c.numVentas)}${c.numVentas > 1 ? ' <span class="badge b-verde">Recompra</span>' : ''}</td>
        <td class="amount">${fmtMoneda(c.totalComprado)}</td>
        <td>${c.ultimaIntencion ? escapeHtml(INTENCION_LABEL[c.ultimaIntencion]||c.ultimaIntencion) : '—'}</td>
        <td>${badgeEstado(c.estado)}</td>
      </tr>
    `).join('');
    $('paginacionClientes').innerHTML = `
      <span>${fmtNum(data.total)} cliente(s) — página ${data.page} de ${data.totalPaginas}</span>
      <span>
        <button class="btn-ghost btn-compact" ${data.page <= 1 ? 'disabled' : ''} onclick="irPaginaClientes(${data.page - 1})">← Anterior</button>
        <button class="btn-ghost btn-compact" ${data.page >= data.totalPaginas ? 'disabled' : ''} onclick="irPaginaClientes(${data.page + 1})">Siguiente →</button>
      </span>
    `;
  }catch(err){
    $('tablaClientes').innerHTML = `<tr><td colspan="12" class="empty-note">Error: ${escapeHtml(err.message)}</td></tr>`;
  }
}
function irPaginaClientes(p){ clientesState.page = p; cargarClientes(); }

async function abrirCliente(id){
  $('modalClienteTitulo').textContent = 'Cliente';
  $('modalClienteBody').innerHTML = '<p class="empty-note">Cargando…</p>';
  $('modalCliente').classList.add('abierto');
  try{
    const res = await fetch('/api/negocio?recurso=whatsapp-cliente-detalle&id=' + id);
    const data = await res.json();
    if (!res.ok || data.error) { $('modalClienteBody').innerHTML = `<p class="empty-note">${escapeHtml(data.error || 'No se pudo cargar.')}</p>`; return; }
    const cl = data.cliente;
    $('modalClienteTitulo').textContent = cl.nombre || 'Sin nombre';
    $('modalClienteBody').innerHTML = `
      <div class="ficha-grupo">
        <div class="ficha-fila"><span>Teléfono</span><b>${enlaceWhatsappTelefono(cl.telefono)}</b></div>
        <div class="ficha-fila"><span>Primera conversación</span><b>${fmtFecha(cl.primeraConversacion)}</b></div>
        <div class="ficha-fila"><span>Última conversación</span><b>${fmtFecha(cl.ultimaConversacion)}</b></div>
        <div class="ficha-fila"><span>Total conversaciones</span><b>${fmtNum(cl.totalConversaciones)}</b></div>
        ${bsaleMatchHtml(data.clienteBsale)}
      </div>
      <h3 style="font-family:'Space Grotesk',sans-serif;font-size:12px;text-transform:uppercase;color:var(--muted);margin:16px 0 8px;">Historial de conversaciones</h3>
      <div class="tabla-wrap">
        <table>
          <thead><tr><th>Fecha</th><th>Estado</th><th>Producto</th><th>Resultado</th><th class="amount">Venta</th></tr></thead>
          <tbody>
            ${data.conversaciones.map(c => `
              <tr class="fila-clic" onclick="cerrarModalCliente(); abrirConversacion(${c.id});">
                <td>${fmtFechaHora(c.fecha)}</td><td>${badgeEstado(c.estado)}</td>
                <td>${productoDisplayHtml(c)}</td>
                <td>${badgeResultado(c.resultado)}</td><td class="amount">${ventaCellHtml(c)}</td>
              </tr>
            `).join('') || '<tr><td colspan="5" class="empty-note">Sin conversaciones.</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
  }catch(err){
    $('modalClienteBody').innerHTML = `<p class="empty-note">Error: ${escapeHtml(err.message)}</p>`;
  }
}
function cerrarModalCliente(){ $('modalCliente').classList.remove('abierto'); }

// ================= ANALÍTICA =================
function hoyStrAnalitica(){ return new Date().toLocaleDateString('en-CA'); } // en-CA = YYYY-MM-DD
function addDiasAnalitica(dateStr, dias){
  const [y,m,d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m-1, d));
  dt.setUTCDate(dt.getUTCDate() + dias);
  return dt.toISOString().slice(0,10);
}
function primerDiaMesAnalitica(dateStr){
  const [y,m] = dateStr.split('-').map(Number);
  return `${y}-${String(m).padStart(2,'0')}-01`;
}

function initAnalitica(){
  $('vistaAnalitica').innerHTML = `
    <div class="seccion">
      <div class="seccion-head">
        <div><h2>Período</h2><div class="sub">Elige el rango de fechas para toda la analítica.</div></div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <div class="date-field"><label for="analiticaDesde">Desde</label><input type="date" id="analiticaDesde"></div>
        <div class="date-field"><label for="analiticaHasta">Hasta</label><input type="date" id="analiticaHasta"></div>
        <button class="btn-primary btn-compact" title="Buscar este rango" onclick="buscarRangoAnalitica()">🔍</button>
        <button class="btn-ghost btn-compact" data-rango-rapido="dia" onclick="setRangoRapidoAnalitica('dia')">Día (Hoy)</button>
        <button class="btn-ghost btn-compact" data-rango-rapido="ayer" onclick="setRangoRapidoAnalitica('ayer')">Ayer</button>
        <button class="btn-ghost btn-compact" data-rango-rapido="semana" onclick="setRangoRapidoAnalitica('semana')">Última semana</button>
        <button class="btn-ghost btn-compact" data-rango-rapido="mes" onclick="setRangoRapidoAnalitica('mes')">Este mes</button>
        <button class="btn-ghost btn-compact activo" data-rango-rapido="30d" onclick="setRangoRapidoAnalitica('30d')">30 días</button>
        <button class="btn-primary btn-compact" onclick="buscarRangoAnalitica()">Actualizar</button>
      </div>
    </div>
    <div class="seccion">
      <h2>Evolución temporal</h2>
      <div class="sub">Conversaciones, clientes únicos y ventas.</div>
      <div id="chartSerie"></div>
    </div>
    <div class="seccion">
      <h2>De qué se compone el total de conversaciones</h2>
      <div class="sub">Una conversación es una sesión por contacto: si pasan más de 24 horas sin ningún mensaje, el siguiente abre otra. Por eso el total de arriba no son solo clientes que llegaron por primera vez: incluye recontactos, conversaciones que abrimos nosotros y otras sin mensajes. Cada conversación cae en un solo grupo.</div>
      <div id="desgloseOrigenResumen" style="margin-top:12px;"></div>
      <h3 style="margin:18px 0 6px;font-size:13px;">Por día</h3>
      <div class="tabla-wrap"><table>
        <thead><tr id="theadDesgloseOrigen"></tr></thead>
        <tbody id="tablaDesgloseOrigen"></tbody>
      </table></div>
    </div>
    <div class="seccion">
      <h2>Horarios de los mensajes</h2>
      <div class="sub">Hora de Chile en que el cliente escribió por primera vez, una vez por conversación. Primero el general del período; abajo puedes ver el horario de cada categoría principal.</div>
      <div id="chartHorarios" style="margin-top:12px;"></div>
    </div>
    <div class="grid" style="grid-template-columns:1fr 1fr;">
      <div class="seccion">
        <h2>Categorías consultadas</h2>
        <div id="chartCategorias" style="margin-top:12px;"></div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn-ghost btn-compact" onclick="verListadoOtra()">📋 Ver listado de "Otra" / sin categorizar</button>
          ${rolActual === 'admin' ? '<button class="btn-ghost btn-compact" id="btnReanalizarOtra" onclick="reanalizarOtra()">🔎 Reanalizar "Otra"</button><button class="btn-ghost btn-compact" id="btnReanalizarSinModelo" onclick="reanalizarOtra(\'sin_modelo\')" title="Reanaliza las conversaciones sin modelo de equipo detectado, para rescatar modelos que el análisis anterior no leyó">🔎 Reanalizar sin modelo</button>' : ''}
        </div>
        <div id="listadoOtra" style="margin-top:14px;"></div>
      </div>
      <div class="seccion">
        <h2>Embudo de conversión</h2>
        <div id="chartEmbudo" style="margin-top:12px;"></div>
      </div>
    </div>
    <div class="seccion">
      <h2>Embudo de ventas vinculadas a Bsale</h2>
      <div class="sub">A diferencia del embudo de arriba (que también cuenta ventas confirmadas a mano), este solo cuenta conversaciones con un documento real de Bsale encontrado por teléfono (no Shopify) cuya fecha de emisión cae dentro del período elegido -- el correo no sirve para este cruce porque WhatsApp no lo entrega, ver "Clientes de este período" más abajo.</div>
      <div id="chartEmbudoBsale" style="margin-top:12px;"></div>
    </div>
    <div class="seccion">
      <h2>Cotizaciones: intención de venta</h2>
      <div class="sub">En IndexStore la <b>intención de venta es la cotización</b>. Cuenta como cotización cuando le enviamos al cliente el <b>enlace del producto</b>, una oferta (precio, disponibilidad, condiciones, dónde atendemos) o una cotización formal (adjunta, con número o en PDF), <b>o cuando el cliente la pide por escrito</b> ("necesito una cotización", "quiero cotizar"): lo que se contesta desde el celular no llega al ERP, así que el pedido del cliente cuenta aunque no se vea la respuesta. La venta confirmada es solo la etapa final y se registra poco. Se detecta en el texto de los mensajes, no depende de la IA.</div>
      <div id="chartConversionComercial" style="margin-top:12px;"></div>
    </div>
    <div class="seccion">
      <h2>Motivos de pérdida</h2>
      <div class="sub" style="margin-bottom:10px;">Haz clic en un motivo para ver esas conversaciones, o en "📊 Analizar" para el detalle: qué se repite, palabras clave, cuándo dejó de responder el cliente y qué hacer.</div>
      <div class="tabla-wrap"><table>
        <thead><tr id="theadMotivos"></tr></thead>
        <tbody id="tablaMotivos"></tbody>
      </table></div>
    </div>
    <div class="grid" style="grid-template-columns:1fr 1fr 1fr;">
      <div class="seccion"><h2>Ranking de productos</h2><div class="tabla-wrap"><table>
        <thead><tr id="theadProductos"></tr></thead>
        <tbody id="tablaProductos"></tbody>
      </table></div></div>
      <div class="seccion"><h2>Marcas más consultadas</h2><div id="rankMarcas"></div></div>
      <div class="seccion"><h2>Modelos más consultados</h2><div id="rankModelos"></div></div>
    </div>
    <div class="seccion">
      <div class="seccion-head">
        <div><h2>Clientes de este período</h2><div class="sub">Clientes con al menos una conversación en el rango de fechas elegido arriba. El correo no es un dato de WhatsApp -- sale del cliente vinculado en Bsale por teléfono, así que no todos van a tener uno.</div></div>
        <button class="btn-ghost btn-compact btn-exportar" onclick="descargarClientesAnalitica()">⬇ Descargar CSV (nombre, teléfono, correo)</button>
      </div>
      <div class="grid" style="grid-template-columns:1fr 1fr;">
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">Nombres (<span id="totalClientesAnalitica">0</span>)</h3>
          <div id="listaClientesAnalitica" class="lista-clientes-analitica"></div>
        </div>
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">Con correo (<span id="totalClientesCorreoAnalitica">0</span>)</h3>
          <div id="listaClientesCorreoAnalitica" class="lista-clientes-analitica"></div>
        </div>
      </div>
    </div>
    <div class="seccion">
      <h2>Resultados de conversaciones</h2>
      <div id="chartResultados" style="margin-top:12px;"></div>
    </div>
    <div class="seccion">
      <div class="seccion-head">
        <div><h2>Fuente de ingreso</h2><div class="sub">De dónde vienen las conversaciones: anuncios de Meta, un UTM real (Google Ads si utm_source=google, u otra plataforma), el botón de WhatsApp del sitio sin dato de campaña, origen desconocido, o el origen REAL de la venta según el tracking propio de Shopify (cómo llegó al sitio antes de comprar -- solo para ventas vinculadas a un pedido de Shopify con tracking disponible). Solo cuenta conversaciones con al menos un mensaje real.</div></div>
      </div>
      <div id="chartFuentes" style="margin-bottom:14px;"></div>
      <div class="tabla-wrap"><table>
        <thead><tr id="theadFuentesDetalle"></tr></thead>
        <tbody id="tablaFuentesDetalle"></tbody>
      </table></div>
    </div>
  `;
  const hoy = hoyStrAnalitica();
  $('analiticaDesde').value = addDiasAnalitica(hoy, -29);
  $('analiticaHasta').value = hoy;
  cargarAnalitica();
}
function setRangoRapidoAnalitica(tipo){
  const hoy = hoyStrAnalitica();
  let desde, hasta = hoy;
  if(tipo === 'dia'){ desde = hoy; }
  else if(tipo === 'ayer'){ desde = addDiasAnalitica(hoy, -1); hasta = desde; }
  else if(tipo === 'semana'){ desde = addDiasAnalitica(hoy, -6); }
  else if(tipo === 'mes'){ desde = primerDiaMesAnalitica(hoy); }
  else { desde = addDiasAnalitica(hoy, -29); } // '30d'
  $('analiticaDesde').value = desde;
  $('analiticaHasta').value = hasta;
  document.querySelectorAll('[data-rango-rapido]').forEach(b => b.classList.toggle('activo', b.dataset.rangoRapido === tipo));
  cargarAnalitica();
}
function buscarRangoAnalitica(){
  document.querySelectorAll('[data-rango-rapido]').forEach(b => b.classList.remove('activo'));
  cargarAnalitica();
}
async function cargarAnalitica(){
  const desde = $('analiticaDesde').value;
  const hasta = $('analiticaHasta').value;
  if(!desde || !hasta) return;
  if(desde > hasta){ $('chartSerie').innerHTML = '<p class="empty-note">"Desde" no puede ser posterior a "Hasta".</p>'; return; }
  try{
    const res = await fetch(`/api/negocio?recurso=whatsapp-analitica&desde=${desde}&hasta=${hasta}`);
    const data = await res.json();
    if (!res.ok || data.error) { $('chartSerie').innerHTML = `<p class="empty-note">${escapeHtml(data.error || 'Error al cargar.')}</p>`; return; }
    renderChartSerie(data.serie, data.agrupacion);
    renderDesgloseOrigen(data.desgloseOrigen, data.agrupacion);
    renderChartCategorias(data.distribucionCategoria);
    renderChartEmbudo(data.embudo);
    renderChartEmbudoBsale(data.embudoBsale);
    renderConversionComercial(data.conversionComercial);
    renderHorarios(data.horarios);
    renderFuentes(data.fuentes, data.fuentesDetalle);
    renderTablaMotivos(data.motivosPerdida);
    renderTablaProductos(data.rankingProductos);
    renderRanking('rankMarcas', data.rankingMarcas, 'marca');
    renderRanking('rankModelos', data.rankingModelos, 'modelo');
    renderChartResultados(data.resultados);
    renderClientesAnalitica(data.clientes);
  }catch(err){
    $('chartSerie').innerHTML = `<p class="empty-note">Error: ${escapeHtml(err.message)}</p>`;
  }
}
const FUENTE_TIPO_LABEL_ANALITICA = {
  google_ads: '🔍 Google Ads',
  utm: '🔗 Link con UTM (otro)',
  boton_sitio: '📎 Botón WhatsApp del sitio (sin campaña)',
  anuncio: '📢 Anuncio (Meta Ads)',
  desconocido: '❓ Origen desconocido',
  shopify_journey: '🛍️ Origen real de venta (Shopify)',
};
let fuentesDetalleActual = [];
let sortColFuentesDetalle = 'cantidad';
let sortAscFuentesDetalle = false;
function flechaFuentesDetalle(col){ return sortColFuentesDetalle === col ? (sortAscFuentesDetalle ? ' ▲' : ' ▼') : ''; }
function cambiarOrdenFuentesDetalle(col){
  if(sortColFuentesDetalle === col) sortAscFuentesDetalle = !sortAscFuentesDetalle;
  else { sortColFuentesDetalle = col; sortAscFuentesDetalle = false; }
  renderTablaFuentesDetalle();
}
function renderTablaFuentesDetalle(){
  $('theadFuentesDetalle').innerHTML = `
    <th>Fuente</th><th>Detalle</th>
    <th class="ordenable" onclick="cambiarOrdenFuentesDetalle('cantidad')">Conversaciones${flechaFuentesDetalle('cantidad')}</th>
  `;
  if (!fuentesDetalleActual.length) {
    $('tablaFuentesDetalle').innerHTML = '<tr><td colspan="3" class="empty-note">Sin detalle todavía (nadie llegó por un link con UTM o un anuncio identificado con nombre en este período).</td></tr>';
    return;
  }
  const lista = [...fuentesDetalleActual].sort((a, b) => sortAscFuentesDetalle ? a.cantidad - b.cantidad : b.cantidad - a.cantidad);
  $('tablaFuentesDetalle').innerHTML = lista.map(d => `
    <tr><td>${escapeHtml(FUENTE_TIPO_LABEL_ANALITICA[d.tipo] || d.tipo)}</td><td>${escapeHtml(d.titulo || '—')}</td><td>${fmtNum(d.cantidad)}</td></tr>
  `).join('');
}
function renderFuentes(fuentes, detalle){
  if (!fuentes || !fuentes.length) { $('chartFuentes').innerHTML = '<p class="empty-note">Sin datos.</p>'; $('tablaFuentesDetalle').innerHTML = ''; return; }
  const max = Math.max(1, ...fuentes.map(f => f.cantidad));
  $('chartFuentes').innerHTML = fuentes.map(f => `
    <div class="barra-horizontal">
      <div class="nombre">${escapeHtml(FUENTE_TIPO_LABEL_ANALITICA[f.tipo] || f.tipo)}</div>
      <div class="pista"><div class="relleno" style="width:${(f.cantidad/max)*100}%;"></div></div>
      <div class="valor">${fmtNum(f.cantidad)} · ${fmtNum(f.ventas)} venta(s)</div>
    </div>
  `).join('');
  fuentesDetalleActual = detalle || [];
  renderTablaFuentesDetalle();
}
function labelBucket(fecha, agrupacion){
  const d = new Date(fecha);
  if (agrupacion === 'day') {
    const diaSemana = d.toLocaleDateString('es-CL', { weekday: 'short', timeZone: 'America/Santiago' }).replace('.', '');
    const fechaCorta = d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', timeZone: 'America/Santiago' });
    return `${diaSemana}<br>${fechaCorta}`;
  }
  if (agrupacion === 'week') return 'sem. ' + d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' });
  return d.toLocaleDateString('es-CL', { month: 'short', year: '2-digit' });
}
function renderChartSerie(serie, agrupacion){
  if (!serie.length) { $('chartSerie').innerHTML = '<p class="empty-note">Sin datos en este período.</p>'; return; }
  const max = Math.max(1, ...serie.map(s => s.conversaciones));
  $('chartSerie').innerHTML = `
    <div class="barra-chart">
      ${serie.map(s => `
        <div class="col" title="${s.conversaciones} conversaciones, ${s.clientesUnicos} clientes, ${s.ventas} ventas">
          <div style="font-size:9px;color:var(--muted);">${s.conversaciones}</div>
          <div class="bar" style="height:${Math.max(2, (s.conversaciones/max)*90)}px;"></div>
          <div class="lbl-x">${labelBucket(s.fecha, agrupacion)}</div>
        </div>
      `).join('')}
    </div>
    <div class="sub" style="margin-top:8px;">Total: ${fmtNum(serie.reduce((a,s)=>a+s.conversaciones,0))} conversaciones · ${fmtNum(serie.reduce((a,s)=>a+s.ventas,0))} ventas</div>
  `;
}
// ---- De qué se compone el total de conversaciones (nuevos / recontactos / equipo / vacías / pruebas) ----
let desgloseOrigenActual = null, desgloseAgrupacionActual = 'day';
let sortColDesglose = 'fecha', sortAscDesglose = false;
const COLS_DESGLOSE = [
  { k: 'fecha', t: 'Período' }, { k: 'total', t: 'Total' }, { k: 'nuevo', t: 'Clientes nuevos' }, { k: 'recontacto', t: 'Recontactos' },
  { k: 'equipo', t: 'Abiertas por el equipo' }, { k: 'vacia', t: 'Vacías' }, { k: 'prueba', t: 'Pruebas' },
  { k: 'sitio', t: 'Del sitio*' }, { k: 'anuncio', t: 'De anuncio Meta*' },
];
function etiquetaDesglose(fecha, agrupacion){
  const d = new Date(fecha);
  if (agrupacion === 'day') return d.toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'America/Santiago' }).replace('.', '');
  return labelBucket(fecha, agrupacion).replace('<br>', ' ');
}
function cambiarOrdenDesglose(col){
  if (sortColDesglose === col) sortAscDesglose = !sortAscDesglose;
  else { sortColDesglose = col; sortAscDesglose = col === 'fecha'; }
  renderTablaDesgloseOrigen();
}
function renderTablaDesgloseOrigen(){
  const g = desgloseOrigenActual;
  if (!g) return;
  const flecha = c => sortColDesglose === c ? (sortAscDesglose ? ' ▲' : ' ▼') : '';
  $('theadDesgloseOrigen').innerHTML = COLS_DESGLOSE.map(c => `<th class="ordenable" onclick="cambiarOrdenDesglose('${c.k}')">${c.t}${flecha(c.k)}</th>`).join('');
  const lista = [...g.serie].sort((a, b) => {
    const x = sortColDesglose === 'fecha' ? new Date(a.fecha).getTime() : a[sortColDesglose];
    const y = sortColDesglose === 'fecha' ? new Date(b.fecha).getTime() : b[sortColDesglose];
    return sortAscDesglose ? x - y : y - x;
  });
  $('tablaDesgloseOrigen').innerHTML = lista.map(s => `
    <tr><td>${escapeHtml(etiquetaDesglose(s.fecha, desgloseAgrupacionActual))}</td><td><b>${fmtNum(s.total)}</b></td>
      <td>${fmtNum(s.nuevo)}</td><td>${fmtNum(s.recontacto)}</td><td>${fmtNum(s.equipo)}</td><td>${fmtNum(s.vacia)}</td><td>${fmtNum(s.prueba)}</td>
      <td>${fmtNum(s.sitio)}</td><td>${fmtNum(s.anuncio)}</td></tr>
  `).join('') || '<tr><td colspan="9" class="empty-note">Sin conversaciones en este período.</td></tr>';
}
function renderDesgloseOrigen(g, agrupacion){
  desgloseOrigenActual = g || null;
  desgloseAgrupacionActual = agrupacion || 'day';
  if (!g || !g.resumen) {
    $('desgloseOrigenResumen').innerHTML = '<p class="empty-note">No se pudo calcular el desglose en este momento.</p>';
    $('theadDesgloseOrigen').innerHTML = ''; $('tablaDesgloseOrigen').innerHTML = '';
    return;
  }
  const r = g.resumen, tot = r.total || 0;
  const pct = n => tot ? `${(Math.round((n / tot) * 1000) / 10).toLocaleString('es-CL')}%` : '—';
  const o = r.por_origen;
  const fila = (nombre, ayuda, n, origen) => `
    <tr><td><b>${nombre}</b><div class="sub" style="margin:2px 0 0;">${ayuda}</div></td><td>${fmtNum(n)}</td><td>${pct(n)}</td>
      <td>${origen ? fmtNum(origen.sitio) : '—'}</td><td>${origen ? fmtNum(origen.anuncio) : '—'}</td><td>${origen ? fmtNum(origen.sin_origen) : '—'}</td></tr>`;
  $('desgloseOrigenResumen').innerHTML = `
    <div class="tabla-wrap"><table>
      <thead><tr><th>Grupo</th><th>Conversaciones</th><th>% del total</th><th>Del sitio*</th><th>De anuncio Meta*</th><th>Sin origen*</th></tr></thead>
      <tbody>
        ${fila('Cliente escribió primero, número nuevo', 'Primera conversación con mensajes de ese número. Es lo que más se parece a "gente nueva que llegó".', r.nuevo, o.nuevo)}
        ${fila('Cliente escribió primero, recontacto', 'Ese número ya había tenido otra conversación con mensajes y volvió después de 24 horas sin actividad.', r.recontacto, o.recontacto)}
        ${fila('Abiertas por el equipo', 'El primer mensaje lo mandamos nosotros (celular o ERP): seguimientos y respuestas a quien contactó por otro canal.', r.equipo, null)}
        ${fila('Vacías, sin mensajes', 'Las crea el botón "Contactar por WhatsApp" de Tickets; no envían nada.', r.vacia, null)}
        ${fila('Pruebas internas', 'Números de la lista de prueba del bot y contactos de demostración.', r.prueba, null)}
        <tr><td><b>Total</b></td><td><b>${fmtNum(tot)}</b></td><td>${tot ? '100%' : '—'}</td><td colspan="3"></td></tr>
      </tbody>
    </table></div>
    <div class="sub" style="margin-top:8px;">* "Del sitio": el primer mensaje trae el código (ref …), viene del botón del sitio, de un enlace con UTM o del texto que el sitio precarga. "De anuncio Meta": llegó desde un anuncio de Click to WhatsApp. "Sin origen": escribió directo al número o borró el código. Solo se reparten los dos primeros grupos, donde el cliente escribió primero. Las vacías no aparecen en "Fuente de ingreso" más abajo.</div>
  `;
  renderTablaDesgloseOrigen();
}
function renderChartCategorias(dist){
  if (!dist.length) { $('chartCategorias').innerHTML = '<p class="empty-note">Sin datos.</p>'; return; }
  const max = Math.max(1, ...dist.map(d => d.cantidad));
  $('chartCategorias').innerHTML = dist.map(d => `
    <div class="barra-horizontal">
      <div class="nombre">${escapeHtml(CATEGORIA_LABEL[d.categoria] || d.categoria)}</div>
      <div class="pista"><div class="relleno" style="width:${(d.cantidad/max)*100}%;"></div></div>
      <div class="valor">${fmtNum(d.cantidad)}</div>
      <button class="btn-ghost btn-compact" style="flex-shrink:0;" title="Embudo, por qué se pierde, qué se consulta, fuentes, palabras y horarios de esta categoría" onclick="abrirPanelCategoria(${escapeHtml(JSON.stringify(String(d.categoria)))})">📊 Analizar</button>
    </div>
  `).join('');
}
// Compartido por los dos embudos (conversión general y ventas vinculadas a
// Bsale) -- misma mecánica de "↓X%" paso a paso y "% del total" acumulado,
// solo cambian las etapas.
function renderEmbudoGenerico(elId, pasos){
  const total = pasos[0].v; // primera etapa -- base contra la que se mide el % de cada una
  $(elId).innerHTML = `<div class="embudo">${pasos.map((p,i) => {
    // % del total: qué fracción de la primera etapa llegó a esta (distinto
    // del "↓X%" de abajo, que es el paso a paso entre dos etapas
    // consecutivas) -- pedido del usuario para saber, por ejemplo, qué
    // porcentaje de las conversaciones terminó en venta.
    const pctTotal = i > 0 && total > 0 ? `<span class="pct-total">(${(p.v/total*100).toFixed(1)}% del total)</span>` : '';
    return `
    <div class="paso"><span>${p.l}</span><span class="paso-valor"><b>${fmtNum(p.v)}</b>${pctTotal}</span></div>
    ${i < pasos.length - 1 ? `<div class="flecha">↓ ${pasos[i].v > 0 ? Math.round((pasos[i+1].v/pasos[i].v)*100) : 0}%</div>` : ''}
  `;
  }).join('')}</div>`;
}
function renderChartEmbudo(e){
  renderEmbudoGenerico('chartEmbudo', [
    { l: 'Conversaciones', v: e.conversaciones },
    { l: 'Intención de compra', v: e.intencion_compra },
    { l: 'Cotización', v: e.cotizacion },
    { l: 'Venta', v: e.venta },
  ]);
}
// Segundo embudo: solo ventas con un documento real de Bsale encontrado por
// teléfono (no Shopify, no confirmadas a mano) cuya fecha de emisión cae
// dentro del período -- ver comentario en manejarWhatsappAnalitica.
function renderChartEmbudoBsale(eb){
  renderEmbudoGenerico('chartEmbudoBsale', [
    { l: 'Conversaciones', v: eb.conversaciones },
    { l: 'Vinculadas a Bsale', v: eb.vinculadas },
    { l: 'Venta en el período', v: eb.ventaEnPeriodo },
  ]);
}
let motivosActuales = [];
let sortColMotivos = 'cantidad';
let sortAscMotivos = false;
function flechaMotivos(col){ return sortColMotivos === col ? (sortAscMotivos ? ' ▲' : ' ▼') : ''; }
function cambiarOrdenMotivos(col){
  if(sortColMotivos === col) sortAscMotivos = !sortAscMotivos;
  else { sortColMotivos = col; sortAscMotivos = false; }
  renderTbodyMotivos();
}
function renderTbodyMotivos(){
  $('theadMotivos').innerHTML = `
    <th>Motivo</th>
    <th class="ordenable" onclick="cambiarOrdenMotivos('cantidad')">Cantidad${flechaMotivos('cantidad')}</th>
    <th class="ordenable" onclick="cambiarOrdenMotivos('porcentaje')">%${flechaMotivos('porcentaje')}</th>
    <th>Recomendación</th><th></th>
  `;
  if (!motivosActuales.length) { $('tablaMotivos').innerHTML = '<tr><td colspan="5" class="empty-note">Sin conversaciones perdidas en este período.</td></tr>'; return; }
  const lista = [...motivosActuales].sort((a, b) => sortAscMotivos ? a[sortColMotivos] - b[sortColMotivos] : b[sortColMotivos] - a[sortColMotivos]);
  $('tablaMotivos').innerHTML = lista.map(m => `
    <tr class="fila-clic" onclick="irAConversacionesConMotivo(${escapeHtml(JSON.stringify(String(m.motivo)))})">
      <td>${escapeHtml(m.etiqueta)}</td><td>${fmtNum(m.cantidad)}</td><td>${m.porcentaje}%</td>
      <td style="max-width:340px;font-size:12px;color:var(--muted);">${escapeHtml(MOTIVO_PERDIDA_RECOMENDACION[m.motivo] || 'Sin recomendación definida para este motivo.')}</td>
      <td style="white-space:nowrap;">${MOTIVOS_ANALIZABLES_UI.includes(m.motivo) ? `<button class="btn-primary btn-compact" title="Qué se repite, palabras clave, cuándo dejó de responder el cliente y qué hacer" onclick="event.stopPropagation(); abrirPanelMotivo(${escapeHtml(JSON.stringify(String(m.motivo)))})">📊 Analizar</button> ` : ''}<button class="btn-ghost btn-compact" onclick="event.stopPropagation(); irAConversacionesConMotivo(${escapeHtml(JSON.stringify(String(m.motivo)))})">👁️ Ver conversaciones</button></td>
    </tr>
  `).join('');
}
function renderTablaMotivos(motivos){
  motivosActuales = motivos || [];
  renderTbodyMotivos();
}
// Antes solo cambiaba de pestaña sin aplicar ningún filtro (bug real,
// detectado al probar el clic de la tabla de Motivos de pérdida) -- el
// filtro se deja seteado ANTES de cambiarVistaModulo('conversaciones'),
// porque si esa pestaña nunca se había abierto, initConversaciones() llama
// a cargarConversaciones() de inmediato y necesita encontrar convState.filtros
// ya listo. Si la pestaña ya estaba cargada, cambiarVistaModulo no hace
// nada más -> hay que recargar a mano.
function irAConversacionesConMotivo(motivo){
  // Desde Configuración WhatsApp (Analítica) las conversaciones están en la otra página: se va al chat con el filtro en la dirección.
  if (!esPaginaChat()) {
    location.href = 'clientes-whatsapp.html?' + new URLSearchParams({ motivoPerdida: motivo, motivoLabel: MOTIVO_PERDIDA_LABEL[motivo] || motivo }).toString();
    return;
  }
  const yaEstabaCargada = vistasCargadas.has('conversaciones');
  convState.filtros = { motivoPerdida: motivo };
  convState.filtroMotivoLabel = MOTIVO_PERDIDA_LABEL[motivo] || motivo;
  convState.q = ''; convState.page = 1;
  cambiarVistaModulo('conversaciones');
  if (yaEstabaCargada) {
    $('panelFiltrosConv').style.display = 'none';
    $('buscadorConv').value = '';
    cargarConversaciones();
  }
}
let productosActuales = [];
let sortColProductos = 'consultas';
let sortAscProductos = false;
function flechaProductos(col){ return sortColProductos === col ? (sortAscProductos ? ' ▲' : ' ▼') : ''; }
function cambiarOrdenProductos(col){
  if(sortColProductos === col) sortAscProductos = !sortAscProductos;
  else { sortColProductos = col; sortAscProductos = false; }
  renderTbodyProductos();
}
function renderTbodyProductos(){
  $('theadProductos').innerHTML = `
    <th>Producto</th>
    <th class="ordenable" onclick="cambiarOrdenProductos('consultas')">Consultas${flechaProductos('consultas')}</th>
    <th class="ordenable" onclick="cambiarOrdenProductos('ventas')">Ventas${flechaProductos('ventas')}</th>
    <th class="ordenable" onclick="cambiarOrdenProductos('conversion')">Conv.${flechaProductos('conversion')}</th>
  `;
  if (!productosActuales.length) { $('tablaProductos').innerHTML = '<tr><td colspan="4" class="empty-note">Sin datos.</td></tr>'; return; }
  const lista = [...productosActuales].sort((a, b) => sortAscProductos ? a[sortColProductos] - b[sortColProductos] : b[sortColProductos] - a[sortColProductos]);
  $('tablaProductos').innerHTML = lista.map(p => `
    <tr><td>${escapeHtml(p.producto)}</td><td>${fmtNum(p.consultas)}</td><td>${fmtNum(p.ventas)}</td><td>${p.conversion}%</td></tr>
  `).join('');
}
function renderTablaProductos(prods){
  productosActuales = prods || [];
  renderTbodyProductos();
}
function renderRanking(elId, lista, campo){
  if (!lista.length) { $(elId).innerHTML = '<p class="empty-note">Sin datos.</p>'; return; }
  const max = Math.max(1, ...lista.map(l => l.consultas));
  $(elId).innerHTML = lista.map(l => `
    <div class="barra-horizontal">
      <div class="nombre">${escapeHtml(l[campo] || '—')}</div>
      <div class="pista"><div class="relleno" style="width:${(l.consultas/max)*100}%;"></div></div>
      <div class="valor">${fmtNum(l.consultas)}</div>
    </div>
  `).join('');
}
function renderChartResultados(resultados){
  if (!resultados.length) { $('chartResultados').innerHTML = '<p class="empty-note">Sin datos.</p>'; return; }
  const max = Math.max(1, ...resultados.map(r => r.cantidad));
  $('chartResultados').innerHTML = resultados.map(r => `
    <div class="barra-horizontal">
      <div class="nombre">${escapeHtml(RESULTADO_LABEL[r.resultado] || r.resultado)}</div>
      <div class="pista"><div class="relleno" style="width:${(r.cantidad/max)*100}%;"></div></div>
      <div class="valor">${fmtNum(r.cantidad)}</div>
    </div>
  `).join('');
}

// Clientes con al menos una conversación en el rango de Analítica --
// pedido del usuario: dos "ventanas" (nombres / con correo) + poder
// descargar la lista completa. Se guarda en una variable de módulo para
// que descargarClientesAnalitica() no tenga que volver a pedirle nada al
// servidor -- ya llegó todo junto con el resto de la analítica.
let clientesAnaliticaActuales = [];
function renderClientesAnalitica(clientes){
  clientesAnaliticaActuales = clientes || [];
  $('totalClientesAnalitica').textContent = fmtNum(clientesAnaliticaActuales.length);
  $('listaClientesAnalitica').innerHTML = clientesAnaliticaActuales.length
    ? clientesAnaliticaActuales.map(c => `
        <div class="fila-cliente-analitica">
          <span class="nombre-cliente-analitica">${escapeHtml(c.nombre || '(sin nombre)')}</span>
          <span class="dato-cliente-analitica">${escapeHtml(c.telefono || '—')}</span>
        </div>`).join('')
    : '<p class="empty-note" style="padding:12px;">Sin clientes en este período.</p>';

  const conCorreo = clientesAnaliticaActuales.filter(c => c.correo);
  $('totalClientesCorreoAnalitica').textContent = fmtNum(conCorreo.length);
  $('listaClientesCorreoAnalitica').innerHTML = conCorreo.length
    ? conCorreo.map(c => `
        <div class="fila-cliente-analitica">
          <span class="nombre-cliente-analitica">${escapeHtml(c.nombre || '(sin nombre)')}</span>
          <span class="dato-cliente-analitica">${escapeHtml(c.correo)}</span>
        </div>`).join('')
    : '<p class="empty-note" style="padding:12px;">Ningún cliente de este período tiene correo vinculado en Bsale.</p>';
}
// Mismo patrón de exportarCsv() en alertas-stock.html (BOM + comillas
// escapadas + descarga vía blob) -- lista COMPLETA del período filtrado
// (no solo lo que se ve en las dos ventanas), pedido explícito del usuario.
function descargarClientesAnalitica(){
  if(!clientesAnaliticaActuales.length){ alert('No hay clientes en este período para descargar.'); return; }
  const filas = [['Nombre','Teléfono','Correo']];
  for(const c of clientesAnaliticaActuales) filas.push([c.nombre || '', c.telefono || '', c.correo || '']);
  const csv = filas.map(f => f.map(v => `"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  const blob = new Blob(['﻿'+csv], { type:'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `clientes-whatsapp-${$('analiticaDesde').value}-a-${$('analiticaHasta').value}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ================= Análisis IA en lote (admin) =================
// El disparo automático (webhook) solo corre para mensajes NUEVOS -- las
// conversaciones que ya existían antes de activarlo se quedan sin
// analizar para siempre a menos que se corra esto una vez.
// Versión rápida y acotada de "Analizar pendientes": solo conversaciones
// iniciadas en las últimas 12 horas y sin análisis todavía -- pensado para
// ponerse al día con lo de hoy sin disparar una corrida sobre todo el
// backlog histórico (eso lo sigue haciendo "Analizar pendientes").
async function analizarRecientesIA(){
  const btn = $('btnAnalizarRecientes');
  btn.disabled = true;
  let totalAnalizadas = 0, totalErrores = 0, ultimoRestantesRecientes = 0;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalAnalizadas + (ultimoRestantesRecientes || 0);
      const pct = totalAprox ? Math.round(totalAnalizadas / totalAprox * 100) : 0;
      btn.textContent = totalAnalizadas > 0 ? `🤖 Analizando… ${pct}% (${totalAnalizadas} listas)` : '🤖 Analizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-analizar-pendientes&horas=12', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo analizar las conversaciones recientes.'); break; }
      totalAnalizadas += data.analizadas; totalErrores += data.errores;
      ultimoRestantesRecientes = data.restantes || 0;
      completo = data.completo;
      if (data.analizadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    if (totalAnalizadas === 0 && totalErrores === 0) {
      // Silencioso a propósito (sin confirm/alert): pensado para poder
      // darle clic seguido sin fricción -- si no había nada pendiente,
      // no hace falta interrumpir con un aviso.
    } else {
      alert(`Análisis de recientes terminado: ${totalAnalizadas} conversaciones analizadas${totalErrores ? `, ${totalErrores} con error` : ''}.`);
    }
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🤖 Analizar recientes (12h)'; }
}
async function analizarPendientesIA(){
  if (!confirm('¿Analizar con IA todas las conversaciones que todavía no tienen análisis? Puede tardar varios minutos si hay muchas, y cada conversación tiene un costo pequeño en la API de Claude.')) return;
  const btn = $('btnAnalizarPendientes');
  btn.disabled = true;
  let totalAnalizadas = 0, totalErrores = 0, ultimoRestantesPendientes = 0;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalAnalizadas + (ultimoRestantesPendientes || 0);
      const pct = totalAprox ? Math.round(totalAnalizadas / totalAprox * 100) : 0;
      btn.textContent = totalAnalizadas > 0 ? `🤖 Analizando… ${pct}% (${totalAnalizadas} listas)` : '🤖 Analizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-analizar-pendientes', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo analizar las conversaciones pendientes.'); break; }
      totalAnalizadas += data.analizadas; totalErrores += data.errores;
      ultimoRestantesPendientes = data.restantes || 0;
      completo = data.completo;
      if (data.analizadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    alert(`Análisis en lote terminado: ${totalAnalizadas} conversaciones analizadas${totalErrores ? `, ${totalErrores} con error` : ''}.`);
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🤖 Analizar pendientes'; }
}

// El disparo automático a veces analiza con muy poca información todavía
// (ej. solo el saludo, antes de que el cliente diga qué producto quiere)
// y ese resultado queda pegado -- esto reanaliza las conversaciones donde
// llegaron mensajes nuevos después del último análisis, para ponerse al
// día en lote. Ver el comentario junto a DEBOUNCE_ANALISIS_IA_MS.
async function reanalizarDesactualizadas(){
  if (!confirm('¿Reanalizar conversaciones donde llegaron mensajes nuevos después del último análisis con IA? Puede tardar varios minutos, y cada reanálisis tiene un costo pequeño en la API de Claude.')) return;
  const btn = $('btnReanalizarDesactualizadas');
  btn.disabled = true;
  let totalReanalizadas = 0, totalErrores = 0, ultimoRestantesReanalisis = 0;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalReanalizadas + (ultimoRestantesReanalisis || 0);
      const pct = totalAprox ? Math.round(totalReanalizadas / totalAprox * 100) : 0;
      btn.textContent = totalReanalizadas > 0 ? `🔄 Reanalizando… ${pct}% (${totalReanalizadas} listas)` : '🔄 Reanalizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-reanalizar-desactualizadas', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo reanalizar las conversaciones desactualizadas.'); break; }
      totalReanalizadas += data.reanalizadas; totalErrores += data.errores;
      ultimoRestantesReanalisis = data.restantes || 0;
      completo = data.completo;
      if (data.reanalizadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    alert(`Reanálisis terminado: ${totalReanalizadas} conversaciones actualizadas${totalErrores ? `, ${totalErrores} con error` : ''}.`);
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🔄 Reanalizar desactualizadas'; }
}

// Migración puntual: reanaliza SOLO las conversaciones que ya quedaron
// clasificadas como "Otro" o "Producto incompatible" -- las dos categorías
// donde antes caía un "no trabajamos esa marca/producto", antes de que
// existiera el motivo "Producto/marca que no vendemos" (ver
// WHATSAPP_MOTIVOS_PERDIDA_LABEL en api/negocio.js). Se pagina por id
// (desdeId), no por offset, porque el conjunto se va achicando a medida
// que reclasifica conversaciones -- ver el comentario en el backend.
async function reanalizarProductoNoDisponible(){
  if (!confirm('¿Reanalizar las conversaciones marcadas como "Otro" o "Producto incompatible", por si ahora corresponden al nuevo motivo "Producto/marca que no vendemos"? Puede tardar varios minutos, y cada reanálisis tiene un costo pequeño en la API de Claude.')) return;
  const btn = $('btnReanalizarProductoNoDisponible');
  btn.disabled = true;
  let totalReanalizadas = 0, totalErrores = 0, totalCambiadas = 0, ultimoRestantes = 0, desdeId = 0;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalReanalizadas + (ultimoRestantes || 0);
      const pct = totalAprox ? Math.round(totalReanalizadas / totalAprox * 100) : 0;
      btn.textContent = totalReanalizadas > 0 ? `🔎 Reanalizando… ${pct}% (${totalReanalizadas} revisadas)` : '🔎 Reanalizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-reanalizar-producto-no-disponible', {
        method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ desdeId })
      });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo reanalizar las conversaciones.'); break; }
      totalReanalizadas += data.reanalizadas; totalErrores += data.errores; totalCambiadas += data.cambiadas || 0;
      ultimoRestantes = data.restantes || 0;
      desdeId = data.ultimoId || desdeId;
      completo = data.completo;
      if (data.reanalizadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    alert(`Reanálisis terminado: ${totalReanalizadas} conversaciones revisadas, ${totalCambiadas} reclasificadas${totalErrores ? `, ${totalErrores} con error` : ''}.`);
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🔎 Reanalizar "no disponible"'; }
}

// Listado de lo que hoy cuenta como "Otra" en el gráfico de categorías, del
// mismo período que está elegido arriba en la Analítica.
async function verListadoOtra(){
  const cont = $('listadoOtra');
  cont.innerHTML = '<p class="empty-note">Cargando…</p>';
  try{
    const desde = $('analiticaDesde').value, hasta = $('analiticaHasta').value;
    const res = await fetch(`/api/negocio?recurso=whatsapp-categoria-otra&desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`);
    const data = await res.json();
    if (!res.ok || data.error) { cont.innerHTML = `<p class="empty-note">${escapeHtml(data.error || 'No se pudo cargar el listado.')}</p>`; return; }
    if (!data.total) { cont.innerHTML = '<p class="empty-note">No hay conversaciones "Otra" en este período.</p>'; return; }
    const grupoLabel = { otra: 'Otra (IA)', sin_categoria: 'Sin categorizar' };
    cont.innerHTML = `
      <div class="sub" style="margin-bottom:8px;">${fmtNum(data.total)} conversaciones: ${fmtNum(data.otra)} que la IA analizó y dejó como "Otra", ${fmtNum(data.sinCategoria)} sin categorizar${data.sinMensajes ? ` (${fmtNum(data.sinMensajes)} sin ningún mensaje, no se pueden analizar)` : ''}.${data.total >= 2000 ? ' Se muestran las 2.000 más recientes.' : ''}</div>
      <div class="tabla-wrap" style="max-height:480px;overflow:auto;"><table>
        <thead><tr><th>Fecha</th><th>Grupo</th><th>Cliente</th><th>Msgs</th><th>Producto detectado</th><th>Resumen IA / primer mensaje</th></tr></thead>
        <tbody>${data.filas.map(f => `
          <tr>
            <td>${escapeHtml(fmtFechaHora(f.iniciadaEn))}</td>
            <td>${grupoLabel[f.grupo]}</td>
            <td>${escapeHtml(f.cliente || f.telefono || '')}</td>
            <td>${f.mensajes}</td>
            <td>${escapeHtml(f.producto || '—')}</td>
            <td>${escapeHtml(f.resumen || f.primerMensaje || '—')}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  }catch(err){ cont.innerHTML = `<p class="empty-note">Error: ${escapeHtml(err.message)}</p>`; }
}

// Reanálisis IA (con costo de API) de las conversaciones "Otra" / sin
// categorizar del período elegido en la Analítica, por si alguna calza en
// una categoría concreta. Cursor por id, igual que
// reanalizarProductoNoDisponible.
async function reanalizarOtra(modo = 'otra'){
  const desde = $('analiticaDesde').value, hasta = $('analiticaHasta').value;
  const sinModelo = modo === 'sin_modelo';
  const textoBtn = sinModelo ? '🔎 Reanalizar sin modelo' : '🔎 Reanalizar "Otra"';
  const detalle = sinModelo
    ? 'las conversaciones a las que todavía no se les detectó un modelo de equipo'
    : 'las conversaciones "Otra" o sin categorizar';
  if (!confirm(`¿Reanalizar con IA ${detalle} entre ${desde} y ${hasta}? Puede tardar varios minutos (son muchas) y cada reanálisis tiene un costo pequeño en la API de IA. Las conversaciones donde el cliente nunca menciona el modelo quedarán igual.`)) return;
  const btn = $(sinModelo ? 'btnReanalizarSinModelo' : 'btnReanalizarOtra');
  btn.disabled = true;
  let totalReanalizadas = 0, totalErrores = 0, totalCambiadas = 0, ultimoRestantes = 0, desdeId = 0;
  let primerError = null, detenidoPorFallo = false;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalReanalizadas + totalErrores + (ultimoRestantes || 0);
      const pct = totalAprox ? Math.round((totalReanalizadas + totalErrores) / totalAprox * 100) : 0;
      btn.textContent = totalReanalizadas + totalErrores > 0 ? `🔎 Reanalizando… ${pct}% (${totalReanalizadas + totalErrores} revisadas)` : '🔎 Reanalizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-reanalizar-otra', {
        method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ desdeId, desde, hasta, modo })
      });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo reanalizar las conversaciones.'); break; }
      totalReanalizadas += data.reanalizadas; totalErrores += data.errores; totalCambiadas += data.cambiadas || 0;
      ultimoRestantes = data.restantes || 0;
      desdeId = data.ultimoId || desdeId;
      completo = data.completo;
      if (data.errores > 0 && data.primerError && !primerError) primerError = data.primerError;
      // Si nada ha funcionado ni una vez, la causa es sistémica (API key,
      // cuota, saldo) -- seguir con las demás conversaciones solo repite el
      // mismo error cientos de veces.
      if (totalReanalizadas === 0 && totalErrores >= 5) { detenidoPorFallo = true; break; }
      if (data.reanalizadas + data.errores === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    if (detenidoPorFallo) {
      alert(`Se detuvo: las primeras ${totalErrores} conversaciones fallaron todas, así que no tiene sentido seguir. Motivo del primer error:\n\n${primerError || '(sin detalle)'}`);
    } else {
      alert(`Reanálisis terminado: ${totalReanalizadas} conversaciones reanalizadas, ${totalCambiadas} ${sinModelo ? 'ahora tienen un modelo detectado' : 'pasaron a una categoría concreta'}${totalErrores ? `, ${totalErrores} no se pudieron analizar${primerError ? ` (primer error: ${primerError})` : ''}` : ''}.`);
    }
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = textoBtn; }
}

// Solo actualiza el link de Shopify de conversaciones que YA tienen
// Análisis IA (sin volver a llamar a la IA, mucho más barato) -- sirve
// para corregir en lote matches viejos guardados con una versión anterior
// de la búsqueda, o para conversaciones que se analizaron antes de tener
// Shopify configurado.
async function actualizarShopifyEnLote(){
  if (!confirm('¿Actualizar el link de Shopify de todas las conversaciones ya analizadas? No vuelve a usar la IA, solo consulta Shopify.')) return;
  const btn = $('btnActualizarShopify');
  btn.disabled = true;
  let offset = 0, totalActualizadas = 0, total = 0;
  try{
    let completo = false;
    while (!completo) {
      const pctShopify = total ? Math.round(offset / total * 100) : 0;
      btn.textContent = totalActualizadas > 0 ? `🛒 Actualizando… ${pctShopify}% (${totalActualizadas}/${total || '?'})` : '🛒 Actualizando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-actualizar-shopify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offset }),
      });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo actualizar los links de Shopify.'); break; }
      totalActualizadas += data.actualizadas; offset = data.offset; total = data.total;
      completo = data.completo;
      if (data.actualizadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    alert(`Links de Shopify actualizados: ${totalActualizadas} de ${total}.`);
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🛒 Actualizar Shopify'; }
}

// Busca en Bsale (por teléfono) ventas que podrían corresponder a
// conversaciones sin venta confirmada todavía -- puramente sugerido, ver
// buscarVentaBsalePorTelefono. Golpea la API real de Bsale (más lenta que
// Shopify), así que puede tardar bastante más con muchas conversaciones.
async function buscarVentasBsaleEnLote(){
  if (!confirm('¿Buscar en Bsale y Shopify (por teléfono) ventas que podrían corresponder a conversaciones sin venta confirmada? Es solo una sugerencia para revisar, no confirma nada automáticamente. Puede tardar varios minutos.')) return;
  const btn = $('btnBuscarVentasBsale');
  btn.disabled = true;
  let totalRevisadas = 0, totalEncontradas = 0, ultimoRestantesVentas = 0;
  try{
    let completo = false;
    while (!completo) {
      const totalAprox = totalRevisadas + (ultimoRestantesVentas || 0);
      const pct = totalAprox ? Math.round(totalRevisadas / totalAprox * 100) : 0;
      btn.textContent = totalRevisadas > 0 ? `🧾 Buscando… ${pct}% (${totalEncontradas} encontradas)` : '🧾 Buscando…';
      const res = await fetch('/api/negocio?recurso=whatsapp-actualizar-ventas-bsale', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data.error) { alert(data.error || 'No se pudo buscar ventas en Bsale.'); break; }
      totalRevisadas += data.revisadas; totalEncontradas += data.encontradas;
      ultimoRestantesVentas = data.restantes || 0;
      completo = data.completo;
      if (data.revisadas === 0 && !completo) break; // nada avanzó, evita loop infinito
    }
    alert(`Búsqueda terminada: ${totalRevisadas} conversaciones revisadas, ${totalEncontradas} con una venta sugerida en Bsale.`);
    vistasCargadas.clear();
    const vistaActiva = document.querySelector('.tab-modulo.activo').dataset.vista;
    cambiarVistaModulo(vistaActiva);
  }catch(err){ alert('Error: ' + err.message); }
  finally{ btn.disabled = false; btn.textContent = '🧾 Buscar ventas (Bsale/Shopify)'; }
}


// ================= Conversión comercial: ofertas entregadas =================
// Horarios en que escriben los clientes: primero el general; después, por categoría principal (chips).
const HORARIO_CATEGORIAS = ['pantalla', 'cargador', 'bateria', 'servicio_tecnico'];
let horariosActuales = null;
let categoriaHorario = HORARIO_CATEGORIAS[0];
function histogramaHorario(horas){
  const total = horas.reduce((a, n) => a + n, 0);
  if(!total) return '<p class="empty-note">Sin conversaciones en este período.</p>';
  const pico = horas.reduce((mejor, n, h) => (n > horas[mejor] ? h : mejor), 0);
  const franja = (d, h) => horas.slice(d, h).reduce((a, n) => a + n, 0);
  const pctF = n => Math.round(n / total * 1000) / 10;
  const mañana = franja(6, 12), tarde = franja(12, 18), noche = franja(18, 24), madrugada = franja(0, 6);
  const dato = (lbl, n) => `<span style="margin-right:14px;"><b>${lbl}</b> ${fmtNum(n)} <small style="color:var(--muted);">(${pctF(n)}%)</small></span>`;
  return `<div style="font-size:12px;margin-bottom:8px;"><b>${fmtNum(total)}</b> conversaciones · hora de mayor demanda: <b>${pico}:00 h</b> (${pctF(horas[pico])}%)</div>
    ${histogramaHtml(horas.map((n, h) => ({ eti: h % 3 === 0 ? h : '', n, h })), v => `${v.h}:00 h`, true)}
    <div style="font-size:11.5px;margin-top:8px;color:var(--text);">${dato('Madrugada 0–6 h', madrugada)}${dato('Mañana 6–12 h', mañana)}${dato('Tarde 12–18 h', tarde)}${dato('Noche 18–24 h', noche)}</div>`;
}
function renderHorarios(h){
  const el = $('chartHorarios');
  if(!el) return;
  horariosActuales = h || null;
  if(!h){ el.innerHTML = '<p class="empty-note">Sin datos de horarios en este período.</p>'; return; }
  asegurarEstilosPanelMotivo();
  el.innerHTML = `
    <h3 style="margin:0 0 6px;font-size:13px;">General (todas las categorías)</h3>
    ${histogramaHorario(h.general)}
    <h3 style="margin:18px 0 8px;font-size:13px;">Horario por categoría</h3>
    <div id="chipsHorario" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;"></div>
    <div id="chartHorarioCategoria"></div>`;
  renderHorarioCategoria();
}
function elegirCategoriaHorario(cat){ categoriaHorario = cat; renderHorarioCategoria(); }
function renderHorarioCategoria(){
  const porCat = (horariosActuales && horariosActuales.porCategoria) || {};
  $('chipsHorario').innerHTML = HORARIO_CATEGORIAS.map(cat => {
    const n = (porCat[cat] || []).reduce((a, x) => a + x, 0);
    return `<button class="btn-ghost btn-compact ${cat === categoriaHorario ? 'activo' : ''}" onclick="elegirCategoriaHorario('${cat}')">${escapeHtml(CATEGORIA_LABEL[cat] || cat)} <small>(${fmtNum(n)})</small></button>`;
  }).join('');
  $('chartHorarioCategoria').innerHTML = histogramaHorario(porCat[categoriaHorario] || Array(24).fill(0));
}
// Para IndexStore la venta es conversacional: entregarle al cliente una OFERTA (producto disponible + precio + enlace + condiciones
// + dónde atendemos) ya es una conversión. Se detecta en los mensajes del negocio; no depende del análisis de la IA.
function renderConversionComercial(cc){
  const el = $('chartConversionComercial');
  if(!el) return;
  if(!cc || !cc.conversaciones){ el.innerHTML = '<p class="empty-note">Sin conversaciones con mensajes en este período.</p>'; return; }
  const tarjeta = (lbl, big, nota, clase) => `<div class="card ${clase || ''}"><div class="lbl">${lbl}</div><div class="big">${big}</div>${nota ? `<div class="cmp flat">${nota}</div>` : ''}</div>`;
  const aviso = (cc.pctConRespuestaRegistrada != null && cc.pctConRespuestaRegistrada < 70)
    ? `<div class="note-box" style="margin-bottom:12px;background:var(--amber-dim);padding:9px 12px;border-radius:9px;font-size:12px;">⚠ Solo el <b>${cc.pctConRespuestaRegistrada}%</b> de las conversaciones tiene alguna respuesta nuestra registrada en el ERP (lo que se contesta desde el celular no llega si la coexistencia de WhatsApp no está activa). Los enlaces y ofertas enviados desde el celular <b>no se ven aquí</b>: las cifras de conversión son un mínimo.</div>` : '';
  const min = cc.medianaMinutosAOferta;
  const tiempo = min == null ? '—' : (min < 90 ? `${Math.round(min)} min` : (min < 2880 ? `${Math.round(min / 60 * 10) / 10} h` : `${Math.round(min / 1440)} días`));
  const tabla = cc.porCategoria.map(c => `
    <tr><td>${escapeHtml(CATEGORIA_LABEL[c.categoria] || c.categoria)}</td><td class="num">${fmtNum(c.conversaciones)}</td><td class="num">${fmtNum(c.conversiones)}</td><td class="num">${c.pctConversion}%</td><td class="num">${fmtNum(c.completas)}</td><td class="num">${fmtNum(c.ventas)}</td>
    <td><button class="btn-ghost btn-compact" onclick="abrirPanelCategoria(${escapeHtml(JSON.stringify(String(c.categoria)))})">📊 Analizar</button></td></tr>`).join('');
  el.innerHTML = `${aviso}
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr));margin-bottom:14px;">
      ${tarjeta('Cotizaciones', fmtNum(cc.conversiones), `${cc.pctConversionSobreConversaciones}% de ${fmtNum(cc.conversaciones)} conversaciones · ${fmtNum(cc.cotizacionesEnviadas)} enviadas · ${fmtNum(cc.soloSolicitadas)} solo pedidas por el cliente`, 'destacada')}
      ${tarjeta('Con ficha completa', fmtNum(cc.ofertasCompletas), `precio, condiciones y dónde atendemos · ${fmtNum(cc.soloEnlace)} solo con el enlace`)}
      ${tarjeta('Pidieron comprar sin cotización', fmtNum(cc.intencionSinConversion), `de ${fmtNum(cc.conIntencionCompra)} que pidieron comprar o cotizar`)}
      ${tarjeta('Tiempo hasta el enlace u oferta', tiempo, 'mediana desde el primer mensaje')}
      ${tarjeta('Ventas registradas', fmtNum(cc.ventas), `${fmtNum(cc.ventasConConversion)} tuvieron conversión · se registran pocas`)}
    </div>
    <div class="tabla-wrap"><table>
      <thead><tr><th>Categoría</th><th>Conversaciones</th><th>Cotizaciones</th><th>% con cotización</th><th>Ficha completa</th><th>Ventas registradas</th><th></th></tr></thead>
      <tbody>${tabla}</tbody>
    </table></div>`;
}
