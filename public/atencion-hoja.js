// /public/atencion-hoja.js
// Hoja del equipo para el cliente: los repuestos compatibles con su modelo, por qué le conviene cada uno y su mantención. En pantalla se puede agregar a la atención;
// impresa acompaña la boleta, factura o cotización. Solo muestra lo que hay en stock. `armar` y `html` son puras (se prueban en Node); el resto usa la página.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('./atencion-calculo.js')); else raiz.HOJA = fabrica(raiz.ATENCION);
})(typeof self !== 'undefined' ? self : this, function (A) {
  const LOGO = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/logo_y_slogan_-_bco_Mesa_de_trabajo_2.png?v=1768595366';
  const CONTACTO = ['La Concepción 81, of. 1904, piso 19, Providencia (Metro Pedro de Valdivia)', 'WhatsApp +56 9 9315 5114 · indexstore.cl'];
  const MANTENCION = ['limpieza', 'formateo'];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Las calidades se nombran Original, Daxis y Alternativo: la sigla interna no sale en un papel para el cliente.
  const sinSigla = (t) => String(t || '').replace(/\s*[-–|(]?\s*\bDM\b\)?/g, '').trim();

  // equipo = { modelo, ficha, servicios } (respuesta de la búsqueda); lista = lo que está en la atención.
  function armar(equipo, lista = []) {
    const { modelo, ficha, servicios } = equipo;
    const elegidos = new Set(lista.map((x) => x.id));
    const orden = { original: 0, daxis: 1, alternativo: 2 };
    const reglas = A.reglasCatalogo(modelo);
    const secciones = A.CATEGORIAS.filter((c) => !(c === 'pantalla' && reglas.sinPantalla)).map((c) => ({
      clave: c, titulo: A.NOMBRE_CATEGORIA[c], porque: A.POR_QUE[c],
      nota: c === 'bateria' ? 'Si la quieres instalada, pregunta el valor en el mesón.' : '',
      opciones: A.conStock(ficha?.[c]).filter((i) => i.precio)
        .sort((a, b) => (orden[a.calidad] ?? 9) - (orden[b.calidad] ?? 9) || a.precio - b.precio)
        .map((i) => ({
          id: `${c}|${i.sku}`, sku: i.sku, precio: i.precio, detalle: sinSigla(i.repuesto),
          nombre: c === 'pantalla' ? 'Pantalla compatible' : A.NOMBRE_CALIDAD[i.calidad],
          carro: c === 'pantalla' ? 'Pantalla' : `${A.NOMBRE_CATEGORIA[c]} ${A.NOMBRE_CALIDAD[i.calidad]}`,
          elegido: elegidos.has(`${c}|${i.sku}`), imagen: i.imagen || null, calidad: i.calidad, stock: i.stock, url: i.url || null, // los usan la vista del cliente y el correo
        })),
    })).filter((s) => s.opciones.length);

    const mac = A.palabras(modelo).includes('macbook');
    const mantencion = (servicios || []).filter((s) => MANTENCION.includes(s.clave) && s.precio && !(mac && s.clave === 'formateo'))
      .map((s) => ({ id: `servicio|${s.sku}`, sku: s.sku, precio: s.precio, detalle: '', nombre: s.nombre, carro: s.nombre, elegido: elegidos.has(`servicio|${s.sku}`), imagen: s.imagen || null }));
    if (mantencion.length) secciones.push({ clave: 'mantencion', titulo: 'Mantención', porque: A.POR_QUE.mantencion, nota: '', opciones: mantencion });

    // Van al final: son un agregado. El servidor ya mandó como máximo dos con stock: de la medida del equipo o, si no se sabe, una de 14" y una de 15,6".
    const fundas = A.conStock(equipo.fundas).filter((f) => f.precio).map((f) => ({
      id: `funda|${f.sku}`, sku: f.sku, precio: f.precio, detalle: '', nombre: f.nombre, carro: `Funda ${f.pulgadas}"`,
      elegido: elegidos.has(`funda|${f.sku}`), imagen: f.imagen || null, stock: f.stock, url: f.url || null,
    }));
    if (fundas.length) secciones.push({ clave: 'fundas', titulo: 'Funda para tu equipo', porque: equipo.pulgadas ? `Para pantalla de ${equipo.pulgadas} pulgadas: lo protege al llevarlo.` : 'Elige la de la medida de tu pantalla: la mayoría de los notebooks es de 14 o 15,6 pulgadas.', nota: '', opciones: fundas });
    return { modelo, secciones };
  }

  // pantalla: agrega los botones «Agregar»; marca: cómo se llama lo ya elegido.
  function html(hoja, { fecha = '', pantalla = false, marca = 'Elegido' } = {}) {
    const fila = (o) => `<div class="hoja-fila ${o.elegido ? 'elegido' : ''}">
        <div><b>${esc(o.nombre)}</b>${o.elegido ? ` <span class="hoja-marca">${esc(marca)}</span>` : ''}${o.detalle ? `<div class="hoja-det">${esc(o.detalle)}</div>` : ''}<div class="hoja-det">Código ${esc(o.sku)}</div></div>
        <div class="hoja-der"><span class="precio">${A.pesos(o.precio)}</span>${pantalla ? `<button type="button" data-hoja-agregar="${esc(o.id)}" data-nombre="${esc(o.carro)}" data-precio="${Number(o.precio)}" aria-pressed="${o.elegido}">${o.elegido ? 'Agregado' : 'Agregar'}</button>` : ''}</div></div>`;
    const secciones = hoja.secciones.map((s) => `<div class="hoja-seccion"><h3>${esc(s.titulo)}</h3><p class="hoja-porque">${esc(s.porque)}</p>${s.opciones.map(fila).join('')}${s.nota ? `<p class="hoja-det">${esc(s.nota)}</p>` : ''}</div>`).join('');
    return `<div class="hoja">
      <div class="hoja-cab"><img src="${LOGO}" alt="IndexStore"><div><h2>Para tu ${esc(hoja.modelo)}</h2><div class="hoja-det">Trabajamos los repuestos de tu equipo y también su mantención.</div></div></div>
      ${secciones || '<p>Hoy no tenemos repuestos en stock para este modelo. Pregúntanos por ellos.</p>'}
      <div class="hoja-pie"><b>Pídelo en el mesón o por WhatsApp con el código.</b>${CONTACTO.map((t) => `<div>${esc(t)}</div>`).join('')}<div>Precios con IVA${fecha ? ` al ${esc(fecha)}` : ''}, sujetos a stock.</div></div></div>`;
  }

  // ---- En la página ----
  let actual = null; // { equipo, lista: () => [] }
  const $ = (id) => document.getElementById(id);
  const hoy = () => new Date().toLocaleDateString('es-CL', { timeZone: 'America/Santiago' });

  function imprimir(equipo, lista, marca) {
    $('hojaImpresion').innerHTML = html(armar(equipo, lista), { fecha: hoy(), marca });
    document.body.classList.add('imprimiendo-hoja');
    window.addEventListener('afterprint', () => document.body.classList.remove('imprimiendo-hoja'), { once: true });
    window.print();
  }

  const pintar = () => { $('hojaCuerpo').innerHTML = html(armar(actual.equipo, actual.lista()), { fecha: hoy(), pantalla: true }); };

  function abrir(equipo, lista) {
    actual = { equipo, lista };
    pintar();
    if (!$('hoja').open) $('hoja').showModal();
  }

  // alternar(id, nombre, precio) agrega o quita de la atención.
  function iniciar(alternar) {
    $('hoja').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !actual) return;
      if (b.dataset.hojaAgregar) { alternar(b.dataset.hojaAgregar, b.dataset.nombre, Number(b.dataset.precio)); pintar(); }
      else if (b.dataset.hojaImprimir) imprimir(actual.equipo, actual.lista());
      else if (b.dataset.hojaCerrar) $('hoja').close();
    });
  }

  return { armar, html, abrir, imprimir, iniciar, sinSigla, LOGO, CONTACTO };
});
