// /lib/atencion-emision.js
// Boleta, factura o cotización de Bsale desde "Atención en mesón" (acciones `emision-*` y `emitir` de ?recurso=atencion-meson).
// Reglas:
//   · Boleta y factura solo si el interruptor de Configurar está encendido (arranca apagado): quedan declaradas al SII y solo se anulan con nota de crédito.
//     Se emiten con despacho (rebajan stock). La cotización no se declara ni rebaja stock.
//   · Nada se emite sin la confirmación explícita de la persona. Cada intento lleva una clave que viaja a Bsale como `salesId` (Bsale devuelve el
//     documento ya creado en vez de crear otro), así que repetir tras un corte no duplica.
//   · Un cliente que ya existe en Bsale no se modifica.
// Bsale llega inyectado: `bsale(ruta, init)` devuelve una Response; se prueba sin red.
import { rutValido, rutConGuion } from './bsale-emision.js';
import { esRutGenerico, idCliente, clientesPorRut, clienteDeId, clientePorId } from './bsale-clientes.js';
import { asegurarTablasMetas, registrarDocumentoEmitido } from './atencion-metas.js';
import { unaVez } from './una-vez.js';
import { COMUNAS_CHILE } from './comunas-chile.js';

export const TIPOS = { boleta: { nombre: 'Boleta', codigoSii: 39, sii: true }, factura: { nombre: 'Factura', codigoSii: 33, sii: true }, cotizacion: { nombre: 'Cotización', codigoSii: null, sii: false } };
const DIAS_COTIZACION = 7;
const IVA = 0.19;
// Las únicas formas de pago que se ofrecen en el mesón, en este orden (pedido del dueño). El nombre viene de Bsale: se compara sin tildes ni signos.
const FORMAS_PAGO = [
  ['Efectivo', /^EFECTIVO$/],
  ['Tarjeta débito', /^TARJETA (DE )?DEBITO$/],
  ['Tarjeta crédito', /^TARJETA (DE )?CREDITO$/],
  ['Abono de cliente ML', /^ABONO (DE )?CLIENTE ML$/],
  ['Link de pago TUU', /^((LINK (DE )?PAGO|PAGO LINK)( TUU)?|TUU LINK( (DE )?PAGO)?|(LINK|PAGO) TUU)$/],
  ['Mercado Libre', /^MERCADO ?LIBRE$/],
  ['Shopify', /^SHOPIFY$/],
  ['Transferencia bancaria', /^TRANSFERENCIA( BANCARIA)?$/],
];
// Devuelve { medios, faltan }: las de la lista que están activas en Bsale y los nombres de las que no aparecieron.
export function formasDePago(items) {
  const activos = (items || []).filter((m) => Number(m.state || 0) === 0 && !Number(m.isCreditNote || 0));
  const limpio = (m) => normal(m.name).replace(/[^A-Z0-9]+/g, ' ').trim();
  const hallados = FORMAS_PAGO.map(([nombre, patron]) => ({ nombre, medio: activos.find((m) => patron.test(limpio(m))) }));
  return { medios: hallados.filter((h) => h.medio).map((h) => ({ id: h.medio.id, nombre: h.nombre })), faltan: hallados.filter((h) => !h.medio).map((h) => h.nombre) };
}

const txt = (v, max) => String(v ?? '').trim().slice(0, max);
const limpiarSku = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '').toUpperCase().slice(0, 40);
const entero = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const normal = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
const diaChile = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
const neto = (precio) => Math.round((precio / (1 + IVA)) * 100) / 100;
// [comuna, ciudad que se propone] para el formulario del cliente.
const COMUNAS = COMUNAS_CHILE.regiones.flatMap((r) => r.comunas.map((c) => [c, r.codigo === 'RM' ? 'Santiago' : c])).sort((a, b) => a[0].localeCompare(b[0], 'es'));

async function leer(bsale, ruta) {
  const r = await bsale(ruta);
  if (!r.ok) throw new Error('Bsale respondió ' + r.status);
  return r.json();
}

