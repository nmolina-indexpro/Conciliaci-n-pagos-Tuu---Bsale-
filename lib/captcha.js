// /lib/captcha.js
// Verificación «No soy un robot» (Google reCAPTCHA v2, casilla) para el inicio de sesión y la recuperación de contraseña.
// Solo se exige cuando están las DOS variables en Vercel (RECAPTCHA_SITE_KEY y RECAPTCHA_SECRET_KEY): sin ellas todo funciona como antes.
// Si Google no responde o la clave secreta está mal puesta se deja pasar (quedan los topes de intentos), para no dejar a nadie afuera.
// Si la clave del sitio queda mal puesta, quitar las variables en Vercel y volver a desplegar.

const URL_VERIFICAR = 'https://www.google.com/recaptcha/api/siteverify';

export function claveSitioCaptcha(env = process.env) {
  const sitio = String(env.RECAPTCHA_SITE_KEY || '').trim();
  const secreta = String(env.RECAPTCHA_SECRET_KEY || '').trim();
  return sitio && secreta ? sitio : null;
}

export async function verificarCaptcha(token, ip, { env = process.env, fetchFn = fetch } = {}) {
  if (!claveSitioCaptcha(env)) return { ok: true, activo: false };
  if (typeof token !== 'string' || !token || token.length > 5000) return { ok: false, activo: true };
  try {
    const datos = new URLSearchParams({ secret: String(env.RECAPTCHA_SECRET_KEY).trim(), response: token });
    if (ip && ip !== 'desconocida') datos.set('remoteip', ip);
    const r = await fetchFn(URL_VERIFICAR, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: datos.toString(), signal: AbortSignal.timeout(8000) });
    const d = await r.json();
    if (d.success === true) return { ok: true, activo: true };
    const codigos = d['error-codes'] || [];
    if (codigos.includes('invalid-input-secret') || codigos.includes('missing-input-secret')) {
      console.error('[captcha] la clave secreta no es válida: se deja pasar. Revisar RECAPTCHA_SECRET_KEY.');
      return { ok: true, activo: true };
    }
    return { ok: false, activo: true };
  } catch (err) {
    console.error('[captcha] no se pudo verificar con Google: se deja pasar.', String(err.message || err));
    return { ok: true, activo: true };
  }
}
