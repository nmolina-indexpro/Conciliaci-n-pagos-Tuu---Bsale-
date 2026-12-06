// /lib/mailing/plantilla.js
// Congelado y personalización del HTML de una campaña.
//  - Variables {{first_name}}, {{last_name}}, {{company_name}}, {{email}}, {{unsubscribe_url}}; con valor por defecto: {{first_name|cliente}}.
//  - Los valores se escapan para HTML (salvo las URL), y una variable desconocida o vacía queda en blanco (nunca se filtra "{{...}}" al cliente).
//  - Ley 19.496: todo correo lleva identificación del remitente, aviso de publicidad y enlace de baja. Si la plantilla no trae {{unsubscribe_url}}, se agrega un pie.

const URL_VARS = new Set(['unsubscribe_url']);

export const escaparHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function personalizar(texto, vars, { html = true } = {}) {
  return String(texto ?? '').replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi, (_, nombre, porDefecto) => {
    const clave = nombre.toLowerCase();
    let v = vars[clave];
    if (v === undefined || v === null || String(v).trim() === '') v = porDefecto !== undefined ? porDefecto.trim() : '';
    if (URL_VARS.has(clave) || !html) return String(v);
    return escaparHtml(v);
  });
}

export function pieDeBaja({ fromName, fromEmail }) {
  return `<div style="margin:24px auto 0;max-width:600px;padding:16px;font:12px/1.5 Arial,Helvetica,sans-serif;color:#6b7280;text-align:center;border-top:1px solid #e5e7eb">` +
    `Este es un correo publicitario enviado por ${escaparHtml(fromName)} (${escaparHtml(fromEmail)}). ` +
    `Si no deseas recibir más correos, <a href="{{unsubscribe_url}}" style="color:#6b7280">date de baja aquí</a>.</div>`;
}

// ── UTM por botón ────────────────────────────────────────────────────
// Todo enlace http(s) del correo sale con utm_source=mailing, utm_medium=email, utm_campaign=<nombre de la campaña> y utm_content=<N>-<texto del botón>
// (N = orden del enlace en el correo, así dos botones con el mismo texto no se mezclan). Se agrega al congelar, por eso cubre plantillas existentes y nuevas.
// No se tocan: la baja ({{unsubscribe_url}}), mailto:, tel:, anclas, enlaces con variables {{…}}. Una utm_* escrita a mano se respeta (salvo la antigua ERP / erp-mailing).
export const slugUtm = (s, max = 40) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

function textoDelEnlace(interior) {
  const alt = /<img[^>]*\balt\s*=\s*"([^"]+)"/i.exec(interior);
  const t = String(interior).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return slugUtm(t) || (alt ? slugUtm(alt[1]) : '') || 'enlace';
}

const ENLACE = /<a\b([^>]*?)\bhref\s*=\s*"([^"]*)"([^>]*)>([\s\S]*?)<\/a>/gi;
const esEnlaceMedible = url => /^https?:\/\//i.test(url) && !url.includes('{{');
export const sinUtm = u => { const c = new URL(u.toString()); for (const k of [...c.searchParams.keys()]) if (k.startsWith('utm_')) c.searchParams.delete(k); return c.toString(); };

// Botones (enlaces medibles) de un HTML, en el mismo orden y con el mismo nombre que agregarUtm: sirve para listar también los que no recibieron clics, incluso en
// campañas enviadas antes de que existiera la UTM (el nombre se calcula igual). url = destino sin utm_*.
export function extraerBotones(html) {
  const botones = []; let n = 0;
  for (const m of String(html ?? '').matchAll(ENLACE)) {
    const url = m[2].replace(/&amp;/g, '&').trim();
    if (!esEnlaceMedible(url)) continue;
    let u; try { u = new URL(url); } catch { continue; }
    n++;
    botones.push({ n, nombre: u.searchParams.get('utm_content') || `${n}-${textoDelEnlace(m[4])}`, url: sinUtm(u) });
  }
  return botones;
}

export function agregarUtm(html, { campana = '' } = {}) {
  const camp = slugUtm(campana, 60) || 'sin-nombre';
  let n = 0;
  return String(html ?? '').replace(ENLACE, (todo, antes, href, despues, interior) => {
    const url = href.replace(/&amp;/g, '&').trim();
    if (!esEnlaceMedible(url)) return todo;
    n++;
    let u; try { u = new URL(url); } catch { return todo; }
    const p = u.searchParams;
    if (p.get('utm_source') === 'ERP' && p.get('utm_medium') === 'erp-mailing') { p.delete('utm_source'); p.delete('utm_medium'); } // marca antigua
    const poner = (k, v) => { if (!p.has(k)) p.set(k, v); };
    poner('utm_source', 'mailing'); poner('utm_medium', 'email'); poner('utm_campaign', camp); poner('utm_content', `${n}-${textoDelEnlace(interior)}`);
    return `<a${antes}href="${escaparHtml(u.toString())}"${despues}>${interior}</a>`;
  });
}

// HTML final que se guarda en mk_campaigns.html_snapshot al lanzar (después de esto editar la plantilla no cambia la campaña).
export function congelarHtml({ html, preheader, fromName, fromEmail, campana = '' }) {
  let h = agregarUtm(html, { campana });
  // Las plantillas armadas por el diseñador de bloques ya traen su preheader oculto: no se repite (el texto duplicado también salía en la versión de texto plano).
  const yaLoTrae = p => [escaparHtml(p), String(p).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')].some(x => h.includes(x));
  if (preheader && String(preheader).trim() && !yaLoTrae(String(preheader).trim())) {
    const oculto = `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escaparHtml(preheader)}</div>`;
    h = /<body[^>]*>/i.test(h) ? h.replace(/<body[^>]*>/i, m => m + oculto) : oculto + h;
  }
  if (!/\{\{\s*unsubscribe_url\s*(?:\|[^}]*)?\}\}/i.test(h)) {
    const pie = pieDeBaja({ fromName, fromEmail });
    h = /<\/body>/i.test(h) ? h.replace(/<\/body>/i, pie + '</body>') : h + pie;
  }
  return h;
}

export function htmlATexto(html) {
  return String(html ?? '')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => `${t.replace(/<[^>]+>/g, '').trim()} (${href})`)
    .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