export async function asegurarTablaEmisiones(sql) { return unaVez('asegurarTablaMesonEmisiones', async () => {
  await sql`CREATE TABLE IF NOT EXISTS meson_emisiones (
    clave TEXT PRIMARY KEY, tipo TEXT NOT NULL, estado TEXT NOT NULL, total INT NOT NULL, cuerpo JSONB NOT NULL, datos JSONB NOT NULL,
    bsale_id TEXT, numero TEXT, url TEXT, error TEXT, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
}); }

export async function emisionActiva(sql) {
  await asegurarTablasMetas(sql);
  const { rows } = await sql`SELECT valor FROM meson_config WHERE clave = 'emision';`;
  return rows[0]?.valor?.activo === true;
}
export async function guardarEmisionActiva(sql, activo, autor) {
  await asegurarTablasMetas(sql);
  const valor = JSON.stringify({ activo: activo === true, por: autor, en: new Date().toISOString() });
  await sql`INSERT INTO meson_config (clave, valor) VALUES ('emision', ${valor}::jsonb) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor;`;
}

// Medios de pago y vendedores activos de Bsale, para el formulario.
export async function datosEmision(sql, bsale, sesion) {
  const activo = await emisionActiva(sql);
  const [medios, usuarios] = await Promise.all([leer(bsale, '/payment_types.json?limit=50'), leer(bsale, '/users.json?limit=50')]);
  const vendedores = (usuarios.items || []).filter((u) => Number(u.state || 0) === 0)
    .map((u) => ({ id: u.id, nombre: txt([u.firstName, u.lastName].filter(Boolean).join(' '), 80) })).filter((u) => u.nombre);
  const yo = normal(sesion?.nombre);
  // Intentos de las últimas 24 horas sin respuesta clara: se avisan para no emitir otra vez lo mismo (p. ej. después de recargar la página).
  await asegurarTablaEmisiones(sql);
  const { rows } = await sql`SELECT tipo, total, creado_en FROM meson_emisiones WHERE estado IN ('incierto', 'procesando') AND tipo <> 'cotizacion'
    AND creado_en > now() - interval '24 hours' ORDER BY creado_en DESC LIMIT 3;`;
  return {
    activo,
    pendientes: rows.map((f) => ({ tipo: f.tipo, total: f.total, hora: new Date(f.creado_en).toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit' }) })),
    ...(({ medios: lista, faltan }) => ({ medios: lista, mediosFaltan: faltan }))(formasDePago(medios.items)),
    vendedores,
    comunas: COMUNAS,
    vendedorId: (yo && vendedores.find((v) => normal(v.nombre) === yo || normal(v.nombre).split(' ')[0] === yo.split(' ')[0])?.id) || null,
  };
}

const fichaCliente = (c) => ({
  nombre: txt(c.company || [c.firstName, c.lastName].filter((x) => x && x !== '.').join(' '), 120), razonSocial: txt(c.company, 120), giro: txt(c.activity, 120),
  direccion: txt(c.address, 150), comuna: txt(c.municipality, 60), ciudad: txt(c.city, 60), email: txt(c.email, 120), telefono: txt(c.phone, 30),
  nombres: txt(c.firstName, 60), apellidos: c.lastName === '.' ? '' : txt(c.lastName, 60),
});

// Datos que se pueden corregir desde el mesón: [en el ERP, en Bsale, largo, cómo se llama].
const EDITABLES = [['nombres', 'firstName', 60, 'nombres'], ['apellidos', 'lastName', 60, 'apellidos'], ['razonSocial', 'company', 120, 'razón social'], ['giro', 'activity', 120, 'giro'],
  ['direccion', 'address', 150, 'dirección'], ['comuna', 'municipality', 60, 'comuna'], ['ciudad', 'city', 60, 'ciudad'], ['email', 'email', 120, 'correo'], ['telefono', 'phone', 30, 'teléfono']];
// Bsale no documenta qué pasa con lo que no se envía al modificar: se reenvía lo que el cliente ya tenía.
const CONSERVAR = ['firstName', 'lastName', 'company', 'activity', 'address', 'municipality', 'city', 'email', 'phone', 'note', 'facebook', 'twitter', 'hasCredit', 'maxCredit', 'accumulatePoints'];

// Corrige la ficha del cliente elegido en Bsale. El RUT no se cambia. -> { ok, cliente, cambios, aviso? } | { error }
export async function editarCliente(bsale, b) {
  const id = idCliente(b?.id);
  if (!id || !rutValido(b?.rut)) return { error: 'Falta elegir al cliente.' };
  const antes = await clientePorId(bsale, id, b.rut);
  if (!antes) return { error: 'El cliente elegido cambió en Bsale: búscalo de nuevo.' };
  const ficha = fichaCliente(antes), cambios = [];
  for (const [k, campo, largo, etiqueta] of EDITABLES) {
    if (typeof b.datos?.[k] !== 'string') continue;
    const valor = k === 'email' ? txt(b.datos[k], largo).toLowerCase() : txt(b.datos[k], largo);
    if (k === 'email' ? valor === ficha[k].toLowerCase() : valor === ficha[k]) continue;
    if (k === 'email' && valor && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor)) return { error: 'El correo del cliente no es válido.' };
    if (!valor && (k === 'razonSocial' || (k === 'nombres' && !ficha.razonSocial))) return { error: `El campo ${etiqueta} no puede quedar vacío.` };
    cambios.push({ k, campo, valor, etiqueta });
  }
  if (!cambios.length) return { ok: true, cliente: ficha, cambios: [] };

  const cuerpo = { id };
  for (const k of CONSERVAR) if (antes[k] != null && antes[k] !== '') cuerpo[k] = antes[k];
  for (const c of cambios) cuerpo[c.campo] = c.campo === 'lastName' && !c.valor ? '.' : c.valor;
  let r;
  try { r = await bsale(`/clients/${id}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }); }
  catch { return { error: 'Bsale no respondió: no sabemos si el cambio quedó guardado. Vuelve a buscar al cliente y revisa.' }; }
  if (!r.ok) return { error: `Bsale no aceptó el cambio (HTTP ${r.status}).` };
  // Se relee para mostrar lo que Bsale realmente guardó.
  const despues = await clienteDeId(bsale, id).catch(() => null);
  if (!despues) return { error: 'El cambio se envió, pero no se pudo releer la ficha. Vuelve a buscar al cliente y revisa.' };
  const nueva = fichaCliente(despues);
  const sinGuardar = cambios.filter((c) => nueva[c.k].toLowerCase() !== c.valor.toLowerCase()).map((c) => c.etiqueta);
  return { ok: true, cliente: nueva, cambios: cambios.map((c) => c.k), ...(sinGuardar.length ? { aviso: `Bsale no guardó: ${sinGuardar.join(', ')}. Corrígelo en Bsale.` } : {}) };
}

