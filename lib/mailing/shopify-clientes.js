// /lib/mailing/shopify-clientes.js
// Importa clientes de la tienda Shopify a una lista del Mailing, por tandas (se repite el llamado con el cursor hasta terminar).
// Quién entra (decisión del 5-dic-2026): los que aceptaron marketing por correo en Shopify Y los que han comprado (numberOfOrders > 0).
//   - SUBSCRIBED                         -> entra, consentimiento «shopify_suscrito» (fecha de la suscripción).
//   - NOT_SUBSCRIBED / PENDING con compras -> entra, «shopify_comprador» (sin fecha de consentimiento).
//   - UNSUBSCRIBED                        -> NO entra y se agrega a las exclusiones globales (se respeta la baja hecha en Shopify).
//   - INVALID / REDACTED / sin compras ni suscripción / sin correo -> no entra.
// Un contacto que ya existe no se reactiva ni se pisan sus datos (misma regla que la importación de Zoho: ver importar.js).

import { normalizarEmail, emailValido } from './email.js';
import { guardarImportacion, agregarALista, estadoContactoPorCategoria } from './importar.js';

export const NOMBRE_LISTA_SHOPIFY = 'Shopify - Suscritos y compradores';
export const VERSION_API = '2024-10';
const POR_PAGINA = 100;
const PAGINAS_MAX_POR_LLAMADA = 40;
const PRESUPUESTO_MS = 38000; // la función dura 60 s: se corta antes y el cliente repite el llamado con el cursor

const CONSULTA = `query($cursor: String, $n: Int!) {
  customers(first: $n, after: $cursor) {
    nodes { id firstName lastName email numberOfOrders emailMarketingConsent { marketingState consentUpdatedAt } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const idNumerico = gid => { const m = /(\d+)$/.exec(String(gid || '')); return m ? m[1] : null; };

// 'incluir' | 'suprimir' | 'omitir' para un cliente de Shopify. Función pura.
export function clasificarCliente(c) {
  const email = normalizarEmail(c?.email);
  if (!emailValido(email)) return { accion: 'omitir', motivo: 'sin_correo' };
  const estado = String(c?.emailMarketingConsent?.marketingState || 'NOT_SUBSCRIBED').toUpperCase();
  if (estado === 'UNSUBSCRIBED') return { accion: 'suprimir', email };
  if (estado === 'INVALID' || estado === 'REDACTED') return { accion: 'omitir', motivo: 'no_utilizable' };
  const pedidos = Number(c?.numberOfOrders || 0);
  const suscrito = estado === 'SUBSCRIBED';
  if (!suscrito && !(pedidos > 0)) return { accion: 'omitir', motivo: 'sin_compra_ni_suscripcion' };
  const consentimiento = c?.emailMarketingConsent?.consentUpdatedAt;
  return {
    accion: 'incluir', email, suscrito,
    contacto: {
      email,
      first_name: String(c.firstName || '').trim().slice(0, 80) || null,
      last_name: String(c.lastName || '').trim().slice(0, 80) || null,
      company_name: null, company_rut: null,
      business_line: 'indexstore',
      source: 'shopify',
      tags: ['shopify', suscrito ? 'shopify-suscrito' : 'shopify-comprador'],
      attributes: { shopify_id: idNumerico(c.id), pedidos_shopify: pedidos },
      consent_source: suscrito ? 'shopify_suscrito' : 'shopify_comprador',
      consent_at: suscrito && consentimiento && !Number.isNaN(new Date(consentimiento).getTime()) ? new Date(consentimiento).toISOString() : null,
    },
  };
}

export async function obtenerAcceso(env, fetchFn) {
  const domain = String(env.SHOPIFY_STORE_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const clientId = String(env.SHOPIFY_CLIENT_ID || '').trim();
  const clientSecret = String(env.SHOPIFY_CLIENT_SECRET || '').trim();
  if (!domain || !clientId || !clientSecret) return null;
  const r = await fetchFn(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
  });
  const b = await r.json().catch(() => ({}));
  return r.ok && b.access_token ? { domain, token: b.access_token } : null;
}

export async function graphql(acceso, query, variables, fetchFn, esperar) {
  for (let intento = 0; intento < 5; intento++) {
    const r = await fetchFn(`https://${acceso.domain}/admin/api/${VERSION_API}/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': acceso.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
    });
    if (!r.ok) throw new Error(`Shopify HTTP ${r.status}`);
    const b = await r.json();
    if (Array.isArray(b.errors) && b.errors.some(e => e.extensions?.code === 'THROTTLED') && intento < 4) { await esperar(1500 * (intento + 1)); continue; }
    if (b.errors) throw new Error('Shopify GraphQL: ' + JSON.stringify(b.errors).slice(0, 250));
    return b.data;
  }
  throw new Error('Shopify no respondió (límite de consultas)');
}

