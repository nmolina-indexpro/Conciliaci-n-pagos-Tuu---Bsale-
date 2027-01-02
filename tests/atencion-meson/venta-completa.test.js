// Atención en mesón: buscar cualquier producto, buscar al cliente, sus datos para el documento y lo que él ve. Datos inventados; tienda y Bsale simulados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { buscarProductos, consultasDe, conTildes, tipoDe } from '../../lib/atencion-productos.js';
import { buscarClientes } from '../../lib/atencion-clientes.js';
import { limpiarCliente, limpiarLineas, armarCuerpo, buscarCliente, editarCliente } from '../../lib/atencion-emision.js';
import P from '../../public/atencion-pantalla.js';

const foto = (n) => ({ preview: { image: { url: `https://cdn.shopify.com/${n}.jpg` } } });
const producto = (title, variantes, status = 'ACTIVE') => ({
  title, status, featuredMedia: foto('producto'),
  variants: { nodes: variantes.map(([sku, stock, precio = '9990.00', propia]) => ({ sku, title: 'Default Title', price: precio, inventoryQuantity: stock, media: { nodes: propia ? [foto(propia)] : [] } })) },
});

const tienda = (porConsulta) => {
  const pedidas = [];
  const gql = async (_, v) => { pedidas.push(v.q); return { data: { products: { nodes: porConsulta(v.q) } } }; };
  return { gql, pedidas };
};

test('la consulta pide todas las palabras, con sus tildes posibles, y el código si es una sola', () => {
  assert.ok(conTildes('inalambrico').includes('inalámbrico'));
  assert.ok(conTildes('bateria').includes('batería'));
  assert.deepEqual(conTildes('19.5v'), ['19.5v']);
  const dos = consultasDe('mouse inalambrico');
  assert.equal(dos.codigo, null);
  assert.match(dos.nombre, /^sku:\* AND \(title:\*mouse\*.*\) AND \(.*title:\*inalámbrico\*.*\)$/);
  assert.equal(consultasDe('xta-53').codigo, 'XTA-53');
  assert.deepEqual(consultasDe('"); drop'), { codigo: null, nombre: consultasDe('drop').nombre });
});

test('el tipo sale del título o del código de servicio', () => {
  assert.equal(tipoDe('AB1', 'Cargador Acme 19V'), 'cargador');
  assert.equal(tipoDe('AB2', 'Batería Acme'), 'bateria');
  assert.equal(tipoDe('AB3', 'Pantalla para notebook Acme'), 'pantalla');
  assert.equal(tipoDe('AB4', 'Pantalla de proyección'), 'producto');
  assert.equal(tipoDe('SER900', 'Limpieza'), 'servicio');
  assert.equal(tipoDe('AB5', 'Funda 15'), 'funda');
});

test('primero el código exacto, después lo que hay en stock; sin archivados agotados ni fichas sin código', async () => {
  const t = tienda((q) => (q.startsWith('sku:MOU1')
    ? [producto('Mouse Uno', [['MOU1', 0]]), producto('Mouse Uno largo', [['MOU10', 4, '5000.00', 'propia']])]
    : [producto('Mouse viejo', [['MOUX', 0]], 'ARCHIVED'), producto('Ficha sin código', [[null, 3]])]));
  const r = await buscarProductos('mou1', { gql: t.gql });
  assert.deepEqual(r.productos.map((p) => p.sku), ['MOU1', 'MOU10']);
  assert.equal(r.productos[1].imagen, 'https://cdn.shopify.com/propia.jpg');
  assert.equal(r.productos[0].imagen, 'https://cdn.shopify.com/producto.jpg');
  assert.equal(r.productos[1].precio, 5000);
  assert.equal(t.pedidas.length, 2);
});

test('un código que la tienda no tiene se busca exacto en Bsale; con menos de dos letras no se consulta', async () => {
  const t = tienda(() => []);
  const bsale = async (ruta) => {
    const cuerpo = ruta.startsWith('/variants.json') ? { items: [{ id: 5, code: 'ZZ-900', state: 0, description: '', product: { name: 'Repuesto interno' } }] }
      : ruta.startsWith('/price_lists/') ? { items: [{ variant: { id: 5 }, variantValueWithTaxes: 12000 }] } : { items: [{ variant: { id: 5 }, quantityAvailable: 2 }] };
    return { ok: true, status: 200, json: async () => cuerpo };
  };
  const r = await buscarProductos('ZZ-900', { gql: t.gql, bsale, contexto: async () => ({ officeId: 1, listaId: 3 }) });
  assert.deepEqual(r.productos, [{ sku: 'ZZ-900', titulo: 'Repuesto interno', precio: 12000, stock: 2, imagen: null, tipo: 'producto', soloBsale: true }]);
  assert.deepEqual((await buscarProductos('a', { gql: t.gql })).productos, []);
});

