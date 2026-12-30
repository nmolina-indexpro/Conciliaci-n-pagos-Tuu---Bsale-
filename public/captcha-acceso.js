// Casilla «No soy un robot» de las pantallas sin sesión (login y recuperar contraseña). La clave del sitio la entrega el servidor:
// si no está configurada no se muestra nada y los formularios funcionan igual que siempre.
window.CaptchaAcceso = (function () {
  let widget = null;
  let requerido = false;

  async function preparar(contenedor) {
    let clave = null;
    try { clave = (await (await fetch('/api/auth-login')).json()).captcha || null; } catch { /* el servidor avisa al enviar */ }
    if (!clave) return;
    requerido = true;
    contenedor.style.display = 'flex';
    try {
      await new Promise((listo, fallo) => {
        window.captchaAccesoListo = listo;
        const s = document.createElement('script');
        s.src = 'https://www.google.com/recaptcha/api.js?onload=captchaAccesoListo&render=explicit&hl=es';
        s.async = true;
        s.onerror = fallo;
        document.head.appendChild(s);
      });
      widget = window.grecaptcha.render(contenedor, { sitekey: clave, size: window.innerWidth < 380 ? 'compact' : 'normal' });
    } catch {
      contenedor.textContent = 'No se pudo cargar la verificación. Revisa tu conexión o bloqueador de anuncios y recarga la página.';
    }
  }

  return {
    preparar,
    // Devuelve el comprobante marcado, '' si no hace falta, o null si falta marcar la casilla.
    token() {
      if (!requerido) return '';
      const t = widget === null ? '' : window.grecaptcha.getResponse(widget);
      return t || null;
    },
    // Cada comprobante sirve una sola vez: se reinicia después de un intento fallido.
    reiniciar() { if (widget !== null) window.grecaptcha.reset(widget); },
  };
})();
