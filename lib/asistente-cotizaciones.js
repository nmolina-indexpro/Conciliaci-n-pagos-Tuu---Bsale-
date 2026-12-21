// /lib/asistente-cotizaciones.js
// ═════════════════════════════════════════════════════════════════
// Herramienta del Asistente: ¿qué cotizaciones de Bsale quedaron vinculadas a una factura o boleta y cuáles no? (solo lectura)
//
// El vínculo REAL de Bsale (el que se ve en Documentos > Buscar > «Ver documentos relacionados») NO está en las referencias electrónicas (references.json solo trae
// las XML del SII). Está en las líneas: cuando se factura desde una cotización, cada línea del documento nuevo trae `relatedDetailId` = id de la línea de la
// cotización. Por eso se trae el período con `expand=[details]` y se cruzan esos ids (comprobado con la cotización 10023 -> factura 21183).
// El ERP (sincronización de Cotizaciones) vincula por «mismo cliente + monto + fecha», que es una aproximación; esto es el dato exacto.
// ═════════════════════════════════════════════════════════════════

const PAGINA_COTIZACIONES = 'cotizaciones-clientes.html';
const MAX_DIAS = 62;                 // ventana máxima de cotizaciones por consulta
const POR_PAGINA = 50;
const TANDA = 6;                     // páginas pedidas en paralelo a Bsale
const MAX_DOCUMENTOS = 2400;         // tope de documentos del período para cruzar (≈ 48 páginas)
const PLAZO_MS = 42000;              // la función de Vercel se corta a los 60 s
const MAX_LISTA = 40;

const txt = (v, max = 80) => String(v ?? '').trim().slice(0, max);
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaDeEpoch = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : null);   // emissionDate de Bsale = medianoche UTC del día
const epochDeFecha = (f, finDelDia = false) => Math.floor(Date.parse(`${f}T${finDelDia ? '23:59:59' : '00:00:00'}Z`) / 1000);
const nombreCliente = (c) => txt(c?.company || [c?.firstName, c?.lastName].filter(Boolean).join(' ') || '', 60) || 'Sin nombre';
const esFacturaOBoleta = (nombre) => /factura|boleta/i.test(nombre || '') && !/cr[eé]dito|d[eé]bito|compra/i.test(nombre || '');

async function pedirPaginas(bsale, rutaSinOffset, plazo) {
  const primera = await bsale('GET', `${rutaSinOffset}&limit=${POR_PAGINA}&offset=0`);
  const items = [...(primera.items || [])];
  const total = Number(primera.count) || items.length;
  const offsets = []; for (let o = POR_PAGINA; o < total; o += POR_PAGINA) offsets.push(o);
  if (total > MAX_DOCUMENTOS) return { items, total, truncado: true };
  for (let i = 0; i < offsets.length; i += TANDA) {
    if (Date.now() > plazo) return { items, total, truncado: true };
    const lote = await Promise.all(offsets.slice(i, i + TANDA).map((o) => bsale('GET', `${rutaSinOffset}&limit=${POR_PAGINA}&offset=${o}`)));
    for (const r of lote) items.push(...(r.items || []));
  }
  return { items, total, truncado: false };
}

