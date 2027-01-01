// Atención en mesón: pantalla del cliente (segundo monitor). Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import P from '../../public/atencion-pantalla.js';
import { duenosDePagina } from '../../lib/acceso-privado.js';

const repuesto = (sku, calidad, precio, stock) => ({ sku, calidad, repuesto: 'Repuesto de prueba', precio, stock, imagen: `https://cdn.shopify.com/${sku}.jpg` });
const equipo = {
  modelo: 'Acme 240', avisos: ['aviso interno'],
  ficha: { cargador: [repuesto('CAR1', 'original', 30000, 7)], bateria: [repuesto('BAT1', 'original', 40000, 0)], pantalla: [] },
  servicios: [{ clave: 'limpieza', sku: 'SER1', nombre: 'Limpieza interna', precio: 20000 }],
};
const lista = [{ id: 'cargador|CAR1', nombre: 'Cargador Original', precio: 30000 }];

test('sin atención se da la bienvenida', () => {
  const v = P.vista();
  assert.equal(v.modo, 'bienvenida');
  assert.match(P.html(v), /Bienvenido/);
  assert.doesNotMatch(P.html(v), /Tu selección/);
});

test('con el equipo se muestra lo que hay en stock, lo elegido y el total, sin datos internos', () => {
  const v = P.vista({ equipo, vino: 'servicio', lista });
  assert.equal(v.modo, 'equipo');
  assert.equal(v.secciones[0].clave, 'mantencion'); // lo que vino a buscar va primero
  assert.deepEqual(v.secciones.map((s) => s.clave).sort(), ['cargador', 'mantencion']); // la batería sin stock no sale
  assert.equal(v.secciones.find((s) => s.clave === 'cargador').opciones[0].elegido, true);
  assert.equal(v.total, 30000);
  const enviado = JSON.stringify(v);
  for (const interno of ['aviso interno', 'CAR1"', '"sku"', '"id"']) assert.ok(!enviado.includes(interno), interno);
  assert.match(P.html(v), /Para tu Acme 240/);
  assert.match(P.html(v), /En stock \(7\)/); // las existencias se muestran como en la tienda
});

test('mientras se filtra se ven los filtros y las tarjetas de la tienda, con stock y sin textos sin escapar', () => {
  const producto = (sku, stock) => ({ sku, stock, precio: 10000, antes: 12000, titulo: '<i>Cargador</i> Acme 19V Plug 4.5X3.0mm - DM', imagen: 'javascript:alert(1)', especificaciones: ['19V', 'punta 4,5 × 3,0'], filtros: { calidad: 'alternativo', marca: ['hp'] } });
  const opcion = (v, texto, extra = {}) => ({ v, texto, nota: '', activo: false, hay: true, imagen: null, ...extra });
  const catalogo = {
    tipo: 'cargador',
    grupos: [
      { f: 'marca', titulo: 'Marca', opciones: [opcion('hp', 'HP', { activo: true })] },
      { f: 'punta', titulo: '¿Cómo es la punta de tu cargador?', opciones: [opcion('4-5', '4,5 × 3,0', { nota: 'con pin', imagen: 'https://cdn.shopify.com/p.jpg' })] },
    ],
    productos: [producto('X0', 0), ...['X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7', 'X8', 'X9', 'X10'].map((s) => producto(s, 3))],
  };
  const v = P.vista({ catalogo, lista: [] });
  assert.equal(v.cantidad, 10); // los agotados no salen
  assert.equal(v.productos.length, 9);
  assert.equal(v.hayMas, 1);
  assert.equal(v.productos[0].stock, 'Solo quedan 3');
  assert.equal(v.productos[0].antes, 12000);
  assert.equal(v.productos[0].imagen, null);
  const html = P.html(v);
  assert.match(html, /punta de tu cargador/);
  assert.match(html, /Hp-sf\.webp/);
  assert.match(html, />Alternativo</);
  assert.doesNotMatch(html, /<i>Cargador|javascript:| - DM|Plug 4/);
});

test('la franja ofrece la batería compatible y la mantención, sin repetir lo que vino a buscar ni afirmar un año sin confirmar', () => {
  const con = { ...equipo, anio: { anio: 2019, origen: 'ia' }, ficha: { ...equipo.ficha, bateria: [repuesto('BAT2', 'original', 40000, 9), repuesto('BAT3', 'alternativo', 20000, 2)] } };
  const v = P.vista({ equipo: con, vino: 'cargador' });
  assert.deepEqual(v.ofertas.map((o) => o.clave), ['bateria', 'mantencion']);
  assert.deepEqual([v.ofertas[0].items[0].precio, v.ofertas[0].items[0].desde, v.ofertas[0].items[0].stock], [20000, true, 'Solo quedan 2']);
  assert.doesNotMatch(P.html(v), /cerca de \d+ años/);
  assert.match(P.html(P.vista({ equipo: { ...con, anio: { anio: 2019, origen: 'manual' } } })), /cerca de \d+ años/);
  // Lo que ya eligió se muestra con su precio, sin «desde».
  const puesta = P.vista({ equipo: con, vino: 'cargador', lista: [{ id: 'bateria|BAT2', nombre: 'Batería Original', precio: 40000 }] }).ofertas[0].items[0];
  assert.deepEqual([puesta.precio, puesta.desde, puesta.elegido], [40000, false, true]);
  // Si vino por la batería, se le ofrece el cargador y no otra batería.
  assert.deepEqual(P.vista({ equipo: con, vino: 'bateria' }).ofertas.map((o) => o.clave), ['cargador', 'mantencion']);
  // Filtrando sin saber el equipo no se afirma compatibilidad: solo la mantención.
  const sin = P.vista({ catalogo: { tipo: 'cargador', grupos: [], productos: [] }, servicios: equipo.servicios });
  assert.deepEqual(sin.ofertas.map((o) => o.clave), ['mantencion']);
  assert.match(P.html(sin), /Además, para tu notebook/);
});

test('la pantalla del cliente es privada y la cámara solo se permite en la página del vendedor', () => {
  assert.ok(duenosDePagina('/atencion-cliente.html'));
  const { headers } = JSON.parse(fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const politica = (h) => h.headers.find((x) => x.key === 'Permissions-Policy').value;
  const conCamara = headers.filter((h) => politica(h).includes('camera=(self)')).map((h) => h.source);
  assert.deepEqual(conCamara, ['/atencion-meson.html']);
  // La regla general deja fuera esa página, para que no le lleguen dos políticas distintas.
  assert.ok(headers[0].source.includes('atencion-meson'));
});
