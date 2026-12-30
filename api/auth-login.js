// /api/auth-login.js
// GET  -> configuración pública de la pantalla de acceso (clave del sitio del captcha, si está activo).
// POST -> inicia sesión.
import { getSql, asegurarTablaUsuarios, asegurarTablaPerfiles } from '../lib/db.js';
import { verificarPassword, hashPassword, firmarSesion, cookieSesion } from '../lib/auth-node.js';
import { paginasEfectivas } from '../lib/paginas-perfil.js';
import { limitarDb, limpiarLimite, ipCliente, respuestaLimite } from '../lib/seguridad.js';
import { claveSitioCaptcha, verificarCaptcha } from '../lib/captcha.js';

// Topes contra fuerza bruta, contados en la base ANTES de comprobar la contraseña (así una ráfaga de peticiones simultáneas no los salta).
// [intentos, ventana en segundos]. El estricto es por cuenta + IP, para que un tercero no pueda dejar fuera al dueño con unos pocos intentos.
const TOPE_IP = [30, 900];
const TOPE_CUENTA_IP = [5, 900];
const TOPE_CUENTA = [20, 900];
const MENSAJE_BLOQUEO = 'Demasiados intentos fallidos. Espera unos minutos antes de volver a intentar.';

// Para que una cuenta inexistente tarde lo mismo que una real y no se puedan adivinar usuarios midiendo el tiempo.
const HASH_FICTICIO = hashPassword('cuenta-inexistente');

export default async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ captcha: claveSitioCaptcha() });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { email, password, captcha } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 200 || password.length > 200) {
    return res.status(400).json({ error: 'Falta email o contraseña' });
  }
  const emailNorm = email.toLowerCase().trim();

  try {
    const sql = await getSql();
    await asegurarTablaPerfiles(sql);
    await asegurarTablaUsuarios(sql);

    const ip = ipCliente(req);
    const porIp = await limitarDb(sql, `login-ip:${ip}`, ...TOPE_IP);
    if (!porIp.permitido) return respuestaLimite(res, porIp, MENSAJE_BLOQUEO);

    // El captcha va antes de los contadores por cuenta: un robot sin comprobante no puede bloquearle la cuenta a nadie.
    if (!(await verificarCaptcha(captcha, ip)).ok) {
      return res.status(400).json({ error: 'Marca la casilla «No soy un robot» e inténtalo de nuevo.' });
    }

    const claveCuentaIp = `login-cuenta-ip:${emailNorm}|${ip}`;
    const claveCuenta = `login-cuenta:${emailNorm}`;
    for (const [clave, tope] of [[claveCuentaIp, TOPE_CUENTA_IP], [claveCuenta, TOPE_CUENTA]]) {
      const limite = await limitarDb(sql, clave, ...tope);
      if (!limite.permitido) return respuestaLimite(res, limite, MENSAJE_BLOQUEO);
    }

    const { rows } = await sql`SELECT * FROM usuarios WHERE email = ${emailNorm} LIMIT 1;`;
    const usuario = rows[0];
    const claveCorrecta = verificarPassword(password, usuario ? usuario.password_hash : HASH_FICTICIO);

    // Mensaje genérico a propósito: no revelamos si el email existe, si está desactivado, o si ya expiró.
    if (!usuario || !usuario.activo || !claveCorrecta) {
      return res.status(401).json({ error: 'Email o contraseña incorrectos' });
    }

    // Login correcto: se limpian los contadores de esta cuenta.
    await limpiarLimite(sql, claveCuentaIp);
    await limpiarLimite(sql, claveCuenta);

    let expiraEn = usuario.expira_en ? new Date(usuario.expira_en) : null;

    // Primera activación de una cuenta temporal: si tiene expira_minutos
    // pendiente y todavía nunca se activó (expira_en sigue en NULL), el
    // reloj arranca recién ahora, en este primer login exitoso.
    if (!expiraEn && usuario.expira_minutos) {
      expiraEn = new Date(Date.now() + usuario.expira_minutos * 60 * 1000);
      await sql`UPDATE usuarios SET expira_en = ${expiraEn} WHERE id = ${usuario.id};`;
    }

    const yaExpiro = expiraEn && expiraEn.getTime() <= Date.now();
    if (yaExpiro) {
      return res.status(401).json({ error: 'Email o contraseña incorrectos' });
    }

    // Registro de último ingreso, se muestra en el mantenedor de usuarios.
    // No bloquea el login si por algún motivo falla.
    try {
      await sql`UPDATE usuarios SET ultimo_login = now() WHERE id = ${usuario.id};`;
    } catch (err) { /* no crítico */ }

    // Perfil de acceso a páginas: esto queda guardado en el token de sesión
    // solo como valor inicial/de respaldo -- middleware.ts y
    // /api/auth-session vuelven a consultar el perfil ACTUAL en cada
    // request de página (por sesion.uid), así que editar el perfil o
    // reasignarle otro a este usuario tiene efecto de inmediato, sin
    // esperar a que vuelva a iniciar sesión. Un admin nunca queda
    // restringido por perfil, aunque tenga uno asignado -- necesita poder
    // llegar a cualquier parte del sistema, incluyendo el mantenedor de
    // usuarios para deshacer un error de configuración.
    let paginas = null;
    if (usuario.rol !== 'admin' && usuario.perfil_id) {
      const { rows: perfilRows } = await sql`SELECT paginas FROM perfiles WHERE id = ${usuario.perfil_id};`;
      if (perfilRows[0]) paginas = paginasEfectivas(perfilRows[0].paginas);
    }

    // Si la cuenta tiene expiración, la cookie de sesión hereda ese
    // vencimiento (ver firmarSesion en lib/auth-node.js) en vez de los 7
    // días normales.
    const token = firmarSesion(
      { uid: usuario.id, email: usuario.email, nombre: usuario.nombre, rol: usuario.rol, paginas },
      expiraEn ? expiraEn.getTime() : undefined
    );
    res.setHeader('Set-Cookie', cookieSesion(token));
    // Si el perfil no tiene ni una página permitida (perfil mal armado o
    // vacío), reportar-error.html queda siempre disponible (ver
    // middleware.ts) -> mejor eso que un usuario sin ningún lugar donde
    // caer, o un loop de redirecciones.
    const landing = (Array.isArray(paginas) && paginas.length > 0) ? `/${paginas[0]}` : (paginas ? '/reportar-error.html' : '/index.html');
    return res.status(200).json({ ok: true, nombre: usuario.nombre, rol: usuario.rol, paginas, landing });
  } catch (err) {
    console.error('[auth-login]', err);
    return res.status(500).json({ error: 'Error al iniciar sesión' });
  }
}
