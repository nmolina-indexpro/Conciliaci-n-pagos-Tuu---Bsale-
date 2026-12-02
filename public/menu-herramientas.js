// /public/menu-herramientas.js
// Menú desplegable de la tuerca (⚙) en la esquina izquierda del header:
// Usuarios, Ayuda, Guía de uso, Cerrar sesión. Compartido por todas las
// páginas del panel -- "Cerrar sesión" y "Reportar error" (este último
// ahora vive en el desplegable Soporte del nav) se sacaron del header
// derecho para no repetir dos zonas de "acciones de cuenta" distintas.
// También maneja los desplegables agrupados del nav principal (Finanzas,
// Compras, Comercial, Soporte, ver .nav-dropdown-menu en responsive.css) --
// mismo mecanismo (clase "abierto", cierre al clickear afuera o con
// Escape), generalizado por id para no repetir la lógica de apertura/cierre.
function cerrarTodosLosDesplegables(){
  document.querySelectorAll('.menu-herramientas.abierto, .nav-dropdown-menu.abierto').forEach(m => m.classList.remove('abierto'));
}
function toggleMenuHerramientas(ev){
  if(ev) ev.stopPropagation();
  const menu = document.getElementById('menuHerramientas');
  if(!menu) return;
  const yaAbierto = menu.classList.contains('abierto');
  cerrarTodosLosDesplegables();
  if(!yaAbierto) menu.classList.add('abierto');
}
// .page-nav tiene overflow-x:auto (scroll horizontal en mobile) -- por la
// regla de CSS que hace que "overflow-x no-visible + overflow-y visible"
// se recalcule como "auto" en ambos ejes, el desplegable quedaba recortado
// verticalmente y era invisible aunque la clase "abierto" sí se aplicaba
// bien (bug real: el estado cambiaba pero no se veía nada en pantalla).
// Se saca el menú del flujo de .page-nav la primera vez que se abre --
// pasa a colgar directo de <body> como position:fixed, posicionado a mano
// bajo el botón que lo abrió, así ningún overflow de un ancestro lo recorta.
function toggleNavDropdown(ev, id){
  if(ev) ev.stopPropagation();
  const menu = document.getElementById(id);
  if(!menu) return;
  const yaAbierto = menu.classList.contains('abierto');
  cerrarTodosLosDesplegables();
  if(yaAbierto) return;

  const boton = ev ? ev.currentTarget : menu.previousElementSibling;
  if(menu.parentElement !== document.body) document.body.appendChild(menu);
  const rect = (boton || menu).getBoundingClientRect();
  menu.style.position = 'fixed';
  menu.style.top = `${rect.bottom + 6}px`;
  menu.style.left = `${rect.left}px`;
  menu.classList.add('abierto');
  // En pantallas angostas el menú no debe salirse por la derecha.
  const maxLeft = window.innerWidth - menu.offsetWidth - 8;
  menu.style.left = `${Math.max(8, Math.min(rect.left, maxLeft))}px`;
}
document.addEventListener('click', (e) => {
  if(e.target.closest('#menuHerramientas') || e.target.closest('.btn-settings') || e.target.closest('.nav-dropdown') || e.target.closest('.nav-dropdown-menu')) return;
  cerrarTodosLosDesplegables();
});
document.addEventListener('keydown', (e) => {
  if(e.key !== 'Escape') return;
  cerrarTodosLosDesplegables();
});
// Un desplegable position:fixed no sigue al botón si la página se
// scrollea -- se cierra en vez de quedar flotando desconectado.
window.addEventListener('scroll', () => cerrarTodosLosDesplegables(), true);

// En celular el nav se desliza horizontalmente: deja a la vista la sección activa.
document.addEventListener('DOMContentLoaded', () => {
  const activo = document.querySelector('.page-nav .active');
  if(activo && activo.scrollIntoView) activo.scrollIntoView({ block:'nearest', inline:'center' });
});

// Enlace "Bot WhatsApp" (entrenamiento y pruebas) en el desplegable Comercial, junto a WhatsApp. Se agrega acá, una sola vez, y no en el nav de
// cada página. Corre antes de que la página aplique los permisos del perfil (aplicarRestriccionPaginas), que lo oculta a quien no tenga la página.
function agregarEnlaceBotWhatsapp(){
  const comercial = document.getElementById('navComercial');
  if(!comercial || comercial.querySelector('a[href="bot-whatsapp.html"]')) return;
  const wa = comercial.querySelector('a[href="clientes-whatsapp.html"]');
  if(!wa) return;
  const a = document.createElement('a');
  a.href = 'bot-whatsapp.html';
  a.textContent = 'Bot WhatsApp';
  if(/bot-whatsapp\.html$/.test(location.pathname)){ a.classList.add('active'); wa.classList.remove('active'); }
  wa.insertAdjacentElement('afterend', a);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceBotWhatsapp); else agregarEnlaceBotWhatsapp();

