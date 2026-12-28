/* Formularios del ERP (reemplazo de Zoho Forms) para indexstore.cl y cualquier otra página.
 *
 * Se pega UNA vez en el tema de Shopify (layout/theme.liquid, antes de </body>):
 *   <script src="https://URL-DEL-ERP/erp-formularios.js" defer></script>
 *
 * Hace tres cosas:
 *  1) Dibuja los formularios armados en el ERP: donde pongas <div data-erp-form="identificador"></div> aparece el formulario (en una sección
 *     "HTML personalizado" / "Custom Liquid" del editor de temas, o en cualquier página). Sus estilos no chocan con los del tema (Shadow DOM).
 *  2) Mide cuántas personas VEN cada formulario (vista), empiezan a llenarlo (inicio), lo envían (envío) o lo dejan a medias (abandono, con el
 *     último campo tocado). Con eso el ERP calcula conversión y muestra en qué páginas está cada formulario.
 *  3) Detecta y mide también los formularios que no son del ERP: los de las landings (form[data-erp-ticket], los de tickets-formulario.js),
 *     Zoho Forms incrustado con iframe y el formulario de contacto / newsletter del tema de Shopify.
 *
 * No guarda cookies; solo un identificador anónimo en localStorage para contar visitantes únicos. No envía lo que escribe la persona
 * hasta que presiona Enviar (y solo en los formularios del ERP).
 * Al enviar bien: evento "erp-formulario-enviado" en el elemento y { event: 'erp_formulario_enviado', formulario } en dataLayer (GTM / Google Ads).
 */
