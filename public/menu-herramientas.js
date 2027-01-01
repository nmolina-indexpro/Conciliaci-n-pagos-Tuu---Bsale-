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
// Arrastrar y soltar archivos en cualquier página del panel (public/arrastrar-archivos.js).
if(typeof document !== 'undefined' && !document.querySelector('script[src="arrastrar-archivos.js"]')){
  const s = document.createElement('script'); s.src = 'arrastrar-archivos.js'; document.head.appendChild(s);
}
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
window.addEventListener('scroll', (e) => {
  // deslizar dentro del menú de la tuerca (celular apaisado) no debe cerrarlo
  if(e.target && e.target.closest && e.target.closest('.menu-herramientas')) return;
  cerrarTodosLosDesplegables();
}, true);

// En celular el nav se desliza horizontalmente: deja a la vista la sección activa.
document.addEventListener('DOMContentLoaded', () => {
  const activo = document.querySelector('.page-nav .active');
  if(activo && activo.scrollIntoView) activo.scrollIntoView({ block:'nearest', inline:'center' });
});

// Enlace "Atención en mesón" (ficha del equipo del cliente) al comienzo del desplegable Comercial. Se crea apenas carga este script, así las
// restricciones por perfil que cada página aplica sobre el menú también lo alcanzan.
function agregarEnlaceAtencionMeson(){
  const comercial = document.getElementById('navComercial');
  if(!comercial || comercial.querySelector('a[href="atencion-meson.html"]')) return;
  // Privada del dueño mientras se prueba (lib/acceso-privado.js): el enlace solo existe para esa persona.
  fetch('/api/auth-session').then(r => r.ok ? r.json() : null).then(u => {
    if(!u || !u.proyeccion || comercial.querySelector('a[href="atencion-meson.html"]')) return;
    const a = document.createElement('a');
    a.href = 'atencion-meson.html';
    a.textContent = 'Atención en mesón';
    if(/atencion-meson\.html$/.test(location.pathname)){ comercial.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
    comercial.prepend(a);
  }).catch(() => {});
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceAtencionMeson); else agregarEnlaceAtencionMeson();

// Enlace "Reseñas y puntos" en el desplegable Comercial, después de "Clientes recurrentes". Mismo criterio que arriba para las restricciones por perfil.
function agregarEnlaceResenas(){
  const comercial = document.getElementById('navComercial');
  if(!comercial || comercial.querySelector('a[href="resenas-clientes.html"]')) return;
  const a = document.createElement('a');
  a.href = 'resenas-clientes.html';
  a.textContent = 'Reseñas y puntos';
  const antes = comercial.querySelector('a[href="clientes-recurrentes.html"]');
  if(antes) antes.after(a); else comercial.append(a);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceResenas); else agregarEnlaceResenas();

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

// Enlace "Redes sociales" (calendario de publicaciones de Instagram y Facebook) en el desplegable Comercial, después de IndexScale. Se agrega acá, una sola vez,
// y no en el nav de cada página; la página aplica los permisos del perfil (aplicarRestriccionPaginas) para ocultarlo a quien no tenga acceso.
function agregarEnlaceRedesSociales(){
  const comercial = document.getElementById('navComercial');
  if(!comercial || comercial.querySelector('a[href="redes-sociales.html"]')) return;
  const ancla = comercial.querySelector('a[href="indexscale.html"]') || comercial.querySelector('a[href="llamadas.html"]');
  if(!ancla) return;
  const a = document.createElement('a');
  a.href = 'redes-sociales.html';
  a.textContent = 'Redes sociales';
  if(/redes-sociales\.html$/.test(location.pathname)){
    comercial.querySelectorAll('a.active').forEach(x => x.classList.remove('active'));
    a.classList.add('active');
  }
  ancla.insertAdjacentElement('afterend', a);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceRedesSociales); else agregarEnlaceRedesSociales();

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

// Enlace "Asistente" (chat con IA que consulta ventas, stock y tickets) justo después de Home en el menú principal. Mismo criterio que los de arriba: se agrega acá una
// sola vez y la página aplica los permisos del perfil (aplicarRestriccionPaginas) para ocultarlo a quien no tenga la página.
function agregarEnlaceAsistente(){
  const nav = document.querySelector('header .page-nav');
  if(!nav || nav.querySelector('a[href="asistente.html"]')) return;
  const home = nav.querySelector('a[href="home.html"]');
  if(!home) return;
  const a = document.createElement('a');
  a.href = 'asistente.html';
  a.textContent = 'Asistente';
  if(/asistente\.html$/.test(location.pathname)){ nav.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
  home.insertAdjacentElement('afterend', a);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceAsistente); else agregarEnlaceAsistente();

// Enlace "Mis notas" (notas y pendientes privados) después de Home. Página PRIVADA del dueño (lib/acceso-privado.js): el enlace solo existe si
// /api/auth-session responde `proyeccion: true`; la página y su API repiten la regla.
function agregarEnlaceNotas(){
  const nav = document.querySelector('header .page-nav');
  if(!nav || nav.querySelector('a[href="notas.html"]')) return;
  fetch('/api/auth-session').then(r => r.ok ? r.json() : null).then(u => {
    const home = nav.querySelector('a[href="home.html"]');
    if(!u || !u.proyeccion || !home || nav.querySelector('a[href="notas.html"]')) return;
    const a = document.createElement('a');
    a.href = 'notas.html';
    a.textContent = 'Mis notas';
    if(/notas\.html$/.test(location.pathname)){ nav.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
    home.insertAdjacentElement('afterend', a);
  }).catch(() => {});
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceNotas); else agregarEnlaceNotas();

// Enlace "Reuniones" (grabar reuniones presenciales) en el menú de la tuerca (Configuración), que en celular aparece al final del cajón ☰. Página PRIVADA del dueño
// (lib/acceso-privado.js): mismo aviso `proyeccion` de /api/auth-session que usa Proyección 2027; para el resto el enlace nunca existe.
function agregarEnlaceReuniones(){
  const menu = document.getElementById('menuHerramientas');
  if(!menu || menu.querySelector('a[href="reuniones.html"]')) return;
  fetch('/api/auth-session').then(r => r.ok ? r.json() : null).then(u => {
    if(!u || !u.proyeccion || menu.querySelector('a[href="reuniones.html"]')) return;
    const a = document.createElement('a');
    a.href = 'reuniones.html';
    a.textContent = 'Reuniones';
    const salir = menu.querySelector('a[href="#"]');
    if(salir) salir.insertAdjacentElement('beforebegin', a); else menu.appendChild(a);
  }).catch(() => {});
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceReuniones); else agregarEnlaceReuniones();

// Enlace "Proyección 2027" (plan de ventas y presupuesto de compras) en el desplegable Análisis: página PRIVADA de una sola persona (lib/acceso-privado.js). El servidor dice
// en /api/auth-session si esta persona puede verla (`proyeccion: true`); para el resto el enlace nunca existe. La página y su API repiten la regla.
function agregarEnlaceProyeccion(){
  const analisis = document.getElementById('navAnalisis');
  if(!analisis || analisis.querySelector('a[href="proyeccion-2027.html"]')) return;
  fetch('/api/auth-session').then(r => r.ok ? r.json() : null).then(u => {
    if(!u || !u.proyeccion || analisis.querySelector('a[href="proyeccion-2027.html"]')) return;
    const a = document.createElement('a');
    a.href = 'proyeccion-2027.html';
    a.textContent = 'Proyección 2027';
    if(/proyeccion-2027\.html$/.test(location.pathname)){ analisis.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
    analisis.appendChild(a);
  }).catch(() => {});
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', agregarEnlaceProyeccion); else agregarEnlaceProyeccion();

// Llamadas es privada del dueño (lib/acceso-privado.js) pero su enlace viene escrito en el menú de cada página: para el resto se quita.
function ocultarEnlaceLlamadas(){
  if(!document.querySelector('a[href="llamadas.html"]')) return;
  fetch('/api/auth-session').then(r => r.ok ? r.json() : null).then(u => {
    if(u && !u.proyeccion) document.querySelectorAll('a[href="llamadas.html"]').forEach(a => a.remove());
  }).catch(() => {});
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ocultarEnlaceLlamadas); else ocultarEnlaceLlamadas();

// Enlace "Plazos de compra" en el desplegable Compras, justo después de Stock histórico: se agrega aquí para no repetirlo en el menú de cada página. Se crea apenas carga este script
// (va al final del body), así las restricciones por perfil que cada página aplica sobre el menú también lo alcanzan.
function agregarEnlacePlazos(){
  document.querySelectorAll('.page-nav a[href="stock-historico.html"]').forEach(ref => {
    if(ref.parentElement.querySelector('a[href="plazos-compra.html"]')) return;
    const a = document.createElement('a');
    a.href = 'plazos-compra.html';
    a.textContent = 'Plazos de compra';
    if(/plazos-compra\.html$/.test(location.pathname)){ ref.parentElement.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
    ref.insertAdjacentElement('afterend', a);
  });
}
agregarEnlacePlazos();

// Enlace "Laboratorio de inventario" en el desplegable Compras (después de Stock histórico), agregado aquí por el mismo motivo que Plazos de compra.
function agregarEnlaceLaboratorio(){
  document.querySelectorAll('.page-nav a[href="stock-historico.html"]').forEach(ref => {
    if(ref.parentElement.querySelector('a[href="laboratorio-inventario.html"]')) return;
    const a = document.createElement('a');
    a.href = 'laboratorio-inventario.html';
    a.textContent = 'Laboratorio de inventario';
    if(/laboratorio-inventario\.html$/.test(location.pathname)){ ref.parentElement.querySelectorAll('a.active').forEach(x => x.classList.remove('active')); a.classList.add('active'); }
    ref.insertAdjacentElement('afterend', a);
  });
}
agregarEnlaceLaboratorio();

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
    armarMenuMovil(header, nav);
  }

  // ---------- Celular: botón de menú (☰) y cajón lateral con todo el menú ----------
  // En pantallas angostas (≤900px) el menú horizontal se oculta y se reemplaza por un botón ☰ que abre un cajón a la izquierda con los mismos enlaces
  // (agrupados en secciones que se despliegan), los accesos rápidos y las opciones de la cuenta. El cajón se arma al abrirlo leyendo el menú original,
  // así respeta lo que cada página oculta según el perfil del usuario (permisos) sin duplicar esa lógica.
  function visible(el){
    for(var e = el; e && e !== document.body; e = e.parentElement){ if(e.style && e.style.display === 'none') return false; }
    return true;
  }
  function esc(t){ return String(t).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function limpio(t){ return (t || '').replace(/[▾▸▼]/g, '').replace(EMOJI_INI, '').replace(/\s+/g, ' ').trim(); }
  var EMOJI_INI = /^[\s‍️]*(?:[☀-➿⭐⬆⬇⏰-⏿]|[\ud83c-\ud83e][\udc00-\udfff])[️‍⃣]*(?:[\ud83c-\ud83e][\udc00-\udfff][️‍]*)*\s*/;
  var SVG_MENU = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  var SVG_CERRAR = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var SVG_FLECHA = '<svg class="zd-dr-flecha" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

  function cerrarCajon(){ document.body.classList.remove('zd-menu-abierto'); var b = document.querySelector('.zd-burger'); if(b) b.setAttribute('aria-expanded', 'false'); }
  function abrirCajon(nav){
    var cajon = document.getElementById('zdCajon');
    if(!cajon) return;
    var h = '';
    var inicio = nav.querySelector(':scope > a');
    // Cabecera: logo + cerrar
    var logo = document.querySelector('header .logo');
    h += '<div class="zd-dr-cab">' + (logo ? '<img class="zd-dr-logo" src="' + esc(logo.src) + '" alt="IndexStore">' : '<span></span>') +
         '<button type="button" class="zd-dr-x" aria-label="Cerrar menú" data-zd="cerrar">' + SVG_CERRAR + '</button></div>';
    h += '<div class="zd-dr-cuerpo">';
    // Accesos rápidos
    h += '<div class="zd-dr-acc">' +
         '<a class="zd-dr-btn zd-b-azul" href="tickets.html#nuevo">+ Nuevo ticket</a>' +
         '<a class="zd-dr-btn zd-b-claro" href="tickets.html#nueva-os">Nueva orden de servicio</a>' +
         '<a class="zd-dr-btn zd-b-verde" href="clientes-whatsapp.html" target="_blank" rel="noopener">WhatsApp (chat)</a></div>';
    // Menú principal
    h += '<nav class="zd-dr-nav" aria-label="Menú principal">';
    nav.querySelectorAll(':scope > a, :scope > .nav-dropdown').forEach(function(it){
      if(!visible(it)) return;
      if(it.tagName === 'A'){
        h += '<a class="zd-dr-item' + (it.classList.contains('active') ? ' activo' : '') + '" href="' + esc(it.getAttribute('href') || '#') + '">' + esc(limpio(it.textContent)) + '</a>';
        return;
      }
      var btn = it.querySelector('.nav-dropdown-btn');
      var menu = it.querySelector('.nav-dropdown-menu') || (btn && btn.getAttribute('onclick') && document.getElementById((btn.getAttribute('onclick').match(/'(\w+)'/) || [])[1]));
      if(!btn || !menu) return;
      var enlaces = Array.prototype.filter.call(menu.querySelectorAll('a'), visible);
      if(!enlaces.length) return;
      var hayActivo = enlaces.some(function(a){ return a.classList.contains('active'); }) || btn.classList.contains('active');
      h += '<div class="zd-dr-grupo' + (hayActivo ? ' abierto' : '') + '"><button type="button" class="zd-dr-grupo-btn' + (hayActivo ? ' activo' : '') + '" aria-expanded="' + (hayActivo ? 'true' : 'false') + '" data-zd="grupo">' +
           '<span>' + esc(limpio(btn.textContent)) + '</span>' + SVG_FLECHA + '</button><div class="zd-dr-sub">';
      enlaces.forEach(function(a){
        h += '<a class="zd-dr-item sub' + (a.classList.contains('active') ? ' activo' : '') + '" href="' + esc(a.getAttribute('href') || '#') + '">' + esc(limpio(a.textContent)) + '</a>';
      });
      h += '</div></div>';
    });
    h += '</nav>';
    // Cuenta: opciones de la tuerca + usuario
    var op = document.getElementById('menuHerramientas');
    var cuenta = '';
    if(op) Array.prototype.forEach.call(op.querySelectorAll('a'), function(a, i){
      if(!visible(a)) return;
      cuenta += '<a class="zd-dr-item cuenta" href="' + esc(a.getAttribute('href') || '#') + '" data-orig="' + i + '">' + esc(limpio(a.textContent)) + '</a>';
    });
    var ub = document.getElementById('userBox');
    var quien = ub ? ub.textContent.replace(/\s+/g, ' ').trim() : '';
    if(cuenta || quien) h += '<div class="zd-dr-cuenta">' + (quien ? '<div class="zd-dr-quien">' + esc(quien) + '</div>' : '') + cuenta + '</div>';
    h += '</div>';
    cajon.innerHTML = h;
    // las opciones de la cuenta que dependen de un clic con código (Cerrar sesión) ejecutan el enlace original
    cajon.querySelectorAll('a[data-orig]').forEach(function(a){
      var orig = op.querySelectorAll('a')[+a.getAttribute('data-orig')];
      if(orig && orig.getAttribute('onclick')) a.addEventListener('click', function(e){ e.preventDefault(); cerrarCajon(); orig.click(); });
    });
    document.body.classList.add('zd-menu-abierto');
    var b = document.querySelector('.zd-burger'); if(b) b.setAttribute('aria-expanded', 'true');
    var act = cajon.querySelector('.zd-dr-item.activo.sub');
    if(act){ var cu = cajon.querySelector('.zd-dr-cuerpo'); if(cu) cu.scrollTop = Math.max(0, act.offsetTop - 120); }
  }
  function armarMenuMovil(header, nav){
    if(document.querySelector('.zd-burger')) return;
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'zd-burger'; b.setAttribute('aria-label', 'Abrir el menú'); b.setAttribute('aria-expanded', 'false'); b.innerHTML = SVG_MENU;
    header.insertBefore(b, header.firstChild);
    var fondo = document.createElement('div'); fondo.className = 'zd-dr-fondo'; fondo.id = 'zdFondo';
    var cajon = document.createElement('aside'); cajon.className = 'zd-drawer'; cajon.id = 'zdCajon'; cajon.setAttribute('aria-label', 'Menú');
    document.body.appendChild(fondo); document.body.appendChild(cajon);
    b.addEventListener('click', function(){ if(document.body.classList.contains('zd-menu-abierto')) cerrarCajon(); else abrirCajon(nav); });
    fondo.addEventListener('click', cerrarCajon);
    cajon.addEventListener('click', function(e){
      var t = e.target.closest('[data-zd]');
      if(t){
        if(t.getAttribute('data-zd') === 'cerrar') return cerrarCajon();
        var g = t.closest('.zd-dr-grupo'); var ab = !g.classList.contains('abierto');
        g.classList.toggle('abierto', ab); t.setAttribute('aria-expanded', ab ? 'true' : 'false');
        return;
      }
      var a = e.target.closest('a');
      if(a && !a.hasAttribute('data-orig')) setTimeout(cerrarCajon, 0); // los enlaces a otra sección de la misma página (#ancla) también cierran el cajón
    });
    document.addEventListener('keydown', function(e){ if(e.key === 'Escape') cerrarCajon(); });
    window.addEventListener('resize', function(){ if(window.innerWidth > 900) cerrarCajon(); });
    window.addEventListener('pageshow', cerrarCajon);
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
    if(tira){
      // En celular las pestañas se deslizan: deja a la vista la pestaña activa (al cargar y cada vez que se toca una)
      var centrar = function(){
        if(window.innerWidth > 900) return;
        var a = tira.querySelector('.active, .activa, .activo, .on, .sel, [aria-selected="true"]');
        if(!a) return;
        var r = a.getBoundingClientRect(), c = tira.getBoundingClientRect();
        tira.scrollTo({ left: tira.scrollLeft + (r.left - c.left) - (c.width - r.width) / 2, behavior: 'smooth' });
      };
      setTimeout(centrar, 150); setTimeout(centrar, 900);
      tira.addEventListener('click', function(){ setTimeout(centrar, 120); });
    }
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

// Visitas nuevas de la Agenda de Servicio Técnico: número junto al enlace y en el botón "Servicio Técnico", en cualquier página del ERP.
// Solo pregunta si la persona tiene el enlace a la vista (según su perfil).
async function avisarVisitasNuevas(){
  const enlace = document.querySelector('a[href="agenda-servicio.html"]');
  if(!enlace || enlace.style.display === 'none') return;
  try{
    const r = await fetch('/api/negocio?recurso=agenda-servicio&conteo=1');
    if(!r.ok) return;
    const { nuevas } = await r.json();
    const boton = document.querySelector('[onclick*="navServicioTecnico"]');
    [enlace, boton].forEach(el => {
      if(!el) return;
      el.querySelector('.aviso-visitas')?.remove();
      if(!nuevas) return;
      const s = document.createElement('span');
      s.className = 'aviso-visitas';
      s.textContent = nuevas;
      s.title = 'Visitas nuevas sin tomar';
      s.style.cssText = 'display:inline-block;min-width:18px;margin-left:6px;padding:0 5px;border-radius:999px;background:#DC2626;color:#fff;font-size:11px;font-weight:700;text-align:center;';
      el.appendChild(s);
    });
  }catch(e){ /* sin aviso si falla */ }
}
setTimeout(avisarVisitasNuevas, 1500);
