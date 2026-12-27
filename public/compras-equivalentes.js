// public/compras-equivalentes.js
// Stock Daxis "similar" para Compras: un cargador o batería ALTERNATIVO y su versión DAXIS son la misma pieza, así que si Daxis ya tiene stock no hay que
// comprar el alternativo. Lo usan la lista de Comercial Dos Mundos, la recomendación con presupuesto y la descarga del pedido (public/compras.html).
//
//  - Cargadores: mismo nombre una vez sacada la calificación ("Alternativo" / "Notebook Daxis"), o las mismas especificaciones: MARCA + VOLTAJE + AMPERAJE +
//    PUNTA (los nombres en Bsale se escriben distinto: "45W", "PLUG", "4.5*3.0"...). Los cuatro datos tienen que estar y coincidir: la punta cambia entre
//    modelos parecidos (3.0X1.1MM vs 5.5X1.7MM son productos distintos).
//  - Baterías: el nombre del alternativo lista equipos ("HP 14-AC 240 G4 HS04") y el de Daxis puede listar otros, por lo que además del nombre exacto se
//    calza por MARCA + CÓDIGO DE LA PIEZA (HS04, TF03XL, WDX0R, AC14B8K, B31N1732, L15L4A01, A1466...). Solo cuenta un código con el formato de su marca,
//    para no confundirlo con el modelo del notebook (E5470, X441, 15-CD) y marcar "no comprar" algo que sí hace falta.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.EquivalentesDaxis = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const normalizar = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  function limpiarNombreParaComparar(nombre) {
    return normalizar(nombre)
      .replace(/\bcargador\s+notebook\s+daxis\b/g, 'cargador')
      .replace(/\bbateria\s+notebook\s+daxis\b/g, 'bateria')
      .replace(/\bcargador\s+alternativo\b/g, 'cargador')
      .replace(/\bbateria\s+alternativa\b/g, 'bateria')
      .replace(/\s+/g, ' ').trim();
  }

  const MARCAS = [['hp', /\b(hp|compaq)\b/], ['dell', /\bdell\b/], ['acer', /\bacer\b/], ['asus', /\basus\b/], ['lenovo', /\blenovo\b/], ['apple', /\b(apple|macbook)\b/], ['msi', /\bmsi\b/], ['samsung', /\bsamsung\b/], ['sony', /\bsony\b/], ['toshiba', /\btoshiba\b/]];
  const marcaDe = nombre => { const t = normalizar(nombre); const m = MARCAS.find(([, re]) => re.test(t)); return m ? m[0] : null; };

  // Códigos de batería que aparecen en el nombre (puede haber varios: "A1466 - A1405").
  function codigosBateria(nombre) {
    const marca = marcaDe(nombre);
    const codigos = new Set();
    for (const p of normalizar(nombre).split(/[^a-z0-9]+/)) {
      if (!p) continue;
      if (/^[abc]\d{2}n\d{4}$/.test(p)) codigos.add(p);                              // Asus: B31N1732, A31N1719
      else if (/^(ac|as|al|ap)\d{2}[a-z]\d{1,2}[a-z]?$/.test(p)) codigos.add(p);     // Acer: AC14B8K, AL15A32
      else if (/^l\d{2}[a-z]\d[a-z0-9]{2,3}$/.test(p)) codigos.add(p);               // Lenovo: L15L4A01
      else if (marca === 'apple' && /^a1\d{3}$/.test(p)) codigos.add(p);             // Apple: A1466, A1322
      else if (marca === 'hp' && /^[a-z]{2}\d{2}(xl)?$/.test(p)) codigos.add(p.replace(/xl$/, '')); // HP: HS04, TF03XL (= TF03)
      else if (marca === 'dell' && /^(?=.*[a-z])(?=.*\d)[a-z0-9]{5}$/.test(p) && !/^([a-z]\d{4}|xps\d{2})$/.test(p)) codigos.add(p); // Dell: WDX0R, YRDD6 (no E5470, V3550, XPS13)
    }
    return codigos;
  }

  // En Apple el nombre mezcla el código de la batería (A1417, A1494) con el del equipo (A1398), y un mismo equipo usa baterías distintas.
  const EQUIPOS_APPLE = new Set('a1181 a1278 a1286 a1297 a1304 a1342 a1369 a1370 a1398 a1425 a1465 a1466 a1502 a1534 a1706 a1707 a1708 a1932 a1989 a1990 a2141 a2159 a2179 a2251 a2289 a2337 a2338'.split(' '));
  // Si los dos nombres traen código de batería, tiene que coincidir ese; el del equipo solo sirve cuando a uno le falta.
  function compartenCodigo(a, b) {
    const piezas = s => [...s].filter(c => !EQUIPOS_APPLE.has(c));
    const pa = piezas(a), pb = piezas(b);
    const [izq, der] = pa.length && pb.length ? [pa, new Set(pb)] : [[...a], b];
    return izq.some(c => der.has(c));
  }

  // Especificaciones de un cargador escritas en el nombre, o null si falta alguna.
  function especificacionesCargador(nombre) {
    const t = normalizar(nombre).replace(/(\d),(\d)/g, '$1.$2');
    const marca = marcaDe(nombre);
    const voltaje = t.match(/(\d{1,2}(?:\.\d+)?)\s*v(?![a-z])/);
    // "3.33A"; si le falta la A, el número con decimales que sigue al voltaje ("19.5V 3.33 65W")
    const amperaje = t.match(/(\d{1,2}(?:\.\d+)?)\s*a(?![a-z0-9])/) || t.match(/\dv\s*[~\/-]?\s*(\d{1,2}\.\d{1,2})(?!\d|\s*(?:mm)?\s*[x*])/);
    const medida = t.match(/(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:mm)?\s*[x*]\s*(\d{1,2}(?:\.\d+)?)(?!\d)/);
    const magsafe = t.match(/\bmagsafe\s*([123])?\s*(?:punta\s+|tipo\s+)?([lt])?\b/);
    const punta = medida ? `${Number(medida[1])}x${Number(medida[2])}`
      : /\b(usb[\s-]*c|tipo[\s-]*c|type[\s-]*c)\b/.test(t) ? 'usbc'
      : magsafe ? `magsafe${magsafe[1] || ''}${magsafe[2] || ''}`
      : marca === 'hp' && /\bpunta\s+azul\b/.test(t) ? '4.5x3' : null; // HP "punta azul" = 4.5x3.0
    if (!marca || !voltaje || !amperaje || !punta) return null;
    return { marca, voltaje: Number(voltaje[1]), amperaje: Number(amperaje[1]), punta };
  }
  const mismoCargador = (a, b) => !!a && !!b && a.marca === b.marca && a.voltaje === b.voltaje && a.punta === b.punta
    && Math.abs(a.amperaje - b.amperaje) < 0.025; // 3.33A y 3.34A son el mismo

  const esBateria = s => normalizar(s.categoria).startsWith('bateria');

  // { stock, productos } de las versiones Daxis de un cargador/batería alternativo, o null si no aplica o no hay ninguna.
  function equivalenteDaxis(producto, catalogo) {
    const categoria = normalizar(producto.categoria);
    if (!/^(cargador alternativo|bateria alternativa)/.test(categoria)) return null; // fundas, bases, etc. no tienen versión Daxis
    const bateria = esBateria(producto);
    const prefijo = bateria ? 'bateria daxis' : 'cargador daxis';
    const clave = limpiarNombreParaComparar(producto.nombre);
    const marca = marcaDe(producto.nombre);
    const codigos = bateria ? codigosBateria(producto.nombre) : new Set();
    const specs = bateria ? null : especificacionesCargador(producto.nombre);
    const productos = (catalogo || []).filter(s => {
      if (!normalizar(s.categoria).startsWith(prefijo)) return false;
      if (limpiarNombreParaComparar(s.nombre) === clave) return true;
      if (!bateria) return mismoCargador(specs, especificacionesCargador(s.nombre));
      if (!codigos.size) return false;
      const otra = marcaDe(s.nombre);
      if (marca && otra && marca !== otra) return false;
      return compartenCodigo(codigos, codigosBateria(s.nombre));
    });
    if (!productos.length) return null;
    return { stock: productos.reduce((t, s) => t + (s.stockActual || 0), 0), productos };
  }

  const hayStockDaxis = (producto, catalogo) => { const e = equivalenteDaxis(producto, catalogo); return !!e && e.stock > 0; };

  return { limpiarNombreParaComparar, codigosBateria, especificacionesCargador, marcaDe, equivalenteDaxis, hayStockDaxis };
});
