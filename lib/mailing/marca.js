// /lib/mailing/marca.js
// Configuración general de la marca para TODOS los correos del Mailing: logos (biblioteca con subida), cabecera, pie, colores, tipografía, enlaces y remitente por defecto.
//   - Se guarda en mk_settings (clave 'marca', un JSON) y los logos en mk_logos (la imagen va en la base de datos y se sirve pública en /logos/<id>.<ext>, sin sesión, para que la vea quien recibe el correo).
//   - Las plantillas llevan la cabecera y el pie entre marcas <!--mk:cabecera-->…<!--/mk:cabecera--> y <!--mk:pie-->…<!--/mk:pie-->: al probar o lanzar se reemplazan por lo que diga la configuración
//     de ese momento (aplicarMarca). Las plantillas armadas con bloques (Diseño con IA / plantillas de IndexStore) además se vuelven a dibujar completas con los colores, botones y tipografía actuales.
//   - Sin configuración guardada se usa MARCA_POR_DEFECTO (el diseño que ya tenían los correos), así que nada cambia hasta que alguien edite.
// Este módulo no importa nada del Mailing (lo importan plantillas-indexstore.js y admin.js).

export const LOGO_PREDETERMINADO_URL = 'https://cdn.shopify.com/s/files/1/0522/7436/4595/files/logo_y_slogan_-_bco_Mesa_de_trabajo_2.png?v=1768595366';
export const BASE_PUBLICA_POR_DEFECTO = 'https://erp.indexstore.cl';
export const WHATSAPP_POR_DEFECTO = 'https://wa.me/56993155114?utm_source=ERP&utm_medium=erp-mailing';
export const FUENTES = {
  Arial: 'Arial, Helvetica, sans-serif',
  Verdana: 'Verdana, Geneva, sans-serif',
  Tahoma: 'Tahoma, Geneva, sans-serif',
  'Trebuchet MS': '"Trebuchet MS", Helvetica, sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
};
export const MAX_BYTES_LOGO = 1_000_000;
export const MAX_LOGOS = 40;
const EXTENSION = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const MIME_POR_EXTENSION = { png: 'image/png', jpg: 'image/jpeg' };

export const MARCA_POR_DEFECTO = {
  nombre: 'IndexStore',
  enlaces: { sitio: 'https://indexstore.cl', whatsapp: WHATSAPP_POR_DEFECTO },
  colores: { fondoPagina: '#F3F4F6', fondoCorreo: '#FFFFFF', acento: '#0B6B47', acentoClaro: '#ECF5F0', boton: '#0B6B47', textoBoton: '#FFFFFF', titulo: '#111827', texto: '#1F2933', apagado: '#4B5563' },
  fuente: 'Arial',
  radioBoton: 6,
  cabecera: {
    logo_id: null, ancho: 180, fondo: '#FFFFFF', alineacion: 'center', eslogan: '', color_eslogan: '#4B5563',
    anuncio: { activo: false, texto: '', enlace: '', fondo: '#0B6B47', color: '#FFFFFF' },
  },
  pie: {
    fondo: '#FFFFFF', color: '#4B5563', mostrar_logo: false, logo_id: null, ancho: 140, frase: '',
    legal: 'Este es un correo publicitario enviado por IndexStore (tienda@indexstore.cl).',
    texto_baja: '¿No está interesado?', enlace_baja: 'Cancelar suscripción',
    direccion: 'INDEXSTORE | Casa Matriz: La Concepción 81, Oficina 1904, Piso 19, Providencia - Santiago',
    redes: [],
  },
  remitente: { nombre: 'IndexStore', correo: '', responder_a: '' },
};

// ── Normalización: lo que llega del navegador (o de la base) se completa con los valores por defecto y se sanea campo por campo ─────────────
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v, def, max) => (typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : def);
const color = (v, def) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : def);
const entero = (v, def, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
const bool = (v, def) => (typeof v === 'boolean' ? v : def);
const logoId = (v, def) => (v === null || v === '' || v === 'predeterminado' ? null : (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : def));
export function urlHttps(v, def = '') {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return def;
  try { return new URL(s).protocol === 'https:' ? s.slice(0, 500) : def; } catch { return def; }
}
const correo = (v, def) => (typeof v === 'string' && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v.trim()) ? v.trim().slice(0, 120) : def);

