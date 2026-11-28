// /lib/whatsapp-recordatorios.js
// "Recordatorios de hoy" del chat de WhatsApp: clientes con los que hablamos hoy, a quienes les dijimos que SÍ tenemos el producto y que no han vuelto a escribir.
// El equipo ve la lista, revisa el mensaje preparado (editable) y lo envía uno por uno. Nunca se envía nada solo.
// Todo lo que decide quién entra a la lista es puro y está probado (tests/whatsapp/recordatorios.test.js); las consultas y el envío viven en api/negocio.js
// (manejarWhatsappRecordatorios).
import { unaVez } from './una-vez.js';
import { PATRONES_OFERTA } from './whatsapp-oferta.js';

export const ESPERA_MINUTOS_DEFECTO = 120;   // desde nuestro último mensaje: antes de eso el cliente todavía puede estar leyéndolo o decidiendo
export const VENTANA_HORAS = 24;             // WhatsApp solo permite texto libre dentro de las 24 h del último mensaje del cliente
export const UN_RECORDATORIO_CADA_HORAS = 24; // a una misma conversación no se le insiste más de una vez por día (enviado o descartado)
export const TEXTO_MAX = 1000;

const RE_DISPONIBLE = new RegExp(PATRONES_OFERTA.disponible, 'i'); // "disponible", "en stock", "tenemos el/la/los/las", "hay stock"
// Si el mensaje también dice que NO hay (o es ambiguo: "esa no la tenemos, pero la otra sí"), no se le recuerda: lo revisa una persona.
const RE_NO_HAY = /\bno\s+(lo\s+|la\s+|los\s+|las\s+)?(tenemos|tengo|est[aá]\s+disponible|queda|quedan|contamos)|\bno\s+disponible|sin\s+stock|agotad|\bno\s+hay\s+(stock|disponibilidad|en\s+stock)|sin\s+disponibilidad/i;

// Los mensajes de la conversación, del más nuevo al más viejo: { direccion, texto, t (ms) }. Devuelve la tanda final de mensajes NUESTROS (hasta el último del
// cliente), del más viejo al más nuevo. Vacía si el último mensaje de la conversación es del cliente.
export function tandaFinalNuestra(mensajesNuevoAViejo) {
  const tanda = [];
  for (const m of mensajesNuevoAViejo || []) {
    if (m.direccion !== 'out') break;
    tanda.push(m);
  }
  return tanda.reverse();
}

// ¿Esta conversación entra a la lista? Devuelve { entra, motivo } (el motivo sirve para contar por qué otras no entraron).
//   mensajes: del más nuevo al más viejo.  ahora/ultimoClienteT/inicioDia: milisegundos.  yaRecordada: hubo un recordatorio (o descarte) en las últimas 24 h.
export function evaluarRecordatorio({ mensajes, ahora, ultimoClienteT, inicioDia, yaRecordada = false, esperaMinutos = ESPERA_MINUTOS_DEFECTO, cerrada = false, archivada = false, vendida = false }) {
  const tanda = tandaFinalNuestra(mensajes);
  if (!tanda.length) return { entra: false, motivo: 'ultimo_es_cliente' };
  if (cerrada || archivada || vendida) return { entra: false, motivo: 'cerrada_o_vendida' };
  const ultimo = tanda[tanda.length - 1];
  if (ultimo.t < inicioDia) return { entra: false, motivo: 'no_es_de_hoy' };
  const texto = tanda.map(m => m.texto || '').join('\n');
  if (!RE_DISPONIBLE.test(texto)) return { entra: false, motivo: 'no_dice_disponible' };
  if (RE_NO_HAY.test(texto)) return { entra: false, motivo: 'dice_que_no_hay' };
  if (yaRecordada) return { entra: false, motivo: 'ya_recordada' };
  if (ahora - ultimo.t < esperaMinutos * 60000) return { entra: false, motivo: 'esperando' };
  if (!ultimoClienteT || ahora - ultimoClienteT >= VENTANA_HORAS * 3600000) return { entra: false, motivo: 'fuera_de_ventana' };
  return { entra: true, motivo: 'ok', ultimo, textoOferta: texto };
}

// "Nathalia Tebre" -> "Nathalia". Los nombres de WhatsApp a veces son apodos, emojis o símbolos: si no parece un nombre se omite.
export function primerNombre(nombre) {
  const primero = String(nombre || '').trim().split(/\s+/)[0] || '';
  if (!/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ'´-]{2,20}$/.test(primero)) return '';
  return primero.charAt(0).toUpperCase() + primero.slice(1).toLowerCase();
}

// Producto que se le ofreció, en palabras cortas ("pantalla HP Pavilion 15"). Se arma con lo que detectó el análisis de la conversación.
export function descripcionProducto({ producto, marca, modelo }) {
  const partes = [producto, marca, modelo].map(p => String(p || '').trim()).filter(Boolean);
  const texto = partes.join(' ').replace(/\s+/g, ' ');
  return texto.length > 80 ? texto.slice(0, 80).trim() : texto;
}

// Mensaje preparado. Corto, cordial y sin prometer nada que no se haya dicho antes (ni reservas, ni plazos, ni descuentos).
export function armarMensajeRecordatorio({ nombre, producto, marca, modelo }) {
  const n = primerNombre(nombre);
  const prod = descripcionProducto({ producto, marca, modelo });
  const saludo = n ? `Hola ${n}, te escribimos de IndexStore.` : 'Hola, te escribimos de IndexStore.';
  const femenino = /^(pantalla|bater[ií]a|bisagra|fuente|memoria|placa|tapa|carcasa|tarjeta)/i.test(prod);
  const sobre = prod ? ` Quedamos en contacto por ${femenino ? 'la' : 'el'} ${prod}` : ' Quedamos en contacto por lo que estabas buscando';
  return `${saludo}${sobre} y queríamos recordarte que ${femenino ? 'la' : 'lo'} tenemos disponible. ¿Te gustaría que avancemos con tu pedido o tienes alguna duda?`.slice(0, TEXTO_MAX);
}

// Comienzo del día en Chile (00:00 hora de Santiago) como milisegundos, para saber qué es "de hoy". Se calcula con la zona horaria, sin sumar horas a mano.
export function inicioDiaChile(ahoraMs = Date.now()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ahoraMs)); // AAAA-MM-DD
  // 00:00 de ese día en Santiago: se prueba con los dos desfases posibles (-03 y -04) y se queda el que cae realmente en esa fecha a las 00:00
  for (const desfase of ['-03:00', '-04:00']) {
    const t = Date.parse(`${f}T00:00:00${desfase}`);
    const hora = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
    if (hora === '00:00' && dia === f) return t;
  }
  return Date.parse(`${f}T00:00:00-03:00`);
}

export function asegurarTablaRecordatorios(sql) {
  return unaVez('asegurarTablaRecordatorios', () => _asegurar(sql));
}
async function _asegurar(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_recordatorios (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      estado TEXT NOT NULL,            -- 'enviado' | 'descartado'
      texto TEXT,
      usuario TEXT,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_recordatorios_conv ON whatsapp_recordatorios (conversacion_id, creado_en DESC);`;
}