export async function buscarCliente(bsale, rut, id) {
  if (idCliente(id)) {
    const c = await clienteDeId(bsale, id);
    const suyo = rutValido(c?.code) ? c.code : rut;
    if (!c || !rutValido(suyo)) return { error: 'Ese cliente ya no está disponible en Bsale. Búscalo de nuevo.' };
    return { rut: rutConGuion(suyo), existe: true, id: c.id, cliente: fichaCliente(c) };
  }
  if (!rutValido(rut)) return { error: 'El RUT no es válido.' };
  const lista = await clientesPorRut(bsale, rut), generico = esRutGenerico(rut);
  if (generico || lista.length > 1) {
    return { rut: rutConGuion(rut), existe: false, generico, varios: lista.map((c) => ({ id: c.id, nombre: fichaCliente(c).nombre || `Cliente ${c.id}`, email: fichaCliente(c).email })) };
  }
  const c = lista[0];
  return { rut: rutConGuion(rut), existe: !!c, id: c?.id || null, cliente: c ? fichaCliente(c) : null };
}

// Une las líneas repetidas y descarta lo que no tenga código, cantidad o precio válidos.
export function limpiarLineas(lista) {
  if (!Array.isArray(lista) || !lista.length) return { error: 'No hay productos en la atención.' };
  if (lista.length > 20) return { error: 'Máximo 20 productos por documento.' };
  const lineas = [];
  for (const l of lista) {
    const sku = limpiarSku(l?.sku), cantidad = entero(Number(l?.cantidad ?? 1), 1, 50), precio = entero(Math.round(Number(l?.precio)), 1, 100000000);
    const nombre = txt(l?.nombre, 80) || sku;
    if (!sku) return { error: `«${nombre}» no tiene código.` };
    if (!cantidad) return { error: `«${nombre}»: la cantidad debe estar entre 1 y 50.` };
    if (!precio) return { error: `«${nombre}»: falta el precio.` };
    if (lineas.some((x) => x.sku === sku)) return { error: `El código ${sku} está repetido.` };
    lineas.push({ sku, nombre, tipo: ['cargador', 'bateria', 'pantalla', 'servicio', 'funda', 'producto'].includes(l?.tipo) ? l.tipo : null, cantidad, precio });
  }
  return { lineas };
}