async function baseClientes() {
  const db = new PGlite();
  await db.query('CREATE TABLE bsale_clientes_puntos (id INTEGER PRIMARY KEY, nombre TEXT, rut TEXT, empresa TEXT, email TEXT)');
  await db.query(`INSERT INTO bsale_clientes_puntos VALUES (1, 'Ana Ñandú Prueba', '11.111.111-1', NULL, 'ana@ejemplo.test'), (2, '', '76000000-9', 'Comercial Inventada SpA', NULL), (3, 'Sin Rut', '', NULL, NULL)`);
  const sql = () => {};
  sql.query = (texto, valores) => db.query(texto, valores);
  return sql;
}

test('el cliente se encuentra por nombre sin tildes, por correo o por el comienzo del RUT', async () => {
  const sql = await baseClientes();
  assert.deepEqual((await buscarClientes(sql, 'nandu ana')).clientes, [{ id: 1, rut: '11.111.111-1', nombre: 'Ana Ñandú Prueba', email: 'ana@ejemplo.test' }]);
  assert.equal((await buscarClientes(sql, '11111111')).clientes.length, 1);
  assert.equal((await buscarClientes(sql, '76.000')).clientes[0].nombre, 'Comercial Inventada SpA');
  assert.deepEqual((await buscarClientes(sql, 'sin rut')).clientes, []);
  assert.deepEqual((await buscarClientes(sql, 'an')).clientes, []);
  assert.deepEqual((await buscarClientes(sql, '100%')).clientes, []);
});

test('sin la copia de clientes la búsqueda queda vacía en vez de fallar', async () => {
  const sql = () => {};
  sql.query = async () => { throw new Error('no existe la tabla'); };
  assert.deepEqual(await buscarClientes(sql, 'alguien'), { clientes: [] });
});

test('boleta a persona con apellido y teléfono; a empresa pide la razón social', async () => {
  const persona = limpiarCliente('boleta', { rut: '11111111-1', nombre: 'María José', apellido: 'Del Valle', telefono: '+56 9 0000 0000' }, null);
  assert.equal(persona.cliente.apellido, 'Del Valle');
  assert.equal(limpiarCliente('boleta', { rut: '11111111-1', empresa: true }, null).error, 'Escribe la razón social.');
  const empresa = limpiarCliente('boleta', { rut: '11111111-1', empresa: true, razonSocial: 'Comercial Inventada' }, null);
  assert.equal(empresa.cliente.razonSocial, 'Comercial Inventada');

  const bsale = async (ruta) => ({
    ok: true, status: 200,
    json: async () => (ruta.startsWith('/document_types') ? { items: [{ id: 1, name: 'BOLETA', codeSii: 39, state: 0 }] }
      : ruta.startsWith('/variants') ? { items: [{ id: 7, code: 'AB1', state: 0 }] } : { items: [] }),
  });
  const base = { tipo: 'boleta', lineas: [{ sku: 'AB1', nombre: 'X', tipo: 'producto', cantidad: 1, precio: 1000 }], pagos: [{ medioId: 1, monto: 1000 }] };
  const armar = (cliente) => armarCuerpo(bsale, { officeId: 1, listaId: null }, { ...base, cliente }, 'clave-prueba-1');
  const p = (await armar({ rut: '11111111-1', nombre: 'María José', apellido: 'Del Valle', telefono: '900000000' })).cuerpo.client;
  assert.deepEqual([p.firstName, p.lastName, p.phone, p.company], ['María José', 'Del Valle', '900000000', undefined]);
  const e = (await armar({ rut: '11111111-1', empresa: true, razonSocial: 'Comercial Inventada' })).cuerpo.client;
  assert.equal(e.company, 'Comercial Inventada');
});

test('un producto cualquiera viaja en la venta con su tipo', () => {
  assert.equal(limpiarLineas([{ sku: 'AB1', tipo: 'producto', cantidad: 1, precio: 100 }]).lineas[0].tipo, 'producto');
});

test('el cliente ve lo que se está buscando, con foto y sin códigos, y solo lo que se puede llevar', () => {
  const p = (sku, stock, extra = {}) => ({ sku, titulo: 'Mouse <inventado> - DM', precio: 9990, stock, imagen: 'https://cdn.shopify.com/m.jpg', tipo: 'producto', ...extra });
  const v = P.vista({ busqueda: [p('AGOTADO1', 0), p('SINPRECIO', 5, { precio: null }), p('MOU1', 5), p('SER900', 0, { tipo: 'servicio' }), p('MOU3', 1), p('MOU4', 9)] });
  assert.equal(v.busqueda.length, 3);
  const html = P.html(v);
  assert.match(html, /Estamos buscando para ti/);
  assert.match(html, /m\.jpg/);
  assert.match(html, /Mouse &lt;inventado&gt;/);
  assert.doesNotMatch(html, /MOU1|SER900| - DM|Bienvenido/);
});