export async function suprimir(sql, emails) {
  if (!emails.length) return { nuevas: 0, contactos_marcados: 0 };
  const ins = await sql.query(
    `INSERT INTO mk_suppressions (email, reason, detail) SELECT e, 'unsubscribe', 'Baja de marketing en Shopify' FROM UNNEST($1::text[]) AS e ON CONFLICT (email) DO NOTHING`, [emails]);
  const upd = await sql.query(
    `UPDATE mk_contacts SET status = $2::mk_contact_status, unsubscribed_at = COALESCE(unsubscribed_at, now()), updated_at = now()
      WHERE email = ANY($1::text[]::citext[]) AND status IN ('subscribed', 'pending')`, [emails, estadoContactoPorCategoria('unsubscribe')]);
  return { nuevas: ins.rowCount || 0, contactos_marcados: upd.rowCount || 0 };
}

async function listaDeShopify(sql, listaId) {
  if (listaId) {
    const { rows } = await sql`SELECT id FROM mk_lists WHERE id = ${listaId}`;
    return rows[0]?.id || null;
  }
  const { rows: [e] } = await sql`SELECT id FROM mk_lists WHERE name = ${NOMBRE_LISTA_SHOPIFY}`;
  if (e) return e.id;
  const { rows: [n] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${NOMBRE_LISTA_SHOPIFY}, ${'Clientes de Shopify que aceptaron marketing o han comprado (importada desde el ERP).'}) RETURNING id`;
  return n.id;
}

// Procesa varias páginas de clientes y devuelve el avance. El cliente repite el llamado con `cursor` hasta que `terminado` sea true.
// entrada: { cursor?, lista_id? }.  Retorna { ok, terminado, cursor, lista_id, total, revisados, ... } (cifras de ESTA tanda; la pantalla las acumula).
export async function importarClientesShopify(sql, entrada = {}, { env = process.env, fetchFn = fetch, ahora = () => Date.now(), esperar = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const acceso = await obtenerAcceso(env, fetchFn);
  if (!acceso) return { ok: false, error: 'Shopify no está configurado en el servidor (SHOPIFY_STORE_DOMAIN / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)' };
  const listaId = await listaDeShopify(sql, entrada.lista_id || null);
  if (!listaId) return { ok: false, error: 'La lista indicada no existe' };

  let total = null;
  if (!entrada.cursor) total = (await graphql(acceso, 'query { customersCount(limit: null) { count } }', {}, fetchFn, esperar)).customersCount?.count ?? null;

  const inicio = ahora();
  const vistos = new Set();
  const contactos = []; const bajas = [];
  const cifras = { revisados: 0, suscritos: 0, compradores: 0, bajas_shopify: 0, sin_compra_ni_suscripcion: 0, sin_correo: 0, no_utilizable: 0 };
  let cursor = entrada.cursor || null; let hayMas = true;

  for (let p = 0; p < PAGINAS_MAX_POR_LLAMADA && hayMas && ahora() - inicio < PRESUPUESTO_MS; p++) {
    const data = await graphql(acceso, CONSULTA, { cursor, n: POR_PAGINA }, fetchFn, esperar);
    for (const c of data.customers.nodes) {
      cifras.revisados++;
      const r = clasificarCliente(c);
      if (r.accion === 'omitir') { cifras[r.motivo]++; continue; }
      if (vistos.has(r.email)) continue; // mismo correo en dos fichas de cliente
      vistos.add(r.email);
      if (r.accion === 'suprimir') { bajas.push(r.email); cifras.bajas_shopify++; continue; }
      contactos.push(r.contacto); cifras[r.suscrito ? 'suscritos' : 'compradores']++;
    }
    hayMas = !!data.customers.pageInfo.hasNextPage;
    cursor = data.customers.pageInfo.endCursor || cursor;
  }

  const guardado = contactos.length ? await guardarImportacion(sql, { tipo: 'contactos', contactos }) : { contactos_nuevos: 0, contactos_existentes: 0 };
  const agregados = contactos.length ? await agregarALista(sql, listaId, contactos.map(c => c.email)) : 0;
  const exclusiones = await suprimir(sql, bajas);
  return { ok: true, terminado: !hayMas, cursor: hayMas ? cursor : null, lista_id: listaId, total, ...cifras, ...guardado, agregados_a_lista: agregados, exclusiones_nuevas: exclusiones.nuevas, contactos_marcados_de_baja: exclusiones.contactos_marcados };
}
