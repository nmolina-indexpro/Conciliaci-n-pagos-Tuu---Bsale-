// /lib/reuniones-correo.js
// Correo del informe de una reunión, con el mismo orden que las notas de Scribbl: fecha y duración, «En resumen», tareas, y las notas completas por tema con la
// hora de cada punto. Funciones puras. Lo arma el servidor a partir de lo guardado; a los participantes NUNCA van los avances ni los borradores privados.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const hora = (seg) => {
  if (!Number.isInteger(seg) || seg < 0) return '';
  const h = Math.floor(seg / 3600), m = Math.floor(seg / 60) % 60, s = String(seg % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};
const fechaLarga = (d) => new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d));
export const puntosResumen = (R) => (Array.isArray(R?.resumen) ? R.resumen : R?.resumen ? [R.resumen] : []);

export function asuntoInforme(reunion) {
  return `Reunión: ${reunion.titulo || 'sin nombre'} · ${fechaLarga(reunion.creado_en)}`;
}

// enlace: URL de la reunión en el ERP (solo para el correo de revisión del dueño; sin ella no hay botón ni enlaces en las horas).
export function htmlInforme({ reunion, tareas, mensaje = '', enlace = '' }) {
  const R = reunion.resumen || {};
  const li = (contenido, extra = '') => `<li style="margin:4px 0;">${contenido}${extra}</li>`;
  const ul = (items) => `<ul style="margin:6px 0 0;padding-left:20px;">${items.join('')}</ul>`;
  const h = (t) => `<h3 style="font-size:15px;margin:22px 0 4px;color:#1F2A24;">${esc(t)}</h3>`;
  const marca = (seg) => {
    const t = hora(seg);
    if (!t) return '';
    return enlace ? ` <a href="${esc(enlace)}&amp;t=${seg}" style="color:#0F766E;font-size:12px;">${t}</a>` : ` <span style="color:#6B7568;font-size:12px;">${t}</span>`;
  };
  const min = Math.max(1, Math.round((reunion.duracion_seg || 0) / 60));
  const temas = (R.temas || []).map((t) => h(t.titulo) + ul([
    ...(t.intro ? [li(esc(t.intro))] : []),
    ...(t.puntos || []).map((p) => li(esc(p.texto) + marca(p.seg), p.detalles?.length ? ul(p.detalles.map((d) => li(esc(d)))) : '')),
  ])).join('');
  const filas = (tareas || []).map((t) => `<tr>
    <td style="padding:8px 0;border-top:1px solid #E3E7DC;">${t.hecha ? '&#9745;' : '&#9744;'} ${esc(t.texto)}${t.plazo ? ` <span style="color:#6B7568;">(${esc(t.plazo)})</span>` : ''}<br><span style="color:#6B7568;font-size:12px;">${esc(t.responsable || 'Sin asignar')}</span></td></tr>`).join('');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1F2A24;max-width:680px;margin:0 auto;">
    ${mensaje ? `<p style="white-space:pre-wrap;">${esc(mensaje)}</p>` : ''}
    <div style="color:#6B7568;font-size:12px;">${esc(fechaLarga(reunion.creado_en))} · ${min} ${min === 1 ? 'minuto' : 'minutos'}</div>
    <h2 style="font-size:21px;margin:4px 0 10px;">${esc(reunion.titulo || 'Reunión')}</h2>
    ${R.gist ? `<p style="margin:0 0 12px;"><b>En resumen:</b> ${esc(R.gist)}</p>` : ''}
    ${filas ? `${h('Tareas')}<table role="presentation" style="width:100%;border-collapse:collapse;">${filas}</table>` : ''}
    ${enlace ? `<p style="margin:18px 0;"><a href="${esc(enlace)}" style="background:#0F766E;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:700;">Revisar y enviar desde el ERP</a></p>` : ''}
    ${h('Resumen')}${ul(puntosResumen(R).map((x) => li(esc(x))))}
    ${temas}
  </div>`;
}
