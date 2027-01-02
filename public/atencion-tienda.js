// /public/atencion-tienda.js
// Lado del ERP de «Vender desde la tienda web»: abre indexstore.cl en otra pestaña y conversa con su burbuja «Venta» (tienda-meson.js) por postMessage.
// La tienda solo dice qué ficha se tocó; el producto lo resuelve el ERP (acción `de-tienda`). Lo usa atencion-meson.js a través de window.TIENDA_UI.
(function () {
  const TIENDA = 'https://www.indexstore.cl';
  const ORIGENES = [TIENDA, 'https://indexstore.cl'];
  const GUARDADA = 'mesonUrlTienda'; // última página que miró, para volver a abrir ahí
  let datos = null, ventana = null, origen = null;

  const deLaTienda = (url) => { try { return ORIGENES.includes(new URL(url).origin); } catch { return false; } };
  function recordar(url) { if (deLaTienda(url)) { try { sessionStorage.setItem(GUARDADA, url); } catch { /* almacenamiento bloqueado */ } } }
  function destino() {
    let url = null;
    try { url = sessionStorage.getItem(GUARDADA); } catch { /* almacenamiento bloqueado */ }
    const u = new URL(url && deLaTienda(url) ? url : TIENDA + '/');
    u.searchParams.set('meson', '1');
    return u.href;
  }

  function enviar(mensaje) { if (ventana && !ventana.closed && origen) ventana.postMessage(mensaje, origen); }
  function publicar() { if (datos) enviar({ tipo: 'meson:estado', items: datos.lista() }); }
  const avisar = (texto, falta, extra) => enviar({ tipo: 'meson:aviso', texto, falta: !!falta, ...extra });

  async function agregar(m) {
    const consulta = m.sku ? { sku: m.sku } : { handle: m.handle, variante: m.variante || '' };
    let r;
    try { r = await datos.api('de-tienda', { query: '&' + new URLSearchParams(consulta) }); } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
    if (r.error) return avisar(r.error, true);
    const productos = r.productos || [];
    if (!productos.length) return avisar('Ese producto no tiene un código para vender: búscalo en el ERP.', true);
    if (productos.length > 1) return avisar('¿Cuál lleva?', false, { handle: m.handle, opciones: productos.map((p) => ({ sku: p.sku, titulo: p.titulo, precio: p.precio, stock: p.stock })) });
    const respuesta = datos.agregar({ ...productos[0], handle: m.handle || null });
    publicar();
    avisar(respuesta?.texto || '', respuesta?.falta);
  }

  function recibir(e) {
    if (!datos || !ORIGENES.includes(e.origin) || !e.data || typeof e.data.tipo !== 'string') return;
    const m = e.data;
    if (!m.tipo.startsWith('meson:')) return;
    ventana = e.source; origen = e.origin;
    recordar(m.url);
    if (m.tipo === 'meson:hola') publicar();
    else if (m.tipo === 'meson:agregar') agregar(m);
    else if (m.tipo === 'meson:quitar') { datos.quitar(String(m.id || '')); publicar(); }
  }

  function abrir() {
    // Sin «noopener»: la tienda necesita poder contestarle a esta pestaña.
    const w = window.open(destino(), 'tiendaMeson');
    if (!w) datos.aviso('El navegador bloqueó la pestaña de la tienda. Permite las ventanas emergentes de esta página.');
    else ventana = w;
  }

  function iniciar(opciones) {
    datos = opciones;
    window.addEventListener('message', recibir);
    document.getElementById('abrirTienda').addEventListener('click', abrir);
  }

  window.TIENDA_UI = { iniciar, publicar };
})();
