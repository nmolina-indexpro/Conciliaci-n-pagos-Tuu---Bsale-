// /lib/mailing/cupon-datos.js  (parte pura de cupones.js: validación, textos y marcadores; sin Shopify ni base de datos)
// Cupón de descuento por campaña de Mailing. La plantilla trae el bloque «cupon» con la configuración por defecto (tipo, valor, vigencia, compra mínima); cada campaña
// guarda su propio cupón (mk_campaigns.cupon) y el código real se crea en Shopify con «Crear cupón»: un código por campaña, para todo el catálogo.
//   descuento: 'porcentaje' (valor = 1 a 90), 'monto' (valor = pesos chilenos) o 'envio' (envío gratis, sin valor).
//   El código se crea con 1 uso por cliente, vigencia hasta la fecha elegida (fin del día en Chile), compra mínima y límite de usos opcionales.
// En un correo con HTML propio se pueden usar {{cupon_codigo}}, {{cupon_descuento}} y {{cupon_vence}}: se reemplazan al preparar el envío (aplicarCupon).

import { randomInt } from 'node:crypto';

export const DESCUENTOS = ['porcentaje', 'monto', 'envio'];
export const MAX_PORCENTAJE = 90;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para que se pueda leer y copiar sin errores
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const entero = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : NaN; };
const miles = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export function hoyChile(ahora = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ahora));
}
export function sumarDias(fecha, dias) {
  const d = new Date(fecha + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10);
}
export function fechaLarga(fecha) {
  if (!FECHA.test(String(fecha || ''))) return '';
  const [a, m, d] = fecha.split('-').map(Number); return `${d} de ${MESES[m - 1]} de ${a}`;
}
// Instante (ISO, UTC) en que termina esa fecha en Chile (23:59:59 con el desfase que tenga Chile ese día).
export function finDeDiaChile(fecha) {
  const ref = new Date(fecha + 'T12:00:00Z');
  const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', timeZoneName: 'shortOffset' }).formatToParts(ref);
  const m = /GMT([+-]\d+)/.exec(partes.find(p => p.type === 'timeZoneName')?.value || '');
  const horas = m ? parseInt(m[1], 10) : -3;
  return new Date(Date.parse(fecha + 'T23:59:59Z') - horas * 3600_000).toISOString();
}

export function generarCodigo(prefijo = 'MAIL') {
  let s = ''; for (let i = 0; i < 5; i++) s += ALFABETO[randomInt(ALFABETO.length)];
  return `${prefijo}-${s}`;
}

// Texto del descuento: «10% de descuento en todo el catálogo», «$5.000 de descuento…» o «Envío gratis en tu compra».
export function descripcionCupon(c) {
  if (c?.descuento === 'envio') return 'Envío gratis en tu compra';
  if (c?.descuento === 'monto') return `$${miles(c.valor || 0)} de descuento en todo el catálogo`;
  return `${Math.round(c?.valor || 0)}% de descuento en todo el catálogo`;
}
export function condicionesCupon(c, { fechaVence } = {}) {
  const t = [];
  const vence = c?.vence || fechaVence;
  if (vence) t.push(`Válido hasta el ${fechaLarga(vence)}`); else if (c?.dias) t.push(`Válido por ${c.dias} días desde el envío`);
  if (c?.minimo > 0) t.push(`compra mínima $${miles(c.minimo)}`);
  t.push('1 uso por cliente');
  return t.join(' · ');
}

