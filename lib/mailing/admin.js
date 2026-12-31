// /lib/mailing/admin.js
// Operaciones de la pantalla de Mailing (solo administradores): panel, listas, plantillas, campañas, estimación, envío de prueba, reporte y búsqueda de contactos.
// `despachar` no toca req/res: recibe { metodo, query, body, sql, enviar } y devuelve { status, cuerpo }, así se prueba sin servidor.

import { randomUUID } from 'node:crypto';
import { emailValido, normalizarEmail } from './email.js';
import { congelarHtml, personalizar, htmlATexto, extraerBotones, sinUtm } from './plantilla.js';
import { estimarAudiencia, validarAudiencia } from './lanzar.js';
import { crearTokenBaja, urlBaja } from './token-baja.js';
import { enviarCorreoSes, consultarCuotaSes } from './ses.js';
import { clicsValidos, sendsValidos, sincronizarFieles, LISTA_FIELES } from './fieles.js';
import { sincronizarEmpresasTi, MIN_COMPRAS, MESES_VENTANA } from './empresas-ti.js';
import { diagnosticarCola } from './firma-qstash.js';
import { importarClientesShopify } from './shopify-clientes.js';
import { importarClientesBsale } from './bsale-clientes.js';
import { importarPedidosShopify } from './shopify-pedidos.js';
import { PLANTILLAS_INDEXSTORE } from './plantillas-indexstore.js';
import { REFERENCIA_ZOHO } from './zoho-referencia.js';
import { CAMPANAS_ZOHO } from './zoho-campanas.js';
import { validarBloques, renderizar, contenidoPerdido } from './bloques.js';
import { htmlConMarca, contextoMarca } from './preparar.js';
import { cargarMarca, guardarMarca, restaurarMarca, normalizarMarca, listarLogos, subirLogo, renombrarLogo, eliminarLogo, renderCabecera, renderPie, aplicarMarca, basePublica, LOGO_PREDETERMINADO_URL, FUENTES, MAX_BYTES_LOGO } from './marca.js';
import { armarCorreoIndexstore } from './plantillas-indexstore.js';
import { generarCorreo, reestructurarCorreo } from './ia.js';
import { CUPONES_SHOPIFY, normalizarCupon, configDeCopia, descripcionCupon, aplicarCupon } from './cupones.js';
import { handlesEnTexto, handlesDeBloques, leerProductos, enriquecerBloques } from './productos.js';
import { flujosRecurso } from './flujos.js';
import { formulariosParaMailing, previsualizarLista, armarLista, actualizarLista, desvincularLista } from './formularios-contactos.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (cuerpo = {}) => ({ status: 200, cuerpo: { ok: true, ...cuerpo } });
const mal = (status, error) => ({ status, cuerpo: { error } });
const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const MAX_HTML = 400_000;
const MAX_PRUEBA = 5;
const ESTADOS_EDITABLES = ['draft', 'scheduled'];
const VARS_MUESTRA = { first_name: 'Camila', last_name: 'Soto', company_name: 'Empresa Ejemplo', email: 'camila@ejemplo.cl', unsubscribe_url: '#' };

// Dominios desde los que se puede enviar (MK_FROM_DOMAINS="news.indexstore.cl,news.indexpro.cl"). Sin la variable no se restringe.
export function remitenteValido(correo, env = process.env) {
  if (!emailValido(correo)) return false;
  const dominios = String(env.MK_FROM_DOMAINS || '').split(/[,\s]+/).map(d => d.trim().toLowerCase()).filter(Boolean);
  return !dominios.length || dominios.includes(normalizarEmail(correo).split('@')[1]);
}

