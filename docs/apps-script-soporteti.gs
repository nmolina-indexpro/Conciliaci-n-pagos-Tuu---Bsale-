/**
 * Envía al ERP de IndexStore los correos que llegan a un buzón, para que se conviertan en tickets o se sumen al ticket que corresponde. Es el MISMO script para los dos buzones:
 *   BUZON = soporteti   (por defecto)  soporteti@indexpro.cl     -> SOLO Soporte TI: correo nuevo = ticket nuevo; además envía las respuestas escritas en el ERP.
 *   BUZON = soporteapp                 soporteapp@indexstore.cl  -> las demás tiqueteras (orden de servicio, postventa, lead): solo recibe las RESPUESTAS de los clientes
 *                                      y las suma a su ticket; un correo que no es respuesta a ningún ticket no crea nada. (Lo que el ERP le envía al cliente desde
 *                                      soporteapp@ sale directo desde el servidor, no pasa por este script.)
 * Se instala UNA vez en la cuenta de Google que recibe cada dirección (ver docs/tickets-correo-soporte-ti.md).
 *
 * Propiedades del script (Configuración del proyecto > Propiedades del script):
 *   ERP_URL   = https://DOMINIO-DEL-ERP/api/negocio?recurso=tickets-correo
 *   ERP_KEY   = la misma clave que TICKETS_CORREO_KEY en Vercel
 *   BUZON     = (opcional) "soporteapp" para el buzón soporteapp@indexstore.cl; sin esta propiedad es el de soporteti@indexpro.cl
 *   ULTIMO    = (opcional) fecha en milisegundos desde la que revisar la primera vez; si no existe, se toman las últimas 24 horas
 */
var DIRECCION = 'soporteti@indexpro.cl'; // se reemplaza según la propiedad BUZON al empezar
var BUZON = 'soporteti';
var MAX_ADJUNTO_BYTES = 2 * 1024 * 1024;       // un adjunto más grande no se envía (queda anotado su nombre en el ticket)
var MAX_TOTAL_ADJUNTOS_BYTES = 2.8 * 1024 * 1024; // el ERP recibe como máximo ~4,5 MB por envío
var MIN_IMAGEN_EN_LINEA_BYTES = 8 * 1024;      // imágenes pegadas dentro del mensaje: las más chicas son íconos de firmas y no se envían
var SOLAPE_MS = 10 * 60 * 1000;                // se revisa 10 minutos hacia atrás por seguridad; el ERP ignora lo que ya recibió

function procesarSoporteTI() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('ERP_URL');
  var clave = props.getProperty('ERP_KEY');
  if (!url || !clave) throw new Error('Faltan ERP_URL y ERP_KEY en las propiedades del script');
  if (props.getProperty('BUZON') === 'soporteapp') { BUZON = 'soporteapp'; DIRECCION = 'soporteapp@indexstore.cl'; }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return; // ya hay una pasada en curso
  try {
    var desde = Number(props.getProperty('ULTIMO')) || (Date.now() - 24 * 3600 * 1000);
    var inicioSeg = Math.floor((desde - SOLAPE_MS) / 1000);
    var hilos = GmailApp.search('(to:' + DIRECCION + ' OR cc:' + DIRECCION + ' OR deliveredto:' + DIRECCION + ') after:' + inicioSeg, 0, 50);

    var pendientes = [];
    hilos.forEach(function (hilo) {
      hilo.getMessages().forEach(function (m) {
        // Los correos que envía esta misma cuenta (las respuestas escritas desde el ERP) no son del cliente: no se envían como mensajes nuevos.
        if (m.getDate().getTime() > desde - SOLAPE_MS && !esPropio(m)) pendientes.push({ m: m, hilo: hilo });
      });
    });
    pendientes.sort(function (a, b) { return a.m.getDate().getTime() - b.m.getDate().getTime(); });

    // Un correo que falla NO frena a los demás: se sigue con el resto y el que falló se reintenta en las pasadas siguientes
    // mientras esté dentro de la ventana de solape (10 minutos); después se deja y queda anotado en el registro de ejecuciones.
    var ultimo = desde, fallas = 0;
    for (var i = 0; i < pendientes.length; i++) {
      try {
        var r = UrlFetchApp.fetch(url, {
          method: 'post', contentType: 'application/json', headers: { 'x-api-key': clave }, muteHttpExceptions: true,
          payload: JSON.stringify({ mensajes: [armarMensaje(pendientes[i].m, pendientes[i].hilo)] })
        });
        if (r.getResponseCode() !== 200) { fallas++; Logger.log('El ERP respondió ' + r.getResponseCode() + ' para "' + pendientes[i].m.getSubject() + '": ' + r.getContentText().slice(0, 200)); continue; }
        var res = JSON.parse(r.getContentText()).resultados[0];
        if (res.accion === 'error') { fallas++; Logger.log('El ERP no pudo procesar ' + res.id + ': ' + res.error); continue; }
      } catch (e) { fallas++; Logger.log('No se pudo enviar "' + pendientes[i].m.getSubject() + '": ' + e); continue; }
      ultimo = Math.max(ultimo, pendientes[i].m.getDate().getTime());
    }
    if (fallas > 0) Logger.log('Pasada con ' + fallas + ' correo(s) que el ERP no recibió.');
    props.setProperty('ULTIMO', String(ultimo));

    // Respuestas escritas en el ERP (ticket > "Responder por correo"): se envían desde esta cuenta.
    // (solo el buzón de Soporte TI: las demás tiqueteras responden directo desde el servidor del ERP)
    if (BUZON === 'soporteti') { try { enviarPendientes(url, clave); } catch (e) { Logger.log('Respuestas pendientes: ' + e); } }
  } finally {
    lock.releaseLock();
  }
}

