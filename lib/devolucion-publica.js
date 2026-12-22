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
export function opcionesDe(motivo, { entregadoEn = null, ahora = Date.now() } = {}) {
  const m = MOTIVOS[motivo];
  if (!m) return [];
  return m.opciones.filter(([k]) => !(motivo === 'arrepentimiento' && k === 'dinero' && retractoVencido(entregadoEn, ahora))).map(([clave, titulo, detalle]) => ({ clave, titulo, detalle }));
}

export const TIPOS_COMPRA = { web: 'pedido', boleta: 'boleta', factura: 'factura' };

async function pedidoDelCliente(gql, numero, { email, telefono }, tipo = null) {
  if (!gql) return null;
  const consulta = `query($q: String!) { orders(first: 1, query: $q) { nodes { id name email phone tags cancelledAt shippingAddress { name phone } billingAddress { name phone } lineItems(first: 20) { nodes { title sku quantity } } fulfillments(first: 5) { deliveredAt } } } }`;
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
  const coincide = (email && String(n.email || '').toLowerCase() === email) || (telefono && tels.includes(ultimos9(telefono)));
  if (!coincide) return null;
  return {
    shopify_order_id: String(n.id).replace(/^gid:\/\/shopify\/Order\//, ''),
    nombre: n.shippingAddress?.name || n.billingAddress?.name || null,
    productos: (n.lineItems?.nodes || []).map((i) => ({ titulo: i.title, sku: i.sku || null })),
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

// Venta en tienda (boleta o factura de Bsale): solo vale si el cliente del documento tiene ese correo o teléfono.
async function documentoDelCliente(bsaleGet, numero, { email, telefono }, tipo = null) {
  if (!bsaleGet || !/^[0-9]{1,9}$/.test(numero)) return null;
  const r = await bsaleGet(`/documents.json?number=${numero}&expand=[document_type,client]&limit=10`);
  const doc = (r?.items || []).find((d) => {
    const c = d.client;
    if (!c || /CR[EÉ]DITO|COTIZA/i.test(d.document_type?.name || '') || Number(d.state || 0) !== 0) return false;
    if (tipo && !new RegExp(tipo, 'i').test(d.document_type?.name || '')) return false;
    return (email && String(c.email || '').toLowerCase() === email) || (telefono && ultimos9(c.phone).length >= 8 && ultimos9(c.phone) === ultimos9(telefono));
  });
  if (!doc) return null;
  const det = await bsaleGet(`/documents/${doc.id}/details.json?limit=20&expand=[variant]`);
  const productos = [];
  for (const d of (det?.items || []).slice(0, 10)) {
    const idProducto = d.variant?.product?.id;
    let nombre = null;
    if (idProducto) { try { nombre = (await bsaleGet(`/products/${idProducto}.json`))?.name || null; } catch { /* queda el nombre de la variante */ } }
    productos.push({ titulo: [nombre, d.variant?.description].filter(Boolean).join(' ') || d.comment || d.variant?.code || 'Producto', sku: d.variant?.code || null });
  }
  const c = doc.client;
  return { numero_documento: String(doc.number), bsale_document_id: String(doc.id), productos, entregado_en: null,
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
  const telefono = !contacto.includes('@') && contacto.replace(/\D/g, '').length >= 8 ? normalizarTelefono(contacto) : null;
  const tipo = Object.hasOwn(TIPOS_COMPRA, b.tipo) ? b.tipo : null;
  const deTienda = tipo === 'boleta' || tipo === 'factura';
  if (!/^[A-Za-z0-9-]{2,30}$/.test(pedido)) return { error: `Escribe el número de tu ${TIPOS_COMPRA[tipo] || 'pedido o boleta'}`, status: 400 };
  if (!email && !telefono) return { error: 'Escribe el correo o teléfono de la compra', status: 400 };
  await asegurarTablasTickets(sql);
  let compra = null;
  const enShopify = async () => { try { return await pedidoDelCliente(gql, pedido, { email, telefono }, tipo); } catch (e) { console.error('devolucion: Shopify', e.message); return null; } };
  const enBsale = async () => { try { return await documentoDelCliente(bsaleGet, pedido, { email, telefono }, deTienda ? tipo : null); } catch (e) { console.error('devolucion: Bsale', e.message); return null; } };
  // Boleta o factura: primero Bsale (ahí está el documento). Pedido web: solo Shopify.
  if (deTienda) compra = (await enBsale()) || (await enShopify());
  else compra = (await enShopify()) || (tipo === 'web' ? null : await enBsale());
  const caso = await casoAbierto(sql, pedido, compra?.shopify_order_id, { email, telefono });
  const id = crypto.randomBytes(18).toString('hex');
  await sql.query('INSERT INTO tk_devolucion_avance (id, pedido, email, telefono, verificado, datos, paso, ticket_numero) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 1, $7)',
    [id, pedido, email, telefono, !!compra, JSON.stringify({ ...compra, tipo }), caso?.numero ?? null]);
  return {
    ok: true, id, verificado: !!compra, caso, nombre: compra?.nombre || null, productos: compra?.productos.map((p) => p.titulo) || [],
    motivos: Object.entries(MOTIVOS).map(([clave, m]) => ({ clave, etiqueta: m.etiqueta, opciones: opcionesDe(clave, { entregadoEn: compra?.entregado_en, ahora }) })),
    retractoVencido: retractoVencido(compra?.entregado_en, ahora),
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
  const opcion = opcionesDe(motivo, { entregadoEn: a.datos?.entregado_en }).some((o) => o.clave === b.opcion) ? b.opcion : null;
  await sql.query('UPDATE tk_devolucion_avance SET paso = $2, motivo = $3, opcion = $4, actualizado_en = now() WHERE id = $1', [a.id, opcion ? 3 : 2, motivo, opcion]);
  return { ok: true };
}

export async function enviarSolicitud(sql, b) {
  const a = await leerAvance(sql, b.id);
  if (!a) return VENCIDA;
  if (a.ticket_numero) return { ok: true, numero: a.ticket_numero, duplicado: true };
  const motivo = MOTIVOS[b.motivo];
  const opcion = motivo && opcionesDe(b.motivo, { entregadoEn: a.datos?.entregado_en }).find((o) => o.clave === b.opcion);
  if (!opcion) return { error: 'Elige un motivo y una opción', status: 400 };
  const nombre = limpio(b.nombre, 200), mensaje = limpio(b.mensaje, 1500), entrega = ENTREGAS[b.entrega];
  if (!nombre) return { error: 'Escribe tu nombre', status: 400 };
  if (!mensaje) return { error: 'Cuéntanos qué pasó', status: 400 };
  if (!entrega || b.acepta !== true) return { error: 'Indica cómo entregarás el producto y marca la casilla', status: 400 };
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
  const elegido = marcados.length === 1 ? marcados[0] : null;
  const producto = marcados.map((p) => p.titulo).join(' · ') || limpio(b.producto, 200);
  const descripcion = [`Motivo: ${motivo.etiqueta}`, `Prefiere: ${opcion.titulo}`, producto && `Producto: ${producto}`, `Entrega: ${entrega}`, '', mensaje].filter((x) => typeof x === 'string' && (x || x === '')).join('\n');
  // Se reserva el avance antes de crear el ticket, para que un doble clic no cree dos.
  const { rows: libre } = await sql.query('UPDATE tk_devolucion_avance SET paso = 4, motivo = $2, opcion = $3, actualizado_en = now() WHERE id = $1 AND paso < 4 RETURNING id', [a.id, b.motivo, b.opcion]);
  if (!libre[0]) return { error: 'Tu solicitud ya se está enviando', status: 409 };
  const r = await crearTicket(sql, {
    tipo: 'postventa', origen: 'sitio_postventa', asunto: `Devolución ${TIPOS_COMPRA[a.datos?.tipo] || 'pedido'} ${a.pedido} — ${nombre}`, descripcion,
    cliente: { nombre, email: a.email, telefono: a.telefono }, postventa: { numero_pedido: a.pedido, shopify_order_id: a.datos?.shopify_order_id, numero_documento: a.datos?.numero_documento },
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
