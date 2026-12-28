import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsearRegistroFonoip } from '../../lib/llamadas-fonoip.js';

const CABECERA = 'Fecha\tOrigen\tDestino\tDuración\tDirección\tGrabación';

test('llamadas por anexo: menú, cola sin contestar, atendida, saliente e interna', () => {
  const texto = [
    CABECERA,
    '02/10/2026 11:00:00\t56912345678\tivr-EMPRESA\t00:25\tentrante\t',
    '02/10/2026 11:01:00\t56912345678\tcola-ventas\t00:00\tentrante\t',
    '02/10/2026 11:02:00\t56912345678\tcola-ventas (103)\t01:18\tentrante\t',
    '02/10/2026 11:03:00\t106\t987654321\t01:00\tsaliente\t',
    '02/10/2026 11:04:00\t106\t103\t00:10\tinterna\t',
  ].join('\n');
  const { filas, invalidas } = parsearRegistroFonoip(texto);
  assert.equal(invalidas.length, 0);
  assert.deepEqual(filas.map(f => [f.direccion, f.anexo, f.numero, f.duracionSeg]), [
    ['entrante', 'ivr', '56912345678', 25],
    ['entrante', 'cola', '56912345678', 0],
    ['entrante', '103', '56912345678', 78],
    ['saliente', '106', '987654321', 60],
  ]);
});

test('el Registro de Llamadas se rechaza para no duplicar', () => {
  const { filas, invalidas } = parsearRegistroFonoip('Fecha\tLínea\tNúmero\tDestino\tDuración\n02/10/2026 11:09:46\t19000000\t912345678\tEntrante\t00:45');
  assert.equal(filas.length, 0);
  assert.match(invalidas[0].motivo, /Llamadas por Anexo/);
});
