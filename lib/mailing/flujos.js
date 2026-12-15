// /lib/mailing/flujos.js
// Pestaña «Flow» de Mailing: flujos de seguimiento. Un flujo toma un grupo de personas (quienes hicieron clic en una campaña, quienes abrieron sin hacer clic, quienes no abrieron,
// o una lista que ya existe), espera unos días y les envía un segundo correo. La IA propone ese correo a partir del correo anterior y de lo que la gente clicó.
//
// Cómo se ejecuta (siempre con las mismas reglas de seguridad que cualquier campaña):
//  1. Arma la audiencia: solo personas suscritas, sin exclusión global (bajas, rebotes, quejas), que no sean internas y que no estén en las listas excluidas.
//  2. La guarda como una lista nueva «Flow · nombre · fecha» y crea una campaña normal con el correo de seguimiento.
//  3. Modo «revisar» (por defecto): la campaña queda en borrador para que una persona la revise y la lance. Modo «automático»: queda programada 15 minutos después y la lanza el cron horario.
// Un flujo se ejecuta una sola vez (estado «ejecutado»); para repetirlo se crea otro.

import { sendsValidos, LISTA_FIELES } from './fieles.js';
import { extraerBotones, sinUtm, personalizar, htmlATexto } from './plantilla.js';
import { validarBloques, renderizar, textoDeBloques } from './bloques.js';
import { contextoMarca, htmlConMarca } from './preparar.js';
import { cargarMarca } from './marca.js';
import { handlesEnTexto, leerProductos } from './productos.js';
import { generarCorreo } from './ia.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (cuerpo = {}) => ({ status: 200, cuerpo: { ok: true, ...cuerpo } });
const mal = (status, error) => ({ status, cuerpo: { error } });
const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const LISTA_INTERNA = 'Pruebas internas';
const DOMINIOS_INTERNOS = ['indexstore.cl', 'indexpro.cl'];
const VARS_MUESTRA = { first_name: 'Camila', last_name: 'Soto', company_name: 'Empresa Ejemplo', email: 'camila@ejemplo.cl', unsubscribe_url: '#' };
export const MINUTOS_ANTES_DE_LANZAR = 15;
const ESTADOS_CAMPANA_ORIGEN = ['sent', 'sending', 'paused'];

// Los tipos predefinidos: lo que ve la persona al elegir y lo que le pide la IA.
export const TIPOS_FLUJO = {
  clic: {
    nombre: 'Seguimiento a quienes hicieron clic',
    descripcion: 'Personas que hicieron un clic válido (no escáneres de seguridad) en una campaña, o solo en un botón o enlace de ella. Muestran interés: un segundo correo les facilita dar el paso.',
    espera: 3, campana: true,
  },
  abrio_sin_clic: {
    nombre: 'Abrieron pero no hicieron clic',
    descripcion: 'Abrieron el correo y no tocaron ningún botón. Se les manda el mismo tema con otro ángulo. La apertura es una estimación (los programas de correo de Apple y Google la inflan).',
    espera: 4, campana: true,
  },
  no_abrio: {
    nombre: 'No abrieron el correo',
    descripcion: 'Les llegó y no lo abrieron (según lo que se pudo medir). Se reenvía con un asunto nuevo. La apertura es una estimación: algunas personas lo leyeron sin que se registre.',
    espera: 5, campana: true,
  },
  lista: {
    nombre: 'Correo a una lista que ya existe',
    descripcion: 'Elige una lista (por ejemplo «Clientes fieles» o una creada a mano) y la fecha de envío. La IA propone el correo a partir de la última campaña enviada.',
    espera: 0, campana: false,
  },
};
const MODOS = ['revisar', 'automatico'];
const ESTADOS_FLUJO = ['borrador', 'activo', 'pausado', 'ejecutado'];

// Destino de un enlace sin parámetros de seguimiento (utm_*), para comparar «el mismo botón» aunque cambie la UTM o la barra final.
export function normalizarDestino(url) {
  try {
    const u = new URL(sinUtm(new URL(String(url).trim())));
    u.hash = ''; u.search = '';
    return (u.origin + u.pathname).toLowerCase().replace(/\/+$/, '');
  } catch { return String(url ?? '').trim().toLowerCase(); }
}

