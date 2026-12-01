// /lib/correo-chat.js
// Correos del chat en vivo (lib/chat.js). Funciones puras de armado (sin red ni base de datos) y dos envíos:
//  1) Aviso al equipo cuando un cliente espera en la cola y nadie ha tomado el chat (notificación 'chat-sin-tomar', al instante; se administra en Usuarios > Notificaciones).
//     Diseño estándar de lib/correo-base.js y SIN montos, ventas ni costos: solo quién es, qué necesita y cuánto lleva esperando.
//  2) La conversación completa para el CLIENTE (transcripción), con su propio pie (no es una notificación interna). Nunca lleva las notas internas del equipo.
import { esc, tarjetas, avisos, seccion, datos, armarCorreo } from './correo-base.js';
import { obtenerSuscriptoresEmail, notificacionDebeEnviarse, marcarNotificacionEnviada } from './notificaciones.js';
import { asegurarTablaNotificaciones } from './db.js';
import { etiquetaTipo, primerNombre } from './chat-bot.js';

export const TIPO_AVISO_CHAT_SIN_TOMAR = 'chat-sin-tomar';
export const URL_BASE_ERP = 'https://erp.indexstore.cl';

const hora = (v) => new Date(v).toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hour12: false });
const fechaLarga = (v) => new Date(v).toLocaleDateString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'long', year: 'numeric' });
const duracion = (seg) => { const s = Math.max(0, Math.round(seg)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };
const urlSegura = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
const rutaDe = (u) => { try { const x = new URL(u); return (x.pathname + x.search).slice(0, 80) || '/'; } catch { return String(u || '').slice(0, 80); } };

// ---------------- Aviso al equipo: un cliente espera y nadie toma el chat ----------------
// s: fila de ch_sesiones (nombre, email, telefono, datos, pagina_actual, producto_titulo, dispositivo, cola_desde).
export function armarCorreoChatSinTomar(s, { urlBase = URL_BASE_ERP, ejemplo = false, ahora = Date.now() } = {}) {
  const d = s.datos || {};
  const espera = s.cola_desde ? (ahora - new Date(s.cola_desde).getTime()) / 1000 : 0;
  const tipo = d.tipo ? etiquetaTipo(d.tipo) : null;
  const necesita = [tipo, d.modelo].filter(Boolean).join(' · ');
  const kpis = tarjetas([
    { etiqueta: 'Cliente', cifra: esc(primerNombre(s.nombre) || 'Visitante'), sub: esc(s.nombre && s.nombre.includes(' ') ? s.nombre : ''), tono: 'azul' },
    { etiqueta: 'Espera', cifra: esc(duracion(espera)), sub: 'sin que nadie tome el chat', tono: 'naranja' },
    { etiqueta: 'Necesita', cifra: esc(tipo || 'Consulta'), sub: esc(d.modelo || ''), tono: 'gris' },
    { etiqueta: 'Desde', cifra: s.dispositivo === 'movil' ? 'Celular' : 'Computador', sub: '', tono: 'gris' },
  ]);
  const notas = [{ tono: 'naranja', texto: '<b>Un cliente está esperando a un ejecutivo en el chat de indexstore.cl.</b> Si nadie lo toma en poco más de un minuto, el asistente le pedirá su WhatsApp o correo y quedará como lead en Tickets.' }];
  const producto = urlSegura(s.producto_url);
  const contacto = datos([
    ['Qué necesita', esc(necesita || d.detalle || '')],
    ['Resumen', esc(d.detalle && necesita ? d.detalle : '')],
    ['Producto que mira', producto ? `<a href="${esc(producto)}">${esc(s.producto_titulo || producto)}</a>` : esc(s.producto_titulo || '')],
    ['Página', esc(s.pagina_actual ? rutaDe(s.pagina_actual) : '')],
    ['WhatsApp', esc(s.telefono || '')],
    ['Correo', esc(s.email || '')],
  ]);
  const cuerpo = kpis + avisos(notas) + seccion('Quién es', 'Lo que ya contó al asistente, para que no tenga que repetirlo.', contacto || '<p style="margin:0;color:#64748b;">Todavía no dejó más datos.</p>');
  const html = armarCorreo({
    etiqueta: 'IndexStore · Chat en vivo',
    titulo: 'Un cliente espera en el chat',
    subtitulo: `${esc(s.nombre || 'Visitante')}${ejemplo ? ' · EJEMPLO' : ''}`,
    cuerpo,
    boton: { url: `${urlBase}/chat-en-vivo.html`, texto: 'Abrir el Chat en vivo' },
    leyenda: 'este aviso sale una sola vez por conversación, cuando un chat lleva casi un minuto en la cola. Para tomarlo, abre el Chat en vivo, ponte Disponible y elige "Tomar chat".',
  });
  return { asunto: `Un cliente espera en el chat · ${s.nombre || 'Visitante'}${necesita ? ' · ' + necesita : ''}${ejemplo ? ' · EJEMPLO' : ''}`, html };
}

// Manda el aviso a quienes estén suscritos. Nunca debe hacer fallar el chat: quien lo llama lo envuelve en try/catch.
export async function avisarChatSinTomar({ sql, enviarCorreo }, s) {
  await asegurarTablaNotificaciones(sql);
  if (!(await notificacionDebeEnviarse(sql, TIPO_AVISO_CHAT_SIN_TOMAR))) return { enviado: false, motivo: 'notificación inactiva' };
  const destinatarios = await obtenerSuscriptoresEmail(sql, TIPO_AVISO_CHAT_SIN_TOMAR);
  if (!destinatarios.length) return { enviado: false, motivo: 'sin destinatarios' };
  const { asunto, html } = armarCorreoChatSinTomar(s);
  let enviados = 0; const errores = [];
  for (const para of destinatarios) {
    const r = await enviarCorreo({ para, asunto, html });
    if (r && r.enviado) enviados++; else errores.push(String((r && r.motivo) || 'sin motivo').slice(0, 200));
  }
  if (enviados > 0) await marcarNotificacionEnviada(sql, TIPO_AVISO_CHAT_SIN_TOMAR, { asunto, html });
  return { enviado: enviados > 0, enviados, errores };
}

// ---------------- La conversación para el cliente ----------------
const formatoTexto = (t) => esc(t).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" style="color:#0b57d0;">${u}</a>`).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const quien = (m, s) => (m.autor === 'visitante' ? 'Tú' : m.autor === 'agente' ? (primerNombre(m.autor_nombre) || 'Ejecutivo') + ' (IndexStore)' : 'Asistente de IndexStore');

// mensajes: [{ autor: 'visitante' | 'bot' | 'agente', autor_nombre, texto, tipo, creado_en }] (sin notas internas ni mensajes del sistema; igual se filtran por si acaso).
export function armarCorreoTranscripcion({ sesion, mensajes }, { urlSitio = 'https://www.indexstore.cl' } = {}) {
  const lista = (mensajes || []).filter((m) => ['visitante', 'bot', 'agente'].includes(m.autor));
  const nombre = primerNombre(sesion.nombre);
  const inicio = lista.length ? lista[0].creado_en : sesion.creado_en;
  const filas = lista.map((m) => {
    const propio = m.autor === 'visitante';
    const contenido = m.tipo === 'imagen' ? '<i style="color:#64748b;">[Foto enviada]</i>' : formatoTexto(m.texto);
    return `<tr><td style="padding:6px 0;"><div style="font-size:11.5px;color:#64748b;margin-bottom:2px;">${esc(quien(m, sesion))} · ${esc(hora(m.creado_en))}</div>
      <div style="display:inline-block;max-width:92%;padding:9px 12px;border-radius:12px;background:${propio ? '#e8f0fe' : '#f1f5f9'};color:#1b2a41;font-size:14px;line-height:1.5;">${contenido}</div></td></tr>`;
  }).join('');
  const cuerpo = `<p style="margin:0 0 14px;font-size:14px;">Hola${nombre ? ' ' + esc(nombre) : ''}, esta es la conversación que tuviste con IndexStore el ${esc(fechaLarga(inicio))}.</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #e3ebf8;">${filas}</table>`;
  const pie = `<b style="color:#0b2a5b;">IndexStore</b> · La Concepción 81, Of. 1904, Piso 19, Providencia (Metro Pedro de Valdivia)<br>
    WhatsApp +56 9 9315 5114 · <a href="${esc(urlSitio)}" style="color:#5b6b86;">indexstore.cl</a><br>
    Recibes este correo porque pediste la conversación en el chat de nuestro sitio. Es un mensaje automático: para continuar, escríbenos por WhatsApp.`;
  const html = armarCorreo({ etiqueta: 'IndexStore', titulo: 'Tu conversación con IndexStore', subtitulo: esc(fechaLarga(inicio)), cuerpo, boton: { url: urlSitio, texto: 'Ir a indexstore.cl' }, pie });
  const texto = [`Hola${nombre ? ' ' + nombre : ''}, esta es la conversación que tuviste con IndexStore el ${fechaLarga(inicio)}.`, '',
    ...lista.map((m) => `${quien(m, sesion)} (${hora(m.creado_en)}): ${m.tipo === 'imagen' ? '[Foto enviada]' : String(m.texto || '').replace(/\*/g, '')}`), '', 'IndexStore · indexstore.cl · WhatsApp +56 9 9315 5114'].join('\n');
  return { asunto: `Tu conversación con IndexStore · ${fechaLarga(inicio)}`, html, texto };
}

export async function enviarTranscripcionChat({ enviarCorreo }, { sesion, mensajes, para }) {
  const { asunto, html, texto } = armarCorreoTranscripcion({ sesion, mensajes });
  return await enviarCorreo({ para, asunto, html, texto });
}
