// /public/tienda-meson.js
// Burbuja «Venta» del mesón en indexstore.cl. El tema solo trae este archivo en una pestaña abierta desde el ERP (atencion-meson.html, «Buscar en la
// tienda web») y no dibuja nada hasta que el ERP contesta: un cliente nunca la ve. La lista vive en el ERP; aquí solo se muestra y se piden cambios.
(function () {
  const guion = document.currentScript;
  if (!guion || !window.opener || window.MESON_TIENDA) return;
  window.MESON_TIENDA = true;
  const ERP = new URL(guion.src).origin;
  const VERDE = '#0f766e';
  const plata = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CL');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const handleDe = (ruta) => /\/products\/([^/?#]+)/.exec(String(ruta || ''))?.[1]?.toLowerCase() || null;
  let items = [], montado = null, abierto = false, aviso = null, espera = null;

  function enviar(mensaje) {
    if (!window.opener || window.opener.closed) { mostrar({ texto: 'Se cerró la atención en el ERP. Vuelve a abrir la tienda desde allá.', falta: true }); return false; }
    window.opener.postMessage({ ...mensaje, url: location.href }, ERP);
    return true;
  }
  function pedir(handle, extra) {
    if (!enviar({ tipo: 'meson:agregar', handle, ...extra })) return;
    mostrar({ texto: 'Agregando…' });
    clearTimeout(espera);
    espera = setTimeout(() => mostrar({ texto: 'El ERP no respondió. Revisa que la atención siga abierta.', falta: true }), 15000);
  }
  const puesto = (handle) => items.find((i) => i.handle === handle);
  function tocar(handle, extra) {
    const ya = puesto(handle);
    if (ya) { enviar({ tipo: 'meson:quitar', id: ya.id }); return; }
    pedir(handle, extra);
  }

  // ---- El «+» en cada producto ----
  function pintarBoton(b) {
    const si = !!puesto(b.dataset.mesonMas);
    b.textContent = si ? '✓' : '+';
    b.setAttribute('aria-pressed', String(si));
    b.setAttribute('aria-label', si ? 'Quitar de la venta' : 'Agregar a la venta');
    b.style.background = si ? VERDE : '#fff';
    b.style.color = si ? '#fff' : VERDE;
  }
  function crearBoton(handle) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.mesonMas = handle;
    b.style.cssText = `position:absolute;top:8px;right:8px;z-index:20;width:44px;height:44px;min-width:0;margin:0;padding:0;border-radius:50%;border:2px solid ${VERDE};font:700 22px/1 sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.18);`;
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); tocar(handle); });
    pintarBoton(b);
    return b;
  }
  // ---- En la ficha de un producto: el botón junto a «Añadir al carrito». El flotante queda para cuando este salga de la pantalla ----
  let enFicha = null, fichaALaVista = false;
  const vista = new IntersectionObserver((cambios) => {
    const si = cambios[cambios.length - 1].isIntersecting;
    if (si !== fichaALaVista) { fichaALaVista = si; pintar(); }
  });
  function pintarEnFicha() {
    const si = !!puesto(enFicha.dataset.mesonFicha);
    enFicha.textContent = si ? '✓ En la venta · quitar' : '+ Agregar a la venta';
    enFicha.setAttribute('aria-pressed', String(si));
    enFicha.style.background = si ? '#fff' : VERDE;
    enFicha.style.color = si ? VERDE : '#fff';
  }
  function ponerEnFicha() {
    const handle = handleDe(location.pathname);
    const carro = handle && !enFicha?.isConnected && document.querySelector('main .product-block-product-form product-form');
    if (!carro) return;
    enFicha = document.createElement('button');
    enFicha.type = 'button';
    enFicha.dataset.mesonFicha = handle;
    enFicha.style.cssText = `display:block;width:100%;min-height:52px;margin:12px 0 0;padding:0 16px;border:2px solid ${VERDE};border-radius:4px;font:700 16px/1.2 'DM Sans',system-ui,sans-serif;cursor:pointer;`;
    enFicha.addEventListener('click', () => tocar(handle, { variante: variantePuesta() }));
    pintarEnFicha();
    carro.after(enFicha);
    vista.disconnect();
    vista.observe(enFicha);
  }

  const FICHA = '.cc-card, .product-block, product-block, .product-card, .card, .grid__item, li';
  function marcar() {
    if (!montado) return;
    // En la pestaña del vendedor sobran el chat y el WhatsApp para clientes: quedaban debajo de la burbuja. El chat fija su «display» en la
    // propia etiqueta, así que hay que cambiarlo ahí (y volver a mirar si se carga después).
    for (const id of ['erp-chat-raiz', 'erp-wa-raiz']) {
      const e = document.getElementById(id);
      if (e && e.style.display !== 'none') e.style.setProperty('display', 'none', 'important');
    }
    ponerEnFicha();
    for (const a of document.querySelectorAll('a[href*="/products/"]')) {
      const handle = handleDe(a.getAttribute('href'));
      const caja = handle && a.closest(FICHA);
      if (!caja || a.closest('header, nav, footer')) continue;
      if (caja.closest('[data-meson-caja]') || caja.querySelector('[data-meson-caja]')) continue;
      // Solo tarjetas de un producto: una fila o una sección entera tendría otros enlaces.
      const otros = [...caja.querySelectorAll('a[href*="/products/"]')].some((x) => handleDe(x.getAttribute('href')) !== handle);
      if (otros || !caja.querySelector('img') || !caja.offsetWidth) continue;
      caja.dataset.mesonCaja = handle;
      const estilo = getComputedStyle(caja);
      if (estilo.position === 'static') caja.style.position = 'relative';
      const boton = crearBoton(handle);
      // Tarjeta acostada (foto al lado del texto): el «+» va sobre la esquina para no tapar el nombre.
      if (caja.offsetWidth > caja.offsetHeight * 1.4 && estilo.overflow === 'visible') Object.assign(boton.style, { top: '-10px', right: '-8px', width: '38px', height: '38px' });
      caja.append(boton);
    }
  }

  // ---- La burbuja y su lista ----
  const total = () => items.reduce((a, i) => a + (Number(i.precio) || 0), 0);
  function variantePuesta() {
    return new URLSearchParams(location.search).get('variant') || document.querySelector('form[action*="/cart/add"] [name="id"]')?.value || '';
  }
  function pintar() {
    if (!montado) return;
    const ficha = handleDe(location.pathname);
    const lineas = items.map((i) => `<div class="linea">${/^https:\/\//i.test(i.imagen || '') ? `<img src="${esc(i.imagen)}" alt="">` : '<i></i>'}<div>${esc(i.nombre)}<b>${plata(i.precio)}</b></div>
      <button type="button" class="quitar" data-quitar="${esc(i.id)}" aria-label="Quitar ${esc(i.nombre)}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3"/></svg></button></div>`).join('');
    const opciones = (aviso?.opciones || []).map((o) => `<button type="button" class="opcion" data-sku="${esc(o.sku)}">${esc(o.titulo)}<b>${o.precio ? plata(o.precio) : 'sin precio'}${o.stock > 0 ? ` · ${o.stock} en stock` : ' · sin stock'}</b></button>`).join('');
    const nota = aviso?.texto ? `<div class="aviso ${aviso.falta ? 'falta' : ''}" role="status">${esc(aviso.texto)}</div>` : '';
    montado.innerHTML = `${abierto ? `<div class="caja"><div class="cab"><b>Venta del mesón</b><button type="button" class="cerrar" data-abrir="0" aria-label="Ocultar la lista">✕</button></div>
        <div class="lista">${lineas || '<p>Todavía no hay productos.</p>'}</div>${nota}${opciones}
        <div class="total"><span>Total</span><span>${plata(total())}</span></div><button type="button" class="volver" data-volver="1">Volver a la atención</button></div>` : nota ? `<div class="suelto">${nota}</div>` : ''}
      ${ficha && !fichaALaVista ? `<button type="button" class="este" data-este="${esc(ficha)}">${puesto(ficha) ? '✓ En la venta · quitar' : '+ Agregar este producto'}</button>` : ''}
      <button type="button" class="burbuja" data-abrir="${abierto ? 0 : 1}" aria-expanded="${abierto}">Venta: ${items.length} ${items.length === 1 ? 'producto' : 'productos'} · ${plata(total())}</button>`;
    for (const b of document.querySelectorAll('[data-meson-mas]')) pintarBoton(b);
    if (enFicha?.isConnected) pintarEnFicha();
  }
  function mostrar(nuevo) { aviso = nuevo; if (nuevo?.opciones) abierto = true; pintar(); }

  const ESTILO = `:host{all:initial}*{box-sizing:border-box;font-family:'DM Sans',system-ui,sans-serif}
    .raiz{position:fixed;left:14px;bottom:14px;z-index:2147483646;display:flex;flex-direction:column;align-items:flex-start;gap:8px;max-width:calc(100vw - 28px)}
    button{cursor:pointer}
    .burbuja{min-height:54px;border:0;border-radius:30px;background:${VERDE};color:#fff;font-size:14px;font-weight:700;padding:0 20px;box-shadow:0 6px 18px rgba(15,118,110,.45)}
    .este{min-height:48px;border:2px solid ${VERDE};border-radius:30px;background:#fff;color:${VERDE};font-size:14px;font-weight:700;padding:0 18px;box-shadow:0 4px 14px rgba(0,0,0,.18)}
    .caja,.suelto{width:330px;max-width:100%;background:#fff;color:#1b2a41;border:1px solid #cfd8e3;border-radius:14px;box-shadow:0 12px 32px rgba(16,35,63,.22);padding:12px;display:flex;flex-direction:column;gap:8px}
    .cab,.total{display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:700}
    .cerrar{width:36px;height:36px;border:0;background:none;color:#55606e;font-size:16px}
    .lista{max-height:38vh;overflow:auto}.lista p{margin:0;font-size:13px;color:#55606e}
    .linea{display:flex;align-items:center;gap:8px;border-bottom:1px solid #e0e5ea;padding:6px 0;font-size:12px}
    .linea img,.linea i{width:40px;height:40px;flex:none;object-fit:contain;background:#f1f4f8;border-radius:6px}
    .linea div{flex:1;min-width:0}.linea b,.opcion b{display:block;margin-top:2px}
    .quitar{width:44px;height:44px;flex:none;border:1px solid #f0c9c9;border-radius:8px;background:#fff;color:#a52a2a}
    .aviso{font-size:12px;color:#14532d}.aviso.falta{color:#a52a2a;font-weight:700}
    .opcion{text-align:left;border:1px solid #cfd8e3;border-radius:8px;background:#fff;color:#1b2a41;font-size:12px;padding:8px 10px;min-height:44px}
    .volver{min-height:44px;border:0;border-radius:8px;background:${VERDE};color:#fff;font-size:13px;font-weight:700}`;

  // En la pestaña del vendedor sobra lo que está para convencer o ubicar al cliente: los dos avisos de arriba, Instagram, mapa, guías, la franja
  // de horario y los «mándanos una foto por WhatsApp». Del pie queda solo el bloque de enlaces. Si el tema cambia esos bloques, revisar esta lista.
  const SOBRAN = [
    '[id$="__barra_aviso_repuestos"]', '[id$="__ix_barra_util"]',
    '.shopify-section-group-footer-group:not(.section-footer)',
    '[id$="__custom_liquid_MJCr4B"]', '[id$="__home27_instagram"]', '[id$="__home27_tienda"]', '[id$="__blog"]',
    '.cc-ayuda', '.cc-dialogo-wa',
  ];
  function limpiar() {
    const hoja = document.createElement('style');
    hoja.textContent = `${SOBRAN.join(',')}{display:none!important}`;
    document.head.append(hoja);
  }

  function montar() {
    limpiar();
    // Etiqueta propia y display fijo: el tema esconde los «div» vacíos y se llevaba la burbuja entera.
    const anfitrion = document.createElement('meson-venta');
    anfitrion.style.cssText = 'display:block!important';
    const sombra = anfitrion.attachShadow({ mode: 'open' });
    sombra.innerHTML = `<style>${ESTILO}</style><div class="raiz"></div>`;
    document.body.append(anfitrion);
    montado = sombra.querySelector('.raiz');
    montado.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.abrir) { abierto = b.dataset.abrir === '1'; if (!abierto) aviso = null; pintar(); }
      else if (b.dataset.quitar) enviar({ tipo: 'meson:quitar', id: b.dataset.quitar });
      else if (b.dataset.sku) { const handle = aviso?.handle; aviso = null; pedir(handle, { sku: b.dataset.sku }); }
      else if (b.dataset.este) tocar(b.dataset.este, { variante: variantePuesta() });
      // La pestaña la abrió el ERP: al cerrarla, el navegador vuelve a la atención.
      else if (b.dataset.volver) { enviar({ tipo: 'meson:volver' }); window.close(); }
    });
    // Los filtros muestran y esconden tarjetas sin recargar. Se agrupa por tiempo: un carrusel que cambia sin parar no debe postergarlo para siempre.
    let pendiente = null;
    new MutationObserver(() => { if (!pendiente) pendiente = setTimeout(() => { pendiente = null; marcar(); }, 300); })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    marcar();
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== ERP || e.source !== window.opener || !e.data) return;
    if (e.data.tipo === 'meson:estado') {
      items = Array.isArray(e.data.items) ? e.data.items : [];
      if (!montado) { montar(); abierto = false; }
      pintar();
    } else if (e.data.tipo === 'meson:aviso') {
      clearTimeout(espera);
      mostrar({ texto: e.data.texto, falta: e.data.falta, opciones: e.data.opciones, handle: e.data.handle });
      if (!e.data.falta && !e.data.opciones) setTimeout(() => { if (aviso?.texto === e.data.texto) mostrar(null); }, 4000);
    }
  });

  // Si la atención todavía está cargando, se vuelve a saludar unas pocas veces.
  let intentos = 0;
  (function saludar() {
    if (montado || intentos++ > 5 || !window.opener || window.opener.closed) return;
    window.opener.postMessage({ tipo: 'meson:hola', url: location.href }, ERP);
    setTimeout(saludar, 1500);
  })();
})();
