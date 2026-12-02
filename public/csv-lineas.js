// public/csv-lineas.js
// Divide un archivo CSV en tandas de filas para enviarlo por partes (Vercel limita cada petición a 4,5 MB). Usado por la pantalla de Mailing (Importar).
// Debe reconocer los registros igual que el lector del servidor (lib/mailing/csv.js): una comilla solo abre un campo entre comillas si está AL COMIENZO del campo
// y existe un cierre válido (comilla seguida de separador, salto de línea o fin); cualquier otra comilla es texto. Así una comilla suelta («Pantalla 15" HD»)
// nunca junta filas. tests/mailing/csv-lineas.test.js comprueba que ambos coinciden.
(function () {
  var MAX_CAMPO = 5000;

  function partirRegistros(texto) {
    var t = String(texto == null ? '' : texto).replace(/^﻿/, '');
    var primera = t.split(/\r?\n/, 1)[0];
    var sep = [',', ';', '\t'].map(function (c) { return [c, primera.split(c).length - 1]; }).sort(function (a, b) { return b[1] - a[1]; })[0][0];
    var n = t.length;
    function cierreValido(j) { var c = t[j + 1]; return c === undefined || c === sep || c === '\n' || c === '\r'; }
    function buscarCierre(desde) {
      for (var j = desde; j < n && j - desde < MAX_CAMPO; j++) {
        if (t[j] !== '"') continue;
        if (t[j + 1] === '"') { j++; continue; }
        if (cierreValido(j)) return j;
      }
      return -1;
    }
    var registros = [], inicio = 0, enInicio = true, i = 0;
    while (i < n) {
      var c = t[i];
      if (enInicio && c === '"') {
        var cierre = buscarCierre(i + 1);
        if (cierre >= 0) { i = cierre + 1; enInicio = false; continue; }
      }
      if (c === sep) { enInicio = true; i++; continue; }
      if (c === '\n' || c === '\r') {
        var fin = i;
        if (c === '\r' && t[i + 1] === '\n') i++;
        var linea = t.slice(inicio, fin);
        if (linea.trim() !== '') registros.push(linea);
        i++; inicio = i; enInicio = true; continue;
      }
      enInicio = false; i++;
    }
    var resto = t.slice(inicio);
    if (resto.trim() !== '') registros.push(resto);
    return registros;
  }

  // { cabecera, tandas: [[registro, ...], ...], total } con tandas de hasta 5000 filas o ~2 MB.
  function partirCsv(texto) {
    var registros = partirRegistros(texto);
    var cabecera = registros[0] || '', filas = registros.slice(1), tandas = [], grupo = [], largo = 0;
    for (var k = 0; k < filas.length; k++) {
      grupo.push(filas[k]); largo += filas[k].length + 1;
      if (grupo.length >= 5000 || largo > 2000000) { tandas.push(grupo); grupo = []; largo = 0; }
    }
    if (grupo.length) tandas.push(grupo);
    return { cabecera: cabecera, tandas: tandas, total: filas.length };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { partirRegistros: partirRegistros, partirCsv: partirCsv };
  else { window.partirRegistros = partirRegistros; window.partirCsv = partirCsv; }
})();
