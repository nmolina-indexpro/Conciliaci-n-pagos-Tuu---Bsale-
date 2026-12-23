// /lib/tickets-aviso-estado.js
// Texto del correo que recibe el CLIENTE cuando cambia el estado de su ticket (no el responsable ni el equipo). Solo texto y reglas: sin base de datos ni red.
// Se avisa en Soporte TI, Servicio técnico y Postventa. Los leads de venta no (incluyen carritos abandonados: gente que nunca abrió un ticket).

export const TIPOS_CON_AVISO = ['soporte_ti', 'servicio_tecnico', 'postventa'];
// Direcciones a las que no tiene sentido escribir solos (avisos, rebotes, buzones automáticos). La usan también los acuses de recibo.
export const REMITENTE_AUTOMATICO = /(no[._-]?reply|do[._-]?not[._-]?reply|no[._-]?responder|mailer-daemon|postmaster|bounce|notifications?|notificaciones|newsletter|mailing)[^@]*@|@([^@]+\.)?zohodesk\.com$/i;

// Cómo se le nombra al cliente cada estado que no cierra (los nombres internos como "Designado" no le dicen nada).
const ESTADOS_CLIENTE = {
  soporte_ti: {
    abierto: ['Abierto', 'Está abierto y en revisión.'],
    en_desarrollo: ['En desarrollo', 'Estamos trabajando en tu solicitud.'],
    en_espera: ['En espera', 'Quedó en espera. Si te pedimos algún dato o antecedente, envíanoslo respondiendo este correo.'],
  },
  postventa: {
    abierto: ['En revisión', 'Está abierto y en revisión.'],
    designado: ['Asignado a un ejecutivo', 'Un ejecutivo ya está revisando tu caso.'],
    por_transferir: ['Devolución en proceso', 'La devolución de tu dinero quedó en proceso de transferencia.'],
  },
  servicio_tecnico: {
    abierto: ['Recibido', 'Está abierta y en revisión.'],
    designado: ['Asignado a un técnico', 'Un técnico ya está a cargo de tu equipo.'],
    extension: ['Plazo extendido', 'El servicio necesita más tiempo del previsto.'],
    por_retirar: ['Listo para retiro', 'Tu equipo está listo para que lo retires.'],
  },
};

// { tipo, numero, numeroOs, asunto, nombre, anterior: {clave, cierra}, nuevo: {clave, cierra}, firma } -> { asunto, cuerpo } | null (no corresponde avisar)
export function textoAvisoEstado({ tipo, numero, numeroOs = null, asunto, nombre, anterior, nuevo, firma }) {
  if (!TIPOS_CON_AVISO.includes(tipo) || !nuevo || anterior?.clave === nuevo.clave) return null;
  const esOrden = tipo === 'servicio_tecnico' && numeroOs;
  const cosa = esOrden ? `orden de servicio N° ${numeroOs}` : 'ticket';
  const tu = `Tu ${cosa}${esOrden ? ` (ticket #${numero})` : ` #${numero}`}`;
  const resumen = String(asunto || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cita = resumen ? ` («${resumen}»)` : '';

  let titulo, parrafos;
  if (nuevo.cierra) {
    const art = esOrden ? 'la' : 'lo';
    if (tipo === 'servicio_tecnico' && nuevo.clave === 'entregado') {
      titulo = `Cerramos tu ${cosa}`;
      parrafos = [`Registramos la entrega de tu equipo y cerramos tu ${cosa}${cita}.`, 'Si tienes alguna duda o problema con el servicio, responde este correo y lo revisaremos.'];
    } else if (nuevo.clave === 'abandonado') {
      titulo = `Cerramos tu ${cosa}`;
      parrafos = [`${tu}${cita} se cerró porque no recibimos respuesta.`, `Si aún lo necesitas, responde este correo y ${art} volveremos a abrir.`];
    } else {
      titulo = `Cerramos tu ${cosa}`;
      parrafos = [`${tu}${cita} fue ${esOrden ? 'cerrada' : 'cerrado'}.`, `Si necesitas algo más o el problema continúa, responde este correo y ${art} volveremos a abrir.`];
    }
  } else {
    const [etiqueta, detalle] = ESTADOS_CLIENTE[tipo]?.[nuevo.clave] || [nuevo.etiqueta || nuevo.clave, ''];
    if (anterior?.cierra) {
      titulo = `Reabrimos tu ${cosa}`;
      parrafos = [`${tu}${cita} fue ${esOrden ? 'reabierta' : 'reabierto'}. Estado actual: ${etiqueta}.`, detalle];
    } else {
      titulo = `Tu ${cosa} cambió de estado: ${etiqueta}`;
      parrafos = [`${tu}${cita} cambió a «${etiqueta}».`, detalle];
    }
    parrafos.push('Si quieres agregar información, responde este correo sin cambiar el asunto.');
  }

  const saludo = nombre && !nombre.includes('@') ? `Hola ${String(nombre).trim().slice(0, 60)}:` : 'Hola:';
  return {
    asunto: `${titulo} [#${numero}]${resumen ? `: ${resumen}` : ''}`.slice(0, 220), // el [#N] va primero: así la respuesta vuelve a este ticket
    cuerpo: [saludo, ...parrafos.filter(Boolean), 'Este es un aviso automático.', `--\n${firma}`].join('\n\n'),
  };
}
