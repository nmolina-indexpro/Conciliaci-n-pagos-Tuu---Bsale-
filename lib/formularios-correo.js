// /lib/formularios-correo.js
// Correo semanal de Formularios (notificación 'formularios-resumen-semanal', viernes): cuántos formularios se recibieron en la semana, la tasa de conversión, cómo le fue a cada
// formulario frente a la semana anterior, dónde y desde qué fuente llegan, qué formularios nuevos se agregaron y qué hay que revisar.
// Función pura (sin red ni base de datos): recibe lo que arma resumenSemanalFormularios (lib/formularios.js) y devuelve { asunto, html }. Sin montos: solo cantidades y porcentajes.

import { armarCorreo, tarjetas, avisos, seccion, tabla, vacio, chip, num, dec, esc, plural, fechaLarga, masEnElErp } from './correo-base.js';

const LIMITE_TABLA = 12;
const ETIQUETA_TIPO = { erp: 'ERP', tickets: 'Landing', externo: 'Externo' };

const pct = (v) => (v == null ? '—' : `${dec(v, 1)}%`);
// Diferencia con la semana anterior: chip verde si sube, rojo si baja, gris si igual.
function variacion(actual, anterior) {
  const d = (actual || 0) - (anterior || 0);
  if (d === 0) return chip('igual', 'gris');
  return chip(`${d > 0 ? '+' : '−'}${num(Math.abs(d))}`, d > 0 ? 'verde' : 'rojo');
}
function textoVariacion(actual, anterior) {
  const d = (actual || 0) - (anterior || 0);
  if (d === 0) return 'igual que la semana anterior';
  return `${num(Math.abs(d))} ${d > 0 ? 'más' : 'menos'} que la semana anterior (${num(anterior || 0)})`;
}
function textoPuntos(actual, anterior) {
  if (actual == null || anterior == null) return anterior == null ? 'sin semana anterior para comparar' : '';
  const d = Math.round((actual - anterior) * 10) / 10;
  if (d === 0) return 'igual que la semana anterior';
  return `${dec(Math.abs(d), 1)} ${d > 0 ? 'puntos más' : 'puntos menos'} que la semana anterior (${pct(anterior)})`;
}

