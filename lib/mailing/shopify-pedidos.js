// /lib/mailing/shopify-pedidos.js
// Importa a una lista del Mailing a quienes COMPRARON en la tienda Shopify en un rango de fechas, sin repetir los correos de otra lista (por ejemplo la de compradores de Bsale).
//   - Cuenta como compra un pedido pagado (o parcialmente pagado), no cancelado y que no sea de prueba.
//   - Quien tiene algún pedido devuelto (total o parcial) en el rango no entra, igual que quien tiene nota de crédito en Bsale.
//   - Tampoco entran: los correos de la lista a excluir, los excluidos por nota de crédito, los propios y las bajas de marketing de Shopify (van a las exclusiones globales).
// Por tandas: se repite el llamado con el cursor hasta terminar. Un contacto que ya existe no se reactiva ni se pisan sus datos (ver importar.js).

import { normalizarEmail } from './email.js';
import { guardarImportacion, agregarALista } from './importar.js';
import { obtenerAcceso, graphql, suprimir } from './shopify-clientes.js';
import { correoUtil, fechaValida, NOTA_CREDITO_DETALLE } from './bsale-clientes.js';
import { corregirCorreo } from '../correos-corregidos.js';

const PRESUPUESTO_MS = 35000; // la función dura 60 s: se corta antes y se repite el llamado con el cursor
const PAGINAS_MAX = 60;

export const CONSULTA_PEDIDOS = `query($q: String!, $cursor: String) {
  orders(first: 100, after: $cursor, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { cancelledAt test email displayFinancialStatus customer { firstName lastName emailMarketingConsent { marketingState } } }
  }
}`;

const DEVUELTO = new Set(['REFUNDED', 'PARTIALLY_REFUNDED']);
const PAGADO = new Set(['PAID', 'PARTIALLY_PAID']);
const limpiar = v => normalizarEmail(corregirCorreo(String(v || '').trim()));

// 'incluir' | 'baja' | 'omitir' para un pedido de Shopify. Función pura.
export function clasificarPedido(p, anio) {
  if (p?.test) return { accion: 'omitir', motivo: 'de_prueba' };
  const email = limpiar(p?.email);
  if (!correoUtil(email)) return { accion: 'omitir', motivo: 'sin_correo' };
  const estado = String(p.displayFinancialStatus || '').toUpperCase();
  if (DEVUELTO.has(estado)) return { accion: 'omitir', motivo: 'devueltos', email };
  if (p.cancelledAt) return { accion: 'omitir', motivo: 'cancelados' };
  if (!PAGADO.has(estado)) return { accion: 'omitir', motivo: 'sin_pago' };
  if (String(p.customer?.emailMarketingConsent?.marketingState || '').toUpperCase() === 'UNSUBSCRIBED') return { accion: 'baja', email };
  return {
    accion: 'incluir', email,
    contacto: {
      email,
      first_name: String(p.customer?.firstName || '').trim().slice(0, 80) || null,
      last_name: String(p.customer?.lastName || '').trim().slice(0, 80) || null,
      company_name: null, company_rut: null,
      business_line: 'indexstore',
      source: 'shopify',
      tags: ['shopify', 'shopify-comprador', ...(anio ? ['compra-' + anio] : [])],
      attributes: {},
      consent_source: 'shopify_comprador',
      consent_at: null,
    },
  };
}

