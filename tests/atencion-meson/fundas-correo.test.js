// Atención en mesón: fundas de la medida del equipo y correo al cliente. Datos inventados; el correo nunca sale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pulgadasDe, pulgadasDelEquipo, candidatas, elegir, fundasPara } from '../../lib/atencion-fundas.js';
import { manejarAtencionMeson, Q_FICHAS, limpiarCacheIndice } from '../../lib/atencion-meson.js';
import { DUENOS_PROYECCION } from '../../lib/acceso-privado.js';
import P from '../../public/atencion-pantalla.js';
import H from '../../public/atencion-hoja.js';

const funda = (title, sku, precio, stock) => ({ title, status: 'ACTIVE', onlineStoreUrl: 'https://tienda.example/f', featuredMedia: { preview: { image: { url: `https://cdn.shopify.com/${sku}.jpg` } } }, variants: { nodes: [{ sku, price: String(precio), inventoryQuantity: stock }] } });
const TIENDA = [
  funda('Funda Notebook de 14" Prueba', 'F14', 6000, 2),
  funda('Funda Notebook de 14.6" con cierre', 'F146', 5000, 9),
  funda('Funda de Notebook modelo 14 KNS-425', 'F14B', 16000, 3),
  funda('Funda Notebook de 15.6" Modelo B022', 'F156', 10000, 1),
  funda('Funda Notebook de 14" agotada', 'F0', 1000, 0),
  funda('Funda para celular de 14"', 'CEL', 1000, 5),
];

test('la pulgada sale del título, sin confundirse con pines ni resolución', () => {
  assert.equal(pulgadasDe('Pantalla Notebook Slim 14.0 HD 30 Pines 1366x768'), 14);
  assert.equal(pulgadasDe('Pantalla HP 15-dw 15,6" 144Hz'), 15.6);
  assert.equal(pulgadasDe('Funda modelo 14 KNS-425'), 14);
  assert.equal(pulgadasDe('Funda Klip Xtreme KNS310B'), null);
  assert.equal(pulgadasDelEquipo([{ repuesto: 'Pantalla 14.0' }, { repuesto: 'Pantalla 14.0 FHD' }, { repuesto: 'Pantalla 15.6' }]), 14);
  assert.equal(pulgadasDelEquipo([]), null);
});

test('se eligen como máximo dos, de la medida y con stock: una económica y una mejor', () => {
  assert.deepEqual(candidatas(TIENDA, 14).map((f) => f.sku), ['F146', 'F14', 'F14B']);
  assert.deepEqual(elegir(candidatas(TIENDA, 14)).map((f) => f.sku), ['F146', 'F14B']);
  assert.deepEqual(candidatas(TIENDA, 15.6).map((f) => f.sku), ['F156']); // una de 14" no sirve para 15,6"
  assert.deepEqual(candidatas(TIENDA, 17.3), []);
});

test('manda el stock de Bsale sobre el de la tienda', async () => {
  const gql = async () => ({ data: { products: { nodes: TIENDA } } });
  const r = await fundasPara(14, { gql, stockDeSku: async (s) => (s === 'F146' ? 0 : null) });
  assert.deepEqual(r.map((f) => f.sku), ['F14', 'F14B']);
});

test('sin saber la medida se ofrece una de 14" y una de 15,6", las más económicas con stock', async () => {
  const gql = async () => ({ data: { products: { nodes: TIENDA } } });
  assert.deepEqual((await fundasPara(null, { gql })).map((f) => f.sku), ['F146', 'F156']);
  assert.deepEqual((await fundasPara(null, { gql, stockDeSku: async (s) => (s === 'F146' ? 0 : null) })).map((f) => f.sku), ['F14', 'F156']);
});

// ── Ficha completa y correo ──
const ficha = (title, categoria, sku) => ({
  title, onlineStoreUrl: 'https://tienda.example/x', variants: { nodes: [{ sku: null, price: '1000' }] },
  cargador: categoria === 'cargador' ? { value: sku } : null,
  bateria: categoria === 'bateria' ? { value: JSON.stringify([sku]) } : null,
  pantalla: categoria === 'pantalla' ? { value: JSON.stringify([sku]) } : null,
});
const FICHAS = [ficha('Cargador Notebook Acme 240 (45W) - Original', 'cargador', 'CARAC1'), ficha('Pantalla Acme 240 | HD', 'pantalla', 'PANAC1')];
const REPUESTOS = { CARAC1: [30000, 'Cargador Acme 19V'], PANAC1: [80000, 'Pantalla Notebook Slim 14.0 <HD>'], SER009: [20000, 'Limpieza'], SER003: [25000, 'Formateo'] };
const gql = async (consulta, variables) => {
  if (consulta === Q_FICHAS) return { data: { products: { nodes: FICHAS, pageInfo: { hasNextPage: false } } } };
  if (/products\(first: 50, query/.test(consulta)) return { data: { products: { nodes: TIENDA } } };
  const nodes = Object.entries(REPUESTOS).filter(([sku]) => variables.q.includes(`"${sku}"`))
    .map(([sku, [precio, titulo]]) => ({ sku, price: String(precio), inventoryQuantity: 4, product: { title: titulo, status: 'ACTIVE', featuredMedia: null } }));
  return { data: { productVariants: { nodes } } };
};
const sql = async () => ({ rows: [] });
sql.query = async () => ({ rows: [] });

async function pedir(peticion, { email = DUENOS_PROYECCION[0], respuesta = { enviado: true } } = {}) {
  limpiarCacheIndice();
  const enviados = [];
  const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(j) { this.j = j; return this; } };
  await manejarAtencionMeson(peticion, res, { uid: 1, email }, { getSql: async () => sql, gql: async () => gql, stockDeSku: async () => null, enviarCorreo: async (c) => { enviados.push(c); return respuesta; } });
  return { codigo: res.c, cuerpo: res.j, enviados };
}
const correo = (body) => ({ method: 'POST', query: { accion: 'correo-equipo' }, body });

