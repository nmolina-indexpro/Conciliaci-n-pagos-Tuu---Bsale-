// /public/arrastrar-archivos.js
// Arrastrar y soltar archivos en todo el panel (lo carga menu-herramientas.js). Una página no necesita hacer nada: lo que se suelta entra por el mismo campo de
// subida que ya tiene, igual que si se eligiera con el botón. Para una zona sin campo propio (un chat, el detalle de un ticket) la página la registra:
//   (window.zonasArchivos = window.zonasArchivos || []).push({ selector, nombre, activa: () => true, recibir: (archivos) => {}, acepta: 'image/*', multiple: true });
// Un campo con data-sin-arrastre queda fuera.
(function () {
  if (window.__arrastrarArchivos) return;
  window.__arrastrarArchivos = true;

  // Una imagen o un enlace de la propia página que se arrastra no es un archivo por subir.
  let interno = false;
  addEventListener('dragstart', () => { interno = true; }, true);
  addEventListener('dragend', () => { interno = false; }, true);
  addEventListener('pointerdown', () => { interno = false; }, true);
  const traeArchivos = (e) => !interno && !!e.dataTransfer && Array.prototype.includes.call(e.dataTransfer.types || [], 'Files');

  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // Lo que la persona ve de un campo: el propio campo, su etiqueta o, si está oculto, el bloque donde está su botón.
  function controlDe(inp) {
    if (visible(inp)) return inp;
    const etiqueta = inp.closest('label') || (inp.id ? document.querySelector('label[for="' + CSS.escape(inp.id) + '"]') : null);
    if (etiqueta) return visible(etiqueta) ? etiqueta : null;
    const p = inp.parentElement;
    return p && p !== document.body && visible(p) ? p : null;
  }
  const SELECTOR = 'input[type="file"]';
  function campos(dentro) {
    const todos = (dentro.matches && dentro.matches(SELECTOR) ? [dentro] : [...dentro.querySelectorAll(SELECTOR)])
      .filter((i) => !i.disabled && !i.hasAttribute('data-sin-arrastre')).map((inp) => ({ inp, control: controlDe(inp) })).filter((c) => c.control);
    // Cámara y galería juntas: se usa la galería.
    return todos.filter((c) => !c.inp.hasAttribute('capture') || !todos.some((o) => o !== c && !o.inp.hasAttribute('capture') && o.control.parentElement === c.control.parentElement));
  }
  const esVentana = (el) => getComputedStyle(el).position === 'fixed' && el.offsetWidth >= innerWidth * 0.8 && el.offsetHeight >= innerHeight * 0.8;
  const zonaActiva = (z) => { try { return !z.activa || !!z.activa(); } catch { return false; } };

  function deCampo({ inp, control }) {
    const texto = control.tagName === 'LABEL' ? control.textContent.replace(/\s+/g, ' ').trim() : '';
    return {
      el: control, nombre: texto && texto.length <= 40 ? '«' + texto + '»' : '', acepta: inp.accept, multiple: inp.multiple,
      recibir(archivos) {
        const dt = new DataTransfer();
        archivos.forEach((f) => dt.items.add(f));
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      },
    };
  }
  // Adónde va lo que se suelta sobre `nodo`: una zona registrada o el campo de subida más cercano. {varios} = hay más de uno y no se sabe cuál.
  function destino(nodo) {
    for (const z of window.zonasArchivos || []) {
      const el = nodo.closest(z.selector);
      if (el && zonaActiva(z)) return { el, nombre: z.nombre || '', acepta: z.acepta, multiple: z.multiple !== false, recibir: z.recibir };
    }
    for (let el = nodo; el; el = el.parentElement) {
      const lista = campos(el);
      if (lista.length === 1) return deCampo(lista[0]);
      if (lista.length > 1) return { varios: lista };
      if (esVentana(el)) return null; // una ventana emergente sin campo no pasa el archivo a la página de atrás
    }
    return null;
  }
  const paginaRecibe = () => campos(document).length > 0 || (window.zonasArchivos || []).some((z) => document.querySelector(z.selector) && zonaActiva(z));

  function acepta(archivo, regla) {
    const reglas = String(regla || '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
    if (!reglas.length) return true;
    const nombre = archivo.name.toLowerCase(), tipo = (archivo.type || '').toLowerCase();
    return reglas.some((r) => (r.startsWith('.') ? nombre.endsWith(r) : r.endsWith('/*') ? tipo.startsWith(r.slice(0, -1)) : tipo === r));
  }

  // ---- Lo que se ve mientras se arrastra ----
  const estilo = document.createElement('style');
  estilo.textContent = '.soltar-aqui{outline:2px dashed var(--primary,#1D4ED8)!important;outline-offset:-2px;}'
    + '#avisoSoltar{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100000;pointer-events:none;display:none;max-width:90vw;'
    + 'background:#1F2937;color:#fff;border-radius:999px;padding:10px 18px;font-size:13px;font-weight:600;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.25);}';
  document.head.appendChild(estilo);
  let pastilla = null, marcados = [], reloj = 0;
  function mostrar(texto, elementos) {
    if (!pastilla) { pastilla = document.createElement('div'); pastilla.id = 'avisoSoltar'; pastilla.setAttribute('role', 'status'); document.body.appendChild(pastilla); }
    pastilla.textContent = texto;
    pastilla.style.display = 'block';
    marcados.forEach((el) => { if (!elementos.includes(el)) el.classList.remove('soltar-aqui'); });
    elementos.forEach((el) => el.classList.add('soltar-aqui'));
    marcados = elementos;
  }
  function limpiar() {
    clearTimeout(reloj);
    marcados.forEach((el) => el.classList.remove('soltar-aqui'));
    marcados = [];
    if (pastilla) pastilla.style.display = 'none';
  }
  function avisar(texto) { limpiar(); mostrar(texto, []); reloj = setTimeout(limpiar, 4500); }

  const elemento = (n) => (n && n.nodeType === 1 ? n : (n && n.parentElement) || document.body);

  // En window: los controladores propios de una página (el cuadro de respuesta de un ticket, por ejemplo) actúan antes y marcan el evento como atendido.
  addEventListener('dragover', (e) => {
    if (!traeArchivos(e)) return;
    const atendido = e.defaultPrevented;
    const d = destino(elemento(e.target));
    if (!atendido) {
      if (!d && !paginaRecibe()) return; // página sin subidas: el navegador se comporta como siempre
      e.preventDefault(); // que el navegador no abra el archivo y se pierda lo que está en pantalla
      e.dataTransfer.dropEffect = d && !d.varios ? 'copy' : 'none';
    }
    if (!d) return limpiar();
    if (d.varios) mostrar('Suelta el archivo sobre el botón donde quieres subirlo', d.varios.map((c) => c.control));
    else mostrar('Suelta aquí para subir' + (d.nombre ? ' en ' + d.nombre : ''), [d.el]);
    clearTimeout(reloj);
    reloj = setTimeout(limpiar, 250); // "dragover" se repite mientras el archivo esté encima
  });
  addEventListener('drop', (e) => {
    limpiar();
    if (e.defaultPrevented || !traeArchivos(e)) return;
    const d = destino(elemento(e.target));
    if (!d) { if (paginaRecibe()) e.preventDefault(); return; }
    e.preventDefault();
    if (d.varios) return avisar('Suelta el archivo sobre el botón donde quieres subirlo');
    const todos = [...e.dataTransfer.files];
    if (!todos.length) return;
    const validos = todos.filter((f) => acepta(f, d.acepta));
    if (!validos.length) return avisar('Ese tipo de archivo no se puede subir aquí (se acepta: ' + d.acepta + ')');
    const lista = d.multiple ? validos : validos.slice(0, 1);
    if (lista.length < todos.length) avisar(d.multiple ? 'Se omitieron ' + (todos.length - lista.length) + ' archivo(s) de un tipo que no se acepta aquí' : 'Aquí va un solo archivo: se usó el primero');
    d.recibir(lista);
  });
})();
