// /lib/uber-direct.js
// ══════════════════════════════════════════════════════════════════════
// Cliente mínimo de la API de Uber Direct (entregas bajo demanda). Las claves van en variables de entorno de Vercel y NUNCA llegan al navegador:
//   UBER_DIRECT_CLIENT_ID, UBER_DIRECT_CLIENT_SECRET, UBER_DIRECT_CUSTOMER_ID
// Con las claves de PRUEBA (modo sandbox del panel) no se crean entregas reales ni se cobra; la respuesta trae "live_mode" para saberlo.
// Documentación: https://developer.uber.com/docs/deliveries/get-started
// ══════════════════════════════════════════════════════════════════════
const API = 'https://api.uber.com/v1';
const TOKEN_URL = 'https://auth.uber.com/oauth/v2/token';

let tokenCache = null; // { token, vence } -- el token dura ~30 días; se renueva con una hora de margen

export function clavesUber() {
  const clientId = (process.env.UBER_DIRECT_CLIENT_ID || '').trim();
  const clientSecret = (process.env.UBER_DIRECT_CLIENT_SECRET || '').trim();
  const customerId = (process.env.UBER_DIRECT_CUSTOMER_ID || '').trim();
  const faltan = [];
  if (!clientId) faltan.push('UBER_DIRECT_CLIENT_ID');
  if (!clientSecret) faltan.push('UBER_DIRECT_CLIENT_SECRET');
  if (!customerId) faltan.push('UBER_DIRECT_CUSTOMER_ID');
  return { clientId, clientSecret, customerId, faltan };
}

async function fetchConTimeout(url, opts, ms = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}

async function obtenerToken(claves) {
  if (tokenCache && tokenCache.vence > Date.now()) return tokenCache.token;
  const r = await fetchConTimeout(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: claves.clientId, client_secret: claves.clientSecret, grant_type: 'client_credentials', scope: 'eats.deliveries' }).toString(),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || !b.access_token) throw new Error('Uber rechazó las claves (' + (b.error_description || b.error || r.status) + '). Revisa las variables UBER_DIRECT_* en Vercel.');
  tokenCache = { token: b.access_token, vence: Date.now() + Math.max(60, (Number(b.expires_in) || 3600) - 3600) * 1000 };
  return tokenCache.token;
}

// Llamada autenticada. Devuelve el cuerpo JSON; si Uber responde con error lanza un Error con su mensaje.
export async function llamarUber(metodo, ruta, cuerpo) {
  const claves = clavesUber();
  if (claves.faltan.length) throw new Error('Faltan las claves de Uber Direct en el servidor: ' + claves.faltan.join(', '));
  const url = `${API}/customers/${claves.customerId}${ruta}`;
  const pedir = async (token) => fetchConTimeout(url, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  }, 20000);
  let r = await pedir(await obtenerToken(claves));
  if (r.status === 401) { tokenCache = null; r = await pedir(await obtenerToken(claves)); }
  const b = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detalle = b.message || b.error_description || b.code || ('HTTP ' + r.status);
    const e = new Error('Uber Direct: ' + detalle);
    e.codigo = b.code || null; e.http = r.status; e.cuerpo = b;
    throw e;
  }
  return b;
}

export const cotizarUber = (datos) => llamarUber('POST', '/delivery_quotes', datos);
export const crearEntregaUber = (datos) => llamarUber('POST', '/deliveries', datos);
export const leerEntregaUber = (id) => llamarUber('GET', '/deliveries/' + encodeURIComponent(id));
export const cancelarEntregaUber = (id) => llamarUber('POST', `/deliveries/${encodeURIComponent(id)}/cancel`, {});

// Prueba barata de que las claves sirven: solo pide el token (no cotiza ni crea nada).
export async function probarConexionUber() {
  const claves = clavesUber();
  if (claves.faltan.length) return { ok: false, faltan: claves.faltan };
  tokenCache = null;
  await obtenerToken(claves);
  return { ok: true };
}