async function varianteDeSku(bsale, sku) {
  const r = await leer(bsale, `/variants.json?code=${encodeURIComponent(sku)}&limit=10`);
  const iguales = (r.items || []).filter((v) => limpiarSku(v.code) === sku);
  return (iguales.find((v) => Number(v.state || 0) === 0) || iguales[0])?.id || null;
}

// Antes de emitir: que cada código exista en Bsale, su precio de lista y el stock de la sucursal.
export async function preparar(bsale, contexto, lista) {
  const l = limpiarLineas((lista || []).map((x) => ({ ...x, precio: Number(x?.precio) > 0 ? x.precio : 1 })));
  if (l.error) return l;
  const lineas = await Promise.all(l.lineas.map(async (x, n) => {
    const carro = Math.round(Number(lista[n].precio)) || null;
    const variante = await varianteDeSku(bsale, x.sku);
    let precioLista = null, stock = null;
    if (variante && contexto.listaId) {
      try {
        const d = (await leer(bsale, `/price_lists/${contexto.listaId}/details.json?variantid=${variante}&limit=1`)).items?.[0];
        if (d && String(d.variant?.id) === String(variante)) precioLista = Math.round(Number(d.variantValueWithTaxes)) || null;
      } catch { /* sin precio de lista se usa el del carro */ }
    }
    if (variante && x.tipo !== 'servicio' && contexto.officeId) {
      try {
        const filas = ((await leer(bsale, `/stocks.json?variantid=${variante}&officeid=${contexto.officeId}&limit=5`)).items || []).filter((s) => String(s.variant?.id) === String(variante));
        stock = filas.reduce((a, s) => a + Number(s.quantityAvailable ?? s.quantity ?? 0), 0);
      } catch { /* sin dato de stock */ }
    }
    return { sku: x.sku, nombre: x.nombre, tipo: x.tipo, cantidad: x.cantidad, enBsale: !!variante, precioLista, precioCarro: carro, precio: precioLista || carro, stock };
  }));
  return { lineas, sucursal: contexto.officeNombre || null };
}

