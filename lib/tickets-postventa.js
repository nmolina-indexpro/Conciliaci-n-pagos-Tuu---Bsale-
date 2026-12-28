// /lib/tickets-postventa.js
// Ficha de postventa: datos del pedido en Shopify (productos, estado de despacho, seguimiento), documentos de Bsale (boleta, factura, nota de venta)
// y registro de la nota de crédito. Las consultas a Shopify y a Bsale llegan inyectadas (`gql`, `bsaleGet`): sin red acá, para poder probarlo.
//
// OJO: la EMISIÓN de una nota de crédito en Bsale NO está acá. Es un documento tributario irreversible (se declara al SII) y el ERP hoy solo emite
// nota de venta, boleta y factura con un interruptor y confirmación escrita (ver manejarBsaleEmitir). Acá la NC se emite en Bsale y se REGISTRA en el ticket.

import { registrarEvento, asegurarTablasTickets } from './tickets.js';
import { informePostventa } from './postventa-logistica.js';

const RE_ETIQUETA_DOC = /^(BO|FA|NV)-(\d+)$/i;
const NOMBRE_PREFIJO = { BO: 'Boleta', FA: 'Factura', NV: 'Nota de venta' };

const CONSULTA_PEDIDO = `
  fragment CamposPedido on Order {
    id name email phone createdAt tags cancelledAt displayFinancialStatus displayFulfillmentStatus
    currentTotalPriceSet { shopMoney { amount } }
    shippingAddress { name city province phone }
    billingAddress { name }
    lineItems(first: 20) { nodes { title sku quantity } }
    fulfillments(first: 5) { status displayStatus createdAt deliveredAt trackingInfo { number url company } }
  }`;

export async function pedidoDeShopify(gql, { shopifyOrderId, numero }) {
  let nodo = null;
  if (shopifyOrderId) {
    const r = await gql(`${CONSULTA_PEDIDO} query($id: ID!) { node(id: $id) { ... on Order { ...CamposPedido } } }`, { id: 'gid://shopify/Order/' + shopifyOrderId });
    nodo = r?.data?.node?.name ? r.data.node : null;
  }
  if (!nodo && numero) {
    const n = String(numero).replace(/^#/, '');
    const r = await gql(`${CONSULTA_PEDIDO} query($q: String!) { orders(first: 1, query: $q) { nodes { ...CamposPedido } } }`, { q: `name:${n}` });
    nodo = r?.data?.orders?.nodes?.[0] || null;
    // El N° que escribe el cliente (o que traía Zoho) puede ser el de la boleta o factura: las etiquetas BO-/FA-/NV- del pedido lo guardan.
    if (!nodo && /^[0-9]{3,9}$/.test(n)) {
      const r2 = await gql(`${CONSULTA_PEDIDO} query($q: String!) { orders(first: 1, query: $q) { nodes { ...CamposPedido } } }`, { q: `tag:BO-${n} OR tag:FA-${n} OR tag:NV-${n}` });
      nodo = r2?.data?.orders?.nodes?.[0] || null;
    }
  }
  if (!nodo) return null;
  const tags = nodo.tags || [];
  return {
    shopify_order_id: String(nodo.id).replace(/^gid:\/\/shopify\/Order\//, ''), nombre: nodo.name, creado_en: nodo.createdAt, cancelado: !!nodo.cancelledAt,
    estado_pago: nodo.displayFinancialStatus || null, estado_despacho: nodo.displayFulfillmentStatus || null,
    total: Number(nodo.currentTotalPriceSet?.shopMoney?.amount) || null,
    envio_a: nodo.shippingAddress ? [nodo.shippingAddress.name, nodo.shippingAddress.city].filter(Boolean).join(' · ') : null,
    productos: (nodo.lineItems?.nodes || []).map((i) => ({ titulo: i.title, sku: i.sku || null, cantidad: i.quantity })),
    envios: (nodo.fulfillments || []).map((f) => ({ estado: f.displayStatus || f.status, creado_en: f.createdAt, entregado_en: f.deliveredAt || null,
      seguimiento: (f.trackingInfo || []).map((t) => ({ numero: t.number || null, url: t.url || null, empresa: t.company || null })) })),
    etiquetas_documento: tags.map((t) => RE_ETIQUETA_DOC.exec(String(t).trim())).filter(Boolean).map((m) => ({ prefijo: m[1].toUpperCase(), numero: m[2] })),
    contacto: { email: nodo.email, telefonos: [nodo.phone, nodo.shippingAddress?.phone], nombre: [nodo.billingAddress?.name, nodo.shippingAddress?.name].filter(Boolean) },
  };
}

// ---------- ¿De quién es? ----------
// El N° de pedido o de boleta lo escribe el cliente (o quien carga el ticket) y puede venir mal: un dígito cambiado lleva a la compra de OTRA persona.
// Por eso nada encontrado por número se da por bueno sin compararlo con el cliente del ticket (correo, RUT, teléfono o nombre y apellido).
const normRut = (v) => String(v || '').replace(/[^0-9kK]/g, '').toUpperCase();
const normTel = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; };
const palabras = (v) => new Set(String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length > 2));
const mismoNombre = (a, b) => { const x = palabras(a); return [...palabras(b)].filter((p) => x.has(p)).length >= 2; };