test('un cargador buscado por el vendedor se le muestra al cliente con su calidad, sin la sigla', () => {
  const p = (sku, titulo) => ({ sku, titulo, precio: 9990, stock: 5, imagen: null, tipo: 'cargador' });
  const v = P.vista({ busqueda: [p('CARALX1', 'Cargador Inventado 45W - DM'), p('CARDXX1', 'Cargador Inventado 45W - Daxis'), p('ORIX1', 'Cargador Inventado 45W')] });
  assert.deepEqual(v.busqueda.map((x) => [x.calidad, x.nombre]), [['alternativo', 'Cargador Inventado 45W'], ['daxis', 'Cargador Inventado 45W'], ['original', 'Cargador Inventado 45W']]);
  assert.match(P.html(v), /cl-badge/);
});

test('sus datos se le muestran para revisarlos; los de un cliente guardado van medio tapados', () => {
  const nuevo = P.vista({ cliente: { documento: 'Boleta', guardado: false, datos: { rut: '11111111-1', nombre: 'Ana', apellido: 'Prueba', email: 'ana@ejemplo.test', telefono: '900000000', giro: '' } } });
  assert.deepEqual(nuevo.datos.filas, [['Nombre', 'Ana Prueba'], ['RUT', '11111111-1'], ['Correo', 'ana@ejemplo.test'], ['Teléfono', '900000000']]);
  assert.match(P.html(nuevo), /Revisa tus datos para la boleta/);
  const guardado = P.vista({ cliente: { documento: 'Factura', guardado: true, datos: { rut: '11111111-1', nombre: 'Comercial Inventada', razonSocial: 'Comercial Inventada', direccion: 'Calle 1', email: 'compras@ejemplo.test', telefono: '900001234' } } });
  assert.deepEqual(guardado.datos.filas, [['Nombre', 'Comercial Inventada'], ['RUT', '11111111-1'], ['Correo', 'co•••@ejemplo.test'], ['Teléfono', '•••• 1234']]);
  assert.equal(P.vista().datos, null);
});

// Bsale simulado con varios clientes bajo el mismo RUT (en Bsale el RUT no es único).
function bsaleConRepetidos(clientes) {
  return async (ruta) => {
    const id = /^\/clients\/(\d+)\.json/.exec(ruta)?.[1];
    const cuerpo = id ? clientes.find((c) => c.id === Number(id)) || {}
      : ruta.startsWith('/clients.json') ? { items: clientes.filter((c) => c.code === decodeURIComponent(/code=([^&]*)/.exec(ruta)[1])) }
        : ruta.startsWith('/document_types') ? { items: [{ id: 1, name: 'BOLETA', codeSii: 39, state: 0 }] }
          : ruta.startsWith('/variants') ? { items: [{ id: 7, code: 'AB1', state: 0 }] } : { items: [] };
    return { ok: true, status: 200, json: async () => cuerpo };
  };
}
const repetidos = (code) => [{ id: 41, code, firstName: 'Otra', lastName: 'Persona', email: 'otra@ejemplo.test' }, { id: 42, code, firstName: 'Ana', lastName: 'Prueba', email: 'ana@ejemplo.test' }];
const venta = (cliente) => ({ tipo: 'boleta', cliente, lineas: [{ sku: 'AB1', nombre: 'X', tipo: 'producto', cantidad: 1, precio: 1000 }], pagos: [{ medioId: 1, monto: 1000 }] });
const armarCon = (bsale, cliente) => armarCuerpo(bsale, { officeId: 1, listaId: null }, venta(cliente), 'clave-prueba-2');

test('el cliente elegido en la lista es el de su id, aunque otros tengan el mismo RUT', async () => {
  for (const code of ['55555555-5', '11111111-1']) {
    const bsale = bsaleConRepetidos(repetidos(code));
    const ficha = await buscarCliente(bsale, code, 42);
    assert.deepEqual([ficha.id, ficha.cliente.nombre, ficha.cliente.email], [42, 'Ana Prueba', 'ana@ejemplo.test']);
    assert.equal((await armarCon(bsale, { rut: code, id: 42 })).cuerpo.clientId, 42);
  }
});

test('por RUT nunca se toma el primero: si lo comparten varios hay que elegir', async () => {
  for (const code of ['55555555-5', '11111111-1']) {
    const bsale = bsaleConRepetidos(repetidos(code));
    const r = await buscarCliente(bsale, code);
    assert.equal(r.existe, false);
    assert.deepEqual(r.varios.map((c) => c.id), [41, 42]);
    assert.match((await armarCon(bsale, { rut: code })).error, /varios clientes/);
  }
  // Un RUT genérico sin elegir a nadie tampoco sirve aunque en Bsale haya uno solo o ninguno.
  assert.match((await armarCon(bsaleConRepetidos([]), { rut: '66666666-6', nombre: 'Ana', apellido: 'Prueba' })).error, /genérico/);
});