// Valida el cliente según el documento. Devuelve { cliente: null | {...} } o { error }.
export function limpiarCliente(tipo, c, existente) {
  const rut = txt(c?.rut, 20), email = txt(c?.email, 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'El correo del cliente no es válido.' };
  if (!rut) {
    if (tipo === 'factura') return { error: 'La factura necesita el RUT y los datos de la empresa.' };
    return { cliente: null };
  }
  if (!rutValido(rut)) return { error: 'El RUT no es válido.' };
  const empresa = tipo === 'factura' || c.empresa === true;
  const datos = existente || { empresa, apellido: txt(c.apellido, 60), razonSocial: txt(c.razonSocial || (tipo === 'factura' ? c.nombre : ''), 120), nombre: txt(c.nombre || c.razonSocial, 120), giro: txt(c.giro, 120), direccion: txt(c.direccion, 150), comuna: txt(c.comuna, 60), ciudad: txt(c.ciudad, 60), email, telefono: txt(c.telefono, 30) };
  if (tipo === 'factura') {
    const faltan = [['razonSocial', 'razón social'], ['giro', 'giro'], ['direccion', 'dirección'], ['comuna', 'comuna'], ['ciudad', 'ciudad']].filter(([k]) => !datos[k]).map(([, n]) => n);
    if (faltan.length) return { error: existente ? `En Bsale a este cliente le falta: ${faltan.join(', ')}. Complétalo con «Editar datos» y vuelve a intentar.` : `Para la factura falta: ${faltan.join(', ')}.` };
  } else if (!existente && empresa && datos.razonSocial.length < 2) return { error: 'Escribe la razón social.' };
  else if (!existente && datos.nombre.length < 2) return { error: 'Escribe el nombre del cliente.' };
  return { cliente: { rut: rutConGuion(rut), ...datos, email: existente ? existente.email : email } };
}

function cuerpoCliente(tipo, cliente, id) {
  if (id) return { clientId: id };
  if (!cliente) return {};
  const [primero, ...resto] = String(cliente.nombre || cliente.razonSocial).split(/\s+/);
  // Con apellido escrito aparte se respeta; si no, se reparte el nombre completo.
  const persona = cliente.apellido ? { firstName: String(cliente.nombre).slice(0, 60), lastName: cliente.apellido } : { firstName: primero.slice(0, 60), lastName: resto.join(' ').slice(0, 60) || '.' };
  const base = tipo === 'factura' ? { company: cliente.razonSocial, activity: cliente.giro } : persona;
  const extra = { address: cliente.direccion, municipality: cliente.comuna, city: cliente.ciudad, email: cliente.email, phone: cliente.telefono, ...(tipo !== 'factura' && (cliente.empresa || cliente.giro) ? { company: cliente.razonSocial, activity: cliente.giro } : {}) };
  return { client: { code: cliente.rut, ...base, ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)) } };
}

export const totalDe = (lineas) => lineas.reduce((a, l) => a + l.precio * l.cantidad, 0);