// r = salida de resumenSemanalFormularios: { desde, hasta, formularios: [{ ..., anterior: {vistas,inicios,envios} }], totales, anteriores, paginas, fuentes, nuevos, sin_ticket }
export function armarCorreoFormularios(r, { urlBase = 'https://erp.indexstore.cl' } = {}) {
  const t = r.totales, a = r.anteriores;
  const lista = r.formularios.filter((f) => f.vistas || f.envios || f.anterior.vistas || f.anterior.envios);
  const conActividad = [...lista].sort((x, y) => (y.envios - x.envios) || (y.vistas - x.vistas));

  const cifras = tarjetas([
    { etiqueta: 'Formularios recibidos', cifra: num(t.envios), sub: textoVariacion(t.envios, a.envios), tono: t.envios >= a.envios ? 'verde' : 'naranja' },
    { etiqueta: 'Conversión', cifra: pct(t.conversion), sub: textoPuntos(t.conversion, a.conversion) || 'envíos ÷ vistas', tono: 'azul' },
    { etiqueta: 'Vistas', cifra: num(t.vistas), sub: `${num(t.inicios)} empezaron a llenarlo`, tono: 'gris' },
    { etiqueta: 'Formularios nuevos', cifra: num(r.nuevos.length), sub: r.nuevos.length ? 'agregados esta semana' : 'ninguno esta semana', tono: r.nuevos.length ? 'azul' : 'gris' },
  ]);

  // ── Lo que destaca / requiere atención ──
  const av = [];
  const sinEnvios = lista.filter((f) => f.mide_envios && f.vistas >= 30 && f.envios === 0);
  if (sinEnvios.length) av.push({ tono: 'rojo', texto: `<b>${esc(sinEnvios.map((f) => f.nombre).join(', '))}</b>: ${plural(sinEnvios.length, 'tuvo', 'tuvieron')} muchas vistas y <b>ningún envío</b>. Conviene probarlo${sinEnvios.length === 1 ? '' : 's'} desde la tienda por si algo está fallando.` });
  if (r.sin_ticket > 0) av.push({ tono: 'naranja', texto: `<b>${num(r.sin_ticket)}</b> ${plural(r.sin_ticket, 'respuesta no generó', 'respuestas no generaron')} ticket (falta teléfono o correo, o falló la creación). Se ven en la pestaña Respuestas de cada formulario.` });
  const sinVistas = r.formularios.filter((f) => f.estado === 'activo' && !f.lugares_14d && f.tipo !== 'externo');
  if (sinVistas.length) av.push({ tono: 'amarillo', texto: `Sin vistas en 14 días: <b>${esc(sinVistas.map((f) => f.nombre).join(', '))}</b>. Puede que ya no esté en ninguna página o que la página no cargue el script de medición.` });
  const mejores = lista.filter((f) => f.mide_envios && f.vistas >= 20 && f.envios > 0).sort((x, y) => y.conversion - x.conversion);
  if (mejores.length) av.push({ tono: 'verde', texto: `El que mejor convirtió: <b>${esc(mejores[0].nombre)}</b> (${pct(mejores[0].conversion)}, ${num(mejores[0].envios)} ${plural(mejores[0].envios, 'envío', 'envíos')} de ${num(mejores[0].vistas)} vistas).` });
  if (r.nuevos.length) av.push({ tono: 'azul', texto: `${plural(r.nuevos.length, 'Formulario nuevo', 'Formularios nuevos')}: <b>${esc(r.nuevos.map((n) => n.nombre).join(', '))}</b>${r.nuevos.some((n) => n.detectado) ? ' (los marcados como detectados se encontraron solos en la tienda)' : ''}.` });
  const bloqueAvisos = av.length ? avisos(av, 'Lo que destaca') : '';

  // ── Detalle por formulario ──
  const filas = conActividad.slice(0, LIMITE_TABLA).map((f) => [
    `<b>${esc(f.nombre)}</b> ${chip(ETIQUETA_TIPO[f.tipo] || f.tipo, 'gris')}`,
    num(f.vistas), num(f.inicios), f.mide_envios ? `<b>${num(f.envios)}</b>` : '<span style="color:#94a3b8">— *</span>',
    f.mide_envios ? pct(f.conversion) : '—', f.mide_envios ? variacion(f.envios, f.anterior.envios) : '',
  ]);
  const cols = [{ titulo: 'Formulario' }, { titulo: 'Vistas', alinear: 'right' }, { titulo: 'Inicios', alinear: 'right' }, { titulo: 'Envíos', alinear: 'right' }, { titulo: 'Conv.', alinear: 'right' }, { titulo: 'vs. semana ant.', alinear: 'right' }];
  const hayZoho = conActividad.some((f) => !f.mide_envios);
  const detalle = filas.length
    ? seccion('Resultado por formulario', 'Los que más envíos tuvieron primero.', tabla(cols, filas, { pie: [conActividad.length > LIMITE_TABLA ? masEnElErp(conActividad.length - LIMITE_TABLA, 'Soporte › Formularios') : '', hayZoho ? '* Zoho Forms incrustado: solo se miden vistas e inicios, no los envíos.' : ''].filter(Boolean).join(' ') || null }))
    : vacio('Esta semana ningún formulario tuvo vistas ni envíos. Si esperabas movimiento, revisa que las páginas carguen el script de medición.', 'amarillo');

  const filasPaginas = r.paginas.map((p) => [esc(p.pagina.replace(/^https?:\/\/(www\.)?/, '')), num(p.vistas), `<b>${num(p.envios)}</b>`]);
  const dondeLlegan = filasPaginas.length ? seccion('Desde qué páginas llegan', 'Las páginas con más envíos de la semana.', tabla([{ titulo: 'Página' }, { titulo: 'Vistas', alinear: 'right' }, { titulo: 'Envíos', alinear: 'right' }], filasPaginas)) : '';
  const filasFuentes = r.fuentes.map((p) => [esc(p.fuente), num(p.vistas), `<b>${num(p.envios)}</b>`, pct(p.vistas ? Math.round((p.envios / p.vistas) * 1000) / 10 : null)]);
  const porFuente = filasFuentes.length ? seccion('Por fuente de visita', 'De dónde venía la gente que envió formularios.', tabla([{ titulo: 'Fuente' }, { titulo: 'Vistas', alinear: 'right' }, { titulo: 'Envíos', alinear: 'right' }, { titulo: 'Conv.', alinear: 'right' }], filasFuentes)) : '';

  const cuerpo = cifras + bloqueAvisos + detalle + dondeLlegan + porFuente;
  const leyenda = '<b>Vista</b> = el formulario apareció en pantalla; <b>inicio</b> = la persona tocó un campo; <b>envío</b> = lo envió; <b>conversión</b> = envíos ÷ vistas. '
    + 'La semana son los últimos 7 días contados hasta hoy y se compara con los 7 anteriores. La conversión total solo cuenta formularios cuyos envíos se pueden medir.';

  const conv = t.conversion == null ? 'sin conversión' : `conversión ${pct(t.conversion)}`;
  return {
    asunto: `Formularios de la semana: ${num(t.envios)} ${plural(t.envios, 'envío', 'envíos')}, ${conv}`,
    html: armarCorreo({
      etiqueta: 'IndexStore · Sitio web', titulo: 'Formularios de la semana',
      subtitulo: `Del ${fechaLarga(r.desde)} al ${fechaLarga(r.hasta)} · comparado con los 7 días anteriores`,
      cuerpo, leyenda, boton: { url: `${urlBase}/formularios.html`, texto: 'Abrir Formularios en el ERP' },
    }),
  };
}

