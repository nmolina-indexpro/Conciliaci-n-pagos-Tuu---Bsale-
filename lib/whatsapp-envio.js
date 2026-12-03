// /lib/whatsapp-envio.js
// Costo de envío aproximado para el bot (WhatsApp y chat de la página): pide a Shopify las MISMAS tarifas que ve el cliente en la ficha del producto
// ("Calcula el costo de envío") armando un carrito aislado y temporal, igual que el Worker del cotizador (indexstore-buscador-ia/envio/modulo-envio.js).
// Aquí solo hay lógica que no depende del resto del ERP: buscar la comuna, pedir las tarifas (con `fetchImpl` inyectable para probarlo) y armar la respuesta
// que recibe la IA, que siempre aclara que el valor es aproximado y lo confirma un ejecutivo.
import { COMUNAS_CHILE } from './comunas-chile.js';

export const TIENDA_PUBLICA = 'https://www.indexstore.cl';

export const sinTildes = t => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

// Busca la comuna por nombre (con o sin tildes). Si el nombre existe en varias regiones (San Pedro, Los Lagos, O'Higgins...) y el cliente no dio la región,
// devuelve `ambigua` con las regiones posibles para que el bot pregunte. `region` puede ser el código ("RM") o el nombre ("Metropolitana").
export function buscarComunaEnvio(comuna, region = '') {
  const clave = sinTildes(comuna);
  if (!clave) return { ok: false, motivo: 'sin_comuna' };
  const reg = sinTildes(region);
  let regiones = COMUNAS_CHILE.regiones;
  if (reg) {
    const filtradas = regiones.filter(r => sinTildes(r.codigo) === reg || sinTildes(r.nombre).includes(reg) || sinTildes(r.shopify) === reg);
    if (filtradas.length) regiones = filtradas;
  }
  const coinc = [];
  for (const r of regiones) { const c = r.comunas.find(x => sinTildes(x) === clave); if (c) coinc.push({ region: r, comuna: c }); }
  if (!coinc.length) return { ok: false, motivo: 'no_encontrada' };
  if (coinc.length > 1) return { ok: false, motivo: 'ambigua', regiones: coinc.map(x => x.region.nombre) };
  return { ok: true, region: coinc[0].region, comuna: coinc[0].comuna };
}

// "Valdivia | Llega el martes 13 octubre" -> "Llega el martes 13 de octubre"
export function textoLlegada(desc) {
  const d = String(desc || '');
  const m = d.match(/(Llega|Retira)\b[^.|]*/i);
  const crudo = m ? m[0].trim() : (/^(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b/i.test(d.trim()) ? 'Llega el ' + d.trim().replace(/\.$/, '') : '');
  if (!crudo) return '';
  const t = crudo.toLowerCase().replace(/,/g, '').replace(/\b0(\d)\b/g, '$1')
    .replace(/(\d{1,2}) (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)/g, '$1 de $2').replace(/\s+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const cookiesDe = res => {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const crudo = res.headers.get('set-cookie');
  return crudo ? crudo.split(/,(?=\s*[^;,\s]+=)/) : [];
};

// Pide las tarifas a Shopify con un carrito aislado. Devuelve { tarifas } o { error }.
export async function cotizarEnvioShopify({ variante, cantidad = 1, region, comuna, tienda = TIENDA_PUBLICA, fetchImpl = fetch, esperaMs = [600, 900] }) {
  const cookies = new Map();
  const pedir = async (ruta, init = {}) => {
    const res = await fetchImpl(tienda + ruta, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'IndexStore-EnvioEstimado/1.0', ...(init.headers || {}), ...(cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
    });
    for (const c of cookiesDe(res)) { const par = c.split(';')[0]; const i = par.indexOf('='); if (i > 0) cookies.set(par.slice(0, i).trim(), par.slice(i + 1)); }
    return res;
  };
  const agregado = await pedir('/cart/add.js', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ id: Number(variante), quantity: cantidad }] }) });
  if (!agregado.ok) return { error: agregado.status === 422 ? 'no_disponible' : 'carrito' };
  const qs = `shipping_address[country]=Chile&shipping_address[province]=${encodeURIComponent(region.shopify)}&shipping_address[city]=${encodeURIComponent(comuna)}`;
  const preparado = await pedir('/cart/prepare_shipping_rates.json?' + qs, { method: 'POST', body: '' });
  if (preparado.status !== 202 && preparado.status !== 200) return { error: 'tarifas' };
  for (let i = 0; i < 9; i++) {
    await new Promise(r => setTimeout(r, i === 0 ? esperaMs[0] : esperaMs[1]));
    const r = await pedir('/cart/async_shipping_rates.json?' + qs);
    if (r.status === 200) {
      const j = await r.json();
      const tarifas = (j.shipping_rates || []).map(t => {
        const crudo = String(t.presentment_name || t.name || '');
        return { nombre: crudo.replace(/\s*📦\s*/g, '').trim(), precio: Math.round(Number(t.price)), llega: textoLlegada(t.description), punto: crudo.includes('📦') || /^punto\b/i.test(crudo) };
      }).filter(t => t.nombre && Number.isFinite(t.precio)).sort((a, b) => a.precio - b.precio);
      return { tarifas };
    }
    if (r.status !== 202) break;
  }
  return { error: 'tarifas' };
}

