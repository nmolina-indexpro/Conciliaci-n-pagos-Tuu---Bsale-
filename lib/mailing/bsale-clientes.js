// /lib/mailing/bsale-clientes.js
// Importa a una lista del Mailing los clientes que COMPRARON en Bsale en un rango de fechas (por defecto desde el 1-ene-2023 hasta hoy), por tandas (se repite el llamado con el cursor hasta terminar).
// Se recorren los documentos de venta del rango con su cliente expandido (documents.json?expand=[client,document_type]) y se toma el correo del cliente.
//   - Solo cuentan VENTAS reales: boleta, factura y similares. No cuentan cotizaciones, notas de venta ni pedidos (prepedidos), guías de despacho, notas de crédito ni documentos anulados.
//   - Notas de crédito: el cliente (correo) de una nota de crédito vigente queda EXCLUIDO de todos los envíos (mk_suppressions, motivo 'manual', detalle NOTA_CREDITO_DETALLE) y sale de la lista de compradores, aunque también tenga ventas.
//   - Bsale tiene DOS correos por cliente: el campo estándar (client.email) y el atributo adicional de la ficha («Correo electrónico», /clients/{id}/attributes.json). Si el estándar falta o no sirve, se usa el atributo.
//   - Cliente sin correo utilizable en ninguno de los dos: se omite. Correos propios (indexstore.cl / indexpro.cl): se omiten.
//   - Consentimiento: «bsale_comprador» (relación comercial por una compra; sin fecha de consentimiento de marketing). Las bajas y rebotes ya registrados (mk_suppressions) mandan: nadie se reactiva.
//   - Etiquetas: bsale, bsale-comprador y compra-AAAA por cada año en que compró (sirven para segmentar después).
// Un contacto que ya existe no se reactiva ni se pisan sus datos (misma regla que la importación de Zoho y la de Shopify: ver importar.js).

import { normalizarEmail, emailValido } from './email.js';
import { guardarImportacion, agregarALista } from './importar.js';
import { clasificarDocumento } from '../detalle-ventas.js';
import { corregirCorreo } from '../correos-corregidos.js';

export const NOMBRE_LISTA_BSALE = 'Bsale - Compradores desde 2023';
export const DESDE_POR_DEFECTO = '2023-01-01';
export const NOTA_CREDITO_DETALLE = 'Nota de crédito en Bsale';
const BSALE_BASE = 'https://api.bsale.io/v1';
const POR_PAGINA = 50;          // máximo que permite Bsale en documents.json
const TANDA_PARALELA = 6;       // páginas pedidas a la vez (Bsale limita a ~8 peticiones por segundo)
const INTERVALO_MS = 130;       // ritmo mínimo por petición (~7,7 por segundo)
const PRESUPUESTO_MS = 28000;   // la función dura 60 s: se corta antes (una tanda puede tardar ~15 s por las fichas) y la pantalla repite el llamado con el cursor
const PAGINAS_POR_TANDA = 2;    // tandas chicas: cada documento sin correo puede pedir además la ficha del cliente
const CORREOS_PROPIOS = /@(indexstore|indexpro)\.cl$/i;
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const RE_COMPRA_A_PROVEEDOR = /factura\s+de\s+compra/i;
const RE_ATRIBUTO_CORREO = /correo|e-?mail/i;
const RE_CORREO_EN_TEXTO = /[^\s,;/<>()]+@[^\s,;/<>()]+/g;

const limpiarCorreo = v => normalizarEmail(corregirCorreo(String(v || '').trim()));
export const correoUtil = e => !!e && emailValido(e) && !CORREOS_PROPIOS.test(e);

// El segundo correo de la ficha: el primer atributo cuyo nombre diga correo/email y traiga una dirección utilizable. Función pura.
export function correoDeAtributos(items) {
  for (const a of Array.isArray(items) ? items : []) {
    if (!RE_ATRIBUTO_CORREO.test(String(a?.name || ''))) continue;
    for (const texto of String(a?.value || '').match(RE_CORREO_EN_TEXTO) || []) {
      const e = limpiarCorreo(texto);
      if (correoUtil(e)) return e;
    }
  }
  return '';
}

export const fechaValida = d => RE_FECHA.test(String(d || '')) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
const hoyIso = ahora => new Date(ahora()).toISOString().slice(0, 10);