export function normalizarMarca(entrada) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const D = MARCA_POR_DEFECTO;
  const c = e.colores || {}, cab = e.cabecera || {}, an = cab.anuncio || {}, pie = e.pie || {}, en = e.enlaces || {}, re = e.remitente || {};
  const redes = (Array.isArray(pie.redes) ? pie.redes : []).slice(0, 6)
    .map(r => ({ nombre: txt(r?.nombre, '', 30), url: urlHttps(r?.url, '') })).filter(r => r.nombre && r.url);
  return {
    nombre: txt(e.nombre, D.nombre, 60) || D.nombre,
    enlaces: { sitio: urlHttps(en.sitio, D.enlaces.sitio) || D.enlaces.sitio, whatsapp: urlHttps(en.whatsapp, D.enlaces.whatsapp) || D.enlaces.whatsapp },
    colores: Object.fromEntries(Object.keys(D.colores).map(k => [k, color(c[k], D.colores[k])])),
    fuente: Object.hasOwn(FUENTES, e.fuente) ? e.fuente : D.fuente,
    radioBoton: entero(e.radioBoton, D.radioBoton, 0, 30),
    cabecera: {
      logo_id: logoId(cab.logo_id, null), ancho: entero(cab.ancho, D.cabecera.ancho, 60, 400), fondo: color(cab.fondo, D.cabecera.fondo),
      alineacion: cab.alineacion === 'left' ? 'left' : 'center', eslogan: txt(cab.eslogan, D.cabecera.eslogan, 100), color_eslogan: color(cab.color_eslogan, D.cabecera.color_eslogan),
      anuncio: { activo: bool(an.activo, false), texto: txt(an.texto, '', 140), enlace: urlHttps(an.enlace, ''), fondo: color(an.fondo, D.cabecera.anuncio.fondo), color: color(an.color, D.cabecera.anuncio.color) },
    },
    pie: {
      fondo: color(pie.fondo, D.pie.fondo), color: color(pie.color, D.pie.color), mostrar_logo: bool(pie.mostrar_logo, false), logo_id: logoId(pie.logo_id, null), ancho: entero(pie.ancho, D.pie.ancho, 60, 400),
      frase: txt(pie.frase, D.pie.frase, 100), legal: txt(pie.legal, D.pie.legal, 300), texto_baja: txt(pie.texto_baja, D.pie.texto_baja, 80), enlace_baja: txt(pie.enlace_baja, D.pie.enlace_baja, 60) || D.pie.enlace_baja,
      direccion: txt(pie.direccion, D.pie.direccion, 200), redes,
    },
    remitente: { nombre: txt(re.nombre, D.remitente.nombre, 80) || D.remitente.nombre, correo: correo(re.correo, ''), responder_a: correo(re.responder_a, '') },
  };
}