// ---------------- Acuse de recibo al cliente (formulario de postventa) ----------------
// Le devuelve al cliente lo que envió, con el N° de ticket. El asunto lleva [#N]: si responde, la respuesta se suma al mismo ticket.
// El formulario es público, así que el texto del cliente se recorta y se le quitan los enlaces: no debe servir para mandar publicidad a correos ajenos.
const sinEnlaces = (v, max) => String(v || '').replace(/(?:https?:\/\/|www\.)\S+/gi, '[enlace]').trim().slice(0, max);

export function armarCorreoAcusePostventa({ numero, nombre, filas = [], descripcion = '', conFoto = false }) {
  const primer = sinEnlaces(nombre, 40).split(/\s+/)[0] || '';
  const saludo = primer ? `Hola ${primer},` : 'Hola,';
  const datos = [...filas.map(([e, v]) => [e, sinEnlaces(v, 120)]), ['Foto adjunta', conFoto ? 'Sí' : 'No']].filter((f) => f[1]);
  const detalle = sinEnlaces(descripcion, 1500);
  const asunto = `Recibimos tu solicitud de postventa [#${numero}]`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1F2A24;max-width:620px;margin:0 auto">
  <div style="background:#0F766E;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0;font-weight:700;font-size:16px">IndexStore · Postventa</div>
  <div style="border:1px solid #E3E7DC;border-top:none;padding:20px;border-radius:0 0 8px 8px">
    <p style="margin-top:0">${esc(saludo)}</p>
    <p>Recibimos tu solicitud y quedó registrada con el <b>ticket N° ${esc(numero)}</b>. Nuestro equipo la revisará y te contactará.</p>
    <p style="font-weight:700;margin-bottom:4px">Esto es lo que nos enviaste</p>
    <table style="border-collapse:collapse;width:100%">${datos.map(([e, v]) => `<tr><td style="padding:6px 14px 6px 0;color:#6B7568;vertical-align:top;border-bottom:1px solid #EEF1E9;width:42%">${esc(e)}</td><td style="padding:6px 0;border-bottom:1px solid #EEF1E9">${esc(v)}</td></tr>`).join('')}</table>
    ${detalle ? `<p style="font-weight:700;margin:16px 0 6px">Tu descripción</p>
    <div style="background:#F7F8F3;border:1px solid #E3E7DC;border-radius:8px;padding:12px;white-space:pre-line">${esc(detalle)}</div>` : ''}
    <p style="margin-top:18px">¿Quieres agregar información o una foto? <b>Responde este correo</b> y quedará en el mismo ticket.</p>
    <p style="margin-bottom:0">Equipo de IndexStore</p>
    <p style="color:#6B7568;font-size:12px;margin:16px 0 0">Recibes este correo porque se envió una solicitud de postventa en indexstore.cl con tu dirección. Si no fuiste tú, puedes ignorarlo.</p>
  </div></div>`;
  const texto = `${saludo}\n\nRecibimos tu solicitud y quedó registrada con el ticket N° ${numero}. Nuestro equipo la revisará y te contactará.\n\n${datos.map(([e, v]) => `${e}: ${v}`).join('\n')}${detalle ? `\n\nTu descripción:\n${detalle}` : ''}\n\nPara agregar información o una foto, responde este correo y quedará en el mismo ticket.\n\nEquipo de IndexStore`;
  return { asunto, html, texto };
}

// ---------------- Confirmación de la orden de servicio express (ingreso con retiro en el día) ----------------
// El formulario se puede llenar desde cualquier parte, así que no afirma que el equipo ya esté en el taller. Los datos del cliente van sin enlaces;
// las constancias y los términos son los del formulario (los escribe el equipo).
export function armarCorreoOrdenExpress({ numero, numeroOs, nombre, filas = [], comentarios = '', constancias = [], terminos = [] }) {
  const primer = sinEnlaces(nombre, 40).split(/\s+/)[0] || '';
  const saludo = primer ? `Hola ${primer},` : 'Hola,';
  const datos = filas.map(([e, v]) => [e, sinEnlaces(v, 120)]).filter((f) => f[1]);
  const detalle = sinEnlaces(comentarios, 1500);
  const asunto = `Orden de Servicio N°${numeroOs} — IndexStore [#${numero}]`;
  const caja = 'background:#F7F8F3;border:1px solid #E3E7DC;border-radius:8px;padding:12px;font-size:12.5px;white-space:pre-line';
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1F2A24;max-width:620px;margin:0 auto">
  <div style="background:#0F766E;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0;font-weight:700;font-size:16px">IndexStore · Servicio Técnico</div>
  <div style="border:1px solid #E3E7DC;border-top:none;padding:20px;border-radius:0 0 8px 8px">
    <p style="margin-top:0">${esc(saludo)}</p>
    <p>Registramos tu ingreso con retiro en el día como <b>Orden de Servicio N°${esc(numeroOs)}</b>. El equipo se deja en el taller y se retira al terminar la jornada o cuando te avisemos que está listo.</p>
    <table style="border-collapse:collapse;width:100%">${datos.map(([e, v]) => `<tr><td style="padding:6px 14px 6px 0;color:#6B7568;vertical-align:top;border-bottom:1px solid #EEF1E9;width:42%">${esc(e)}</td><td style="padding:6px 0;border-bottom:1px solid #EEF1E9">${esc(v)}</td></tr>`).join('')}</table>
    ${detalle ? `<p style="font-weight:700;margin:16px 0 6px">Tus comentarios</p><div style="${caja}">${esc(detalle)}</div>` : ''}
    ${constancias.length ? `<p style="font-weight:700;margin:16px 0 6px">Esto es lo que aceptaste</p><ul style="padding-left:18px;margin:0">${constancias.map((c) => `<li style="margin-bottom:6px">${esc(c)}</li>`).join('')}</ul>` : ''}
    ${terminos.map((t) => `<p style="font-weight:700;margin:16px 0 6px">${esc(t.titulo)}</p><div style="${caja}">${esc(t.texto)}</div>`).join('')}
    <p style="margin-top:18px">Si tienes dudas, <b>responde este correo</b> y quedará en tu orden.</p>
    <p style="margin-bottom:0">IndexStore Servicio Técnico</p>
    <p style="color:#6B7568;font-size:12px;margin:16px 0 0">Recibes este correo porque se ingresó una orden de servicio con tu dirección. Si no fuiste tú, puedes ignorarlo.</p>
  </div></div>`;
  const texto = [saludo, '', `Registramos tu ingreso con retiro en el día como Orden de Servicio N°${numeroOs}.`, '', ...datos.map(([e, v]) => `${e}: ${v}`),
    ...(detalle ? ['', 'Tus comentarios:', detalle] : []), ...(constancias.length ? ['', 'Esto es lo que aceptaste:', ...constancias.map((c) => '- ' + c)] : []),
    ...terminos.flatMap((t) => ['', t.titulo, t.texto]), '', 'Si tienes dudas, responde este correo.', '', 'IndexStore Servicio Técnico'].join('\n');
  return { asunto, html, texto };
}
