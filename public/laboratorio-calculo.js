// Laboratorio de inventario: cálculos puros que usan la página (navegador: window.LAB) y el servidor / las pruebas (Node). Sin DOM ni base de datos.
// Un producto trae por período las series: v (unidades vendidas), q (días sin stock; null = el producto todavía no existía), st (stock al cierre),
// e (unidades que entraron a bodega) y n (venta neta sin IVA).
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.LAB = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const redondear = (n, d = 1) => { const f = 10 ** d; return Math.round((Number(n) || 0) * f) / f; };
  const suma = (l) => l.reduce((s, x) => s + (Number(x) || 0), 0);

  // Resumen de un producto sobre los períodos COMPLETOS (el período en curso se muestra, pero no entra en totales ni promedios).
  function resumir(p, periodos) {
    const idx = periodos.map((x, i) => (x.enCurso ? -1 : i)).filter((i) => i >= 0);
    const activos = idx.filter((i) => p.q[i] != null || p.v[i]); // períodos en los que el producto ya existía
    const total = suma(idx.map((i) => p.v[i]));
    const neto = suma(idx.map((i) => p.n[i]));
    const diasQuiebre = suma(idx.map((i) => p.q[i]));
    const diasActivos = suma(activos.map((i) => periodos[i].dias));
    return {
      total: redondear(total), neto: Math.round(neto), promedio: activos.length ? redondear(total / activos.length, 2) : 0,
      diasQuiebre, periodosConQuiebre: idx.filter((i) => p.q[i] > 0).length, periodosActivos: activos.length,
      pctQuiebre: diasActivos ? redondear((diasQuiebre / diasActivos) * 100) : 0,
    };
  }

  // Suma varios productos período a período (para el gráfico de "todo lo filtrado"). En q quedan los días-producto sin stock.
  function totalizar(productos, n) {
    const t = { v: new Array(n).fill(0), q: new Array(n).fill(0), st: new Array(n).fill(0), e: new Array(n).fill(0), n: new Array(n).fill(0) };
    for (const p of productos) for (const k of Object.keys(t)) for (let i = 0; i < n; i++) t[k][i] += Number(p[k][i]) || 0;
    for (const k of Object.keys(t)) t[k] = t[k].map((x) => redondear(x));
    return t;
  }

  const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // filtros: { busca, categoria, marca, proveedor, estado: ''|'ventas'|'sin'|'quiebre' }
  function filtrar(filas, f = {}) {
    const palabras = sinTildes(f.busca).split(/\s+/).filter(Boolean);
    return filas.filter((p) => {
      if (f.categoria && p.categoria !== f.categoria) return false;
      if (f.marca && p.marca !== f.marca) return false;
      if (f.proveedor && p.proveedor !== f.proveedor) return false;
      if (f.estado === 'ventas' && !(p.res.total > 0)) return false;
      if (f.estado === 'sin' && !(p.stock <= 0)) return false;
      if (f.estado === 'quiebre' && !(p.res.diasQuiebre > 0 && p.res.total > 0)) return false;
      if (palabras.length) { const t = sinTildes(p.sku + ' ' + p.nombre); if (!palabras.every((x) => t.includes(x))) return false; }
      return true;
    });
  }

  // Orden por cualquier columna: 'sku', 'nombre'..., 'res.total' o 'p:12' (el período 12 de la métrica elegida). Los vacíos quedan siempre al final.
  function ordenar(filas, col, dir, metrica) {
    const valor = (p) => {
      if (col.startsWith('p:')) return p[metrica][Number(col.slice(2))];
      if (col.startsWith('res.')) return p.res[col.slice(4)];
      return p[col];
    };
    return [...filas].sort((a, b) => {
      const x = valor(a), y = valor(b);
      const vx = x == null || x === '', vy = y == null || y === '';
      if (vx || vy) return vx && vy ? 0 : vx ? 1 : -1;
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), 'es') * dir;
    });
  }

  // CSV para Excel en español (separador ;). Una fila por producto con las columnas de resumen y una por período.
  function csv(filas, periodos, metrica, nombreMetrica, extras = []) {
    const celda = (v) => {
      if (v == null) return '';
      if (typeof v === 'number') return String(v).replace('.', ',');
      let t = String(v);
      if (/^[=+\-@]/.test(t)) t = "'" + t; // que Excel no lo interprete como fórmula
      return /[;"\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const cab = ['SKU', 'Producto', 'Categoría', 'Marca', 'Proveedor', 'Stock hoy', 'En camino', 'Activo desde', 'Total vendido', 'Promedio por período', 'Días sin stock', '% del tiempo sin stock', 'Veces que se quedó sin stock', 'Venta neta',
      ...extras.map((x) => x.titulo), ...periodos.map((p) => `${nombreMetrica} ${p.ini}${p.enCurso ? ' (en curso)' : ''}`)];
    const lineas = filas.map((p) => [p.sku, p.nombre, p.categoria, p.marca, p.proveedor, p.stock, p.enCamino, p.activoDesde, p.res.total, p.res.promedio, p.res.diasQuiebre, p.res.pctQuiebre, p.quiebres, p.res.neto, ...extras.map((x) => x.valor(p)), ...p[metrica]]);
    return '﻿' + [cab, ...lineas].map((l) => l.map(celda).join(';')).join('\r\n');
  }

  return { resumir, totalizar, filtrar, ordenar, csv };
});
