// /public/atencion-filtros.js
// Segundo camino de "Atención en mesón": buscar el repuesto por sus características, con los mismos filtros de las colecciones de la tienda
// (guiado por la de cargadores de notebook). Funciones puras: en el navegador quedan en window.FILTROS y en Node se cargan con import.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(); else raiz.FILTROS = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const MARCAS = [['hp', 'HP'], ['asus', 'Asus'], ['dell', 'Dell'], ['lenovo', 'Lenovo'], ['acer', 'Acer']];
  const nombreMarca = (m) => MARCAS.find(([k]) => k === m)?.[1] || String(m).toUpperCase();
  const CALIDADES = [['original', 'Original'], ['daxis', 'Daxis'], ['alternativo', 'Alternativo']];

  // Filtros de cada tipo, en el orden en que se preguntan. ocultar = la opción sin stock desaparece; si no, queda atenuada.
  const GRUPOS = {
    cargador: [
      { f: 'marca', titulo: 'Marca del notebook' },
      { f: 'volt', titulo: 'Voltaje', sufijo: 'V', ocultar: true },
      { f: 'amp', titulo: 'Amperaje', sufijo: 'A', ocultar: true },
      { f: 'watt', titulo: 'Potencia', sufijo: 'W', ocultar: true },
      { f: 'punta', titulo: '¿Cómo es la punta del cargador?', ocultar: true, foto: true },
      { f: 'calidad', titulo: 'Tipo de cargador' },
    ],
    bateria: [
      { f: 'marca', titulo: 'Marca del notebook' },
      { f: 'codigo', titulo: '¿Qué código dice la batería?', ocultar: true, foto: true },
      { f: 'montaje', titulo: '¿Va por dentro o se saca?' },
      { f: 'calidad', titulo: 'Tipo de batería' },
    ],
    pantalla: [
      { f: 'pulgadas', titulo: 'Tamaño', sufijo: '"' },
      { f: 'resolucion', titulo: 'Resolución', ocultar: true },
      { f: 'pines', titulo: 'Pines del conector', sufijo: ' pines', ocultar: true },
      { f: 'formato', titulo: 'Formato', ocultar: true },
      { f: 'soportes', titulo: 'Soportes', ocultar: true },
      { f: 'refresco', titulo: 'Refresco', sufijo: ' Hz', ocultar: true },
      { f: 'condicion', titulo: 'Condición', ocultar: true },
    ],
  };

  const TEXTOS = {
    marca: nombreMarca,
    calidad: (v) => CALIDADES.find(([k]) => k === v)?.[1] || v,
    montaje: (v) => ({ interna: 'Interna (por dentro)', extraible: 'Extraíble (por fuera)' }[v] || v),
    soportes: (v) => ({ sin: 'Sin soportes', con: 'Con soportes' }[v] || v),
    condicion: (v) => ({ nueva: 'Nueva', segunda: '2ª selección' }[v] || v),
  };

  // Nombre y detalle de cada punta (los mismos de la tienda).
  function punta(handle) {
    const fijas = { 'usb-c': ['USB-C', 'plana'], 'usb-rectangular-amarilla': ['Cuadrada', 'con pin'], 'micro-usb': ['Micro USB', ''], 'usb-p-naranja': ['USB naranja', ''] };
    if (fijas[handle]) return { texto: fijas[handle][0], nota: fijas[handle][1] };
    const [a, b] = String(handle).replace(/-mm$/, '').split('-x-');
    const nota = ['4-5-x-3-0-mm', '6-0-x-3-7-mm', '7-4-x-5-0-mm'].includes(handle) ? 'con pin'
      : ['3-0-x-1-1-mm', '4-0-x-1-35-mm', '4-0-x-1-7-mm'].includes(handle) ? 'sin pin'
        : ['5-5-x-1-7-mm', '5-5-x-2-5-mm'].includes(handle) ? '2 contactos' : '';
    return { texto: b ? `${a.replace(/-/g, ',')} × ${b.replace(/-/g, ',')}` : handle, nota };
  }

  const texto = (f, v) => {
    if (f === 'punta') return punta(v).texto;
    if (TEXTOS[f]) return TEXTOS[f](v);
    const sufijo = Object.values(GRUPOS).flat().find((g) => g.f === f)?.sufijo || '';
    return String(v).replace('.', ',') + sufijo;
  };

  // Un producto puede tener varios valores (un cargador universal sirve a varias marcas).
  const valoresDe = (item, f) => { const v = item.filtros?.[f]; return v == null || v === '' ? [] : Array.isArray(v) ? v : [String(v)]; };

  const palabras = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  function calza(item, sel, buscado) {
    if (Object.entries(sel).some(([f, v]) => v && !valoresDe(item, f).includes(v))) return false;
    const q = palabras(buscado);
    if (!q.length) return true;
    const t = palabras(`${item.titulo} ${item.sku}`);
    return q.every((p) => t.some((x) => x.includes(p)));
  }

  const hayStock = (items, sel, buscado) => items.some((i) => i.stock > 0 && calza(i, sel, buscado));

  // Opciones de cada filtro. Las que no dejan nada con stock (con lo ya elegido) se esconden o se atenúan, como en la tienda.
  function opciones(tipo, items, sel = {}, buscado = '') {
    return GRUPOS[tipo].map((g) => {
      const valores = [...new Set(items.filter((i) => i.stock > 0).flatMap((i) => valoresDe(i, g.f)))];
      if (g.f === 'marca') valores.sort((a, b) => (MARCAS.findIndex(([k]) => k === a) + 100) % 100 - (MARCAS.findIndex(([k]) => k === b) + 100) % 100);
      else if (g.f === 'calidad') valores.sort((a, b) => CALIDADES.findIndex(([k]) => k === a) - CALIDADES.findIndex(([k]) => k === b));
      else valores.sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
      const lista = valores.map((v) => ({
        v, texto: texto(g.f, v), nota: g.f === 'punta' ? punta(v).nota : '',
        activo: sel[g.f] === v, hay: hayStock(items, { ...sel, [g.f]: v }, buscado),
        foto: g.f === 'codigo' ? items.find((i) => i.stock > 0 && valoresDe(i, 'codigo').includes(v))?.imagen || null : null,
      }));
      return { ...g, opciones: g.ocultar ? lista.filter((o) => o.activo || o.hay) : lista };
    }).filter((g) => g.opciones.length);
  }

  // Elegir una opción; si con lo anterior no queda nada con stock, se sueltan los filtros que estorban (desde el último).
  function elegir(tipo, items, sel, f, v) {
    const nuevo = { ...sel };
    if (nuevo[f] === v) { delete nuevo[f]; return nuevo; }
    nuevo[f] = v;
    for (const g of [...GRUPOS[tipo]].reverse()) {
      if (hayStock(items, nuevo)) break;
      if (g.f !== f) delete nuevo[g.f];
    }
    return nuevo;
  }

  // Con stock primero (se conserva el orden de la tienda dentro de cada grupo).
  function resultados(items, sel, buscado) {
    const hallados = items.filter((i) => calza(i, sel, buscado));
    return [...hallados.filter((i) => i.stock > 0), ...hallados.filter((i) => !(i.stock > 0))];
  }

  // Filtros de cargador a partir de lo leído en una etiqueta. El voltaje se respeta siempre (otro voltaje no sirve: mejor «Sin resultados»);
  // el amperaje y la marca se sueltan si no dejan nada con stock, y se avisa cuáles.
  function porEtiqueta(items, leido) {
    const sel = {}, sin = [];
    for (const f of ['volt', 'marca', 'amp']) {
      const x = leido[f];
      if (!x) continue;
      const igual = (v) => (f === 'marca' ? v === String(x).toLowerCase() : Number(v) === Number(x));
      const v = items.flatMap((i) => valoresDe(i, f)).find(igual);
      if (v && hayStock(items, { ...sel, [f]: v })) sel[f] = v;
      else {
        if (f === 'volt') sel.volt = String(x);
        sin.push(f);
      }
    }
    return { sel, sin };
  }

  return { GRUPOS, MARCAS, CALIDADES, punta, texto, calza, opciones, elegir, resultados, porEtiqueta };
});
