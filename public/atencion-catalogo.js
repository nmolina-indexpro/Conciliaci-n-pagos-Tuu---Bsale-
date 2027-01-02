// /public/atencion-catalogo.js
// Camino «Por características» de "Atención en mesón": filtros y tarjetas (cálculo en atencion-filtros.js, datos de ?recurso=atencion-meson&accion=catalogo).
// atencion-meson.js lo pinta dentro de #resultado, junto a la misma caja «Esta atención», y le pasa los clics (window.CATALOGO_UI).
(function () {
  const A = window.ATENCION;
  const F = window.FILTROS;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);
  const TIPOS = [['cargador', 'Cargadores'], ['bateria', 'Baterías'], ['pantalla', 'Pantallas']];
  const PASO = 24;
  // Fotos de las puntas: son los mismos archivos que usa la tienda.
  const ARCHIVOS = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/';
  const FOTO_PLANA = { 'usb-c': 'PUNTAS_FILTROS_USB-C.jpg', 'usb-rectangular-amarilla': 'PUNTAS_FILTROS_USB.jpg', 'usb-p-naranja': 'PUNTAS_FILTROS_USB-P.jpg', 'micro-usb': 'PUNTAS_FILTROS_Micro-USB.jpg', '3-0-x-1-0-mm': 'PUNTAS_FILTROS_3.0x1.0mm.jpg', '4-8-x-1-7-mm': 'PUNTAS_FILTROS_4.8x1.7mm.jpg', '7-9-x-5-5-mm': 'PUNTAS_FILTROS_7.9x5.5mm.jpg' };
  const fotoPunta = (p) => ARCHIVOS + encodeURIComponent(FOTO_PLANA[p] || `punta-frente-${p}.jpg`) + '?width=120';

  const S = { tipo: 'cargador', sel: {}, buscado: '', limite: PASO, datos: {}, errores: {}, cargando: {} };
  let cambiar = () => {};

  async function cargar(tipo) {
    if (S.datos[tipo] || S.cargando[tipo]) return;
    S.cargando[tipo] = true; delete S.errores[tipo];
    let r;
    try {
      const res = await fetch('/api/negocio?recurso=atencion-meson&accion=catalogo&tipo=' + tipo);
      r = await res.json().catch(() => ({ error: 'El servidor no respondió como se esperaba.' }));
    } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
    S.cargando[tipo] = false;
    if (r.error || !r.items) S.errores[tipo] = r.error || 'No se pudo leer el catálogo.';
    else S.datos[tipo] = r;
    cambiar();
  }

  function elegirTipo(tipo) {
    if (S.tipo !== tipo) { S.tipo = tipo; S.sel = {}; S.buscado = ''; S.limite = PASO; $('buscarCatalogo').value = ''; }
    cargar(tipo);
    cambiar();
  }

  const chipsTipo = () => TIPOS.map(([k, v]) => `<button type="button" class="chip" data-cat="${k}" aria-pressed="${S.tipo === k}">${v}</button>`).join('');

  function grupo(g) {
    const botones = g.opciones.map((o) => {
      const foto = g.f === 'punta' ? fotoPunta(o.v) : urlSegura(o.foto);
      return `<button type="button" class="opcion ${g.foto ? 'con-foto' : ''} ${o.hay || o.activo ? '' : 'sin'}" data-filtro="${g.f}" data-valor="${esc(o.v)}" aria-pressed="${o.activo}">
        ${foto ? `<img src="${esc(foto)}" alt="" loading="lazy" width="56" height="40">` : ''}<span>${esc(o.texto)}</span>${o.nota ? `<small>${esc(o.nota)}</small>` : ''}</button>`;
    }).join('');
    return `<div class="grupo"><span class="lbl">${esc(g.titulo)}</span><div class="opciones">${botones}</div></div>`;
  }

  function especificaciones(tipo, f) {
    if (tipo === 'cargador') return [f.volt && F.texto('volt', f.volt), f.amp && F.texto('amp', f.amp), f.watt && F.texto('watt', f.watt), f.punta && 'punta ' + F.texto('punta', f.punta)];
    if (tipo === 'bateria') return [f.codigo, f.montaje && F.texto('montaje', f.montaje)];
    return [f.pulgadas && F.texto('pulgadas', f.pulgadas), f.resolucion, f.pines && F.texto('pines', f.pines), f.formato, f.soportes && F.texto('soportes', f.soportes), f.refresco && F.texto('refresco', f.refresco), f.condicion === 'segunda' && '2ª selección'];
  }

  function tarjeta(tipo, i, lista) {
    const id = `${tipo}|${i.sku}`, puesto = lista.some((x) => x.id === id);
    const calidad = tipo === 'pantalla' ? '' : `<span class="tag">${esc(A.NOMBRE_CALIDAD[i.filtros.calidad])}</span>`;
    return `<div class="prod">
      ${urlSegura(i.imagen) ? `<img src="${esc(i.imagen)}" alt="" loading="lazy" width="80" height="80">` : '<span class="sin-foto"></span>'}
      <div class="prod-info">${calidad}<div class="prod-titulo">${esc(i.titulo)}</div>
        <div class="det">${especificaciones(tipo, i.filtros).filter(Boolean).map(esc).join(' · ')}</div>
        <div class="det"><span class="sku">${esc(i.sku)}</span>${urlSegura(i.url) ? ` · <a href="${esc(i.url)}" target="_blank" rel="noopener">ver ficha</a>` : ''}</div>
        <span class="badge ${i.stock > 0 ? 'si' : 'no'}">${i.stock > 0 ? `${i.stock} en stock según la tienda web` : 'Sin stock según la tienda web'}</span></div>
      <div class="der"><span class="precio">${i.precio ? A.pesos(i.precio) : 'Sin precio'}</span>
        <button type="button" data-agregar="${esc(id)}" data-nombre="${esc(i.nombre)}" data-precio="${Number(i.precio) || 0}" aria-pressed="${puesto}" ${(!(i.stock > 0) || !i.precio) && !puesto ? 'disabled' : ''}>${puesto ? 'Agregado' : 'Agregar'}</button></div></div>`;
  }

  // Previsualización del buscador: los productos del tipo elegido que más se parecen.
  function sugerir(texto) {
    const items = S.datos[S.tipo]?.items || [];
    return window.BUSCADOR.mejores(texto, items, { texto: (i) => `${i.titulo} ${i.sku}`, completo: true, extra: (i) => (i.stock > 0 ? 500 : 0) })
      .map((i) => ({ valor: { sku: i.sku }, titulo: i.titulo, imagen: urlSegura(i.imagen), nota: `${i.sku} · ${i.precio ? A.pesos(i.precio) : 'sin precio'} · ${i.stock > 0 ? `${i.stock} en stock` : 'sin stock'}` }));
  }
  function ver(sku) { S.sel = {}; S.buscado = sku; S.limite = PASO; $('buscarCatalogo').value = sku; cambiar(); }

  // Muestra los cargadores que calzan con lo leído en una etiqueta. Devuelve lo que no se pudo respetar (o null si no hay catálogo).
  async function porEtiqueta(leido) {
    S.tipo = 'cargador'; S.sel = {}; S.buscado = ''; S.limite = PASO; $('buscarCatalogo').value = '';
    await cargar('cargador');
    for (let i = 0; i < 100 && S.cargando.cargador; i++) await new Promise((r) => setTimeout(r, 100));
    if (!S.datos.cargador) { cambiar(); return null; }
    const { sel, sin } = F.porEtiqueta(S.datos.cargador.items, leido);
    S.sel = sel; cambiar();
    return sin;
  }

  // Qué se está viendo, para saber qué ofrecer además.
  function viendo() {
    const buscando = Object.keys(S.sel).length > 0 || !!S.buscado.trim();
    return { tipo: S.tipo, buscando, visibles: buscando && S.datos[S.tipo] ? F.resultados(S.datos[S.tipo].items, S.sel, S.buscado) : [] };
  }

  // Lo que ve el cliente en su pantalla (atencion-pantalla.js): los mismos filtros, para que señale su punta, y los productos que van quedando.
  function paraCliente() {
    const items = S.datos[S.tipo]?.items;
    if (!items) return null; // todavía cargando
    return {
      tipo: S.tipo,
      grupos: F.opciones(S.tipo, items, S.sel, S.buscado).map((g) => ({ f: g.f, titulo: g.titulo, opciones: g.opciones.map((o) => ({ ...o, imagen: g.f === 'punta' ? fotoPunta(o.v) : o.foto })) })),
      // Sin nada marcado se muestran los de la colección, como en la tienda.
      productos: (viendo().buscando ? viendo().visibles : F.resultados(items, S.sel, S.buscado)).map((i) => ({ ...i, especificaciones: especificaciones(S.tipo, i.filtros).filter(Boolean) })),
    };
  }

  // Título y foto de algo del catálogo, para mostrarlo en el carrito del cliente.
  function detalle(tipo, sku) {
    const i = S.datos[tipo]?.items.find((x) => String(x.sku).toUpperCase() === String(sku).toUpperCase());
    return i ? { titulo: i.titulo, imagen: i.imagen } : null;
  }

  // Contenido de #resultado en este camino. caja = la caja «Esta atención»; sugerencia = lo que se le puede ofrecer además (va entre filtros y productos,
  // para que se vea junto a lo encontrado sin mover los botones de filtro).
  function html(lista, caja, sugerencia = '') {
    const tipo = S.tipo, datos = S.datos[tipo];
    let cuerpo;
    if (S.errores[tipo]) cuerpo = `<div class="avisos">${esc(S.errores[tipo])} <button type="button" class="btn-ghost" data-reintentar="1">Reintentar</button></div>`;
    else if (!datos) cuerpo = '<div class="vacio">Cargando el catálogo…</div>';
    else {
      const hallados = F.resultados(datos.items, S.sel, S.buscado);
      const conStock = hallados.filter((i) => i.stock > 0).length;
      const filtrado = Object.keys(S.sel).length || S.buscado;
      cuerpo = `<div class="panel filtros">${F.opciones(tipo, datos.items, S.sel, S.buscado).map(grupo).join('')}</div>${sugerencia}
        <div class="cabeza"><h2>${!hallados.length ? 'Sin resultados' : conStock === 1 ? '1 disponible' : `${conStock} disponibles`}</h2>${filtrado ? '<button type="button" class="btn-link" data-limpiar="1">Quitar filtros</button>' : ''}</div>
        ${datos.incompleto ? '<div class="avisos">El catálogo es muy grande: puede faltar algún producto.</div>' : ''}
        <div class="prods">${hallados.slice(0, S.limite).map((i) => tarjeta(tipo, i, lista)).join('')}</div>
        ${hallados.length > S.limite ? `<button type="button" class="btn-ghost" data-mas="1">Ver más (${hallados.length - S.limite})</button>` : ''}`;
    }
    // En pantallas angostas la caja queda bajo la lista: un acceso fijo evita bajar hasta el final.
    const total = lista.reduce((a, x) => a + x.precio, 0);
    const atajo = lista.length ? `<button type="button" class="btn-primary ir-carro" data-ir-carro="1">Ver atención (${lista.length}) · ${A.pesos(total)}</button>` : '';
    return `<div class="cuerpo"><div>${datos ? '' : sugerencia}${cuerpo}${atajo}</div>${caja}</div>`;
  }

  // Devuelve true si el clic era de este camino.
  function clic(b) {
    if (b.dataset.irCarro) { document.querySelector('#resultado .cuerpo > :last-child')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return true; }
    if (b.dataset.filtro) { S.sel = F.elegir(S.tipo, S.datos[S.tipo].items, S.sel, b.dataset.filtro, b.dataset.valor); S.limite = PASO; }
    else if (b.dataset.limpiar) { S.sel = {}; S.buscado = ''; S.limite = PASO; $('buscarCatalogo').value = ''; }
    else if (b.dataset.mas) S.limite += PASO;
    else if (b.dataset.reintentar) { delete S.errores[S.tipo]; cargar(S.tipo); }
    else return false;
    cambiar();
    return true;
  }

  function iniciar(alCambiar) {
    cambiar = alCambiar;
    $('tiposCatalogo').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) elegirTipo(b.dataset.cat); });
    $('buscarCatalogo').addEventListener('input', (e) => { S.buscado = e.target.value; S.limite = PASO; cambiar(); });
    // Una foto que no exista no debe dejar el ícono roto.
    $('resultado').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
  }

  window.CATALOGO_UI = { iniciar, html, clic, chipsTipo, sugerir, ver, viendo, paraCliente, detalle, porEtiqueta, abrir: () => { cargar(S.tipo); }, reiniciar: () => { S.sel = {}; S.buscado = ''; S.limite = PASO; $('buscarCatalogo').value = ''; } };
})();