test('la ficha trae la foto de la mantención y las fundas de la medida de la pantalla', async () => {
  const { cuerpo } = await pedir({ method: 'GET', query: { accion: 'buscar', q: 'Acme 240' } });
  assert.equal(cuerpo.pulgadas, 14);
  assert.deepEqual(cuerpo.fundas.map((f) => f.sku), ['F146', 'F14B']);
  assert.match(cuerpo.servicios.find((s) => s.clave === 'limpieza').imagen, /^https:\/\/cdn\.shopify\.com\/.+crop=region/);
  assert.deepEqual(H.armar(cuerpo).secciones.map((s) => s.clave), ['cargador', 'pantalla', 'mantencion', 'fundas']);

  const v = P.vista({ equipo: cuerpo, correo: true });
  assert.deepEqual(v.secciones.map((s) => s.clave), ['cargador', 'pantalla']); // la mantención y las fundas van en la franja
  assert.deepEqual(v.ofertas.map((o) => [o.clave, o.items.length]), [['mantencion', 2], ['fundas', 2]]);
  const mant = v.ofertas[0].items[0];
  assert.ok(mant.imagen && mant.llena);
  const html = P.html(v);
  assert.match(html, /cl-franja/);
  assert.match(html, /Te enviamos esta información/);
  assert.doesNotMatch(P.html(P.vista({ equipo: cuerpo })), /Te enviamos/);
});

test('el correo lo arma el servidor con lo compatible y va a un solo destinatario', async () => {
  const { codigo, cuerpo, enviados } = await pedir(correo({ modelo: 'Acme 240', email: ' cliente@ejemplo.test ', elegidos: ['pantalla|PANAC1', 'inventado|X'], html: '<b>no va</b>' }));
  assert.equal(codigo, 200);
  assert.deepEqual(cuerpo, { enviado: true });
  assert.equal(enviados.length, 1);
  const [c] = enviados;
  assert.equal(c.para, 'cliente@ejemplo.test');
  assert.match(c.asunto, /Acme 240/);
  for (const parte of ['Cargador', 'Pantalla', 'Mantención', 'Funda para tu equipo', 'Elegido', 'wa.me/56993155114', 'Slim 14.0 &lt;HD&gt;']) assert.ok(c.html.includes(parte), parte);
  assert.ok(!c.html.includes('no va') && !c.html.includes('inventado'));
  assert.match(c.texto, /PANTALLA/);
});

test('no se envía con una dirección mala, a varios ni sin ser el dueño', async () => {
  for (const email of ['', 'sin-arroba', 'a@ejemplo.test, b@ejemplo.test', 'a@ejemplo.test;b@ejemplo.test', 'Persona <a@ejemplo.test>']) {
    const r = await pedir(correo({ modelo: 'Acme 240', email }));
    assert.equal(r.codigo, 400, email);
    assert.equal(r.enviados.length, 0);
  }
  const ajeno = await pedir(correo({ modelo: 'Acme 240', email: 'a@ejemplo.test' }), { email: 'otra.persona@ejemplo.test' });
  assert.equal(ajeno.codigo, 403);
  assert.equal(ajeno.enviados.length, 0);
});

test('si el correo falla se avisa sin mostrar el motivo interno', async () => {
  const r = await pedir(correo({ modelo: 'Acme 240', email: 'a@ejemplo.test' }), { respuesta: { enviado: false, motivo: 'SMTP secreto' } });
  assert.match(r.cuerpo.error, /No se pudo enviar/);
  assert.ok(!JSON.stringify(r.cuerpo).includes('secreto'));
});

test('sin modelo, las fundas salen de la medida de la pantalla elegida', async () => {
  const { codigo, cuerpo } = await pedir({ method: 'GET', query: { accion: 'fundas', pantalla: 'Pantalla Notebook Slim 14.0 HD 30 Pines' } });
  assert.equal(codigo, 200);
  assert.equal(cuerpo.pulgadas, 14);
  assert.deepEqual(cuerpo.fundas.map((f) => f.sku), ['F146', 'F14B']);
  for (const query of [{ accion: 'fundas', pantalla: 'sin medida' }, { accion: 'fundas' }]) {
    const comunes = (await pedir({ method: 'GET', query })).cuerpo;
    assert.equal(comunes.pulgadas, null);
    assert.deepEqual(comunes.fundas.map((f) => f.sku), ['F146', 'F156']);
    const franja = P.vista({ lista: [{ id: 'cargador|CARAC1', nombre: 'Cargador', precio: 30000 }], fundas: comunes }).ofertas.find((o) => o.clave === 'fundas');
    assert.equal(franja.items.length, 2);
    assert.match(franja.texto, /14 o 15,6 pulgadas/);
  }
});
