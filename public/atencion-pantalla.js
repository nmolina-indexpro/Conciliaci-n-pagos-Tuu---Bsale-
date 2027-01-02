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
  const MAX_BUSQUEDA = 3; // lo que el vendedor está buscando: una fila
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

  // La franja de la pantalla del cliente: lo que el vendedor tiene para ofrecerle además de lo que vino a buscar (pedida). Solo lo que hay, a su precio:
  // nada de descuentos ni urgencias que no existan. Sin el equipo no se sabe qué es compatible: se pide el modelo, y quedan la mantención y las fundas (de la
  // medida de la pantalla que haya elegido, o las dos más comunes; `fundas` = { pulgadas, fundas }).
  function ofertas({ equipo = null, servicios = [], pedida = '', lista = [], fundas: sueltas = null }) {
    const conEquipo = !!(equipo?.modelo && equipo.ficha);
    const origen = conEquipo ? equipo : { modelo: '', ficha: {}, servicios, pulgadas: sueltas?.pulgadas, fundas: sueltas?.fundas };
    const secciones = H.armar(origen, lista).secciones;
    const de = (clave) => secciones.find((s) => s.clave === clave)?.opciones || [];
    const item = (o, nombre, extra = {}) => ({ nombre, precio: o.precio, desde: false, stock: o.stock > 0 && o.stock <= 5 ? existencias(o.stock) : '', imagen: foto(o.imagen), llena: false, elegido: !!o.elegido, ...extra });
    const salida = [];
    const repuesto = (clave, titulo, texto, nombre) => {
      const opciones = de(clave);
      if (pedida === clave || !opciones.length || A.reglasCatalogo(equipo.modelo).sinEncargo[clave]) return;
      // Si ya eligió una se muestra esa; si no, la más económica («desde»).
      const puesta = opciones.find((o) => o.elegido);
      const o = puesta || opciones.reduce((a, b) => (b.precio < a.precio ? b : a));
      salida.push({ clave, titulo, texto, items: [item(o, nombre, { desde: !puesta && opciones.some((x) => x.precio !== o.precio) })] });
    };
    if (conEquipo) {
      // El año estimado por IA no se le afirma al cliente: solo el que confirmó el vendedor.
      const anios = equipo.anio?.origen === 'manual' ? new Date().getFullYear() - equipo.anio.anio : 0;
      repuesto('bateria', '¿Cuánto te dura la batería?', anios >= 3 ? `Tu equipo tiene cerca de ${anios} años y tenemos la compatible.` : 'Tenemos la batería compatible con tu equipo.', 'Batería compatible');
      if (pedida === 'bateria') repuesto('cargador', 'Cuida tu batería nueva', 'Un cargador en buen estado la protege.', 'Cargador compatible');
    } else if (pedida !== 'bateria' && !lista.some((x) => String(x.id).startsWith('bateria|'))) {
      salida.push({ clave: 'bateria', titulo: '¿Cuánto te dura la batería?', texto: 'Dinos el modelo de tu notebook y te decimos si tenemos la compatible.', items: [] });
    }
    const mantencion = de('mantencion').slice(0, 2);
    if (pedida !== 'mantencion' && mantencion.length) {
      salida.push({ clave: 'mantencion', titulo: 'Dale más vida a tu equipo', texto: 'La limpieza interna baja la temperatura.', items: mantencion.map((o) => item(o, o.nombre, { llena: true })) });
    }
    const fundas = de('fundas').slice(0, 2);
    if (fundas.length) salida.push({ clave: 'fundas', titulo: 'Protege tu notebook', texto: origen.pulgadas ? `De la medida de tu pantalla (${origen.pulgadas} pulgadas).` : 'La mayoría de los notebooks es de 14 o 15,6 pulgadas.', items: fundas.map((o) => item(o, o.nombre)) });
    return salida;
  }

  // Lo que el vendedor está buscando en toda la tienda: solo lo que se puede llevar, sin códigos. Cargadores y baterías van con su etiqueta de calidad.
  const deBusqueda = (productos) => (productos || []).filter((p) => p.precio > 0 && (p.stock > 0 || p.tipo === 'servicio')).slice(0, MAX_BUSQUEDA)
    .map((p) => {
      const calidad = p.tipo === 'cargador' || p.tipo === 'bateria' ? A.calidadDe(p.sku, p.titulo) : '';
      const nombre = H.sinSigla(p.titulo);
      return {
        ...tarjeta({ titulo: p.titulo, calidad, precio: p.precio, stock: p.tipo === 'servicio' ? null : p.stock, imagen: p.imagen }),
        nombre: calidad ? nombre.replace(/\s*[-–]\s*(Original|Daxis|Alternativ)[^-–]*$/i, '') : nombre,
      };
    });

  // Sus datos para el documento, para que los revise. Los de un cliente que ya estaba guardado van medio tapados (hay más gente en la tienda).
  const tapar = (v) => {
    const s = String(v || '');
    if (s.includes('@')) return s.replace(/^(.{2})[^@]*/, '$1•••');
    return s.length > 4 ? '•••• ' + s.slice(-4) : s;
  };
  const DATOS = [['nombre', 'Nombre'], ['razonSocial', 'Razón social'], ['rut', 'RUT'], ['giro', 'Giro'], ['direccion', 'Dirección'], ['comuna', 'Comuna'], ['ciudad', 'Ciudad'], ['email', 'Correo'], ['telefono', 'Teléfono']];
  function datosDeCliente(c) {
    if (!c?.datos) return null;
    const d = { ...c.datos };
    // Cliente guardado: su nombre ya viene completo, sin repetir la razón social ni su dirección. Nuevo: nombres y apellidos juntos.
    if (c.guardado) { // lo que se está corrigiendo se muestra entero, para que lo revise
      const nuevo = new Set(c.cambios || []);
      for (const k of ['razonSocial', 'giro', 'direccion', 'comuna', 'ciudad']) if (!nuevo.has(k)) delete d[k];
      for (const k of ['email', 'telefono']) if (!nuevo.has(k)) d[k] = tapar(d[k]);
    }
    else if (d.apellido) d.nombre = `${d.nombre || ''} ${d.apellido}`.trim();
    const filas = DATOS.map(([k, etiqueta]) => [etiqueta, String(d[k] || '').trim().slice(0, 150)]).filter(([, v]) => v);
    return filas.length ? { documento: String(c.documento || 'Boleta').toLowerCase(), filas } : null;
  }

  // equipo = respuesta de la búsqueda; lista = lo agregado; catalogo = lo filtrado «por características» (solo si es lo que mira el vendedor);
  // correo = ya se le envió esta información; servicios = los de la mantención, para cuando todavía no se sabe el equipo; detalles = título y foto de lo agregado.
  function vista({ equipo = null, vino = '', lista = [], catalogo = null, correo = false, servicios = [], detalles = {}, fundas = null, busqueda = [], cliente = null } = {}) {
    const enCarrito = (x) => {
      const titulo = detalles[x.id]?.titulo ? nombreCorto(detalles[x.id].titulo) : '';
      return { nombre: x.nombre, precio: x.precio, titulo: titulo === x.nombre || titulo === nombreCorto(x.nombre) ? '' : titulo, imagen: foto(detalles[x.id]?.imagen) };
    };
    const base = { lista: lista.map(enCarrito), total: lista.reduce((a, x) => a + x.precio, 0), busqueda: deBusqueda(busqueda), datos: datosDeCliente(cliente) };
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
        equipo: equipo?.modelo || '', ofertas: ofertas({ equipo, servicios, pedida: catalogo.tipo, lista, fundas }),
      };
    }
    if (equipo?.modelo && equipo.ficha) {
      const pedida = vino === 'servicio' ? 'mantencion' : vino;
      const marca = String(A.marcaDe(equipo.modelo) || '').toLowerCase();
      // Arriba, los repuestos de su equipo (y la mantención si es lo que vino a buscar); lo demás va en la franja.
      const secciones = H.armar(equipo, lista).secciones.filter((s) => A.CATEGORIAS.includes(s.clave) || (s.clave === 'mantencion' && pedida === 'mantencion')).map((s) => ({
        clave: s.clave, titulo: s.titulo, porque: s.porque, nota: s.nota, pedida: s.clave === pedida,
        opciones: s.opciones.slice(0, MAX_OPCIONES).map((o) => opcion(s.clave, o, marca)),
      })).sort((a, b) => Number(b.pedida) - Number(a.pedida));
      return { ...base, modo: 'equipo', equipo: equipo.modelo, secciones, ofertas: ofertas({ equipo, pedida, lista }), correo: !!correo };
    }
    // Con algo en el carrito no se vuelve a la bienvenida pelada: se le sigue ofreciendo lo demás.
    return { ...base, modo: 'bienvenida', ofertas: lista.length ? ofertas({ servicios, lista, fundas }) : [] };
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

  const oferta = (i) => `<div class="cl-of-item ${i.elegido ? 'cl-elegida' : ''}">${i.imagen ? `<div class="cl-foto ${i.llena ? 'cl-foto--llena' : ''}">${img(i.imagen)}</div>` : ''}<div class="cl-info">
    <div class="cl-nombre">${esc(i.nombre)}</div><div class="cl-precios">${i.desde ? '<small>desde</small>' : ''}<b class="cl-precio">${A.pesos(i.precio)}</b></div>
    ${i.stock ? `<div class="cl-stock cl-poco">${esc(i.stock)}</div>` : ''}${i.elegido ? '<span class="cl-elegido">Agregado</span>' : ''}</div></div>`;
  function franja(v) {
    if (!v.ofertas?.length) return '';
    return `<section class="cl-franja"><div class="cl-franja-cab"><b>Aprovecha tu visita</b><h2>Además, para tu ${esc(v.equipo || 'notebook')}</h2></div>
      <div class="cl-ofertas">${v.ofertas.map((o) => `<article class="cl-oferta cl-oferta--${o.items.length}"><h3>${esc(o.titulo)}</h3><p>${esc(o.texto)}</p>
        <div class="cl-of-items">${o.items.map(oferta).join('')}</div></article>`).join('')}</div></section>`;
  }

  // Arriba de todo: sus datos (si se está armando el documento) y lo que el vendedor está buscando.
  function ahora(v) {
    const datos = v.datos ? `<section class="cl-datos"><h2>Revisa tus datos para la ${esc(v.datos.documento)}</h2><div class="cl-datos-filas">${v.datos.filas.map(([k, x]) => `<div><small>${esc(k)}</small><b>${esc(x)}</b></div>`).join('')}</div></section>` : '';
    const buscando = v.busqueda?.length ? `<section class="cl-buscando"><h2>Estamos buscando para ti</h2><div class="cl-lista">${v.busqueda.map(producto).join('')}</div></section>` : '';
    return datos + buscando;
  }

  function cuerpo(v) {
    if (v.modo === 'equipo') {
      const seccion = (s) => `<section class="cl-seccion"><div class="cl-cabeza"><h2>${esc(s.titulo)}</h2><p>${esc(s.porque)}</p></div>
        <div class="cl-lista">${s.opciones.map(producto).join('')}</div>${s.nota ? `<p class="cl-nota">${esc(s.nota)}</p>` : ''}</section>`;
      return `<div class="cl-titulo"><h1>Para tu ${esc(v.equipo)}</h1><span>Trabajamos los repuestos de tu equipo y también su mantención</span></div>
        ${v.correo ? '<p class="cl-enviado">Te enviamos esta información a tu correo para que la guardes.</p>' : ''}
        ${v.secciones.map(seccion).join('') || '<p class="cl-nota">Pregúntanos por los repuestos de este modelo.</p>'}
        ${franja(v)}`;
    }
    if (v.modo === 'catalogo') {
      return `<div class="cl-titulo"><h1>${esc(TITULOS[v.tipo] || 'Repuestos para notebook')}</h1><span>${v.cantidad} producto${v.cantidad === 1 ? '' : 's'}</span></div>
        <div class="cl-coleccion"><div class="cl-filtros">${filtros(v)}</div><div>
          ${v.productos.length ? `<div class="cl-lista">${v.productos.map(producto).join('')}</div>` : '<p class="cl-nota">Pregúntanos: te ayudamos a encontrar el tuyo.</p>'}
          ${v.hayMas ? `<p class="cl-nota">Y ${v.hayMas} opciones más.</p>` : ''}
          ${franja(v)}</div></div>`;
    }
    if (v.lista.length) {
      return `<div class="cl-titulo"><h1>Completa tu compra</h1><span>Mira lo que además tenemos para tu notebook</span></div>${franja(v)}`;
    }
    if (v.busqueda?.length || v.datos) return ''; // lo de arriba ocupa el lugar de la bienvenida
    const servicios = [['Cargadores', A.POR_QUE.cargador], ['Pantallas', A.POR_QUE.pantalla], ['Baterías', A.POR_QUE.bateria], ['Servicio técnico', A.POR_QUE.mantencion]];
    return `<div class="cl-titulo"><h1>Bienvenido a IndexStore</h1><span>Cuéntanos qué equipo tienes y te mostramos lo compatible</span></div>
      <div class="cl-bienvenida">${servicios.map(([t, p]) => `<article class="cl-card"><div class="cl-info"><h2>${esc(t)}</h2><p>${esc(p)}</p></div></article>`).join('')}</div>`;
  }

  function html(v) {
    const activo = v.modo === 'catalogo' ? v.tipo : v.modo === 'equipo' ? v.secciones.find((s) => s.pedida)?.clave : '';
    const lista = v.lista.length
      ? `<aside class="cl-carro"><h2>Tu carrito</h2>${v.lista.map((x) => `<div class="cl-linea">${img(x.imagen)}<div class="cl-linea-info"><span>${esc(x.nombre)}</span>${x.titulo ? `<small>${esc(x.titulo)}</small>` : ''}</div><b>${A.pesos(x.precio)}</b></div>`).join('')}<div class="cl-total"><span>Total</span><b>${A.pesos(v.total)}</b></div><small>Precios con IVA</small></aside>` : '';
    return `<div class="cl">
      <div class="cl-encabezado"><img src="${LOGO}" alt="IndexStore — Expertos en repuestos y servicio técnico"><div>${H.CONTACTO.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>
      <div class="cl-menu">${MENU.map(([k, t]) => `<span class="${k === activo ? 'cl-on' : ''}">${t}</span>`).join('')}</div>
      <div class="cl-cuerpo"><main>${ahora(v)}${cuerpo(v)}</main>${lista}</div></div>`;
  }

  return { CANAL, vista, html, nombreCorto, datosDeTitulo };
});
