// /lib/atencion-meson.js
// "Atención en mesón": ficha del equipo del cliente (?recurso=atencion-meson; página public/atencion-meson.html).
//
// De dónde sale cada cosa (solo lectura):
//   · Compatibilidad: las fichas «por modelo» de la tienda (título con el modelo) apuntan al repuesto real con un metacampo
//     (producto_real_bsale manda; si no, sku_base cargadores, sku_base_baterias, sku_base_pantallas).
//   · Precio: el del repuesto real en la tienda. Stock: Bsale en vivo (todas las sucursales); si Bsale no responde, el de la tienda, avisándolo.
//   · Año del equipo: no está en el catálogo. Gemini lo estima una vez por modelo y queda guardado; el vendedor lo puede corregir.
// El cálculo puro (reconocer el modelo, calidades, sugerencias) está en public/atencion-calculo.js.
import ATENCION from '../public/atencion-calculo.js';
import HOJA from '../public/atencion-hoja.js';
import { fundasPara, pulgadasDe, pulgadasDelEquipo } from './atencion-fundas.js';
import { correoEquipo } from './atencion-correo.js';
import { unaVez } from './una-vez.js';
import { esDuenoProyeccion } from './acceso-privado.js';
import { manejarMetas } from './atencion-metas.js';
import { catalogo } from './atencion-catalogo.js';
import { leerEtiqueta } from './atencion-etiqueta.js';
import { datosEmision, buscarCliente, editarCliente, preparar, emitir, emisionActiva, guardarEmisionActiva } from './atencion-emision.js';
import { buscarProductos, productoDeTienda } from './atencion-productos.js';
import { buscarClientes, actualizarCopiaCliente } from './atencion-clientes.js';

const CAMPOS_FICHA = `title onlineStoreUrl
  variants(first: 2) { nodes { sku price } }
  cargador: metafield(namespace: "custom", key: "sku_base") { value }
  bateria: metafield(namespace: "custom", key: "sku_base_baterias") { value }
  pantalla: metafield(namespace: "custom", key: "sku_base_pantallas") { value }
  real: metafield(namespace: "custom", key: "producto_real_bsale") { reference { ... on Product { variants(first: 1) { nodes { sku } } } } }`;
export const Q_FICHAS = `query($q: String!, $after: String) { products(first: 50, after: $after, query: $q) { nodes { ${CAMPOS_FICHA} } pageInfo { hasNextPage endCursor } } }`;
export const Q_REPUESTOS = `query($q: String!) { productVariants(first: 100, query: $q) { nodes { sku price inventoryQuantity product { title status featuredMedia { preview { image { url(transform: { maxWidth: 400 }) } } } } } } }`;
const MAX_PAGINAS = 4;      // 200 fichas: si hay más, la búsqueda es demasiado amplia y se pide afinarla
const MAX_REPUESTOS = 24;
const MAX_MODELOS = 30;

// Fotos reales de los servicios para la vista del cliente y el correo: los mismos recortes sin texto del menú de la tienda (snippet ix-menu-item del tema).
const ARCHIVOS = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/';
const recorte = (archivo, x, y, ancho, alto) => `${ARCHIVOS}${archivo}?crop=region&crop_left=${x}&crop_top=${y}&crop_width=${ancho}&crop_height=${alto}&width=360`;
const FOTO_LIMPIEZA = recorte('SER009_SERVICIOINDEXSTORELIMPIEZAINTERNANOTEBOOKBASICA_1c6c18ba-a342-48a0-91b0-7c796072171f.webp', 0, 276, 621, 465);
const FOTO_LIMPIEZA_MAC = recorte('SER010_SERVICIOINDEXSTORELIMPIEZAINTERNAMACBOOK_578ac047-4317-4952-9de2-863d2574de79.webp', 0, 276, 621, 465);
const FOTO_FORMATEO = recorte('senaletica-v2-limpieza-notebookavanzada.png', 961, 204, 710, 532);