// ── Imágenes (logos) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Solo PNG y JPG (los clientes de correo, sobre todo Outlook, no leen WebP ni SVG). El navegador las reduce antes de subirlas; aquí se comprueba que sean de verdad lo que dicen ser.
const RE_DATAURL = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/;
export function dimensionesImagen(buf, mime) {
  try {
    if (mime === 'image/png') return buf.length > 24 ? { ancho: buf.readUInt32BE(16), alto: buf.readUInt32BE(20) } : null;
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { alto: buf.readUInt16BE(i + 5), ancho: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  } catch { /* sin dimensiones */ }
  return null;
}
export function leerLogoDataUrl(dataUrl) {
  const s = String(dataUrl || '');
  if (s.length > Math.ceil(MAX_BYTES_LOGO * 4 / 3) + 100) return { error: 'El logo es demasiado grande (máximo 1 MB). Reduce su tamaño y vuelve a subirlo.' };
  const m = RE_DATAURL.exec(s);
  if (!m) return { error: 'El logo debe ser una imagen PNG o JPG (no se admiten WebP ni SVG: muchos programas de correo no los muestran).' };
  const datos = Buffer.from(m[2], 'base64');
  if (!datos.length || datos.length > MAX_BYTES_LOGO) return { error: 'El logo es demasiado grande (máximo 1 MB). Reduce su tamaño y vuelve a subirlo.' };
  const png = datos.length > 12 && datos[0] === 0x89 && datos[1] === 0x50 && datos[2] === 0x4e && datos[3] === 0x47;
  const jpg = datos.length > 12 && datos[0] === 0xff && datos[1] === 0xd8 && datos[2] === 0xff;
  const mime = png ? 'image/png' : jpg ? 'image/jpeg' : null;
  if (!mime) return { error: 'El archivo no es una imagen PNG o JPG válida.' };
  const d = dimensionesImagen(datos, mime);
  if (!d || !d.ancho || !d.alto) return { error: 'No se pudo leer el tamaño de la imagen.' };
  if (d.ancho > 2400 || d.alto > 2400) return { error: 'La imagen es demasiado grande (máximo 2.400 px por lado).' };
  return { mime, datos, ancho: d.ancho, alto: d.alto };
}
export const archivoLogo = logo => `${logo.id}.${EXTENSION[logo.mime] || 'png'}`;
export const urlLogoPublica = (logo, base = BASE_PUBLICA_POR_DEFECTO) => `${String(base).replace(/\/+$/, '')}/logos/${archivoLogo(logo)}`;
export function leerNombreArchivoLogo(archivo) {
  const m = /^([0-9a-f-]{36})\.(png|jpg)$/i.exec(String(archivo || ''));
  return m && UUID.test(m[1]) ? { id: m[1].toLowerCase(), mime: MIME_POR_EXTENSION[m[2].toLowerCase()] } : null;
}

// ── Dibujo de la cabecera y el pie ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// ctx = { logos: Map(id -> { id, mime }), base }. Un logo que ya no existe o sin elegir vuelve al logo predeterminado del sitio.
const urlDeLogo = (id, ctx) => { const l = id && ctx?.logos?.get(id); return l ? urlLogoPublica(l, ctx.base || BASE_PUBLICA_POR_DEFECTO) : LOGO_PREDETERMINADO_URL; };
const F = m => `font-family:${FUENTES[m.fuente] || FUENTES.Arial};`;

export function renderCabecera(entrada, ctx = {}) {
  const m = normalizarMarca(entrada); const c = m.cabecera; const an = c.anuncio;
  const hayAnuncio = an.activo && an.texto;
  const radioLogo = hayAnuncio ? '0' : '12px 12px 0 0';
  const anuncio = hayAnuncio
    ? `<tr><td align="center" style="background:${an.fondo};border-radius:12px 12px 0 0;${F(m)}padding:10px 20px;font-size:13px;font-weight:bold;line-height:1.4;color:${an.color};">${an.enlace ? `<a href="${esc(an.enlace)}" style="color:${an.color};text-decoration:none;">${esc(an.texto)}</a>` : esc(an.texto)}</td></tr>` : '';
  const logo = `<a href="${esc(m.enlaces.sitio)}" style="text-decoration:none;"><img src="${esc(urlDeLogo(c.logo_id, ctx))}" width="${c.ancho}" alt="${esc(m.nombre)}" style="display:${c.alineacion === 'center' ? 'block;margin:0 auto' : 'block'};border:0;height:auto;max-width:100%;"></a>`;
  const eslogan = c.eslogan ? `<div style="${F(m)}font-size:13px;line-height:1.4;color:${c.color_eslogan};margin-top:8px;">${esc(c.eslogan)}</div>` : '';
  return `<!--mk:cabecera-->${anuncio}<tr><td align="${c.alineacion}" style="background:${c.fondo};border-radius:${radioLogo};padding:24px 28px ${c.eslogan ? 18 : 8}px;">${logo}${eslogan}</td></tr><!--/mk:cabecera-->`;
}

export function renderPie(entrada, ctx = {}) {
  const m = normalizarMarca(entrada); const p = m.pie;
  const conBorde = p.fondo.toUpperCase() === m.colores.fondoCorreo.toUpperCase();
  const logo = p.mostrar_logo ? `<a href="${esc(m.enlaces.sitio)}" style="text-decoration:none;"><img src="${esc(urlDeLogo(p.logo_id, ctx))}" width="${p.ancho}" alt="${esc(m.nombre)}" style="display:block;margin:0 auto;border:0;height:auto;max-width:100%;"></a>` : '';
  const frase = p.frase ? `<div style="${F(m)}font-size:14px;font-weight:bold;color:${p.color};margin-top:${logo ? 10 : 0}px;">${esc(p.frase)}</div>` : '';
  const redes = p.redes.length ? `<div style="${F(m)}font-size:12px;margin-top:10px;">${p.redes.map(r => `<a href="${esc(r.url)}" style="color:${p.color};text-decoration:underline;">${esc(r.nombre)}</a>`).join(' &nbsp;·&nbsp; ')}</div>` : '';
  const baja = `${p.legal ? esc(p.legal) + ' ' : ''}${p.texto_baja ? esc(p.texto_baja) + ' ' : ''}<a href="{{unsubscribe_url}}" style="color:${p.color};">${esc(p.enlace_baja)}</a>${p.direccion ? '<br>' + esc(p.direccion) : ''}`;
  return `<!--mk:pie--><tr><td align="center" style="background:${p.fondo};border-radius:0 0 12px 12px;${conBorde ? 'border-top:1px solid #E5E7EB;' : ''}padding:22px 28px 24px;">${logo}${frase}${redes}` +
    `<div style="${F(m)}font-size:11px;line-height:1.6;color:${p.color};margin-top:${logo || p.frase || p.redes.length ? 12 : 0}px;">${baja}</div></td></tr><!--/mk:pie-->`;
}

const RE_CABECERA = /<!--mk:cabecera-->[\s\S]*?<!--\/mk:cabecera-->/;
const RE_PIE = /<!--mk:pie-->[\s\S]*?<!--\/mk:pie-->/;
export const tieneMarcas = html => RE_CABECERA.test(String(html)) || RE_PIE.test(String(html));
// Reemplaza la cabecera y el pie de un HTML con marcas por los de la configuración. Un HTML sin marcas queda tal cual (plantillas escritas a mano con otro diseño).
export function aplicarMarca(html, marca, ctx = {}) {
  const m = normalizarMarca(marca);
  return String(html).replace(RE_CABECERA, () => renderCabecera(m, ctx)).replace(RE_PIE, () => renderPie(m, ctx));
}

// ── Base de datos ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function cargarMarca(sql) {
  const { rows: [f] } = await sql`SELECT value FROM mk_settings WHERE key = 'marca'`;
  const { rows } = await sql`SELECT id::text AS id, mime FROM mk_logos`;
  return { marca: normalizarMarca(f?.value), guardada: !!f, logos: new Map(rows.map(r => [r.id, r])) };
}