// ── Audiencia ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// Enlaces del correo de una campaña con las personas (clic válido) que los tocaron; también los botones sin clics.
export async function enlacesDeCampana(sql, campanaId) {
  const { rows: [c] } = await sql`SELECT id, html_snapshot FROM mk_campaigns WHERE id = ${campanaId}`;
  if (!c) return [];
  const porDestino = new Map();
  for (const f of await sendsValidos(sql, [campanaId])) {
    if (f.estado !== 'subscribed' || f.suprimido || f.interno) continue; // solo cuentan personas a las que se les puede volver a escribir
    const vistos = new Set();
    for (const e of f.enlaces || []) {
      if (/\/u\//.test(e)) continue; // enlace de baja
      const d = normalizarDestino(e);
      if (vistos.has(d)) continue; vistos.add(d);
      porDestino.set(d, (porDestino.get(d) || 0) + 1);
    }
  }
  const botones = extraerBotones(c.html_snapshot);
  const nombres = new Map();
  for (const b of botones) { const d = normalizarDestino(b.url); if (!nombres.has(d)) nombres.set(d, b.nombre); }
  for (const d of nombres.keys()) if (!porDestino.has(d)) porDestino.set(d, 0);
  return [...porDestino.entries()].map(([url, personas]) => ({ url, personas, boton: nombres.get(url) || null })).sort((a, b) => b.personas - a.personas || a.url.localeCompare(b.url));
}

// Quiénes son candidatos antes de aplicar los filtros de seguridad (ids de contactos).
async function candidatos(sql, f) {
  if (f.tipo === 'lista') {
    if (!UUID.test(f.list_id || '')) return [];
    const { rows } = await sql`SELECT contact_id FROM mk_list_members WHERE list_id = ${f.list_id}`;
    return rows.map(r => r.contact_id);
  }
  if (!UUID.test(f.campaign_id || '')) return [];
  const validos = await sendsValidos(sql, [f.campaign_id]);
  if (f.tipo === 'clic') {
    const destino = f.enlace ? normalizarDestino(f.enlace) : null;
    return [...new Set(validos.filter(v => !destino || (v.enlaces || []).some(e => normalizarDestino(e) === destino)).map(v => v.contact_id))];
  }
  const conClic = [...new Set(validos.map(v => v.contact_id))];
  const { rows } = f.tipo === 'abrio_sin_clic'
    ? await sql`SELECT DISTINCT contact_id FROM mk_sends WHERE campaign_id = ${f.campaign_id} AND delivered_at IS NOT NULL AND first_open_at IS NOT NULL AND NOT (contact_id = ANY(${conClic}::uuid[]))`
    : await sql`SELECT DISTINCT contact_id FROM mk_sends WHERE campaign_id = ${f.campaign_id} AND delivered_at IS NOT NULL AND first_open_at IS NULL AND NOT (contact_id = ANY(${conClic}::uuid[]))`;
  return rows.map(r => r.contact_id);
}

// Filtros de seguridad: solo suscritos, sin exclusión global, no internos, fuera de las listas excluidas.
async function clasificar(sql, ids, excluidas) {
  if (!ids.length) return [];
  const ex = (Array.isArray(excluidas) ? excluidas : []).filter(x => UUID.test(x));
  const { rows } = await sql`
    SELECT c.id AS contact_id, c.email::text AS email, c.first_name, c.last_name, c.company_name, c.status::text AS estado,
           EXISTS (SELECT 1 FROM mk_suppressions x WHERE x.email = c.email) AS suprimido,
           (lower(split_part(c.email::text, '@', 2)) = ANY(${DOMINIOS_INTERNOS}::text[])
             OR EXISTS (SELECT 1 FROM mk_list_members m JOIN mk_lists l ON l.id = m.list_id WHERE l.name = ${LISTA_INTERNA} AND m.contact_id = c.id)) AS interno,
           EXISTS (SELECT 1 FROM mk_list_members m WHERE m.contact_id = c.id AND m.list_id = ANY(${ex}::uuid[])) AS excluido
      FROM mk_contacts c WHERE c.id = ANY(${ids}::uuid[]) ORDER BY c.email`;
  return rows;
}

export async function destinatariosFlujo(sql, f) {
  const ids = await candidatos(sql, f);
  const filas = await clasificar(sql, ids, f.exclude_lists);
  const elegibles = filas.filter(r => r.estado === 'subscribed' && !r.suprimido && !r.interno && !r.excluido);
  return {
    candidatos: ids.length,
    elegibles,
    descartados: {
      no_suscritos: filas.filter(r => r.estado !== 'subscribed' || r.suprimido).length,
      internos: filas.filter(r => r.estado === 'subscribed' && !r.suprimido && r.interno).length,
      en_listas_excluidas: filas.filter(r => r.estado === 'subscribed' && !r.suprimido && !r.interno && r.excluido).length,
    },
  };
}

// ── Validación y lectura ────────────────────────────────────────────────────────────────────────────────────────────────────────────

async function validar(sql, b, previo = null) {
  const name = texto(b.name, 120);
  if (!name) return { error: 'El flujo necesita un nombre' };
  const tipo = String(b.tipo || '');
  if (!TIPOS_FLUJO[tipo]) return { error: 'Elige el tipo de flujo' };
  const def = TIPOS_FLUJO[tipo];
  const f = { name, tipo, campaign_id: null, list_id: null, enlace: null, enviar_en: null, exclude_lists: [] };
  if (def.campana) {
    if (!UUID.test(b.campaign_id || '')) return { error: 'Elige la campaña de origen' };
    const { rows: [c] } = await sql`SELECT id, status::text AS status FROM mk_campaigns WHERE id = ${b.campaign_id}`;
    if (!c) return { error: 'La campaña de origen no existe' };
    if (!ESTADOS_CAMPANA_ORIGEN.includes(c.status)) return { error: 'La campaña de origen todavía no se ha enviado' };
    f.campaign_id = c.id;
    if (tipo === 'clic' && b.enlace) f.enlace = texto(b.enlace, 500);
  } else {
    if (!UUID.test(b.list_id || '')) return { error: 'Elige la lista de destinatarios' };
    const { rows: [l] } = await sql`SELECT id FROM mk_lists WHERE id = ${b.list_id}`;
    if (!l) return { error: 'La lista elegida no existe' };
    f.list_id = l.id;
    if (b.enviar_en) {
      const d = new Date(b.enviar_en);
      if (Number.isNaN(d.getTime())) return { error: 'La fecha de envío no es válida' };
      f.enviar_en = d.toISOString();
    }
  }
  f.espera_dias = def.campana ? Math.min(60, Math.max(0, Number.isFinite(Number(b.espera_dias)) ? Math.floor(Number(b.espera_dias)) : def.espera)) : 0;
  const ex = (Array.isArray(b.exclude_lists) ? b.exclude_lists : []).filter(x => UUID.test(x));
  if (ex.length) {
    const { rows } = await sql`SELECT id FROM mk_lists WHERE id = ANY(${ex}::uuid[])`;
    if (rows.length !== new Set(ex).size) return { error: 'Alguna lista excluida ya no existe' };
    if (f.list_id && ex.includes(f.list_id)) return { error: 'La lista de destinatarios no puede estar también excluida' };
  }
  f.exclude_lists = [...new Set(ex)];
  f.modo = MODOS.includes(b.modo) ? b.modo : (previo?.modo || 'revisar');
  f.subject = b.subject === undefined ? (previo?.subject || null) : (texto(b.subject, 200) || null);
  return { f };
}

const COLUMNAS = `f.id, f.name, f.tipo, f.campaign_id, f.list_id, f.enlace, f.exclude_lists, f.espera_dias, f.enviar_en, f.template_id, f.subject, f.modo, f.estado, f.propuesta, f.resultado, f.created_at, f.updated_at,
  c.name AS campana_nombre, c.status::text AS campana_estado, c.subject AS campana_asunto, c.finished_at AS campana_termino, c.total_delivered AS campana_entregados,
  l.name AS lista_nombre, t.name AS plantilla_nombre`;
const UNIONES = `FROM mk_flows f LEFT JOIN mk_campaigns c ON c.id = f.campaign_id LEFT JOIN mk_lists l ON l.id = f.list_id LEFT JOIN mk_templates t ON t.id = f.template_id`;

// Cuándo se ejecutará: fecha fija (lista) o el término de la campaña de origen + los días de espera.
export function proximaEjecucion(f) {
  if (f.tipo === 'lista') return f.enviar_en ? new Date(f.enviar_en).toISOString() : null;
  if (!f.campana_termino) return null;
  return new Date(new Date(f.campana_termino).getTime() + (f.espera_dias || 0) * 86_400_000).toISOString();
}

async function cargar(sql, id) {
  if (!UUID.test(id || '')) return null;
  const { rows: [f] } = await sql.query(`SELECT ${COLUMNAS} ${UNIONES} WHERE f.id = $1`, [id]);
  return f || null;
}

async function listar(sql) {
  const { rows } = await sql.query(`SELECT ${COLUMNAS} ${UNIONES} ORDER BY f.created_at DESC LIMIT 200`);
  return rows.map(f => ({ ...f, proxima: proximaEjecucion(f), tiene_correo: !!f.template_id }));
}

// ── Propuesta del correo con IA ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ANGULO = {
  clic: 'Esas personas hicieron clic y mostraron interés, pero todavía no dieron el paso. Ayúdalas a decidir: recuerda el tema por el que se interesaron, resuelve la duda más probable y facilita escribir por WhatsApp.',
  abrio_sin_clic: 'Esas personas abrieron el correo y no tocaron ningún botón. Cambia el ángulo: parte por el problema del cliente, un solo beneficio claro y un botón principal.',
  no_abrio: 'Esas personas no abrieron el correo anterior. Es un reenvío: da 3 asuntos nuevos y distintos al original (más directos, con el problema del cliente) y un contenido más corto que resuma lo esencial.',
  lista: 'Es un correo para una lista de contactos conocida. Retoma el tema de la última campaña con un enfoque cercano.',
};