// Servicios que se ofrecen junto a un notebook (precio en vivo de la tienda por código).
const SERVICIOS = [
  { clave: 'limpieza', sku: 'SER009', nombre: 'Limpieza interna estándar', foto: FOTO_LIMPIEZA },
  { clave: 'limpieza-alta', sku: 'SER020', nombre: 'Limpieza avanzada (alta gama)' },
  { clave: 'formateo', sku: 'SER003', nombre: 'Formateo e instalación Windows (sin licencia)', foto: FOTO_FORMATEO },
  { clave: 'instalacion', sku: 'SER006', nombre: 'Instalación de SSD o memoria (sin el repuesto)' },
  { clave: 'bisagra', sku: 'SER038', nombre: 'Reparación de bisagra' },
  { clave: 'respaldo', sku: 'SER028', nombre: 'Respaldo de datos' },
  { clave: 'diagnostico', sku: 'SER008', nombre: 'Diagnóstico notebook y PC' },
];
const SKU_LIMPIEZA_MAC = 'SER010';

const lista = (v) => { if (!v) return []; try { const j = JSON.parse(v); return Array.isArray(j) ? j : [v]; } catch { return [v]; } };
const limpiarSku = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '').toUpperCase();

// Ficha de la tienda -> { categoria, skus, titulo, nombre, url, precioFicha } (null si no es de cargador, batería ni pantalla).
export function leerFicha(n) {
  const titulo = String(n?.title || '');
  let categoria = ATENCION.CATEGORIAS.find((c) => n?.[c]?.value) || null;
  if (!categoria) categoria = /^cargador/i.test(titulo) ? 'cargador' : /^bater[ií]a/i.test(titulo) ? 'bateria' : /^pantalla/i.test(titulo) ? 'pantalla' : null;
  if (!categoria) return null;
  const real = n?.real?.reference?.variants?.nodes?.[0]?.sku;
  const enCampo = lista(n?.[categoria]?.value);
  const propias = (n?.variants?.nodes || []).map((v) => v.sku).filter(Boolean);
  const skus = [...new Set((real ? [real] : enCampo.length ? enCampo : propias).map(limpiarSku).filter(Boolean))].slice(0, 4);
  const precio = Number(n?.variants?.nodes?.[0]?.price);
  return { categoria, skus, titulo, nombre: ATENCION.nombreModelo(titulo), url: n?.onlineStoreUrl || null, precioFicha: Number.isFinite(precio) && precio > 0 ? Math.round(precio) : null };
}

// Qué modelos distintos aparecen y cuál se muestra. Si hay varios y ninguno es exactamente lo escrito, no se muestra ficha: se elige primero
// (mezclar repuestos de modelos parecidos terminaría en una venta equivocada).
export function elegirModelo(fichas, texto) {
  const porClave = new Map();
  for (const f of fichas) if (f.nombre && !ATENCION.esVarios(f.nombre) && !porClave.has(ATENCION.claveModelo(f.nombre))) porClave.set(ATENCION.claveModelo(f.nombre), f.nombre);
  const modelos = [...porClave.values()].sort((a, b) => a.localeCompare(b, 'es', { numeric: true })).slice(0, MAX_MODELOS);
  if (!porClave.size) return { modelos, elegido: fichas.length ? String(texto).trim() : null, fichas };
  const elegido = porClave.size === 1 ? modelos[0] : porClave.get(ATENCION.claveModelo(texto)) || null;
  if (!elegido) return { modelos, elegido: null, fichas: [] };
  if (porClave.size === 1) return { modelos, elegido, fichas }; // todas calzan con lo escrito, incluidas las que nombran varios equipos
  const buscadas = ATENCION.palabras(elegido);
  const clave = ATENCION.claveModelo(elegido);
  return { modelos, elegido, fichas: fichas.filter((f) => (ATENCION.esVarios(f.nombre) ? ATENCION.coincideModelo(f.titulo, buscadas) : ATENCION.claveModelo(f.nombre) === clave)) };
}

async function pedir(gql, query, variables) {
  const r = await gql(query, variables);
  if (r?.errors?.length && !r.data) throw new Error('Shopify no entregó los productos: ' + r.errors.map((e) => e.message).join('; ').slice(0, 160));
  return r.data;
}