// Arma el cuerpo del POST a /documents.json (lee de Bsale tipo de documento, variantes y cliente). Devuelve { cuerpo, total, lineas } o { error }.
export async function armarCuerpo(bsale, contexto, b, clave, ahora = Date.now()) {
  const tipo = String(b?.tipo || '');
  const meta = TIPOS[tipo];
  if (!meta) return { error: 'Elige boleta, factura o cotización.' };
  const l = limpiarLineas(b.lineas);
  if (l.error) return l;
  const total = totalDe(l.lineas);

  let pagos = [];
  if (meta.sii) {
    pagos = (Array.isArray(b.pagos) ? b.pagos : []).map((p) => ({ medioId: entero(Number(p?.medioId), 1, 1000000000), monto: entero(Number(p?.monto), 1, 1000000000) }));
    if (!pagos.length || pagos.length > 4 || pagos.some((p) => !p.medioId || !p.monto)) return { error: 'Indica cómo paga el cliente.' };
    if (pagos.reduce((a, p) => a + p.monto, 0) !== total) return { error: `Los pagos deben sumar el total (${total}).` };
  }

  const tipos = (await leer(bsale, '/document_types.json?limit=50')).items || [];
  const candidatos = tipos.filter((t) => (meta.codigoSii ? Number(t.codeSii) === meta.codigoSii : /COTIZ/.test(normal(t.name))));
  const tipoBsale = candidatos.find((t) => Number(t.state || 0) === 0) || candidatos[0];
  if (!tipoBsale) return { error: `No encuentro el tipo de documento «${meta.nombre}» en Bsale.` };
  if (!contexto.officeId) return { error: 'No encuentro la sucursal en Bsale.' };

  let existente = null;
  if (txt(b.cliente?.rut)) {
    if (!rutValido(b.cliente.rut)) return { error: 'El RUT no es válido.' };
    if (idCliente(b.cliente.id)) {
      existente = await clientePorId(bsale, idCliente(b.cliente.id), b.cliente.rut);
      if (!existente) return { error: 'El cliente elegido cambió en Bsale: búscalo de nuevo.' };
    } else {
      const lista = await clientesPorRut(bsale, b.cliente.rut);
      if (esRutGenerico(b.cliente.rut)) return { error: 'Ese RUT es genérico y lo comparten varios clientes: elige al cliente por su nombre o correo, o marca «No entrega sus datos».' };
      if (lista.length > 1) return { error: 'Hay varios clientes en Bsale con ese RUT: elige uno de la lista.' };
      existente = lista[0] || null;
    }
  }
  const c = limpiarCliente(tipo, b.cliente, existente ? fichaCliente(existente) : null);
  if (c.error) return c;

  const variantes = await Promise.all(l.lineas.map((x) => varianteDeSku(bsale, x.sku)));
  const sin = l.lineas.filter((_, n) => !variantes[n]).map((x) => x.sku);
  if (sin.length) return { error: `No encuentro en Bsale el código ${sin.join(', ')}. Emite este documento en Bsale.` };

  const dia = Date.parse(diaChile(ahora)) / 1000;
  const vendedorId = entero(Number(b.vendedorId), 1, 1000000000);
  const cuerpo = {
    documentTypeId: tipoBsale.id, officeId: contexto.officeId, ...(contexto.listaId ? { priceListId: contexto.listaId } : {}),
    emissionDate: dia, expirationDate: meta.sii ? dia : dia + DIAS_COTIZACION * 86400,
    declareSii: meta.sii ? 1 : 0, ...(meta.sii ? { dispatch: 1 } : {}), sendEmail: c.cliente?.email ? 1 : 0,
    ...(vendedorId ? { sellerId: vendedorId } : {}), salesId: `meson-${tipo}-${clave}`,
    ...cuerpoCliente(tipo, c.cliente, existente?.id),
    details: l.lineas.map((x, n) => ({ variantId: variantes[n], quantity: x.cantidad, netUnitValue: neto(x.precio), taxId: '[1]' })),
    ...(meta.sii ? { payments: pagos.map((p) => ({ paymentTypeId: p.medioId, amount: p.monto, recordDate: dia })) } : {}),
  };
  return { tipo, cuerpo, total, lineas: l.lineas };
}

