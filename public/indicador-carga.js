// public/indicador-carga.js
// Indicador de carga para TODAS las páginas del ERP: cuando una consulta a /api/... demora, aparece arriba una barra fina que avanza y, a la derecha, una
// ruedita con "Actualizando…" (o "Guardando…" si lo que espera es un cambio), para que se sepa que hay que esperar. Se instala sola envolviendo fetch:
// las páginas no tienen que llamarlo. Va en el <head> de cada página, antes de sus propios scripts.
//   - Solo se muestra si la espera pasa de 0,5 s (las consultas rápidas no parpadean) y se queda un instante al terminar (para que no titile).
//   - No cuenta las consultas por detrás de sondeo-activo.js (se refrescan solas cada tanto) ni las que pidan { sinIndicador: true } en el segundo
//     argumento de fetch.
//   - Una página que ya tiene su propia ruedita (como Metas de venta) pone data-carga-propia en <html>: ahí solo se muestra la barra de arriba.
(function () {
  if (window.__indicadorCarga || typeof window.fetch !== 'function') return;
  window.__indicadorCarga = true;

  var RETRASO_MOSTRAR_MS = 500, RETRASO_OCULTAR_MS = 250;
  var pendientes = 0, escrituras = 0, tMostrar = null, tOcultar = null, barra = null, pastilla = null, texto = null;

  var css = document.createElement('style');
  css.textContent =
    '.ic-barra{position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483000;overflow:hidden;pointer-events:none;opacity:0;transition:opacity .2s;}' +
    '.ic-barra.on{opacity:1;}' +
    '.ic-barra::before{content:"";position:absolute;top:0;bottom:0;left:0;width:35%;background:var(--primary,#0d6efd);border-radius:0 3px 3px 0;animation:ic-desliza 1.1s ease-in-out infinite;}' +
    '@keyframes ic-desliza{0%{transform:translateX(-100%);}100%{transform:translateX(300%);}}' +
    '.ic-pastilla{position:fixed;top:12px;right:14px;z-index:2147483000;display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;background:#fff;color:#374151;' +
    'border:1px solid rgba(0,0,0,.12);box-shadow:0 2px 10px rgba(0,0,0,.12);font:600 12px/1 "Space Grotesk",system-ui,sans-serif;pointer-events:none;opacity:0;transform:translateY(-6px);transition:opacity .2s,transform .2s;}' +
    '.ic-pastilla.on{opacity:1;transform:none;}' +
    '.ic-rueda{width:14px;height:14px;border:2px solid rgba(0,0,0,.15);border-top-color:var(--primary,#0d6efd);border-radius:50%;animation:ic-giro .7s linear infinite;flex:none;}' +
    '@keyframes ic-giro{to{transform:rotate(360deg);}}' +
    '@media (prefers-reduced-motion:reduce){.ic-rueda{animation-duration:1.8s;}.ic-barra::before{animation-duration:2.4s;}}' +
    '@media print{.ic-barra,.ic-pastilla{display:none;}}';
  document.head.appendChild(css);

  function armar() {
    if (barra) return;
    barra = document.createElement('div'); barra.className = 'ic-barra'; barra.setAttribute('aria-hidden', 'true');
    pastilla = document.createElement('div'); pastilla.className = 'ic-pastilla'; pastilla.setAttribute('role', 'status'); pastilla.setAttribute('aria-live', 'polite');
    var rueda = document.createElement('span'); rueda.className = 'ic-rueda'; rueda.setAttribute('aria-hidden', 'true');
    texto = document.createElement('span');
    pastilla.appendChild(rueda); pastilla.appendChild(texto);
    document.body.appendChild(barra); document.body.appendChild(pastilla);
  }
  function mostrar() {
    tMostrar = null;
    if (!pendientes || !document.body) return;
    armar();
    texto.textContent = escrituras > 0 ? 'Guardando…' : 'Actualizando…';
    barra.classList.add('on');
    if (!document.documentElement.hasAttribute('data-carga-propia')) pastilla.classList.add('on');
  }
  function ocultar() {
    tOcultar = null;
    if (pendientes || !barra) return;
    barra.classList.remove('on'); pastilla.classList.remove('on');
  }
  function alta(escritura) {
    pendientes++; if (escritura) escrituras++;
    if (tOcultar) { clearTimeout(tOcultar); tOcultar = null; }
    if (!tMostrar && !(barra && barra.classList.contains('on'))) tMostrar = setTimeout(mostrar, RETRASO_MOSTRAR_MS);
    else if (barra && barra.classList.contains('on') && texto) texto.textContent = escrituras > 0 ? 'Guardando…' : 'Actualizando…';
  }
  function baja(escritura) {
    pendientes = Math.max(0, pendientes - 1); if (escritura) escrituras = Math.max(0, escrituras - 1);
    if (pendientes) return;
    if (tMostrar) { clearTimeout(tMostrar); tMostrar = null; }
    if (barra && barra.classList.contains('on') && !tOcultar) tOcultar = setTimeout(ocultar, RETRASO_OCULTAR_MS);
  }

  var original = window.fetch.bind(window);
  window.fetch = function (entrada, opciones) {
    var url = '';
    try { url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || String(entrada); } catch (e) { /* sin url */ }
    var esApi = /^(\/api\/|https?:\/\/[^\/]*\/api\/)/.test(url) && (url.charAt(0) === '/' || url.indexOf(location.origin) === 0);
    var callado = (opciones && opciones.sinIndicador) || window.__sondeoEnCurso;
    if (!esApi || callado) return original(entrada, opciones);
    var metodo = String((opciones && opciones.method) || (entrada && entrada.method) || 'GET').toUpperCase();
    var escritura = metodo !== 'GET' && metodo !== 'HEAD';
    var p = original(entrada, opciones);
    alta(escritura);
    var fin = function () { baja(escritura); };
    p.then(fin, fin);
    return p;
  };
})();
