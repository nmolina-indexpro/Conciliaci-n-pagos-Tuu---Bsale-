import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsearRegistroFonoip } from '../../lib/llamadas-fonoip.js';

test('formato del panel: entrantes y salientes', () => {
  const texto = [
    'Fecha\tLínea\tNúmero\tDestino\tDuración\tTarifa/min\tTotal',
    '02/10/2026 11:09:46\t19000000\t912345678\tEntrante\t00:45\t$ 0\t$ 0',
    '02/10/2026 11:20:00\t19000000\t56987654321\tChile Celular\t01:00\t$ 27\t$ 27',
  ].join('\n');
  const { filas, invalidas } = parsearRegistroFonoip(texto);
  assert.equal(invalidas.length, 0);
  assert.deepEqual(filas.map(f => [f.direccion, f.anexo, f.numero, f.duracionSeg]), [
    ['entrante', '19000000', '912345678', 45],
    ['saliente', '19000000', '56987654321', 60],
  ]);
});

test('formato con columna Dirección sigue igual', () => {
  const { filas } = parsearRegistroFonoip('Fecha\tOrigen\tDestino\tDuración\tDirección\n02/10/2026 11:09:46\t102\t228000000\t00:00\tsaliente');
  assert.deepEqual([filas[0].anexo, filas[0].numero, filas[0].direccion], ['102', '228000000', 'saliente']);
});
