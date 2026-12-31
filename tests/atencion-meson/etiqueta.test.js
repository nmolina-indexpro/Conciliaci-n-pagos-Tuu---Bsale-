// Atención en mesón: «Leer etiqueta». Datos inventados y lectura simulada (no se llama a la IA).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import F from '../../public/atencion-filtros.js';
import { leerEtiqueta, limpiarLectura } from '../../lib/atencion-etiqueta.js';
import { manejarAtencionMeson } from '../../lib/atencion-meson.js';
import { DUENOS_PROYECCION } from '../../lib/acceso-privado.js';

const FOTO = 'data:image/jpeg;base64,QUJD';

test('lo leído queda listo para buscar', () => {
  const l = limpiarLectura({ tipo: 'notebook', marca: 'Acme', modelo: '240 G6', numero_parte: 'ZZ123', voltaje: '19,5 V', amperaje: '2.31A', potencia: '45 W' });
  assert.deepEqual(l, { tipo: 'notebook', marca: 'Acme', modelo: '240 G6', equipo: 'Acme 240 G6', parte: 'ZZ123', volt: '19.5', amp: '2.31', watt: '45' });
  assert.equal(limpiarLectura({ tipo: 'notebook', marca: 'Acme', modelo: 'Acme X540U' }).equipo, 'Acme X540U'); // sin repetir la marca
});

test('en un cargador no hay equipo y la entrada de la red no se toma como salida', () => {
  const l = limpiarLectura({ tipo: 'cargador', marca: 'Acme', modelo: 'ADP-45', voltaje: '100-240V', amperaje: '3.0 A' });
  assert.equal(l.equipo, '');
  assert.equal(l.volt, '');
  assert.equal(l.amp, '3');
  assert.equal(limpiarLectura({ tipo: 'algo' }).tipo, 'otro');
});

test('la foto se valida y los fallos de la lectura no rompen la atención', async () => {
  let visto = null;
  const bien = await leerEtiqueta(FOTO, async (p) => { visto = p; return { tipo: 'notebook', marca: 'Acme', modelo: '240 G6' }; });
  assert.equal(bien.equipo, 'Acme 240 G6');
  assert.equal(visto.mediaType, 'image/jpeg');
  assert.equal(visto.datos, 'QUJD');
  assert.match(visto.sistema, /Nunca transcribas números de serie/);
  assert.ok((await leerEtiqueta('https://ejemplo.test/foto.jpg', async () => ({}))).error);
  assert.ok((await leerEtiqueta(FOTO, async () => { throw new Error('sin cupo'); })).error);
  assert.ok((await leerEtiqueta(FOTO, null)).error);
});

test('la acción solo la usa el dueño', async () => {
  const pedir = async (email) => {
    const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(j) { this.j = j; } };
    await manejarAtencionMeson({ method: 'POST', query: { accion: 'etiqueta' }, body: { imagen: FOTO } }, res, { uid: 1, email }, { leerImagen: async () => ({ tipo: 'cargador', voltaje: '19.5V' }) });
    return res;
  };
  assert.equal((await pedir('otra.persona@ejemplo.test')).c, 403);
  assert.equal((await pedir(DUENOS_PROYECCION[0])).j.volt, '19.5');
});

test('los filtros de la etiqueta respetan el voltaje y sueltan lo demás si no hay stock', () => {
  const car = (marca, volt, amp, stock = 3) => ({ titulo: `Cargador ${marca}`, sku: marca + volt + amp, stock, filtros: { marca: [marca], volt, amp } });
  const items = [car('hp', '19.5', '2.31'), car('hp', '19.5', '3.33'), car('asus', '19', '3.42'), car('hp', '19.5', '4.62', 0)];
  assert.deepEqual(F.porEtiqueta(items, { marca: 'HP', volt: '19.5', amp: '2.31' }), { sel: { volt: '19.5', marca: 'hp', amp: '2.31' }, sin: [] });
  assert.deepEqual(F.porEtiqueta(items, { marca: 'HP', volt: '19.5', amp: '4.62' }), { sel: { volt: '19.5', marca: 'hp' }, sin: ['amp'] });
  const otroVoltaje = F.porEtiqueta(items, { volt: '12', amp: '2.31' });
  assert.equal(otroVoltaje.sel.volt, '12');
  assert.equal(F.resultados(items, otroVoltaje.sel, '').length, 0); // nunca se ofrece otro voltaje
});
