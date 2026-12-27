import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armarFicha, sitiosDeCorreos } from '../lib/ficha-cliente.js';

// Datos inventados: el repositorio es público.
const fecha = (d) => Date.parse(d + 'T00:00:00Z') / 1000;
const linea = (code, description, quantity, totalAmount) => ({ quantity, totalAmount, variant: { code, description } });
const doc = (id, tipo, dia, total, items, extra = {}) => ({ id, number: id, state: 0, emissionDate: fecha(dia), totalAmount: total, urlPublicView: `https://ejemplo.test/doc/${id}`, document_type: { name: tipo }, details: { count: items.length, items }, ...extra });
const DOCS = [
  doc(1, 'FACTURA ELECTRÓNICA', '2026-03-01', 30000, [linea('CARHP06', '19V', 2, 30000)]),
  doc(2, 'BOLETA ELECTRÓNICA', '2026-11-01', 50000, [linea('BATHP01', '11V', 1, 50000)]),
  doc(3, 'NOTA DE CRÉDITO ELECTRÓNICA', '2026-11-02', 15000, [linea('CARHP06', '19V', 1, 15000)]),
  doc(4, 'NOTA VENTA', '2026-11-03', 99999, [linea('CARHP06', '19V', 9, 99999)]),
  doc(5, 'FACTURA ELECTRÓNICA', '2026-11-04', 1000, [linea('X', 'x', 1, 1000)], { state: 1 }),
];
const CLIENTE = {
  firstName: 'Ana', lastName: 'Prueba', company: 'Acme Spa', code: '76000000-1', activity: 'Giro', municipality: 'Santiago', city: 'Santiago', phone: '', email: 'ana@acme-prueba.cl',
  contacts: { items: [{ firstName: 'Beto', email: 'beto@gmail.com', phone: '+56 9 1111 2222' }] }, addresses: { items: [] },
};
const bsale = async (ruta) => {
  if (ruta.includes('/attributes.json')) return { items: [{ name: 'Sitio', value: 'acme' }] };
  if (ruta.startsWith('/clients/')) return CLIENTE;
  if (ruta.startsWith('/documents.json')) return { items: DOCS };
  throw new Error('ruta inesperada ' + ruta);
};
const consultas = [];
const sql = {
  query: async (texto, valores) => {
    consultas.push([texto, valores]);
    if (texto.includes('comparativo_catalogo')) return { rows: [{ sku: 'CARHP06', nombre: 'Cargador de prueba' }] };
    if (texto.includes('ml_catalogo')) throw new Error('no existe');
    if (texto.includes('bsale_cotizaciones')) return { rows: [{ numero: '7', fecha: '2026-10-01', monto: '1000', estado: 'sin_contactar', url_cotizacion: '', vendedor_nombre: 'Lesly Celis' }] };
    return { rows: [] };
  },
};
const categoria = (sku) => (sku.startsWith('CAR') ? 'cargadores' : sku.startsWith('BAT') ? 'baterias' : null);

test('arma la ficha: solo ventas y notas de crédito, con productos y categorías netas', async () => {
  const f = await armarFicha({ sql, bsale, ids: [10], categoria, hoy: '2026-12-27' });
  assert.deepEqual(f.documentos.map((d) => [d.id, d.monto]), [[3, -15000], [2, 50000], [1, 30000]]);
  assert.equal(f.documentos[2].url, 'https://ejemplo.test/doc/1');
  assert.deepEqual([f.resumen.compras, f.resumen.total, f.resumen.primera, f.resumen.ultima], [2, 65000, '2026-03-01', '2026-11-01']);
  assert.deepEqual(f.resumen.categorias.map((c) => [c.clave, c.unidades, c.monto]), [['baterias', 1, 50000], ['cargadores', 1, 15000]]);
  const cargador = f.resumen.productos.find((p) => p.sku === 'CARHP06');
  assert.deepEqual([cargador.nombre, cargador.detalle, cargador.unidades, cargador.veces, cargador.ultima], ['Cargador de prueba', '19V', 1, 1, '2026-03-01']);
  assert.equal(f.clientes[0].comuna, 'Santiago');
  assert.deepEqual(f.sitios, ['acme-prueba.cl']);
  assert.equal(f.cotizaciones[0].vendedor, 'Venta web');
  assert.deepEqual(consultas.find(([t]) => t.includes('whatsapp_conversaciones'))[1], [['911112222']]);
  assert.deepEqual(f.avisos, []);
});

test('si Bsale falla, la ficha se muestra igual y lo avisa', async () => {
  const f = await armarFicha({ sql, bsale: async () => { throw new Error('caído'); }, ids: [10], categoria, hoy: '2026-12-27' });
  assert.deepEqual([f.clientes.length, f.documentos.length, f.cotizaciones.length], [0, 0, 1]);
  assert.equal(f.avisos.length, 2);
});

test('el sitio web probable ignora los correos gratuitos', () => {
  assert.deepEqual(sitiosDeCorreos(['a@gmail.com', 'b@empresa-prueba.cl', 'c@empresa-prueba.cl', 'sin-arroba']), ['empresa-prueba.cl']);
});
