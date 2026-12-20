// Cambios de precio propuestos por el Asistente (lib/asistente-precios.js): Postgres real en memoria (PGlite) con Bsale y Shopify SIMULADOS.
// Lo que se prueba es lo que decide el ERP: que la IA solo PROPONGA, que solo un administrador pueda aplicar, que se compruebe que los precios no cambiaron
// entre la propuesta y el botón, que Shopify y Bsale queden con el mismo valor, que se pueda deshacer y que cada paso quede registrado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { reiniciarUnaVez } from '../../lib/una-vez.js';
import { HERRAMIENTAS_PRECIOS, asegurarTablaPrecios, leerPropuesta, aplicarPropuesta, deshacerPropuesta, descartarPropuesta } from '../../lib/asistente-precios.js';
import { manejarAsistente, herramientasDisponibles } from '../../lib/asistente.js';

const proponer = HERRAMIENTAS_PRECIOS[0].ejecutar;
const ADMIN = { uid: 1, email: 'admin@prueba.cl', nombre: 'Admin Prueba', rol: 'admin' };
const USUARIO = { uid: 2, email: 'ana@prueba.cl', nombre: 'Ana', rol: 'usuario' };

async function crearBase() {
  const db = new PGlite(); await db.waitReady;
  const salida = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  const sql = async (strings, ...v) => salida(await db.query(strings.reduce((a, s, i) => a + s + (i < v.length ? `$${i + 1}` : ''), ''), v));
  sql.query = async (t, p = []) => salida(await db.query(t, p));
  reiniciarUnaVez();
  await sql.query(`CREATE TABLE IF NOT EXISTS modelos_notebook_cache (id INTEGER PRIMARY KEY, datos JSONB, calculado_en TIMESTAMPTZ DEFAULT now())`);
  await sql.query(`INSERT INTO modelos_notebook_cache (id, datos) VALUES (1, $1::jsonb)`, [JSON.stringify({
    pantalla: [], bateria: [],
    cargador: [
      { sku: 'CARLE65', skuProductoReal: 'CARLE65', titulo: 'Cargador Lenovo ThinkPad - Original', adminUrl: 'https://x.myshopify.com/admin/products/20', precioPropio: 65000 },
      { sku: 'CARLE65', skuProductoReal: null, titulo: 'Cargador mal apuntado', adminUrl: 'https://x.myshopify.com/admin/products/21', precioPropio: 50000 },
      { sku: null, skuProductoReal: 'CARLE65', titulo: 'Cargador Lenovo Yoga', adminUrl: 'https://x.myshopify.com/admin/products/22', precioPropio: 64000 },
    ],
  })]);
  await asegurarTablaPrecios(sql);
  return { db, sql };
}