async function cotizacionesVinculo(sql, a, ctx) {
  const bsale = ctx.deps?.bsale;
  if (!bsale) return { error: 'Falta la conexión con Bsale en el servidor.' };
  const hoy = ctx.hoy;
  const hasta = RE_FECHA.test(a.hasta || '') ? a.hasta : hoy;
  const desde = RE_FECHA.test(a.desde || '') ? a.desde : `${hasta.slice(0, 8)}01`;
  if (desde > hasta) return { error: 'La fecha «desde» es posterior a «hasta».' };
  if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > MAX_DIAS) return { error: `El período máximo es de ${MAX_DIAS} días por consulta.` };
  const estado = ['sin_factura', 'con_factura', 'todas'].includes(a.estado) ? a.estado : 'sin_factura';
  const plazo = Date.now() + PLAZO_MS;

  // 1) Cotizaciones del período (con sus líneas)
  const tipos = await bsale('GET', '/document_types.json?limit=50');
  const tipoCot = (tipos.items || []).find((t) => /cotizaci[oó]n/i.test(t.name || ''));
  if (!tipoCot) return { error: 'No encontré el tipo de documento «Cotización» en Bsale.' };
  const buffer = 12 * 3600;
  const rango = `[${epochDeFecha(desde) - buffer},${epochDeFecha(hasta, true) + buffer}]`;
  const cot = await pedirPaginas(bsale, `/documents.json?documenttypeid=${tipoCot.id}&emissiondaterange=${rango}&expand=[client,details]`, plazo);
  if (cot.truncado) return { error: 'Son demasiadas cotizaciones para revisar de una vez: acorta el período.' };
  const cotizaciones = cot.items.filter((d) => {
    const f = fechaDeEpoch(d.emissionDate); return f >= desde && f <= hasta;
  });
  const anuladas = cotizaciones.filter((d) => d.state !== 0).length;
  const vivas = cotizaciones.filter((d) => d.state === 0);
  if (!vivas.length) return { desde, hasta, total_cotizaciones: 0, aviso: 'No hay cotizaciones vigentes en ese período.' };

  // 2) Documentos emitidos desde la primera cotización hasta hoy: el que se generó desde una cotización trae relatedDetailId
  const primera = vivas.reduce((m, d) => Math.min(m, d.emissionDate), Infinity);
  const rangoDocs = `[${primera - buffer},${epochDeFecha(hoy, true) + buffer}]`;
  const docs = await pedirPaginas(bsale, `/documents.json?emissiondaterange=${rangoDocs}&expand=[document_type,client,details]`, plazo);
  if (docs.truncado) return { error: `Para cruzar hay que revisar ${docs.total} documentos desde la primera cotización y es demasiado para una consulta: acorta el período (por ejemplo, un mes).` };

  const origen = new Map();                          // id de línea de la cotización -> documento que se generó desde ella
  const porCliente = new Map();                      // cliente -> ventas (factura/boleta) del período
  for (const d of docs.items) {
    if (d.state !== 0 || d.cancellationStatus) continue;
    if (d.document_type?.id === tipoCot.id) continue;
    const info = { tipo: txt(d.document_type?.name, 40), numero: d.number != null ? String(d.number) : '', monto: Math.round(Number(d.totalAmount) || 0), fecha: fechaDeEpoch(d.emissionDate) };
    for (const l of (d.details?.items || [])) if (Number(l.relatedDetailId) > 0 && !origen.has(Number(l.relatedDetailId))) origen.set(Number(l.relatedDetailId), info);
    if (d.client?.id && esFacturaOBoleta(info.tipo)) (porCliente.get(d.client.id) || porCliente.set(d.client.id, []).get(d.client.id)).push(info);
  }

  // 3) Cruce
  const filas = vivas.map((d) => {
    const lineas = (d.details?.items || []).map((l) => Number(l.id));
    const vistos = new Map();
    for (const id of lineas) { const o = origen.get(id); if (o) vistos.set(`${o.tipo}|${o.numero}`, o); }
    const asociados = [...vistos.values()];
    const f = fechaDeEpoch(d.emissionDate);
    const compraPosterior = d.client?.id ? (porCliente.get(d.client.id) || []).filter((v) => v.fecha >= f).length : 0;
    return {
      numero: d.number != null ? String(d.number) : '', fecha: f, cliente: nombreCliente(d.client), monto: Math.round(Number(d.totalAmount) || 0),
      vinculada: asociados.length > 0, documentos: asociados.map((o) => `${o.tipo} ${o.numero} (${o.fecha}, $${o.monto.toLocaleString('es-CL')})`),
      // Sin vínculo pero el cliente sí tiene facturas/boletas desde esa fecha: puede haberse facturado desde OTRA cotización del mismo cliente
      cliente_con_compras_posteriores: asociados.length ? undefined : compraPosterior,
    };
  }).sort((x, y) => (y.fecha > x.fecha ? 1 : y.fecha < x.fecha ? -1 : Number(y.numero) - Number(x.numero)));

  const con = filas.filter((f) => f.vinculada), sin = filas.filter((f) => !f.vinculada);
  const elegidas = estado === 'con_factura' ? con : estado === 'sin_factura' ? sin : filas;
  return {
    desde, hasta, total_cotizaciones: filas.length, con_factura: con.length, sin_factura: sin.length, anuladas_omitidas: anuladas,
    monto_sin_factura: sin.reduce((s, f) => s + f.monto, 0),
    sin_factura_con_compras_posteriores_del_cliente: sin.filter((f) => f.cliente_con_compras_posteriores > 0).length,
    lista: elegidas.slice(0, MAX_LISTA), lista_completa: elegidas.length <= MAX_LISTA, mostrando: estado,
    nota: 'Vínculo exacto de Bsale (el mismo de «Ver documentos relacionados»). «Sin factura» = no se generó ningún documento desde esa cotización; puede estar sin facturar o haberse facturado desde otra cotización del mismo cliente (ver cliente_con_compras_posteriores).',
  };
}

export const HERRAMIENTAS_COTIZACIONES = [{
  nombre: 'cotizaciones_vinculo',
  paginas: [PAGINA_COTIZACIONES],
  etiqueta: 'cotizaciones vinculadas',
  ejemplo: '¿Cuántas cotizaciones de diciembre no tienen factura asociada?',
  declaracion: {
    name: 'cotizaciones_vinculo',
    description: 'Cuenta y lista las cotizaciones de Bsale de un período que quedaron vinculadas (o no) a una factura o boleta, usando el vínculo exacto de Bsale («documentos relacionados»). Úsala para preguntas como «¿cuántas cotizaciones no se facturaron?» o «¿qué cotizaciones de este mes sí se facturaron?». Período máximo 62 días; por defecto, el mes en curso. No entrega costos ni datos de contacto.',
    parameters: { type: 'OBJECT', properties: {
      desde: { type: 'STRING', description: 'Fecha inicial de emisión de la cotización, AAAA-MM-DD (por defecto, el día 1 del mes de «hasta»).' },
      hasta: { type: 'STRING', description: 'Fecha final, AAAA-MM-DD (por defecto, hoy).' },
      estado: { type: 'STRING', enum: ['sin_factura', 'con_factura', 'todas'], description: 'Qué cotizaciones listar (los totales siempre se entregan completos). Por defecto sin_factura.' },
    } },
  },
  ejecutar: cotizacionesVinculo,
}];
