// /lib/ficha-cliente.js
// Ficha de un cliente en "Clientes recurrentes": datos de contacto y documentos (con sus productos) leídos de Bsale al momento,
// más lo que el ERP ya guarda de él (cotizaciones, tickets y la conversación de WhatsApp). Solo lee.
// Una empresa puede tener más de un registro en Bsale: recibe todos sus ids. Se prueba en tests/ficha-cliente.test.js.
import { clasificarDocumento, nombreDeVendedor } from './detalle-ventas.js';

export const MAX_IDS = 30;          // una empresa puede estar repetida muchas veces en Bsale (una ficha por comprador o sucursal)
const PAGINAS_DOCUMENTOS = 6;       // 300 documentos por registro
const DETALLES_APARTE = 12;         // documentos con muchas líneas que se completan con otra consulta
const ANIOS = 3;
const NOMBRES_CATEGORIA = { servicios: 'Servicio técnico', pantallas: 'Pantallas', cargadores: 'Cargadores', baterias: 'Baterías', otros: 'Otros' };
const CORREOS_GRATUITOS = new Set(['gmail.com', 'gmail.cl', 'hotmail.com', 'hotmail.es', 'hotmail.cl', 'outlook.com', 'outlook.es', 'outlook.cl', 'live.com', 'live.cl',
  'msn.com', 'yahoo.com', 'yahoo.es', 'yahoo.cl', 'ymail.com', 'icloud.com', 'me.com', 'vtr.net', 'protonmail.com', 'proton.me', 'indexstore.cl', 'indexpro.cl']);

const limpio = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const unicos = (lista) => [...new Set(lista.filter(Boolean))];
const lista = (x) => (Array.isArray(x) ? x : x?.items || []);
const nombreDe = (c) => limpio([c.firstName, c.lastName].filter(Boolean).join(' '));
const fechaBsale = (s) => (s ? new Date(Number(s) * 1000).toISOString().slice(0, 10) : null);

// El sitio web no existe en Bsale: se propone el dominio de un correo que no sea de un proveedor gratuito.
export function sitiosDeCorreos(correos) {
  return unicos(correos.map((c) => String(c || '').trim().toLowerCase().split('@')[1] || '')
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) && !CORREOS_GRATUITOS.has(d)));
}

async function leerCliente(bsale, id, avisos) {
  let c = null;
  try { c = await bsale(`/clients/${id}.json?expand=[contacts,addresses]`); }
  catch (err) { avisos.push('No se pudieron leer los datos de contacto en Bsale.'); return null; }
  let atributos = [];
  try { atributos = lista(await bsale(`/clients/${id}/attributes.json`)).map((a) => ({ nombre: limpio(a.name), valor: limpio(a.value) })).filter((a) => a.nombre && a.valor); }
  catch (err) { /* sin atributos adicionales */ }
  return {
    id, nombre: nombreDe(c), razonSocial: limpio(c.company), rut: limpio(c.code), giro: limpio(c.activity),
    direccion: limpio(c.address), comuna: limpio(c.municipality), ciudad: limpio(c.city), telefono: limpio(c.phone), email: limpio(c.email), nota: limpio(c.note),
    contactos: lista(c.contacts).map((x) => ({ nombre: nombreDe(x), email: limpio(x.email), telefono: limpio(x.phone) })).filter((x) => x.nombre || x.email || x.telefono),
    direcciones: lista(c.addresses).map((x) => ({ nombre: limpio(x.name), direccion: limpio(x.address), comuna: limpio(x.municipality), ciudad: limpio(x.city) })).filter((x) => x.direccion),
    atributos,
  };
}

async function leerDocumentos(bsale, id, hoy, avisos) {
  const fin = Math.floor(Date.parse(hoy + 'T23:59:59Z') / 1000) + 86400, ini = fin - ANIOS * 365 * 86400;
  const docs = [];
  try {
    for (let p = 0; p < PAGINAS_DOCUMENTOS; p++) {
      const r = await bsale(`/documents.json?clientid=${id}&emissiondaterange=[${ini},${fin}]&expand=[document_type,details]&limit=50&offset=${p * 50}`);
      const items = lista(r);
      docs.push(...items);
      if (items.length < 50) return docs;
    }
    avisos.push('Tiene más de 300 documentos: se muestran solo una parte.');
  } catch (err) { avisos.push('No se pudieron leer todas las facturas en Bsale.'); }
  return docs;
}