// Bsale y Shopify simulados, con estado en memoria para ver qué quedó después.
function entorno() {
  const detalles = { 101: { id: 101, variantValue: 66302.52, variantValueWithTaxes: 78900, variant: { id: 7, code: 'CARLE65', description: 'Cargador Lenovo 65W' } } };
  const llamadasBsale = [];
  const bsale = async (metodo, ruta, cuerpo) => {
    llamadasBsale.push([metodo, ruta.split('?')[0], cuerpo]);
    if (ruta.startsWith('/price_lists.json')) return { items: [{ id: 6, name: 'OTRA LISTA', state: 0 }, { id: 5, name: 'Lista de Precios Base', state: 0 }] };
    if (/^\/price_lists\/5\/details\.json/.test(ruta)) { const code = decodeURIComponent(/code=([^&]+)/.exec(ruta)[1]); return { items: Object.values(detalles).filter((d) => d.variant.code === code) }; }
    const m = /^\/price_lists\/5\/details\/(\d+)\.json/.exec(ruta);
    if (m) { const d = detalles[m[1]]; if (metodo === 'PUT') { d.variantValue = cuerpo.variantValue; d.variantValueWithTaxes = Math.round(cuerpo.variantValue * 1.19); } return d; }
    throw new Error('Bsale simulado: ruta inesperada ' + ruta);
  };
  const P = (n) => `gid://shopify/Product/${n}`, V = (n) => `gid://shopify/ProductVariant/${n}`;
  const variantes = {
    [V(1)]: { sku: 'CARLE65', price: '78900', compareAtPrice: '90000', producto: P(10) },
    [V(2)]: { sku: null, price: '65000', compareAtPrice: null, producto: P(20) },
    [V(3)]: { sku: 'CARLE65', price: '70000', compareAtPrice: null, producto: P(30) },
    [V(10)]: { sku: null, price: '64000', compareAtPrice: null, producto: P(22) },
  };
  const busquedas = [];
  const productos = {
    [P(22)]: { title: 'Cargador Lenovo Yoga (solo por producto real)', status: 'ACTIVE' },
    [P(10)]: { title: 'Cargador Lenovo 65W punta fina', status: 'ACTIVE' }, [P(20)]: { title: 'Cargador Lenovo ThinkPad - Original', status: 'ACTIVE' },
    [P(30)]: { title: 'Cargador archivado', status: 'ARCHIVED' }, [P(21)]: { title: 'Cargador mal apuntado', status: 'ACTIVE' },
  };
  const fallar = new Set(); const mutaciones = [];
  const gql = async (query, vars) => {
    if (/productVariants\(first/.test(query)) {
      const sku = /sku:"([^"]+)"/.exec(vars.q)[1];
      return { data: { productVariants: { nodes: Object.entries(variantes).filter(([, v]) => v.sku === sku).map(([id, v]) => ({ id, sku: v.sku, price: v.price, compareAtPrice: v.compareAtPrice, product: { id: v.producto, ...productos[v.producto] } })) } } };
    }
    if (/nodes\(ids/.test(query) && /on ProductVariant/.test(query)) return { data: { nodes: vars.ids.map((id) => (variantes[id] ? { id, price: variantes[id].price } : null)) } };
    // Productos «de referencia» por modelo (el SKU vive en un metacampo, no en la variante)
    const listado = (id) => id === P(20)
      ? { id, ...productos[id], variants: { nodes: [{ id: V(2), sku: null, price: variantes[V(2)].price, compareAtPrice: null }] }, a: { value: 'CARLE65', type: 'single_line_text_field' }, b: null, c: null, real: { reference: { variants: { nodes: [{ sku: 'CARLE65' }] } } } }
      : id === P(21) ? { id, ...productos[id], variants: { nodes: [{ id: V(9), sku: null, price: '50000', compareAtPrice: null }] }, a: { value: 'CARLE65', type: 'single_line_text_field' }, b: null, c: null, real: { reference: { variants: { nodes: [{ sku: 'BATHP25' }] } } } }
      : id === P(22) ? { id, ...productos[id], variants: { nodes: [{ id: V(10), sku: null, price: '64000', compareAtPrice: null }] }, a: null, b: null, c: null, real: { reference: { variants: { nodes: [{ sku: 'CARLE65' }] } } } } : null;
    if (/products\(first: 50/.test(query)) {   // búsqueda EN VIVO por metacampo: P20 y P21 (este último apunta mal) por sku_base; P22 no es buscable
      const [, meta, sku] = /metafields\.custom\.(\w+):"([^"]+)"/.exec(vars.q);
      busquedas.push(vars.q);
      return { data: { products: { nodes: meta === 'sku_base' && sku === 'CARLE65' ? [listado(P(20)), listado(P(21))] : [], pageInfo: { hasNextPage: false, endCursor: null } } } };
    }
    if (/nodes\(ids/.test(query)) return { data: { nodes: vars.ids.map(listado) } };
    if (/^mutation/.test(query)) {
      const data = {};
      for (const m of query.matchAll(/m(\d+): productVariantsBulkUpdate\(productId: "([^"]+)", variants: \[(.*?)\]\)/g)) {
        mutaciones.push(m[2]);
        if (fallar.has(m[2])) { data['m' + m[1]] = { productVariants: [], userErrors: [{ field: ['price'], message: 'Shopify rechazó el precio' }] }; continue; }
        for (const v of m[3].matchAll(/\{id: "([^"]+)", price: "(\d+)"\}/g)) variantes[v[1]].price = v[2];
        data['m' + m[1]] = { productVariants: [], userErrors: [] };
      }
      return { data };
    }
    throw new Error('Shopify simulado: consulta inesperada');
  };
  return { detalles, llamadasBsale, variantes, mutaciones, fallar, busquedas, deps: { bsale, shopifyGql: async () => gql }, V, P };
}

const ctxAdmin = (e, registrados = []) => ({ sesion: ADMIN, paginas: null, deps: e.deps, registrar: (id) => registrados.push(id) });
const cambio = (extra = {}) => ({ cambios: [{ sku: 'carle65', precio_nuevo: 74900, ...extra }], motivo: 'prueba' });

test('proponer solo prepara: lee Bsale y Shopify, guarda la propuesta y NO cambia ningún precio', async () => {
  const { sql, db } = await crearBase(); const e = entorno(); const reg = [];
  try {
    const r = await proponer(sql, cambio(), ctxAdmin(e, reg));
    assert.equal(r.estado, 'pendiente'); assert.match(r.aviso, /NO se cambió nada/);
    assert.deepEqual(reg, [r.propuesta_id]);
    assert.equal(r.items[0].bsale_antes, 78900); assert.equal(r.items[0].bsale_nuevo, 74900);
    assert.equal(r.items[0].publicaciones_shopify, 3);               // producto real + listado hallado por metacampo + listado hallado solo por la lista guardada; el archivado y el mal apuntado no
    assert.ok(r.items[0].advertencias.some((a) => /archivada/.test(a)) && r.items[0].advertencias.some((a) => /apunta a otro SKU \(BATHP25\)/.test(a)));
    // la búsqueda de listados es EN VIVO por los tres metacampos de SKU (no depende solo del caché, que se corta en 3.000 productos)
    assert.deepEqual(e.busquedas.slice(0, 3), ['metafields.custom.sku_base:"CARLE65"', 'metafields.custom.sku_base_baterias:"CARLE65"', 'metafields.custom.sku_base_pantallas:"CARLE65"']);
    // nada cambió
    assert.equal(e.detalles[101].variantValueWithTaxes, 78900); assert.equal(e.variantes[e.V(1)].price, '78900'); assert.equal(e.variantes[e.V(2)].price, '65000');
    assert.ok(e.llamadasBsale.every(([m]) => m === 'GET')); assert.equal(e.mutaciones.length, 0);
    const p = await leerPropuesta(sql, r.propuesta_id);
    assert.equal(p.estado, 'pendiente'); assert.equal(p.items[0].bsale.neto_nuevo, 62941.18); assert.equal(p.usuario_nombre, 'Admin Prueba');
    // con variación porcentual se redondea a la decena
    const r2 = await proponer(sql, { cambios: [{ sku: 'CARLE65', variacion_porcentaje: -5 }] }, ctxAdmin(e));
    assert.equal(r2.items[0].bsale_nuevo, 74960); assert.equal(r2.items[0].variacion_pct, -5);
  } finally { await db.close(); }
});

test('proponer rechaza lo dudoso: no admin, datos mal armados, SKU inexistente y precios que parecen error de tipeo', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    assert.match((await proponer(sql, cambio(), { ...ctxAdmin(e), sesion: USUARIO })).error, /administradores/);
    assert.match((await proponer(sql, { cambios: [] }, ctxAdmin(e))).error, /al menos un cambio/);
    assert.match((await proponer(sql, { cambios: [{ sku: 'CARLE65' }] }, ctxAdmin(e))).error, /UNO de los dos/);
    assert.match((await proponer(sql, { cambios: [{ sku: 'CARLE65', precio_nuevo: 1000, variacion_porcentaje: 5 }] }, ctxAdmin(e))).error, /UNO de los dos/);
    assert.match((await proponer(sql, { cambios: [{ sku: 'CARLE65;DROP', precio_nuevo: 5000 }] }, ctxAdmin(e))).error, /no es válido/);
    assert.match((await proponer(sql, { cambios: [{ sku: 'CARLE65', precio_nuevo: 5000 }, { sku: 'carle65', precio_nuevo: 6000 }] }, ctxAdmin(e))).error, /repetido/);
    const sinSku = await proponer(sql, { cambios: [{ sku: 'NOEXISTE', precio_nuevo: 5000 }] }, ctxAdmin(e));
    assert.equal(sinSku.error, 'No hay nada que proponer.'); assert.match(sinSku.items[0].error, /No encontré ese SKU/);
    const tipeo = await proponer(sql, { cambios: [{ sku: 'CARLE65', precio_nuevo: 749000 }] }, ctxAdmin(e));
    assert.match(tipeo.items[0].error, /error de tipeo/);
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM asistente_precios_propuestas')).rows[0].n, 0);   // lo rechazado no se guarda
    // si en Bsale no existe la lista base, no se prepara nada
    const sinLista = { ...e.deps, bsale: async (m, ruta) => (ruta.startsWith('/price_lists.json') ? { items: [{ id: 9, name: 'OTRA', state: 0 }] } : e.deps.bsale(m, ruta)) };
    assert.match((await proponer(sql, cambio(), { ...ctxAdmin(e), deps: sinLista })).error, /LISTA DE PRECIOS BASE/);
  } finally { await db.close(); }
});