const ES_RETIRO = t => /retiro en tienda/i.test(t.nombre) || t.precio === 0;

// Lo que recibe la IA: las opciones de despacho a domicilio (el retiro en tienda se informa aparte) y la instrucción de decirlo como aproximado.
export function respuestaEnvioParaIA({ comuna, region, tarifas }) {
  const despacho = (tarifas || []).filter(t => !ES_RETIRO(t));
  if (!despacho.length) return { ok: false, comuna, region, instruccion: 'No hay tarifas de despacho a domicilio calculables para esa comuna ahora. No inventes un valor: di que un ejecutivo confirma el costo del envío.' };
  const desde = despacho[0].precio, hasta = despacho[despacho.length - 1].precio;
  return {
    ok: true, comuna, region, desde, hasta,
    opciones: despacho.map(t => ({ courier: t.nombre, precio: t.precio, llega: t.llega || null })),
    retiro_en_tienda_gratis: (tarifas || []).some(ES_RETIRO),
    instruccion: `Entrega el costo de envío como un valor APROXIMADO: ${desde === hasta ? `alrededor de $${desde.toLocaleString('es-CL')}` : `desde $${desde.toLocaleString('es-CL')}`}, para UN producto a ${comuna}. Aclara con tus palabras que puede variar según el courier, el peso, la cantidad de productos y la dirección exacta, y que el valor final se ve al pagar o lo confirma un ejecutivo. Usa solo los precios de «opciones». Si quieres mencionar fechas de llegada, usa solo las de «llega».`,
  };
}

// Valida lo que mandó la IA y devuelve el resultado listo para entregarle. `cotizar` es la función que pide las tarifas (inyectable en las pruebas).
export async function cotizarEnvioParaBot({ varianteId, comuna, region = '', cantidad = 1 }, { cotizar = cotizarEnvioShopify } = {}) {
  const v = Number(String(varianteId ?? '').replace(/\D/g, ''));
  if (!Number.isInteger(v) || v <= 0) return { ok: false, instruccion: 'No sé de qué producto es el envío: pasa el enlace o el nombre del producto en «producto» (o busca el producto con buscar_productos y usa su «varianteId»), o pregúntale al cliente cuál es.' };
  const lugar = buscarComunaEnvio(comuna, region);
  if (!lugar.ok) {
    if (lugar.motivo === 'ambigua') return { ok: false, instruccion: `Hay comunas con ese nombre en más de una región (${lugar.regiones.join(', ')}): pregúntale al cliente en qué región está y vuelve a consultar.` };
    return { ok: false, instruccion: lugar.motivo === 'sin_comuna' ? 'Falta la comuna: pregúntale al cliente a qué comuna es el despacho.' : 'No reconozco esa comuna: pídele al cliente que confirme el nombre de la comuna (y la región). No inventes un valor de envío.' };
  }
  let r;
  try { r = await cotizar({ variante: v, cantidad: Math.min(5, Math.max(1, Math.round(Number(cantidad) || 1))), region: lugar.region, comuna: lugar.comuna }); }
  catch { r = { error: 'tarifas' }; }
  if (r?.error === 'no_disponible') return { ok: false, comuna: lugar.comuna, instruccion: 'Ese producto no se puede agregar al carrito ahora (sin stock o no publicado), así que no se puede calcular el envío. No inventes un valor: di que un ejecutivo confirma el costo del envío.' };
  if (!r || r.error) return { ok: false, comuna: lugar.comuna, motivo: r?.error || 'sin_respuesta', instruccion: 'No se pudo calcular el envío ahora. No inventes un valor: di que un ejecutivo confirma el costo del envío.' };
  return respuestaEnvioParaIA({ comuna: lugar.comuna, region: lugar.region.nombre, tarifas: r.tarifas });
}