async function buscarFichas(gql, buscadas) {
  const q = ['status:active', ...buscadas.map((p) => `title:*${p}*`)].join(' AND ');
  const fichas = []; let after = null, completa = false;
  for (let pag = 0; pag < MAX_PAGINAS && !completa; pag++) {
    const c = (await pedir(gql, Q_FICHAS, { q, after }))?.products;
    for (const n of c?.nodes || []) {
      if (!ATENCION.coincideModelo(n.title, buscadas)) continue;
      const f = leerFicha(n);
      if (f) fichas.push(f);
    }
    completa = !c?.pageInfo?.hasNextPage; after = c?.pageInfo?.endCursor || null;
  }
  return { fichas, incompleta: !completa };
}

// Datos del repuesto real por SKU (solo publicaciones activas; si el SKU está en varias, la de más stock).
async function datosDeSkus(gql, skus) {
  if (!skus.length) return new Map();
  const d = await pedir(gql, Q_REPUESTOS, { q: skus.map((s) => `sku:"${s}"`).join(' OR ') });
  const mapa = new Map();
  for (const v of d?.productVariants?.nodes || []) {
    const sku = limpiarSku(v.sku);
    if (!skus.includes(sku) || v.product?.status !== 'ACTIVE') continue;
    const previo = mapa.get(sku);
    if (!previo || Number(v.inventoryQuantity) > Number(previo.stockTienda)) mapa.set(sku, { nombre: v.product.title, precio: Math.round(Number(v.price)) || null, stockTienda: v.inventoryQuantity ?? null, imagen: v.product.featuredMedia?.preview?.image?.url || null });
  }
  return mapa;
}

// Base de compatibilidad del sitio (lo aprobado en «Modelos compatibles»): suma repuestos aunque no exista la ficha en la tienda.
const COLUMNAS_COMPAT = { cargador: 'sku_cargador', bateria: 'sku_bateria', pantalla: 'sku_pantalla' };
export async function fichasDeCompatibilidad(sql, buscadas) {
  const condiciones = buscadas.map((_, i) => `(marca || ' ' || modelo) ILIKE $${i + 1}`).join(' AND ');
  const { rows } = await sql.query(`SELECT marca, modelo, sku_bateria, sku_pantalla, sku_cargador FROM notebook_compatibilidad WHERE ${condiciones} LIMIT 100`, buscadas.map((p) => `%${p}%`));
  const fichas = [];
  for (const r of rows) {
    const marca = String(r.marca || '').trim(), modelo = String(r.modelo || '').trim();
    const nombre = modelo.toLowerCase().startsWith(marca.toLowerCase()) ? modelo : `${marca} ${modelo}`;
    if (!ATENCION.coincideModelo(nombre, buscadas)) continue;
    for (const [categoria, columna] of Object.entries(COLUMNAS_COMPAT)) {
      const skus = [...new Set(String(r[columna] || '').split(/[,;/\s]+/).map(limpiarSku).filter(Boolean))].slice(0, 4);
      if (skus.length) fichas.push({ categoria, skus, titulo: nombre, nombre, url: null, precioFicha: null });
    }
  }
  return fichas;
}