// Enlace "Configuración WhatsApp" (dashboard, clientes, analítica, respuestas rápidas, etiquetas) en el desplegable Comercial, junto a Bot WhatsApp.
// El chat (WhatsApp) ahora es una pantalla completa sin menú: todo lo demás del módulo vive en esta página. Mismo criterio que arriba: se agrega acá una sola
// vez y la página aplica los permisos del perfil (aplicarRestriccionPaginas) para ocultarlo a quien no tenga la página.
function agregarEnlaceConfiguracionWhatsapp(){
  const comercial = document.getElementById('navComercial');
  if(!comercial || comercial.querySelector('a[href="configuracion-whatsapp.html"]')) return;
  const chat = comercial.querySelector('a[href="clientes-whatsapp.html"]');
  if(chat && chat.textContent.trim() === 'WhatsApp') chat.textContent = 'Chat WhatsApp'; // junto a "Bot WhatsApp" y "Configuración WhatsApp"
  const ancla = comercial.querySelector('a[href="bot-whatsapp.html"]') || chat;
  if(!ancla) return;
  const a = document.createElement('a');
  a.href = 'configuracion-whatsapp.html';
  a.textContent = 'Configuración WhatsApp';
  if(/configuracion-whatsapp\.html$/.test(location.pathname)){
    comercial.querySelectorAll('a.active').forEach(x => x.classList.remove('active'));
    a.classList.add('active');
  }
  ancla.insertAdjacentElement('afterend', a);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceConfiguracionWhatsapp); else agregarEnlaceConfiguracionWhatsapp();

// "Actualizaciones ERP" (resumen de hoy y cambios) es solo para administradores,
// igual que el acceso a Usuarios: cada página muestra #navUsuarios cuando la
// sesión es admin, y este enlace lo acompaña sin tocar el código de cada página.
document.addEventListener('DOMContentLoaded', () => {
  const usuarios = document.getElementById('navUsuarios');
  const actualizaciones = document.getElementById('navActualizaciones');
  const mercadolibre = document.getElementById('navMercadoLibre');
  if(!usuarios || !actualizaciones || !window.MutationObserver) return;
  new MutationObserver(() => {
    if(usuarios.style.display !== 'none'){
      actualizaciones.style.display = '';
      if(mercadolibre) mercadolibre.style.display = '';
    }
  }).observe(usuarios, { attributes: true, attributeFilter: ['style'] });
});

