// Laboratorio de inventario: operaciones de la tabla maestra (filtro por columna, orden múltiple, agrupación) y contenido de la exportación a Excel.
// Funciones puras: en el navegador window.TABLA; en Node con require (pruebas). Una columna es { id, titulo, tipo: 'texto'|'num', valor(p) }.
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.TABLA = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const vacio = (x) => x == null || x === '';

  // Texto del filtro de una columna → función(valor). Números: >10, <=5, 10..20, =3 o 3; «-» busca los sin dato. Texto: que contenga.
  function filtroColumna(texto, tipo) {
    const t = String(texto || '').trim();
    if (!t) return null;
    if (t === '-' || t === '—') return (v) => vacio(v);
    if (tipo !== 'num') { const b = sinTildes(t); return (v) => sinTildes(v).includes(b); }
    const n = (s) => Number(String(s).replace(/\./g, '').replace(',', '.'));
    let m = t.match(/^(-?[\d.,]+)\s*\.\.\s*(-?[\d.,]+)$/);
    if (m) { const a = n(m[1]), b = n(m[2]); return (v) => !vacio(v) && v >= a && v <= b; }
    m = t.match(/^(>=|<=|>|<|=)?\s*(-?[\d.,]+)$/);
    if (!m) return null; // mientras se escribe (p. ej. solo «>») no filtra
    const x = n(m[2]);
    if (!Number.isFinite(x)) return null;
    const op = m[1] || '=';
    return (v) => !vacio(v) && (op === '>' ? v > x : op === '>=' ? v >= x : op === '<' ? v < x : op === '<=' ? v <= x : v === x);
  }

  function filtrarColumnas(filas, filtros, columnas) {
    const activos = [];
    for (const [id, texto] of Object.entries(filtros || {})) {
      const col = columnas.get(id), f = col && filtroColumna(texto, col.tipo);
      if (f) activos.push({ col, f });
    }
    return activos.length ? filas.filter((p) => activos.every(({ col, f }) => f(col.filtrable ? col.filtrable(p) : col.valor(p)))) : filas;
  }

  // ordenes: [{ col, dir }] en orden de prioridad. Los sin dato van siempre al final.
  function ordenarVarias(filas, ordenes, columnas) {
    const lista = (ordenes || []).map((o) => ({ col: columnas.get(o.col), dir: o.dir })).filter((o) => o.col);
    if (!lista.length) return [...filas];
    return [...filas].sort((a, b) => {
      for (const { col, dir } of lista) {
        const x = col.valor(a), y = col.valor(b);
        const vx = vacio(x), vy = vacio(y);
        if (vx || vy) { if (vx && vy) continue; return vx ? 1 : -1; }
        const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es', { numeric: true });
        if (r) return r * dir;
      }
      return 0;
    });
  }

  // Lista plana para la tabla: filas de grupo (con sus subtotales) y, si el grupo está abierto, sus productos.
  function agrupar(filas, claveDe, cerrados, sumables) {
    if (!claveDe) return filas.map((p) => ({ p }));
    const grupos = new Map();
    for (const p of filas) {
      const k = claveDe(p) || 'Sin dato';
      let g = grupos.get(k);
      if (!g) { g = { clave: k, filas: [] }; grupos.set(k, g); }
      g.filas.push(p);
    }
    const salida = [];
    for (const g of [...grupos.values()].sort((a, b) => a.clave.localeCompare(b.clave, 'es'))) {
      salida.push({ grupo: g.clave, cuantos: g.filas.length, totales: totales(g.filas, sumables), cerrado: cerrados.has(g.clave) });
      if (!cerrados.has(g.clave)) for (const p of g.filas) salida.push({ p });
    }
    return salida;
  }

  function totales(filas, sumables) {
    const t = {};
    for (const col of sumables || []) {
      let s = 0, hay = false;
      for (const p of filas) { const v = col.valor(p); if (typeof v === 'number') { s += v; hay = true; } }
      t[col.id] = hay ? Math.round(s * 10) / 10 : null;
    }
    return t;
  }

  // ── Excel ──────────────────────────────────────────────────────────────────
  const letra = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const texto = (v) => ({ t: 's', v: String(v ?? '') });
  const celda = (v) => (vacio(v) ? texto('') : typeof v === 'number' ? { t: 'n', v } : texto(v));
  const formula = (f, v) => (vacio(v) ? { t: 's', v: '', f } : { t: 'n', v, f });

  // Hojas: «Productos» (con cobertura y compra sugerida como fórmulas), «Series» (una fila por producto y período) y «Parámetros».
  // extras: columnas adicionales con su valor ya calculado (fórmulas propias y pronóstico): [{ titulo, valor(producto) }].
  function hojasExcel({ filas, periodos, parametros, hoy, filtrosTexto, simulado, extras = [] }) {
    const cab = ['SKU', 'Producto', 'Categoría', 'Marca', 'Proveedor', 'Origen', 'Stock disponible', 'Stock en tránsito', 'Demanda por semana', 'Ventas 4 semanas', 'Ventas 52 semanas',
      'Días sin stock', 'Eventos de quiebre', 'ABC', 'XYZ', 'Plazo de reposición (días)', 'Stock de seguridad', 'Días de cobertura', 'Punto de reposición', 'Compra sugerida', 'Estado', 'Riesgo', 'Fecha probable de agotamiento'];
    cab.push(...extras.map((x) => x.titulo));
    const col = (nombre) => letra(cab.indexOf(nombre));
    const [ST, TR, DS, LT, SS] = ['Stock disponible', 'Stock en tránsito', 'Demanda por semana', 'Plazo de reposición (días)', 'Stock de seguridad'].map(col);
    const productos = [cab.map(texto)];
    filas.forEach((p, i) => {
      const a = p.a, n = i + 2;
      productos.push([
        texto(p.sku), texto(p.nombre), texto(p.categoria), texto(p.marca), texto(p.proveedor), texto(a.origen || ''),
        celda(p.stock), celda(a.transito), celda(a.demSem), celda(a.v4), celda(a.v52), celda(a.diasSin), celda(a.eventos), texto(a.abc || ''), texto(a.xyz || ''),
        celda(a.lead), celda(a.seguridad),
        formula(`IF(${DS}${n}>0,ROUND(MAX(0,${ST}${n})/(${DS}${n}/7),0),"")`, a.cobertura),
        formula(`IF(${DS}${n}>0,ROUNDUP(${DS}${n}/7*${LT}${n}+${SS}${n},0),"")`, a.puntoReposicion),
        formula(`IF(${DS}${n}>0,MAX(0,ROUNDUP(${DS}${n}/7*(${LT}${n}+Parámetros!$B$2)+${SS}${n}-MAX(0,${ST}${n})-${TR}${n},0)),0)`, a.sugerida),
        texto(a.estadoNombre || a.estado), texto(a.riesgoNombre || a.riesgo || ''), texto(a.fechaAgota || ''),
        ...extras.map((x) => celda(x.valor(p))),
      ]);
    });
    const series = [['SKU', 'Producto', 'Desde', 'Hasta', 'En curso', 'Unidades vendidas', 'Días sin stock', 'Stock al cierre', 'Entradas', 'Venta neta'].map(texto)];
    for (const p of filas) periodos.forEach((x, i) => series.push([texto(p.sku), texto(p.nombre), texto(x.ini), texto(x.fin), texto(x.enCurso ? 'sí' : ''), celda(p.v[i]), celda(p.q[i]), celda(p.st[i]), celda(p.e[i]), celda(p.n[i])]));
    const hojaPar = [
      [texto('Parámetro'), texto('Valor')],
      [texto('Días entre revisiones de compra'), celda(parametros.revision)],
      [texto('Semanas para promediar la demanda'), celda(parametros.semanasDemanda)],
      [texto('Nivel de servicio A / B / C (%)'), texto(`${parametros.servicioA} / ${parametros.servicioB} / ${parametros.servicioC}`)],
      [texto('Corte ABC (% de la venta neta)'), texto(`${parametros.abcA} / ${parametros.abcB}`)],
      [texto('Corte XYZ (variabilidad)'), texto(`${parametros.xyzX} / ${parametros.xyzY}`)],
      [texto('Sobrestock sobre (días)'), celda(parametros.coberturaExceso)],
      [texto('Demanda usada para planificar'), texto(parametros.demandaPlan === 'pronostico' ? 'pronóstico (promedio corregido donde no hay)' : 'promedio corregido por quiebres')],
      [texto('Datos al'), texto(hoy)],
      [texto('Filtros aplicados'), texto(filtrosTexto || 'ninguno')],
      ...(simulado ? [[texto('AVISO'), texto('DATOS SIMULADOS (vista previa): no usar para decidir compras')]] : []),
      [texto('Cambie B2 o las celdas de la hoja «Productos» y las columnas calculadas se recalculan. Es una copia: no modifica el ERP.'), texto('')],
    ];
    // La serie completa de miles de productos no cabe cómoda en una hoja: se limita y se avisa.
    const tope = 200000;
    if (series.length > tope) series.splice(tope, series.length - tope, [texto('Se cortó la lista: filtre menos productos para ver todas las series.')]);
    return [
      { nombre: 'Productos', celdas: productos, anchos: cab.map((c) => (c === 'Producto' ? 55 : c === 'SKU' ? 16 : 14)), filtro: true },
      { nombre: 'Series', celdas: series, anchos: [16, 50, 11, 11, 9, 14, 13, 13, 10, 12], filtro: true },
      { nombre: 'Parámetros', celdas: hojaPar, anchos: [60, 30] },
    ];
  }

  // Convierte las hojas a un libro de SheetJS (window.XLSX).
  function libro(XLSX, hojas) {
    const wb = XLSX.utils.book_new();
    for (const h of hojas) {
      const ws = {}; let cols = 0;
      h.celdas.forEach((fila, r) => { cols = Math.max(cols, fila.length); fila.forEach((c, k) => { ws[XLSX.utils.encode_cell({ r, c: k })] = { ...c }; }); });
      ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: h.celdas.length - 1, c: cols - 1 } });
      ws['!cols'] = h.anchos.map((wch) => ({ wch }));
      if (h.filtro) ws['!autofilter'] = { ref: ws['!ref'] };
      XLSX.utils.book_append_sheet(wb, ws, h.nombre);
    }
    return wb;
  }

  return { filtroColumna, filtrarColumnas, ordenarVarias, agrupar, totales, hojasExcel, libro, letra };
});
