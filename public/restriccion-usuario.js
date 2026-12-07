// /public/restriccion-usuario.js
// Restricciones para el rol "usuario": no puede descargar/exportar
// información (copiar texto está permitido, ver BLOQUEAR_COPIA). Tampoco puede ver
// márgenes ni la marca de "producto estrella" (solo admin ve esos datos).
//
// Uso: después de obtener la sesión (fetch a /api/auth-session), llamar
// aplicarRestriccionesUsuario(u.rol) y aplicarRestriccionMargenes(u.rol).
// Los botones de descarga/exportación de cada página deben tener la clase
// "btn-exportar" para que esto los desactive automáticamente. Cualquier
// card/columna/badge de margen o "estrella" debe tener la clase
// "solo-admin" (y la página debe definir en su CSS
// `body.sin-margenes .solo-admin{display:none !important;}`).
// Copiar/seleccionar texto: LIBRE en todo el sistema desde el 7-dic-2026 (pedido del usuario, para poder copiar dentro del ERP y pegar fuera).
// Para volver a bloquearlo a los usuarios con rol "usuario", poner esto en true (la descarga/exportación sigue bloqueada igual).
var BLOQUEAR_COPIA = false;

function aplicarRestriccionesUsuario(rol) {
  if (rol !== 'usuario') return; // admin: sin restricciones

  // 1) Deshabilitar cualquier botón de descarga/exportación.
  document.querySelectorAll('.btn-exportar').forEach(btn => {
    btn.disabled = true;
    btn.title = 'Tu perfil no tiene permiso para descargar información.';
    btn.style.opacity = '0.5';
    btn.style.cursor = 'not-allowed';
  });

  // 2) Bloquear copiar/cortar/menú contextual y desactivar selección de
  //    texto en toda la página (donde vive la información de negocio).
  //    Una página queda libre si su <body> lleva el atributo data-copia-permitida (Chat en vivo, 7-dic-2026).
  if (!BLOQUEAR_COPIA || document.body.hasAttribute('data-copia-permitida')) return;
  const estilo = document.createElement('style');
  //    Excepciones: los campos de texto (para el corrector ortográfico y pegar) y lo marcado con
  //    la clase "permitir-copia" (por ejemplo los datos de contacto de un cliente en Tickets).
  estilo.textContent = `body.restringido-copia{-webkit-user-select:none;user-select:none;}
    body.restringido-copia input, body.restringido-copia textarea, body.restringido-copia .permitir-copia, body.restringido-copia .permitir-copia *{-webkit-user-select:text;user-select:text;}`;
  document.head.appendChild(estilo);
  document.body.classList.add('restringido-copia');

  const EXCEPCION = 'input, textarea, [contenteditable="true"], .permitir-copia';
  const bloquear = e => {
    let el = e.target;
    if (el && el.nodeType === 3) el = el.parentElement;
    if (!(el && el.closest)) { const s = window.getSelection && window.getSelection(); const n = s && s.anchorNode; el = n && (n.nodeType === 3 ? n.parentElement : n); }
    if (el && el.closest && el.closest(EXCEPCION)) return; // permitido
    e.preventDefault();
  };
  document.addEventListener('copy', bloquear);
  document.addEventListener('cut', bloquear);
  document.addEventListener('contextmenu', bloquear);
}

// Márgenes y "producto estrella": solo el rol "admin" puede verlos. Oculta
// (vía CSS, clase "solo-admin") cualquier card, columna o badge que
// muestre esa información en la página.
function aplicarRestriccionMargenes(rol) {
  if (rol === 'admin') return; // admin: ve todo
  document.body.classList.add('sin-margenes');
}

// Perfiles de acceso a páginas (ver lib/db.js -> asegurarTablaPerfiles):
// oculta del menú de navegación (.page-nav a y .menu-herramientas a) los
// links a páginas que el usuario no tiene permitidas, para no mostrar
// accesos que de todos modos van a rebotar (el bloqueo real ocurre en
// middleware.ts -- esto es solo para que el menú no muestre opciones
// muertas).
//
// Uso: después de leer /api/auth-session, llamar
// aplicarRestriccionPaginas(u.paginas). paginas === null significa sin
// restricción (no oculta nada).
function aplicarRestriccionPaginas(paginas) {
  if (!Array.isArray(paginas)) return; // null/undefined = sin restricción
  document.querySelectorAll('.page-nav a[href], .menu-herramientas a[href]').forEach(a => {
    const href = a.getAttribute('href').replace(/^\//, '').split('#')[0]; // los enlaces a módulos de una página (sitio-web.html#envio) se rigen por la página
    if (href === '#') return; // "Cerrar sesión" del menú de la tuerca, no es una página
    if (href === 'reportar-error.html') return; // siempre disponible
    if (href === 'usuarios.html') return; // se rige por rol, no por perfil
    if (href === 'actualizaciones-erp.html') return; // igual que Usuarios: solo administradores
    if (href === 'mercadolibre.html') return; // igual que Usuarios: solo administradores
    if (!paginas.includes(href)) a.style.display = 'none';
    // módulos que viven dentro de otra página pero también son una página con su propio permiso (Buscador IA, Descuentos web)
    const requiere = a.getAttribute('data-requiere');
    if (requiere && !paginas.includes(requiere)) a.style.display = 'none';
  });
}
