// /lib/mailing/csv.js
// Lector de CSV mínimo (comillas, comas/punto y coma/tab, BOM, saltos de línea de Windows) y mapeo de columnas de las exportaciones de Zoho Campaigns.

export function parsearCsv(texto) {
  let t = String(texto ?? '');
  if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
  if (!t.trim()) return [];
  // Separador: el más frecuente en la primera línea (fuera de comillas basta con contar la cabecera).
  const primera = t.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].map(c => [c, primera.split(c).length - 1]).sort((a, b) => b[1] - a[1])[0][0];

  // Reglas de comillas (RFC 4180 con tolerancia a archivos reales, p. ej. «Pantalla 15" HD» dentro de un campo):
  //  - un campo es «entre comillas» solo si la comilla está AL COMIENZO del campo y existe un cierre válido (una comilla seguida de separador, salto de línea o fin);
  //  - dentro, «""» es una comilla; una comilla en medio de un campo normal es texto;
  //  - si una comilla de apertura no tiene cierre en MAX_CAMPO caracteres, se trata como texto. Una comilla suelta nunca puede juntar filas.
  const n = t.length;
  const cierreValido = j => { const c = t[j + 1]; return c === undefined || c === sep || c === '\n' || c === '\r'; };
  const buscarCierre = desde => {
    for (let j = desde; j < n && j - desde < MAX_CAMPO; j++) {
      if (t[j] !== '"') continue;
      if (t[j + 1] === '"') { j++; continue; }
      if (cierreValido(j)) return j;
    }
    return -1;
  };

  const filas = [];
  let fila = [];
  let campo = '';
  let enInicio = true; // estamos al comienzo de un campo (inicio de línea o justo después de un separador)
  let i = 0;
  while (i < n) {
    const c = t[i];
    if (enInicio && c === '"') {
      const cierre = buscarCierre(i + 1);
      if (cierre >= 0) { campo = t.slice(i + 1, cierre).replace(/""/g, '"'); i = cierre + 1; enInicio = false; continue; }
    }
    if (c === sep) { fila.push(campo); campo = ''; enInicio = true; i++; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      fila.push(campo); campo = '';
      if (fila.some(v => v.trim() !== '')) filas.push(fila);
      fila = []; enInicio = true; i++; continue;
    }
    campo += c; enInicio = false; i++;
  }
  fila.push(campo);
  if (fila.some(v => v.trim() !== '')) filas.push(fila);
  return filas;
}

export const MAX_CAMPO = 5000;

const quitarTildes = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
export const clave = s => quitarTildes(String(s ?? '')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Nombres de columna aceptados (inglés de Zoho y español), ya pasados por clave().
const ALIAS = {
  email: ['email', 'contact email', 'email address', 'correo', 'correo electronico', 'e mail', 'mail'],
  first_name: ['first name', 'firstname', 'nombre', 'nombres'],
  last_name: ['last name', 'lastname', 'apellido', 'apellidos'],
  company_name: ['company', 'company name', 'empresa', 'razon social'],
  company_rut: ['rut empresa', 'company rut', 'rut de la empresa'], // el «RUT» suelto de Zoho es de la persona o de la empresa según el contacto: pasa a atributos (rut)
  business_line: ['business line', 'linea de negocio', 'linea'],
  tags: ['tags', 'etiquetas'],
  reason: ['reason', 'motivo', 'razon', 'type', 'tipo', 'bounce type', 'status', 'estado'],
  detail: ['detail', 'detalle', 'comment', 'comentario'],
  consent_at: ['consent date', 'fecha de consentimiento', 'added time', 'created time', 'fecha de alta', 'hora de la adicion'],
};

// Columnas que no son campos propios pero conviene guardar con un nombre estable en `attributes` (sirven para segmentar: comuna, región, giro…).
const ATRIBUTOS = {
  'region': 'region', 'comuna': 'comuna', 'city': 'ciudad', 'ciudad': 'ciudad', 'giro': 'giro', 'rut': 'rut',
  'phone': 'telefono', 'telefono': 'telefono', 'mobile': 'movil', 'movil': 'movil', 'cod telefono': 'cod_telefono',
  'contact score': 'puntuacion_zoho', 'puntuacion del contacto': 'puntuacion_zoho', 'subscribed topics': 'temas_zoho', 'title': 'titulo_zoho', 'job title': 'cargo', 'cargo': 'cargo',
};

// Para cada campo se prueban sus alias EN ORDEN DE PRIORIDAD (no en el orden de las columnas del archivo).
export function mapearColumnas(cabecera) {
  const idx = {};
  const claves = cabecera.map(clave);
  for (const [campo, alias] of Object.entries(ALIAS)) {
    for (const a of alias) {
      const i = claves.indexOf(a);
      if (i >= 0) { idx[campo] = i; break; }
    }
  }
  return idx;
}

// Devuelve [{ email, first_name, ..., extra: {columna: valor} }] a partir del texto CSV. Las columnas no reconocidas van a `extra` (terminan en attributes).
export function leerFilasCsv(texto) {
  const filas = parsearCsv(texto);
  if (filas.length < 2) return { columnas: {}, filas: [], error: filas.length ? null : 'El archivo está vacío' };
  const cab = filas[0];
  const columnas = mapearColumnas(cab);
  if (columnas.email === undefined) return { columnas, filas: [], error: 'No se encontró la columna del correo (Email / Contact Email / Correo)' };
  const usadas = new Set(Object.values(columnas));
  const salida = [];
  for (let n = 1; n < filas.length; n++) {
    const f = filas[n];
    const o = { linea: n + 1, extra: {} };
    for (const [campo, i] of Object.entries(columnas)) o[campo] = (f[i] ?? '').trim();
    cab.forEach((nombre, i) => {
      const v = (f[i] ?? '').trim();
      if (!usadas.has(i) && v && v !== '--' && nombre.trim()) o.extra[ATRIBUTOS[clave(nombre)] || nombre.trim().slice(0, 60)] = v.slice(0, 300);
    });
    salida.push(o);
  }
  return { columnas, filas: salida, error: null };
}
