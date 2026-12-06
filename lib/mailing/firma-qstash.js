// /lib/mailing/firma-qstash.js
// Verificación de la firma de Upstash QStash (encabezado Upstash-Signature, JWT HS256) y publicación de lotes en la cola.
// Referencia: https://upstash.com/docs/qstash/howto/signature

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const igual = (a, b) => {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// Devuelve true si el JWT está firmado con alguna de las claves, no venció, es para ESTA url y corresponde a ESTE cuerpo.
export function verificarFirmaQstash({ firma, cuerpo, url, claves = [process.env.QSTASH_CURRENT_SIGNING_KEY, process.env.QSTASH_NEXT_SIGNING_KEY].map(limpiarVariable), ahora = Date.now() }) {
  try {
    const llaves = (claves || []).filter(Boolean);
    if (!firma || !llaves.length) return false;
    const partes = String(firma).split('.');
    if (partes.length !== 3) return false;
    const [cab, carga, sig] = partes;
    const header = JSON.parse(Buffer.from(cab, 'base64url').toString('utf8'));
    if (header.alg !== 'HS256') return false;
    const firmaOk = llaves.some(k => igual(createHmac('sha256', k).update(`${cab}.${carga}`).digest('base64url'), sig.replace(/=+$/, '')));
    if (!firmaOk) return false;
    const c = JSON.parse(Buffer.from(carga, 'base64url').toString('utf8'));
    const seg = Math.floor(ahora / 1000);
    if (c.iss !== 'Upstash') return false;
    if (typeof c.exp !== 'number' || seg > c.exp) return false;
    if (typeof c.nbf === 'number' && seg < c.nbf - 5) return false;
    if (!url || c.sub !== url) return false;
    const hashCuerpo = createHash('sha256').update(cuerpo ?? '').digest('base64url');
    return igual(hashCuerpo, String(c.body || '').replace(/=+$/, ''));
  } catch {
    return false;
  }
}

// Diagnóstico de la conexión con QStash sin revelar secretos: forma del token (largo y tipo), endpoint y respuesta de una consulta de solo lectura.
export async function diagnosticarCola({ env = process.env, fetchFn = fetch } = {}) {
  const crudo = limpiarVariable(env.QSTASH_TOKEN);
  const token = limpiarToken(env.QSTASH_TOKEN);
  const reparado = token !== crudo;
  const base = limpiarVariable(env.QSTASH_URL).replace(/\/+$/, '') || BASE_GLOBAL;
  const actual = limpiarVariable(env.QSTASH_CURRENT_SIGNING_KEY), siguiente = limpiarVariable(env.QSTASH_NEXT_SIGNING_KEY);
  let forma;
  if (!token) forma = 'vacío';
  else if (/^sig_/i.test(token)) forma = 'es una CLAVE DE FIRMA (empieza con sig_), no el token';
  else {
    let dec = null; try { dec = JSON.parse(Buffer.from(token, 'base64').toString('utf8')); } catch { /* no es base64 con JSON */ }
    forma = dec && dec.UserID && dec.Password ? 'token con el formato esperado' : 'formato desconocido (el token de QStash es un texto largo que empieza con «eyJ»)';
  }
  // Últimos 6 caracteres: permiten comprobar a simple vista que Vercel tiene el mismo token que Upstash (de 127 caracteres no revelan nada útil).
  const resultado = { base, endpoint_regional: base !== BASE_GLOBAL, token_largo: crudo.length, token_final: crudo.length > 20 ? crudo.slice(-6) : null, token_forma: forma + (reparado ? ' · le falta el «=» final y el servidor lo repone solo' : ''),
    claves_firma: { actual: !!actual, siguiente: !!siguiente, iguales_al_token: actual === token || siguiente === token } };
  if (!token) return { ...resultado, ok: false, mensaje: 'Falta QSTASH_TOKEN.' };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetchFn(`${base}/v2/queues`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    resultado.http = r.status;
    if (r.ok) return { ...resultado, ok: true, mensaje: 'QStash aceptó el token. Si el envío igual falla, el token podría ser el de solo lectura (QSTASH_READONLY_TOKEN): usa QSTASH_TOKEN.' };
    if (r.status === 401) {
      // ¿Funciona en otra región? Así se sabe si el token es de otra región o si no lo reconoce ninguna (token reemplazado o de otra cuenta).
      const otras = [...new Set(['https://qstash-us-east-1.upstash.io', 'https://qstash-eu-central-1.upstash.io', BASE_GLOBAL])].filter(b => b !== base);
      const probadas = await Promise.all(otras.map(async b => {
        try { const x = await fetchFn(`${b}/v2/queues`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal }); return { base: b, http: x.status }; }
        catch { return { base: b, http: null }; }
      }));
      resultado.otras_regiones = probadas;
      const buena = probadas.find(p => p.http === 200);
      if (buena) return { ...resultado, ok: false, mensaje: `Ese token NO sirve en ${base}, pero SÍ en ${buena.base}. Solución: cambia QSTASH_URL a ${buena.base} (y revisa que las claves de firma sean de esa misma región).` };
      return { ...resultado, ok: false, mensaje: `QStash respondió 401 en ${base} y tampoco en las otras regiones: ese token no lo reconoce ninguna. Suele ser un token reemplazado (se regeneró en Upstash) o de otra cuenta/equipo de Upstash. Solución: en Upstash, QStash > US Region, copia de nuevo QSTASH_TOKEN (botón de revelar) y pégalo en Vercel; si no coincide, usa «Reset token» y pega el nuevo.` };
    }
    return { ...resultado, ok: false, mensaje: `QStash respondió ${r.status} con ese token en ${base}. ${r.status === 401 ? 'El token no corresponde a esa región/cuenta: copia QSTASH_URL y QSTASH_TOKEN juntos desde la misma pantalla de Upstash (la región activa se elige arriba, junto a «QStash /»).' : ''}`.trim() };
  } catch (e) {
    return { ...resultado, ok: false, mensaje: 'No se pudo conectar con QStash: ' + String(e.message || e).slice(0, 150) };
  } finally { clearTimeout(t); }
}