async function publicar(bsale, cuerpo) {
  let r, texto = '', d = null;
  try {
    r = await bsale('/documents.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    texto = await r.text();
    try { d = JSON.parse(texto); } catch { d = null; }
  } catch (e) { return { incierto: true, error: String(e.message || e) }; }
  if (r.ok && d?.id) return { doc: d };
  // Un 4xx es un rechazo explícito: no se creó nada. Cualquier otra cosa (corte, 5xx, respuesta rara) deja la duda.
  const rechazado = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429;
  return { [rechazado ? 'rechazado' : 'incierto']: true, error: `HTTP ${r.status}: ${texto.slice(0, 300)}` };
}

const respuesta = (tipo, fila, extra = {}) => ({ ok: true, tipo, numero: fila.numero, total: fila.total, url: fila.url || null, ...extra });

export async function emitir({ sql, bsale, contexto, sesion, b, ahora = Date.now() }) {
  const clave = String(b?.clave || '');
  if (!/^[a-z0-9-]{8,60}$/i.test(clave)) return { error: 'Falta la clave del documento. Vuelve a abrir el formulario.' };
  if (b.confirmar !== 'EMITIR') return { error: 'Falta confirmar la emisión.' };
  await asegurarTablaEmisiones(sql);
  const autor = String(sesion.nombre || sesion.email || sesion.uid);

  const { rows: previas } = await sql`SELECT * FROM meson_emisiones WHERE clave = ${clave};`;
  let previa = previas[0] || null;
  if (previa?.estado === 'emitido') return respuesta(previa.tipo, previa, { repetido: true });
  if (previa?.estado === 'procesando' && ahora - new Date(previa.actualizado_en).getTime() < 60000) return { error: 'Ese documento se está emitiendo. Espera unos segundos y reintenta.', incierto: true };
  if (previa?.estado === 'rechazado') { await sql`DELETE FROM meson_emisiones WHERE clave = ${clave};`; previa = null; }

  let armado, datos;
  if (previa) { // quedó en duda: se reenvía EXACTAMENTE lo mismo, y Bsale lo reconoce por salesId
    armado = { tipo: previa.tipo, cuerpo: previa.cuerpo, total: previa.total };
    datos = previa.datos;
  } else {
    try { armado = await armarCuerpo(bsale, contexto, b, clave, ahora); } catch (e) {
      console.error('[atencion-emision] antes de emitir', e.message);
      return { error: 'No se pudo consultar Bsale. No se emitió nada: intenta de nuevo.' };
    }
    if (armado.error) return armado;
    const pidio = ['cargador', 'bateria', 'pantalla', 'servicio', 'funda', 'producto'].includes(b.pidio) ? b.pidio : null;
    if (!pidio) return { error: 'Marca qué vino a buscar el cliente.' };
    datos = { pidio, equipo: txt(b.equipo, 80), lineas: armado.lineas };
  }
  if (TIPOS[armado.tipo].sii && !(await emisionActiva(sql))) return { error: 'La emisión de boletas y facturas está apagada. Enciéndela en Configurar.' };

  if (previa) await sql`UPDATE meson_emisiones SET estado = 'procesando', actualizado_en = now() WHERE clave = ${clave};`;
  else {
    const { rows } = await sql`INSERT INTO meson_emisiones (clave, tipo, estado, total, cuerpo, datos, creado_por)
      VALUES (${clave}, ${armado.tipo}, 'procesando', ${armado.total}, ${JSON.stringify(armado.cuerpo)}::jsonb, ${JSON.stringify(datos)}::jsonb, ${autor}) ON CONFLICT DO NOTHING RETURNING clave;`;
    if (!rows.length) return { error: 'Ese documento se está emitiendo. Espera unos segundos y reintenta.', incierto: true };
  }

  const r = await publicar(bsale, armado.cuerpo);
  if (!r.doc) {
    console.error('[atencion-emision]', r.error);
    await sql`UPDATE meson_emisiones SET estado = ${r.rechazado ? 'rechazado' : 'incierto'}, error = ${r.error.slice(0, 600)}, actualizado_en = now() WHERE clave = ${clave};`;
    return r.rechazado
      ? { error: `Bsale rechazó el documento. No se emitió nada. (${r.error.slice(0, 200)})` }
      : { error: 'No sabemos si Bsale alcanzó a crear el documento. Toca «Reintentar»: no se duplica.', incierto: true };
  }

  const d = r.doc;
  const fila = { numero: String(d.number || ''), total: Math.round(Number(d.totalAmount) || armado.total), url: d.urlPublicView || d.urlPdf || '' };
  // El documento ya existe: si algo falla desde aquí se avisa, pero nunca se informa como no emitido.
  let aviso = null;
  if (fila.total !== armado.total) aviso = `Bsale registró un total de ${fila.total} y aquí se calculó ${armado.total}. Revisa el documento.`;
  try {
    await sql`UPDATE meson_emisiones SET estado = 'emitido', bsale_id = ${String(d.id)}, numero = ${fila.numero}, total = ${fila.total}, url = ${fila.url}, error = NULL, actualizado_en = now() WHERE clave = ${clave};`;
  } catch (e) { console.error('[atencion-emision] marcar emitido', e.message); }
  try {
    await registrarDocumentoEmitido(sql, sesion, { ...datos, tipo: armado.tipo, numero: fila.numero, docId: String(d.id), fecha: diaChile(ahora) });
  } catch (e) {
    console.error('[atencion-emision] registro en metas', e.message);
    aviso = 'El documento se emitió, pero no quedó en «Mi mes». Anota su número.';
  }
  return respuesta(armado.tipo, fila, { aviso });
}