export async function armarFichaEquipo(texto, { gql, stockDeSku, compatibilidad }) {
  const escrito = String(texto || '').trim().slice(0, 80);
  const buscadas = ATENCION.palabrasDeBusqueda(escrito);
  if (!buscadas.length) return { error: 'Escribe el modelo con su número, por ejemplo «HP 240 G6» o «Inspiron 3511».' };
  const [deTienda, deBase] = await Promise.all([buscarFichas(gql, buscadas), compatibilidad ? compatibilidad(buscadas).catch(() => []) : []]);
  const fichas = [...deTienda.fichas, ...deBase], { incompleta } = deTienda;
  const { modelos, elegido, fichas: delModelo } = elegirModelo(fichas, escrito);
  const base = { consulta: escrito, modelos, modelo: elegido, incompleta, ficha: null, servicios: [], avisos: [] };
  if (!elegido && modelos.length) return base;

  const reglas = ATENCION.reglasCatalogo(elegido || escrito);
  const usables = delModelo.filter((f) => !(reglas.sinPantalla && f.categoria === 'pantalla'));
  const skus = [...new Set(usables.flatMap((f) => f.skus))].slice(0, MAX_REPUESTOS);
  const serviciosSku = SERVICIOS.map((s) => (s.clave === 'limpieza' && ATENCION.palabras(elegido || escrito).includes('macbook') ? { ...s, sku: SKU_LIMPIEZA_MAC, nombre: 'Limpieza MacBook', foto: FOTO_LIMPIEZA_MAC } : s))
    .filter((s) => !(s.clave === 'limpieza-alta' && ATENCION.palabras(elegido || escrito).includes('macbook')));
  const [repuestos, precios, stocks] = await Promise.all([
    datosDeSkus(gql, skus),
    datosDeSkus(gql, serviciosSku.map((s) => s.sku)),
    Promise.all(skus.map((s) => stockDeSku(s).catch(() => null))),
  ]);
  const stockBsale = new Map(skus.map((s, i) => [s, stocks[i]]));

  const ficha = { cargador: [], bateria: [], pantalla: [] };
  const vistos = new Set(); const sinEnlace = [];
  for (const f of usables) {
    if (!f.skus.length) { sinEnlace.push(f.titulo); continue; }
    for (const sku of f.skus) {
      const clave = `${f.categoria}|${sku}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      const r = repuestos.get(sku);
      if (!r) { sinEnlace.push(f.titulo); continue; }
      const deBsale = stockBsale.get(sku);
      const stock = deBsale ?? r.stockTienda;
      const agotadaNoTrabajada = reglas.sinEncargo[f.categoria] && !(Number(stock) > 0);
      if (agotadaNoTrabajada) continue;
      ficha[f.categoria].push({ sku, calidad: ATENCION.calidadDe(sku, r.nombre + ' ' + f.titulo), repuesto: r.nombre, precio: r.precio, stock: stock == null ? null : Number(stock), fuenteStock: deBsale != null ? 'bsale' : stock != null ? 'tienda' : null, precioFicha: f.precioFicha && r.precio && f.precioFicha !== r.precio ? f.precioFicha : null, url: f.url, imagen: r.imagen });
    }
  }
  for (const c of ATENCION.CATEGORIAS) ficha[c].sort((a, b) => ATENCION.ORDEN_CALIDAD[a.calidad] - ATENCION.ORDEN_CALIDAD[b.calidad] || (a.precio || 0) - (b.precio || 0));

  const servicios = serviciosSku.map((s) => ({ clave: s.clave, sku: s.sku, nombre: s.nombre, precio: precios.get(s.sku)?.precio ?? null, imagen: s.foto || null })).filter((s) => s.precio);
  // Fundas de la medida del equipo: es un agregado, así que si falla la consulta la ficha sale igual.
  const pulgadas = pulgadasDelEquipo(ficha.pantalla);
  const fundas = await fundasPara(pulgadas, { gql, stockDeSku }).catch(() => []);
  const avisos = [...reglas.avisos];
  if (sinEnlace.length) avisos.push(`${sinEnlace.length} ficha(s) de este modelo no tienen un repuesto activo enlazado en la tienda: ${[...new Set(sinEnlace)].slice(0, 3).join(' · ')}.`);
  if (skus.some((s) => stockBsale.get(s) == null && repuestos.get(s))) avisos.push('Bsale no entregó el stock de algún producto: se muestra el de la tienda web.');
  return { ...base, modelo: elegido, ficha, servicios, pulgadas, fundas, avisos };
}

// ── Lista de modelos para la previsualización ───────────────────────
// Sale de «Modelos detectados» (modelos_notebook_cache, se renueva a diario) y de lo aprobado en «Modelos compatibles». Cada modelo lleva los SKU de sus
// repuestos, para proponer qué equipos calzan con lo que ya se agregó por características.
const MINUTOS_INDICE = 10;
let indiceGuardado = null;
export const limpiarCacheIndice = () => { indiceGuardado = null; };

export async function modelosDeTienda(sql) {
  const porClave = new Map();
  const sumar = (nombre, skus) => {
    if (!nombre || ATENCION.esVarios(nombre) || !ATENCION.palabrasDeBusqueda(nombre).length) return;
    const clave = ATENCION.claveModelo(nombre);
    if (!porClave.has(clave)) porClave.set(clave, { n: nombre, s: new Set() });
    for (const s of skus) { const sku = limpiarSku(s); if (sku) porClave.get(clave).s.add(sku); }
  };
  const leer = async (consulta) => { try { return (await sql.query(consulta)).rows; } catch { return []; } };
  const [cache, compat] = await Promise.all([
    leer('SELECT datos FROM modelos_notebook_cache WHERE id = 1'),
    leer('SELECT marca, modelo, sku_bateria, sku_pantalla, sku_cargador FROM notebook_compatibilidad'),
  ]);
  for (const categoria of ATENCION.CATEGORIAS) for (const p of cache[0]?.datos?.[categoria] || []) sumar(ATENCION.nombreModelo(p.titulo), [p.skuProductoReal || p.sku]);
  for (const r of compat) {
    const marca = String(r.marca || '').trim(), modelo = String(r.modelo || '').trim();
    sumar(modelo.toLowerCase().startsWith(marca.toLowerCase()) ? modelo : `${marca} ${modelo}`, Object.values(COLUMNAS_COMPAT).flatMap((c) => String(r[c] || '').split(/[,;/\s]+/)));
  }
  return [...porClave.values()].map((m) => ({ n: m.n, s: [...m.s] }));
}

async function indice(sql, gql, ahora = Date.now()) {
  if (indiceGuardado && ahora - indiceGuardado.ts < MINUTOS_INDICE * 60000) return indiceGuardado.datos;
  const [modelos, precios] = await Promise.all([modelosDeTienda(sql), datosDeSkus(gql, SERVICIOS.map((s) => s.sku))]);
  const datos = { modelos, servicios: SERVICIOS.map((s) => ({ ...s, imagen: s.foto || null, precio: precios.get(s.sku)?.precio ?? null })).filter((s) => s.precio) };
  if (modelos.length) indiceGuardado = { ts: ahora, datos };
  return datos;
}

// ── Año del equipo ──────────────────────────────────────────────────
export async function asegurarTablaAnios(sql) { return unaVez('asegurarTablaEquipoAnio', async () => {
  await sql`CREATE TABLE IF NOT EXISTS equipo_anio (
    modelo_clave TEXT PRIMARY KEY, modelo TEXT NOT NULL, anio INT, origen TEXT NOT NULL,
    actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
}); }

const anioValido = (a, hoy) => Number.isInteger(a) && a >= 2005 && a <= hoy.getFullYear();
const SISTEMA_ANIO = 'Eres un catálogo de notebooks. Te dan un modelo y respondes SOLO un JSON {"anio": N} con el año en que salió a la venta, o {"anio": null} si no lo sabes con seguridad. Sin texto adicional.';

export async function leerAnioModelo(sql, modelo) {
  await asegurarTablaAnios(sql);
  const { rows } = await sql`SELECT anio, origen FROM equipo_anio WHERE modelo_clave = ${ATENCION.claveModelo(modelo)};`;
  return rows[0] || null;
}

async function estimarAnio(sql, modelo, generar, hoy) {
  const guardado = await leerAnioModelo(sql, modelo);
  if (guardado) return guardado;
  const texto = await generar(SISTEMA_ANIO, `Modelo: ${modelo}`);
  const m = /"anio"\s*:\s*(\d{4}|null)/.exec(String(texto));
  if (!m) return { anio: null, origen: null };
  const anio = m[1] === 'null' ? null : Number(m[1]);
  const valor = anio !== null && anioValido(anio, hoy) ? anio : null;
  await sql`INSERT INTO equipo_anio (modelo_clave, modelo, anio, origen) VALUES (${ATENCION.claveModelo(modelo)}, ${modelo}, ${valor}, 'ia') ON CONFLICT (modelo_clave) DO NOTHING;`;
  return { anio: valor, origen: 'ia' };
}

async function guardarAnio(sql, modelo, anio, sesion, hoy) {
  if (!anioValido(anio, hoy)) return null;
  await asegurarTablaAnios(sql);
  const quien = String(sesion.nombre || sesion.email || sesion.uid);
  await sql`INSERT INTO equipo_anio (modelo_clave, modelo, anio, origen, actualizado_por) VALUES (${ATENCION.claveModelo(modelo)}, ${modelo}, ${anio}, 'manual', ${quien})
    ON CONFLICT (modelo_clave) DO UPDATE SET anio = ${anio}, origen = 'manual', actualizado_por = ${quien}, actualizado_en = now();`;
  return { anio, origen: 'manual' };
}

const ACCIONES_METAS = ['metas', 'venta', 'sin-compra', 'confirmar', 'revisar', 'borrar', 'config'];
const ACCIONES_EMISION = ['emision-datos', 'emision-cliente', 'emision-cliente-editar', 'emision-preparar', 'emitir', 'emision-config'];

async function manejarEmision(accion, req, res, sesion, deps) {
  const b = req.body || {};
  const responder = (r) => res.status(r.error ? 400 : 200).json(r);
  if (accion === 'emision-config') {
    const sql = await deps.getSql();
    if (req.method === 'POST') await guardarEmisionActiva(sql, b.activo === true, String(sesion.nombre || sesion.email || sesion.uid));
    return res.status(200).json({ activo: await emisionActiva(sql) });
  }
  if (!deps.bsale) return res.status(400).json({ error: 'Bsale no está configurado en el servidor.' });
  if (req.method === 'GET' && accion === 'emision-datos') return responder(await datosEmision(await deps.getSql(), deps.bsale, sesion));
  if (req.method === 'GET' && accion === 'emision-cliente') return responder(await buscarCliente(deps.bsale, String(req.query.rut || ''), req.query.id));
  if (req.method === 'POST' && accion === 'emision-cliente-editar') {
    const r = await editarCliente(deps.bsale, b);
    if (r.cambios?.length) {
      console.log('[atencion-meson] cliente corregido en Bsale', Number(b.id), r.cambios.join(','), 'por', sesion.uid);
      await actualizarCopiaCliente(await deps.getSql(), Number(b.id), r.cliente);
    }
    return responder(r);
  }
  if (req.method === 'POST' && accion === 'emision-preparar') return responder(await preparar(deps.bsale, await deps.emisionContexto(), b.lineas));
  if (req.method === 'POST' && accion === 'emitir') return responder(await emitir({ sql: await deps.getSql(), bsale: deps.bsale, contexto: await deps.emisionContexto(), sesion, b }));
  return res.status(400).json({ error: 'Acción no válida.' });
}

// ── Correo al cliente con lo compatible con su equipo ───────────────
// Un solo destinatario por envío. La dirección no se guarda ni se suma a ninguna lista.
const CORREO_VALIDO = /^[^\s@,;:<>"'()]+@[^\s@,;:<>"'()]+\.[^\s@,;:<>"'()]{2,}$/;

async function enviarEquipo(req, res, deps) {
  const email = String(req.body?.email || '').trim();
  if (email.length > 120 || !CORREO_VALIDO.test(email)) return res.status(400).json({ error: 'Revisa el correo: no parece válido.' });
  const modelo = String(req.body?.modelo || '').trim().slice(0, 80);
  if (!ATENCION.palabrasDeBusqueda(modelo).length) return res.status(400).json({ error: 'Falta el modelo.' });
  // La ficha se vuelve a armar aquí: precios y stock del momento, y nada de texto escrito en el navegador.
  const equipo = await armarFichaEquipo(modelo, { gql: await deps.gql(), stockDeSku: deps.stockDeSku, compatibilidad: async (buscadas) => fichasDeCompatibilidad(await deps.getSql(), buscadas) });
  if (!equipo.modelo || !equipo.ficha) return res.status(400).json({ error: 'No se reconoció el equipo. Vuelve a buscarlo.' });
  const elegidos = (Array.isArray(req.body?.elegidos) ? req.body.elegidos : []).slice(0, 30).map((id) => ({ id: String(id) }));
  const hoja = HOJA.armar(equipo, elegidos);
  if (!hoja.secciones.length) return res.status(400).json({ error: 'No hay nada en stock para ese modelo: no se envió.' });
  const fecha = new Date().toLocaleDateString('es-CL', { timeZone: 'America/Santiago' });
  const r = await deps.enviarCorreo({ para: email, ...correoEquipo({ hoja, fecha }), nombreRemitente: 'IndexStore' });
  if (!r?.enviado) {
    console.error('[atencion-meson] correo no enviado:', String(r?.motivo || '').split(email).join('«correo»'));
    return res.status(200).json({ error: 'No se pudo enviar el correo. Intenta de nuevo o imprime la hoja.' });
  }
  return res.status(200).json({ enviado: true });
}

// deps: { getSql, gql (función async que entrega el ayudante de Shopify), stockDeSku, generar (sistema, texto) => respuesta de Gemini, bsaleGet,
//   bsale (ruta, init) => Response para emitir (null sin token), emisionContexto() => { officeId, listaId, officeNombre },
//   leerImagen({ sistema, herramienta, mediaType, datos }) => lectura de una foto con Gemini, enviarCorreo (lib/mailer.js) }
export async function manejarAtencionMeson(req, res, sesion, deps) {
  res.setHeader('Cache-Control', 'no-store');
  // Módulo privado del dueño mientras se prueba (lib/acceso-privado.js); la página y el enlace del menú aplican la misma regla.
  if (!esDuenoProyeccion(sesion?.email)) return res.status(403).json({ error: 'Esta página es privada' });
  const accion = String(req.query.accion || '');
  try {
    if (ACCIONES_METAS.includes(accion)) return await manejarMetas(req, res, sesion, { sql: await deps.getSql(), bsaleGet: deps.bsaleGet });
    if (ACCIONES_EMISION.includes(accion)) return await manejarEmision(accion, req, res, sesion, deps);
    if (req.method === 'GET' && accion === 'catalogo') {
      const r = await catalogo(String(req.query.tipo || ''), await deps.gql());
      return r ? res.status(200).json(r) : res.status(400).json({ error: 'Tipo de repuesto no válido.' });
    }
    if (req.method === 'GET' && accion === 'fundas') {
      // Sin modelo escrito: la medida sale del título de la pantalla que el cliente eligió.
      const pulgadas = pulgadasDe(String(req.query.pantalla || '').slice(0, 200));
      return res.status(200).json({ pulgadas, fundas: await fundasPara(pulgadas, { gql: await deps.gql(), stockDeSku: deps.stockDeSku }) });
    }
    if (req.method === 'POST' && accion === 'etiqueta') return res.status(200).json(await leerEtiqueta(req.body?.imagen, deps.leerImagen));
    if (req.method === 'POST' && accion === 'correo-equipo') return await enviarEquipo(req, res, deps);
    if (req.method === 'GET' && accion === 'modelos') return res.status(200).json(await indice(await deps.getSql(), await deps.gql()));
    // Cualquier producto de la tienda (o de Bsale por código) y los clientes que ya existen: para armar la venta completa desde aquí.
    if (req.method === 'GET' && accion === 'producto') return res.status(200).json(await buscarProductos(req.query.q, { gql: await deps.gql(), bsale: deps.bsale, contexto: deps.emisionContexto }));
    if (req.method === 'GET' && accion === 'de-tienda') return res.status(200).json(await productoDeTienda(req.query, { gql: await deps.gql(), bsale: deps.bsale, contexto: deps.emisionContexto }));
    if (req.method === 'GET' && accion === 'clientes') return res.status(200).json(await buscarClientes(await deps.getSql(), req.query.q));
    if (req.method === 'GET' && accion === 'buscar') {
      const r = await armarFichaEquipo(req.query.q, { gql: await deps.gql(), stockDeSku: deps.stockDeSku, compatibilidad: async (buscadas) => fichasDeCompatibilidad(await deps.getSql(), buscadas) });
      if (r.modelo && r.ficha) {
        try { r.anio = await leerAnioModelo(await deps.getSql(), r.modelo); } catch { r.anio = null; }
      }
      return res.status(200).json(r);
    }
    if (req.method === 'POST' && (accion === 'anio' || accion === 'anio-guardar')) {
      const modelo = String(req.body?.modelo || '').trim().slice(0, 80);
      if (!ATENCION.palabrasDeBusqueda(modelo).length) return res.status(400).json({ error: 'Falta el modelo.' });
      const sql = await deps.getSql(), hoy = new Date();
      if (accion === 'anio') return res.status(200).json(await estimarAnio(sql, modelo, deps.generar, hoy));
      const r = await guardarAnio(sql, modelo, Number(req.body?.anio), sesion, hoy);
      return r ? res.status(200).json(r) : res.status(400).json({ error: 'Año no válido.' });
    }
    return res.status(400).json({ error: 'Acción no válida.' });
  } catch (err) {
    console.error('[atencion-meson]', err);
    return res.status(200).json({ error: 'No se pudo completar la consulta. Intenta de nuevo.' });
  }
}
