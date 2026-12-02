// El divisor de archivos de la pantalla (public/csv-lineas.js) debe reconocer los registros igual que el lector del servidor (lib/mailing/csv.js).
// Incluye el caso real que perdía dos tercios de los contactos: comillas sueltas dentro de campos. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import csvLineas from '../../public/csv-lineas.js';
import { parsearCsv, leerFilasCsv } from '../../lib/mailing/csv.js';
import { prepararImportacion } from '../../lib/mailing/importar.js';

const { partirRegistros, partirCsv } = csvLineas;

// Cada tanda (cabecera + sus filas) se lee en el servidor como se leería el archivo completo.
function comprobarEquivalencia(texto) {
  const completo = parsearCsv(texto);
  const { cabecera, tandas, total } = partirCsv(texto);
  assert.equal(total, completo.length - 1, 'mismo número de filas');
  const reunidas = tandas.flatMap(filas => parsearCsv(cabecera + '\n' + filas.join('\n')).slice(1));
  assert.deepEqual(reunidas, completo.slice(1), 'las tandas dan exactamente las mismas filas que el archivo entero');
}

test('divisor del navegador: comillas sueltas, comillas escapadas, campos con salto de línea y CRLF dan las mismas filas que el servidor', () => {
  const casos = [
    ['Email,Nombre,Nota', 'a@x.cl,Ana,Pantalla 15" HD', 'b@x.cl,"Luis ""el jefe""",ok', 'c@x.cl,Eva,5" y 7"', 'd@x.cl,"Dirección, con coma",fin', 'e@x.cl,Zoe,"nota\nen dos líneas"', 'f@x.cl,Max,"sin cerrar', 'g@x.cl,Ian,fin'].join('\n'),
    ['Email,Nombre', 'a@x.cl,"uno"', 'b@x.cl,"dos\r\ntres"', 'c@x.cl,cuatro', ''].join('\r\n'),
    '\uFEFFEmail;Nombre\na@x.cl;"x;y"\nb@x.cl;z\n',
    ['Email,Nota', 'x@x.cl,5" mal', ...Array.from({ length: 6000 }, (_, i) => `u${i}@x.cl,"con ""comillas"" ${i}"`)].join('\n'),
  ];
  for (const c of casos) comprobarEquivalencia(c);
  assert.equal(partirRegistros('Email,Nota\na@x.cl,5" mal\nb@x.cl,ok').length, 3, 'la comilla suelta no junta líneas');
  assert.equal(partirCsv(casos[3]).tandas.length, 2, '6.001 filas se envían en 2 tandas de hasta 5.000');
  assert.deepEqual(partirCsv(''), { cabecera: '', tandas: [], total: 0 });
});

// Archivo real exportado de Zoho (si está en esta máquina): 25.193 contactos; antes se leían 7.664 por las comillas sueltas.
const RUTA_REAL = 'G:/Mi unidad/INDEXSTORE/DESCARGAS/TEMPORAL/contactos-zoho-todos.csv';
test('archivo real de Zoho: 25.193 filas, sin perder ninguna en el navegador ni en el servidor; el importador las prepara todas', { skip: !fs.existsSync(RUTA_REAL) }, () => {
  const texto = fs.readFileSync(RUTA_REAL, 'utf8');
  comprobarEquivalencia(texto);
  const { total, tandas } = partirCsv(texto);
  assert.equal(total, 25193);
  assert.ok(tandas.length >= 6 && tandas.every(t => t.length <= 5000));
  const l = leerFilasCsv(texto);
  assert.equal(l.filas.length, 25193);
  assert.equal(l.columnas.company_rut !== undefined && l.columnas.consent_at !== undefined, true);
  // Importación (solo preparación, sin base): ninguna fila inválida y los repetidos se unen.
  const total2 = tandas.reduce((a, filas) => {
    const p = prepararImportacion(partirCsv(texto).cabecera + '\n' + filas.join('\n'), { tipo: 'contactos' });
    assert.equal(p.invalidos.length, 0);
    return a + p.contactos.length;
  }, 0);
  assert.ok(total2 >= 25020 && total2 <= 25193, `contactos preparados: ${total2}`);
});