test('aplicar: solo administradores, cambia Bsale y Shopify al mismo valor, no se repite y se puede deshacer', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    const { propuesta_id: id } = await proponer(sql, cambio(), ctxAdmin(e));
    assert.equal((await aplicarPropuesta(sql, id, USUARIO, e.deps)).codigo, 403);
    assert.equal(e.mutaciones.length, 0);

    const ok = await aplicarPropuesta(sql, id, ADMIN, e.deps);
    assert.equal(ok.propuesta.estado, 'aplicada');
    assert.equal(e.detalles[101].variantValueWithTaxes, 74900);                    // Bsale con IVA
    assert.equal(e.variantes[e.V(1)].price, '74900'); assert.equal(e.variantes[e.V(2)].price, '74900'); assert.equal(e.variantes[e.V(10)].price, '74900');   // producto real y listados por modelo
    assert.equal(e.variantes[e.V(9)]?.price, undefined);                           // el que apunta a otro SKU no se toca
    assert.equal(e.variantes[e.V(3)].price, '70000');                              // el archivado no se toca
    assert.equal(e.variantes[e.V(1)].compareAtPrice, '90000');                     // el precio tachado tampoco
    assert.deepEqual(e.llamadasBsale.filter(([m]) => m === 'PUT').map(([, , c]) => c), [{ variantValue: 62941.18, id: 101 }]);
    assert.equal(ok.propuesta.aplicada_por, 'Admin Prueba');
    assert.equal((await aplicarPropuesta(sql, id, ADMIN, e.deps)).codigo, 409);    // no se aplica dos veces
    assert.equal((await descartarPropuesta(sql, id, ADMIN)).codigo, 409);

    assert.equal((await deshacerPropuesta(sql, id, USUARIO, e.deps)).codigo, 403);
    const des = await deshacerPropuesta(sql, id, ADMIN, e.deps);
    assert.equal(des.propuesta.estado, 'deshecha');
    assert.equal(e.detalles[101].variantValue, 66302.52); assert.equal(e.detalles[101].variantValueWithTaxes, 78900);
    assert.equal(e.variantes[e.V(1)].price, '78900'); assert.equal(e.variantes[e.V(2)].price, '65000'); assert.equal(e.variantes[e.V(10)].price, '64000');
    assert.equal((await deshacerPropuesta(sql, id, ADMIN, e.deps)).codigo, 409);
  } finally { await db.close(); }
});

