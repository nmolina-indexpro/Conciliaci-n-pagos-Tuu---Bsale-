// /lib/atencion-etiqueta.js
// "Leer etiqueta" de Atención en mesón: Gemini lee la foto de la etiqueta del notebook o del cargador y devuelve con qué buscar.
// La foto no se guarda ni se anota en ningún registro, y no se transcribe el número de serie.
import ATENCION from '../public/atencion-calculo.js';

export const PROMPT_ETIQUETA = `Lees fotos de etiquetas en una tienda de repuestos de notebooks. La foto puede ser la etiqueta de un notebook (normalmente en la base) o la de un cargador.
- tipo: «notebook», «cargador» u «otro» (si no es ninguna de las dos o no se lee).
- marca y modelo: el nombre comercial tal como está escrito (por ejemplo «240 G6», «Inspiron 15 3511», «X540U»). En un cargador, deja modelo vacío.
- numero_parte: el número de producto o de parte, si está.
- voltaje, amperaje y potencia: solo si aparecen. En un cargador usa SIEMPRE la SALIDA (output), nunca la entrada de 100-240V; si hay varias salidas, la de mayor voltaje.
Nunca transcribas números de serie, service tag, IMEI ni códigos de garantía. Si no estás seguro de un dato, déjalo vacío: no adivines.`;

export const HERRAMIENTA_ETIQUETA = {
  name: 'leer_etiqueta',
  description: 'Datos leídos de la etiqueta de un notebook o de un cargador',
  input_schema: {
    type: 'object',
    properties: {
      tipo: { type: 'string', enum: ['notebook', 'cargador', 'otro'] },
      marca: { type: 'string' }, modelo: { type: 'string' }, numero_parte: { type: 'string' },
      voltaje: { type: 'string' }, amperaje: { type: 'string' }, potencia: { type: 'string' },
    },
    required: ['tipo'],
  },
};

const texto = (v, largo) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, largo);
// «19,5 V» -> '19.5'. Fuera de rango (por ejemplo la entrada de 100-240V) no sirve.
function medida(v, min, max) {
  const n = parseFloat(String(v ?? '').replace(',', '.').match(/\d+(?:[.,]\d+)?/)?.[0]);
  return n >= min && n <= max ? String(n) : '';
}

export function limpiarLectura(r) {
  const tipo = ['notebook', 'cargador'].includes(r?.tipo) ? r.tipo : 'otro';
  const marca = texto(r?.marca, 30), modelo = tipo === 'cargador' ? '' : texto(r?.modelo, 60);
  const conMarca = modelo && marca && !ATENCION.palabras(modelo).includes(ATENCION.palabras(marca)[0]) ? `${marca} ${modelo}` : modelo;
  return {
    tipo, marca, modelo,
    equipo: ATENCION.palabrasDeBusqueda(conMarca).length ? conMarca : '',
    parte: texto(r?.numero_parte, 30),
    volt: medida(r?.voltaje, 5, 24), amp: medida(r?.amperaje, 0.5, 20), watt: medida(r?.potencia, 10, 400),
  };
}

const MAX_IMAGEN = 4_000_000; // caracteres en base64; la página la reduce antes de enviarla

// leerImagen({ sistema, herramienta, mediaType, datos }) -> argumentos que devolvió la IA.
export async function leerEtiqueta(imagen, leerImagen) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(imagen || '').length <= MAX_IMAGEN ? String(imagen || '') : '');
  if (!m) return { error: 'No llegó una foto válida. Vuelve a tomarla.' };
  if (!leerImagen) return { error: 'La lectura de etiquetas no está configurada en el servidor.' };
  try {
    return limpiarLectura(await leerImagen({ sistema: PROMPT_ETIQUETA, herramienta: HERRAMIENTA_ETIQUETA, mediaType: m[1], datos: m[2] }));
  } catch (err) {
    console.warn('[atencion-etiqueta]', String(err?.message || err).slice(0, 300));
    return { error: 'No se pudo leer la etiqueta. Intenta de nuevo o escribe el modelo a mano.' };
  }
}
