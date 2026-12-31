// /public/atencion-pantalla.js
// Lo que ve el cliente en el segundo monitor de "Atención en mesón" (atencion-cliente.html). window.PANTALLA.
// `vista` la arma la página del vendedor y es lo único que se le manda a la otra ventana: nada de stock, comisiones, metas ni frases para el vendedor.
// `html` la pinta. Las dos son puras (se prueban en Node).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('./atencion-calculo.js'), require('./atencion-hoja.js'));
  else raiz.PANTALLA = fabrica(raiz.ATENCION, raiz.HOJA);
})(typeof self !== 'undefined' ? self : this, function (A, H) {
  const CANAL = 'atencion-cliente';
  const MAX_PRODUCTOS = 6;
  const MAX_OPCIONES = 3;
  const TIPO_NOMBRE = { cargador: 'cargadores', bateria: 'baterías', pantalla: 'pantallas' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const foto = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);

  // equipo = respuesta de la búsqueda; lista = lo agregado; catalogo = lo filtrado «por características» (solo si es lo que mira el vendedor).
  function vista({ equipo = null, vino = '', lista = [], catalogo = null } = {}) {
    const base = { lista: lista.map((x) => ({ nombre: x.nombre, precio: x.precio })), total: lista.reduce((a, x) => a + x.precio, 0) };
    const elegidos = new Set(lista.map((x) => x.id));
    if (catalogo) {
      const hay = catalogo.productos.filter((i) => i.stock > 0 && i.precio);
      return {
        ...base, modo: 'catalogo', tipo: catalogo.tipo, filtros: catalogo.filtros,
        puntas: catalogo.puntas.map((p) => ({ texto: p.texto, nota: p.nota, imagen: p.imagen, activa: p.activa })),
        hayMas: Math.max(0, hay.length - MAX_PRODUCTOS),
        productos: hay.slice(0, MAX_PRODUCTOS).map((i) => ({
          calidad: catalogo.tipo === 'pantalla' ? '' : A.NOMBRE_CALIDAD[i.filtros?.calidad] || '',
          titulo: H.sinSigla(i.titulo), precio: i.precio, imagen: foto(i.imagen), elegido: elegidos.has(`${catalogo.tipo}|${i.sku}`),
        })),
      };
    }
    if (equipo?.modelo && equipo.ficha) {
      const pedida = vino === 'servicio' ? 'mantencion' : vino;
      const secciones = H.armar(equipo, lista).secciones.map((s) => ({
        clave: s.clave, titulo: s.titulo, porque: s.porque, nota: s.nota, pedida: s.clave === pedida,
        opciones: s.opciones.slice(0, MAX_OPCIONES).map((o) => ({ nombre: o.nombre, detalle: o.detalle, precio: o.precio, imagen: foto(o.imagen), elegido: o.elegido })),
      })).sort((a, b) => Number(b.pedida) - Number(a.pedida));
      return { ...base, modo: 'equipo', equipo: equipo.modelo, secciones };
    }
    return { ...base, modo: 'bienvenida' };
  }

  const imagen = (u) => (foto(u) ? `<img src="${esc(u)}" alt="">` : '');

  function cuerpo(v) {
    if (v.modo === 'equipo') {
      const secciones = v.secciones.map((s) => `<section class="${s.pedida ? 'pedida' : ''}"><h2>${esc(s.titulo)}</h2><p class="porque">${esc(s.porque)}</p>
        ${s.opciones.map((o) => `<div class="opcion ${o.elegido ? 'elegido' : ''}">${imagen(o.imagen)}<div class="texto"><b>${esc(o.nombre)}</b>${o.detalle ? `<small>${esc(o.detalle)}</small>` : ''}<span class="precio">${A.pesos(o.precio)}</span></div></div>`).join('')}
        ${s.nota ? `<p class="nota">${esc(s.nota)}</p>` : ''}</section>`).join('');
      return `<h1>Para tu ${esc(v.equipo)}</h1><p class="bajada">Trabajamos los repuestos de tu equipo y también su mantención.</p>
        ${secciones ? `<div class="secciones">${secciones}</div>` : '<p class="bajada">Pregúntanos por los repuestos de este modelo.</p>'}`;
    }
    if (v.modo === 'catalogo') {
      const nombre = TIPO_NOMBRE[v.tipo] || 'repuestos';
      const puntas = v.puntas.length // aunque quede una sola, el cliente la compara con la suya
        ? `<div class="puntas"><h2>¿Cómo es la punta de tu cargador?</h2><div>${v.puntas.map((p) => `<figure class="${p.activa ? 'elegido' : ''}">${imagen(p.imagen)}<figcaption>${esc(p.texto)}${p.nota ? `<small>${esc(p.nota)}</small>` : ''}</figcaption></figure>`).join('')}</div></div>` : '';
      const productos = v.productos.map((p) => `<div class="producto ${p.elegido ? 'elegido' : ''}">${imagen(p.imagen)}${p.calidad ? `<span class="calidad">${esc(p.calidad)}</span>` : ''}<b>${esc(p.titulo)}</b><span class="precio">${A.pesos(p.precio)}</span></div>`).join('');
      return `<h1>Estamos viendo ${nombre}</h1>${v.filtros.length ? `<p class="filtros">${v.filtros.map((f) => `<span>${esc(f)}</span>`).join('')}</p>` : ''}${puntas}
        ${productos ? `<div class="productos">${productos}</div>` : '<p class="bajada">Pregúntanos: te ayudamos a encontrar el tuyo.</p>'}
        ${v.hayMas ? `<p class="bajada">Y ${v.hayMas} opciones más.</p>` : ''}`;
    }
    const servicios = [['Cargadores', A.POR_QUE.cargador], ['Baterías', A.POR_QUE.bateria], ['Pantallas', A.POR_QUE.pantalla], ['Mantención y servicio técnico', A.POR_QUE.mantencion]];
    return `<h1>Bienvenido a IndexStore</h1><p class="bajada">Cuéntanos qué equipo tienes y te mostramos lo compatible.</p>
      <div class="servicios">${servicios.map(([t, p]) => `<section><h2>${esc(t)}</h2><p class="porque">${esc(p)}</p></section>`).join('')}</div>`;
  }

  function html(v) {
    const lista = v.lista.length
      ? `<aside><h2>Tu selección</h2>${v.lista.map((x) => `<div class="linea"><span>${esc(x.nombre)}</span><span>${A.pesos(x.precio)}</span></div>`).join('')}<div class="total"><span>Total</span><span>${A.pesos(v.total)}</span></div><small>Precios con IVA</small></aside>` : '';
    return `<main>${cuerpo(v)}</main>${lista}`;
  }

  return { CANAL, vista, html };
});