test('si un SKU tiene demasiados productos por modelo, o Shopify falla al buscarlos, no se prepara ese SKU (nunca a medias)', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    const original = await e.deps.shopifyGql();
    const infinito = async (query, vars) => (/products\(first: 50/.test(query) ? { data: { products: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'x' } } } } : original(query, vars));
    const r = await proponer(sql, cambio(), { ...ctxAdmin(e), deps: { ...e.deps, shopifyGql: async () => infinito } });
    assert.match(r.items[0].error, /más de 200 productos por modelo/);
    const roto = async (query, vars) => (/products\(first: 50/.test(query) ? { errors: [{ message: 'Throttled' }] } : original(query, vars));
    const r2 = await proponer(sql, cambio(), { ...ctxAdmin(e), deps: { ...e.deps, shopifyGql: async () => roto } });
    assert.match(r2.items[0].error, /no pudo buscar los productos por modelo/);
    assert.equal(e.mutaciones.length, 0);
  } finally { await db.close(); }
});

test('si el precio cambió entre la propuesta y el botón no se toca nada de ese SKU', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    const { propuesta_id: id } = await proponer(sql, cambio(), ctxAdmin(e));
    e.detalles[101].variantValue = 70000; e.detalles[101].variantValueWithTaxes = 83300;   // alguien lo cambió en Bsale
    const r = await aplicarPropuesta(sql, id, ADMIN, e.deps);
    assert.equal(r.propuesta.estado, 'fallida');
    assert.match(r.propuesta.items[0].bsale.error, /cambió desde la propuesta/);
    assert.equal(e.mutaciones.length, 0); assert.equal(e.detalles[101].variantValueWithTaxes, 83300);
  } finally { await db.close(); }
});