// Configuración del cupón de una campaña. `existente` = cupón ya guardado: si ya se creó en Shopify no se puede cambiar (se desactiva y se crea otro).
// Devuelve { cupon } o { error }.
export function normalizarCupon(entrada, { ahora = Date.now(), existente = null } = {}) {
  if (existente?.shopify_id) return { cupon: existente };
  const e = entrada || {};
  const descuento = String(e.descuento || '');
  if (!DESCUENTOS.includes(descuento)) return { error: 'Elige el tipo de descuento del cupón (porcentaje, monto o envío gratis)' };
  const c = { descuento };
  if (descuento === 'porcentaje') {
    const v = entero(e.valor);
    if (!(v >= 1 && v <= MAX_PORCENTAJE)) return { error: `El porcentaje del cupón debe estar entre 1 y ${MAX_PORCENTAJE}` };
    c.valor = v;
  } else if (descuento === 'monto') {
    const v = entero(e.valor);
    if (!(v >= 100 && v <= 10_000_000)) return { error: 'El monto del cupón debe estar entre $100 y $10.000.000' };
    c.valor = v;
  }
  const codigo = String(e.codigo || '').trim().toUpperCase();
  if (codigo) {
    if (!/^[A-Z0-9_-]{3,24}$/.test(codigo)) return { error: 'El código solo puede tener letras, números, guion y guion bajo (3 a 24 caracteres)' };
    c.codigo = codigo;
  }
  const hoy = hoyChile(ahora);
  if (e.vence) {
    if (!FECHA.test(String(e.vence))) return { error: 'La fecha de vencimiento del cupón no es válida' };
    if (e.vence < hoy) return { error: 'La fecha de vencimiento del cupón ya pasó' };
    c.vence = String(e.vence);
  } else {
    const d = e.dias === undefined || e.dias === '' ? 7 : entero(e.dias);
    if (!(d >= 1 && d <= 365)) return { error: 'La vigencia del cupón debe ser de 1 a 365 días' };
    c.dias = d;
  }
  if (e.minimo !== undefined && e.minimo !== '' && e.minimo !== null) {
    const m = entero(e.minimo);
    if (!(m >= 0 && m <= 100_000_000)) return { error: 'La compra mínima del cupón no es válida' };
    if (m > 0) c.minimo = m;
  }
  if (e.limite !== undefined && e.limite !== '' && e.limite !== null) {
    const l = entero(e.limite);
    if (!(l >= 0 && l <= 1_000_000)) return { error: 'El límite de usos del cupón no es válido' };
    if (l > 0) c.limite = l;
  }
  return { cupon: c };
}

// Copia de la configuración para otra campaña (sin el código ni el id de Shopify: cada campaña crea el suyo).
export function configDeCopia(c) {
  if (!c) return null;
  const { shopify_id, creado_at, desactivado_at, codigo, vence, ...resto } = c;
  const copia = { ...resto, ...(vence && !shopify_id ? { vence } : {}) };
  if (!copia.vence && !copia.dias) copia.dias = 7;
  return copia;
}

// ── Correo: lo que el bloque «cupon» o los marcadores {{cupon_*}} muestran ──
// Si la campaña no creó todavía su cupón (vista previa, plantilla, prueba) se muestra un código de ejemplo.
export function datosParaCorreo(cuponCampana, bloque = {}) {
  const base = cuponCampana || { descuento: bloque.descuento || 'porcentaje', valor: bloque.valor, dias: bloque.dias, minimo: bloque.minimo };
  return { ...base, codigo: base.codigo || (cuponCampana ? 'CODIGO-CUPON' : 'TUCUPON'), vigente: !!base.shopify_id };
}

export function aplicarCupon(html, cuponCampana) {
  const c = datosParaCorreo(cuponCampana);
  const vence = c.vence ? fechaLarga(c.vence) : (c.dias ? `${c.dias} días desde el envío` : '');
  return String(html ?? '').replace(/\{\{\s*cupon_codigo\s*\}\}/gi, c.codigo).replace(/\{\{\s*cupon_descuento\s*\}\}/gi, descripcionCupon(c)).replace(/\{\{\s*cupon_vence\s*\}\}/gi, vence);
}
export const usaCupon = html => /\{\{\s*cupon_(codigo|descuento|vence)\s*\}\}/i.test(String(html ?? ''));
export const bloquesConCupon = bloques => Array.isArray(bloques) && bloques.some(b => b?.tipo === 'cupon');