export function estadoConfiguracion(env = process.env) {
  return {
    ses: !!(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY),
    configuration_set: env.SES_CONFIGURATION_SET || null,
    cola: !!(env.QSTASH_TOKEN && env.QSTASH_CURRENT_SIGNING_KEY && env.QSTASH_NEXT_SIGNING_KEY),
    cola_url: env.QSTASH_URL ? String(env.QSTASH_URL).trim().replace(/^["']+|["']+$/g, '') : null,
    ia: !!env.GEMINI_API_KEY,
    eventos: !!env.MK_SNS_TOPIC_ARN,
    baja: !!env.MK_UNSUB_SECRET,
    programadas: !!env.CRON_SECRET,
    dominios_remitente: String(env.MK_FROM_DOMAINS || '').split(/[,\s]+/).filter(Boolean),
    base_publica: env.MK_PUBLIC_BASE_URL || 'https://erp.indexstore.cl',
  };
}

async function panel(sql) {
  const [contactos, supresiones, listas, plantillas, campanas] = await Promise.all([
    sql`SELECT status::text AS estado, count(*)::int AS n FROM mk_contacts GROUP BY status`,
    sql`SELECT reason, count(*)::int AS n FROM mk_suppressions GROUP BY reason`,
    sql`SELECT l.id, l.name, l.description, l.created_at, count(m.contact_id)::int AS miembros, (count(*) FILTER (WHERE c.status = 'subscribed'))::int AS suscritos
          FROM mk_lists l LEFT JOIN mk_list_members m ON m.list_id = l.id LEFT JOIN mk_contacts c ON c.id = m.contact_id GROUP BY l.id ORDER BY l.name`,
    sql`SELECT id, name, subject, preheader, updated_at, (bloques IS NOT NULL) AS tiene_bloques,
               (SELECT x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(bloques) = 'array' THEN bloques ELSE '[]'::jsonb END) x WHERE x->>'tipo' = 'cupon' LIMIT 1) AS cupon,
               (html LIKE '%{{cupon\_%') AS html_cupon
          FROM mk_templates ORDER BY updated_at DESC`,
    sql`SELECT id, name, status::text AS status, subject, from_name, from_email, reply_to, template_id, audience, scheduled_at, started_at, finished_at, rate_per_sec,
               total_recipients, total_sent, total_delivered, total_bounced, total_complaints, unique_opens, unique_clicks, total_unsubscribes, pause_reason, created_at, cupon
          FROM mk_campaigns ORDER BY created_at DESC LIMIT 100`,
  ]);
  const porEstado = Object.fromEntries(contactos.rows.map(r => [r.estado, r.n]));
  // Clics de personas por campaña (sin escáneres de seguridad): es lo que muestra la tabla de campañas en lugar del total bruto de SES.
  const conClics = campanas.rows.filter(c => c.unique_clicks > 0).map(c => c.id);
  const validosPorCampana = {};
  for (const v of await sendsValidos(sql, conClics, { conBajas: true })) validosPorCampana[v.campaign_id] = (validosPorCampana[v.campaign_id] || 0) + 1;
  for (const c of campanas.rows) { c.clics_brutos = c.unique_clicks; c.unique_clicks = validosPorCampana[c.id] || 0; }
  const { marca } = await cargarMarca(sql);
  return ok({
    remitente: marca.remitente,
    contactos: { total: Object.values(porEstado).reduce((a, b) => a + b, 0), ...porEstado },
    supresiones: { total: supresiones.rows.reduce((a, r) => a + r.n, 0), por_motivo: Object.fromEntries(supresiones.rows.map(r => [r.reason, r.n])) },
    listas: listas.rows, plantillas: plantillas.rows, campanas: campanas.rows, config: estadoConfiguracion(),
    referencia_zoho: REFERENCIA_ZOHO,
    plantillas_indexstore: PLANTILLAS_INDEXSTORE.map(p => ({ nombre: p.nombre, asunto: p.asunto, cargada: plantillas.rows.some(t => t.name === p.nombre) })),
  });
}

// ── Listas ───────────────────────────────────────────────────────────
async function listas(sql, b) {
  const nombre = texto(b.name, 120);
  if (b.accion === 'crear' || b.accion === 'renombrar') {
    if (!nombre) return mal(400, 'La lista necesita un nombre');
    try {
      if (b.accion === 'crear') {
        const { rows: [l] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${nombre}, ${texto(b.description, 300) || null}) RETURNING id`;
        return ok({ id: l.id });
      }
      if (!UUID.test(b.id || '')) return mal(400, 'Lista inválida');
      const r = await sql`UPDATE mk_lists SET name = ${nombre}, description = ${texto(b.description, 300) || null} WHERE id = ${b.id} RETURNING id`;
      return r.rows.length ? ok() : mal(404, 'Lista no encontrada');
    } catch (e) {
      if (/unique|duplicate/i.test(e.message)) return mal(409, 'Ya existe una lista con ese nombre');
      throw e;
    }
  }
  if (b.accion === 'empresas_ti') {
    // Arma/actualiza «Empresas TI y revendedores» desde las compras de Bsale (ver empresas-ti.js).
    const minCompras = Math.min(20, Math.max(1, parseInt(b.min_compras, 10) || MIN_COMPRAS));
    const meses = Math.min(60, Math.max(3, parseInt(b.meses, 10) || MESES_VENTANA));
    return ok({ ...(await sincronizarEmpresasTi(sql, { minCompras, meses })), min_compras: minCompras, meses });
  }
  if (b.accion === 'eliminar') {
    if (!UUID.test(b.id || '')) return mal(400, 'Lista inválida');
    const { rows: [u] } = await sql`SELECT count(*)::int AS n FROM mk_campaigns WHERE status IN ('draft', 'scheduled', 'sending', 'paused') AND audience::text LIKE ${'%' + b.id + '%'}`;
    if (u.n) return mal(409, `La lista se usa en ${u.n} campaña(s) sin terminar; cámbialas antes de eliminarla`);
    await sql`DELETE FROM mk_lists WHERE id = ${b.id}`; // los contactos no se borran, solo su pertenencia a la lista
    return ok();
  }
  return mal(400, 'Acción no válida');
}

// Contactos de una lista con TODOS sus datos (para desplegar la lista en la pantalla): búsqueda, filtro por estado, orden y paginación en el servidor
// (hay listas de decenas de miles). Los textos de orden salen de una lista fija, nunca del usuario.
const ESTADOS_CONTACTO = ['subscribed', 'unsubscribed', 'bounced', 'complained', 'pending'];
const ORDEN_CONTACTOS = {
  correo: 'c.email::text', nombre: "lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, ''))", empresa: "lower(COALESCE(c.company_name, ''))", estado: 'c.status::text',
  agregado: 'm.added_at', envio: 'c.last_sent_at', apertura: 'c.last_open_at', clic: 'c.last_click_at', creado: 'c.created_at',
};
async function listaContactos(sql, q) {
  if (!UUID.test(q.id || '')) return mal(400, 'Lista inválida');
  const { rows: [l] } = await sql`SELECT id, name, description FROM mk_lists WHERE id = ${q.id}`;
  if (!l) return mal(404, 'Lista no encontrada');
  const limite = Math.min(200, Math.max(10, parseInt(q.limite, 10) || 50));
  const desde = Math.max(0, parseInt(q.desde, 10) || 0);
  const buscado = normalizarEmail(texto(q.q, 80)).trim();
  const like = buscado ? '%' + buscado.replace(/[%_\\]/g, m => '\\' + m) + '%' : '';
  const estado = ESTADOS_CONTACTO.includes(q.estado) ? q.estado : '';
  const col = ORDEN_CONTACTOS[q.orden] || ORDEN_CONTACTOS.agregado;
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const filtro = `m.list_id = $1 AND ($2 = '' OR c.email::text ILIKE $2 OR lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) ILIKE $2 OR lower(COALESCE(c.company_name, '')) ILIKE $2 OR lower(COALESCE(c.company_rut, '')) ILIKE $2) AND ($3 = '' OR c.status::text = $3)`;
  const [filas, total, porEstado] = await Promise.all([
    sql.query(`SELECT c.id, c.email::text AS email, c.first_name, c.last_name, c.company_name, c.company_rut, c.business_line, c.source, c.tags, c.attributes, c.status::text AS status,
                      c.consent_source, c.consent_at, c.unsubscribed_at, c.last_sent_at, c.last_open_at, c.last_click_at, c.created_at, c.bsale_client_id, c.shopify_customer_id,
                      m.added_at, s.reason AS supresion, s.detail AS supresion_detalle
                 FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id LEFT JOIN mk_suppressions s ON s.email = c.email
                WHERE ${filtro} ORDER BY ${col} ${dir} NULLS LAST, c.email LIMIT $4 OFFSET $5`, [l.id, like, estado, limite, desde]),
    sql.query(`SELECT count(*)::int AS n FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE ${filtro}`, [l.id, like, estado]),
    sql.query(`SELECT c.status::text AS estado, count(*)::int AS n FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1 GROUP BY 1`, [l.id]),
  ]);
  return ok({ lista: l, total: total.rows[0].n, desde, limite, por_estado: Object.fromEntries(porEstado.rows.map(r => [r.estado, r.n])), contactos: filas.rows });
}

// ── Plantillas ───────────────────────────────────────────────────────
function validarPlantilla(b) {
  const name = texto(b.name, 120); const subject = texto(b.subject, 200); const html = String(b.html ?? '');
  if (!name) return { error: 'La plantilla necesita un nombre' };
  if (!subject) return { error: 'La plantilla necesita un asunto' };
  if (!html.trim()) return { error: 'El HTML está vacío' };
  if (html.length > MAX_HTML) return { error: 'El HTML es demasiado grande (máximo 400 KB)' };
  const variables = [...new Set([...(subject + html).matchAll(/\{\{\s*([a-z_]+)/gi)].map(m => m[1].toLowerCase()))];
  return { name, subject, html, preheader: texto(b.preheader, 200) || null, variables };
}

async function plantillas(sql, { metodo, query, body: b }) {
  if (metodo === 'GET') {
    if (!UUID.test(query.id || '')) return mal(400, 'Plantilla inválida');
    const { rows: [t] } = await sql`SELECT id, name, subject, preheader, html, updated_at FROM mk_templates WHERE id = ${query.id}`;
    return t ? ok({ plantilla: t }) : mal(404, 'Plantilla no encontrada');
  }
  if (b.accion === 'vista') {
    const html = String(b.html ?? '');
    if (html.length > MAX_HTML) return mal(400, 'El HTML es demasiado grande');
    const { marca, logos } = await cargarMarca(sql);
    const final = congelarHtml({ html: aplicarCupon(aplicarMarca(html, marca, { logos, base: basePublica() }), null), preheader: texto(b.preheader, 200), fromName: 'IndexStore', fromEmail: 'ofertas@news.indexstore.cl', campana: texto(b.name, 120) || 'vista-previa' });
    return ok({ html: personalizar(final, VARS_MUESTRA), asunto: personalizar(texto(b.subject, 200), VARS_MUESTRA, { html: false }) });
  }
  if (b.accion === 'sembrar') {
    // Carga las plantillas de referencia con el diseño y los mensajes de IndexStore (lib/mailing/plantillas-indexstore.js); las que ya existen por nombre no se tocan.
    let creadas = 0;
    for (const p of PLANTILLAS_INDEXSTORE) {
      const { rows: [e] } = await sql`SELECT 1 AS ya FROM mk_templates WHERE name = ${p.nombre}`;
      if (e) { await sql`UPDATE mk_templates SET bloques = ${JSON.stringify(p.bloques)}::jsonb WHERE name = ${p.nombre} AND bloques IS NULL AND html = ${p.html}`; continue; } // las ya cargadas sin editar ganan sus bloques
      const v = validarPlantilla({ name: p.nombre, subject: p.asunto, preheader: p.preheader, html: p.html });
      await sql`INSERT INTO mk_templates (name, subject, preheader, html, variables, bloques) VALUES (${v.name}, ${v.subject}, ${v.preheader}, ${v.html}, ${v.variables}::text[], ${JSON.stringify(p.bloques)}::jsonb)`;
      creadas++;
    }
    return ok({ creadas, total: PLANTILLAS_INDEXSTORE.length });
  }
  if (b.accion === 'eliminar') {
    if (!UUID.test(b.id || '')) return mal(400, 'Plantilla inválida');
    const { rows: [u] } = await sql`SELECT count(*)::int AS n FROM mk_campaigns WHERE template_id = ${b.id}`;
    if (u.n) return mal(409, `La plantilla la usan ${u.n} campaña(s); no se puede eliminar`);
    await sql`DELETE FROM mk_templates WHERE id = ${b.id}`;
    return ok();
  }
  if (b.accion === 'guardar') {
    const v = validarPlantilla(b);
    if (v.error) return mal(400, v.error);
    if (b.id) {
      if (!UUID.test(b.id)) return mal(400, 'Plantilla inválida');
      const r = await sql`UPDATE mk_templates SET name = ${v.name}, subject = ${v.subject}, preheader = ${v.preheader}, html = ${v.html}, variables = ${v.variables}::text[], bloques = NULL, updated_at = now() WHERE id = ${b.id} RETURNING id`; // al editar el HTML a mano, los bloques ya no lo representan: se desvinculan del editor visual
      return r.rows.length ? ok({ id: b.id }) : mal(404, 'Plantilla no encontrada');
    }
    const { rows: [t] } = await sql`INSERT INTO mk_templates (name, subject, preheader, html, variables) VALUES (${v.name}, ${v.subject}, ${v.preheader}, ${v.html}, ${v.variables}::text[]) RETURNING id`;
    return ok({ id: t.id });
  }
  return mal(400, 'Acción no válida');
}

// ── Configuración de la marca (cabecera, pie, colores, logos, remitente) ─────────────────────────────
const BLOQUES_MUESTRA = [
  { tipo: 'titulo', texto: 'Así se ve tu correo con esta configuración' },
  { tipo: 'parrafo', texto: 'Hola, Camila. Este es un texto de ejemplo para ver los colores, la tipografía y el botón.' },
  { tipo: 'destacado', etiqueta: 'DESTACADO', titulo: 'Producto o servicio destacado', texto: 'Una descripción corta de lo que ofreces.', cta: { texto: 'Ver más', url: 'https://indexstore.cl' } },
  { tipo: 'whatsapp', titulo: '¿Quieres que te ayudemos?', texto: 'Escríbenos y te respondemos por WhatsApp.' },
  { tipo: 'cierre' },
];
async function marcaRecurso(sql, { metodo, body: b }) {
  const base = basePublica();
  if (metodo === 'GET') {
    const { marca, guardada } = await cargarMarca(sql);
    return ok({ marca, guardada, logos: await listarLogos(sql, base), logo_predeterminado: LOGO_PREDETERMINADO_URL, fuentes: Object.keys(FUENTES), max_bytes: MAX_BYTES_LOGO });
  }
  switch (b.accion) {
    case 'guardar': return ok({ marca: await guardarMarca(sql, b.marca) });
    case 'restaurar': return ok({ marca: await restaurarMarca(sql) });
    case 'vista': {
      // Dibuja un correo de muestra con la configuración que se está editando (sin guardarla).
      const { logos } = await cargarMarca(sql);
      const html = armarCorreoIndexstore({ preheader: 'Vista previa de la configuración', bloques: BLOQUES_MUESTRA, marca: b.marca, logos, base });
      return ok({ html: personalizar(html, VARS_MUESTRA) });
    }
    case 'logo_subir': {
      const r = await subirLogo(sql, { nombre: b.nombre, etiqueta: b.etiqueta, dataUrl: b.imagen });
      return r.error ? mal(400, r.error) : ok({ id: r.id });
    }
    case 'logo_renombrar': { const r = await renombrarLogo(sql, b.id, b.nombre, b.etiqueta); return r.error ? mal(400, r.error) : ok(); }
    case 'logo_eliminar': { const r = await eliminarLogo(sql, b.id); return r.error ? mal(r.status || 400, r.error) : ok(); }
    default: return mal(400, 'Acción no válida');
  }
}

// ── Campañas ─────────────────────────────────────────────────────────
async function cargarCampana(sql, id) {
  if (!UUID.test(id || '')) return null;
  const { rows: [c] } = await sql`SELECT * FROM mk_campaigns WHERE id = ${id}`;
  return c || null;
}

async function guardarCampana(sql, b) {
  const name = texto(b.name, 120); const subject = texto(b.subject, 200);
  const fromEmail = normalizarEmail(b.from_email); const replyTo = texto(b.reply_to, 200);
  if (!name) return mal(400, 'La campaña necesita un nombre');
  if (!subject) return mal(400, 'La campaña necesita un asunto');
  if (!remitenteValido(fromEmail)) return mal(400, 'El correo del remitente no es válido' + (process.env.MK_FROM_DOMAINS ? ` (dominios permitidos: ${process.env.MK_FROM_DOMAINS})` : ''));
  if (replyTo && !emailValido(replyTo)) return mal(400, 'El correo de respuesta no es válido');
  if (!UUID.test(b.template_id || '')) return mal(400, 'Elige una plantilla');
  const { rows: [t] } = await sql`SELECT id FROM mk_templates WHERE id = ${b.template_id}`;
  if (!t) return mal(400, 'La plantilla elegida no existe');
  const lists = Array.isArray(b.lists) ? b.lists : []; const exclude_lists = Array.isArray(b.exclude_lists) ? b.exclude_lists : [];
  const aud = validarAudiencia({ lists, exclude_lists });
  if (aud.error) return mal(400, aud.error);
  const { rows: existentes } = await sql`SELECT id FROM mk_lists WHERE id = ANY(${[...new Set([...lists, ...exclude_lists])]}::uuid[])`;
  if (existentes.length !== new Set([...lists, ...exclude_lists]).size) return mal(400, 'Alguna lista elegida ya no existe');
  if (lists.some(id => exclude_lists.includes(id))) return mal(400, 'Una misma lista no puede estar en destinatarios y en excluidas');
  const rate = Math.min(200, Math.max(1, parseInt(b.rate_per_sec, 10) || 14));
  const audiencia = JSON.stringify({ lists, exclude_lists });
  const fromName = texto(b.from_name, 80) || 'IndexStore';
  // Cupón: undefined = no se toca; null o sin tipo = sin cupón; objeto = configuración (si ya se creó en Shopify no se puede cambiar: se desactiva y se crea otro).
  let cupon; // undefined = dejar como está
  const previa = b.id ? await cargarCampana(sql, b.id) : null;
  if (b.cupon !== undefined) {
    if (previa?.cupon?.shopify_id) cupon = previa.cupon;
    else if (b.cupon === null || !b.cupon.descuento) cupon = null;
    else { const r = normalizarCupon(b.cupon); if (r.error) return mal(400, r.error); cupon = r.cupon; }
  }

  if (b.id) {
    const c = previa;
    if (!c) return mal(404, 'Campaña no encontrada');
    if (!ESTADOS_EDITABLES.includes(c.status)) return mal(409, 'Solo se pueden editar campañas en borrador o programadas');
    await sql`UPDATE mk_campaigns SET name = ${name}, template_id = ${b.template_id}, subject = ${subject}, from_name = ${fromName}, from_email = ${fromEmail}, reply_to = ${replyTo || null},
              audience = ${audiencia}::jsonb, rate_per_sec = ${rate} WHERE id = ${b.id}`;
    if (cupon !== undefined) await sql`UPDATE mk_campaigns SET cupon = ${cupon ? JSON.stringify(cupon) : null}::jsonb WHERE id = ${b.id}`;
    return ok({ id: b.id });
  }
  const { rows: [n] } = await sql`INSERT INTO mk_campaigns (name, template_id, subject, from_name, from_email, reply_to, audience, rate_per_sec, cupon)
    VALUES (${name}, ${b.template_id}, ${subject}, ${fromName}, ${fromEmail}, ${replyTo || null}, ${audiencia}::jsonb, ${rate}, ${cupon ? JSON.stringify(cupon) : null}::jsonb) RETURNING id`;
  return ok({ id: n.id });
}

async function accionCampana(sql, b, ahora, cupones = CUPONES_SHOPIFY) {
  const c = await cargarCampana(sql, b.id);
  if (!c) return mal(404, 'Campaña no encontrada');
  switch (b.accion) {
    case 'fieles_sincronizar': {
      // Agrega a «Clientes fieles» a quienes hicieron un clic válido (no escáner) en esta campaña.
      if (!['sent', 'sending', 'paused'].includes(c.status)) return mal(409, 'La campaña todavía no se ha enviado');
      return ok(await sincronizarFieles(sql, { campanaId: c.id }));
    }
    case 'cupon_crear': {
      // Crea el código en Shopify (todo el catálogo) con la configuración guardada en la campaña. Una sola vez por campaña.
      if (!c.cupon) return mal(400, 'La campaña no tiene un cupón configurado: edítala y agrega el cupón');
      if (c.cupon.shopify_id && !c.cupon.desactivado_at) return mal(409, `El cupón ${c.cupon.codigo} ya está creado en Shopify`);
      if (!ESTADOS_EDITABLES.includes(c.status)) return mal(409, 'El cupón se crea antes de lanzar la campaña (en borrador o programada)');
      const r = normalizarCupon(c.cupon.shopify_id ? configDeCopia(c.cupon) : c.cupon, { ahora });
      if (r.error) return mal(400, r.error);
      let creado;
      try { creado = await cupones.crear(r.cupon, { nombreCampana: c.name, ahora }); } catch (e) { return mal(502, String(e.message || e).slice(0, 300)); }
      const nuevo = { ...r.cupon, codigo: creado.codigo, vence: creado.vence, shopify_id: creado.id, creado_at: new Date(ahora).toISOString() };
      await sql`UPDATE mk_campaigns SET cupon = ${JSON.stringify(nuevo)}::jsonb WHERE id = ${c.id}`;
      return ok({ cupon: nuevo });
    }
    case 'cupon_desactivar': {
      if (!c.cupon?.shopify_id) return mal(400, 'La campaña no tiene un cupón creado en Shopify');
      if (c.cupon.desactivado_at) return mal(409, 'El cupón ya estaba desactivado');
      try { await cupones.desactivar(c.cupon.shopify_id); } catch (e) { return mal(502, String(e.message || e).slice(0, 300)); }
      const nuevo = { ...c.cupon, desactivado_at: new Date(ahora).toISOString() };
      await sql`UPDATE mk_campaigns SET cupon = ${JSON.stringify(nuevo)}::jsonb WHERE id = ${c.id}`;
      return ok({ cupon: nuevo });
    }
    case 'programar': {
      const cuando = new Date(b.scheduled_at);
      if (Number.isNaN(cuando.getTime())) return mal(400, 'Fecha de envío inválida');
      if (cuando.getTime() < ahora + 60_000) return mal(400, 'La fecha de envío debe ser futura');
      if (!ESTADOS_EDITABLES.includes(c.status)) return mal(409, 'Solo se programan campañas en borrador');
      await sql`UPDATE mk_campaigns SET status = 'scheduled', scheduled_at = ${cuando.toISOString()} WHERE id = ${c.id}`;
      return ok();
    }
    case 'desprogramar': {
      const r = await sql`UPDATE mk_campaigns SET status = 'draft', scheduled_at = NULL WHERE id = ${c.id} AND status = 'scheduled' RETURNING id`;
      return r.rows.length ? ok() : mal(409, 'La campaña no está programada');
    }
    case 'pausar': {
      const r = await sql`UPDATE mk_campaigns SET status = 'paused', pause_reason = 'Pausada manualmente' WHERE id = ${c.id} AND status = 'sending' RETURNING id`;
      return r.rows.length ? ok() : mal(409, 'La campaña no se está enviando');
    }
    case 'cancelar': {
      const r = await sql`UPDATE mk_campaigns SET status = 'cancelled', finished_at = now() WHERE id = ${c.id} AND status IN ('draft', 'scheduled', 'sending', 'paused') RETURNING id`;
      return r.rows.length ? ok() : mal(409, 'La campaña ya terminó');
    }
    case 'duplicar': {
      const { rows: [n] } = await sql`INSERT INTO mk_campaigns (name, template_id, subject, from_name, from_email, reply_to, audience, rate_per_sec)
        SELECT ${texto(c.name + ' (copia)', 120)}, template_id, subject, from_name, from_email, reply_to, audience, rate_per_sec FROM mk_campaigns WHERE id = ${c.id} RETURNING id`;
      if (c.cupon) await sql`UPDATE mk_campaigns SET cupon = ${JSON.stringify(configDeCopia(c.cupon))}::jsonb WHERE id = ${n.id}`; // la copia crea su propio código
      return ok({ id: n.id });
    }
    case 'eliminar': {
      if (!['draft', 'cancelled'].includes(c.status) || c.total_sent > 0) return mal(409, 'Solo se eliminan borradores o campañas canceladas que no enviaron nada');
      await sql`DELETE FROM mk_campaigns WHERE id = ${c.id}`;
      return ok();
    }
    default: return mal(400, 'Acción no válida');
  }
}

async function estimar(sql, b) {
  const c = await cargarCampana(sql, b.id);
  if (!c) return mal(404, 'Campaña no encontrada');
  const e = await estimarAudiencia(sql, c.audience);
  return e.error ? mal(400, e.error) : ok(e);
}

// Envío de prueba a correos internos: usa la plantilla tal como saldrá (preheader y pie de baja incluidos) con datos de muestra y un enlace de baja que no afecta a nadie.
async function probar(sql, b, enviar) {
  const c = await cargarCampana(sql, b.id);
  if (!c) return mal(404, 'Campaña no encontrada');
  const para = [...new Set((Array.isArray(b.para) ? b.para : String(b.para || '').split(/[,;\s]+/)).map(normalizarEmail).filter(Boolean))];
  if (!para.length) return mal(400, 'Indica al menos un correo de prueba');
  if (para.length > MAX_PRUEBA) return mal(400, `Máximo ${MAX_PRUEBA} correos de prueba por envío`);
  const invalidos = para.filter(e => !emailValido(e));
  if (invalidos.length) return mal(400, 'Correo inválido: ' + invalidos.join(', '));
  let html = c.html_snapshot;
  if (!html) {
    const { rows: [t] } = await sql`SELECT html, preheader, bloques FROM mk_templates WHERE id = ${c.template_id}`;
    if (!t) return mal(400, 'La plantilla de la campaña no existe');
    html = congelarHtml({ html: await htmlConMarca(sql, t, process.env, c.cupon), preheader: t.preheader, fromName: c.from_name, fromEmail: c.from_email, campana: c.name });
  }
  const enlace = urlBaja(crearTokenBaja(randomUUID(), null)); // contacto inexistente: el enlace de la prueba no da de baja a nadie
  const vars = { ...VARS_MUESTRA, unsubscribe_url: enlace };
  const resultados = [];
  for (const destino of para) {
    try {
      const html2 = personalizar(html, { ...vars, email: destino });
      await enviar({ para: destino, nombreRemitente: c.from_name, correoRemitente: c.from_email, responderA: c.reply_to, asunto: '[PRUEBA] ' + personalizar(c.subject, vars, { html: false }), html: html2, texto: htmlATexto(html2), urlBaja: enlace,
        ...(b.sin_seguimiento ? { configurationSet: '' } : {}) }); // sin configuration set SES no reescribe los enlaces ni agrega el píxel: sirve para ver si el seguimiento influye en el spam
      resultados.push({ para: destino, enviado: true });
    } catch (e) {
      resultados.push({ para: destino, enviado: false, error: String(e.message || e).slice(0, 200) });
    }
  }
  return ok({ resultados, todos_enviados: resultados.every(r => r.enviado) });
}

// ── Reporte ──────────────────────────────────────────────────────────
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
// Nombre del botón según la UTM que se agregó al enviar (utm_content = «2-whatsapp-principal»); null si el enlace no la trae (campañas anteriores).
function botonDeUrl(url) {
  try { return new URL(url).searchParams.get('utm_content') || null; } catch { return null; }
}
const urlBase = url => { try { return sinUtm(new URL(url)); } catch { return String(url); } };

// Todos los botones del correo enviado con sus clics (también los que tienen 0) y el % de personas entregadas que hicieron clic.
// `filas` = clics agrupados por URL. Con UTM se cruza por utm_content; sin ella (campañas anteriores) por el destino, asignado al primer botón con ese destino.
export function estadisticaBotones(html, filas, entregados) {
  const botones = extraerBotones(html).map(b => ({ ...b, clics: 0, personas: 0 }));
  const porNombre = new Map(botones.map(b => [b.nombre, b]));
  const sueltos = [];
  for (const f of filas) {
    const b = porNombre.get(botonDeUrl(f.url));
    if (b) { b.clics += f.clics; b.personas += f.personas; continue; }
    const primero = botones.find(x => x.url === urlBase(f.url));
    if (primero) { primero.clics += f.clics; primero.personas += f.personas; } else sueltos.push(f);
  }
  const lista = botones.map(b => ({ boton: b.nombre, url: b.url, clics: b.clics, personas: b.personas, ctr: pct(b.personas, entregados) }));
  for (const f of sueltos) lista.push({ boton: botonDeUrl(f.url), url: urlBase(f.url), clics: f.clics, personas: f.personas, ctr: pct(f.personas, entregados) });
  return lista;
}

// Calidad de las cifras de una campaña. SES no dice si un correo cayó en spam, pero sí se puede ver:
//  - clics de escáneres de seguridad (abren todos los enlaces segundos después de entregar el correo, antes de que una persona lo lea),
//  - quién abre (proveedor de correo, y cuántas «aperturas» son proxies de Apple/Google) y la tasa por proveedor: un proveedor con muy pocas aperturas suele indicar spam/promociones,
//  - envíos que SES nunca confirmó.
async function calidadDeCampana(sql, campanaId, validos) {
  const [resumen, rafaga, agentesClic, agentesApertura, dominios] = await Promise.all([
    sql`SELECT count(*) FILTER (WHERE first_click_at IS NOT NULL)::int AS con_clic,
               count(*) FILTER (WHERE first_click_at IS NOT NULL AND delivered_at IS NOT NULL AND first_click_at - delivered_at <= interval '15 seconds')::int AS rapidos,
               count(*) FILTER (WHERE first_open_at IS NOT NULL AND delivered_at IS NOT NULL AND first_open_at - delivered_at <= interval '15 seconds')::int AS aperturas_rapidas,
               count(*) FILTER (WHERE status = 'sent' AND sent_at < now() - interval '2 hours')::int AS sin_confirmar,
               count(*) FILTER (WHERE status = 'delivered' AND first_open_at IS NULL)::int AS sin_abrir
          FROM mk_sends WHERE campaign_id = ${campanaId}`,
    sql`SELECT count(*)::int AS n FROM (SELECT e.send_id FROM mk_events e JOIN mk_sends s ON s.id = e.send_id WHERE s.campaign_id = ${campanaId} AND e.type = 'click'
          GROUP BY e.send_id HAVING (count(DISTINCT e.url) >= 3 AND max(e.occurred_at) - min(e.occurred_at) <= interval '20 seconds') OR count(DISTINCT e.url) FILTER (WHERE e.url !~ '/u/') >= 4) x`,
    sql`SELECT left(COALESCE(e.user_agent, '(sin dato)'), 90) AS agente, count(*)::int AS eventos, count(DISTINCT e.send_id)::int AS personas FROM mk_events e JOIN mk_sends s ON s.id = e.send_id
          WHERE s.campaign_id = ${campanaId} AND e.type = 'click' GROUP BY 1 ORDER BY 2 DESC LIMIT 6`,
    sql`SELECT left(COALESCE(e.user_agent, '(sin dato)'), 90) AS agente, count(*)::int AS eventos, count(DISTINCT e.send_id)::int AS personas FROM mk_events e JOIN mk_sends s ON s.id = e.send_id
          WHERE s.campaign_id = ${campanaId} AND e.type = 'open' GROUP BY 1 ORDER BY 2 DESC LIMIT 6`,
    sql`SELECT lower(split_part(s.email::text, '@', 2)) AS dominio, count(*)::int AS enviados, count(s.delivered_at)::int AS entregados, count(s.first_open_at)::int AS abiertos,
               count(s.first_click_at)::int AS clics, count(*) FILTER (WHERE s.status = 'bounced')::int AS rebotes
          FROM mk_sends s WHERE s.campaign_id = ${campanaId} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
  ]);
  const r = resumen.rows[0] || {};
  return {
    clics_personas: r.con_clic || 0, clics_rapidos: r.rapidos || 0, clics_en_rafaga: rafaga.rows[0]?.n || 0, clics_probables_humanos: validos.length,
    validos: validos.slice(0, 200).map(f => ({ email: f.email, nombre: [f.first_name, f.last_name].filter(Boolean).join(' ') || null, empresa: f.company_name, enlaces: (f.enlaces || []).slice(0, 5), n_enlaces: f.n_enlaces, span_seg: f.span_seg, clic: f.first_click_at, en_lista: f.en_lista, agregable: f.estado === 'subscribed' && !f.suprimido && !f.interno && !f.clic_baja })),
    lista_fieles: LISTA_FIELES,
    aperturas_rapidas: r.aperturas_rapidas || 0, sin_confirmar: r.sin_confirmar || 0, sin_abrir: r.sin_abrir || 0,
    agentes_clic: agentesClic.rows, agentes_apertura: agentesApertura.rows, dominios: dominios.rows,
  };
}

async function reporte(sql, id, cupones = CUPONES_SHOPIFY) {
  const c = await cargarCampana(sql, id);
  if (!c) return mal(404, 'Campaña no encontrada');
  // Cupón de la campaña: veces que se usó en la tienda (si Shopify no responde, el reporte sale igual sin esa cifra).
  let cuponInfo = null;
  if (c.cupon) {
    cuponInfo = { descuento: c.cupon.descuento, descripcion: descripcionCupon(c.cupon), codigo: c.cupon.codigo || null, vence: c.cupon.vence || null, creado: !!c.cupon.shopify_id, desactivado: !!c.cupon.desactivado_at, usos: null, estado: null };
    if (c.cupon.shopify_id) { try { const e = await cupones.estado(c.cupon.shopify_id); cuponInfo.usos = e.usos; cuponInfo.estado = e.estado; } catch (e) { cuponInfo.error = String(e.message || e).slice(0, 160); } }
  }
  // Solo cuentan los clics de personas: los de escáneres de seguridad quedan fuera de las cifras, los botones y la curva (se informan aparte en `calidad`).
  const validos = await clicsValidos(sql, c.id, { conBajas: true });
  const idsValidos = validos.map(v => String(v.send_id));
  const [estados, enlaces, problemas, fallidos, curva] = await Promise.all([
    sql`SELECT status::text AS estado, count(*)::int AS n FROM mk_sends WHERE campaign_id = ${c.id} GROUP BY status`,
    sql`SELECT e.url, count(*)::int AS clics, count(DISTINCT e.send_id)::int AS personas FROM mk_events e JOIN mk_sends s ON s.id = e.send_id
         WHERE s.campaign_id = ${c.id} AND e.type = 'click' AND e.url IS NOT NULL AND e.send_id = ANY(${idsValidos}::bigint[]) GROUP BY e.url ORDER BY clics DESC LIMIT 200`,
    sql`SELECT s.email::text AS email, e.type::text AS tipo, e.bounce_type, e.occurred_at FROM mk_events e JOIN mk_sends s ON s.id = e.send_id
         WHERE s.campaign_id = ${c.id} AND (e.type = 'complaint' OR (e.type = 'bounce' AND e.bounce_type = 'Permanent')) ORDER BY e.occurred_at DESC LIMIT 50`,
    sql`SELECT email::text AS email, error FROM mk_sends WHERE campaign_id = ${c.id} AND status = 'failed' ORDER BY id LIMIT 20`,
    sql`SELECT date_trunc('hour', e.occurred_at) AS hora, count(*) FILTER (WHERE e.type = 'open')::int AS aperturas, count(*) FILTER (WHERE e.type = 'click' AND e.send_id = ANY(${idsValidos}::bigint[]))::int AS clics
          FROM mk_events e JOIN mk_sends s ON s.id = e.send_id WHERE s.campaign_id = ${c.id} AND (e.type = 'open' OR (e.type = 'click' AND e.send_id = ANY(${idsValidos}::bigint[]))) GROUP BY 1 ORDER BY 1 LIMIT 120`,
  ]);
  const calidad = await calidadDeCampana(sql, c.id, validos);
  const t = c;
  return ok({
    campana: { id: c.id, name: c.name, status: c.status, subject: c.subject, from_email: c.from_email, started_at: c.started_at, finished_at: c.finished_at, pause_reason: c.pause_reason },
    calidad,
    totales: { destinatarios: t.total_recipients, enviados: t.total_sent, entregados: t.total_delivered, rebotes: t.total_bounced, quejas: t.total_complaints, aperturas: t.unique_opens, clics: validos.length, clics_brutos: t.unique_clicks, bajas: t.total_unsubscribes },
    tasas: {
      entrega: pct(t.total_delivered, t.total_sent), rebote: pct(t.total_bounced, t.total_sent), queja: pct(t.total_complaints, t.total_sent),
      apertura: pct(t.unique_opens, t.total_delivered), clic: pct(validos.length, t.total_delivered), baja: pct(t.total_unsubscribes, t.total_delivered),
    },
    cupon: cuponInfo,
    estados: Object.fromEntries(estados.rows.map(r => [r.estado, r.n])),
    enlaces: enlaces.rows.slice(0, 30).map(e => ({ ...e, boton: botonDeUrl(e.url) })),
    botones: estadisticaBotones(c.html_snapshot, enlaces.rows, t.total_delivered), problemas: problemas.rows, fallidos: fallidos.rows, curva: curva.rows,
  });
}

// Cupo de envíos: lo que SES dice que queda (24 h móviles) y lo que el ERP ha enviado en el mes y en las últimas horas, para repartir las campañas.
const PRECIO_USD_POR_MIL = 0.10; // Amazon SES: US$0,10 por cada 1.000 correos (sin adjuntos)
async function cuota(sql, consultar) {
  let ses = null; let error = null;
  try { ses = await consultar(); } catch (e) { error = String(e.message || e).slice(0, 300); }
  const [mes, horas, meses] = await Promise.all([
    sql`SELECT count(*)::int AS n FROM mk_sends WHERE sent_at >= date_trunc('month', now() AT TIME ZONE 'America/Santiago') AT TIME ZONE 'America/Santiago'`,
    sql`SELECT date_trunc('hour', sent_at) AS hora, count(*)::int AS n FROM mk_sends WHERE sent_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`,
    sql`SELECT to_char(date_trunc('month', sent_at AT TIME ZONE 'America/Santiago'), 'YYYY-MM') AS mes, count(*)::int AS n FROM mk_sends WHERE sent_at IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 4`,
  ]);
  const enviadosMes = mes.rows[0]?.n || 0;
  const erp24 = horas.rows.reduce((a, h) => a + h.n, 0);
  let disponibles = ses && ses.limite_24h !== null && ses.enviados_24h !== null ? Math.max(0, Math.floor(ses.limite_24h - ses.enviados_24h)) : null;
  // Sin permiso para preguntarle a AWS: se estima con el límite aprobado (MK_SES_LIMITE_24H, por defecto 50.000) menos lo que el ERP envió en 24 h (no cuenta correos de prueba ni envíos ajenos al ERP).
  const limiteConfigurado = Number(process.env.MK_SES_LIMITE_24H) > 0 ? Number(process.env.MK_SES_LIMITE_24H) : 50000;
  const estimado = disponibles === null;
  if (estimado) disponibles = Math.max(0, limiteConfigurado - erp24);
  return ok({
    ses, error_ses: error, disponibles_ahora: disponibles, estimado, limite_24h: ses?.limite_24h ?? limiteConfigurado,
    erp: { enviados_mes: enviadosMes, enviados_24h: erp24, costo_mes_usd: Math.round(enviadosMes * PRECIO_USD_POR_MIL) / 1000, por_hora: horas.rows, por_mes: meses.rows },
    precio_usd_por_mil: PRECIO_USD_POR_MIL,
  });
}

// Rendimiento de todos los botones de las últimas campañas enviadas (pestaña «Botones»).
async function botonesGlobal(sql) {
  const { rows: camps } = await sql`SELECT id, name, status::text AS status, html_snapshot, total_delivered, COALESCE(finished_at, started_at, created_at) AS fecha
      FROM mk_campaigns WHERE html_snapshot IS NOT NULL AND status IN ('sent', 'sending', 'paused') ORDER BY COALESCE(started_at, created_at) DESC LIMIT 40`;
  if (!camps.length) return ok({ botones: [] });
  const ids = camps.map(c => c.id);
  const idsValidos = (await sendsValidos(sql, ids, { conBajas: true })).map(v => String(v.send_id));
  const { rows: filas } = await sql`SELECT s.campaign_id, e.url, count(*)::int AS clics, count(DISTINCT e.send_id)::int AS personas FROM mk_events e JOIN mk_sends s ON s.id = e.send_id
      WHERE s.campaign_id = ANY(${ids}::uuid[]) AND e.type = 'click' AND e.url IS NOT NULL AND e.send_id = ANY(${idsValidos}::bigint[]) GROUP BY s.campaign_id, e.url`;
  const botones = [];
  for (const c of camps) {
    const mias = filas.filter(f => f.campaign_id === c.id);
    for (const b of estadisticaBotones(c.html_snapshot, mias, c.total_delivered)) botones.push({ campana_id: c.id, campana: c.name, fecha: c.fecha, entregados: c.total_delivered, ...b });
  }
  return ok({ botones });
}

// ── Panel de diseño con IA ───────────────────────────────────────────
// accion: cargar (bloques de una plantilla), generar (Gemini), vista (HTML de unos bloques) y guardar (plantilla con html + bloques).
async function cargarBase(sql, id) {
  if (!UUID.test(id || '')) return null;
  const { rows: [t] } = await sql`SELECT id, name, subject, preheader, bloques FROM mk_templates WHERE id = ${id}`;
  return t || null;
}

async function diseno(sql, b, generar, leer, reestructurar) {
  const mc = await contextoMarca(sql); // marca vigente (Mailing > Configuración): la vista previa y la plantilla guardada salen con ella
  if (b.accion === 'cargar') {
    const t = await cargarBase(sql, b.template_id);
    if (!t) return mal(404, 'Plantilla no encontrada');
    if (!t.bloques) return mal(409, 'Esa plantilla está escrita como HTML: usa «Reestructurar con IA» para editarla en el panel o edítala como HTML.');
    return ok({ nombre: t.name, asuntos: [t.subject], preheader: t.preheader || '', bloques: t.bloques });
  }
  if (b.accion === 'reestructurar') {
    // Convierte una plantilla escrita como HTML en bloques editables. No modifica la original: se guarda como plantilla nueva si la persona quiere.
    if (!UUID.test(b.template_id || '')) return mal(400, 'Plantilla inválida');
    const { rows: [t] } = await sql`SELECT id, name, subject, preheader, html, bloques FROM mk_templates WHERE id = ${b.template_id}`;
    if (!t) return mal(404, 'Plantilla no encontrada');
    if (t.bloques) return ok({ nombre: t.name, asuntos: [t.subject], preheader: t.preheader || '', bloques: t.bloques, ya_tenia_bloques: true, alertas: [], html: personalizar(renderizar({ ...mc, bloques: t.bloques, preheader: t.preheader || '' }), VARS_MUESTRA) });
    try {
      const r = await reestructurar({ html: t.html, asunto: t.subject, preheader: t.preheader || '' });
      // Lo que estaba en la plantilla y no quedó en los bloques se avisa: la copia reestructurada nunca debe perder contenido en silencio.
      r.alertas = r.alertas || [];
      for (const x of contenidoPerdido(t.html, r.bloques, { ...mc, preheader: r.preheader })) r.alertas.push(`En la plantilla original estaba «${x}» y no aparece en la copia. Agrégalo antes de guardarla.`);
      return ok({ nombre: t.name, ...r, html: personalizar(renderizar({ ...mc, bloques: r.bloques, preheader: r.preheader }), VARS_MUESTRA) });
    } catch (e) {
      return { status: e.estado === 400 ? 400 : 502, cuerpo: { error: String(e.message || e).slice(0, 400) } };
    }
  }
  if (b.accion === 'vista') {
    const { bloques, descartados } = validarBloques(b.bloques);
    if (bloques.length <= 1) return mal(400, 'El correo no tiene contenido');
    return ok({ html: personalizar(renderizar({ ...mc, bloques, preheader: texto(b.preheader, 200) }), VARS_MUESTRA), bloques, descartados });
  }
  if (b.accion === 'generar') {
    const briefing = texto(b.briefing, 2000), datos = texto(b.datos, 4000), instruccion = texto(b.instruccion, 600);
    if (!briefing && !b.template_id && !b.bloques_actuales) return mal(400, 'Cuéntale a la IA el objetivo de la campaña');
    let base = null;
    if (b.template_id) {
      const t = await cargarBase(sql, b.template_id);
      if (!t) return mal(404, 'La plantilla base no existe');
      if (!t.bloques) return mal(409, 'Esa plantilla está escrita como HTML y no se puede usar como base del panel. Ábrela con «Editar» para reestructurarla primero.');
      base = t.bloques;
    }
    const actual = b.bloques_actuales ? validarBloques(b.bloques_actuales).bloques : null;
    // Productos y servicios con enlace de la tienda: se leen sus datos reales (precio, foto) antes de llamar a la IA.
    const handles = [...new Set([...handlesEnTexto(`${datos}\n${briefing}\n${instruccion}`), ...handlesDeBloques(actual)])].slice(0, 8);
    const { productos, errores } = handles.length ? await leer(handles) : { productos: [], errores: [] };
    try {
      const r = await generar({ briefing, datos, base, actual, instruccion, productos });
      return ok({ ...r, productos: productos.map(({ handle, titulo, precio, precioAntes, tieneFoto, url }) => ({ handle, titulo, precio, precioAntes, tieneFoto, url })), errores_productos: errores, html: personalizar(renderizar({ ...mc, bloques: r.bloques, preheader: r.preheader }), VARS_MUESTRA) });
    } catch (e) {
      return { status: e.estado === 400 ? 400 : 502, cuerpo: { error: String(e.message || e).slice(0, 400) } };
    }
  }
  if (b.accion === 'completar') {
    // Sin IA: lee de la tienda los productos cuyos enlaces están en los botones y fija su foto, precio (y precio anterior) y nombre en las tarjetas.
    const { bloques: actuales } = validarBloques(b.bloques);
    const handles = handlesDeBloques(actuales);
    if (!handles.length) return mal(400, 'Ningún botón del correo apunta a un producto de indexstore.cl (formato indexstore.cl/products/…). Pega el enlace del producto en el botón de cada tarjeta.');
    const { productos, errores } = await leer(handles);
    const { bloques: enr, enriquecidos } = enriquecerBloques(actuales, productos);
    const { bloques } = validarBloques(enr);
    return ok({ bloques, enriquecidos, errores_productos: errores, productos: productos.map(({ handle, titulo, precio, precioAntes, tieneFoto, url }) => ({ handle, titulo, precio, precioAntes, tieneFoto, url })), html: personalizar(renderizar({ ...mc, bloques, preheader: texto(b.preheader, 200) }), VARS_MUESTRA) });
  }
  if (b.accion === 'guardar') {
    const { bloques } = validarBloques(b.bloques);
    if (bloques.length <= 1) return mal(400, 'El correo no tiene contenido');
    const v = validarPlantilla({ name: b.name, subject: b.subject, preheader: b.preheader, html: renderizar({ ...mc, bloques, preheader: texto(b.preheader, 200) }) });
    if (v.error) return mal(400, v.error);
    const json = JSON.stringify(bloques);
    try {
      if (b.template_id) {
        if (!UUID.test(b.template_id)) return mal(400, 'Plantilla inválida');
        const r = await sql`UPDATE mk_templates SET name = ${v.name}, subject = ${v.subject}, preheader = ${v.preheader}, html = ${v.html}, variables = ${v.variables}::text[], bloques = ${json}::jsonb, updated_at = now() WHERE id = ${b.template_id} RETURNING id`;
        return r.rows.length ? ok({ id: b.template_id }) : mal(404, 'Plantilla no encontrada');
      }
      const { rows: [t] } = await sql`INSERT INTO mk_templates (name, subject, preheader, html, variables, bloques) VALUES (${v.name}, ${v.subject}, ${v.preheader}, ${v.html}, ${v.variables}::text[], ${json}::jsonb) RETURNING id`;
      return ok({ id: t.id });
    } catch (e) { throw e; }
  }
  return mal(400, 'Acción no válida');
}

// ── Contactos ────────────────────────────────────────────────────────
async function buscarContacto(sql, q) {
  const buscado = normalizarEmail(q);
  if (buscado.length < 3) return mal(400, 'Escribe al menos 3 caracteres');
  const like = '%' + buscado.replace(/[%_\\]/g, m => '\\' + m) + '%';
  const { rows } = await sql`
    SELECT c.id, c.email::text AS email, c.first_name, c.last_name, c.company_name, c.status::text AS status, c.source, c.tags, c.consent_source, c.consent_at, c.unsubscribed_at, c.last_sent_at, c.last_open_at,
           s.reason AS supresion, s.detail AS supresion_detalle, s.created_at AS suprimido_el,
           COALESCE((SELECT array_agg(l.name ORDER BY l.name) FROM mk_list_members m JOIN mk_lists l ON l.id = m.list_id WHERE m.contact_id = c.id), '{}') AS listas
      FROM mk_contacts c LEFT JOIN mk_suppressions s ON s.email = c.email WHERE c.email::text LIKE ${like} ORDER BY c.email LIMIT 20`;
  // Un correo suprimido que ni siquiera es contacto también se informa.
  const { rows: solo } = await sql`SELECT email::text AS email, reason, detail, created_at FROM mk_suppressions WHERE email::text LIKE ${like} AND email NOT IN (SELECT email FROM mk_contacts) LIMIT 5`;
  return ok({ contactos: rows, solo_suprimidos: solo });
}

// ── Despacho ─────────────────────────────────────────────────────────
export async function despachar(recurso, { metodo = 'GET', query = {}, body = {}, sql, enviar = enviarCorreoSes, generar = generarCorreo, leer = leerProductos, reestructurar = reestructurarCorreo, shopify = importarClientesShopify, bsale = importarClientesBsale, shopifyPedidos = importarPedidosShopify, diagnosticoCola = diagnosticarCola, cupones = CUPONES_SHOPIFY, cuotaSes = consultarCuotaSes, ahora = Date.now() }) {
  const lectura = metodo === 'GET';
  if (recurso === 'mk-cuota') return lectura ? cuota(sql, cuotaSes) : mal(405, 'Method not allowed');
  if (recurso === 'mk-lista-contactos') return lectura ? listaContactos(sql, query) : mal(405, 'Method not allowed');
  if (recurso === 'mk-panel') return lectura ? panel(sql) : mal(405, 'Method not allowed');
  if (recurso === 'mk-campana-reporte') return lectura ? reporte(sql, query.id, cupones) : mal(405, 'Method not allowed');
  if (recurso === 'mk-botones') return lectura ? botonesGlobal(sql) : mal(405, 'Method not allowed');
  if (recurso === 'mk-zoho-campanas') return lectura ? ok({ campanas: CAMPANAS_ZOHO.map(([fecha, hora, nombre, entregado, apertura, clic]) => ({ fecha, hora, nombre, entregado, apertura, clic })) }) : mal(405, 'Method not allowed');
  if (recurso === 'mk-contactos') return lectura ? buscarContacto(sql, query.q) : mal(405, 'Method not allowed');
  if (recurso === 'mk-plantillas') return (lectura || metodo === 'POST') ? plantillas(sql, { metodo, query, body }) : mal(405, 'Method not allowed');
  if (recurso === 'mk-marca') return (lectura || metodo === 'POST') ? marcaRecurso(sql, { metodo, body }) : mal(405, 'Method not allowed');
  if (recurso === 'mk-flujos') return flujosRecurso(sql, { metodo, query, body, generar, leer, ahora });
  // Contactos de formularios (ver formularios-contactos.js): GET = formularios del ERP y listas vinculadas; POST = previsualizar | armar | actualizar | desvincular.
  if (recurso === 'mk-formularios') {
    if (lectura) return ok(await formulariosParaMailing(sql));
    if (metodo !== 'POST') return mal(405, 'Method not allowed');
    const r = body.accion === 'previsualizar' ? await previsualizarLista(sql, body)
      : body.accion === 'armar' ? await armarLista(sql, body)
      : body.accion === 'actualizar' ? await actualizarLista(sql, body.lista_id)
      : body.accion === 'desvincular' ? await desvincularLista(sql, body.lista_id)
      : { ok: false, error: 'Acción no válida' };
    return r.ok ? ok(r) : mal(400, r.error);
  }
  if (metodo !== 'POST') return mal(405, 'Method not allowed');
  if (recurso === 'mk-cola-probar') return ok(await diagnosticoCola());
  if (recurso === 'mk-listas') return listas(sql, body);
  if (recurso === 'mk-diseno') return diseno(sql, body, generar, leer, reestructurar);
  if (recurso === 'mk-bsale-importar') {
    const cursor = Number.isFinite(Number(body.cursor)) && Number(body.cursor) > 0 ? Math.floor(Number(body.cursor)) : null;
    const listaId = body.lista_id && UUID.test(body.lista_id) ? body.lista_id : null;
    if (body.lista_id && !listaId) return mal(400, 'Lista inválida');
    const r = await bsale(sql, { cursor, lista_id: listaId, desde: body.desde ? String(body.desde).slice(0, 10) : null, hasta: body.hasta ? String(body.hasta).slice(0, 10) : null });
    return r.ok ? ok(r) : mal(400, r.error);
  }
  if (recurso === 'mk-shopify-pedidos') {
    // Compradores de Shopify de un rango de fechas -> lista elegida, sin repetir los correos de `excluir_lista_id`. Por tandas con cursor.
    if (!UUID.test(body.lista_id || '') || (body.excluir_lista_id && !UUID.test(body.excluir_lista_id))) return mal(400, 'Lista inválida');
    const r = await shopifyPedidos(sql, { cursor: body.cursor ? String(body.cursor).slice(0, 500) : null, lista_id: body.lista_id, excluir_lista_id: body.excluir_lista_id || null, desde: String(body.desde || '').slice(0, 10), hasta: String(body.hasta || '').slice(0, 10) });
    return r.ok ? ok(r) : mal(400, r.error);
  }
  if (recurso === 'mk-shopify-importar') {
    // Clientes de Shopify (aceptan marketing o han comprado) -> lista «Shopify - Suscritos y compradores». Por tandas: la pantalla repite el llamado con el cursor.
    const cursor = body.cursor ? String(body.cursor).slice(0, 500) : null;
    const listaId = body.lista_id && UUID.test(body.lista_id) ? body.lista_id : null;
    if (body.lista_id && !listaId) return mal(400, 'Lista inválida');
    const r = await shopify(sql, { cursor, lista_id: listaId });
    return r.ok ? ok(r) : mal(400, r.error);
  }
  if (recurso === 'mk-campanas') return body.accion === 'guardar' ? guardarCampana(sql, body) : accionCampana(sql, body, ahora, cupones);
  if (recurso === 'mk-campana-estimar') return estimar(sql, { id: body.id || query.id });
  if (recurso === 'mk-campana-probar') return probar(sql, body, enviar);
  return null;
}
