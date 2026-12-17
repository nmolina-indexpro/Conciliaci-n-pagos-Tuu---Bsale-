// /lib/codigo-referencia.js
// ══════════════════════════════════════════════════════════════════════
// Código de referencia interno «(ref ABC123)» de los mensajes de WhatsApp.
// ══════════════════════════════════════════════════════════════════════
// Los botones de WhatsApp del sitio (widget, landings) agregan al final del mensaje del cliente un código corto «(ref ABC123)»: es NUESTRA clave para unir ese toque con la
// conversación y saber de qué página y anuncio llegó. No es un dato del cliente ni de su equipo (no es un modelo, un pedido, un código de producto ni un caso).
// REGLA PERMANENTE (pedido del usuario, 17-dic-2026): el bot y la IA nunca toman ese código como información de la conversación. Caso real: el cliente mandó
// «Mi notebook es (marca y modelo): (ref ZBXPKV)» y el bot respondió «para tu equipo (ref ZBXPKV)», como si fuera el modelo.
// Por eso todo texto que se le muestra a la IA pasa por quitarCodigoReferencia, y todo lo que ella escribe también (por si lo repitiera).
// El mensaje guardado en la base NO se toca: el vínculo con el toque del sitio sigue leyendo el código ahí.

// Con paréntesis (como lo agrega el sitio): «(ref ABC123)», «( ref: ABC-123 )», «(ref M-ABC123)».
const CON_PARENTESIS = /\(\s*ref\b[\s:#.-]*[A-Za-z0-9-]{4,10}\s*\)/gi;
// Sin paréntesis (el cliente los borró): «ref ABC123». Solo la forma exacta (6 letras o números en mayúscula) para no tocar una frase como «ref pantalla».
const SUELTO = /\b[Rr][Ee][Ff][\s:#.-]{1,3}[A-Z0-9]{6}\b/g;

export function tieneCodigoReferencia(texto) {
  const t = String(texto ?? '');
  return new RegExp(CON_PARENTESIS.source, 'i').test(t) || new RegExp(SUELTO.source).test(t);
}

// Devuelve el texto sin el código, con los espacios y la puntuación ordenados (los saltos de línea se conservan).
export function quitarCodigoReferencia(texto) {
  const t = String(texto ?? '');
  const sin = t.replace(CON_PARENTESIS, ' ').replace(SUELTO, ' ');
  if (sin === t) return t;
  return sin
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}