// Bsale guarda la fecha de emisión como medianoche UTC del día (no la hora chilena): el rango se compara en UTC crudo.
const epoch = (dia, finDelDia) => Math.floor(Date.parse(`${dia}T${finDelDia ? '23:59:59' : '00:00:00'}Z`) / 1000);

// Qué hacer con un documento de Bsale. Función pura. Devuelve { accion: 'incluir', email, contacto, anio } o { accion: 'omitir', motivo }.
export function clasificarDocumentoCliente(doc) {
  if (!doc || doc.state !== 0 || doc.cancellationStatus) return { accion: 'omitir', motivo: 'anulado' };
  // La factura de compra la emite la empresa por algo que le compró a un PROVEEDOR: el «cliente» del documento es un proveedor, no un comprador.
  if (RE_COMPRA_A_PROVEEDOR.test(String(doc.document_type?.name || ''))) return { accion: 'omitir', motivo: 'compra_a_proveedor', email: limpiarCorreo(doc.client?.email) };
  const tipoDoc = clasificarDocumento(doc.document_type);
  // La nota de crédito (devolución, anulación o corrección de una venta): el cliente se excluye de los envíos.
  if (tipoDoc === 'nc') return { accion: 'omitir', motivo: 'nota_de_credito', email: limpiarCorreo(doc.client?.email) };
  if (tipoDoc !== 'venta') return { accion: 'omitir', motivo: 'no_es_venta' };
  const c = doc.client;
  if (!c || c.id == null) return { accion: 'omitir', motivo: 'sin_cliente' };
  const email = limpiarCorreo(c.email);
  if (!correoUtil(email)) return { accion: 'omitir', motivo: 'sin_correo', email };
  const anio = doc.emissionDate ? new Date(Number(doc.emissionDate) * 1000).toISOString().slice(0, 4) : null;
  const empresa = String(c.company || '').trim();
  return {
    accion: 'incluir', email, anio,
    contacto: {
      email,
      first_name: String(c.firstName || '').trim().slice(0, 80) || null,
      last_name: String(c.lastName || '').trim().slice(0, 80) || null,
      company_name: empresa.slice(0, 120) || null,
      company_rut: String(c.code || '').trim().slice(0, 20) || null,
      business_line: 'indexstore',
      source: 'bsale',
      tags: ['bsale', 'bsale-comprador'],
      attributes: { bsale_client_id: String(c.id) },
      consent_source: 'bsale_comprador',
      consent_at: null,
    },
  };
}

async function pedirPagina(url, token, fetchFn, esperar) {
  for (let intento = 0; intento < 4; intento++) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetchFn(url, { headers: { access_token: token }, signal: ctrl.signal });
      if (r.status === 429 || r.status >= 500) { if (intento < 3) { await esperar(1200 * (intento + 1)); continue; } }
      if (!r.ok) throw new Error(`Bsale HTTP ${r.status}: ${String((await r.text?.()) || '').slice(0, 200)}`);
      return await r.json();
    } catch (e) {
      if (intento < 3 && (e.name === 'AbortError' || /fetch|network|ECONN|timeout/i.test(String(e.message)))) { await esperar(1200 * (intento + 1)); continue; }
      throw e;
    } finally { clearTimeout(t); }
  }
  throw new Error('Bsale no respondió (límite de consultas)');
}

// Ventas y notas de crédito vigentes cuyo correo estándar no sirve: se busca el segundo correo en la ficha del cliente y, si está, el documento sigue con ese.
async function completarCorreos(docs, cache, { pedir, pausar, cifras }) {
  const faltan = new Map(); // id de cliente -> documentos que esperan su correo
  for (const doc of docs) {
    const r = clasificarDocumentoCliente(doc);
    if (r.accion !== 'omitir' || (r.motivo !== 'sin_correo' && r.motivo !== 'nota_de_credito') || correoUtil(limpiarCorreo(doc.client?.email))) continue;
    const id = String(doc.client?.id ?? '');
    if (!/^\d+$/.test(id)) continue;
    if (!faltan.has(id)) faltan.set(id, []);
    faltan.get(id).push(doc);
  }
  const ids = [...faltan.keys()].filter(id => !cache.has(id));
  for (let i = 0; i < ids.length; i += TANDA_PARALELA) {
    await pausar();
    await Promise.all(ids.slice(i, i + TANDA_PARALELA).map(async id => {
      try { cache.set(id, correoDeAtributos((await pedir(`${BSALE_BASE}/clients/${id}/attributes.json`)).items)); }
      catch { cache.set(id, ''); cifras.fichas_no_leidas++; }
    }));
    for (const id of ids.slice(i, i + TANDA_PARALELA)) if (cache.get(id)) cifras.correos_de_la_ficha++;
  }
  for (const [id, lista] of faltan) if (cache.get(id)) for (const doc of lista) doc.client = { ...doc.client, email: cache.get(id) };
}