test('si el cliente elegido ya no calza con el RUT del formulario, no se emite', async () => {
  const bsale = bsaleConRepetidos(repetidos('11111111-1'));
  assert.match((await armarCon(bsale, { rut: '22222222-2', id: 42 })).error, /búscalo de nuevo/);
});

// Bsale simulado que guarda el PUT: corregir datos cambia solo lo pedido y conserva lo demás.
function bsaleEditable({ ignorar = [], status = 200 } = {}) {
  const ficha = { id: 42, code: '11.111.111-1', firstName: 'Ana', lastName: 'Prueba', activity: 'Giro antiguo', address: 'Calle 1', municipality: 'Ñuñoa', city: 'Santiago', email: 'ana@ejemplo.test', phone: '900000000', accumulatePoints: 1, maxCredit: 0, points: 50 };
  const enviados = [];
  const bsale = async (ruta, init) => {
    if (init?.method === 'PUT') {
      const c = JSON.parse(init.body);
      enviados.push({ ruta, c });
      if (status === 200) for (const [k, v] of Object.entries(c)) if (k !== 'id' && !ignorar.includes(k)) ficha[k] = v;
      return { ok: status === 200, status, json: async () => ficha };
    }
    return { ok: true, status: 200, json: async () => ({ ...ficha }) };
  };
  return { bsale, enviados, ficha };
}

test('editar el cliente: cambia lo pedido en Bsale y conserva el resto', async () => {
  const b = bsaleEditable();
  const r = await editarCliente(b.bsale, { id: 42, rut: '11111111-1', datos: { nombres: 'Ana', apellidos: 'Prueba', giro: 'Venta de repuestos', direccion: 'Calle 2', email: 'ANA@ejemplo.test' } });
  assert.deepEqual(r.cambios, ['giro', 'direccion']);
  assert.equal(r.aviso, undefined);
  assert.deepEqual([r.cliente.giro, r.cliente.direccion, r.cliente.comuna], ['Venta de repuestos', 'Calle 2', 'Ñuñoa']);
  assert.equal(b.enviados[0].ruta, '/clients/42.json');
  const { c } = b.enviados[0];
  assert.deepEqual([c.id, c.activity, c.address, c.firstName, c.phone, c.accumulatePoints, c.maxCredit], [42, 'Venta de repuestos', 'Calle 2', 'Ana', '900000000', 1, 0]);
  assert.equal(c.code, undefined, 'el RUT no se envía');
});

test('editar el cliente: sin cambios no escribe, y valida antes de escribir', async () => {
  const b = bsaleEditable();
  assert.deepEqual((await editarCliente(b.bsale, { id: 42, rut: '11111111-1', datos: { giro: 'Giro antiguo' } })).cambios, []);
  assert.match((await editarCliente(b.bsale, { id: 42, rut: '11111111-1', datos: { email: 'malo' } })).error, /correo/);
  assert.match((await editarCliente(b.bsale, { id: 42, rut: '11111111-1', datos: { nombres: ' ' } })).error, /vacío/);
  assert.match((await editarCliente(b.bsale, { id: 42, rut: '22.222.222-2', datos: { giro: 'X' } })).error, /cambió en Bsale/);
  assert.match((await editarCliente(b.bsale, { rut: '11111111-1', datos: { giro: 'X' } })).error, /elegir/);
  assert.equal(b.enviados.length, 0);
});

test('editar el cliente: avisa lo que Bsale no guardó y el rechazo', async () => {
  const r = await editarCliente(bsaleEditable({ ignorar: ['activity'] }).bsale, { id: 42, rut: '11111111-1', datos: { giro: 'Otro' } });
  assert.match(r.aviso, /giro/);
  assert.equal(r.cliente.giro, 'Giro antiguo');
  assert.match((await editarCliente(bsaleEditable({ status: 400 }).bsale, { id: 42, rut: '11111111-1', datos: { giro: 'Otro' } })).error, /HTTP 400/);
});

test('lo que se está corrigiendo se le muestra entero al cliente', () => {
  const v = P.vista({ cliente: { documento: 'Boleta', guardado: true, cambios: ['direccion', 'telefono'], datos: { rut: '11111111-1', nombre: 'Ana', giro: 'Oculto', direccion: 'Calle 2', email: 'ana@ejemplo.test', telefono: '900001234' } } });
  assert.deepEqual(v.datos.filas, [['Nombre', 'Ana'], ['RUT', '11111111-1'], ['Dirección', 'Calle 2'], ['Correo', 'an•••@ejemplo.test'], ['Teléfono', '900001234']]);
});