export async function listarLogos(sql, base) {
  const { rows } = await sql`SELECT id::text AS id, name, tag, mime, width, height, bytes, created_at FROM mk_logos ORDER BY created_at DESC`;
  return rows.map(r => ({ id: r.id, nombre: r.name, etiqueta: r.tag, ancho: r.width, alto: r.height, bytes: r.bytes, creado: r.created_at, url: urlLogoPublica({ id: r.id, mime: r.mime }, base) }));
}

export async function guardarMarca(sql, entrada) {
  const m = normalizarMarca(entrada);
  const ids = [m.cabecera.logo_id, m.pie.logo_id].filter(Boolean);
  if (ids.length) {
    const { rows } = await sql.query(`SELECT id::text AS id FROM mk_logos WHERE id = ANY($1::uuid[])`, [ids]);
    const existen = new Set(rows.map(r => r.id));
    if (m.cabecera.logo_id && !existen.has(m.cabecera.logo_id)) m.cabecera.logo_id = null;
    if (m.pie.logo_id && !existen.has(m.pie.logo_id)) m.pie.logo_id = null;
  }
  await sql`INSERT INTO mk_settings (key, value, updated_at) VALUES ('marca', ${JSON.stringify(m)}::jsonb, now())
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  return m;
}

export async function restaurarMarca(sql) {
  await sql`DELETE FROM mk_settings WHERE key = 'marca'`;
  return normalizarMarca(null);
}

export async function subirLogo(sql, { nombre, etiqueta, dataUrl }) {
  const n = txt(nombre, '', 80);
  if (!n) return { error: 'Ponle un nombre al logo (por ejemplo «Navidad 2026»)' };
  const img = leerLogoDataUrl(dataUrl);
  if (img.error) return img;
  const { rows: [c] } = await sql`SELECT count(*)::int AS n FROM mk_logos`;
  if (c.n >= MAX_LOGOS) return { error: `Ya hay ${MAX_LOGOS} logos: elimina alguno que no uses antes de subir otro.` };
  const { rows: [l] } = await sql.query(`INSERT INTO mk_logos (name, tag, mime, data, width, height, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text AS id, mime`,
    [n, txt(etiqueta, '', 60) || null, img.mime, img.datos, img.ancho, img.alto, img.datos.length]);
  return { id: l.id, mime: l.mime };
}

export async function renombrarLogo(sql, id, nombre, etiqueta) {
  const n = txt(nombre, '', 80);
  if (!UUID.test(String(id || '')) || !n) return { error: 'Logo o nombre inválido' };
  const r = await sql.query(`UPDATE mk_logos SET name = $2, tag = $3 WHERE id = $1::uuid`, [id, n, txt(etiqueta, '', 60) || null]);
  return r.rowCount ? {} : { error: 'Logo no encontrado' };
}

export async function eliminarLogo(sql, id) {
  if (!UUID.test(String(id || ''))) return { error: 'Logo inválido' };
  const { marca } = await cargarMarca(sql);
  if (marca.cabecera.logo_id === String(id).toLowerCase() || marca.pie.logo_id === String(id).toLowerCase()) return { error: 'Ese logo está en uso en la cabecera o el pie. Elige otro logo primero.', status: 409 };
  const r = await sql.query(`DELETE FROM mk_logos WHERE id = $1::uuid`, [id]);
  return r.rowCount ? {} : { error: 'Logo no encontrado', status: 404 };
}

export async function leerLogo(sql, id) {
  if (!UUID.test(String(id || ''))) return null;
  const { rows: [l] } = await sql.query(`SELECT mime, data FROM mk_logos WHERE id = $1::uuid`, [id]);
  return l || null;
}

// Contexto para dibujar: base pública (de MK_PUBLIC_BASE_URL) + mapa de logos.
export const basePublica = (env = process.env) => String(env.MK_PUBLIC_BASE_URL || BASE_PUBLICA_POR_DEFECTO).trim().replace(/\/+$/, '');