test('si Shopify rechaza un producto queda «parcial» y se puede reintentar sin repetir lo ya hecho en Bsale', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    const { propuesta_id: id } = await proponer(sql, cambio(), ctxAdmin(e));
    e.fallar.add(e.P(20));
    const r = await aplicarPropuesta(sql, id, ADMIN, e.deps);
    assert.equal(r.propuesta.estado, 'parcial');
    assert.equal(e.detalles[101].variantValueWithTaxes, 74900); assert.equal(e.variantes[e.V(1)].price, '74900'); assert.equal(e.variantes[e.V(2)].price, '65000');
    const listado = r.propuesta.items[0].shopify.find((p) => p.tipo === 'listado de modelo').variantes[0];
    assert.equal(listado.estado, 'error'); assert.match(listado.error, /rechazó/);
    const putsAntes = e.llamadasBsale.filter(([m]) => m === 'PUT').length;
    e.fallar.clear();
    const otra = await aplicarPropuesta(sql, id, ADMIN, e.deps);
    assert.equal(otra.propuesta.estado, 'aplicada');
    assert.equal(e.variantes[e.V(2)].price, '74900');
    assert.equal(e.llamadasBsale.filter(([m]) => m === 'PUT').length, putsAntes, 'Bsale no se vuelve a escribir');
  } finally { await db.close(); }
});

test('una propuesta vence a los 30 minutos y se puede descartar', async () => {
  const { sql, db } = await crearBase(); const e = entorno();
  try {
    const { propuesta_id: vieja } = await proponer(sql, cambio(), ctxAdmin(e));
    await sql.query(`UPDATE asistente_precios_propuestas SET creado_en = now() - interval '31 minutes' WHERE id = $1`, [vieja]);
    const r = await aplicarPropuesta(sql, vieja, ADMIN, e.deps);
    assert.equal(r.codigo, 409); assert.match(r.error, /venció/); assert.equal((await leerPropuesta(sql, vieja)).estado, 'vencida');
    assert.equal(e.mutaciones.length, 0);

    const { propuesta_id: nueva } = await proponer(sql, cambio(), ctxAdmin(e));
    assert.equal((await descartarPropuesta(sql, nueva, USUARIO)).codigo, 403);
    assert.equal((await descartarPropuesta(sql, nueva, ADMIN)).propuesta.estado, 'descartada');
    assert.equal((await aplicarPropuesta(sql, nueva, ADMIN, e.deps)).codigo, 409);
  } finally { await db.close(); }
});