// 'suyo': algún dato coincide. 'ajeno': hay datos para comparar y ninguno coincide. 'desconocido': no hay con qué comparar.
export function relacionConCliente({ email, rut, telefonos, nombre } = {}, cliente) {
  let comparado = false;
  const comparar = (a, b, igual = (x, y) => x === y) => { if (!a || !b) return false; comparado = true; return igual(a, b); };
  const suyo = [
    comparar(String(email || '').toLowerCase(), String(cliente?.email || '').toLowerCase()),
    comparar(normRut(rut), normRut(cliente?.rut)),
    comparar((telefonos || []).map(normTel).filter(Boolean).join(' '), normTel(cliente?.telefono), (lista, t) => lista.split(' ').includes(t)),
    // `nombre` puede traer varios (en un pedido, el de facturación y el de despacho).
    ...[].concat(nombre || []).map((n) => comparar(palabras(n).size >= 2 && n, palabras(cliente?.nombre).size >= 2 && cliente.nombre, mismoNombre)),
  ].some(Boolean);
  return suyo ? 'suyo' : comparado ? 'ajeno' : 'desconocido';
}
const relacionDoc = (d, cliente) => relacionConCliente({ email: d.cliente_email, rut: d.cliente_rut, nombre: d.cliente_nombre }, cliente);
const nombreBsale = (c) => (c ? c.company || [c.firstName, c.lastName].filter(Boolean).join(' ') || null : null);
const fechaChile = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' }) : null);

const fichaDocumento = (d, prefijo = null) => ({
  id: String(d.id), numero: String(d.number), tipo: d.document_type?.name || (prefijo ? NOMBRE_PREFIJO[prefijo] : 'Documento'),
  fecha: d.emissionDate ? new Date(Number(d.emissionDate) * 1000).toISOString().slice(0, 10) : null,
  total: Math.round(Number(d.totalAmount) || 0) || null, anulado: d.state != null && Number(d.state) !== 0, url: d.urlPublicView || d.urlPdf || null,
  cliente_email: String(d.client?.email || '').toLowerCase() || null, cliente_rut: normRut(d.client?.code) || null, cliente_nombre: nombreBsale(d.client),
});