// ---------- Barra superior azul oscura (estilo Zoho Desk) ----------
// Se activa sola en toda página que tenga el menú principal (<header> con .page-nav): agrega la clase "zd" al <body> (los estilos están en
// responsive.css), mide el relleno de la página para que la barra llegue de borde a borde y suma los accesos rápidos de arriba:
// Nuevo ticket, Nueva orden de servicio (abren el formulario en Tickets) y WhatsApp (el chat de conversaciones, en otra pestaña).
(function(){
  function medir(){
    const cs = getComputedStyle(document.body);
    document.body.style.setProperty('--zd-pt', cs.paddingTop);
    document.body.style.setProperty('--zd-px', cs.paddingLeft);
  }
  function iniciar(){
    const nav = document.querySelector('header .page-nav');
    if(!nav) return;
    const header = nav.closest('header');
    document.body.classList.add('zd');
    let acc = header.querySelector('.acciones-top');
    if(!acc){
      acc = document.createElement('div');
      acc.className = 'acciones-top';
      acc.innerHTML =
        '<a class="btn-orden" href="tickets.html#nueva-os" title="Nueva orden de servicio"><span class="l">Nueva orden de servicio</span><span class="c">Orden</span></a>' +
        '<a class="btn-nuevo" href="tickets.html#nuevo" title="Nuevo ticket">+ <span class="l">Nuevo ticket</span><span class="c">Ticket</span></a>';
      const ub = header.querySelector('.user-box');
      if(ub) header.insertBefore(acc, ub); else header.appendChild(acc);
    }
    if(!acc.querySelector('.btn-wa-top')){
      const wa = document.createElement('a');
      wa.className = 'btn-wa-top'; wa.href = 'clientes-whatsapp.html'; wa.target = '_blank'; wa.rel = 'noopener';
      wa.title = 'Abrir el chat de conversaciones de WhatsApp (en una pestaña nueva)'; wa.textContent = 'WhatsApp';
      acc.insertBefore(wa, acc.firstChild);
    }
    medir();
    window.addEventListener('resize', medir);
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();

// ---------- Barra de submenú bajo el menú principal ----------
// Cada página tiene su propio submenú (pestañas o módulos). Aquí se indica cuál es el de cada una para moverlo a una barra fina pegada
// bajo la barra azul, con el título de la página a la izquierda. Si la página no tiene submenú, la barra lleva solo el título.
(function(){
  var TIRAS = {
    'actualizaciones-erp':'.tabs', 'bot-whatsapp':'.tabs', 'comparativo-ventas':'.cmp-tabs', 'configuracion-whatsapp':'.tabs-modulo',
    'cotizaciones-clientes':'.tabs-sub-cot', 'detalle-ventas':'.dv-tabs', 'electronica':'.tabs', 'google-analytics':'.ga-tabs',
    'instagram':'.sc-tabs', 'search-console':'.sc-tabs', 'insumos-servicio-tecnico':'.tabs-insumos', 'mailing':'.tabs', 'usuarios':'.tabs',
    'soporte-indexpro':'#tabsClientes', 'pedidos-pantallas':'.pp-tabs', 'oportunidades-comerciales':'.tabs-grandes',
    'compras':'nav.sw-lateral', 'sitio-web':'nav.sw-lateral', 'indexscale':'nav.sw-lateral'
  };
  var EMOJI = /^[\s‍️]*(?:[☀-➿⭐⬆⬇⏰-⏿]|[\ud83c-\ud83e][\udc00-\udfff])[️‍⃣]*(?:[\ud83c-\ud83e][\udc00-\udfff][️‍]*)*\s*/;
  function sinEmoji(el){
    // quita el emoji inicial del texto de cada pestaña (las generadas por script también pasan por aquí al armarse la barra)
    el.querySelectorAll('button, a').forEach(function(b){
      var w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT), n;
      while((n = w.nextNode())){ if(n.nodeValue.trim()){ n.nodeValue = n.nodeValue.replace(EMOJI, ''); break; } }
    });
  }
  function armar(){
    var header = document.querySelector('header .page-nav') && document.querySelector('header .page-nav').closest('header');
    if(!header || document.querySelector('.subbar, .zd-sub')) return; // Tickets trae la suya
    var pagina = location.pathname.split('/').pop().replace(/\.html$/, '') || 'index';
    var tira = TIRAS[pagina] ? document.querySelector(TIRAS[pagina]) : null;
    var h1 = document.querySelector('h1');
    var titulo = h1 ? h1.textContent.replace(EMOJI, '').replace(/\s+/g, ' ').trim() : '';
    if(pagina === 'home') return; // el inicio lleva su saludo con el nombre
    if(!titulo) titulo = document.title.split(' — ')[0].trim();
    if(!tira && !titulo) return;
    var barra = document.createElement('div');
    barra.className = 'zd-sub';
    if(titulo){
      var t = document.createElement('span'); t.className = 'zd-sub-titulo'; t.textContent = titulo; barra.appendChild(t);
      if(h1 && h1.textContent.trim()) h1.classList.add('zd-oculto');
    }
    if(tira){ sinEmoji(tira); tira.classList.add('zd-strip'); barra.appendChild(tira); }
    header.parentNode.insertBefore(barra, header.nextSibling);
    document.body.style.setProperty('--zd-mb', '0px'); // la barra azul y la de submenú quedan pegadas
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', armar); else armar();
})();

/* Botón Atrás del navegador, en todas las páginas con pestañas.
   Cada vez que el usuario cambia de pestaña/vista (botones tipo .tab, .vista, .sw-item, .xx-tab, .tab-xx...), se anota en el historial del
   navegador. Así Atrás vuelve a la pestaña que se estaba viendo justo antes y no salta a una página de hace rato; Adelante funciona igual.
   Las páginas que ya usan Nav (navegacion-historial.js) se encargan solo de sí mismas y aquí se omiten. */
(function(){
  if(window.top !== window) return;
  var RE_TAB = /^(tab|vista|pestana|sw-item|seg|tab-[\w-]+|[\w]+-tab)$/;
  var RE_ACTIVO = /^(activa|activo|active)$/;
  var restaurando = false, listo = false;

  function esTab(el){
    for(var i = 0; i < el.classList.length; i++) if(RE_TAB.test(el.classList[i])) return true;
    return false;
  }
  function esActivo(el){
    for(var i = 0; i < el.classList.length; i++) if(RE_ACTIVO.test(el.classList[i])) return true;
    return el.getAttribute('aria-selected') === 'true';
  }
  // Grupos de pestañas: botones/enlaces "tab" hermanos (mismo contenedor). Solo cuentan los grupos con 2 o más.
  function grupos(){
    var mapa = new Map();
    var cand = document.querySelectorAll('button, a, [role="tab"], li');
    for(var i = 0; i < cand.length; i++){
      var el = cand[i];
      if(!esTab(el) || !el.parentElement) continue;
      if(!mapa.has(el.parentElement)) mapa.set(el.parentElement, []);
      mapa.get(el.parentElement).push(el);
    }
    var res = [];
    mapa.forEach(function(items){ if(items.length >= 2) res.push(items); });
    return res;
  }
  function foto(){ return grupos().map(function(items){ return items.findIndex(esActivo); }); }
  function usaNav(){ return !!(window.Nav && window.Nav.listo); }
  function estado(){ var s = history.state; return s && typeof s === 'object' && s._auto ? s._auto : null; }
  function conEstado(snap){ var s = history.state && typeof history.state === 'object' ? Object.assign({}, history.state) : {}; s._auto = { snap: snap }; return s; }

  var nativoReplace = history.replaceState.bind(history), nativoPush = history.pushState.bind(history);
  var ultimoClic = 0;
  function actualizarEstado(){
    // Deja en la entrada actual del historial la foto de las pestañas que se ven ahora (sin tocar la URL)
    if(!listo || usaNav()) return;
    try{ nativoReplace(conEstado(foto()), ''); }catch(e){}
  }
  function revisar(){
    if(!listo || restaurando || usaNav()) return;
    var actual = foto(), est = estado();
    if(!est){ nativoReplace(conEstado(actual), ''); return; }
    if(JSON.stringify(est.snap) === JSON.stringify(actual)) return;
    nativoPush({ _auto: { snap: actual } }, '');
  }

  // Varias páginas anotan la pestaña en la URL (#modulo) con history.replaceState: eso pisa la entrada actual y Atrás se salta la pestaña.
  // Si el cambio viene de un clic del usuario, se anota como entrada nueva (pushState). Fuera de un clic (carga inicial) no cambia nada.
  history.replaceState = function(estado_, titulo, url){
    var conUrl = url !== undefined && url !== null;
    var distinta = false;
    if(conUrl){ try{ distinta = new URL(url, location.href).href !== location.href; }catch(e){} }
    var porClic = Date.now() - ultimoClic < 1500;
    if(listo && !restaurando && !usaNav() && estado_ == null && conUrl && distinta && porClic){
      var r = nativoPush.call(history, null, '', url);
      setTimeout(actualizarEstado, 30); setTimeout(actualizarEstado, 400);
      return r;
    }
    var r2 = nativoReplace.apply(history, arguments);
    if(listo && !usaNav() && estado_ == null){ setTimeout(actualizarEstado, 30); }
    return r2;
  };

  document.addEventListener('click', function(e){
    ultimoClic = Date.now();
    if(!listo || restaurando || usaNav()) return;
    var t = e.target && e.target.closest ? e.target.closest('button, a, [role="tab"], li') : null;
    if(!t || !esTab(t)) return;
    // Algunas pestañas cambian al instante y otras tras una carga: se revisa dos veces (la segunda no suma si no cambió nada nuevo)
    setTimeout(revisar, 30); setTimeout(revisar, 400);
  }, true);

  window.addEventListener('popstate', function(e){
    if(!listo || usaNav()) return;
    var est = e.state && e.state._auto;
    if(!est) return;
    var gs = grupos(), actual = gs.map(function(items){ return items.findIndex(esActivo); });
    restaurando = true;
    try{
      gs.forEach(function(items, k){
        var meta = est.snap[k];
        if(meta === undefined || meta < 0 || meta === actual[k] || !items[meta]) return;
        items[meta].click();
      });
    } finally { setTimeout(function(){ restaurando = false; }, 400); }
  });

  function iniciar(){
    // La página puede iniciar Nav después de cargar: se espera un poco y, si lo hizo, no se hace nada
    setTimeout(function(){
      if(usaNav()) return;
      listo = true;
      var est = estado();
      if(!est) nativoReplace(conEstado(foto()), '');
    }, 800);
  }
  if(document.readyState === 'complete') iniciar(); else window.addEventListener('load', iniciar);
})();