// Cuenta como documento de la ficha: ventas y notas de crédito vigentes (no notas de venta, pedidos, guías ni facturas de compra).
function claseDe(doc) {
  if (doc.state !== 0 || doc.cancellationStatus) return null;
  if (/factura\s+(de\s+)?compra/i.test(doc.document_type?.name || '')) return null;
  return clasificarDocumento(doc.document_type);
}

async function nombresDeProductos(sql, skus) {
  const nombres = new Map();
  if (!skus.length) return nombres;
  const consultas = [
    'SELECT c.sku, p.nombre FROM comparativo_catalogo c JOIN comparativo_productos p ON p.id = c.producto_id WHERE upper(c.sku) = ANY($1::text[])',
    'SELECT sku, nombre FROM ml_catalogo WHERE upper(sku) = ANY($1::text[])',
  ];
  for (const consulta of consultas) {
    try {
      const { rows } = await sql.query(consulta, [skus]);
      for (const r of rows) if (r.nombre && !nombres.has(String(r.sku).toUpperCase())) nombres.set(String(r.sku).toUpperCase(), limpio(r.nombre));
    } catch (err) { /* la tabla puede no existir todavía */ }
  }
  return nombres;
}

async function intentar(sql, consulta, valores) {
  try { return (await sql.query(consulta, valores)).rows; } catch (err) { return []; }
}