// Documentos de Bsale con ese número (puede haber una boleta y una factura con el mismo). `prefijo` (BO / FA / NV) acota el tipo; sin prefijo, cualquiera que no sea nota de crédito.
async function documentosPorNumero(bsaleGet, numero, prefijo = null) {
  const r = await bsaleGet(`/documents.json?number=${encodeURIComponent(numero)}&expand=[document_type,client]&limit=10`);
  return (r?.items || []).filter((d) => {
    const tipo = String(d.document_type?.name || '').toUpperCase();
    if (/CR[EÉ]DITO/.test(tipo)) return false;
    if (prefijo === 'BO') return /BOLETA/.test(tipo);
    if (prefijo === 'FA') return /FACTURA/.test(tipo);
    if (prefijo === 'NV') return /NOTA.*VENTA/.test(tipo);
    return true;
  }).map((d) => fichaDocumento(d, prefijo));
}
export async function documentoDeBsale(bsaleGet, numero, prefijo = null) {
  return (await documentosPorNumero(bsaleGet, numero, prefijo))[0] || null;
}

// Las boletas y facturas del propio cliente (por su correo o RUT), hasta el día del caso: sirven cuando el número escrito está mal.
export async function documentosDeCliente(bsaleGet, cliente, creadoEn) {
  const email = String(cliente?.email || '').toLowerCase();
  const rut = normRut(cliente?.rut);
  const ids = new Set();
  if (email) {
    const r = await bsaleGet(`/clients.json?email=${encodeURIComponent(email)}&limit=10`);
    for (const c of r?.items || []) if (String(c.email || '').toLowerCase() === email) ids.add(String(c.id));
  }
  if (!ids.size && rut.length >= 7) {
    const r = await bsaleGet(`/clients.json?code=${encodeURIComponent(rut.slice(0, -1) + '-' + rut.slice(-1))}&limit=10`);
    for (const c of r?.items || []) if (normRut(c.code) === rut) ids.add(String(c.id));
  }
  if (!ids.size) return [];
  const base = Math.floor((creadoEn ? new Date(creadoEn).getTime() : Date.now()) / 1000);
  const rango = `[${base - 400 * 86400},${base + 86400}]`;
  const lista = [];
  for (const id of [...ids].slice(0, 3)) {
    const r = await bsaleGet(`/documents.json?clientid=${encodeURIComponent(id)}&emissiondaterange=${rango}&expand=[document_type,client]&limit=50`);
    for (const d of r?.items || []) {
      // Si Bsale ignorara el filtro devolvería ventas ajenas: se exige que el documento sea de ese cliente.
      if (String(d.client?.id) !== id && String(d.client?.email || '').toLowerCase() !== (email || '-')) continue;
      if (/BOLETA|FACTURA/i.test(d.document_type?.name || '') && vigente(d)) lista.push({ orden: Number(d.emissionDate) || 0, doc: fichaDocumento(d) });
    }
  }
  return lista.sort((a, b) => b.orden - a.orden).slice(0, 5).map((x) => x.doc);
}

const RE_NC = /CR[EÉ]DITO/i;
const ncRegistrada = (v) => (v && !/^0+$/.test(String(v).trim()) ? v : null); // «0» (así venía de Zoho) es «sin nota de crédito»
const fichaNotaCredito = (d, extra = {}) => ({
  numero: String(d.number), total: Math.round(Number(d.totalAmount) || 0) || null,
  fecha: d.emissionDate ? new Date(Number(d.emissionDate) * 1000).toISOString().slice(0, 10) : null,
  url: d.urlPublicView || d.urlPdf || null, ...extra,
});
const vigente = (d) => d && d.number != null && !(d.state != null && Number(d.state) !== 0);

// Notas de crédito de una boleta o factura. En Bsale toda nota de crédito nace de una "devolución", que apunta al documento original y a la NC:
// es el vínculo exacto (no se adivina por monto ni por nombre).
export async function notasCreditoDeDocumento(bsaleGet, documentoId) {
  const r = await bsaleGet(`/returns.json?referencedocumentid=${encodeURIComponent(documentoId)}&expand=[credit_note]&limit=10`);
  const lista = [];
  for (const dev of r?.items || []) {
    // Si Bsale ignorara el filtro devolvería devoluciones ajenas: se descartan las que apunten a otro documento.
    if (dev.reference_document?.id != null && String(dev.reference_document.id) !== String(documentoId)) continue;
    let nc = dev.credit_note;
    if (!nc?.id) continue;
    if (nc.number == null) nc = await bsaleGet(`/documents/${encodeURIComponent(nc.id)}.json`);
    if (vigente(nc) && !lista.some((x) => x.numero === String(nc.number))) lista.push(fichaNotaCredito(nc));
  }
  return lista;
}