// Publica varios mensajes en un solo viaje (POST /v2/batch). Cada mensaje: { destino, cuerpo (objeto), retrasoSeg, idDedup }.
// `idDedup` evita que un reintento del lanzamiento encole dos veces el mismo lote.
// Limpia lo que suele colarse al pegar una variable en Vercel: espacios, saltos de línea, comillas y el prefijo «Bearer».
export const limpiarVariable = v => String(v ?? '').trim().replace(/^["']+|["']+$/g, '').replace(/^Bearer\s+/i, '').trim();
const BASE_GLOBAL = 'https://qstash.upstash.io';

// El token de QStash es base64 (termina en «=» o «==»). Al copiarlo con doble clic suele perderse ese relleno y QStash responde «invalid token»: se repone.
export function limpiarToken(v) {
  const t = limpiarVariable(v);
  // «eyJ» = base64 de «{"»: solo se repara un token con la forma de QStash.
  if (t.startsWith('eyJ') && t.length > 40 && /^[A-Za-z0-9+/]+$/.test(t) && t.length % 4 !== 0) return t + '='.repeat(4 - (t.length % 4));
  return t;
}

export async function encolarLotes(mensajes, { token = process.env.QSTASH_TOKEN, base = process.env.QSTASH_URL || BASE_GLOBAL, fetchFn = fetch } = {}) {
  const sinUrlPropia = !limpiarVariable(base) || limpiarVariable(base).replace(/\/+$/, '') === BASE_GLOBAL;
  token = limpiarToken(token);
  base = limpiarVariable(base).replace(/\/+$/, '') || BASE_GLOBAL;
  if (!token) throw new Error('QSTASH_TOKEN no está configurada');
  if (!mensajes.length) return { encolados: 0 };
  let encolados = 0;
  for (let i = 0; i < mensajes.length; i += 100) { // el batch de QStash admite hasta 100 por llamada
    const trozo = mensajes.slice(i, i + 100).map(m => ({
      destination: m.destino,
      body: JSON.stringify(m.cuerpo),
      headers: {
        'Content-Type': 'application/json',
        ...(m.retrasoSeg ? { 'Upstash-Delay': `${Math.max(0, Math.round(m.retrasoSeg))}s` } : {}),
        ...(m.idDedup ? { 'Upstash-Deduplication-Id': m.idDedup } : {}),
        'Upstash-Retries': '3',
      },
    }));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetchFn(`${base}/v2/batch`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(trozo), signal: ctrl.signal });
      if (!r.ok) {
        const cuerpo = (await r.text()).slice(0, 200);
        const pista = r.status === 401 || r.status === 403
          ? (sinUrlPropia ? ' · Pista: se usó el endpoint global (qstash.upstash.io) y no hay QSTASH_URL; las cuentas nuevas de Upstash son regionales, copia QSTASH_URL (ej. https://qstash-us-east-1.upstash.io) junto con el token.' : ' · Pista: revisa que QSTASH_TOKEN sea el token (no una clave de firma) de la misma región que QSTASH_URL.')
          : '';
        throw new Error(`QStash respondió ${r.status}: ${cuerpo}${pista}`);
      }
      encolados += trozo.length;
    } finally { clearTimeout(t); }
  }
  return { encolados };
}