async function contextoCampana(sql, f) {
  // Campaña de origen; en el tipo «lista», la última campaña enviada.
  const { rows: [c] } = UUID.test(f.campaign_id || '')
    ? await sql`SELECT id, name, subject, template_id, html_snapshot FROM mk_campaigns WHERE id = ${f.campaign_id}`
    : await sql`SELECT id, name, subject, template_id, html_snapshot FROM mk_campaigns WHERE status = 'sent' ORDER BY COALESCE(finished_at, created_at) DESC LIMIT 1`;
  if (!c) return null;
  const { rows: [t] } = c.template_id ? await sql`SELECT html, bloques FROM mk_templates WHERE id = ${c.template_id}` : { rows: [] };
  const bloques = Array.isArray(t?.bloques) && t.bloques.length ? validarBloques(t.bloques).bloques : null;
  const textoCorreo = bloques ? textoDeBloques(bloques) : htmlATexto(c.html_snapshot || t?.html || '');
  return { campana: c, bloques, textoCorreo: String(textoCorreo || '').slice(0, 2500) };
}

// Genera el correo de seguimiento con Gemini y lo guarda como plantilla del flujo (se puede abrir y editar en «Diseño con IA»). No envía nada.
export async function proponerSeguimiento(sql, f, { instruccion = '', generar = generarCorreo, leer = leerProductos } = {}) {
  const ctx = await contextoCampana(sql, f);
  if (!ctx) throw Object.assign(new Error('Para proponer el correo hace falta una campaña enviada de la que partir'), { estado: 400 });
  const { campana } = ctx;
  let enlaces = [];
  if (f.tipo === 'clic' && UUID.test(f.campaign_id || '')) {
    enlaces = (await enlacesDeCampana(sql, f.campaign_id)).filter(e => e.personas > 0);
    if (f.enlace) enlaces = enlaces.filter(e => e.url === normalizarDestino(f.enlace));
    enlaces = enlaces.slice(0, 4);
  }
  const lineasEnlaces = enlaces.map(e => `- ${e.url}${e.boton ? ` (botón «${e.boton.replace(/^\d+-/, '').replace(/-/g, ' ')}»)` : ''}: ${e.personas} persona(s)`);
  const briefing = [
    `Segundo correo de SEGUIMIENTO a una campaña ya enviada: «${campana.subject}» (campaña «${campana.name}»).`,
    f.tipo === 'clic' && f.enlace ? `Va dirigido a quienes hicieron clic específicamente en ${normalizarDestino(f.enlace)}.` : '',
    ANGULO[f.tipo],
    'No repitas el correo anterior: sé más breve (4 a 6 bloques), con otro ángulo, un solo llamado principal y sin inventar precios, plazos ni garantías que no estén en los datos.',
    String(instruccion || '').trim() ? `Indicación de la persona: ${String(instruccion).trim().slice(0, 400)}` : '',
  ].filter(Boolean).join('\n');
  const datos = [
    `CORREO ANTERIOR (asunto «${campana.subject}»):\n${ctx.textoCorreo}`,
    lineasEnlaces.length ? `ENLACES QUE MÁS CLICARON (clics de personas):\n${lineasEnlaces.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const handles = handlesEnTexto(enlaces.map(e => e.url).join('\n'));
  let productos = [];
  if (handles.length) { try { productos = (await leer(handles)).productos || []; } catch { productos = []; } }
  const r = await generar({ briefing, datos, base: ctx.bloques, actual: null, instruccion: 'Es un correo de seguimiento: usa el estilo del correo base pero más corto, con otro ángulo y sin repetir los mismos bloques.', productos });
  return { ...r, productos_leidos: productos.length };
}

async function guardarPlantillaFlujo(sql, f, { asunto, preheader, bloques }) {
  const mc = await contextoMarca(sql);
  const html = renderizar({ ...mc, bloques, preheader: texto(preheader, 200) });
  const variables = [...new Set([...(asunto + html).matchAll(/\{\{\s*([a-z_]+)/gi)].map(m => m[1].toLowerCase()))];
  const nombre = texto(`Flow · ${f.name}`, 120);
  const json = JSON.stringify(bloques);
  if (UUID.test(f.template_id || '')) {
    const r = await sql`UPDATE mk_templates SET name = ${nombre}, subject = ${asunto}, preheader = ${texto(preheader, 200) || null}, html = ${html}, variables = ${variables}::text[], bloques = ${json}::jsonb, updated_at = now()
                         WHERE id = ${f.template_id} RETURNING id`;
    if (r.rows.length) return f.template_id;
  }
  const { rows: [t] } = await sql`INSERT INTO mk_templates (name, subject, preheader, html, variables, bloques) VALUES (${nombre}, ${asunto}, ${texto(preheader, 200) || null}, ${html}, ${variables}::text[], ${json}::jsonb) RETURNING id`;
  return t.id;
}

// ── Ejecución ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const fechaChile = ms => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });

async function remitenteDelFlujo(sql, f) {
  const { remitenteValido } = await import('./admin.js'); // import tardío: admin.js importa este módulo
  const { marca } = await cargarMarca(sql);
  let nombre = marca.remitente.nombre, correo = marca.remitente.correo, responder = marca.remitente.responder_a;
  if (!remitenteValido(correo)) {
    const { rows: [o] } = await sql`SELECT from_name, from_email, reply_to FROM mk_campaigns WHERE id = ${f.campaign_id} OR (${f.campaign_id}::uuid IS NULL AND status = 'sent') ORDER BY created_at DESC LIMIT 1`;
    if (o && remitenteValido(o.from_email)) { nombre = o.from_name; correo = o.from_email; responder = o.reply_to || responder; }
  }
  if (!remitenteValido(correo)) throw Object.assign(new Error('Falta el remitente: configúralo en Mailing > Configuración'), { estado: 400 });
  return { nombre: nombre || 'IndexStore', correo, responder: responder || null };
}

// Crea la lista y la campaña del flujo. Devuelve { destinatarios, campana_id, lista_id, modo } o { destinatarios: 0, nota } si no hay a quién enviar.
export async function ejecutarFlujo(sql, f, { ahora = Date.now() } = {}) {
  if (f.estado === 'ejecutado') throw Object.assign(new Error('Este flujo ya se ejecutó'), { estado: 409 });
  if (!UUID.test(f.template_id || '') || !texto(f.subject, 200)) throw Object.assign(new Error('Falta el correo de seguimiento: propónlo con la IA o elige el asunto'), { estado: 400 });
  const dest = await destinatariosFlujo(sql, f);
  if (!dest.elegibles.length) {
    const resultado = { destinatarios: 0, nota: 'No había personas a quienes enviar con las reglas de seguridad (suscritas, sin exclusiones, no internas)', ejecutado_at: new Date(ahora).toISOString(), candidatos: dest.candidatos, descartados: dest.descartados };
    await sql`UPDATE mk_flows SET estado = 'ejecutado', resultado = ${JSON.stringify(resultado)}::jsonb, updated_at = now() WHERE id = ${f.id}`;
    return resultado;
  }
  const rem = await remitenteDelFlujo(sql, f);
  const nombreLista = texto(`Flow · ${f.name} · ${fechaChile(ahora)}`, 120);
  const { rows: [lista] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${nombreLista}, ${'Armada por el flujo «' + texto(f.name, 80) + '». Se puede revisar antes de lanzar la campaña.'})
    ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  const contactos = dest.elegibles.map(r => r.contact_id);
  await sql`INSERT INTO mk_list_members (list_id, contact_id) SELECT ${lista.id}, unnest(${contactos}::uuid[]) ON CONFLICT DO NOTHING`;
  const audiencia = JSON.stringify({ lists: [lista.id], exclude_lists: f.exclude_lists || [] });
  const programada = f.modo === 'automatico' ? new Date(ahora + MINUTOS_ANTES_DE_LANZAR * 60_000).toISOString() : null;
  const { rows: [camp] } = await sql`INSERT INTO mk_campaigns (name, template_id, subject, from_name, from_email, reply_to, audience, rate_per_sec, status, scheduled_at, created_by)
    VALUES (${texto('Flow · ' + f.name, 120)}, ${f.template_id}, ${texto(f.subject, 200)}, ${rem.nombre}, ${rem.correo}, ${rem.responder}, ${audiencia}::jsonb, 14,
            ${programada ? 'scheduled' : 'draft'}::mk_campaign_status, ${programada}, 'flow') RETURNING id`;
  const resultado = { destinatarios: contactos.length, campana_id: camp.id, lista_id: lista.id, modo: f.modo, programada_para: programada, ejecutado_at: new Date(ahora).toISOString(), candidatos: dest.candidatos, descartados: dest.descartados };
  await sql`UPDATE mk_flows SET estado = 'ejecutado', resultado = ${JSON.stringify(resultado)}::jsonb, updated_at = now() WHERE id = ${f.id}`;
  return resultado;
}

// Cron horario: ejecuta los flujos activos cuya hora ya llegó. Un flujo con error se pausa (con el motivo) para no reintentar cada hora.
export async function ejecutarFlujosPendientes(sql, { ahora = Date.now() } = {}) {
  const { rows } = await sql.query(`SELECT ${COLUMNAS} ${UNIONES} WHERE f.estado = 'activo' ORDER BY f.created_at LIMIT 20`);
  const hechos = [];
  for (const f of rows) {
    const cuando = proximaEjecucion(f);
    if (!cuando || new Date(cuando).getTime() > ahora) continue;
    if (f.tipo !== 'lista' && f.campana_estado !== 'sent') continue; // la campaña de origen debe haber terminado
    try {
      const r = await ejecutarFlujo(sql, f, { ahora });
      hechos.push({ id: f.id, nombre: f.name, destinatarios: r.destinatarios, campana_id: r.campana_id || null });
    } catch (e) {
      await sql`UPDATE mk_flows SET estado = 'pausado', resultado = ${JSON.stringify({ error: String(e.message || e).slice(0, 300), at: new Date(ahora).toISOString() })}::jsonb, updated_at = now() WHERE id = ${f.id}`;
      hechos.push({ id: f.id, nombre: f.name, error: String(e.message || e).slice(0, 200) });
    }
  }
  return { revisados: rows.length, ejecutados: hechos };
}

// ── API (recurso mk-flujos) ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function vistaDelCorreo(sql, templateId) {
  if (!UUID.test(templateId || '')) return null;
  const { rows: [t] } = await sql`SELECT html, preheader, bloques FROM mk_templates WHERE id = ${templateId}`;
  if (!t) return null;
  return personalizar(await htmlConMarca(sql, t), VARS_MUESTRA);
}

export async function flujosRecurso(sql, { metodo = 'GET', query = {}, body = {}, generar = generarCorreo, leer = leerProductos, ahora = Date.now() } = {}) {
  if (metodo === 'GET') {
    if (query.id) {
      const f = await cargar(sql, query.id);
      return f ? ok({ flujo: { ...f, proxima: proximaEjecucion(f), tiene_correo: !!f.template_id }, html: await vistaDelCorreo(sql, f.template_id) }) : mal(404, 'Flujo no encontrado');
    }
    return ok({ flujos: await listar(sql), tipos: TIPOS_FLUJO });
  }
  if (metodo !== 'POST') return mal(405, 'Method not allowed');
  const accion = body.accion;

  if (accion === 'enlaces') {
    if (!UUID.test(body.campaign_id || '')) return mal(400, 'Campaña inválida');
    return ok({ enlaces: await enlacesDeCampana(sql, body.campaign_id) });
  }
  if (accion === 'estimar') {
    const v = await validar(sql, body);
    if (v.error && !/nombre/.test(v.error)) return mal(400, v.error);
    const f = v.f || { tipo: body.tipo, campaign_id: body.campaign_id, list_id: body.list_id, enlace: body.enlace || null, exclude_lists: body.exclude_lists };
    if (!TIPOS_FLUJO[f.tipo]) return mal(400, 'Elige el tipo de flujo');
    const d = await destinatariosFlujo(sql, f);
    return ok({ candidatos: d.candidatos, elegibles: d.elegibles.length, descartados: d.descartados, ejemplo: d.elegibles.slice(0, 6).map(r => ({ email: r.email, nombre: [r.first_name, r.last_name].filter(Boolean).join(' ') || null, empresa: r.company_name })) });
  }
  if (accion === 'guardar') {
    const previo = body.id ? await cargar(sql, body.id) : null;
    if (body.id && !previo) return mal(404, 'Flujo no encontrado');
    if (previo?.estado === 'ejecutado') return mal(409, 'Un flujo ya ejecutado no se puede editar: crea uno nuevo');
    const v = await validar(sql, body, previo);
    if (v.error) return mal(400, v.error);
    const f = v.f;
    if (previo) {
      await sql`UPDATE mk_flows SET name = ${f.name}, tipo = ${f.tipo}, campaign_id = ${f.campaign_id}, list_id = ${f.list_id}, enlace = ${f.enlace}, exclude_lists = ${JSON.stringify(f.exclude_lists)}::jsonb,
                espera_dias = ${f.espera_dias}, enviar_en = ${f.enviar_en}, subject = ${f.subject}, modo = ${f.modo}, updated_at = now() WHERE id = ${previo.id}`;
      return ok({ id: previo.id });
    }
    const { rows: [n] } = await sql`INSERT INTO mk_flows (name, tipo, campaign_id, list_id, enlace, exclude_lists, espera_dias, enviar_en, subject, modo, created_by)
      VALUES (${f.name}, ${f.tipo}, ${f.campaign_id}, ${f.list_id}, ${f.enlace}, ${JSON.stringify(f.exclude_lists)}::jsonb, ${f.espera_dias}, ${f.enviar_en}, ${f.subject}, ${f.modo}, ${texto(body.creado_por, 120) || null}) RETURNING id`;
    return ok({ id: n.id });
  }

  const f = await cargar(sql, body.id);
  if (!f) return mal(404, 'Flujo no encontrado');
  switch (accion) {
    case 'proponer': {
      if (f.estado === 'ejecutado') return mal(409, 'El flujo ya se ejecutó');
      let r;
      try { r = await proponerSeguimiento(sql, f, { instruccion: texto(body.instruccion, 400), generar, leer }); }
      catch (e) { return { status: e.estado === 400 ? 400 : 502, cuerpo: { error: String(e.message || e).slice(0, 400) } }; }
      const { bloques } = validarBloques(r.bloques);
      if (bloques.length <= 1) return mal(502, 'La IA devolvió un correo vacío. Intenta de nuevo.');
      const asunto = texto(f.subject && body.conservar_asunto ? f.subject : (r.asuntos?.[0] || f.subject || f.name), 200);
      const plantillaId = await guardarPlantillaFlujo(sql, f, { asunto, preheader: r.preheader, bloques });
      const propuesta = { asuntos: r.asuntos || [], preheader: r.preheader || '', alertas: r.alertas || [], modelo: r.modelo || null, instruccion: texto(body.instruccion, 400), generada_at: new Date(ahora).toISOString() };
      await sql`UPDATE mk_flows SET template_id = ${plantillaId}, subject = ${asunto}, propuesta = ${JSON.stringify(propuesta)}::jsonb, updated_at = now() WHERE id = ${f.id}`;
      return ok({ template_id: plantillaId, subject: asunto, ...propuesta, html: await vistaDelCorreo(sql, plantillaId) });
    }
    case 'asunto': {
      const asunto = texto(body.subject, 200);
      if (!asunto) return mal(400, 'Escribe el asunto');
      if (f.estado === 'ejecutado') return mal(409, 'El flujo ya se ejecutó');
      await sql`UPDATE mk_flows SET subject = ${asunto}, updated_at = now() WHERE id = ${f.id}`;
      if (UUID.test(f.template_id || '')) await sql`UPDATE mk_templates SET subject = ${asunto}, updated_at = now() WHERE id = ${f.template_id}`;
      return ok();
    }
    case 'activar': {
      if (f.estado === 'ejecutado') return mal(409, 'El flujo ya se ejecutó');
      if (!UUID.test(f.template_id || '') || !f.subject) return mal(400, 'Antes de activarlo, propón el correo de seguimiento con la IA');
      if (f.tipo !== 'lista' && f.campana_estado !== 'sent' && !ESTADOS_CAMPANA_ORIGEN.includes(f.campana_estado)) return mal(400, 'La campaña de origen no existe o no se ha enviado');
      await sql`UPDATE mk_flows SET estado = 'activo', resultado = NULL, updated_at = now() WHERE id = ${f.id}`;
      return ok();
    }
    case 'pausar': {
      const r = await sql`UPDATE mk_flows SET estado = 'pausado', updated_at = now() WHERE id = ${f.id} AND estado = 'activo' RETURNING id`;
      return r.rows.length ? ok() : mal(409, 'El flujo no está activo');
    }
    case 'ejecutar': {
      try { return ok({ resultado: await ejecutarFlujo(sql, f, { ahora }) }); }
      catch (e) { return mal(e.estado || 500, String(e.message || e).slice(0, 300)); }
    }
    case 'eliminar': {
      await sql`DELETE FROM mk_flows WHERE id = ${f.id}`;
      // El correo del flujo se borra si ninguna campaña lo usa (una campaña ya creada lo conserva).
      if (UUID.test(f.template_id || '')) await sql`DELETE FROM mk_templates WHERE id = ${f.template_id} AND NOT EXISTS (SELECT 1 FROM mk_campaigns WHERE template_id = ${f.template_id})`;
      return ok();
    }
    default: return mal(400, 'Acción no válida');
  }
}