// Respaldo cuando el ticket no tiene boleta ni factura: notas de crédito del cliente (por RUT) emitidas desde que se abrió el caso.
export async function notasCreditoDeCliente(bsaleGet, rut, desde) {
  const limpio = String(rut || '').replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 7) return [];
  const conGuion = `${limpio.slice(0, -1)}-${limpio.slice(-1)}`;
  const r = await bsaleGet(`/documents.json?clientcode=${encodeURIComponent(conGuion)}&expand=[document_type,client]&limit=50`);
  const minimo = desde ? new Date(desde).getTime() / 1000 - 3 * 86400 : 0;
  return (r?.items || [])
    .filter((d) => RE_NC.test(d.document_type?.name || '') && vigente(d) && Number(d.emissionDate || 0) >= minimo
      && String(d.client?.code || '').replace(/[^0-9kK]/g, '').toUpperCase() === limpio)
    .map((d) => fichaNotaCredito(d, { porCliente: true }));
}

// Busca las notas de crédito que corresponden al caso, o el enlace a la que ya está registrada. Solo parte de documentos CONFIRMADOS como del cliente.
async function completarNotasCredito(ficha, bsaleGet, cliente, creadoEn) {
  const origen = ficha.documentos.filter((d) => d.id && !d.anulado && !d.sinConfirmar && /BOLETA|FACTURA/i.test(d.tipo || ''));
  const encontradas = [];
  const sumar = async (d, extra = {}, desde = null) => {
    for (const nc of await notasCreditoDeDocumento(bsaleGet, d.id)) {
      if (desde && nc.fecha && nc.fecha < desde) continue;
      if (!encontradas.some((x) => x.numero === nc.numero)) encontradas.push({ ...nc, documento: `${d.tipo} N° ${d.numero}`, ...extra });
    }
  };
  for (const d of origen) await sumar(d);
  const propios = origen.length ? [] : await documentosDeCliente(bsaleGet, cliente, creadoEn);
  if (propios.length) ficha.documentos_cliente = propios.map((d) => ({ ...d, cliente_email: undefined, cliente_rut: undefined }));
  const registrada = ficha.nota_credito_numero;
  if (registrada) {
    let nc = encontradas.find((x) => x.numero === registrada);
    if (!nc) {
      const r = await bsaleGet(`/documents.json?number=${encodeURIComponent(registrada)}&expand=[document_type,client]&limit=10`);
      const d = (r?.items || []).find((x) => RE_NC.test(x.document_type?.name || ''));
      if (d) nc = fichaNotaCredito(d, relacionDoc(fichaDocumento(d), cliente) === 'ajeno' ? { deOtro: nombreBsale(d.client) || 'otro cliente' } : {});
    }
    if (nc) ficha.nota_credito = nc;
    return;
  }
  if (!origen.length) {
    const desde = creadoEn ? fechaChile(new Date(creadoEn).getTime() - 3 * 86400000) : null;
    for (const d of propios) await sumar(d, { porCliente: true }, desde);
    if (!encontradas.length) encontradas.push(...await notasCreditoDeCliente(bsaleGet, cliente?.rut, creadoEn));
  }
  ficha.notas_credito = encontradas;
}