// entrada: { cursor?, lista_id, excluir_lista_id?, desde, hasta }.  Retorna { ok, terminado, cursor, total, ...cifras } (cifras de ESTA tanda).
export async function importarPedidosShopify(sql, entrada = {}, { env = process.env, fetchFn = fetch, ahora = () => Date.now(), esperar = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const { lista_id: listaId, excluir_lista_id: excluirId = null, desde, hasta } = entrada;
  if (!fechaValida(desde) || !fechaValida(hasta) || desde > hasta) return { ok: false, error: 'Rango de fechas inválido (usa AAAA-MM-DD y que «desde» no sea posterior a «hasta»)' };
  for (const id of [listaId, excluirId].filter(Boolean)) {
    const { rows } = await sql`SELECT 1 FROM mk_lists WHERE id = ${id}`;
    if (!rows.length) return { ok: false, error: 'La lista indicada no existe' };
  }
  if (!listaId || listaId === excluirId) return { ok: false, error: 'Indica la lista de destino (distinta de la lista a excluir)' };
  const acceso = await obtenerAcceso(env, fetchFn);
  if (!acceso) return { ok: false, error: 'Shopify no está configurado en el servidor (SHOPIFY_STORE_DOMAIN / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)' };

  const inicio = ahora();
  const q = `created_at:>='${desde}T00:00:00-03:00' AND created_at:<='${hasta}T23:59:59-03:00'`;
  const anio = desde.slice(0, 4) === hasta.slice(0, 4) ? desde.slice(0, 4) : null;
  const pagina = (consulta, cursor) => graphql(acceso, CONSULTA_PEDIDOS, { q: consulta, cursor }, fetchFn, esperar);

  // Los devueltos se leen completos en cada llamada (son pocos): así una compra posterior del mismo correo no lo vuelve a meter.
  const devueltos = new Set();
  for (let cursor = null, p = 0; p < PAGINAS_MAX; p++) {
    const d = await pagina(`${q} AND (financial_status:refunded OR financial_status:partially_refunded)`, cursor);
    for (const n of d.orders.nodes) { const e = limpiar(n.email); if (e && !n.test) devueltos.add(e); }
    if (!d.orders.pageInfo.hasNextPage) break;
    cursor = d.orders.pageInfo.endCursor;
  }

  let total = null;
  if (!entrada.cursor) total = (await graphql(acceso, 'query($q: String!) { ordersCount(query: $q, limit: null) { count } }', { q }, fetchFn, esperar)).ordersCount?.count ?? null;

  const cifras = { revisados: 0, sin_correo: 0, devueltos: 0, cancelados: 0, sin_pago: 0, de_prueba: 0 };
  const compradores = new Map(); const bajas = new Set();
  let cursor = entrada.cursor || null; let hayMas = true;
  for (let p = 0; p < PAGINAS_MAX && hayMas && ahora() - inicio < PRESUPUESTO_MS; p++) {
    const d = await pagina(q, cursor);
    for (const n of d.orders.nodes) {
      cifras.revisados++;
      const r = clasificarPedido(n, anio);
      if (r.accion === 'omitir') cifras[r.motivo]++;
      else if (r.accion === 'baja') bajas.add(r.email);
      else {
        const previo = compradores.get(r.email);
        if (!previo) compradores.set(r.email, r.contacto);
        else for (const k of ['first_name', 'last_name']) previo[k] ||= r.contacto[k];
      }
    }
    hayMas = !!d.orders.pageInfo.hasNextPage;
    cursor = d.orders.pageInfo.endCursor || cursor;
  }

  const correos = [...compradores.keys()];
  const enLista = async (id, emails) => (id && emails.length
    ? (await sql.query(`SELECT c.email::text AS email FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1::uuid AND c.email = ANY($2::text[]::citext[])`, [id, emails])).rows.map(r => r.email.toLowerCase())
    : []);
  const repetidos = await enLista(excluirId, correos);
  const conNotaCredito = correos.length
    ? (await sql.query(`SELECT email::text AS email FROM mk_suppressions WHERE detail = $2 AND email = ANY($1::text[]::citext[])`, [correos, NOTA_CREDITO_DETALLE])).rows.map(r => r.email.toLowerCase())
    : [];
  let conDevolucion = 0;
  for (const e of correos) if (devueltos.has(e) || bajas.has(e)) { compradores.delete(e); if (devueltos.has(e)) conDevolucion++; }
  for (const e of [...repetidos, ...conNotaCredito]) compradores.delete(e);

  const contactos = [...compradores.values()];
  const guardado = contactos.length ? await guardarImportacion(sql, { tipo: 'contactos', contactos }) : { contactos_nuevos: 0, contactos_existentes: 0 };
  const agregados = contactos.length ? await agregarALista(sql, listaId, contactos.map(c => c.email)) : 0;
  const exclusiones = await suprimir(sql, [...bajas]);

  // Repasa la lista completa: nadie puede estar también en la lista a excluir ni tener una devolución (también corrige importaciones anteriores).
  let quitados = 0;
  if (excluirId) quitados += (await sql.query(`DELETE FROM mk_list_members WHERE list_id = $1::uuid AND contact_id IN (SELECT contact_id FROM mk_list_members WHERE list_id = $2::uuid)`, [listaId, excluirId])).rowCount || 0;
  if (devueltos.size) quitados += (await sql.query(`DELETE FROM mk_list_members WHERE list_id = $1::uuid AND contact_id IN (SELECT id FROM mk_contacts WHERE email = ANY($2::text[]::citext[]))`, [listaId, [...devueltos]])).rowCount || 0;

  return {
    ok: true, terminado: !hayMas, cursor: hayMas ? cursor : null, lista_id: listaId, total, ...cifras,
    ya_en_otra_lista: repetidos.length, con_nota_credito: conNotaCredito.length, con_devolucion: conDevolucion, bajas_shopify: bajas.size,
    exclusiones_nuevas: exclusiones.nuevas, ...guardado, agregados_a_lista: agregados, quitados,
  };
}
