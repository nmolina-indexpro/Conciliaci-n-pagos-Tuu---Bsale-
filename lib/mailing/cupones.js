// /lib/mailing/cupones.js
// Creación, desactivación y consulta del código de cupón en Shopify (la configuración, los textos y los marcadores están en cupon-datos.js).

import { obtenerAcceso, graphql } from './shopify-clientes.js';
import { generarCodigo, hoyChile, sumarDias, finDeDiaChile } from './cupon-datos.js';
export * from './cupon-datos.js';

// ── Shopify ──
const CREAR_PORCENTAJE_O_MONTO = `mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message code } } }`;
const CREAR_ENVIO = `mutation($d: DiscountCodeFreeShippingInput!) { discountCodeFreeShippingCreate(freeShippingCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message code } } }`;
const POR_CODIGO = `query($c: String!) { codeDiscountNodeByCode(code: $c) { id } }`;
const DESACTIVAR = `mutation($id: ID!) { discountCodeDeactivate(id: $id) { codeDiscountNode { id } userErrors { field message code } } }`;
const ESTADO = `query($id: ID!) { codeDiscountNode(id: $id) { codeDiscount { __typename ... on DiscountCodeBasic { status asyncUsageCount endsAt } ... on DiscountCodeFreeShipping { status asyncUsageCount endsAt } } } }`;

async function acceso(env, fetchFn) {
  const a = await obtenerAcceso(env, fetchFn);
  if (!a) throw new Error('Shopify no está configurado en el servidor o no entregó acceso (SHOPIFY_STORE_DOMAIN / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)');
  return a;
}
const esperarMs = ms => new Promise(r => setTimeout(r, ms));
const errores = lista => (lista || []).map(x => x.message).join(' · ');

// Crea el código en Shopify para TODO el catálogo. Devuelve { id, codigo, vence }. Lanza Error con un mensaje claro si Shopify lo rechaza.
export async function crearCuponShopify(cupon, { nombreCampana = '', env = process.env, fetchFn = fetch, ahora = Date.now() } = {}) {
  const c = cupon || {};
  const codigo = c.codigo || generarCodigo();
  const vence = c.vence || sumarDias(hoyChile(ahora), c.dias || 7);
  const a = await acceso(env, fetchFn);
  const existente = await graphql(a, POR_CODIGO, { c: codigo }, fetchFn, esperarMs);
  if (existente?.codeDiscountNodeByCode?.id) throw new Error(`El código «${codigo}» ya existe en Shopify: elige otro o deja el campo vacío para que se genere uno`);
  const comun = {
    title: `Mailing: ${nombreCampana || codigo}`.slice(0, 120), code: codigo, startsAt: new Date(ahora).toISOString(), endsAt: finDeDiaChile(vence),
    appliesOncePerCustomer: true, customerSelection: { all: true },
    ...(c.limite ? { usageLimit: c.limite } : {}),
    ...(c.minimo ? { minimumRequirement: { subtotal: { greaterThanOrEqualToSubtotal: String(c.minimo) } } } : {}),
  };
  let resp, nodo;
  if (c.descuento === 'envio') {
    resp = await graphql(a, CREAR_ENVIO, { d: { ...comun, destination: { all: true }, combinesWith: { productDiscounts: true, orderDiscounts: true, shippingDiscounts: false } } }, fetchFn, esperarMs);
    nodo = resp?.discountCodeFreeShippingCreate;
  } else {
    const valor = c.descuento === 'monto' ? { discountAmount: { amount: String(c.valor), appliesOnEachItem: false } } : { percentage: c.valor / 100 };
    resp = await graphql(a, CREAR_PORCENTAJE_O_MONTO, { d: { ...comun, customerGets: { value: valor, items: { all: true } }, combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: true } } }, fetchFn, esperarMs);
    nodo = resp?.discountCodeBasicCreate;
  }
  if (nodo?.userErrors?.length) throw new Error('Shopify rechazó el cupón: ' + errores(nodo.userErrors));
  const id = nodo?.codeDiscountNode?.id;
  if (!id) throw new Error('Shopify no confirmó la creación del cupón');
  return { id, codigo, vence };
}

export async function desactivarCuponShopify(shopifyId, { env = process.env, fetchFn = fetch } = {}) {
  const a = await acceso(env, fetchFn);
  const r = await graphql(a, DESACTIVAR, { id: shopifyId }, fetchFn, esperarMs);
  if (r?.discountCodeDeactivate?.userErrors?.length) throw new Error('Shopify no pudo desactivar el cupón: ' + errores(r.discountCodeDeactivate.userErrors));
  return { ok: true };
}

// Estado y veces que se usó el código en la tienda (asyncUsageCount se actualiza con algo de retraso).
export async function estadoCuponShopify(shopifyId, { env = process.env, fetchFn = fetch } = {}) {
  const a = await acceso(env, fetchFn);
  const r = await graphql(a, ESTADO, { id: shopifyId }, fetchFn, esperarMs);
  const d = r?.codeDiscountNode?.codeDiscount;
  return d ? { estado: d.status, usos: d.asyncUsageCount ?? 0, termina: d.endsAt || null } : { estado: 'NO_ENCONTRADO', usos: 0, termina: null };
}

export const CUPONES_SHOPIFY = { crear: crearCuponShopify, desactivar: desactivarCuponShopify, estado: estadoCuponShopify };