test('en el chat: la herramienta solo la ve un administrador, la respuesta lleva la marca de la propuesta y el botón solo lo acepta un administrador', async () => {
  assert.ok(!herramientasDisponibles(null, USUARIO).some((h) => h.nombre === 'precios_proponer'), 'ni siquiera una persona sin perfil (páginas = null) la recibe');
  assert.ok(!herramientasDisponibles(null).some((h) => h.nombre === 'precios_proponer'));
  assert.ok(herramientasDisponibles(null, ADMIN).some((h) => h.nombre === 'precios_proponer'));

  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  const { sql, db } = await crearBase(); const e = entorno();
  await sql.query(`CREATE TABLE IF NOT EXISTS limites_uso (clave TEXT NOT NULL, ventana BIGINT NOT NULL, cuenta INTEGER NOT NULL DEFAULT 0, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (clave, ventana))`);
  const original = globalThis.fetch; const pedidos = [];
  const sse = (partes) => new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: partes } }] })}\r\n\r\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const respuestas = [[{ functionCall: { name: 'precios_proponer', args: cambio() } }], [{ text: 'Bajaría el cargador a $74.900.' }]];
  globalThis.fetch = async (url, opts) => { pedidos.push(JSON.parse(opts.body)); return sse(respuestas.shift()); };
  const llamar = (sesion, { metodo = 'POST', query = {}, cuerpo = {} } = {}) => new Promise((resolver, rechazar) => {
    const req = { method: metodo, query: { recurso: 'asistente', ...query }, body: cuerpo, headers: {} }; const eventos = []; let json = null; let codigo = 200;
    const res = { headersSent: false, statusCode: 200, setHeader() {}, on() {}, write(s) { this.headersSent = true; for (const l of s.split('\n')) if (l.trim()) eventos.push(JSON.parse(l)); }, end() {}, status(c) { codigo = c; return this; }, json(o) { json = o; return this; } };
    manejarAsistente(req, res, sesion, async () => sql, e.deps).then(() => resolver({ eventos, json, codigo })).catch(rechazar);
  });
  try {
    const r = await llamar(ADMIN, { cuerpo: { mensaje: 'Baja el cargador CARLE65 a 74900' } });
    const texto = r.eventos.filter((x) => x.t === 'texto').map((x) => x.d).join('');
    const id = /\[\[propuesta-precios:([0-9a-f-]{36})\]\]/.exec(texto)?.[1];
    assert.ok(id, 'la respuesta lleva la marca para dibujar la tabla'); assert.match(texto, /74\.900/);
    assert.ok(pedidos[0].tools[0].function_declarations.some((f) => f.name === 'precios_proponer'));
    assert.match(pedidos[0].system_instruction.parts[0].text, /CAMBIOS DE PRECIO/);
    assert.equal((await leerPropuesta(sql, id)).estado, 'pendiente'); assert.equal(e.detalles[101].variantValueWithTaxes, 78900);

    // el botón: solo administradores
    assert.equal((await llamar(USUARIO, { query: { accion: 'aplicar-precios' }, cuerpo: { id } })).codigo, 403);
    assert.equal((await llamar(USUARIO, { metodo: 'GET', query: { accion: 'propuesta', id } })).codigo, 403);
    const ver = await llamar(ADMIN, { metodo: 'GET', query: { accion: 'propuesta', id } });
    assert.equal(ver.json.propuesta.items[0].sku, 'CARLE65');
    const aplicar = await llamar(ADMIN, { query: { accion: 'aplicar-precios' }, cuerpo: { id } });
    assert.equal(aplicar.codigo, 200); assert.equal(aplicar.json.propuesta.estado, 'aplicada'); assert.equal(e.detalles[101].variantValueWithTaxes, 74900);

    // al seguir la conversación, la marca no se le reenvía al modelo
    respuestas.push([{ text: 'Listo.' }]);
    const conv = r.eventos.find((x) => x.t === 'inicio').conversacion_id;
    await llamar(ADMIN, { cuerpo: { mensaje: 'gracias', conversacion_id: conv } });
    assert.ok(!JSON.stringify(pedidos.at(-1).contents).includes('propuesta-precios'));
  } finally { globalThis.fetch = original; await db.close(); }
});
