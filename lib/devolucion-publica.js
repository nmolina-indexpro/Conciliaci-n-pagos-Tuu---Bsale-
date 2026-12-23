// /lib/devolucion-publica.js
// Logística inversa, fase 2: página pública «Mi devolución» (public/mi-devolucion.html), recurso ?recurso=devolucion-publico.
// El cliente identifica su compra, elige motivo y opción, y envía la solicitud; nada se aprueba solo: entra como ticket de postventa en etapa «Solicitada».
// Cada avance queda en tk_devolucion_avance (también de quienes no terminan) y se ve en Tickets > Métricas.
// Datos del pedido: solo se muestran si el correo o teléfono coincide con el del pedido de Shopify. La respuesta no revela si un pedido existe.

import crypto from 'node:crypto';
import { limitarMemoria, ipCliente } from './seguridad.js';
import { crearTicket, asegurarTablasTickets, agregarAdjunto, registrarEvento, normalizarEmail, normalizarTelefono, ultimos9 } from './tickets.js';
import { origenPermitidoFormularios, tipoImagen } from './formularios.js';
import { ETAPAS, etiquetaDe } from './postventa-logistica.js';

export const PLAZO_RETRACTO_DIAS = 10;
export const MOTIVOS = {
  modelo: { etiqueta: 'No es compatible con mi equipo', opciones: [['cambio_modelo', 'Cambiar por el modelo correcto', 'Te ayudamos a encontrar el compatible'], ['tecnico', 'Que me ayude un técnico', 'Adjunta una foto de la etiqueta de tu equipo'], ['dinero', 'Devolver el dinero', 'Según el plazo y el estado del producto']] },
  falla: { etiqueta: 'Llegó dañado o falla', opciones: [['cambio', 'Cambio por uno igual', 'Adjunta una foto del problema'], ['revision', 'Revisión técnica o reparación', 'Diagnóstico en tienda'], ['dinero', 'Devolución del dinero', 'Garantía legal']] },
  arrepentimiento: { etiqueta: 'Me arrepentí de la compra', opciones: [['cambio_otro', 'Cambiar por otro producto', 'Pagas o recibes la diferencia'], ['dinero', 'Devolución del dinero', `Retracto, hasta ${PLAZO_RETRACTO_DIAS} días desde que lo recibiste`], ['saldo', 'Saldo para otra compra', 'Solo si tú lo prefieres']] },
};
export const ENTREGAS = { tienda: 'Lo llevo a la tienda', envio: 'Lo envío por mi cuenta' };
const PASOS = { 1: 'Identificó su compra', 2: 'Eligió el motivo', 3: 'Eligió una opción' };
export const etiquetaPaso = (n) => PASOS[n] || null;
const MAX_FOTO = 900 * 1024;
const AUTOR = { id: null, nombre: 'Página Mi devolución' };
const limpio = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

// Retracto: solo se descarta cuando SABEMOS que venció (fecha de entrega conocida).
export function retractoVencido(entregadoEn, ahora = Date.now()) {
  return entregadoEn ? ahora - new Date(entregadoEn).getTime() > (PLAZO_RETRACTO_DIAS + 1) * 86400000 : false;
}
// Fuera de garantía no hay cambio ni devolución: solo queda la revisión o ayuda técnica.
export const exigeGarantia = (opcion) => !['tecnico', 'revision'].includes(opcion);
export function opcionesDe(motivo, { entregadoEn = null, fueraGarantia = false, ahora = Date.now() } = {}) {
  const m = MOTIVOS[motivo];
  if (!m) return [];
  return m.opciones.filter(([k]) => !(fueraGarantia && exigeGarantia(k)) && !(motivo === 'arrepentimiento' && k === 'dinero' && retractoVencido(entregadoEn, ahora))).map(([clave, titulo, detalle]) => ({ clave, titulo, detalle }));
}