function esPropio(m) {
  var de = String(m.getFrom() || '').toLowerCase();
  // En soporteapp@ el script no envía nada: lo propio es solo lo que sale desde soporteapp@. Así una respuesta escrita desde la misma cuenta de Google
  // que ejecuta el script (por ejemplo una prueba del equipo) NO se descarta. En soporteti@ el script sí envía (a veces con la dirección principal de la cuenta), por eso allí se compara también con ella.
  if (de.indexOf(DIRECCION) >= 0) return true;
  if (BUZON === 'soporteapp') return false;
  var yo = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  return yo !== '' && de.indexOf(yo) >= 0;
}

/** Pide al ERP las respuestas que el equipo escribió en un ticket y las envía como correo desde esta cuenta. Informa el resultado de cada una. */
function enviarPendientes(url, clave) {
  var opcionesHttp = function (cuerpo) {
    return { method: 'post', contentType: 'application/json', headers: { 'x-api-key': clave }, muteHttpExceptions: true, payload: JSON.stringify(cuerpo) };
  };
  var r = UrlFetchApp.fetch(url, opcionesHttp({ accion: 'salida_pendientes' }));
  if (r.getResponseCode() !== 200) { Logger.log('Respuestas pendientes: el ERP respondió ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200)); return; }
  var lista = JSON.parse(r.getContentText()).mensajes || [];
  if (!lista.length) return;
  // Las respuestas salen SIEMPRE desde soporteti@, sea quien sea la persona que la escribió. Si la cuenta que ejecuta el script no es soporteti@ ni la tiene
  // como "Enviar como", NO se envía desde otra dirección: queda con error en el ticket.
  var principal = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  var comoAlias = GmailApp.getAliases().some(function (a) { return String(a).toLowerCase() === DIRECCION; });
  lista.forEach(function (x) {
    var ok = false, error = '';
    try {
      var opciones = { name: x.nombre_remitente || 'Soporte TI · IndexPro', replyTo: DIRECCION };
      // Archivos adjuntos elegidos en el ERP (por ejemplo el PDF de la orden de servicio).
      var blobs = (x.adjuntos || []).map(function (a) { return Utilities.newBlob(Utilities.base64Decode(a.base64), a.tipo || 'application/octet-stream', a.nombre); });
      if (blobs.length) opciones.attachments = blobs;
      if (principal !== DIRECCION && !comoAlias) throw new Error('No se envió: la cuenta del script (' + principal + ') no puede enviar como ' + DIRECCION + '. Hay que agregarla en Gmail > Configuración > Cuentas > "Enviar como".');
      if (comoAlias) opciones.from = DIRECCION;
      if (x.cc) opciones.cc = x.cc;
      GmailApp.sendEmail(x.para, x.asunto, x.cuerpo, opciones);
      ok = true;
    } catch (e) { error = String((e && e.message) || e); }
    UrlFetchApp.fetch(url, opcionesHttp({ accion: 'salida_resultado', id: x.id, ok: ok, error: error }));
  });
}

function armarMensaje(m, hilo) {
  var autoSubmitted = String(m.getHeader('Auto-Submitted') || '').toLowerCase();
  var precedence = String(m.getHeader('Precedence') || '').toLowerCase();
  var auto = (autoSubmitted !== '' && autoSubmitted !== 'no') || /bulk|junk|auto_reply/.test(precedence);

  var adjuntos = [], omitidos = [], total = 0;
  // Los archivos adjuntos y, además, las capturas pegadas dentro del mensaje (imágenes "en línea").
  var archivos = m.getAttachments({ includeInlineImages: false, includeAttachments: true });
  var enLinea = m.getAttachments({ includeInlineImages: true, includeAttachments: false }).filter(function (a) { return a.getSize() >= MIN_IMAGEN_EN_LINEA_BYTES; });
  archivos.concat(enLinea).forEach(function (a) {
    var peso = a.getSize();
    if (peso <= MAX_ADJUNTO_BYTES && total + peso <= MAX_TOTAL_ADJUNTOS_BYTES) {
      adjuntos.push({ nombre: a.getName(), tipo: a.getContentType(), base64: Utilities.base64Encode(a.getBytes()) });
      total += peso;
    } else {
      omitidos.push(a.getName());
    }
  });

  // Los correos dirigidos a soporteapp@indexstore.cl (que el hosting reenvía a esta cuenta) se tratan como del buzón soporteapp:
  // solo se suman a un ticket existente, nunca crean un ticket nuevo de Soporte TI.
  var destinatarios = (String(m.getTo() || '') + ' ' + String(m.getCc() || '')).toLowerCase();
  var buzonDelMensaje = destinatarios.indexOf('soporteapp@indexstore.cl') >= 0 ? 'soporteapp' : BUZON;

  return {
    buzon: buzonDelMensaje, id: m.getId(), hilo: hilo.getId(), de: parsearRemitente(m.getFrom()), para: m.getTo(), asunto: m.getSubject(),
    cc: m.getCc(),
    fecha: m.getDate().toISOString(), texto: String(m.getPlainBody() || '').slice(0, 30000), auto: auto,
    adjuntos: adjuntos, adjuntosOmitidos: omitidos
  };
}

function parsearRemitente(s) {
  var m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(String(s || ''));
  return m ? { nombre: m[1].trim(), email: m[2].trim() } : { nombre: '', email: String(s || '').trim() };
}

/** Ejecutar UNA vez: crea el disparador que corre procesarSoporteTI cada minuto. */
function instalarDisparador() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'procesarSoporteTI') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('procesarSoporteTI').timeBased().everyMinutes(1).create();
}
