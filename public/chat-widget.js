/* Chat en vivo de IndexStore (reemplazo de Zoho SalesIQ). Un solo archivo, sin dependencias, dentro de Shadow DOM:
 * el CSS del tema de Shopify no lo afecta ni él afecta al tema.
 *
 * Instalación (una sola línea, antes de </body> en theme.liquid; nunca pegar documentos HTML completos en páginas o bloques):
 *   <script src="https://URL-DEL-ERP/chat-widget.js" defer></script>
 *
 * Quién lo ve (atributo data-modo; por defecto "piloto"):
 *   - piloto (por defecto): solo quien entre una vez con ?chat=erp en la dirección (queda recordado en ese navegador). ?chat=off lo apaga.
 *   - data-porcentaje="10": además, el 10% de los visitantes (fijo por navegador).
 *   - data-modo="todos": todos los visitantes.
 *
 * El botón es una píldora abajo a la izquierda con el texto «Chat en línea» (escritorio) o «Chat» (celular), a la misma altura que el botón de WhatsApp de la tienda.
 * Atributos opcionales: data-color (#1E3A8A), data-lado (izquierda por defecto | derecha), data-margen-x / data-margen-y (px desde el borde; 10 y 33 por defecto), data-etiqueta y
 * data-movil="si" (por defecto el chat NO se muestra en celulares, solo queda WhatsApp), data-etiqueta-movil (texto del botón). Los antiguos data-offset-x/y ya no hacen nada (eran de cuando el botón estaba a la derecha), data-titulo (IndexStore), data-globo (texto del globo; se muestra una sola vez por visitante),
 * data-whatsapp (número sin +, para el enlace de respaldo si el chat falla), data-politica (enlace a la política de privacidad),
 * data-ocultar-chats="si" (oculta el «Chat en línea» de Shopify Inbox y el botón de SalesIQ mientras este chat esté activo en ese navegador; evita que se encimen en el piloto).
 * Cualquier elemento con el atributo data-erp-chat abre el chat al hacer clic.
 * Eventos para GTM / Google Ads (dataLayer): erp_chat_iniciado y erp_chat_mensaje (la persona escribió de verdad), erp_chat_disparador (se mostró el aviso automático) y erp_chat_disparador_clic.
 * Disparador automático (solo escritorio): a los 5 s en una página sale un aviso según lo que mira (cargador, batería, pantalla, servicio técnico…). data-disparador="no" lo apaga; data-disparador-seg cambia los segundos.
 * Prueba A/B en baterías (APAGADA desde el 20-dic-2026: el aviso sale a los 5 s en todo el sitio; el resultado quedó en Métricas). data-ab="si" la reactiva: la mitad (B) a los data-ab-seg (5) y la otra mitad (A, control) a data-disparador-seg; para compararla, poner data-disparador-seg="10".
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script) { var ss = document.querySelectorAll('script[src*="chat-widget"]'); script = ss[ss.length - 1]; }
  if (!script || window.__erpChatCargado) return;
  var base = ''; try { base = new URL(script.src).origin; } catch (e) { return; }
  window.__erpChatCargado = true;
  var API = base + '/api/negocio?recurso=chat-publico';
  var D = script.dataset || {};
  function num(v, d) { var n = Number(v); return isFinite(n) && v !== undefined && v !== '' ? n : d; }
  var CFG = {
    modo: D.modo || 'piloto', porcentaje: num(D.porcentaje, 0), color: /^#[0-9a-f]{3,8}$/i.test(D.color || '') ? D.color : '#1E3A8A',
    // El botón es una píldora de solo texto abajo a la IZQUIERDA, con las mismas medidas que el «Chat en línea» de Shopify Inbox que ya tiene la tienda (40 px de alto, a 10 px del borde
    // izquierdo y 30 px del inferior): así su centro queda a 50 px desde abajo, igual que el botón de WhatsApp, en escritorio y en celular. Los antiguos data-offset-x/y ya no se usan.
    lado: D.lado === 'derecha' ? 'der' : 'izq', offX: num(D.margenX, 10), offY: num(D.margenY, 30), titulo: D.titulo || 'IndexStore',
    etiqueta: D.etiqueta || 'Chat en línea', etiquetaMovil: D.etiquetaMovil || 'Chat',
    disparador: D.disparador !== 'no', disparadorSeg: Math.max(3, num(D.disparadorSeg, 5)), ab: D.ab === 'si', abSeg: Math.max(3, num(D.abSeg, 5)),
    globo: D.globo || '¿Necesitas una cotización o ayuda con tu equipo? Escríbenos 👋', whatsapp: String(D.whatsapp || '').replace(/\D/g, ''), politica: /^https?:\/\//.test(D.politica || '') ? D.politica : '',
    ocultarSalesiq: D.ocultarSalesiq === 'si' || D.ocultarChats === 'si',
  };

  // ---------- Almacenamiento (si el navegador lo bloquea, funciona en memoria) ----------
  var mem = {};
  var LS = {
    get: function (k) { try { var v = window.localStorage.getItem(k); return v === null ? (mem[k] === undefined ? null : mem[k]) : v; } catch (e) { return mem[k] === undefined ? null : mem[k]; } },
    set: function (k, v) { mem[k] = String(v); try { window.localStorage.setItem(k, String(v)); } catch (e) { /* sin almacenamiento */ } },
    del: function (k) { delete mem[k]; try { window.localStorage.removeItem(k); } catch (e) { /* sin almacenamiento */ } },
  };
  var SS = {
    get: function (k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } },
  };

  // ---------- ¿Le toca a este visitante? ----------
  var qs = new URLSearchParams(location.search);
  if (qs.get('chat') === 'erp') LS.set('erp_chat_piloto', '1');
  if (qs.get('chat') === 'off') { LS.del('erp_chat_piloto'); LS.del('erp_chat_token'); }
  function activo() {
    if (LS.get('erp_chat_piloto') === '1' || CFG.modo === 'todos') return true;
    if (CFG.porcentaje > 0) {
      var g = LS.get('erp_chat_grupo');
      if (g === null) { g = String(Math.floor(Math.random() * 100)); LS.set('erp_chat_grupo', g); }
      return Number(g) < CFG.porcentaje;
    }
    return false;
  }
  // En celulares el chat no se muestra: ahí solo queda el botón de WhatsApp. data-movil="si" lo vuelve a habilitar.
  function esMovil() {
    var a = false; try { a = window.matchMedia('(max-width:749px)').matches; } catch (e) { a = false; }
    return a || window.innerWidth < 750;
  }
  if (esMovil() && D.movil !== 'si') return;
  if (!activo()) return;

  // ---------- Datos de la visita ----------
  function atribucion() {
    var o = {}, claves = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'gclid'], guardado = {};
    try { guardado = JSON.parse(SS.get('erp_chat_utm') || '{}') || {}; } catch (e) { guardado = {}; }
    var hay = false;
    claves.forEach(function (k) { var v = qs.get(k); if (v) { guardado[k] = v.slice(0, 300); hay = true; } });
    if (hay) SS.set('erp_chat_utm', JSON.stringify(guardado));
    claves.forEach(function (k) { if (guardado[k]) o[k] = guardado[k]; });
    return o;
  }
  function metaContenido(sel) { var el = document.querySelector(sel); return el ? (el.getAttribute('content') || el.getAttribute('href') || '') : ''; }
  function datosPagina() {
    var d = { pagina: location.href.slice(0, 500) };
    if (/\/products\//.test(location.pathname)) {
      d.producto_titulo = (metaContenido('meta[property="og:title"]') || document.title || '').slice(0, 200);
      d.producto_url = (metaContenido('link[rel="canonical"]') || location.origin + location.pathname).slice(0, 500);
    }
    return d;
  }
  function dispositivo() { return window.innerWidth < 750 ? 'movil' : 'escritorio'; }
  function dl(evento, extra) { try { window.dataLayer = window.dataLayer || []; var o = { event: evento }; for (var k in (extra || {})) o[k] = extra[k]; window.dataLayer.push(o); } catch (e) { /* sin GTM */ } }

  // ---------- Estado ----------
  var S = { token: LS.get('erp_chat_token'), ultimoId: 0, estado: null, paso: null, agente: null, cerrado: false, abierto: false, noLeidos: 0, ultimaActividad: Date.now(),
            cola: [], animando: false, pend: [], enviando: false, mensajeDicho: false, ultimoAutor: null, t0: 0 };
  var timer = null, rafScroll = 0;

  // ---------- DOM (Shadow DOM) ----------
  // Etiqueta propia (no un div) y display forzado: el tema de indexstore.cl trae «body > div:empty { display: none }» y un div cuyo contenido vive en el Shadow DOM cuenta como vacío (el widget quedaba oculto).
  var host = document.createElement('erp-chat');
  host.id = 'erp-chat-raiz';
  host.style.setProperty('display', 'block', 'important');
  var sh = host.attachShadow({ mode: 'open' });
  var ICONO = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>';
  sh.innerHTML = '<style>' + [
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    '.raiz{position:fixed;bottom:' + CFG.offY + 'px;' + (CFG.lado === 'izq' ? 'left' : 'right') + ':' + CFG.offX + 'px;z-index:2147483000;font-size:14px;line-height:1.4;color:#1f2937;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;text-align:left;font-style:normal;font-weight:400}', // lo heredable se fija aquí: así el tema del sitio no se filtra por la herencia del elemento anfitrión
    '[hidden]{display:none!important}',
    'button{font:inherit;cursor:pointer}',
    // Píldora tipo «Chat en línea» de SalesIQ: 34 px de alto, ícono + texto; el texto corto se usa en celular.
    '.burbuja{position:relative;height:40px;border-radius:20px;border:none;background:' + CFG.color + ';color:#fff;box-shadow:none;display:flex;align-items:center;gap:7px;padding:0 16px;font-size:13px;font-weight:600;white-space:nowrap;transition:transform .15s}',
    '.burbuja svg{display:none}.burbuja .t-m{display:none}',
    '@media (max-width:749px){.burbuja .t-d{display:none}.burbuja .t-m{display:inline}}',
    '.burbuja:hover{transform:translateY(-1px)}',
    '.burbuja:focus-visible,.min:focus-visible,.fin:focus-visible,.env:focus-visible,.foto:focus-visible,.chip:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}',
    '.badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;border-radius:10px;background:#dc2626;color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;padding:0 5px}',
    '.globo{position:absolute;bottom:52px;' + (CFG.lado === 'izq' ? 'left' : 'right') + ':0;width:320px;max-width:calc(100vw - 24px);background:#fff;border-radius:18px;box-shadow:0 14px 44px rgba(15,23,42,.38),0 0 0 1px rgba(15,23,42,.08);overflow:hidden;cursor:pointer;transform-origin:bottom ' + (CFG.lado === 'izq' ? 'left' : 'right') + ';animation:globoEntra .55s cubic-bezier(.2,1.5,.4,1) both,globoRebota .9s 1.1s ease-in-out 3}',
    '.globo .g-cab{background:' + CFG.color + ';color:#fff;padding:11px 40px 11px 14px;display:flex;gap:10px;align-items:center}',
    '.globo .g-av{width:34px;height:34px;border-radius:50%;background:#fff;color:' + CFG.color + ';display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;flex:none}',
    '.globo .g-n{display:block;font-size:14px;font-weight:700;line-height:1.2}',
    '.globo .g-st{display:flex;align-items:center;gap:5px;font-size:12px;opacity:.95}',
    '.globo .g-pt{width:8px;height:8px;border-radius:50%;background:#F97316;animation:latido 1.4s infinite}',
    '.globo .gt{padding:14px 16px 8px;font-size:15px;line-height:1.5;color:#111827}',
    '.globo .g-acc{padding:6px 16px 16px;display:flex;align-items:center;gap:10px}',
    '.globo .g-si{flex:1;background:#F97316;color:#fff;border:none;border-radius:11px;padding:11px 14px;font-weight:700;font-size:14px;cursor:pointer;box-shadow:0 3px 10px rgba(249,115,22,.45)}',
    '.globo .g-si:hover{background:#EA580C}',
    '.globo .g-no{background:none;border:none;color:#6b7280;font-size:13px;padding:8px 4px;cursor:pointer}',
    '.globo .x{position:absolute;top:8px;right:8px;border:none;background:none;font-size:22px;color:#fff;padding:2px 8px;line-height:1;opacity:.9;cursor:pointer}',
    // Para no tapar filtros ni texto de la página: «angosta» cuando el margen libre es menor que la ventana y «mini» (una línea junto al botón) cuando no hay margen.
    '.globo.angosta .g-cab{padding:9px 32px 9px 10px;gap:7px}.globo.angosta .g-av{width:28px;height:28px;font-size:11px}.globo.angosta .g-n{font-size:12.5px}.globo.angosta .g-st{font-size:11px}',
    '.globo.angosta .gt{padding:10px 11px 5px;font-size:13px;line-height:1.4}.globo.angosta .g-acc{padding:4px 11px 11px;gap:6px}.globo.angosta .g-si{padding:9px 6px;font-size:13px}.globo.angosta .g-no{font-size:12px}',
    '.globo.mini{bottom:0;width:max-content;height:40px;border-radius:20px;animation:globoEntra .55s cubic-bezier(.2,1.5,.4,1) both}',
    '.globo.mini:not([hidden]){display:flex;align-items:center}.globo.mini .g-cab,.globo.mini .g-acc{display:none}',
    '.globo.mini .gt{padding:0 0 0 15px;font-size:13.5px;font-weight:600;line-height:40px;white-space:nowrap}',
    '.globo.mini .x{position:static;order:2;color:#6b7280;font-size:20px;padding:4px 12px 4px 8px}',
    '.burbuja.llama{animation:anillo 1.6s infinite}',
    '@keyframes globoEntra{from{opacity:0;transform:translateY(26px) scale(.82)}to{opacity:1;transform:none}}',
    '@keyframes globoRebota{0%,100%{transform:translateY(0)}30%{transform:translateY(-9px)}60%{transform:translateY(0)}80%{transform:translateY(-3px)}}',
    '@keyframes latido{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.5);opacity:.55}}',
    '@keyframes anillo{0%{box-shadow:0 0 0 0 rgba(249,115,22,.65)}70%{box-shadow:0 0 0 14px rgba(249,115,22,0)}100%{box-shadow:0 0 0 0 rgba(249,115,22,0)}}',
    '.panel{position:absolute;bottom:52px;' + (CFG.lado === 'izq' ? 'left' : 'right') + ':0;width:361px;height:min(440px,calc(100vh - ' + (CFG.offY + 76) + 'px));background:#fff;border-radius:16px;box-shadow:0 10px 40px rgba(0,0,0,.28);display:flex;flex-direction:column;overflow:hidden;animation:sube .2s ease-out}',
    '.cab{background:' + CFG.color + ';color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '.cab .t{font-weight:700;font-size:15px}.cab .s{font-size:12px;opacity:.9}',
    '.cab .acc{display:flex;gap:2px}',
    '.min,.fin{background:none;border:none;color:#fff;width:32px;height:32px;border-radius:8px;font-size:18px;line-height:1;padding:0}',
    '.min:hover,.fin:hover{background:rgba(255,255,255,.18)}',
    '.cuerpo{flex:1;min-height:0;display:flex;flex-direction:column;background:#f6f7f9}',
    '.msgs{flex:1;min-height:0;overflow-y:auto;padding:12px 12px 4px;display:flex;flex-direction:column;gap:6px;overscroll-behavior:contain}',
    '.m{max-width:84%;padding:8px 12px;border-radius:14px;word-break:break-word;white-space:pre-wrap;animation:sube .18s ease-out}',
    '.m a{color:inherit;text-decoration:underline}',
    '.m img{display:block;max-width:100%;max-height:200px;border-radius:8px;margin-top:4px;background:#fff}',
    '.m.v{align-self:flex-end;background:' + CFG.color + ';color:#fff;border-bottom-right-radius:4px}',
    '.m.a,.m.b{align-self:flex-start;background:#fff;border:1px solid #e5e7eb;border-bottom-left-radius:4px}',
    '.m .q{font-size:11px;font-weight:700;color:#6b7280;margin-bottom:2px}',
    '.m.s{align-self:center;background:none;color:#6b7280;font-size:12px;text-align:center;padding:2px 0;max-width:95%}',
    '.m.pend{opacity:.6}',
    '.escribe{align-self:flex-start;background:#fff;border:1px solid #e5e7eb;border-radius:14px;border-bottom-left-radius:4px;padding:10px 14px;display:flex;gap:4px}',
    '.escribe i{width:7px;height:7px;border-radius:50%;background:#9ca3af;animation:pulso 1s infinite}.escribe i:nth-child(2){animation-delay:.15s}.escribe i:nth-child(3){animation-delay:.3s}',
    '.chips{padding:6px 12px 10px;display:flex;flex-wrap:wrap;gap:6px}',
    '.chip{border:1.5px solid ' + CFG.color + ';background:#fff;color:' + CFG.color + ';border-radius:999px;padding:6px 12px;font-size:13px;font-weight:600}',
    '.chip:hover{background:' + CFG.color + ';color:#fff}',
    '.chip.sec{border-color:#d1d5db;color:#4b5563;font-weight:500}',
    '.chip.sec:hover{background:#4b5563;color:#fff;border-color:#4b5563}',
    '.comp{border-top:1px solid #e5e7eb;background:#fff;padding:8px;display:flex;gap:6px;align-items:flex-end}',
    '.comp textarea{flex:1;resize:none;border:1.5px solid #d1d5db;border-radius:12px;padding:9px 11px;font-size:14px;max-height:96px;min-height:40px;outline:none;color:#111827;background:#fff}',
    '.comp textarea:focus{border-color:' + CFG.color + '}',
    '.env,.foto{border:none;border-radius:12px;height:40px;min-width:40px;display:flex;align-items:center;justify-content:center;padding:0 12px;font-weight:700}',
    '.env{background:' + CFG.color + ';color:#fff}.env:disabled{opacity:.5;cursor:default}',
    '.foto{background:#eef0f3;color:#374151;font-size:18px}',
    '.pre{padding:16px;display:flex;flex-direction:column;gap:10px;overflow-y:auto}',
    '.pre h3{margin:0;font-size:16px;color:#111827}.pre p{margin:0;color:#4b5563;font-size:13px}',
    '.pre label{font-size:12px;font-weight:600;color:#374151;display:block;margin-bottom:3px}',
    '.pre input[type=text]{width:100%;border:1.5px solid #d1d5db;border-radius:10px;padding:9px 11px;font-size:14px;outline:none;color:#111827;background:#fff}',
    '.pre input[type=text]:focus{border-color:' + CFG.color + '}',
    '.pre .trampa{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}',
    '.pre .ok{border:none;background:' + CFG.color + ';color:#fff;border-radius:10px;padding:11px;font-weight:700;font-size:14px}',
    '.pre .ok:disabled{opacity:.6}',
    '.pre .legal{font-size:11px;color:#6b7280}.pre .legal a{color:#6b7280}',
    '.err{color:#b91c1c;font-size:13px}',
    '.fin-chat{padding:12px;text-align:center;background:#fff;border-top:1px solid #e5e7eb}',
    '.fin-chat button{border:none;background:' + CFG.color + ';color:#fff;border-radius:10px;padding:10px 16px;font-weight:700;margin:2px 3px}',
    '.fin-chat .corr{background:#fff;color:' + CFG.color + ';border:1.5px solid ' + CFG.color + '}.fin-chat .corr:disabled{opacity:.6;cursor:default}',
    '.corr-msg{font-size:13px;color:#374151;margin:6px 0 4px}',
    '@keyframes sube{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}',
    '@keyframes pulso{0%,60%,100%{opacity:.3}30%{opacity:1}}',
    '@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}',
    // En celular se respetan los márgenes configurados (sirven para esquivar el botón de WhatsApp); el panel es una tarjeta que no tapa toda la pantalla.
    '@media (max-width:600px){.raiz{bottom:' + CFG.offY + 'px;' + (CFG.lado === 'izq' ? 'left' : 'right') + ':' + Math.min(CFG.offX, 24) + 'px}',
    '.panel{position:fixed;left:12px;right:12px;bottom:' + (CFG.offY + 52) + 'px;width:auto;height:min(62vh,470px);height:min(62dvh,470px)}',
    '.comp textarea{font-size:16px}.pre input[type=text]{font-size:16px}}',
  ].join('\n') + '</style>' +
  '<div class="raiz">' +
    '<div class="globo" hidden role="dialog" aria-label="Mensaje del asistente"><button class="x" type="button" aria-label="Cerrar aviso">×</button>' +
      '<div class="g-cab"><span class="g-av">IS</span><span><b class="g-n">Asistente IndexStore</b><span class="g-st"><i class="g-pt"></i>En línea ahora</span></span></div>' +
      '<div class="gt"></div><div class="g-acc"><button class="g-si" type="button">Sí, ayúdame</button><button class="g-no" type="button">Ahora no</button></div></div>' +
    '<section class="panel" role="dialog" aria-label="Chat con ' + CFG.titulo + '" hidden>' +
      '<div class="cab"><div><div class="t"></div><div class="s" aria-live="polite"></div></div>' +
        '<div class="acc"><button class="fin" type="button" title="Terminar el chat" aria-label="Terminar el chat" hidden>⏻</button><button class="min" type="button" title="Minimizar" aria-label="Minimizar el chat">–</button></div></div>' +
      '<div class="cuerpo">' +
        '<div class="msgs" aria-live="polite" hidden></div>' +
        '<div class="chips" hidden></div>' +
      '</div>' +
      '<div class="comp" hidden><input class="archivo" type="file" accept="image/*" hidden><button class="foto" type="button" title="Enviar una foto" aria-label="Enviar una foto">📷</button>' +
        '<textarea rows="1" maxlength="1000" placeholder="Escribe tu mensaje…" aria-label="Mensaje"></textarea><button class="env" type="button" aria-label="Enviar">Enviar</button></div>' +
      '<div class="fin-chat" hidden><div style="margin-bottom:8px;color:#4b5563">Este chat terminó.</div>' +
        '<button type="button" class="corr" hidden>Enviarme la conversación por correo</button><div class="corr-msg" role="status" hidden></div>' +
        '<button type="button" class="nuevo">Iniciar un nuevo chat</button></div>' +
    '</section>' +
    '<button class="burbuja" type="button" aria-label="Abrir el chat">' + ICONO + '<span class="t-d"></span><span class="t-m"></span><span class="badge" hidden></span></button>' +
  '</div>';
  var q = function (s) { return sh.querySelector(s); };
  var el = { globo: q('.globo'), gt: q('.gt'), panel: q('.panel'), t: q('.cab .t'), s: q('.cab .s'), fin: q('.fin'), min: q('.min'), pre: q('.pre'), msgs: q('.msgs'), chips: q('.chips'),
             comp: q('.comp'), txt: q('.comp textarea'), env: q('.env'), foto: q('.foto'), archivo: q('.archivo'), finChat: q('.fin-chat'), nuevo: q('.nuevo'), corr: q('.corr'), corrMsg: q('.corr-msg'), burbuja: q('.burbuja'), badge: q('.badge'),
           };
  el.t.textContent = CFG.titulo; el.gt.textContent = CFG.globo;
  q('.burbuja .t-d').textContent = CFG.etiqueta; q('.burbuja .t-m').textContent = CFG.etiquetaMovil;
  if (CFG.ocultarSalesiq) {
    var st = document.createElement('style'); st.setAttribute('data-erp-chat', '');
    st.textContent = 'shopify-chat,#zsiq_float,.zsiq_floatmain,#zsiq_chat_wrap,.zsiq-newfloat{display:none!important}'; // Shopify Inbox (el «Chat en línea» actual de la tienda) y SalesIQ
    (document.head || document.documentElement).appendChild(st);
  }

  // ---------- Utilidades de pantalla ----------
  function formato(texto) { // texto plano -> nodos (enlaces y *negrita*), sin innerHTML
    var f = document.createDocumentFragment();
    String(texto || '').split(/(https?:\/\/[^\s<]+)/g).forEach(function (parte, i) {
      if (i % 2 === 1) { var a = document.createElement('a'); a.href = parte; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = parte; f.appendChild(a); return; }
      parte.split(/(\*[^*\n]+\*)/g).forEach(function (p) {
        if (/^\*[^*\n]+\*$/.test(p)) { var b = document.createElement('b'); b.textContent = p.slice(1, -1); f.appendChild(b); } else if (p) f.appendChild(document.createTextNode(p));
      });
    });
    return f;
  }
  function bajar(forzar) {
    cancelAnimationFrame(rafScroll);
    rafScroll = requestAnimationFrame(function () {
      var m = el.msgs; if (forzar || m.scrollHeight - m.scrollTop - m.clientHeight < 140) m.scrollTop = m.scrollHeight;
    });
  }
  function nodoMensaje(m, pendiente) {
    var d = document.createElement('div');
    var clase = m.autor === 'visitante' ? 'v' : m.autor === 'agente' ? 'a' : m.autor === 'bot' ? 'b' : 's';
    d.className = 'm ' + clase + (pendiente ? ' pend' : '');
    if (clase === 'a' || clase === 'b') { var q1 = document.createElement('div'); q1.className = 'q'; q1.textContent = m.nombre || (clase === 'b' ? 'Asistente' : 'Ejecutivo'); d.appendChild(q1); }
    if (m.tipo === 'imagen' && m.adjunto && S.token) {
      var im = document.createElement('img'); im.alt = 'Foto enviada'; im.loading = 'lazy';
      im.src = API + '&adjunto=' + encodeURIComponent(m.adjunto) + '&token=' + encodeURIComponent(S.token); im.addEventListener('load', function () { bajar(false); }); d.appendChild(im);
    } else d.appendChild(formato(m.texto));
    if (m.imagen_url && /^https:\/\//.test(m.imagen_url)) { var ib = document.createElement('img'); ib.alt = ''; ib.src = m.imagen_url; ib.addEventListener('load', function () { bajar(false); }); d.appendChild(ib); }
    return d;
  }

  // ---------- Vistas ----------
  function vista() { // qué parte del panel se ve según el estado
    var enChat = !!S.token && !S.cerrado;      // conversación en curso
    var borrador = !S.token && !S.cerrado;     // todavía no empieza: se ve el saludo y las opciones; la conversación se crea con el primer mensaje
    el.msgs.hidden = false; if (borrador) pintarBorrador();
    el.comp.hidden = !(enChat || borrador); el.finChat.hidden = !S.cerrado; el.fin.hidden = !enChat;
    el.corr.hidden = !(S.cerrado && S.token && LS.get('erp_chat_correo') === '1' && !S.correoEnviado); // solo si dejó su correo
    pintarEstado(); pintarChips();
  }
  // Saludo local (igual al que manda el servidor al crear la conversación) y aviso de privacidad. No crea nada en el servidor hasta que la persona escribe o elige una opción.
  // Copia de SALUDOS_CTX de lib/chat-bot.js (el servidor manda el mismo texto al crear la conversación; hay una prueba que lo vigila).
  var SALUDOS_CTX = {"pantalla": "¡Hola! 👋 Veo que estás mirando pantallas para notebook. Para confirmarte que sea la compatible, ¿me indicas la *marca y el modelo* de tu equipo? Lo encuentras en la etiqueta de la parte trasera (donde dice \"model\"). También puedes enviarme una foto 📷", "bateria": "¡Hola! 👋 Veo que estás mirando baterías para notebook. Para confirmarte la compatibilidad, ¿me indicas la *marca y el modelo* de tu equipo? Si lo tienes a mano, dime también el código de tu batería actual (viene impreso en ella) o envíame una foto 📷", "cargador": "¡Hola! 👋 Veo que estás mirando cargadores para notebook. Para confirmarte cuál es, ¿me indicas la *marca y el modelo* de tu equipo? Si tienes a mano tu cargador actual, dime también su *voltaje (V), amperaje (A) y watts (W)*, que vienen en su etiqueta, o envíame una foto 📷", "repuesto": "¡Hola! 👋 Veo que estás buscando un repuesto. ¿Qué repuesto necesitas y para qué equipo? Indícame la *marca y el modelo* del notebook (está en la etiqueta de la parte trasera) o envíame una foto 📷", "servicio": "¡Hola! 👋 Veo que estás mirando nuestro servicio técnico. Cuéntame qué equipo es (*marca y modelo*) y qué le está pasando, y te oriento."};
  var SALUDO_GENERAL = '¡Hola! Somos del equipo de IndexStore. ¿Qué necesitas cotizar o resolver?';
  function contextoChat() { var t = tipoDePagina(); return t && SALUDOS_CTX[t] ? t : null; }
  var TIPOS_LOCAL = [['pantalla', 'Pantalla'], ['bateria', 'Batería'], ['cargador', 'Cargador'], ['otro_repuesto', 'Otro repuesto'], ['servicio_tecnico', 'Servicio técnico'], ['postventa', 'Mi pedido (postventa)'], ['otra', 'Otra consulta']];
  function pintarBorrador() {
    if (el.msgs.querySelector('.borrador')) return;
    el.msgs.textContent = '';
    var d = nodoMensaje({ autor: 'bot', texto: contextoChat() ? SALUDOS_CTX[contextoChat()] : SALUDO_GENERAL }, false); d.className += ' borrador'; el.msgs.appendChild(d);
    var n = document.createElement('div'); n.className = 'm s borrador'; n.textContent = 'Usaremos tus datos solo para atenderte.';
    if (CFG.politica) { var a = document.createElement('a'); a.href = CFG.politica; a.target = '_blank'; a.rel = 'noopener'; a.textContent = ' Ver política de privacidad.'; n.appendChild(a); }
    el.msgs.appendChild(n);
  }
  function pintarEstado() {
    var t = 'Empresas y personas · respondemos en minutos';
    if (S.cerrado) t = 'Chat finalizado';
    else if (S.estado === 'activo') t = S.agente && S.agente.nombre ? 'Te atiende ' + S.agente.nombre : 'Te atiende un ejecutivo';
    else if (S.estado === 'cola') t = 'Conectándote con un ejecutivo…';
    else if (S.estado === 'bot') t = 'Asistente de ' + CFG.titulo;
    el.s.textContent = t;
  }
  function pintarChips() {
    el.chips.textContent = '';
    var ultimo = S.ultimoMsg; var hay = false;
    if (!S.token && !S.cerrado) { // borrador: las opciones del saludo
      var ctxc = contextoChat();
      var lista = !ctxc ? TIPOS_LOCAL : ctxc === 'servicio' ? [['otra', 'Otra consulta']] : [['texto', 'No sé cuál es mi modelo'], ['otra', 'Otra consulta']]; // con la página como contexto, las opciones siguen esa línea
      lista.forEach(function (t) { var b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = t[1]; b.addEventListener('click', function () { enviar(t[0] === 'texto' ? { texto: t[1] } : { opcion: t[0], texto: t[1] }); }); el.chips.appendChild(b); });
      var e0 = document.createElement('button'); e0.type = 'button'; e0.className = 'chip sec'; e0.textContent = 'Hablar con un ejecutivo';
      e0.addEventListener('click', function () { enviar({ opcion: 'ejecutivo', texto: 'Quiero hablar con un ejecutivo' }); }); el.chips.appendChild(e0); el.chips.hidden = false; return;
    }
    if (!S.token || S.cerrado || S.animando || S.cola.length) { el.chips.hidden = true; return; }
    if (ultimo && ultimo.autor === 'bot' && ultimo.opciones && ultimo.opciones.length) {
      ultimo.opciones.forEach(function (o) { var b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = o.etiqueta; b.addEventListener('click', function () { enviar(o.id === 'texto' ? { texto: o.etiqueta } : { opcion: o.id, texto: o.etiqueta }); }); el.chips.appendChild(b); hay = true; });
    }
    if (S.estado === 'bot' && ['tipo', 'modelo', 'pedido', 'detalle', 'ia'].indexOf(S.paso) >= 0) {
      var e = document.createElement('button'); e.type = 'button'; e.className = 'chip sec'; e.textContent = 'Hablar con un ejecutivo';
      e.addEventListener('click', function () { enviar({ opcion: 'ejecutivo', texto: 'Quiero hablar con un ejecutivo' }); }); el.chips.appendChild(e); hay = true;
    }
    el.chips.hidden = !hay;
  }

  // ---------- Recepción de mensajes ----------
  // Los del asistente se muestran con un "escribiendo…" breve, uno tras otro, para que la conversación se sienta natural.
  function recibir(msgs, sinAnimar) {
    (msgs || []).forEach(function (m) {
      if (m.id <= S.ultimoId) return;
      S.ultimoId = m.id;
      if (m.autor === 'visitante') quitarPendiente(m);
      S.cola.push({ m: m, animar: !sinAnimar && m.autor === 'bot' });
    });
    S.ultimaActividad = Date.now();
    procesarCola();
  }
  function quitarPendiente(m) { var i = S.pend.findIndex(function (p) { return p.texto === m.texto; }); if (i >= 0) { var p = S.pend.splice(i, 1)[0]; if (p.nodo.parentNode) p.nodo.parentNode.removeChild(p.nodo); } }
  function procesarCola() {
    if (S.animando) return;
    var it = S.cola.shift();
    if (!it) { pintarChips(); return; }
    var mostrar = function () {
      S.animando = false;
      var n = nodoMensaje(it.m, false);
      // pendientes del visitante quedan siempre al final
      var ref = S.pend.length ? S.pend[0].nodo : null; el.msgs.insertBefore(n, ref); bajar(true);
      S.ultimoMsg = it.m; S.ultimoAutor = it.m.autor;
      if (!S.abierto && it.m.autor !== 'visitante' && it.m.autor !== 'sistema') { S.noLeidos++; pintarBadge(); }
      procesarCola();
    };
    if (it.animar && S.abierto) {
      S.animando = true; pintarChips();
      var tip = document.createElement('div'); tip.className = 'escribe'; tip.innerHTML = '<i></i><i></i><i></i>'; el.msgs.appendChild(tip); bajar(true);
      var ms = Math.min(1400, 450 + String(it.m.texto || '').length * 9);
      setTimeout(function () { if (tip.parentNode) tip.parentNode.removeChild(tip); mostrar(); }, ms);
    } else mostrar();
  }
  function pintarBadge() { el.badge.hidden = S.noLeidos <= 0; el.badge.textContent = S.noLeidos > 9 ? '9+' : String(S.noLeidos); }
  function aplicarRespuesta(j, sinAnimar) {
    if (!j) return;
    if (j.estado) { S.estado = j.estado; S.paso = j.paso || S.paso; }
    S.agente = j.agente || S.agente; if (S.estado !== 'activo') S.agente = null;
    recibir(j.mensajes, sinAnimar);
    if (j.cerrado) cerrarSesionLocal();
    pintarEstado();
  }
  function cerrarSesionLocal() { // la conversación terminó: se conserva el token en memoria solo para seguir viendo las fotos
    S.cerrado = true; LS.del('erp_chat_token'); detener();
    vista();
  }
  function olvidarSesion() { // el servidor ya no la conoce: se vuelve al formulario
    detener(); LS.del('erp_chat_token'); S.token = null; S.cerrado = false; S.estado = null; S.paso = null; S.ultimoMsg = null; S.cola = []; S.pend = []; el.msgs.textContent = ''; S.t0 = Date.now(); vista();
  }

  // ---------- Red ----------
  function llamar(accion, cuerpo, limiteMs) { // límite de espera: la IA puede tardar unos segundos, pero no se deja al visitante esperando para siempre
    var c = cuerpo || {}; c.accion = accion;
    var ctl = typeof AbortController === 'function' ? new AbortController() : null, t = ctl ? setTimeout(function () { ctl.abort(); }, limiteMs || 50000) : null;
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c), signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (t) clearTimeout(t); return { ok: r.ok, status: r.status, j: j }; }); })
      .catch(function (e) { if (t) clearTimeout(t); throw e; });
  }
  function errorRed(msg) {
    var d = document.createElement('div'); d.className = 'm s';
    d.textContent = msg || 'No pudimos conectar el chat.';
    if (CFG.whatsapp) { d.appendChild(document.createTextNode(' Escríbenos por ')); var a = document.createElement('a'); a.href = 'https://wa.me/' + CFG.whatsapp; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'WhatsApp'; d.appendChild(a); d.appendChild(document.createTextNode('.')); }
    el.msgs.appendChild(d); bajar(true);
  }

  // ---------- Sondeo (sin websockets: consulta cada pocos segundos, más lento cuando no hay nada en juego) ----------
  function intervalo() {
    var ociosa = Date.now() - S.ultimaActividad;
    if (document.hidden) return 20000;
    if (!S.abierto) return 15000;
    if (S.estado === 'cola') return 3000; // el sondeo del visitante también hace de reloj de la cola
    return ociosa > 300000 ? 20000 : ociosa > 60000 ? 8000 : 3000;
  }
  function programar() { clearTimeout(timer); if (!S.token || S.cerrado) return; timer = setTimeout(sondear, intervalo()); }
  function detener() { clearTimeout(timer); timer = null; }
  function sondear() {
    if (!S.token || S.cerrado) return;
    var cuerpo = { token: S.token, desde: S.ultimoId }; var p = datosPagina(); for (var k in p) cuerpo[k] = p[k];
    llamar('leer', cuerpo).then(function (r) {
      if (r.status === 404) { olvidarSesion(); return; }
      if (r.ok) aplicarRespuesta(r.j, false);
    }).catch(function () { /* se reintenta en el siguiente ciclo */ }).then(programar);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.token && !S.cerrado) { clearTimeout(timer); sondear(); } });

  // ---------- Acciones ----------
  // Crea la conversación (sin pedir nombre) y sigue con lo que la persona quería hacer (cb): enviar su primer mensaje, una opción o una foto.
  function empezar(cb) {
    if (S.iniciando) return; S.iniciando = true;
    var espera = Math.max(0, 1300 - (Date.now() - S.t0)); // el servidor descarta a quien "escribe" en menos de 1,2 s desde que abrió el chat (robots)
    setTimeout(function () {
      var cuerpo = { t: Date.now() - S.t0, web: '', dispositivo: dispositivo(), referrer: (document.referrer || '').slice(0, 300) };
      var p = datosPagina(); for (var k in p) cuerpo[k] = p[k]; var at = atribucion(); for (var k2 in at) cuerpo[k2] = at[k2];
      var cx = contextoChat(); if (cx) cuerpo.ctx_tipo = cx; // el servidor responde con el saludo y la pregunta de esa página
      var tp = tipoDePagina(); if (tp) cuerpo.pag_tipo = tp; if (SS.get('erp_chat_via_aviso')) cuerpo.desde_aviso = 'si';
      if (enPrueba(tp)) { cuerpo.ab_variante = varianteAB(); cuerpo.ab_tipo = tp; } // la conversación cuenta para la prueba A/B
      var fallo = function (msg) { S.iniciando = false; errorRed(msg || 'No pudimos conectar el chat. Intenta de nuevo.'); };
      llamar('iniciar', cuerpo).then(function (r) {
        if (!r.ok || r.j.error || !r.j.token) { fallo(r.j && r.j.error); return; }
        LS.del('erp_chat_correo'); LS.set('erp_chat_token', r.j.token);
        S.token = r.j.token; S.cerrado = false; S.ultimoId = 0; S.cola = []; S.pend = []; S.mensajeDicho = false; S.ultimoMsg = null; S.correoEnviado = false; el.corrMsg.hidden = true; el.msgs.textContent = '';
        S.iniciando = false; dl('erp_chat_iniciado');
        vista(); aplicarRespuesta(r.j, true); programar(); cb();
      }).catch(function () { fallo('No pudimos conectar el chat. Revisa tu conexión e intenta de nuevo.'); });
    }, espera);
  }
  function enviar(o) {
    if (S.cerrado || S.enviando || S.iniciando) return;
    var texto = (o && o.texto !== undefined ? o.texto : el.txt.value).trim();
    if (!texto) return;
    if (!S.token) { empezar(function () { enviar(o); }); return; }
    S.enviando = true;
    var cuerpo = { token: S.token, desde: S.ultimoId }; var p = datosPagina(); for (var k in p) cuerpo[k] = p[k];
    if (o && o.opcion) cuerpo.opcion = o.opcion; else cuerpo.texto = texto;
    var nodo = nodoMensaje({ autor: 'visitante', texto: texto }, true); el.msgs.appendChild(nodo); bajar(true);
    S.pend.push({ texto: texto, nodo: nodo });
    if (!o) { el.txt.value = ''; ajustar(); }
    el.chips.hidden = true; S.ultimaActividad = Date.now(); S.ultimoMsg = null;
    if (!S.mensajeDicho && !(o && o.opcion)) { S.mensajeDicho = true; dl('erp_chat_mensaje'); }
    // Con el asistente la respuesta puede tardar unos segundos (consulta el catálogo): se muestra "escribiendo…" desde que se envía y no se repite la animación al llegar.
    var espera = S.estado === 'bot' ? mostrarEspera() : null;
    var quitar = function () { quitarEspera(espera); };
    llamar('enviar', cuerpo).then(function (r) {
      S.enviando = false; quitar();
      if (r.status === 404) { olvidarSesion(); return; }
      if (!r.ok || r.j.error) { if (nodo.parentNode) nodo.parentNode.removeChild(nodo); S.pend = S.pend.filter(function (x) { return x.nodo !== nodo; }); errorRed(r.j && r.j.error); pintarChips(); return; }
      aplicarRespuesta(r.j, !!espera); clearTimeout(timer); programar();
    }).catch(function () { S.enviando = false; quitar(); if (nodo.parentNode) nodo.parentNode.removeChild(nodo); S.pend = S.pend.filter(function (x) { return x.nodo !== nodo; }); errorRed('No pudimos enviar tu mensaje. Revisa tu conexión.'); pintarChips(); });
  }
  function mostrarEspera() { var t = document.createElement('div'); t.className = 'escribe'; t.innerHTML = '<i></i><i></i><i></i>'; el.msgs.appendChild(t); bajar(true); return t; }
  function quitarEspera(t) { if (t && t.parentNode) t.parentNode.removeChild(t); }
  function reducirImagen(file) { // la foto se reduce antes de subirla (el servidor acepta hasta 3 MB)
    return new Promise(function (ok, mal) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var k = Math.min(1, 1600 / Math.max(im.width, im.height)), c = document.createElement('canvas');
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); ok(c.toDataURL('image/jpeg', 0.85));
      };
      im.onerror = function () { URL.revokeObjectURL(url); mal(new Error('No pudimos leer esa imagen')); };
      im.src = url;
    });
  }
  function subirFoto(arch) {
    var f = arch || (el.archivo.files && el.archivo.files[0]); el.archivo.value = ''; if (!f || S.cerrado || S.iniciando) return;
    if (!S.token) { empezar(function () { subirFoto(f); }); return; }
    el.foto.disabled = true;
    reducirImagen(f).then(function (datos) { return llamar('adjunto', { token: S.token, desde: S.ultimoId, nombre: f.name.replace(/\.[^.]+$/, '') + '.jpg', datos: datos }); })
      .then(function (r) { if (!r.ok || r.j.error) { errorRed(r.j && r.j.error); return; } aplicarRespuesta(r.j, false); clearTimeout(timer); programar(); })
      .catch(function (e) { errorRed(e && e.message); }).then(function () { el.foto.disabled = false; });
  }
  function terminar() {
    if (!S.token || S.cerrado) return;
    if (!window.confirm('¿Terminar esta conversación?')) return;
    var t = S.token;
    llamar('cerrar', { token: t }).catch(function () {}).then(function () { cerrarSesionLocal(); });
  }
  function ajustar() { el.txt.style.height = 'auto'; el.txt.style.height = Math.min(el.txt.scrollHeight, 96) + 'px'; }

  // ---------- Disparador automático (solo escritorio) ----------
  // A los N segundos en una página sale un aviso según lo que la persona está mirando (como el disparador de SalesIQ).
  // Reglas: una vez por tipo de página y visita, máximo 3 por visita, nunca si ya abrió el chat o cerró un aviso (×) en esta visita.
  var MENSAJES_DISPARADOR = {
    cargador: 'Si tienes dudas con el cargador, revisa siempre el voltaje (V) y el amperaje (A) de tu equipo. Escríbenos y te confirmamos cuál es 👋',
    bateria: '¿Buscas una batería? Dime la marca y el modelo de tu notebook (o el código de la batería) y te confirmo si es compatible 👋',
    pantalla: '¿Buscas una pantalla? Envíanos el modelo de tu equipo y te confirmamos tamaño, resolución y conector 👋',
    repuesto: '¿Buscas el repuesto exacto para tu equipo? Dime marca y modelo y te confirmo la compatibilidad 👋',
    servicio: '¿Tu equipo necesita reparación? Cuéntanos qué le pasa y te orientamos 👋',
    producto: '¿Tienes dudas con este producto? Escríbenos y te ayudamos a elegir el correcto 👋',
  };
  function tipoDePagina() {
    var ruta = ''; try { ruta = decodeURIComponent(location.pathname); } catch (e) { ruta = location.pathname; }
    if (/^\/(cart|checkout|account|checkouts|orders|password)(\/|$)/.test(ruta)) return null; // páginas de compra/cuenta: sin avisos
    var h1 = document.querySelector('h1'), t = (ruta + ' ' + (metaContenido('meta[property="og:title"]') || '') + ' ' + (h1 ? h1.textContent : '')).toLowerCase();
    t = t.normalize ? t.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : t;
    if (/cargador|charger|adaptador|fuente-de-poder|fuente de poder/.test(t)) return 'cargador';
    if (/bateri/.test(t)) return 'bateria';
    if (/pantalla|display|\blcd\b|\bled\b|screen/.test(t)) return 'pantalla';
    if (/servicio.?tecnico|reparaci|reparar|diagnostic|mantencion/.test(t)) return 'servicio';
    if (/teclado|bisagra|carcasa|disco|ssd|memoria|\bram\b|ventilador|cooler/.test(t)) return 'repuesto';
    if (/\/products\//.test(ruta)) return 'producto';
    return 'general';
  }
  function estadoDisparador() { try { return JSON.parse(SS.get('erp_chat_disp') || '{}') || {}; } catch (e) { return {}; } }
  // Prueba A/B (baterías): cada visitante queda en A (control, 10 s) o B (5 s) para siempre en ese navegador. Los eventos permiten medir visitas, avisos y clics por variante.
  function idVisitante() {
    var v = LS.get('erp_chat_vid');
    if (!v || !/^[0-9a-f]{12,40}$/.test(v)) { v = ''; for (var i = 0; i < 24; i++) v += Math.floor(Math.random() * 16).toString(16); LS.set('erp_chat_vid', v); }
    return v;
  }
  function varianteAB() {
    var v = LS.get('erp_chat_ab');
    if (v !== 'A' && v !== 'B') { v = Math.random() < 0.5 ? 'A' : 'B'; LS.set('erp_chat_ab', v); }
    return v;
  }
  function enPrueba(tipo) { return CFG.ab && tipo === 'bateria'; }
  // Se cuenta en todas las páginas con aviso (visita / aviso visto / clic); en baterías además lleva la variante A o B, en el resto «-».
  // Los robots que recorren el sitio ejecutan el chat y contaban como visitantes. Solo se mide a quien interactúa como persona (mueve el puntero, toca, escribe o usa la rueda);
  // lo que pase antes queda en espera y se envía con esa primera señal. El aviso se muestra igual a todos: esto solo afecta a las cifras.
  var SENALES = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];
  var ROBOT = !!navigator.webdriver || /bot\b|crawl|spider|headless|lighthouse|pagespeed|slurp/i.test(navigator.userAgent || '');
  var humano = false, enEspera = [];
  function senalHumana(ev) {
    if (humano || ROBOT || !ev.isTrusted) return; // los eventos inventados por un programa no cuentan
    humano = true;
    SENALES.forEach(function (n) { window.removeEventListener(n, senalHumana, true); });
    enEspera.splice(0).forEach(function (p) { eventoAB(p[0], p[1]); });
  }
  if (!ROBOT) SENALES.forEach(function (n) { window.addEventListener(n, senalHumana, { capture: true, passive: true }); });
  function eventoAB(evento, tipo) {
    if (!tipo || ROBOT) return;
    if (!humano) { enEspera.push([evento, tipo]); return; }
    if (SS.get('erp_chat_ev_' + evento + '_' + tipo)) return;
    SS.set('erp_chat_ev_' + evento + '_' + tipo, '1'); // una vez por visita al sitio y tipo de página; el servidor además deduplica por visitante y día
    try { llamar('evento', { evento: evento, humano: '1', visitante: idVisitante(), variante: enPrueba(tipo) ? varianteAB() : '-', tipo_pagina: tipo, pagina: location.pathname.slice(0, 300) }, 8000).catch(function () {}); } catch (e) { /* sin red: no importa */ }
  }
  function verGlobo(si) { el.globo.hidden = !si; el.burbuja.classList.toggle('llama', !!si); if (si) colocarGlobo(); }
  // La ventana del aviso usa solo el margen libre junto al contenido de la página, para no tapar filtros ni texto. Si ese margen no alcanza, queda en una línea junto al botón.
  var VENTANA_MIN = 215, VENTANA_MAX = 320;
  var MENSAJES_CORTOS = { cargador: '¿Te ayudo con tu cargador? 👋', bateria: '¿Te ayudo con tu batería? 👋', pantalla: '¿Te ayudo con tu pantalla? 👋', repuesto: '¿Buscas un repuesto? 👋',
    servicio: '¿Tu equipo necesita arreglo? 👋', producto: '¿Dudas con este producto? 👋' };
  // Píxeles libres entre el borde de la pantalla (del lado del chat) y el primer texto o campo de la página.
  function margenLibre() {
    var izq = CFG.lado === 'izq', ancho = document.documentElement.clientWidth, min = ancho;
    var base = document.querySelector('main') || document.body;
    function medir(r, nodo) {
      if (r.width < 8 || r.height < 8 || r.right <= 0 || r.left >= ancho) return;
      var d = izq ? r.left : ancho - r.right;
      if (d >= 0 && d < min && (!nodo.checkVisibility || nodo.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) min = d;
    }
    var campos = base.querySelectorAll('input:not([type=hidden]),select,textarea');
    for (var i = 0; i < campos.length; i++) medir(campos[i].getBoundingClientRect(), campos[i]);
    var paseo = document.createTreeWalker(base, 4 /* solo texto */), rango = document.createRange(), n, vistos = 0;
    while ((n = paseo.nextNode()) && vistos < 4000) {
      var p = n.parentNode;
      if (!n.nodeValue.trim() || /^(SCRIPT|STYLE|NOSCRIPT|OPTION|TEMPLATE)$/i.test(p.nodeName) || p.offsetWidth <= 2) continue; // lo oculto solo para lectores de pantalla no cuenta
      vistos++; rango.selectNodeContents(n); medir(rango.getBoundingClientRect(), p);
    }
    return min;
  }
  function colocarGlobo() {
    if (el.globo.hidden) return;
    var g = el.globo, tipo = g.getAttribute('data-tipo') || '', b = el.burbuja.getBoundingClientRect(), izq = CFG.lado === 'izq';
    var libre = 0;
    try { libre = margenLibre() - (izq ? b.left : document.documentElement.clientWidth - b.right) - 10; } catch (e) { libre = 0; }
    var mini = libre < VENTANA_MIN, lado = izq ? 'left' : 'right';
    g.classList.toggle('mini', mini); g.classList.toggle('angosta', !mini && libre < 290);
    g.style.width = mini ? '' : Math.floor(Math.min(VENTANA_MAX, libre)) + 'px';
    g.style[lado] = mini ? Math.ceil(b.width) + 8 + 'px' : '0px';
    el.gt.textContent = mini ? MENSAJES_CORTOS[tipo] || '¿Te ayudo en algo? 👋' : MENSAJES_DISPARADOR[tipo] || CFG.globo;
  }
  window.addEventListener('resize', colocarGlobo);
  function descartarGlobo() { verGlobo(false); var ed = estadoDisparador(); ed.cerrado = true; SS.set('erp_chat_disp', JSON.stringify(ed)); }
  function programarDisparador() {
    if (!CFG.disparador) return;
    var tipo = tipoDePagina(); if (!tipo) return;
    var variante = enPrueba(tipo) ? varianteAB() : '';
    var segundos = variante === 'B' ? CFG.abSeg : CFG.disparadorSeg;
    eventoAB('visita', tipo);
    setTimeout(function esperar() {
      if (document.visibilityState === 'hidden') { setTimeout(esperar, 2000); return; } // solo cuenta el tiempo con la pestaña a la vista
      var e = estadoDisparador(); e.vistos = e.vistos || [];
      if (S.abierto || S.token || e.abierto || e.cerrado || e.vistos.length >= 3 || e.vistos.indexOf(tipo) >= 0) return;
      el.globo.setAttribute('data-tipo', tipo); verGlobo(true); // verGlobo lo ubica y pone el texto según el espacio libre
      e.vistos.push(tipo); SS.set('erp_chat_disp', JSON.stringify(e));
      dl('erp_chat_disparador', { chat_tipo_pagina: tipo, chat_variante: variante, chat_segundos: segundos });
      eventoAB('visto', tipo);
    }, segundos * 1000);
  }

  // ---------- Abrir / cerrar ----------
  function abrir() {
    S.abierto = true; el.panel.hidden = false; if (!el.globo.hidden) { var tg = el.globo.getAttribute('data-tipo') || ''; dl('erp_chat_disparador_clic', { chat_tipo_pagina: tg, chat_variante: enPrueba(tg) ? varianteAB() : '' }); eventoAB('clic', tg); SS.set('erp_chat_via_aviso', '1'); } verGlobo(false); var ed = estadoDisparador(); ed.abierto = true; SS.set('erp_chat_disp', JSON.stringify(ed)); LS.set('erp_chat_abierto', '1');
    S.noLeidos = 0; pintarBadge(); el.burbuja.setAttribute('aria-label', 'Minimizar el chat');
    if (!S.token) { S.cerrado = false; S.t0 = Date.now(); }
    vista(); if (S.token && !S.cerrado) { bajar(true); setTimeout(function () { el.txt.focus(); }, 60); clearTimeout(timer); sondear(); } else if (!S.token) setTimeout(function () { el.txt.focus(); }, 60);
  }
  function minimizar() { S.abierto = false; el.panel.hidden = true; LS.set('erp_chat_abierto', '0'); el.burbuja.setAttribute('aria-label', 'Abrir el chat'); programar(); }
  el.burbuja.addEventListener('click', function () { S.abierto ? minimizar() : abrir(); });
  el.min.addEventListener('click', minimizar);
  el.fin.addEventListener('click', terminar);
  el.env.addEventListener('click', function () { enviar(); });
  el.txt.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(); } });
  el.txt.addEventListener('input', ajustar);
  el.foto.addEventListener('click', function () { el.archivo.click(); });
  el.archivo.addEventListener('change', function () { subirFoto(); });
  el.corr.addEventListener('click', function () {
    if (!S.token) return;
    el.corr.disabled = true; el.corrMsg.hidden = false; el.corrMsg.textContent = 'Enviando…';
    llamar('transcripcion', { token: S.token }, 25000).then(function (r) {
      if (r.ok && !r.j.error) { S.correoEnviado = true; el.corr.hidden = true; el.corrMsg.textContent = 'Listo, te enviamos la conversación a tu correo.'; return; }
      el.corr.disabled = false; el.corrMsg.textContent = (r.j && r.j.error) || 'No pudimos enviarla. Intenta de nuevo.';
    }).catch(function () { el.corr.disabled = false; el.corrMsg.textContent = 'No pudimos enviarla. Revisa tu conexión.'; });
  });
  el.nuevo.addEventListener('click', function () { S.token = null; S.cerrado = false; S.correoEnviado = false; el.corrMsg.hidden = true; S.estado = null; S.paso = null; S.ultimoMsg = null; el.msgs.textContent = ''; S.t0 = Date.now(); vista(); setTimeout(function () { el.txt.focus(); }, 60); });
  q('.globo .x').addEventListener('click', function (e) { e.stopPropagation(); descartarGlobo(); });
  q('.globo .g-no').addEventListener('click', function (e) { e.stopPropagation(); descartarGlobo(); });
  el.globo.addEventListener('click', abrir);
  sh.addEventListener('keydown', function (e) { if (e.key === 'Escape' && S.abierto) { minimizar(); el.burbuja.focus(); } });
  document.addEventListener('click', function (e) { var t = e.target && e.target.closest ? e.target.closest('[data-erp-chat]') : null; if (t) { e.preventDefault(); abrir(); } });
  window.ERPChat = { abrir: abrir, cerrar: minimizar };

  // ---------- Arranque ----------
  function arrancar() {
    document.body.appendChild(host);
    pintarEstado();
    if (S.token) { // conversación en curso: se recupera y, si ya terminó, se descarta
      var cuerpo = { token: S.token, desde: 0 }; var p = datosPagina(); for (var k in p) cuerpo[k] = p[k];
      llamar('leer', cuerpo).then(function (r) {
        if (r.status === 404 || !r.ok) { S.token = null; LS.del('erp_chat_token'); vista(); return; }
        if (r.j.cerrado) { S.token = null; LS.del('erp_chat_token'); vista(); return; }
        vista(); aplicarRespuesta(r.j, true); programar();
        if (LS.get('erp_chat_abierto') === '1' && window.innerWidth > 600) abrir();
      }).catch(function () { vista(); });
    } else {
      vista();
    }
    programarDisparador(); // si hay una conversación en curso no sale (se revisa al cumplirse el tiempo)
  }
  if (document.body) arrancar(); else document.addEventListener('DOMContentLoaded', arrancar);
})();