// Garantía según el producto: Daxis y pantallas 12 meses; el resto 6 (cargadores y baterías originales, y la garantía legal).
export const mesesGarantia = (texto) => (/daxi/i.test(texto) || /^\s*(pantalla|display)/i.test(texto) ? 12 : 6);
const ES_ENVIO = /^\s*(blue ?express|bluex|starken|chilexpress|correos|despacho|env[ií]o|flete|retiro)/i;
// Servicios (reparación, limpieza, instalación…): como los envíos, no se cambian ni se devuelven.
const ES_SERVICIO = /^\s*(servicio|reparaci[oó]n|limpieza|mantenci[oó]n|mantenimiento|instalaci[oó]n|diagn[oó]stico|revisi[oó]n|mano de obra|cambio de )/i;
export const noSeDevuelve = (titulo) => ES_ENVIO.test(titulo) || ES_SERVICIO.test(titulo);
const limpiarCourier = (t) => String(t || '').replace(/\s*-\s*express\s*$/i, '').trim() || null;
const fechaChile = (ms, zona = 'America/Santiago') => new Intl.DateTimeFormat('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: zona }).format(ms).replace(/\//g, '-');
const primerNombre = (nombre) => String(nombre || '').trim().split(/\s+/)[0].toLowerCase().replace(/^\p{L}/u, (l) => l.toUpperCase());

// Lo que se le cuenta al cliente de su compra ya verificada: fecha, envío y garantía de cada producto.
export function resumenCompra(c, ahora = Date.now()) {
  if (!c) return null;
  const zona = c.bsale_document_id ? 'UTC' : 'America/Santiago'; // Bsale guarda la fecha a medianoche UTC
  const comprado = c.comprado_en ? new Date(c.comprado_en) : null;
  const inicio = c.entregado_en ? new Date(c.entregado_en) : comprado;
  return {
    saludo: c.empresa || primerNombre(c.nombre) || null,
    fecha: comprado ? fechaChile(comprado, zona) : null,
    envio: c.envio || null, seguimiento: c.seguimiento || null,
    garantias: c.productos.map((p) => {
      const meses = mesesGarantia(`${p.titulo} ${p.marca || ''}`);
      if (!inicio) return { titulo: p.titulo, meses, hasta: null, vigente: null };
      const fin = new Date(inicio); fin.setUTCMonth(fin.getUTCMonth() + meses);
      return { titulo: p.titulo, meses, hasta: fechaChile(fin, zona), vigente: ahora <= fin.getTime() + 86400000 };
    }),
  };
}

// Plazos de una compra verificada. En boleta o factura no hay fecha de entrega: el retracto se cuenta desde la fecha del documento.
export function reglasDe(datos, ahora = Date.now()) {
  const garantias = datos?.productos ? resumenCompra(datos, ahora).garantias : [];
  return {
    entregadoEn: datos?.entregado_en || (datos?.bsale_document_id ? datos.comprado_en : null),
    fueraGarantia: garantias.length > 0 && garantias.every((g) => g.vigente === false),
    vencidos: garantias.filter((g) => g.vigente === false).map((g) => g.titulo),
    ahora,
  };
}

// RUT sin puntos ni guion («12.345.678-k» → «12345678K»), o null si no tiene esa forma.
export function normalizarRut(v) {
  const s = String(v || '').replace(/[.\s]/g, '').toUpperCase();
  return /^\d{7,8}-?[\dK]$/.test(s) ? s.replace('-', '') : null;
}

export const TIPOS_COMPRA = { web: 'pedido', boleta: 'boleta', factura: 'factura' };

async function pedidoDelCliente(gql, numero, { email, telefono, rut }, tipo = null) {
  if (!gql) return null;
  const consulta = `query($q: String!) { orders(first: 1, query: $q) { nodes { id name email phone tags cancelledAt createdAt customAttributes { key value } shippingLine { title } shippingAddress { name phone company } billingAddress { name phone company } lineItems(first: 20) { nodes { title sku quantity vendor } } fulfillments(first: 5) { deliveredAt trackingInfo(first: 1) { company number } } } } }`;
  const buscar = async (q) => {
    const r = await gql(consulta, { q });
    if (r?.errors?.length) console.error('devolucion: Shopify respondió', r.errors.map((e) => e.message).join('; ').slice(0, 300));
    return r?.data?.orders?.nodes?.[0];
  };
  // Con boleta o factura no se busca por nombre de pedido: el pedido #N es otra compra que el documento N.
  const etiquetas = tipo === 'boleta' ? ['BO'] : tipo === 'factura' ? ['FA'] : ['BO', 'FA', 'NV'];
  const porNombre = tipo !== 'boleta' && tipo !== 'factura';
  let n = porNombre ? await buscar(`name:${numero}`) : null;
  if (!n && /^[0-9]{3,9}$/.test(numero)) n = await buscar(etiquetas.map((e) => `tag:${e}-${numero}`).join(' OR '));
  if (!n) return null;
  const tels = [n.phone, n.billingAddress?.phone, n.shippingAddress?.phone].map(ultimos9).filter((x) => x.length >= 8);
  // El checkout guarda el RUT en «empresa» de la dirección (y en los datos de factura).
  const ruts = [(n.customAttributes || []).find((x) => x.key === 'rut')?.value, n.billingAddress?.company, n.shippingAddress?.company].map(normalizarRut).filter(Boolean);
  const coincide = (email && String(n.email || '').toLowerCase() === email) || (rut && ruts.includes(rut)) || (telefono && tels.includes(ultimos9(telefono)));
  if (!coincide) return null;
  const lineas = n.lineItems?.nodes || [];
  const devolvibles = lineas.filter((i) => !noSeDevuelve(i.title));
  const guia = (n.fulfillments || []).flatMap((f) => f.trackingInfo || []).find((t) => t?.number);
  return {
    contacto: { email: n.email || null, telefono: n.phone || n.shippingAddress?.phone || n.billingAddress?.phone || null },
    comprado_en: n.createdAt || null,
    envio: limpiarCourier(guia?.company || n.shippingLine?.title), seguimiento: guia?.number || null,
    shopify_order_id: String(n.id).replace(/^gid:\/\/shopify\/Order\//, ''),
    nombre: n.shippingAddress?.name || n.billingAddress?.name || null,
    soloServicios: lineas.length > 0 && !devolvibles.length,
    productos: devolvibles.map((i) => ({ titulo: i.title, sku: i.sku || null, marca: i.vendor || null })),
    entregado_en: (n.fulfillments || []).map((f) => f.deliveredAt).filter(Boolean).sort().pop() || null,
  };
}

function bsaleDesdeEnv() {
  const token = process.env.BSALE_ACCESS_TOKEN;
  if (!token) return null;
  return async (ruta) => {
    const r = await fetch('https://api.bsale.io/v1' + ruta, { headers: { access_token: token }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('Bsale HTTP ' + r.status);
    return r.json();
  };
}

// En muchas fichas de Bsale el campo «Email» está vacío y el correo (o teléfono) está como atributo adicional («Correo electrónico»).
async function atributosDelCliente(bsaleGet, id) {
  if (!id) return [];
  try { return (await bsaleGet(`/clients/${id}/attributes.json`))?.items || []; } catch { return []; }
}

// Venta en tienda (boleta o factura de Bsale): solo vale si el cliente del documento tiene ese correo, RUT o teléfono.
async function documentoDelCliente(bsaleGet, numero, { email, telefono, rut }, tipo = null) {
  if (!bsaleGet || !/^[0-9]{1,9}$/.test(numero)) return null;
  const r = await bsaleGet(`/documents.json?number=${numero}&expand=[document_type,client]&limit=10`);
  const candidatos = (r?.items || []).filter((d) => {
    if (!d.client || /CR[EÉ]DITO|COTIZA/i.test(d.document_type?.name || '') || Number(d.state || 0) !== 0) return false;
    return !tipo || new RegExp(tipo, 'i').test(d.document_type?.name || '');
  });
  const esCorreo = (v) => !!email && String(v || '').trim().toLowerCase() === email;
  const esFono = (v) => !!telefono && ultimos9(v).length >= 8 && ultimos9(v) === ultimos9(telefono);
  let doc = candidatos.find((d) => esCorreo(d.client.email) || (rut && normalizarRut(d.client.code) === rut) || esFono(d.client.phone));
  let atributos = null;
  if (!doc && (email || telefono)) {
    for (const d of candidatos) {
      const lista = await atributosDelCliente(bsaleGet, d.client.id);
      if (lista.some((a) => esCorreo(a?.value) || (/tel[eé]fono|celular|m[oó]vil|fono|whatsapp/i.test(a?.name || '') && esFono(a?.value)))) { doc = d; atributos = lista; break; }
    }
  }
  if (!doc) return null;
  const det = await bsaleGet(`/documents/${doc.id}/details.json?limit=20&expand=[variant]`);
  const productos = [];
  let envio = null, servicios = 0;
  for (const d of (det?.items || []).slice(0, 10)) {
    const idProducto = d.variant?.product?.id ?? (String(d.variant?.product?.href || '').match(/(\d+)\.json/) || [])[1];
    let nombre = null, esServicio = false;
    if (idProducto) { try { const p = await bsaleGet(`/products/${idProducto}.json`); nombre = p?.name || null; esServicio = Number(p?.classification) === 1; } catch { /* queda el nombre de la variante */ } }
    const titulo = [nombre, d.variant?.description].filter(Boolean).join(' ') || d.comment || d.variant?.code || 'Producto';
    // La línea del courier no es un producto: se muestra como envío.
    if (ES_ENVIO.test(titulo)) envio = limpiarCourier(titulo);
    else if (esServicio || ES_SERVICIO.test(titulo)) servicios++;
    else productos.push({ titulo, sku: d.variant?.code || null });
  }
  const c = doc.client;
  // Si la compra se comprobó con RUT y faltan datos en la ficha, se buscan en los atributos para poder responder.
  if (!atributos && (!c.email || !c.phone)) atributos = await atributosDelCliente(bsaleGet, c.id);
  const atributo = (nombre, valido) => String((atributos || []).find((a) => nombre.test(a?.name || '') && valido(String(a?.value || '')))?.value || '').trim() || null;
  const correoFicha = c.email || atributo(/correo|e-?mail/i, (v) => v.includes('@'));
  const fonoFicha = c.phone || atributo(/tel[eé]fono|celular|m[oó]vil|fono|whatsapp/i, (v) => v.replace(/\D/g, '').length >= 8);
  return { contacto: { email: correoFicha, telefono: fonoFicha }, numero_documento: String(doc.number), bsale_document_id: String(doc.id), productos, entregado_en: null, envio, soloServicios: servicios > 0 && !productos.length,
    comprado_en: doc.emissionDate ? new Date(doc.emissionDate * 1000).toISOString() : null, empresa: c.company || null,
    nombre: c.company || [c.firstName, c.lastName].filter(Boolean).join(' ') || null };
}

// Caso ya abierto de este cliente para este pedido (para que pueda seguirlo).
async function casoAbierto(sql, pedido, shopifyId, { email, telefono }) {
  const { rows } = await sql.query(
    `SELECT t.numero, p.etapa, c.email, c.telefono FROM tickets t JOIN tk_postventa p ON p.ticket_id = t.id LEFT JOIN tk_clientes c ON c.id = t.cliente_id
     WHERE t.tipo = 'postventa' AND t.cerrado_en IS NULL AND (p.numero_pedido = $1 OR ($2::text IS NOT NULL AND p.shopify_order_id = $2)) ORDER BY t.id DESC LIMIT 5`, [pedido, shopifyId || null]);
  const r = rows.find((x) => (email && String(x.email || '').toLowerCase() === email) || (telefono && x.telefono && ultimos9(x.telefono) === ultimos9(telefono)));
  return r ? { numero: r.numero, etapa: r.etapa || 'solicitada', etapaEtiqueta: etiquetaDe(ETAPAS, r.etapa || 'solicitada') } : null;
}

export async function buscarCompra(sql, b, { gql = null, bsaleGet = null, ahora = Date.now() } = {}) {
  const pedido = limpio(b.pedido, 40).replace(/^#/, '');
  const contacto = limpio(b.contacto, 120);
  const email = contacto.includes('@') ? normalizarEmail(contacto) : null;
  const rut = email ? null : normalizarRut(contacto);
  const telefono = !contacto.includes('@') && !/k/i.test(contacto) && contacto.replace(/\D/g, '').length >= 8 ? normalizarTelefono(contacto) : null;
  const tipo = Object.hasOwn(TIPOS_COMPRA, b.tipo) ? b.tipo : null;
  const deTienda = tipo === 'boleta' || tipo === 'factura';
  if (!/^[A-Za-z0-9-]{2,30}$/.test(pedido)) return { error: `Escribe el número de tu ${TIPOS_COMPRA[tipo] || 'pedido o boleta'}`, status: 400 };
  if (!email && !rut && !telefono) return { error: 'Escribe el correo o el RUT de la compra', status: 400 };
  await asegurarTablasTickets(sql);
  let compra = null;
  const enShopify = async () => { try { return await pedidoDelCliente(gql, pedido, { email, telefono, rut }, tipo); } catch (e) { console.error('devolucion: Shopify', e.message); return null; } };
  const enBsale = async () => { try { return await documentoDelCliente(bsaleGet, pedido, { email, telefono, rut }, deTienda ? tipo : null); } catch (e) { console.error('devolucion: Bsale', e.message); return null; } };
  // Boleta o factura: primero Bsale (ahí está el documento). Pedido web: solo Shopify.
  if (deTienda) compra = (await enBsale()) || (await enShopify());
  else compra = (await enShopify()) || (tipo === 'web' ? null : await enBsale());
  // Con RUT no hay a quién responder: se usa el contacto registrado en la compra verificada (no se muestra en la página).
  const correo = email || (rut && normalizarEmail(compra?.contacto?.email || '')) || null;
  const fono = (rut ? compra?.contacto?.telefono && normalizarTelefono(compra.contacto.telefono) : telefono) || null;
  const caso = await casoAbierto(sql, pedido, compra?.shopify_order_id, { email: correo, telefono: fono });
  const reglas = reglasDe(compra, ahora);
  const id = crypto.randomBytes(18).toString('hex');
  await sql.query('INSERT INTO tk_devolucion_avance (id, pedido, email, telefono, verificado, datos, paso, ticket_numero) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 1, $7)',
    [id, pedido, correo, fono, !!compra, JSON.stringify({ ...compra, tipo, rut }), caso?.numero ?? null]);
  return {
    ok: true, id, verificado: !!compra, caso, pideContacto: !correo && !fono, nombre: compra?.nombre || null, compra: resumenCompra(compra, ahora), soloServicios: !!compra?.soloServicios, productos: compra?.productos.map((p) => p.titulo) || [],
    motivos: Object.entries(MOTIVOS).map(([clave, m]) => ({ clave, etiqueta: m.etiqueta, opciones: opcionesDe(clave, reglas) })).filter((m) => m.opciones.length),
    retractoVencido: retractoVencido(reglas.entregadoEn, ahora), fueraGarantia: reglas.fueraGarantia, vencidos: reglas.vencidos,
  };
}

async function leerAvance(sql, id) {
  if (!/^[0-9a-f]{36}$/.test(String(id || ''))) return null;
  await asegurarTablasTickets(sql);
  const { rows } = await sql.query(`SELECT * FROM tk_devolucion_avance WHERE id = $1 AND creado_en > now() - interval '24 hours'`, [id]);
  return rows[0] || null;
}
const VENCIDA = { error: 'La página estuvo abierta mucho tiempo. Vuelve a buscar tu compra.', status: 409 };

export async function guardarAvance(sql, b) {
  const a = await leerAvance(sql, b.id);
  if (!a) return VENCIDA;
  const motivo = MOTIVOS[b.motivo] ? b.motivo : null;
  if (!motivo) return { error: 'Elige un motivo', status: 400 };
  const opcion = opcionesDe(motivo, reglasDe(a.datos)).some((o) => o.clave === b.opcion) ? b.opcion : null;
  await sql.query('UPDATE tk_devolucion_avance SET paso = $2, motivo = $3, opcion = $4, actualizado_en = now() WHERE id = $1', [a.id, opcion ? 3 : 2, motivo, opcion]);
  return { ok: true };
}

export async function enviarSolicitud(sql, b) {
  const a = await leerAvance(sql, b.id);
  if (!a) return VENCIDA;
  if (a.ticket_numero) return { ok: true, numero: a.ticket_numero, duplicado: true };
  if (a.datos?.soloServicios) return { error: 'Los servicios y envíos no se cambian ni se devuelven', status: 400 };
  const motivo = MOTIVOS[b.motivo];
  const reglas = reglasDe(a.datos);
  const opcion = motivo && opcionesDe(b.motivo, reglas).find((o) => o.clave === b.opcion);
  if (!opcion) return { error: 'Elige un motivo y una opción', status: 400 };
  const nombre = limpio(b.nombre, 200), mensaje = limpio(b.mensaje, 1500), entrega = ENTREGAS[b.entrega];
  if (!nombre) return { error: 'Escribe tu nombre', status: 400 };
  if (!mensaje) return { error: 'Cuéntanos qué pasó', status: 400 };
  if (!entrega || b.acepta !== true) return { error: 'Indica cómo entregarás el producto y marca la casilla', status: 400 };
  let correo = a.email, fono = a.telefono;
  if (!correo && !fono) {
    const r = limpio(b.respuesta, 120);
    correo = r.includes('@') ? normalizarEmail(r) : null;
    fono = !r.includes('@') && r.replace(/\D/g, '').length >= 8 ? normalizarTelefono(r) : null;
    if (!correo && !fono) return { error: 'Escribe un correo o teléfono para responderte', status: 400 };
  }
  const fotos = [];
  for (const f of (Array.isArray(b.fotos) ? b.fotos : []).slice(0, 3)) {
    const buf = Buffer.from(String(f?.datos || '').replace(/^data:[^,]*,/, ''), 'base64');
    const tipo = buf.length && buf.length <= MAX_FOTO ? tipoImagen(buf) : null;
    if (!tipo) return { error: 'Una de las fotos no se pudo leer. Prueba con otra.', status: 400 };
    fotos.push({ buf, mime: tipo });
  }
  const productos = a.datos?.productos || [];
  const marcados = productos.length === 1 ? productos : productos.filter((p) => Array.isArray(b.productos) && b.productos.includes(p.titulo));
  if (productos.length > 1 && !marcados.length) return { error: 'Marca el o los productos', status: 400 };
  const vencido = exigeGarantia(b.opcion) && marcados.find((p) => reglas.vencidos.includes(p.titulo));
  if (vencido) return { error: `«${vencido.titulo}» está fuera de garantía: desmárcalo, o vuelve y pide revisión técnica`, status: 400 };
  const elegido = marcados.length === 1 ? marcados[0] : null;
  const producto = marcados.map((p) => p.titulo).join(' · ') || limpio(b.producto, 200);
  const resumen = resumenCompra(a.datos?.productos ? a.datos : null);
  const garantias = (resumen?.garantias || []).filter((g) => g.hasta && (!marcados.length || marcados.some((p) => p.titulo === g.titulo)));
  const textoGarantia = garantias.map((g) => `${g.meses} meses, ${g.vigente ? 'vigente hasta' : 'vencida el'} ${g.hasta}`).join(' · ');
  const descripcion = [resumen?.fecha && `Fecha de compra: ${resumen.fecha}`, textoGarantia && `Garantía: ${textoGarantia}`, a.datos?.rut && `RUT indicado: ${a.datos.rut}`, `Motivo: ${motivo.etiqueta}`, `Prefiere: ${opcion.titulo}`, producto && `Producto: ${producto}`, `Entrega: ${entrega}`, '', mensaje].filter((x) => typeof x === 'string' && (x || x === '')).join('\n');
  // Se reserva el avance antes de crear el ticket, para que un doble clic no cree dos.
  const { rows: libre } = await sql.query('UPDATE tk_devolucion_avance SET paso = 4, motivo = $2, opcion = $3, actualizado_en = now() WHERE id = $1 AND paso < 4 RETURNING id', [a.id, b.motivo, b.opcion]);
  if (!libre[0]) return { error: 'Tu solicitud ya se está enviando', status: 409 };
  const r = await crearTicket(sql, {
    tipo: 'postventa', origen: 'sitio_postventa', asunto: `Devolución ${TIPOS_COMPRA[a.datos?.tipo] || 'pedido'} ${a.pedido} — ${nombre}`, descripcion,
    cliente: { nombre, email: correo, telefono: fono }, postventa: { numero_pedido: a.pedido, shopify_order_id: a.datos?.shopify_order_id, numero_documento: a.datos?.numero_documento },
  }, AUTOR);
  if (r.error) { await sql.query('UPDATE tk_devolucion_avance SET paso = 3 WHERE id = $1', [a.id]); return { error: r.error, status: r.status || 400 }; }
  const id = r.ticket.id;
  await sql.query(`UPDATE tk_postventa SET etapa = 'solicitada', sku = $2 WHERE ticket_id = $1`, [id, elegido?.sku || null]);
  await sql.query('UPDATE tk_devolucion_avance SET ticket_numero = $2 WHERE id = $1', [a.id, r.ticket.numero]);
  for (const [i, f] of fotos.entries()) await agregarAdjunto(sql, id, { nombre: `Foto ${i + 1}.${f.mime.split('/')[1] || 'jpg'}`, mime: f.mime, datos: f.buf.toString('base64') }, AUTOR);
  await registrarEvento(sql, id, { tipo: 'actualizacion', autor: AUTOR, contenido: a.verificado ? `Compra verificada en ${a.datos?.bsale_document_id ? 'Bsale' : 'Shopify'} (el contacto coincide)` : 'No se pudo verificar la compra en Shopify: confirmar el número y la identidad antes de dar datos' });
  return { ok: true, numero: r.ticket.numero };
}

export async function manejarDevolucionPublica(req, res, { getSql, gql = null, bsaleGet = bsaleDesdeEnv() }) {
  const origin = req.headers?.origin;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (origin && !origenPermitidoFormularios(req, origin)) return res.status(403).json({ error: 'Origen no permitido' });
  try {
    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
    if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Solicitud no válida' });
    if (limpio(b.web, 100)) return res.status(400).json({ error: 'Solicitud no válida' }); // campo trampa
    const limites = { buscar: 15, avance: 60, enviar: 6 };
    if (!limites[b.accion]) return res.status(400).json({ error: 'Solicitud no válida' });
    if (!limitarMemoria(`dev-${b.accion}:${ipCliente(req)}`, limites[b.accion], 10 * 60000).permitido) return res.status(429).json({ error: 'Hiciste varios intentos seguidos. Espera unos minutos.' });
    const sql = await getSql();
    const r = b.accion === 'buscar' ? await buscarCompra(sql, b, { gql, bsaleGet }) : b.accion === 'avance' ? await guardarAvance(sql, b) : await enviarSolicitud(sql, b);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    return res.status(200).json(r);
  } catch (err) {
    console.error('devolucion-publico error', err);
    return res.status(500).json({ error: 'No pudimos registrar tu solicitud. Intenta de nuevo o escríbenos por WhatsApp.' });
  }
}
