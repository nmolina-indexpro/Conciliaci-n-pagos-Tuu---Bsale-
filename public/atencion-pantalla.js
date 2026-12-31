// /public/atencion-pantalla.js
// Lo que ve el cliente: el segundo monitor de "Atención en mesón" (atencion-cliente.html) y el botón «Vista cliente». window.PANTALLA.
// Se ve como las colecciones de indexstore.cl (colores y tarjetas en atencion-pantalla.css, tomados de su hoja de estilos): si la tienda cambia, revisar aquí.
// `vista` la arma la página del vendedor y es lo único que se le manda a la otra ventana: nada de comisiones, metas, códigos ni frases para el vendedor.
// `html` la pinta. Las dos son puras (se prueban en Node).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('./atencion-calculo.js'), require('./atencion-hoja.js'));
  else raiz.PANTALLA = fabrica(raiz.ATENCION, raiz.HOJA);
})(typeof self !== 'undefined' ? self : this, function (A, H) {
  const CANAL = 'atencion-cliente';
  const MAX_PRODUCTOS = 9; // tres filas de tres, como la colección
  const MAX_OPCIONES = 3;
  const ARCHIVOS = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/';
  const LOGO = ARCHIVOS + 'logo_indexstore_2026-02_34769b59-10ae-4632-ba81-95b23b661c6d.png?width=500';
  const LOGOS_MARCA = { hp: 'Hp-sf.webp', asus: 'Asus-sf.webp', dell: 'dell-sf.webp', lenovo: 'Lenovo-sf.webp', acer: 'Acer-sf.webp', msi: 'MSI.webp' };
  const MENU = [['cargador', 'Cargadores'], ['pantalla', 'Pantallas'], ['bateria', 'Baterías'], ['mantencion', 'Servicio técnico']];
  const TITULOS = { cargador: 'Cargadores para notebook', bateria: 'Baterías para notebook', pantalla: 'Pantallas para notebook' };
  const BADGE = { original: 'ori', daxis: 'dax', alternativo: 'alt' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const foto = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);

  // Como en la tienda: el nombre sin la punta ni la calidad (van aparte, en su etiqueta).
  const nombreCorto = (t) => H.sinSigla(t).replace(/\s+Plug\b.*$/i, '').replace(/\s*[-–]\s*(Original|Daxis|Alternativ)[^-–]*$/i, '').trim();
  function datosDeTitulo(t) {
    const m = (re) => re.exec(t)?.[1].replace(',', '.');
    const punta = /(\d[.,]\d+)\s*x\s*(\d[.,]\d+)\s*mm/i.exec(t);
    return [
      m(/(\d{1,2}(?:[.,]\d+)?)\s*V\b/i) && m(/(\d{1,2}(?:[.,]\d+)?)\s*V\b/i) + 'V',
      m(/(\d{1,2}(?:[.,]\d+)?)\s*A\b/i) && m(/(\d{1,2}(?:[.,]\d+)?)\s*A\b/i) + 'A',
      m(/(\d{2,3})\s*W\b/i) && m(/(\d{2,3})\s*W\b/i) + 'W',
      punta ? `punta ${punta[1].replace('.', ',')} × ${punta[2].replace('.', ',')}` : /usb[\s-]?c\b/i.test(t) && 'punta USB-C',
    ].filter(Boolean);
  }
  const comoEnTienda = (t) => String(t).replace(/(\d),(\d+)(\s*[VA])$/, '$1.$2$3'); // la tienda escribe 19.5V y 2.31A (la punta, con coma)
  // Mismo aviso de stock que las tarjetas de la tienda.
  const existencias = (n) => (n > 0 ? (n <= 5 ? `Solo quedan ${n}` : `En stock (${n})`) : '');

  function tarjeta({ titulo, marcas = [], calidad = '', detalles = [], precio, antes, stock, imagen, elegido }) {
    return {
      nombre: nombreCorto(titulo), marcas: marcas.filter(Boolean), calidad,
      datos: detalles.filter((d) => d && !/^punta /.test(d)).map(comoEnTienda), punta: (detalles.find((d) => /^punta /.test(d || '')) || '').replace(/^punta /, ''),
      precio, antes: antes > precio ? antes : null, stock: existencias(stock), poco: stock > 0 && stock <= 5, imagen: foto(imagen), elegido: !!elegido,
    };
  }

  // Una opción de la hoja como tarjeta: la mantención lleva su foto a todo el recuadro y la funda, su nombre de la tienda.
  function opcion(clave, o, marca) {
    if (clave === 'mantencion') return { ...tarjeta({ titulo: o.nombre, precio: o.precio, imagen: o.imagen, elegido: o.elegido }), nombre: o.nombre, llena: true };
    if (clave === 'fundas') return tarjeta({ titulo: o.nombre, precio: o.precio, stock: o.stock, imagen: o.imagen, elegido: o.elegido });
    return tarjeta({ titulo: o.detalle || o.nombre, marcas: [marca], calidad: clave === 'pantalla' ? '' : o.calidad, detalles: datosDeTitulo(o.detalle), precio: o.precio, stock: o.stock, imagen: o.imagen, elegido: o.elegido });
  }

  // equipo = respuesta de la búsqueda; lista = lo agregado; catalogo = lo filtrado «por características» (solo si es lo que mira el vendedor);
  // correo = ya se le envió esta información.
  function vista({ equipo = null, vino = '', lista = [], catalogo = null, correo = false } = {}) {
    const base = { lista: lista.map((x) => ({ nombre: x.nombre, precio: x.precio })), total: lista.reduce((a, x) => a + x.precio, 0) };
    const elegidos = new Set(lista.map((x) => x.id));
    if (catalogo) {
      const hay = catalogo.productos.filter((i) => i.stock > 0 && i.precio);
      return {
        ...base, modo: 'catalogo', tipo: catalogo.tipo, cantidad: hay.length, hayMas: Math.max(0, hay.length - MAX_PRODUCTOS),
        grupos: catalogo.grupos.map((g) => ({ f: g.f, titulo: g.titulo, opciones: g.opciones.map((o) => ({ v: o.v, texto: o.texto, nota: o.nota, activo: !!o.activo, hay: !!o.hay, imagen: foto(o.imagen) })) })),
        productos: hay.slice(0, MAX_PRODUCTOS).map((i) => tarjeta({
          titulo: i.titulo, marcas: i.filtros?.marca, calidad: catalogo.tipo === 'pantalla' ? '' : i.filtros?.calidad, detalles: i.especificaciones,
          precio: i.precio, antes: i.antes, stock: i.stock, imagen: i.imagen, elegido: elegidos.has(`${catalogo.tipo}|${i.sku}`),
        })),
      };
    }
    if (equipo?.modelo && equipo.ficha) {
      const pedida = vino === 'servicio' ? 'mantencion' : vino;
      const marca = String(A.marcaDe(equipo.modelo) || '').toLowerCase();
      const secciones = H.armar(equipo, lista).secciones.map((s) => ({
        clave: s.clave, titulo: s.titulo, porque: s.porque, nota: s.nota, pedida: s.clave === pedida,
        opciones: s.opciones.slice(0, MAX_OPCIONES).map((o) => opcion(s.clave, o, marca)),
      })).sort((a, b) => Number(b.pedida) - Number(a.pedida));
      return { ...base, modo: 'equipo', equipo: equipo.modelo, secciones, correo: !!correo };
    }
    return { ...base, modo: 'bienvenida' };
  }

  // ---- Pintado ----
  const img = (u, clase = '') => (foto(u) ? `<img ${clase ? `class="${clase}" ` : ''}src="${esc(u)}" alt="">` : '');
  const logoMarca = (m) => (LOGOS_MARCA[m] ? `<span class="cl-logo"><img src="${ARCHIVOS}${LOGOS_MARCA[m]}?width=150" alt="${esc(m.toUpperCase())}"></span>` : '');

  function producto(p) {
    const marca = p.marcas.length > 1 ? `<span class="cl-multi">${esc(p.marcas.map((m) => m.toUpperCase()).join(' · '))}</span>` : logoMarca(p.marcas[0]);
    const calidad = BADGE[p.calidad] ? `<span class="cl-badge cl-badge--${BADGE[p.calidad]}">${esc(A.NOMBRE_CALIDAD[p.calidad])}</span>` : '';
    return `<article class="cl-card ${p.elegido ? 'cl-elegida' : ''}">${p.imagen ? `<div class="cl-foto ${p.llena ? 'cl-foto--llena' : ''}">${img(p.imagen)}</div>` : ''}<div class="cl-info">
      ${marca || calidad ? `<div class="cl-tags">${marca}${calidad}</div>` : ''}<div class="cl-nombre">${esc(p.nombre)}</div>
      ${p.datos.length || p.punta ? `<div class="cl-spec">${p.datos.map((d) => `<span>${esc(d)}</span>`).join('')}${p.punta ? `<em>Punta ${esc(p.punta)}</em>` : ''}</div>` : ''}
      <div class="cl-compra"><div><div class="cl-precios"><b class="cl-precio">${A.pesos(p.precio)}</b>${p.antes ? `<s>${A.pesos(p.antes)}</s>` : ''}</div>${p.stock ? `<div class="cl-stock ${p.poco ? 'cl-poco' : ''}">${esc(p.stock)}</div>` : ''}</div>
      ${p.elegido ? '<span class="cl-elegido">Agregado</span>' : ''}</div></div></article>`;
  }

  // La columna de filtros de la colección, con lo que el vendedor ha marcado (es para mirar y señalar: no se toca).
  function filtros(v) {
    const boton = (g, o) => {
      const clase = `cl-f ${o.activo ? 'cl-on' : ''} ${o.hay || o.activo ? '' : 'cl-sin'}`;
      if (g.f === 'marca') return `<span class="${clase}">${logoMarca(o.v) || `<b>${esc(o.texto)}</b>`}</span>`;
      if (g.f === 'punta' || o.imagen) return `<span class="${clase} cl-f--foto">${img(o.imagen, 'cl-redonda')}<b>${esc(o.texto)}</b>${o.nota ? `<small>${esc(o.nota)}</small>` : ''}</span>`;
      return `<span class="${clase}"><b>${esc(comoEnTienda(o.texto))}</b></span>`;
    };
    return v.grupos.map((g) => {
      const titulo = g.f === 'marca' ? 'Marca de tu notebook' : g.titulo;
      const todas = g.f === 'marca' ? `<span class="cl-f ${g.opciones.some((o) => o.activo) ? '' : 'cl-on'}"><b>Todas</b></span>` : '';
      const tipo = ['marca', 'volt', 'punta', 'calidad', 'amp', 'watt'].includes(g.f) ? g.f : 'otro';
      return `<div class="cl-grupo cl-grupo--${tipo}"><div class="cl-rotulo">${esc(titulo)}</div><div class="cl-opciones">${todas}${g.opciones.map((o) => boton(g, o)).join('')}</div></div>`;
    }).join('');
  }

  function cuerpo(v) {
    if (v.modo === 'equipo') {
      const seccion = (s) => `<section class="cl-seccion"><div class="cl-cabeza"><h2>${esc(s.titulo)}</h2><p>${esc(s.porque)}</p></div>
        <div class="cl-lista">${s.opciones.map(producto).join('')}</div>${s.nota ? `<p class="cl-nota">${esc(s.nota)}</p>` : ''}</section>`;
      // Para no alargar la pantalla, la funda va al lado de la mantención (salvo que la mantención sea lo que vino a buscar y vaya arriba).
      const mant = v.secciones.find((s) => s.clave === 'mantencion' && !s.pedida), fundas = v.secciones.find((s) => s.clave === 'fundas');
      const juntas = mant && fundas ? [mant, fundas] : [];
      const secciones = v.secciones.filter((s) => !juntas.includes(s)).map(seccion).join('') + (juntas.length ? `<div class="cl-doble">${juntas.map(seccion).join('')}</div>` : '');
      return `<div class="cl-titulo"><h1>Para tu ${esc(v.equipo)}</h1><span>Trabajamos los repuestos de tu equipo y también su mantención</span></div>
        ${v.correo ? '<p class="cl-enviado">Te enviamos esta información a tu correo para que la guardes.</p>' : ''}
        ${secciones || '<p class="cl-nota">Pregúntanos por los repuestos de este modelo.</p>'}`;
    }
    if (v.modo === 'catalogo') {
      return `<div class="cl-titulo"><h1>${esc(TITULOS[v.tipo] || 'Repuestos para notebook')}</h1><span>${v.cantidad} producto${v.cantidad === 1 ? '' : 's'}</span></div>
        <div class="cl-coleccion"><div class="cl-filtros">${filtros(v)}</div><div>
          ${v.productos.length ? `<div class="cl-lista">${v.productos.map(producto).join('')}</div>` : '<p class="cl-nota">Pregúntanos: te ayudamos a encontrar el tuyo.</p>'}
          ${v.hayMas ? `<p class="cl-nota">Y ${v.hayMas} opciones más.</p>` : ''}</div></div>`;
    }
    const servicios = [['Cargadores', A.POR_QUE.cargador], ['Pantallas', A.POR_QUE.pantalla], ['Baterías', A.POR_QUE.bateria], ['Servicio técnico', A.POR_QUE.mantencion]];
    return `<div class="cl-titulo"><h1>Bienvenido a IndexStore</h1><span>Cuéntanos qué equipo tienes y te mostramos lo compatible</span></div>
      <div class="cl-bienvenida">${servicios.map(([t, p]) => `<article class="cl-card"><div class="cl-info"><h2>${esc(t)}</h2><p>${esc(p)}</p></div></article>`).join('')}</div>`;
  }

  function html(v) {
    const activo = v.modo === 'catalogo' ? v.tipo : v.modo === 'equipo' ? v.secciones.find((s) => s.pedida)?.clave : '';
    const lista = v.lista.length
      ? `<aside class="cl-carro"><h2>Tu selección</h2>${v.lista.map((x) => `<div class="cl-linea"><span>${esc(x.nombre)}</span><b>${A.pesos(x.precio)}</b></div>`).join('')}<div class="cl-total"><span>Total</span><b>${A.pesos(v.total)}</b></div><small>Precios con IVA</small></aside>` : '';
    return `<div class="cl">
      <div class="cl-encabezado"><img src="${LOGO}" alt="IndexStore — Expertos en repuestos y servicio técnico"><div>${H.CONTACTO.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>
      <div class="cl-menu">${MENU.map(([k, t]) => `<span class="${k === activo ? 'cl-on' : ''}">${t}</span>`).join('')}</div>
      <div class="cl-cuerpo"><main>${cuerpo(v)}</main>${lista}</div></div>`;
  }

  return { CANAL, vista, html, nombreCorto, datosDeTitulo };
});