// Reúne todo lo que se sabe del pedido de un ticket de postventa. Completa en el ticket el id del pedido y el N° de documento si estaban vacíos.
// Cada fuente falla por separado: si Shopify o Bsale no responden, se informa el error de esa parte y se muestra lo demás.
export async function fichaPostventa(sql, ticketId, { gql, bsaleGet }) {
  const { rows } = await sql.query('SELECT * FROM tk_postventa WHERE ticket_id = $1', [ticketId]);
  const pv = rows[0];
  if (!pv) return { error: 'El ticket no es de postventa', status: 400 };
  const ficha = { numero_pedido: pv.numero_pedido, nota_credito_numero: ncRegistrada(pv.nota_credito_numero), pedido: null, documentos: [], errores: {} };
  if (!pv.numero_pedido && !pv.shopify_order_id && !pv.numero_documento) return { ...ficha, sinPedido: true };

  const { rows: cli } = await sql.query('SELECT c.nombre, c.email, c.rut, c.telefono, t.creado_en FROM tickets t LEFT JOIN tk_clientes c ON c.id = t.cliente_id WHERE t.id = $1', [ticketId]);
  const cliente = cli[0] || null;
  const descartados = []; // encontrados por el número pero que no son de este cliente: se avisan, sin montos ni enlaces
  let numeroWebAjeno = null; // el N° era el de un pedido web de otra persona: no se vuelve a avisar como si fuera una boleta
  if (gql) {
    try { ficha.pedido = await pedidoDeShopify(gql, { shopifyOrderId: pv.shopify_order_id, numero: pv.numero_pedido || pv.numero_documento }); }
    catch (e) { ficha.errores.shopify = String(e.message || e).slice(0, 150); }
  } else ficha.errores.shopify = 'Shopify no está configurado en el servidor';
  if (ficha.pedido) {
    const relacion = relacionConCliente(ficha.pedido.contacto, cliente);
    if (relacion === 'ajeno') {
      numeroWebAjeno = String(ficha.pedido.nombre).replace(/^#/, '');
      descartados.push({ tipo: 'Pedido', numero: numeroWebAjeno, de: ficha.pedido.contacto.nombre[0] || 'otra persona' });
      ficha.pedido = null;
    } else { ficha.pedido.sinConfirmar = relacion !== 'suyo' || undefined; delete ficha.pedido.contacto; }
  }
  const pedidoConfirmado = ficha.pedido && !ficha.pedido.sinConfirmar ? ficha.pedido : null;

  const candidatos = [];
  for (const e of ficha.pedido?.etiquetas_documento || []) candidatos.push({ prefijo: e.prefijo, numero: e.numero, delPedido: true });
  // El campo de Zoho "Número Pedido, Boleta o Factura" casi siempre trae el N° de la BOLETA o factura (los pedidos de Shopify se llaman #10269; las boletas, 45678), y a
  // menudo la venta fue en tienda y no existe en Shopify. Ese N° se busca en Bsale y se compara con el cliente del ticket (ver relacionConCliente).
  for (const num of [pv.numero_documento, pedidoConfirmado ? null : pv.numero_pedido]) {
    if (num && !candidatos.some((c) => c.numero === num)) candidatos.push({ prefijo: null, numero: num, porTexto: true });
  }
  if (bsaleGet) {
    const vistos = new Set();
    const apertura = fechaChile(cliente?.creado_en);
    for (const c of candidatos.slice(0, 4)) {
      try {
        const hallados = await documentosPorNumero(bsaleGet, c.numero, c.prefijo);
        let d = hallados.find((x) => relacionDoc(x, cliente) === 'suyo') || hallados[0];
        if (!d) { if (c.delPedido) ficha.documentos.push({ numero: c.numero, tipo: NOMBRE_PREFIJO[c.prefijo] || 'Documento', noEncontrado: true }); continue; }
        const delPedidoSuyo = c.delPedido && !!pedidoConfirmado;
        // La nota de crédito ya registrada en el ticket también identifica la compra: si salió de este documento, es la del caso
        // aunque esté a otro nombre (p. ej. la factura de la empresa de quien reclama).
        let porNota = false;
        if (ficha.nota_credito_numero && !delPedidoSuyo && relacionDoc(d, cliente) !== 'suyo') {
          for (const x of hallados.slice(0, 3)) {
            if (!(await notasCreditoDeDocumento(bsaleGet, x.id)).some((nc) => nc.numero === ficha.nota_credito_numero)) continue;
            d = x; porNota = true; break;
          }
        }
        if (vistos.has(d.id)) continue;
        vistos.add(d.id);
        const relacion = porNota ? 'suyo' : relacionDoc(d, cliente);
        // Un documento emitido después de abierto el caso no puede ser la compra reclamada.
        const posterior = !!(apertura && d.fecha && d.fecha > apertura);
        if (!delPedidoSuyo && relacion !== 'suyo' && (relacion === 'ajeno' || posterior)) {
          // Puede haber una boleta y una factura con el mismo número: se nombra a cada titular, para reconocer el caso (p. ej. la factura de una empresa).
          if (c.numero !== numeroWebAjeno) for (const x of hallados.slice(0, 3)) descartados.push({ tipo: x.tipo, numero: x.numero, de: x.cliente_nombre || 'otra persona', posterior: (apertura && x.fecha && x.fecha > apertura) || undefined });
          continue;
        }
        ficha.documentos.push({ ...d, cliente_email: undefined, cliente_rut: undefined, cliente_nombre: undefined,
          sinConfirmar: !delPedidoSuyo && relacion !== 'suyo', coincideCliente: (c.porTexto && !porNota && relacion === 'suyo') || undefined });
      } catch (e) { ficha.errores.bsale = String(e.message || e).slice(0, 150); break; }
    }
  } else if (candidatos.length) ficha.errores.bsale = 'Bsale no está configurado en el servidor';
  if (descartados.length) ficha.descartados = descartados;
  if (bsaleGet && !ficha.errores.bsale) {
    try { await completarNotasCredito(ficha, bsaleGet, cliente, cliente?.creado_en); }
    catch (e) { ficha.errores.bsale = 'No se pudo buscar la nota de crédito: ' + String(e.message || e).slice(0, 120); }
  }

  // Completar lo que faltaba en el ticket (solo con lo confirmado como del cliente)
  const confirmados = ficha.documentos.filter((d) => d.id && !d.anulado && !d.sinConfirmar); // del cliente, o etiquetado en un pedido suyo
  const doc = confirmados.find((d) => /BOLETA|FACTURA/i.test(d.tipo || '')) || confirmados[0];
  const sets = []; const vals = [ticketId];
  if (pedidoConfirmado && !pv.shopify_order_id) { vals.push(pedidoConfirmado.shopify_order_id); sets.push(`shopify_order_id = $${vals.length}`); }
  if (pedidoConfirmado && !pv.numero_pedido) { vals.push(String(pedidoConfirmado.nombre).replace(/^#/, '')); sets.push(`numero_pedido = $${vals.length}`); }
  if (doc && !pv.bsale_document_id) { vals.push(doc.id); sets.push(`bsale_document_id = $${vals.length}`); }
  if (doc && !pv.numero_documento) { vals.push(doc.numero); sets.push(`numero_documento = $${vals.length}`); }
  // Si el pedido tiene un solo producto con SKU, ese es el del caso (sirve para el informe por producto).
  const skus = pedidoConfirmado?.productos?.filter((i) => i.sku) || [];
  if (!pv.sku && pedidoConfirmado?.productos?.length === 1 && skus.length === 1) { vals.push(skus[0].sku); sets.push(`sku = $${vals.length}`); }
  if (sets.length) await sql.query(`UPDATE tk_postventa SET ${sets.join(', ')} WHERE ticket_id = $1`, vals);
  return ficha;
}

// Registra en el ticket la nota de crédito ya emitida en Bsale. Se busca en Bsale para confirmar que existe; si Bsale no responde, se guarda igual y se avisa.
export async function registrarNotaCredito(sql, ticketId, numero, { bsaleGet }, autor, confirmado = false) {
  const n = String(numero || '').replace(/\D/g, '');
  if (!n || n.length > 12) return { error: 'Escribe el número de la nota de crédito', status: 400 };
  const { rows } = await sql.query('SELECT nota_credito_numero FROM tk_postventa WHERE ticket_id = $1', [ticketId]);
  if (!rows[0]) return { error: 'El ticket no es de postventa', status: 400 };
  const previa = ncRegistrada(rows[0].nota_credito_numero);
  if (previa && previa !== n) return { error: `Este ticket ya tiene la nota de crédito N° ${previa}`, status: 409 };
  let verificada = null, aviso = null;
  if (bsaleGet) {
    try {
      const r = await bsaleGet(`/documents.json?number=${encodeURIComponent(n)}&expand=[document_type,client]&limit=10`);
      const nc = (r?.items || []).find((d) => /CR[EÉ]DITO/i.test(d.document_type?.name || ''));
      if (!nc) return { error: `En Bsale no existe una nota de crédito con el N° ${n}. Revisa el número o emítela primero en Bsale.`, status: 404 };
      const { rows: cli } = await sql.query('SELECT c.nombre, c.email, c.rut, c.telefono FROM tickets t LEFT JOIN tk_clientes c ON c.id = t.cliente_id WHERE t.id = $1', [ticketId]);
      if (!confirmado && relacionDoc(fichaDocumento(nc), cli[0]) === 'ajeno') {
        return { confirmar: `OJO: en Bsale la nota de crédito N° ${n} está a nombre de ${nombreBsale(nc.client) || 'otra persona'}, y este ticket es de ${cli[0]?.nombre || 'otro cliente'}. ¿Vincularla igual?` };
      }
      verificada = { numero: String(nc.number), total: Math.round(Number(nc.totalAmount) || 0) || null, url: nc.urlPublicView || nc.urlPdf || null };
    } catch (e) { aviso = 'No se pudo confirmar en Bsale (' + String(e.message || e).slice(0, 100) + '); se guardó sin verificar'; }
  } else aviso = 'Bsale no está configurado en el servidor: se guardó sin verificar';
  await sql.query('UPDATE tk_postventa SET nota_credito_numero = $2 WHERE ticket_id = $1', [ticketId, n]);
  await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1', [ticketId]);
  await registrarEvento(sql, ticketId, { tipo: 'actualizacion', autor, contenido: `Nota de crédito N° ${n} registrada${verificada ? ' (verificada en Bsale)' : ''}${verificada?.url ? ' — ' + verificada.url : ''}` });
  return { ok: true, numero: n, verificada, aviso };
}

// Manejador del recurso `tickets-postventa` (sesión): GET ?id= -> ficha; POST { accion: 'nc', id, numero } -> registra la nota de crédito.
export async function manejarTicketsPostventa(req, res, sesion, { getSql, gql, bsaleGet }) {
  try {
    const sql = await getSql();
    await asegurarTablasTickets(sql);
    const autor = { id: sesion.uid ? Number(sesion.uid) : null, nombre: sesion.nombre || sesion.email };
    if (req.method === 'GET' && req.query.informe !== undefined) {
      const fecha = /^\d{4}-\d{2}-\d{2}$/;
      if (!fecha.test(req.query.desde || '') || !fecha.test(req.query.hasta || '')) return res.status(400).json({ error: 'Faltan las fechas del informe' });
      return res.status(200).json({ informe: await informePostventa(sql, { desde: req.query.desde, hasta: req.query.hasta }) });
    }
    const id = Number(req.method === 'GET' ? req.query.id : (req.body || {}).id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Falta el ticket' });
    const g = async () => { try { return gql ? await gql() : null; } catch { return null; } };
    if (req.method === 'GET') {
      const f = await fichaPostventa(sql, id, { gql: await g(), bsaleGet });
      if (f.error) return res.status(f.status || 400).json({ error: f.error });
      return res.status(200).json({ ficha: f });
    }
    if (req.method === 'POST' && (req.body || {}).accion === 'nc') {
      const r = await registrarNotaCredito(sql, id, req.body.numero, { bsaleGet }, autor, req.body.confirmado === true);
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      return res.status(200).json(r);
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(200).json({ error: 'Error en la ficha de postventa', detail: String(err.message || err).slice(0, 300) });
  }
}