(function () {
  if (window.__erpFormularios) return;
  var script = document.currentScript || document.querySelector('script[src*="erp-formularios.js"]');
  var base = '';
  try { base = new URL(script.src, location.href).origin; } catch (e) { base = ''; }
  var API = base + '/api/negocio?recurso=formularios-publico';

  // ---------- Identidad y atribución ----------
  var vid = '';
  try { vid = localStorage.getItem('erp_vid') || ''; } catch (e) { vid = ''; }
  if (!vid) {
    vid = (Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24);
    try { localStorage.setItem('erp_vid', vid); } catch (e) { /* sin almacenamiento */ }
  }
  function atribucion() {
    var q = new URLSearchParams(location.search), a = {}, k;
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (n) { if (q.get(n)) a[n] = q.get(n); });
    if (q.get('gclid')) { a.gclid = q.get('gclid'); if (!a.utm_source) a.utm_source = 'google-ads'; }
    if (Object.keys(a).length) { try { sessionStorage.setItem('erp_atr', JSON.stringify(a)); } catch (e) { /* nada */ } return a; }
    try { var g = JSON.parse(sessionStorage.getItem('erp_atr') || 'null'); if (g) return g; } catch (e) { /* nada */ }
    return {};
  }
  function dispositivo() { var w = window.innerWidth || 1024; return w < 768 ? 'movil' : w < 1100 ? 'tablet' : 'escritorio'; }
  function slug(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50); }

  function enviarEvento(clave, nombre, tipo, extra, ultimo) {
    var cuerpo = { accion: 'evento', clave: clave, nombre: nombre || '', tipo: tipo, vid: vid, pagina: location.origin + location.pathname, dispositivo: dispositivo() };
    var a = atribucion(); for (var k in a) cuerpo[k] = a[k];
    if (extra) for (var e in extra) cuerpo[e] = extra[e];
    var json = JSON.stringify(cuerpo);
    try {
      // sendBeacon sobrevive al cierre de la página (abandono); text/plain evita la consulta previa de CORS.
      if (ultimo && navigator.sendBeacon) { navigator.sendBeacon(API, new Blob([json], { type: 'text/plain' })); return; }
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, keepalive: true }).catch(function () { /* la medición nunca molesta */ });
    } catch (err) { /* nada */ }
  }

  // ---------- Medición de un formulario (propio o ajeno) ----------
  // Devuelve { inicio(campo), envio(), abandono } ; `el` es el elemento que debe verse para contar la vista.
  function medir(clave, nombre, el) {
    var s = { visto: false, iniciado: false, enviado: false, abandonoEnviado: false, campo: '', errores: {} };
    function vista() { if (s.visto) return; s.visto = true; enviarEvento(clave, nombre, 'vista'); }
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (es) { es.forEach(function (x) { if (x.isIntersecting) { vista(); io.disconnect(); } }); }, { threshold: 0.4 });
      io.observe(el);
    } else vista();
    function salir() {
      if (s.iniciado && !s.enviado && !s.abandonoEnviado) { s.abandonoEnviado = true; enviarEvento(clave, nombre, 'abandono', { campo: s.campo }, true); }
    }
    window.addEventListener('pagehide', salir);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') salir(); });
    return {
      inicio: function (campo) { if (campo) s.campo = String(campo).slice(0, 80); if (!s.iniciado) { s.iniciado = true; s.abandonoEnviado = false; enviarEvento(clave, nombre, 'inicio'); } },
      envio: function (clienteMide) { s.enviado = true; if (clienteMide) enviarEvento(clave, nombre, 'envio'); },
      // Un aviso de error que vio la persona (una vez por campo y motivo en cada carga de la página, para no inflar el conteo si insiste).
      error: function (campo, motivo) { var k = String(campo) + ':' + String(motivo); if (s.errores[k]) return; s.errores[k] = 1; enviarEvento(clave, nombre, 'error', { campo: k }); },
    };
  }

  // ---------- Formulario del ERP ----------
  var ESTILO = ':host{display:block;--c:#0F766E}*{box-sizing:border-box}' +
    '.f{font-family:inherit;color:inherit;font-size:16px;line-height:1.4;max-width:100%}' +
    '.t{font-size:1.25em;font-weight:700;margin:0 0 6px}.i{margin:0 0 14px;opacity:.8}' +
    '.c{margin:0 0 14px}label.l,.l{display:block;font-weight:600;font-size:.92em;margin:0 0 5px}.r{color:#b91c1c}' +
    '.a{display:block;font-size:.82em;opacity:.7;margin:4px 0 0}' +
    'input[type=text],input[type=email],input[type=tel],input[type=number],input[type=date],select,textarea{width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #c9cfc6;border-radius:8px;background:#fff;color:#111}' +
    'input[type=file]{width:100%;font:inherit;font-size:14px;padding:8px;border:1px dashed #c9cfc6;border-radius:8px;background:#fafafa;color:inherit}' +
    'textarea{min-height:96px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid var(--c);outline-offset:1px;border-color:var(--c)}' +
    '.o{display:flex;gap:8px;align-items:flex-start;margin:0 0 6px;font-weight:400}.o input{margin-top:4px;flex:none}' +
    'button{font:inherit;font-weight:700;background:var(--c);color:#fff;border:0;border-radius:8px;padding:12px 22px;cursor:pointer;min-width:140px}' +
    'button:disabled{opacity:.6;cursor:wait}.e{color:#b91c1c;margin:10px 0 0;font-size:.92em}' +
    '.ok{padding:18px;border-radius:10px;background:#e7f6ec;color:#14532d;font-weight:600}.hp{position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0}' +
    '.v{margin:10px 0 0;font-size:.85em;opacity:.7}' +
    '.info{border:1px solid #c9cfc6;border-radius:8px;padding:12px 14px;font-size:.84em;line-height:1.5;white-space:pre-line;max-height:240px;overflow-y:auto}';

  function el(tag, props, hijos) {
    var n = document.createElement(tag);
    if (props) for (var k in props) { if (k === 'class') n.className = props[k]; else if (k === 'text') n.textContent = props[k]; else n.setAttribute(k, props[k]); }
    (hijos || []).forEach(function (h) { if (h) n.appendChild(h); });
    return n;
  }

  // ---- Fotos: se reducen en el navegador (lado máx. 1600 px, JPEG) para que quepan en el envío y suban rápido incluso con datos móviles ----
  var MAX_FOTO = 1.5 * 1024 * 1024;
  function leerBase64(blob) {
    return new Promise(function (ok, mal) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(',')[1] || ''); }; r.onerror = function () { mal(new Error('lectura')); }; r.readAsDataURL(blob); });
  }
  function cargarImagen(file) {
    return new Promise(function (ok, mal) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); ok(img); };
      img.onerror = function () { URL.revokeObjectURL(url); mal(new Error('imagen')); };
      img.src = url;
    });
  }
  function aJpeg(img, lado, calidad) {
    var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, lado / Math.max(w, h));
    var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    return new Promise(function (ok) { c.toBlob(ok, 'image/jpeg', calidad); });
  }
  function reducirImagen(file) {
    if (!/^image\//.test(file.type || '')) return Promise.reject(new Error('Solo se aceptan imágenes (JPG, PNG o WebP).'));
    var nombre = ((file.name || 'foto').replace(/\.[^.]+$/, '') || 'foto').slice(0, 60) + '.jpg';
    return cargarImagen(file)
      .then(function (img) { return aJpeg(img, 1600, 0.82).then(function (b) { return b && b.size > MAX_FOTO ? aJpeg(img, 1200, 0.65) : b; }); })
      .then(function (b) {
        if (!b || b.size > MAX_FOTO) throw new Error('grande');
        return leerBase64(b).then(function (d) { return { nombre: nombre, datos: d, kb: Math.round(b.size / 1024) }; });
      })
      .catch(function () {
        // Formato que el navegador no sabe dibujar (por ejemplo HEIC en Chrome): se manda tal cual solo si ya es liviano.
        if (file.size <= MAX_FOTO && /^image\/(jpeg|png|webp|gif)$/.test(file.type)) return leerBase64(file).then(function (d) { return { nombre: file.name || 'foto', datos: d, kb: Math.round(file.size / 1024) }; });
        throw new Error('No pudimos leer esa imagen. Prueba con otra foto (JPG o PNG).');
      });
  }

  function campoControl(c, idForm, archivos) {
    var id = idForm + '_' + c.id, ctl;
    if (c.tipo === 'archivo') {
      ctl = el('input', { type: 'file', id: id, name: c.id, accept: 'image/*' });
      var estado = el('small', { class: 'a', role: 'status' });
      ctl.addEventListener('change', function () {
        var f = ctl.files && ctl.files[0];
        delete archivos[c.id]; estado.style.color = '';
        if (!f) { estado.textContent = ''; return; }
        estado.textContent = 'Preparando la imagen…'; archivos.__cargando = (archivos.__cargando || 0) + 1;
        reducirImagen(f).then(function (r) { archivos[c.id] = r; estado.textContent = 'Lista: ' + r.nombre + ' (' + r.kb + ' KB)'; })
          .catch(function (e) { ctl.value = ''; estado.textContent = e.message; estado.style.color = '#b91c1c'; })
          .then(function () { archivos.__cargando--; });
      });
      var caja = el('div', null, [ctl, estado]);
      return caja;
    }
    if (c.tipo === 'parrafo') { ctl = el('textarea', { id: id, name: c.id, maxlength: '3000' }); }
    else if (c.tipo === 'seleccion') {
      ctl = el('select', { id: id, name: c.id });
      ctl.appendChild(el('option', { value: '', text: 'Selecciona…' }));
      c.opciones.forEach(function (o) { ctl.appendChild(el('option', { value: o, text: o })); });
    } else if (c.tipo === 'opcion' || c.tipo === 'casillas') {
      var caja = el('div', { role: c.tipo === 'opcion' ? 'radiogroup' : 'group' });
      c.opciones.forEach(function (o, i) {
        var inp = el('input', { type: c.tipo === 'opcion' ? 'radio' : 'checkbox', name: c.id, value: o, id: id + '_' + i });
        caja.appendChild(el('label', { class: 'o', 'for': id + '_' + i }, [inp, el('span', { text: o })]));
      });
      return caja;
    } else if (c.tipo === 'info') {
      return el('div', { class: 'info', text: c.texto || '', tabindex: '0', role: 'region', 'aria-label': c.etiqueta });
    } else if (c.tipo === 'aceptacion' || c.tipo === 'casilla') {
      var ac = el('input', { type: 'checkbox', name: c.id, id: id });
      return el('label', { class: 'o', 'for': id }, [ac, el('span', { text: c.etiqueta })]);
    } else {
      var tipo = { email: 'email', telefono: 'tel', numero: 'text', fecha: 'date' }[c.tipo] || 'text';
      ctl = el('input', { type: tipo, id: id, name: c.id, maxlength: '300' });
      if (c.tipo === 'telefono') ctl.setAttribute('inputmode', 'tel');
      if (c.tipo === 'numero') ctl.setAttribute('inputmode', 'decimal');
      if (c.tipo === 'email') ctl.setAttribute('autocomplete', 'email');
    }
    if (c.requerido && ctl.tagName !== 'DIV') ctl.setAttribute('required', '');
    return ctl;
  }

  function renderizar(host, def, op) {
    op = op || {};
    var cfg = def.config || {};
    var raiz = host.shadowRoot || host.attachShadow({ mode: 'open' });
    while (raiz.firstChild) raiz.removeChild(raiz.firstChild);
    raiz.appendChild(el('style', { text: ESTILO }));
    var idForm = 'erpf_' + slug(def.clave || 'x');
    var archivos = {}; // fotos ya reducidas por campo
    var form = el('form', { class: 'f', novalidate: '' });
    host.style.setProperty('--c', cfg.color || '#0F766E');
    if (cfg.titulo) form.appendChild(el('h3', { class: 't', text: cfg.titulo }));
    if (cfg.texto_intro) form.appendChild(el('p', { class: 'i', text: cfg.texto_intro }));
    (def.campos || []).forEach(function (c) {
      var caja = el('div', { class: 'c' });
      var ctl = campoControl(c, idForm, archivos);
      if (c.tipo === 'info') caja.appendChild(el('span', { class: 'l', text: c.etiqueta }));
      else if (c.tipo !== 'aceptacion' && c.tipo !== 'casilla') {
        var et = el('label', { class: 'l', 'for': idForm + '_' + c.id, text: c.etiqueta });
        if (c.requerido) et.appendChild(el('span', { class: 'r', text: ' *' }));
        caja.appendChild(et);
      }
      caja.appendChild(ctl);
      if (c.ayuda) caja.appendChild(el('small', { class: 'a', text: c.ayuda }));
      form.appendChild(caja);
    });
    var trampa = el('input', { type: 'text', name: 'web', tabindex: '-1', autocomplete: 'off', class: 'hp', 'aria-hidden': 'true' });
    var error = el('div', { class: 'e', role: 'alert' }); error.style.display = 'none';
    var boton = el('button', { type: 'submit', text: cfg.texto_boton || 'Enviar' });
    form.appendChild(trampa); form.appendChild(boton); form.appendChild(error);
    if (op.vistaPrevia) form.appendChild(el('p', { class: 'v', text: 'Vista previa: aquí no se envía nada.' }));
    raiz.appendChild(form);

    var t0 = Date.now();
    var m = op.vistaPrevia ? null : medir(def.clave, def.nombre, host);
    form.addEventListener('focusin', function (ev) { var t = ev.composedPath ? ev.composedPath()[0] : ev.target; if (m && t && t.name && t.name !== 'web') m.inicio(t.name); });
    // campo + motivo ("email:invalido", "_:red") quedan en la analítica del ERP: así se sabe si la gente se va por un aviso de error.
    function mostrarError(msg, campo, motivo) { error.textContent = msg; error.style.display = ''; if (m && campo && motivo) m.error(campo, motivo); }
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      error.style.display = 'none';
      if (op.vistaPrevia) { mostrarError('Es una vista previa: el formulario no se envía.'); return; }
      var datos = {};
      if (archivos.__cargando > 0) { mostrarError('Espera un momento: se está preparando la imagen.'); return; }
      (def.campos || []).forEach(function (c) {
        if (c.tipo === 'info') return;
        if (c.tipo === 'archivo') datos[c.id] = archivos[c.id] ? { nombre: archivos[c.id].nombre, datos: archivos[c.id].datos } : '';
        else if (c.tipo === 'casillas') datos[c.id] = Array.prototype.map.call(form.querySelectorAll('input[name="' + c.id + '"]:checked'), function (x) { return x.value; });
        else if (c.tipo === 'opcion') { var r = form.querySelector('input[name="' + c.id + '"]:checked'); datos[c.id] = r ? r.value : ''; }
        else if (c.tipo === 'aceptacion' || c.tipo === 'casilla') datos[c.id] = !!form.querySelector('input[name="' + c.id + '"]').checked;
        else datos[c.id] = form.elements[c.id] ? form.elements[c.id].value : '';
      });
      // Validación básica en el navegador (el servidor valida igual): obligatorios y que el correo/teléfono se vean bien.
      for (var i = 0; i < def.campos.length; i++) {
        var c = def.campos[i], v = datos[c.id];
        if (c.tipo === 'info') continue;
        var vacio = Array.isArray(v) ? !v.length : c.tipo === 'aceptacion' || c.tipo === 'casilla' ? !v : !String(v || '').trim();
        if (c.requerido && vacio) { mostrarError(c.tipo === 'aceptacion' ? 'Debes aceptar: ' + c.etiqueta : 'Completa el campo "' + c.etiqueta + '"', c.id, 'requerido'); return; }
        if (!vacio && c.tipo === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { mostrarError('El correo no parece válido', c.id, 'invalido'); return; }
        if (!vacio && c.tipo === 'telefono' && String(v).replace(/\D/g, '').length < 8) { mostrarError('El teléfono no parece válido', c.id, 'invalido'); return; }
      }
      var cuerpo = { accion: 'enviar', clave: def.clave, datos: datos, web: trampa.value, t: Date.now() - t0, vid: vid, pagina: location.href, referrer: document.referrer || '', dispositivo: dispositivo() };
      var a = atribucion(); for (var k in a) cuerpo[k] = a[k];
      boton.disabled = true;
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, st: r.status, j: j }; }); })
        .then(function (r) {
          if (!r.ok || r.j.error) { mostrarError(r.j.error || 'No pudimos enviar tu mensaje. Intenta de nuevo.', '_', r.st === 429 ? 'limite' : r.st >= 500 ? 'servidor' : 'rechazado'); boton.disabled = false; return; }
          if (m) m.envio(false); // el servidor ya anotó el envío
          try { window.dataLayer = window.dataLayer || []; window.dataLayer.push({ event: 'erp_formulario_enviado', formulario: def.clave }); } catch (e) { /* sin GTM */ }
          try { host.dispatchEvent(new CustomEvent('erp-formulario-enviado', { bubbles: true, composed: true, detail: { formulario: def.clave } })); } catch (e) { /* navegador antiguo */ }
          if (cfg.redirigir_url && /^https:\/\//i.test(cfg.redirigir_url)) { setTimeout(function () { location.href = cfg.redirigir_url; }, 300); }
          while (raiz.firstChild) raiz.removeChild(raiz.firstChild);
          raiz.appendChild(el('style', { text: ESTILO }));
          raiz.appendChild(el('div', { class: 'ok f', role: 'status', text: (r.j.numero_os ? 'Orden de Servicio N°' + r.j.numero_os + '. ' : '') + (cfg.mensaje_exito || '¡Gracias! Recibimos tu mensaje.') }));
        })
        .catch(function () { mostrarError('No pudimos enviar tu mensaje. Revisa tu conexión e intenta de nuevo.', '_', 'red'); boton.disabled = false; });
    });
  }

  function activarErp(host) {
    if (host.__erpActivo) return;
    host.__erpActivo = true;
    var clave = String(host.getAttribute('data-erp-form') || '').toLowerCase();
    if (!clave) return;
    fetch(API + '&clave=' + encodeURIComponent(clave))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (def) {
        if (!def) { host.style.display = 'none'; return; }
        if (def.estado === 'pausado') {
          var raiz = host.shadowRoot || host.attachShadow({ mode: 'open' });
          raiz.appendChild(el('p', { text: 'Este formulario no está disponible por ahora. Escríbenos por WhatsApp.' }));
          return;
        }
        renderizar(host, def, {});
      })
      .catch(function () { /* sin conexión: el contenedor queda vacío */ });
  }

  // ---------- Formularios de otros (solo medición) ----------
  function activarTicket(form) {
    if (form.__erpMedido) return; form.__erpMedido = true;
    var clave = String(form.getAttribute('data-erp-ticket') || '').toLowerCase();
    if (!clave) return;
    var m = medir(clave, '', form);
    form.addEventListener('focusin', function (ev) { if (ev.target && ev.target.name && ev.target.name !== 'web') m.inicio(ev.target.name); });
    form.addEventListener('erp-ticket-enviado', function () { m.envio(false); }); // el servidor anota el envío de las landings
  }
  function activarAjeno(form, clave, nombre) {
    if (form.__erpMedido) return; form.__erpMedido = true;
    var m = medir(clave, nombre, form);
    form.addEventListener('focusin', function (ev) { if (ev.target && ev.target.name) m.inicio(ev.target.name); });
    form.addEventListener('submit', function () { m.envio(true); }); // aquí no hay servidor propio: se cuenta el clic en Enviar
  }
  function activarZoho(ifr) {
    if (ifr.__erpMedido) return; ifr.__erpMedido = true;
    var src = ifr.getAttribute('src') || '', clave = '', nombre = '';
    var f = src.match(/\/form\/([^\/?#]+)/i);
    if (f) { nombre = decodeURIComponent(f[1]); clave = 'zoho-' + slug(nombre); }
    else { var z = src.match(/zfrmz\.[a-z]+\/([^\/?#]+)/i); if (z) { nombre = z[1]; clave = 'zoho-' + slug(z[1]); } }
    if (!clave || clave === 'zoho-') return;
    var m = medir(clave, nombre, ifr);
    // Un clic dentro del iframe quita el foco a la página: así se sabe que la persona empezó a llenarlo.
    window.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement === ifr) m.inicio('(zoho)'); }, 0); });
  }

  function escanear() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-erp-form]'), activarErp);
    Array.prototype.forEach.call(document.querySelectorAll('form[data-erp-ticket]'), activarTicket);
    Array.prototype.forEach.call(document.querySelectorAll('iframe[src*="zohopublic"], iframe[src*="zfrmz"], iframe[src*="forms.zoho"]'), activarZoho);
    Array.prototype.forEach.call(document.querySelectorAll('form[action*="/contact"]'), function (f) {
      if (f.querySelector('input[name="contact[tags]"][value*="newsletter"]')) activarAjeno(f, 'shopify-newsletter', 'Newsletter del tema (Shopify)');
      else activarAjeno(f, 'shopify-contacto', 'Formulario de contacto del tema (Shopify)');
    });
    Array.prototype.forEach.call(document.querySelectorAll('form[data-erp-medir]'), function (f) {
      var c = slug(f.getAttribute('data-erp-medir')); if (c) activarAjeno(f, 'web-' + c, f.getAttribute('data-erp-medir'));
    });
  }
  var pendiente = null;
  function programar() { clearTimeout(pendiente); pendiente = setTimeout(escanear, 200); }
  function iniciar() {
    escanear();
    try { new MutationObserver(programar).observe(document.body, { childList: true, subtree: true }); } catch (e) { /* sin observador */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();

  window.__erpFormularios = true;
  window.erpFormularios = { renderizar: renderizar, escanear: escanear, version: 1 };
})();
