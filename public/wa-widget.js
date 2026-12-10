/* Widget flotante de WhatsApp de IndexStore, administrado desde el ERP (reemplazo de la app de WhatsApp del tema). Un solo archivo, sin dependencias.
 *
 * Instalación (una sola línea, antes de </body> en theme.liquid; nunca pegar documentos HTML completos en páginas o bloques):
 *   <script src="https://URL-DEL-ERP/wa-widget.js" defer></script>
 *
 * Quién lo ve (atributo data-modo; por defecto "piloto"):
 *   - piloto (por defecto): solo quien entre una vez con ?wa=erp en la dirección (queda recordado en ese navegador). ?wa=off lo apaga.
 *   - data-porcentaje="10": además, el 10% de los visitantes (fijo por navegador).
 *   - data-modo="todos": todos los visitantes.
 * Cuando el widget se dibuja, oculta el de la app antigua de WhatsApp (solo en ese navegador). Si el ERP lo apaga (Análisis > Widget WhatsApp > "Mostrar el widget"),
 * no dibuja nada y la app antigua sigue visible; si el ERP no responde, se dibuja con los valores por defecto (el botón es un enlace normal a wa.me y funciona igual).
 *
 * Es un enlace <a href="https://wa.me/..."> en el HTML normal de la página (sin Shadow DOM): así Google Tag Manager y la etiqueta del código "ref" de Google Ads lo ven como
 * cualquier otro botón de WhatsApp. Cada toque agrega "(ref CODIGO)" al mensaje y avisa al ERP, que lo vincula cuando llega el mensaje. Si la etiqueta de Google Ads ya puso su
 * propio código en este mismo toque, se reutiliza ese (un solo código por toque).
 * No guarda IP ni datos personales: la visita se distingue por un identificador aleatorio de la pestaña (sessionStorage).
 * Evento para GTM / GA4 (dataLayer): erp_wa_widget_clic.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script) { var ss = document.querySelectorAll('script[src*="wa-widget"]'); script = ss[ss.length - 1]; }
  if (!script || window.__erpWaCargado) return;
  if (window.top !== window) return; // no dentro de iframes (vistas previas, incrustaciones)
  var base = ''; try { base = new URL(script.src).origin; } catch (e) { return; }
  window.__erpWaCargado = true;
  var API = base + '/api/negocio?recurso=wa-widget-publico';
  var D = script.dataset || {};
  function num(v, d) { var n = Number(v); return isFinite(n) && v !== undefined && v !== '' ? n : d; }
  var MODO = D.modo || 'piloto', PORCENTAJE = num(D.porcentaje, 0);

  // Valores por defecto: los mismos que lib/wa-widget.js (CONFIG_DEFECTO). Si el ERP responde, manda lo configurado allá.
  var DEF = {
    activo: true, numero: '56993155114', color: '#25D366', lado: 'derecha', globo_activo: true,
    globo_texto: '¿Buscas un repuesto? Escríbenos por WhatsApp',
    mensaje_general: 'Hola, necesito ayuda con mi notebook.\nMarca y modelo:',
    mensaje_producto: 'Hola, quiero consultar por este producto:\n{producto}\n{url}\nMi notebook es (marca y modelo):',
    mensaje_coleccion: 'Hola, estoy viendo {coleccion} y necesito ayuda para elegir.\nMi notebook es (marca y modelo):',
    ocultar_en: [],
    prueba_activa: false, b_mensaje_general: '', b_mensaje_producto: '', b_mensaje_coleccion: ''
  };

  // ---------- Almacenamiento (si el navegador lo bloquea, funciona en memoria) ----------
  var mem = {};
  var LS = {
    get: function (k) { try { var v = window.localStorage.getItem(k); return v === null ? (mem[k] === undefined ? null : mem[k]) : v; } catch (e) { return mem[k] === undefined ? null : mem[k]; } },
    set: function (k, v) { mem[k] = String(v); try { window.localStorage.setItem(k, String(v)); } catch (e) { /* sin almacenamiento */ } },
    del: function (k) { delete mem[k]; try { window.localStorage.removeItem(k); } catch (e) { /* sin almacenamiento */ } }
  };
  var SS = {
    get: function (k) { try { return window.sessionStorage.getItem(k); } catch (e) { return mem['s_' + k] === undefined ? null : mem['s_' + k]; } },
    set: function (k, v) { mem['s_' + k] = String(v); try { window.sessionStorage.setItem(k, String(v)); } catch (e) { /* sin almacenamiento */ } }
  };

  // ---------- ¿Le toca a este visitante? ----------
  var qs = new URLSearchParams(location.search);
  if (qs.get('wa') === 'erp') LS.set('erp_wa_piloto', '1');
  if (qs.get('wa') === 'off') LS.del('erp_wa_piloto');
  function activoParaMi() {
    if (LS.get('erp_wa_piloto') === '1' || MODO === 'todos') return true;
    if (PORCENTAJE > 0) {
      var g = LS.get('erp_wa_grupo');
      if (g === null) { g = String(Math.floor(Math.random() * 100)); LS.set('erp_wa_grupo', g); }
      return Number(g) < PORCENTAJE;
    }
    return false;
  }
  if (!activoParaMi()) return;

  // ---------- Datos de la visita ----------
  function aleatorio(n) {
    var alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', a = new Uint8Array(n), s = '';
    try { (window.crypto || window.msCrypto).getRandomValues(a); } catch (e) { for (var j = 0; j < n; j++) a[j] = Math.floor(Math.random() * 256); }
    for (var i = 0; i < n; i++) s += alfabeto.charAt(a[i] % alfabeto.length);
    return s;
  }
  function origenDe() {
    var med = (qs.get('utm_medium') || '').toLowerCase(), src = (qs.get('utm_source') || '').toLowerCase();
    if (qs.get('gclid') || qs.get('gbraid') || qs.get('wbraid') || /^(cpc|ppc|paid|paidsocial|paid_social|display)$/.test(med)) return 'anuncio';
    if (/mail/.test(med) || /mail|newsletter/.test(src)) return 'correo';
    var ref = ''; try { ref = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, '') : ''; } catch (e) { ref = ''; }
    var propio = location.hostname.replace(/^www\./, '');
    if (!ref || ref === propio || ref.slice(-propio.length - 1) === '.' + propio) return 'directo';
    if (/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|brave|yandex)\./.test(ref)) return 'organico';
    if (/(^|\.)(facebook|instagram|fb|t|twitter|x|linkedin|tiktok|youtube|pinterest|whatsapp)\.(com|co|me|cl)$/.test(ref) || /^l\.(facebook|instagram)\.com$/.test(ref)) return 'social';
    return 'referido';
  }
  // Una visita = una pestaña. El origen es el del primer toque de la visita; el contador de páginas sube una vez por página cargada.
  function visita() {
    var s = null;
    try { s = JSON.parse(SS.get('erp_wa_ses') || 'null'); } catch (e) { s = null; }
    if (!s || !s.id) {
      s = { id: aleatorio(10), t0: Date.now(), n: 0, origen: origenDe(), campana: (qs.get('utm_campaign') || '').slice(0, 80), gclid: !!(qs.get('gclid') || qs.get('gbraid') || qs.get('wbraid')), vista: 0 };
    }
    s.n = (s.n || 0) + 1;
    SS.set('erp_wa_ses', JSON.stringify(s));
    return s;
  }
  function guardarVisita(s) { SS.set('erp_wa_ses', JSON.stringify(s)); }
  function dispositivo() { return /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'movil' : 'escritorio'; }
  function dl(evento, extra) { try { window.dataLayer = window.dataLayer || []; var o = { event: evento }; for (var k in extra) o[k] = extra[k]; window.dataLayer.push(o); } catch (e) { /* sin GTM */ } }
  function enviar(obj) {
    var cuerpo = JSON.stringify(obj);
    try { // texto plano: evita la consulta previa (preflight)
      if (navigator.sendBeacon && navigator.sendBeacon(API, new Blob([cuerpo], { type: 'text/plain' }))) return;
    } catch (e) { /* se intenta con fetch */ }
    try { fetch(API, { method: 'POST', body: cuerpo, keepalive: true, mode: 'no-cors', credentials: 'omit' }); } catch (e) { /* sin red */ }
  }

  // ---------- Qué página es y qué se le dice al vendedor ----------
  function tipoPagina() {
    var p = location.pathname.toLowerCase();
    if (p === '/' || p === '') return 'home';
    if (/\/products\/[^/]/.test(p)) return 'producto';
    if (/\/collections(\/|$)/.test(p)) return 'coleccion';
    return 'otro';
  }
  function meta(sel) { var el = document.querySelector(sel); return el ? (el.getAttribute('content') || el.getAttribute('href') || '') : ''; }
  function limpiarTitulo(t) { return String(t || '').replace(/\s*[–—|-]\s*IndexStore.*$/i, '').replace(/\s+/g, ' ').trim().slice(0, 110); }
  function tituloProducto() {
    var h1 = document.querySelector('h1');
    return limpiarTitulo(meta('meta[property="og:title"]') || (h1 && h1.textContent) || document.title);
  }
  function tituloColeccion() {
    var h1 = document.querySelector('h1');
    return limpiarTitulo((h1 && h1.textContent) || meta('meta[property="og:title"]') || document.title) || 'esta colección';
  }
  function urlLimpia() {
    var c = meta('link[rel="canonical"]');
    if (c) { try { var u = new URL(c, location.href); return u.origin + u.pathname; } catch (e) { /* se usa la actual */ } }
    return location.origin + location.pathname;
  }
  function rellenar(plantilla, datos) {
    return String(plantilla).replace(/\{(producto|url|coleccion)\}/g, function (_, k) { return datos[k] || ''; });
  }
  // Prueba de textos (A/B): con prueba_activa, la mitad de los visitantes (fijo por navegador) ve el mensaje B. Si el B de esa página está vacío, ve el A.
  function grupoPrueba() {
    var v = LS.get('erp_wa_var');
    if (v !== 'A' && v !== 'B') { v = Math.random() < 0.5 ? 'A' : 'B'; LS.set('erp_wa_var', v); }
    return v;
  }
  // Landings con diseño propio: traen su botón flotante (a.fab hacia wa.me). El widget lo reemplaza conservando el texto y la posición de ese botón.
  var FAB = null, FAB_TEXTO = '', FAB_ABAJO = '';
  function buscarFab() {
    var a = document.querySelector('a.fab[href*="wa.me"]');
    if (!a) return;
    try { FAB_TEXTO = new URL(a.href).searchParams.get('text') || ''; } catch (e) { FAB_TEXTO = ''; }
    if (!FAB_TEXTO) return; // sin texto propio no hay nada que conservar: se deja el botón de la página
    FAB = a;
    try { var s = window.getComputedStyle(a); if (/^\d+(\.\d+)?px$/.test(s.bottom)) FAB_ABAJO = s.bottom; } catch (e) { FAB_ABAJO = ''; }
  }
  function elegirTexto(C) {
    if (FAB_TEXTO) return { texto: FAB_TEXTO, variante: null };
    var t = tipoPagina(), clave = t === 'producto' ? 'mensaje_producto' : t === 'coleccion' ? 'mensaje_coleccion' : 'mensaje_general';
    var usaB = !!(C.prueba_activa && grupoPrueba() === 'B' && C['b_' + clave]);
    var datos = t === 'producto' ? { producto: tituloProducto(), url: urlLimpia() } : t === 'coleccion' ? { coleccion: tituloColeccion() } : {};
    return { texto: rellenar(usaB ? C['b_' + clave] : C[clave], datos), variante: C.prueba_activa ? (usaB ? 'B' : 'A') : null };
  }
  function textoBase(C) { return elegirTexto(C).texto; }
  function enlace(C, texto) { return 'https://wa.me/' + C.numero + '?text=' + encodeURIComponent(texto); }

  // ---------- Configuración (ERP) ----------
  function unir(c) { var o = {}, k; for (k in DEF) o[k] = DEF[k]; for (k in c) if (c[k] !== undefined && c[k] !== null) o[k] = c[k]; return o; }
  function enCache() { try { var v = JSON.parse(LS.get('erp_wa_cfg') || 'null'); return v && v.c ? unir(v.c) : null; } catch (e) { return null; } }
  function traerConfig(cb) {
    var hecho = false;
    function fin(c) { if (hecho) return; hecho = true; cb(c); }
    var t = setTimeout(function () { fin(enCache() || unir({})); }, 1800);
    if (!window.fetch) { clearTimeout(t); fin(enCache() || unir({})); return; }
    fetch(API, { credentials: 'omit' }).then(function (r) { return r.json(); }).then(function (j) {
      clearTimeout(t);
      if (j && j.config) { LS.set('erp_wa_cfg', JSON.stringify({ c: j.config })); fin(unir(j.config)); } else fin(enCache() || unir({}));
    }).catch(function () { clearTimeout(t); fin(enCache() || unir({})); });
  }

  // ---------- Dibujo ----------
  var ICONO = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>';
  function escapar(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function dibujar(C) {
    if (C.activo === false) return; // apagado desde el ERP: no se dibuja y la app antigua sigue visible
    var rutas = C.ocultar_en || [];
    for (var i = 0; i < rutas.length; i++) if (rutas[i] && location.pathname.indexOf(rutas[i]) === 0) return;
    if (document.getElementById('erp-wa-raiz')) return;
    buscarFab();
    var lado =C.lado === 'izquierda' ? 'left' : 'right';
    var color = /^#[0-9a-f]{6}$/i.test(C.color) ? C.color : DEF.color;
    var estilo = document.createElement('style');
    estilo.id = 'erp-wa-estilo';
    // Las primeras reglas ocultan el widget de la app antigua (solo en este navegador, mientras el nuevo esté dibujado). Todo lo demás lleva el prefijo erpwa- y !important
    // en lo que el tema podría pisar (enlaces, botones, z-index).
    estilo.textContent = [
      '#wa.wa__widget_container,.wa__widget_container,#wa_btn_popup{display:none!important}',
      FAB ? 'a.fab[href*="wa.me"]{display:none!important}' : '',
      'erp-wa{display:block!important}',
      'erp-wa .erpwa-btn{position:fixed!important;bottom:' + (FAB_ABAJO ? FAB_ABAJO : 'calc(30px + env(safe-area-inset-bottom,0px))') + '!important;' + lado + ':14px!important;width:56px!important;height:56px!important;border-radius:50%!important;background:' + color + '!important;color:#fff!important;display:flex!important;align-items:center!important;justify-content:center!important;box-shadow:0 4px 14px rgba(0,0,0,.28)!important;z-index:2147483000!important;text-decoration:none!important;border:0!important;padding:0!important;margin:0!important;transition:transform .15s}',
      'erp-wa .erpwa-btn:hover{transform:scale(1.07)}',
      'erp-wa .erpwa-btn:focus-visible{outline:3px solid #93c5fd!important;outline-offset:3px}',
      'erp-wa .erpwa-btn svg{width:32px!important;height:32px!important;fill:#fff!important;display:block!important}',
      'erp-wa .erpwa-globo{position:fixed!important;bottom:calc(98px + env(safe-area-inset-bottom,0px))!important;' + lado + ':14px!important;max-width:240px;width:max-content;background:#fff;color:#1f2937;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.2);padding:11px 30px 11px 14px;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;cursor:pointer;z-index:2147483000!important;text-align:left}',
      'erp-wa .erpwa-globo[hidden]{display:none!important}',
      'erp-wa .erpwa-x{position:absolute;top:3px;right:5px;border:0;background:none;font:18px/1 Arial,sans-serif;color:#6b7280;padding:2px 6px;cursor:pointer}',
      '@media (prefers-reduced-motion:no-preference){erp-wa .erpwa-globo{animation:erpwa-sube .3s ease-out}@keyframes erpwa-sube{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}}'
    ].join('\n');
    document.head.appendChild(estilo);

    // Etiqueta propia (no un div) y display forzado: el tema trae «body > div:empty { display: none }».
    var host = document.createElement('erp-wa');
    host.id = 'erp-wa-raiz';
    host.setAttribute('data-erp-wa', '');
    host.innerHTML = '<a class="erpwa-btn" target="_blank" rel="noopener noreferrer" aria-label="Escríbenos por WhatsApp">' + ICONO + '</a>' +
      (C.globo_activo && !FAB ? '<div class="erpwa-globo" role="note" hidden>' + escapar(C.globo_texto) + '<button type="button" class="erpwa-x" aria-label="Cerrar">&times;</button></div>' : '');
    document.body.appendChild(host);
    var btn = host.querySelector('.erpwa-btn');
    var globo = host.querySelector('.erpwa-globo');
    btn.href = enlace(C, textoBase(C));

    // ---- Toque: código ref + aviso al ERP ----
    var ultimoMio = null, ultimoCodigo = null;
    function alToque() {
      try {
        var texto = '';
        try { texto = new URL(btn.href).searchParams.get('text') || ''; } catch (e) { texto = ''; }
        var m = /\(ref ([A-Z0-9]{6})\)\s*$/.exec(texto);
        var cod;
        if (m && m[1] !== ultimoMio) {
          cod = m[1]; // lo puso la etiqueta de Google Ads en este mismo toque: se reutiliza
        } else {
          cod = aleatorio(6); ultimoMio = cod;
          btn.href = enlace(C, textoBase(C) + ' (ref ' + cod + ')');
        }
        ultimoCodigo = cod;
        var s = visita0;
        var t = tipoPagina();
        var vr = elegirTexto(C).variante;
        enviar({
          accion: 'toque', codigo: cod, numero: C.numero, pagina: location.pathname, producto: t === 'producto' ? tituloProducto() : null,
          dispositivo: dispositivo(), origen: s.origen, campana: s.campana, con_gclid: s.gclid, paginas_sesion: s.n,
          segundos_sesion: Math.round((Date.now() - s.t0) / 1000), busqueda: /^\/search/.test(location.pathname) ? (qs.get('q') || null) : null, sesion: s.id,
          variante: vr
        });
        dl('erp_wa_widget_clic', { erp_wa_tipo_pagina: t, erp_wa_origen: s.origen, erp_wa_variante: vr });
      } catch (e) { /* nunca debe impedir abrir WhatsApp */ }
    }
    btn.addEventListener('click', alToque);
    btn.addEventListener('auxclick', function (ev) { if (ev.button === 1) alToque(); });

    // ---- Celulares: abrir la app de WhatsApp directo, sin pasar por la página «Continuar al chat» de wa.me ----
    // En una pestaña nueva (target=_blank) el redirect de wa.me pierde el toque del usuario y Android no lanza la app: muestra la página web de WhatsApp.
    // Por eso en celulares el enlace se abre en la misma pestaña; en Android se usa además el esquema whatsapp:// (abre la app al tiro) y, si la app no
    // responde (no instalada o navegador interno de Instagram/Facebook), se vuelve al enlace wa.me normal. El href sigue siendo wa.me para GTM y la etiqueta de Google Ads.
    var ua = navigator.userAgent || '';
    var esMovil = /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    if (esMovil) {
      btn.removeAttribute('target');
      if (/Android/i.test(ua)) {
        btn.addEventListener('click', function (ev) {
          if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
          ev.preventDefault();
          // Se lee el href después de que corran todos los demás listeners (la etiqueta de Google Ads puede agregar su código "ref" en este mismo toque).
          setTimeout(function () {
            var web = btn.href, m = /^https:\/\/wa\.me\/(\d+)\?text=(.*)$/.exec(web);
            if (!m) { location.href = web; return; }
            var salio = false, cod = ultimoCodigo;
            // Se avisa al ERP cómo terminó el toque (abrió la app o cayó a la web): sirve para medir cuánto se pierde en celulares.
            function marca() { if (salio) return; salio = true; if (cod) enviar({ accion: 'apertura', codigo: cod, apertura: 'app' }); }
            document.addEventListener('visibilitychange', marca);
            window.addEventListener('pagehide', marca);
            window.addEventListener('blur', marca);
            setTimeout(function () {
              document.removeEventListener('visibilitychange', marca);
              window.removeEventListener('pagehide', marca);
              window.removeEventListener('blur', marca);
              if (!salio && !document.hidden) { if (cod) enviar({ accion: 'apertura', codigo: cod, apertura: 'web' }); location.href = web; } // la app no abrió: página de WhatsApp como respaldo
            }, 1800);
            location.href = 'whatsapp://send?phone=' + m[1] + '&text=' + m[2];
          }, 0);
        });
      }
    }

    // ---- Globo: una sola vez por visitante ----
    // En celulares no sale el globo de texto (se superponía con el del chat): solo los botones flotantes.
    var angosto = false; try { angosto = window.matchMedia('(max-width:749px)').matches; } catch (e) { angosto = false; }
    if (globo && (esMovil || angosto)) { globo.parentNode.removeChild(globo); globo = null; }
    if (globo && LS.get('erp_wa_globo') !== '1') {
      setTimeout(function () {
        globo.hidden = false; LS.set('erp_wa_globo', '1');
        setTimeout(function () { globo.hidden = true; }, 14000);
      }, 7000);
      globo.addEventListener('click', function (ev) { if (ev.target && ev.target.className === 'erpwa-x') { globo.hidden = true; return; } globo.hidden = true; btn.click(); });
    }

    // ---- Vista: una vez por visita (denominador de la tasa de toque) ----
    if (!visita0.vista) {
      visita0.vista = 1; guardarVisita(visita0);
      enviar({ accion: 'vista', pagina: location.pathname, dispositivo: dispositivo(), origen: visita0.origen });
    }
  }

  // ---------- Otros botones de WhatsApp de la página (ficha de producto, landings, pie, blog, PageFly) ----------
  // Cada toque a un enlace de WhatsApp que no sea el botón flotante se registra igual que el widget (con código "ref" en el mensaje), pero marcado como 'enlace'
  // para no mezclarlo con las cifras del botón flotante. El oyente va en la fase de burbuja de window: corre DESPUÉS de la etiqueta de Google Ads (que escucha en
  // document, en captura), así que si esa etiqueta ya puso su código "ref" en el enlace, se reutiliza el mismo y no se duplica.
  function numeroDeEnlace(u) {
    var h = u.hostname.replace(/^www\./, '');
    if (h === 'wa.me') return u.pathname.replace(/\D/g, '');
    if (h === 'api.whatsapp.com' || h === 'web.whatsapp.com') return (u.searchParams.get('phone') || '').replace(/\D/g, '');
    return '';
  }
  function seguirEnlaces(C) {
    if (C.activo === false || window.__erpWaEnlaces) return;
    window.__erpWaEnlaces = true;
    var NUMEROS = ['56993155114', '56954714775'];
    if (C.numero && NUMEROS.indexOf(String(C.numero)) < 0) NUMEROS.push(String(C.numero));
    function alEnlace(ev) {
      try {
        var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
        if (!a || (a.closest && a.closest('erp-wa'))) return;
        var u = new URL(a.href, location.href), numero = numeroDeEnlace(u);
        if (!numero || NUMEROS.indexOf(numero) < 0) return;
        var texto = u.searchParams.get('text') || '';
        var m = /\(ref ([A-Z0-9]{6})\)\s*$/.exec(texto), cod;
        if (m && m[1] !== a.__erpCod) {
          cod = m[1]; // lo puso la etiqueta de Google Ads en este mismo toque
        } else {
          cod = aleatorio(6);
          u.searchParams.set('text', (texto.replace(/\s*\(ref [A-Z0-9]{6}\)\s*$/, '') || 'Hola') + ' (ref ' + cod + ')');
          a.href = u.toString();
        }
        a.__erpCod = cod;
        var s = visita0, t = tipoPagina();
        var etiqueta = String(a.getAttribute('aria-label') || a.textContent || a.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        enviar({
          accion: 'toque', ubicacion: 'enlace', etiqueta: etiqueta, codigo: cod, numero: numero, pagina: location.pathname, producto: t === 'producto' ? tituloProducto() : null,
          dispositivo: dispositivo(), origen: s.origen, campana: s.campana, con_gclid: s.gclid, paginas_sesion: s.n,
          segundos_sesion: Math.round((Date.now() - s.t0) / 1000), sesion: s.id
        });
      } catch (e) { /* nunca debe impedir abrir WhatsApp */ }
    }
    window.addEventListener('click', alEnlace, false);
    window.addEventListener('auxclick', function (ev) { if (ev.button === 1) alEnlace(ev); }, false);
  }

  var visita0 = visita();
  function iniciar() { traerConfig(function (C) { seguirEnlaces(C); dibujar(C); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
