// /public/inventario-excel.js
// Arma las hojas del Excel «Inventario completo» del Asistente (datos de ?recurso=asistente&accion=inventario-excel).
// Las columnas calculadas van como FÓRMULAS (con su valor ya calculado), para que se puedan cambiar los supuestos de la hoja «Supuestos» y agregar columnas.
// UMD: en el navegador queda en window.INV_EXCEL; en Node se puede probar (tests/asistente/).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.INV_EXCEL = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const CABECERA = ['SKU', 'Producto', 'Stock hoy', 'Vendidas 30 días', 'Vendidas 90 días', 'Vendidas 180 días', 'Vendidas 365 días', 'Venta neta 90 días', 'Última venta', 'Clase ABC',
    'Venta diaria promedio', 'Días de cobertura', 'Rotación anual', 'Sugerencia de reposición'];
  const ANCHOS = [16, 60, 10, 15, 15, 16, 16, 17, 13, 10, 20, 17, 14, 23];
  const P = 'Supuestos!$B$1', OBJ = 'Supuestos!$B$2';

  const texto = (v) => ({ t: 's', v: String(v == null ? '' : v) });
  const numero = (v, z) => ({ t: 'n', v: Number(v) || 0, ...(z ? { z } : {}) });
  const formula = (f, v, z) => (v === '' || v == null ? { t: 's', v: '', f } : { t: 'n', v, f, ...(z ? { z } : {}) });
  const columnaVendidas = (periodo) => ({ 30: 'u30', 90: 'u90', 180: 'u180', 365: 'u365' })[periodo] || 'u90';

  // fila n (desde 2) de la hoja «Inventario»
  function filaExcel(x, n, periodo, objetivo) {
    const vd = x[columnaVendidas(periodo)] / periodo;
    const hay = x.stock > 0 && vd > 0;
    return [
      texto(x.sku), texto(x.nombre), numero(x.stock), numero(x.u30), numero(x.u90), numero(x.u180), numero(x.u365), numero(x.neto90, '#,##0'), texto(x.ultima_venta), texto(x.abc),
      formula(`IF(${P}=30,D${n}/30,IF(${P}=180,F${n}/180,IF(${P}=365,G${n}/365,E${n}/90)))`, vd, '0.00'),
      formula(`IF(AND(C${n}>0,K${n}>0),C${n}/K${n},"")`, hay ? x.stock / vd : '', '0'),
      formula(`IF(AND(C${n}>0,K${n}>0),K${n}*365/C${n},"")`, hay ? vd * 365 / x.stock : '', '0.0'),
      formula(`IF(K${n}>0,MAX(0,ROUNDUP(K${n}*${OBJ}-C${n},0)),0)`, vd > 0 ? Math.max(0, Math.ceil(vd * objetivo - x.stock - 1e-9)) : 0, '0'),
    ];
  }

  function construirHojas(datos) {
    const periodo = datos.periodo_dias || 90, objetivo = datos.dias_objetivo || 60;
    const inventario = [CABECERA.map(texto), ...datos.filas.map((x, i) => filaExcel(x, i + 2, periodo, objetivo))];
    const incompleto = datos.ventas_desde && (Date.parse(datos.hoy) - Date.parse(datos.ventas_desde)) / 86400000 < 364;
    const supuestos = [
      [texto('Período para la venta diaria (escriba 30, 90, 180 o 365)'), numero(periodo)],
      [texto('Días de cobertura que se quiere tener (reposición)'), numero(objetivo)],
      [texto(''), texto('')],
      [texto('Stock de hoy leído desde Bsale el'), texto(datos.hoy)],
      [texto('Ventas cargadas en el ERP desde'), texto(datos.ventas_desde || '')],
      [texto(incompleto ? 'Ojo: hay menos de un año de ventas cargado; la columna de 365 días queda incompleta.' : 'Ventas netas (sin IVA).'), texto('')],
      [texto(''), texto('')],
      [texto('Cambie los valores de B1 y B2 y la hoja «Inventario» se recalcula sola. Puede agregar columnas propias a la derecha o cambiar las fórmulas: esto es una copia, no modifica el ERP.'), texto('')],
    ];
    return { inventario, supuestos, anchos: ANCHOS };
  }

  // Convierte las hojas a un libro de SheetJS (window.XLSX).
  function construirLibro(XLSX, datos) {
    const h = construirHojas(datos);
    const hoja = (celdas, anchos) => {
      const ws = {}; let cols = 0;
      celdas.forEach((fila, r) => { cols = Math.max(cols, fila.length); fila.forEach((c, k) => { ws[XLSX.utils.encode_cell({ r, c: k })] = { ...c }; }); });
      ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: celdas.length - 1, c: cols - 1 } });
      ws['!cols'] = anchos.map((wch) => ({ wch }));
      return ws;
    };
    const inv = hoja(h.inventario, h.anchos);
    inv['!autofilter'] = { ref: inv['!ref'] };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, inv, 'Inventario');
    XLSX.utils.book_append_sheet(wb, hoja(h.supuestos, [62, 16]), 'Supuestos');
    return wb;
  }

  return { CABECERA, construirHojas, construirLibro };
});
