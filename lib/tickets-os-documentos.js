// /lib/tickets-os-documentos.js
// Boletas y facturas de una orden de servicio, para saber qué se cobró por cada equipo. Una orden puede tener varias (el diagnóstico y la reparación
// se suelen cobrar por separado). Para pasar la orden a "Entregado" o "Cerrado" hay que tener al menos una, o decir por qué no hubo cobro.
// La búsqueda en Bsale llega inyectada (`buscarDocumento(numero, 'BO'|'FA')`): sin red acá, para poder probarlo.

export const MOTIVOS_SIN_COBRO = [
  { clave: 'garantia', etiqueta: 'Garantía' },
  { clave: 'presupuesto_rechazado', etiqueta: 'Presupuesto rechazado, no se cobró' },
  { clave: 'sin_solucion', etiqueta: 'Sin solución, no se cobró' },
  { clave: 'cortesia', etiqueta: 'Cortesía' },
  { clave: 'otro', etiqueta: 'Otro (explicar en un comentario)' },
];
export const ESTADOS_QUE_EXIGEN_DOCUMENTO = ['entregado', 'cerrado'];
export const MENSAJE_FALTA_DOCUMENTO = 'Para entregar o cerrar la orden agrega la boleta o factura, o indica en «Sin cobro» por qué no se cobró';

const TIPOS_DOCUMENTO = { boleta: { prefijo: 'BO', nombre: 'Boleta' }, factura: { prefijo: 'FA', nombre: 'Factura' } };

export const motivoSinCobro = (v) => (MOTIVOS_SIN_COBRO.some((m) => m.clave === v) ? v : null);
const documentosDe = (orden) => (Array.isArray(orden?.documentos) ? orden.documentos : []);
export const faltaDocumento = (orden, motivoNuevo = null) => !documentosDe(orden).length && !motivoSinCobro(motivoNuevo || orden?.sin_cobro);

export async function leerCobroOrden(sql, ticketId) {
  const { rows } = await sql.query('SELECT documentos, sin_cobro FROM tk_ordenes_servicio WHERE ticket_id = $1', [ticketId]);
  return rows[0] || null;
}

function identificar(b) {
  const tipo = TIPOS_DOCUMENTO[String(b?.tipo || '')] ? String(b.tipo) : null;
  const crudo = String(b?.numero ?? '').trim();
  const numero = /^\d{1,10}$/.test(crudo) ? String(Number(crudo)) : null;
  return { tipo, numero };
}

// Devuelve { ok, evento, aviso } o { error, status }. El evento lo registra quien llama.
export async function agregarDocumento(sql, ticketId, b, { buscarDocumento, autor } = {}) {
  const orden = await leerCobroOrden(sql, ticketId);
  if (!orden) return { error: 'El ticket no tiene una orden de servicio', status: 400 };
  const { tipo, numero } = identificar(b);
  if (!tipo) return { error: 'Indica si es boleta o factura', status: 400 };
  if (!numero || numero === '0') return { error: 'Escribe solo el número del documento', status: 400 };
  const { nombre, prefijo } = TIPOS_DOCUMENTO[tipo];
  const lista = documentosDe(orden);
  if (lista.some((d) => d.tipo === tipo && d.numero === numero)) return { error: `La ${nombre.toLowerCase()} N° ${numero} ya está en esta orden`, status: 409 };

  const avisos = [];
  let doc = null;
  if (buscarDocumento) {
    try {
      doc = await buscarDocumento(numero, prefijo);
      if (!doc) return { error: `En Bsale no existe una ${nombre.toLowerCase()} con el N° ${numero}. Revisa el número y el tipo.`, status: 404 };
      if (doc.anulado) return { error: `La ${nombre.toLowerCase()} N° ${numero} está anulada en Bsale`, status: 400 };
    } catch {
      doc = null;
      avisos.push('No se pudo confirmar en Bsale: se guardó sin verificar');
    }
  } else avisos.push('Bsale no está configurado en el servidor: se guardó sin verificar');

  const nuevo = {
    tipo, numero, verificado: !!doc, bsale_id: doc?.id || null, fecha: doc?.fecha || null, total: doc?.total || null, url: doc?.url || null,
    agregado_por: autor?.nombre || null, agregado_en: new Date().toISOString(),
  };
  const { rows: otras } = await sql.query('SELECT numero_os FROM tk_ordenes_servicio WHERE ticket_id <> $1 AND documentos @> $2::jsonb LIMIT 3', [ticketId, JSON.stringify([{ tipo, numero }])]);
  if (otras.length) avisos.push(`Ojo: este documento también está en la orden N° ${otras.map((o) => o.numero_os).join(', ')}`);
  // Con un documento ya hubo cobro: se borra el motivo "sin cobro" que hubiera.
  await sql.query('UPDATE tk_ordenes_servicio SET documentos = $2::jsonb, sin_cobro = NULL WHERE ticket_id = $1', [ticketId, JSON.stringify([...lista, nuevo])]);
  return { ok: true, evento: `${nombre} N° ${numero} agregada a la orden${doc ? ' (verificada en Bsale)' : ''}`, aviso: avisos.join('. ') || null };
}

export async function quitarDocumento(sql, ticketId, b) {
  const orden = await leerCobroOrden(sql, ticketId);
  const { tipo, numero } = identificar(b);
  const lista = documentosDe(orden);
  const queda = lista.filter((d) => !(d.tipo === tipo && d.numero === numero));
  if (queda.length === lista.length) return { error: 'Ese documento no está en la orden', status: 404 };
  await sql.query('UPDATE tk_ordenes_servicio SET documentos = $2::jsonb WHERE ticket_id = $1', [ticketId, JSON.stringify(queda)]);
  return { ok: true, evento: `${TIPOS_DOCUMENTO[tipo].nombre} N° ${numero} quitada de la orden` };
}