async function listaDeBsale(sql, listaId) {
  if (listaId) {
    const { rows } = await sql`SELECT id FROM mk_lists WHERE id = ${listaId}`;
    return rows[0]?.id || null;
  }
  const { rows: [e] } = await sql`SELECT id FROM mk_lists WHERE name = ${NOMBRE_LISTA_BSALE}`;
  if (e) return e.id;
  const { rows: [n] } = await sql`INSERT INTO mk_lists (name, description) VALUES (${NOMBRE_LISTA_BSALE}, ${'Clientes que compraron en Bsale desde el 1-ene-2023 y tienen correo (importada desde el ERP). Consentimiento: relación comercial por compra.'}) RETURNING id`;
  return n.id;
}

// entrada: { cursor?: offset de documentos, lista_id?, desde?, hasta? }. El cliente repite el llamado con `cursor`, `lista_id`, `desde` y `hasta` que devolvió la primera vez.
// Retorna { ok, terminado, cursor, lista_id, desde, hasta, total_documentos, documentos_revisados, ventas, sin_correo, sin_cliente, no_es_venta, anulados, ... } (cifras de ESTA tanda).
export async function importarClientesBsale(sql, entrada = {}, { env = process.env, fetchFn = fetch, ahora = () => Date.now(), esperar = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const token = String(env.BSALE_ACCESS_TOKEN || '').trim();
  if (!token) return { ok: false, error: 'BSALE_ACCESS_TOKEN no está configurada en el servidor' };
  const desde = entrada.desde || DESDE_POR_DEFECTO, hasta = entrada.hasta || hoyIso(ahora);
  if (!fechaValida(desde) || !fechaValida(hasta) || desde > hasta) return { ok: false, error: 'Rango de fechas inválido (usa AAAA-MM-DD y que «desde» no sea posterior a «hasta»)' };
  const listaId = await listaDeBsale(sql, entrada.lista_id || null);
  if (!listaId) return { ok: false, error: 'La lista indicada no existe' };

  const rango = `[${epoch(desde, false)},${epoch(hasta, true)}]`;
  const urlDe = offset => `${BSALE_BASE}/documents.json?emissiondaterange=${rango}&expand=[client,document_type]&limit=${POR_PAGINA}&offset=${offset}`;

  const inicio = ahora();
  let offset = Math.max(0, Number(entrada.cursor) || 0);
  let total = null; let hayMas = true; let ultimaPeticion = 0;
  const vistos = new Map(); // email -> contacto (con etiquetas de todos los años vistos en esta tanda)
  const tipos = {}; // documentos por tipo (para entender qué hay en el rango)
  const proveedores = new Set(); // correos que aparecen en facturas de compra (son proveedores)
  const conNotaCredito = new Set(); // correos que aparecen en notas de crédito vigentes (se excluyen de los envíos)
  const fichas = new Map();         // id de cliente -> segundo correo ('' si no tiene)
  const cifras = { documentos_revisados: 0, ventas: 0, anulados: 0, no_es_venta: 0, nota_de_credito: 0, compra_a_proveedor: 0, sin_cliente: 0, sin_correo: 0, correos_de_la_ficha: 0, fichas_no_leidas: 0 };

  const pausar = async () => {
    const espera = TANDA_PARALELA * INTERVALO_MS - (ahora() - ultimaPeticion);
    if (ultimaPeticion && espera > 0) await esperar(espera);
    ultimaPeticion = ahora();
  };
  const pedir = url => pedirPagina(url, token, fetchFn, esperar);

  while (hayMas && ahora() - inicio < PRESUPUESTO_MS) {
    await pausar();
    const offsets = Array.from({ length: PAGINAS_POR_TANDA }, (_, i) => offset + i * POR_PAGINA);
    const paginas = await Promise.all(offsets.map(o => pedir(urlDe(o))));
    await completarCorreos(paginas.flatMap(p => (Array.isArray(p.items) ? p.items : [])), fichas, { pedir, pausar, cifras });
    for (const p of paginas) {
      if (total === null && p.count !== undefined) total = Number(p.count) || 0;
      const items = Array.isArray(p.items) ? p.items : [];
      for (const doc of items) {
        cifras.documentos_revisados++;
        const nombreTipo = String(doc.document_type?.name || '(sin tipo)').slice(0, 60);
        tipos[nombreTipo] = (tipos[nombreTipo] || 0) + 1;
        const r = clasificarDocumentoCliente(doc);
        if (r.accion === 'omitir') {
          cifras[r.motivo === 'anulado' ? 'anulados' : r.motivo]++;
          if (r.motivo === 'compra_a_proveedor' && emailValido(r.email)) proveedores.add(r.email);
          if (r.motivo === 'nota_de_credito' && correoUtil(r.email)) conNotaCredito.add(r.email);
          continue;
        }
        cifras.ventas++;
        const previo = vistos.get(r.email);
        if (!previo) { vistos.set(r.email, r.contacto); if (r.anio) r.contacto.tags.push('compra-' + r.anio); continue; }
        for (const k of ['first_name', 'last_name', 'company_name', 'company_rut']) if (!previo[k] && r.contacto[k]) previo[k] = r.contacto[k];
        if (r.anio && !previo.tags.includes('compra-' + r.anio)) previo.tags.push('compra-' + r.anio);
      }
      if (items.length < POR_PAGINA) hayMas = false;
    }
    offset += PAGINAS_POR_TANDA * POR_PAGINA;
    if (total !== null && offset >= total) hayMas = false;
  }

  // Un proveedor (visto en una factura de compra) no es comprador: sale de esta lista y pierde la etiqueta, salvo que en ESTA misma tanda también aparezca como comprador.
  const aQuitar = [...proveedores].filter(e => !vistos.has(e));
  let proveedores_quitados = 0;
  if (aQuitar.length) {
    const q = await sql.query(`DELETE FROM mk_list_members WHERE list_id = $1::uuid AND contact_id IN (SELECT id FROM mk_contacts WHERE email = ANY($2::text[]::citext[]))`, [listaId, aQuitar]);
    proveedores_quitados = q.rowCount || 0;
    await sql.query(`UPDATE mk_contacts SET tags = array_remove(tags, 'bsale-comprador'), updated_at = now() WHERE email = ANY($1::text[]::citext[]) AND 'bsale-comprador' = ANY(tags) AND consent_source = 'bsale_comprador'`, [aQuitar]);
  }
  // Nota de crédito: el correo queda suprimido (no recibe campañas de ninguna lista) y sale de esta lista. Nadie con una nota de crédito entra como comprador, ni siquiera si lo vimos en una tanda anterior.
  let excluidos_nc_nuevos = 0, quitados_por_nc = 0;
  const aExcluir = [...conNotaCredito];
  if (aExcluir.length) {
    const ins = await sql.query(`INSERT INTO mk_suppressions (email, reason, detail) SELECT e, 'manual', $2 FROM UNNEST($1::text[]) AS e ON CONFLICT (email) DO NOTHING`, [aExcluir, NOTA_CREDITO_DETALLE]);
    excluidos_nc_nuevos = ins.rowCount || 0;
  }
  const previos = vistos.size ? (await sql.query(`SELECT email::text AS email FROM mk_suppressions WHERE detail = $2 AND email = ANY($1::text[]::citext[])`, [[...vistos.keys()], NOTA_CREDITO_DETALLE])).rows.map(r => r.email) : [];
  const fuera = [...new Set([...aExcluir, ...previos])];
  for (const e of fuera) vistos.delete(e);
  if (fuera.length) {
    const q = await sql.query(`DELETE FROM mk_list_members WHERE list_id = $1::uuid AND contact_id IN (SELECT id FROM mk_contacts WHERE email = ANY($2::text[]::citext[]))`, [listaId, fuera]);
    quitados_por_nc = q.rowCount || 0;
  }
  const contactos = [...vistos.values()];
  const guardado = contactos.length ? await guardarImportacion(sql, { tipo: 'contactos', contactos }) : { contactos_nuevos: 0, contactos_existentes: 0 };
  const agregados = contactos.length ? await agregarALista(sql, listaId, contactos.map(c => c.email)) : 0;
  return { ok: true, terminado: !hayMas, cursor: hayMas ? offset : null, lista_id: listaId, desde, hasta, total_documentos: total, correos_unicos: contactos.length, tipos, proveedores_quitados, correos_con_nota_credito: aExcluir.length, excluidos_nc_nuevos, quitados_por_nc, ...cifras, ...guardado, agregados_a_lista: agregados };
}