// ids: registros de Bsale del cliente (números). bsale(ruta) -> JSON. categoria(codigo, nombre) -> 'cargadores' | 'baterias' | ... | null.
export async function armarFicha({ sql, bsale, ids, categoria, hoy }) {
  const avisos = [];
  if (ids.length > MAX_IDS) { avisos.push(`Tiene ${ids.length} registros en Bsale: se leen solo ${MAX_IDS}.`); ids = ids.slice(0, MAX_IDS); }
  const clientes = (await Promise.all(ids.map((id) => leerCliente(bsale, id, avisos)))).filter(Boolean);
  const crudos = (await Promise.all(ids.map((id) => leerDocumentos(bsale, id, hoy, avisos)))).flat();
  const docs = [...new Map(crudos.map((d) => [d.id, d])).values()].map((d) => ({ d, clase: claseDe(d) })).filter((x) => x.clase);

  // Los documentos con muchas líneas llegan cortados: se completan aparte.
  const cortados = docs.filter(({ d }) => d.details?.next || Number(d.details?.count) > lista(d.details).length).slice(0, DETALLES_APARTE);
  await Promise.all(cortados.map(async ({ d }) => {
    try { d.details = await bsale(`/documents/${d.id}/details.json?limit=50&expand=[variant]`); }
    catch (err) { avisos.push('Algún documento muestra solo parte de sus productos.'); }
  }));

  const skuDe = (det) => limpio(det.variant?.code).toUpperCase();
  const nombres = await nombresDeProductos(sql, unicos(docs.flatMap(({ d }) => lista(d.details).map(skuDe))));

  const documentos = docs.map(({ d, clase }) => {
    const signo = clase === 'nc' ? -1 : 1;
    return {
      id: d.id, nc: clase === 'nc', tipo: limpio(d.document_type?.name), numero: d.number != null ? String(d.number) : '',
      fecha: fechaBsale(d.emissionDate), monto: signo * (Number(d.totalAmount) || 0),
      url: d.urlPublicView || d.urlPublicViewOriginal || d.urlPdf || '',
      productos: lista(d.details).map((det) => {
        const sku = skuDe(det), detalle = limpio(det.variant?.description || det.comment || det.note);
        const nombre = nombres.get(sku) || detalle || sku || 'Ítem';
        const unidades = Number(det.quantity) || 0;
        const bruto = det.totalAmount ?? (det.netAmount != null ? Number(det.netAmount) + Number(det.taxAmount || 0) : unidades * (Number(det.netUnitValue) || 0) * 1.19);
        return {
          sku, nombre, detalle: detalle && detalle !== nombre ? detalle : '', unidades: signo * unidades, monto: signo * (Number(bruto) || 0),
          categoria: categoria(sku, detalle) || categoria(sku, nombre) || 'otros',
        };
      }),
    };
  }).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || b.id - a.id);

  const categorias = new Map(), productos = new Map();
  for (const doc of documentos) {
    for (const p of doc.productos) {
      const cat = categorias.get(p.categoria) || { clave: p.categoria, nombre: NOMBRES_CATEGORIA[p.categoria] || 'Otros', unidades: 0, monto: 0 };
      cat.unidades += p.unidades; cat.monto += p.monto;
      categorias.set(p.categoria, cat);
      const clave = p.sku || p.nombre;
      const item = productos.get(clave) || { sku: p.sku, nombre: p.nombre, detalle: p.detalle, categoria: cat.nombre, unidades: 0, monto: 0, veces: 0, ultima: null };
      item.unidades += p.unidades; item.monto += p.monto;
      if (!doc.nc) { item.veces += 1; if (!item.ultima || doc.fecha > item.ultima) item.ultima = doc.fecha; }
      productos.set(clave, item);
    }
  }
  const ventas = documentos.filter((d) => !d.nc);
  const fechas = ventas.map((d) => d.fecha).filter(Boolean).sort();
  const resumen = {
    compras: ventas.length, total: documentos.reduce((s, d) => s + d.monto, 0), primera: fechas[0] || null, ultima: fechas[fechas.length - 1] || null, anios: ANIOS,
    categorias: [...categorias.values()].sort((a, b) => b.monto - a.monto),
    productos: [...productos.values()].filter((p) => p.unidades > 0).sort((a, b) => b.monto - a.monto),
  };

  const correos = unicos(clientes.flatMap((c) => [c.email, ...c.contactos.map((x) => x.email), ...c.atributos.map((a) => (a.valor.includes('@') ? a.valor : ''))]).map((e) => e.toLowerCase()));
  const fonos = unicos(clientes.flatMap((c) => [c.telefono, ...c.contactos.map((x) => x.telefono)]).map((t) => t.replace(/\D/g, '')).filter((t) => t.length >= 8).map((t) => t.slice(-9)));
  const idsTexto = ids.map(String);

  const cotizaciones = (await intentar(sql,
    'SELECT numero, fecha, monto, estado, url_cotizacion, vendedor_nombre FROM bsale_cotizaciones WHERE cliente_id = ANY($1::int[]) ORDER BY fecha DESC NULLS LAST LIMIT 30', [ids]))
    .map((r) => ({ numero: r.numero, fecha: r.fecha ? new Date(r.fecha).toISOString().slice(0, 10) : null, monto: Number(r.monto) || 0, estado: r.estado, url: r.url_cotizacion || '', vendedor: nombreDeVendedor(r.vendedor_nombre) }));
  const tickets = (await intentar(sql,
    `SELECT t.id, t.numero, t.tipo, t.estado, t.asunto, t.creado_en FROM tickets t JOIN tk_clientes c ON c.id = t.cliente_id
     WHERE c.bsale_client_id = ANY($1::text[]) OR lower(c.email) = ANY($2::text[]) ORDER BY t.creado_en DESC LIMIT 30`, [idsTexto, correos]))
    .map((r) => ({ id: r.id, numero: r.numero, tipo: r.tipo, estado: r.estado, asunto: limpio(r.asunto), creado: new Date(r.creado_en).toISOString().slice(0, 10) }));
  const chats = fonos.length ? await intentar(sql,
    `SELECT v.id, v.iniciada_en FROM whatsapp_conversaciones v JOIN whatsapp_contactos c ON c.id = v.contacto_id
     WHERE right(regexp_replace(coalesce(c.telefono, ''), '[^0-9]', '', 'g'), 9) = ANY($1::text[]) ORDER BY v.iniciada_en DESC LIMIT 1`, [fonos]) : [];

  return {
    clientes, sitios: sitiosDeCorreos(correos), documentos, resumen, cotizaciones, tickets,
    whatsapp: chats[0] ? { conversacionId: chats[0].id, fecha: new Date(chats[0].iniciada_en).toISOString().slice(0, 10) } : null,
    avisos: unicos(avisos),
  };
}
