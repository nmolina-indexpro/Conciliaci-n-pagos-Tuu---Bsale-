// /lib/mailing/formularios-contactos.js
// Contactos de formularios (Mailing > Contactos y listas > «Contactos de formularios»): arma listas del Mailing con las personas que respondieron un formulario del ERP
// (Soporte > Formularios), filtrando por lo que contestaron, por el período, por la página donde lo llenaron o por la fuente de la visita.
//
// Reglas (todas deben cumplirse): { desde, hasta, campos: [{ id, op: 'igual' | 'contiene' | 'no_vacio' | 'vacio', valor }], pagina_contiene, fuente }.
//   - 'igual' sobre un campo de varias opciones (casillas) acepta si CUALQUIERA de las marcadas es el valor.
//   - fuente = utm_source con que llegó la persona (sin distinguir mayúsculas).
// Cada lista queda vinculada a su formulario y sus reglas (mk_form_listas): «Actualizar» vuelve a leer las respuestas y SUMA a quienes ya cumplen y no estaban. Nunca saca a nadie sola.
//
// Reglas de seguridad iguales a las demás importaciones del Mailing (ver importar.js):
//   - consentimiento: «formulario:<clave>» (la persona escribió su correo para que le respondan: relación comercial; sin fecha de consentimiento de marketing);
//   - un contacto que ya existe no se reactiva ni se le pisan los datos; las bajas, rebotes y quejas (mk_suppressions) mandan: esa persona queda en la lista pero nunca recibe campañas;
//   - se omiten correos inválidos y los propios (indexstore.cl / indexpro.cl, que son pruebas del equipo).
// Formularios que sirven: los armados en el ERP (respuestas en fm_respuestas) y los de las landings que crean tickets de venta (pantallas, cargadores, baterías, bisagras, NAS...): de esos las
// «respuestas» se leen de los leads de Tickets (correo, teléfono, producto, marca, empresa, cantidad y mensaje, más la página y campaña con que llegaron). El de postventa NO sirve (son reclamos
// de clientes, no personas que pidieron información) ni los de Zoho (sus respuestas no están en el ERP).

import { unaVez } from '../una-vez.js';
import { asegurarTablasFormularios } from '../formularios.js';
import { FORMULARIOS as FORMULARIOS_LANDING } from '../tickets-entrada.js';
import { normalizarEmail, emailValido } from './email.js';
import { guardarImportacion, agregarALista } from './importar.js';

export const MAX_RESPUESTAS = 20000;
export const MAX_CONDICIONES = 5;
export const OPERADORES = ['igual', 'contiene', 'no_vacio', 'vacio'];
const CORREOS_PROPIOS = /@(indexstore|indexpro)\.cl$/i;
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const D0 = `($2::date)::timestamp AT TIME ZONE 'America/Santiago'`;
const D1 = `($3::date + 1)::timestamp AT TIME ZONE 'America/Santiago'`;

const limpio = (v, max) => { const t = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim(); return t ? t.slice(0, max) : ''; };
const min = (v) => String(v ?? '').toLowerCase();

export async function asegurarTablaFormListas(sql) {
  return unaVez('asegurarTablaFormListas', async () => {
    await asegurarTablasFormularios(sql);
    await sql.query(`CREATE TABLE IF NOT EXISTS mk_form_listas (
      lista_id UUID PRIMARY KEY REFERENCES mk_lists(id) ON DELETE CASCADE, formulario_clave TEXT NOT NULL, reglas JSONB NOT NULL DEFAULT '{}'::jsonb,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), ultima_sync TIMESTAMPTZ, ultimo_resultado JSONB)`);
  });
}

// ---------- Reglas ----------
// Devuelve { reglas } normalizadas o { error }. `campos` = campos del formulario (para validar que cada condición apunte a uno que existe).
export function normalizarReglas(entrada, campos = []) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const r = { campos: [] };
  for (const k of ['desde', 'hasta']) {
    const v = limpio(e[k], 10);
    if (v) { if (!RE_FECHA.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) return { error: `La fecha «${k}» no es válida (usa AAAA-MM-DD)` }; r[k] = v; }
  }
  if (r.desde && r.hasta && r.desde > r.hasta) return { error: 'La fecha «desde» no puede ser posterior a «hasta»' };
  const conds = Array.isArray(e.campos) ? e.campos : [];
  if (conds.length > MAX_CONDICIONES) return { error: `Máximo ${MAX_CONDICIONES} condiciones` };
  for (const c of conds) {
    const id = limpio(c?.id, 40), op = String(c?.op || '');
    if (!campos.some((x) => x.id === id && x.tipo !== 'archivo' && x.tipo !== 'info')) return { error: 'Una condición apunta a un campo que no existe en el formulario' };
    if (!OPERADORES.includes(op)) return { error: 'Una condición tiene un operador no válido' };
    const valor = limpio(c?.valor, 200);
    if ((op === 'igual' || op === 'contiene') && !valor) return { error: 'Falta el valor de una condición' };
    r.campos.push({ id, op, valor: op === 'igual' || op === 'contiene' ? valor : '' });
  }
  const pagina = limpio(e.pagina_contiene, 100), fuente = limpio(e.fuente, 100);
  if (pagina) r.pagina_contiene = pagina;
  if (fuente) r.fuente = fuente;
  return { reglas: r };
}

export function describirReglas(reglas, campos = []) {
  const partes = [];
  const r = reglas || {};
  if (r.desde || r.hasta) partes.push(`respondidas ${r.desde ? 'desde el ' + r.desde : ''}${r.desde && r.hasta ? ' ' : ''}${r.hasta ? 'hasta el ' + r.hasta : ''}`);
  for (const c of r.campos || []) {
    const et = (campos.find((x) => x.id === c.id) || {}).etiqueta || c.id;
    partes.push(c.op === 'igual' ? `${et} = «${c.valor}»` : c.op === 'contiene' ? `${et} contiene «${c.valor}»` : c.op === 'no_vacio' ? `${et} respondido` : `${et} sin responder`);
  }
  if (r.pagina_contiene) partes.push(`página con «${r.pagina_contiene}»`);
  if (r.fuente) partes.push(`fuente ${r.fuente}`);
  return partes.length ? partes.join(' · ') : 'todas las respuestas';
}

// ¿La respuesta cumple todas las condiciones? `datos` = [{ id, etiqueta, valor }].
export function cumpleReglas(resp, reglas) {
  const datos = Array.isArray(resp.datos) ? resp.datos : [];
  for (const c of reglas.campos || []) {
    const valor = String((datos.find((d) => d.id === c.id) || {}).valor ?? '').trim();
    const objetivo = min(c.valor);
    if (c.op === 'vacio' && valor) return false;
    if (c.op === 'no_vacio' && !valor) return false;
    if (c.op === 'contiene' && !min(valor).includes(objetivo)) return false;
    if (c.op === 'igual' && !valor.split(', ').some((v) => min(v) === objetivo) && min(valor) !== objetivo) return false;
  }
  if (reglas.pagina_contiene && !min(resp.pagina).includes(min(reglas.pagina_contiene))) return false;
  if (reglas.fuente && min((resp.atribucion || {}).utm_source) !== min(reglas.fuente)) return false;
  return true;
}

// ---------- De respuestas a contactos ----------
function valorDe(resp, campoId) { return String((((resp.datos || []).find((d) => d.id === campoId)) || {}).valor ?? '').trim(); }
function primerCampo(campos, mapa, tipo) { return campos.find((c) => c.mapa === mapa) || (tipo ? campos.find((c) => c.tipo === tipo) : null) || null; }

// Un contacto por correo (el de la respuesta más reciente). Devuelve { contactos, sin_correo, propios, cumplen }.
export function contactosDeRespuestas(f, respuestas, reglas) {
  const campos = f.campos || [];
  const cEmail = campos.filter((c) => c.mapa === 'email' || c.tipo === 'email');
  const cNombre = primerCampo(campos, 'nombre'), cEmpresa = primerCampo(campos, 'empresa'), cTel = primerCampo(campos, 'telefono', 'telefono');
  const clave = f.clave;
  const porCorreo = new Map();
  let cumplen = 0, sin_correo = 0, propios = 0;
  for (const r of respuestas) {
    if (!cumpleReglas(r, reglas)) continue;
    cumplen++;
    let email = '';
    for (const c of cEmail) { const v = normalizarEmail(valorDe(r, c.id)); if (v && emailValido(v)) { email = v; break; } }
    if (!email) { sin_correo++; continue; }
    if (CORREOS_PROPIOS.test(email)) { propios++; continue; }
    if (porCorreo.has(email)) { porCorreo.get(email).respuestas++; continue; } // las respuestas vienen de la más nueva a la más antigua: se conserva la primera
    const nombre = cNombre ? valorDe(r, cNombre.id) : '';
    const partes = nombre.split(/\s+/).filter(Boolean);
    const campo = {};
    for (const d of r.datos || []) if (d.valor && !(cEmail.some((c) => c.id === d.id))) campo[d.etiqueta] = String(d.valor).slice(0, 200);
    porCorreo.set(email, {
      respuestas: 1,
      fecha: r.creado_en,
      contacto: {
        email, first_name: (partes[0] || '').slice(0, 80) || null, last_name: partes.slice(1).join(' ').slice(0, 80) || null,
        company_name: (cEmpresa ? valorDe(r, cEmpresa.id) : '').slice(0, 120) || null, company_rut: null, business_line: null,
        source: 'form', tags: ['formulario', 'formulario-' + clave],
        attributes: { ['form_' + clave.replace(/-/g, '_')]: { ultima: r.creado_en instanceof Date ? r.creado_en.toISOString() : String(r.creado_en || ''), telefono: cTel ? valorDe(r, cTel.id) : '', pagina: r.pagina || '', campos: campo } },
        consent_source: 'formulario:' + clave, consent_at: null,
      },
    });
  }
  return { contactos: [...porCorreo.values()], sin_correo, propios, cumplen };
}

// Campos «virtuales» de los formularios de landing (lo que guardan los leads de Tickets): sirven para elegir condiciones y para sacar el contacto.
export const CAMPOS_LANDING = [
  { id: 'nombre', etiqueta: 'Nombre', tipo: 'texto', mapa: 'nombre' }, { id: 'email', etiqueta: 'Correo', tipo: 'email', mapa: 'email' },
  { id: 'telefono', etiqueta: 'Teléfono', tipo: 'telefono', mapa: 'telefono' }, { id: 'empresa', etiqueta: 'Empresa', tipo: 'texto', mapa: 'empresa' },
  { id: 'producto', etiqueta: 'Producto / modelo', tipo: 'texto' }, { id: 'marca', etiqueta: 'Marca', tipo: 'texto' },
  { id: 'cantidad', etiqueta: 'Cantidad', tipo: 'texto' }, { id: 'mensaje', etiqueta: 'Mensaje', tipo: 'parrafo' },
];
const ETIQUETAS_DESCRIPCION = { 'Producto / modelo': 'producto', Marca: 'marca', Cantidad: 'cantidad', Empresa: 'empresa', Mensaje: 'mensaje' };
// La «solicitud original» del ticket trae líneas «Etiqueta: valor» (ver descripcionLead en tickets-entrada.js); los tickets antiguos no las tienen y quedan sin esos datos.
export function datosDeDescripcion(desc) {
  const salida = {};
  let enMensaje = false; // el mensaje puede seguir en las líneas de abajo hasta la primera línea en blanco o el siguiente título «— …»
  for (const linea of String(desc || '').split('\n')) {
    const m = linea.match(/^([^:]{1,30}):[ \t]*(.*)$/);
    const id = m ? ETIQUETAS_DESCRIPCION[m[1]] : null;
    if (id) { salida[id] = m[2]; enMensaje = id === 'mensaje'; continue; }
    if (enMensaje && linea.trim() && !linea.startsWith('—')) { salida.mensaje = (salida.mensaje ? salida.mensaje + '\n' : '') + linea; continue; }
    enMensaje = false;
  }
  for (const k of Object.keys(salida)) { salida[k] = salida[k].trim().slice(0, 500); if (!salida[k]) delete salida[k]; }
  return salida;
}

// Devuelve { f } (con `campos` y, si es de landing, `_origen_ticket`) o { error }.
async function formularioConRespuestas(sql, clave) {
  const { rows } = await sql.query(`SELECT id, clave, nombre, tipo, estado, campos FROM fm_formularios WHERE clave = $1`, [String(clave || '')]);
  const f = rows[0];
  if (!f) return { error: 'El formulario no existe' };
  if (f.tipo === 'erp') return { f };
  const landing = f.tipo === 'tickets' ? FORMULARIOS_LANDING[f.clave] : null;
  if (landing && landing.tipo === 'lead') return { f: { ...f, campos: CAMPOS_LANDING, _origen_ticket: landing.origen } };
  if (landing) return { error: 'El formulario de postventa no sirve para campañas: son reclamos de clientes, no personas que pidieron información' };
  return { error: 'Ese formulario no guarda sus respuestas en el ERP (por ejemplo, los de Zoho): solo sirven los armados en el ERP y los de las landings que crean tickets' };
}

async function respuestasDe(sql, f, reglas) {
  const hasta = reglas.hasta || '2999-12-31', desde = reglas.desde || '2000-01-01';
  if (f._origen_ticket) {
    const { rows } = await sql.query(
      `SELECT t.creado_en, t.descripcion, c.nombre, c.email, c.telefono, l.producto_interes, l.atribucion
         FROM tickets t JOIN tk_leads l ON l.ticket_id = t.id LEFT JOIN tk_clientes c ON c.id = t.cliente_id
        WHERE t.tipo = 'lead' AND t.origen = $1 AND t.creado_en >= ${D0} AND t.creado_en < ${D1} ORDER BY t.id DESC LIMIT ${MAX_RESPUESTAS}`,
      [f._origen_ticket, desde, hasta]);
    return rows.map((r) => {
      const d = datosDeDescripcion(r.descripcion);
      const valores = { nombre: r.nombre, email: r.email, telefono: r.telefono, empresa: d.empresa, producto: r.producto_interes || d.producto, marca: d.marca, cantidad: d.cantidad, mensaje: d.mensaje };
      const at = r.atribucion && typeof r.atribucion === 'object' ? r.atribucion : {};
      return { datos: CAMPOS_LANDING.map((c) => ({ id: c.id, etiqueta: c.etiqueta, valor: String(valores[c.id] ?? '') })), pagina: String(at.pagina || '').split(/[?#]/)[0], atribucion: at, creado_en: r.creado_en };
    });
  }
  const { rows } = await sql.query(
    `SELECT datos, pagina, atribucion, creado_en FROM fm_respuestas WHERE formulario_id = $1 AND creado_en >= ${D0} AND creado_en < ${D1} ORDER BY id DESC LIMIT ${MAX_RESPUESTAS}`,
    [f.id, desde, hasta]);
  return rows;
}

// Cuántas personas entrarían, sin guardar nada.
export async function previsualizarLista(sql, { clave, reglas: reglasEntrada } = {}) {
  await asegurarTablaFormListas(sql);
  const { f, error } = await formularioConRespuestas(sql, clave);
  if (error) return { ok: false, error };
  const n = normalizarReglas(reglasEntrada, f.campos);
  if (n.error) return { ok: false, error: n.error };
  const respuestas = await respuestasDe(sql, f, n.reglas);
  const r = contactosDeRespuestas(f, respuestas, n.reglas);
  const emails = r.contactos.map((c) => c.contacto.email);
  let ya = 0, bajas = 0;
  if (emails.length) {
    const { rows } = await sql.query(`SELECT count(*)::int AS ya, count(*) FILTER (WHERE status <> 'subscribed')::int AS bajas FROM mk_contacts WHERE email = ANY($1::text[]::citext[])`, [emails]);
    ya = rows[0].ya; bajas = rows[0].bajas;
    const { rows: sup } = await sql.query(`SELECT count(*)::int AS n FROM mk_suppressions s WHERE s.email = ANY($1::text[]::citext[]) AND NOT EXISTS (SELECT 1 FROM mk_contacts c WHERE c.email = s.email AND c.status <> 'subscribed')`, [emails]);
    bajas += sup[0].n;
  }
  return {
    ok: true, formulario: f.nombre, descripcion: describirReglas(n.reglas, f.campos), respuestas_en_periodo: respuestas.length, cumplen: r.cumplen, sin_correo: r.sin_correo, correos_propios: r.propios,
    correos_unicos: emails.length, ya_en_mailing: ya, nuevos: emails.length - ya, con_baja_o_rebote: bajas,
    muestra: r.contactos.slice(0, 8).map((c) => ({ email: c.contacto.email, nombre: [c.contacto.first_name, c.contacto.last_name].filter(Boolean).join(' '), empresa: c.contacto.company_name || '', respuestas: c.respuestas, fecha: c.fecha })),
  };
}

async function volcar(sql, f, listaId, reglas) {
  const respuestas = await respuestasDe(sql, f, reglas);
  const r = contactosDeRespuestas(f, respuestas, reglas);
  const contactos = r.contactos.map((c) => c.contacto);
  const guardado = contactos.length ? await guardarImportacion(sql, { tipo: 'contactos', contactos }) : { contactos_nuevos: 0, contactos_existentes: 0 };
  const agregados = contactos.length ? await agregarALista(sql, listaId, contactos.map((c) => c.email)) : 0;
  const { rows: [t] } = await sql.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE c.status = 'subscribed')::int AS suscritos FROM mk_list_members m JOIN mk_contacts c ON c.id = m.contact_id WHERE m.list_id = $1::uuid`, [listaId]);
  const resultado = { en: new Date().toISOString(), cumplen: r.cumplen, correos_unicos: contactos.length, agregados_a_lista: agregados, contactos_nuevos: guardado.contactos_nuevos, contactos_existentes: guardado.contactos_existentes, sin_correo: r.sin_correo, total_lista: t.total, suscritos_lista: t.suscritos };
  await sql.query(`UPDATE mk_form_listas SET ultima_sync = now(), ultimo_resultado = $2::jsonb WHERE lista_id = $1::uuid`, [listaId, JSON.stringify(resultado)]);
  return resultado;
}

// Crea la lista (o usa `lista_id` si ya existe y es de este formulario), guarda las reglas y la llena. Si la lista ya estaba vinculada, las reglas se reemplazan por las nuevas.
export async function armarLista(sql, { clave, nombre, reglas: reglasEntrada, lista_id } = {}) {
  await asegurarTablaFormListas(sql);
  const { f, error } = await formularioConRespuestas(sql, clave);
  if (error) return { ok: false, error };
  const n = normalizarReglas(reglasEntrada, f.campos);
  if (n.error) return { ok: false, error: n.error };
  let listaId = null;
  if (lista_id) {
    if (!UUID.test(String(lista_id))) return { ok: false, error: 'Lista inválida' };
    const { rows } = await sql.query(`SELECT l.id, fl.formulario_clave FROM mk_lists l LEFT JOIN mk_form_listas fl ON fl.lista_id = l.id WHERE l.id = $1::uuid`, [lista_id]);
    if (!rows[0]) return { ok: false, error: 'La lista no existe' };
    if (rows[0].formulario_clave && rows[0].formulario_clave !== f.clave) return { ok: false, error: 'Esa lista está vinculada a otro formulario' };
    listaId = rows[0].id;
  } else {
    const nom = limpio(nombre, 120) || `Formulario: ${f.nombre}`;
    try {
      const { rows: [l] } = await sql.query(`INSERT INTO mk_lists (name, description) VALUES ($1, $2) RETURNING id`, [nom, `Personas que respondieron «${f.nombre}» (${describirReglas(n.reglas, f.campos)}). Armada desde Mailing › Contactos de formularios; «Actualizar» suma a quienes respondan después. Consentimiento: formulario:${f.clave}.`.slice(0, 300)]);
      listaId = l.id;
    } catch (e) {
      if (/unique|duplicate/i.test(e.message)) return { ok: false, error: 'Ya existe una lista con ese nombre' };
      throw e;
    }
  }
  await sql.query(`INSERT INTO mk_form_listas (lista_id, formulario_clave, reglas) VALUES ($1::uuid, $2, $3::jsonb) ON CONFLICT (lista_id) DO UPDATE SET reglas = EXCLUDED.reglas, formulario_clave = EXCLUDED.formulario_clave`, [listaId, f.clave, JSON.stringify(n.reglas)]);
  return { ok: true, lista_id: listaId, ...(await volcar(sql, f, listaId, n.reglas)) };
}

// Vuelve a leer las respuestas de una lista vinculada y suma a quienes cumplen y no estaban.
export async function actualizarLista(sql, listaId) {
  await asegurarTablaFormListas(sql);
  if (!UUID.test(String(listaId || ''))) return { ok: false, error: 'Lista inválida' };
  const { rows } = await sql.query(`SELECT formulario_clave, reglas FROM mk_form_listas WHERE lista_id = $1::uuid`, [listaId]);
  if (!rows[0]) return { ok: false, error: 'Esa lista no está vinculada a un formulario' };
  const { f, error } = await formularioConRespuestas(sql, rows[0].formulario_clave);
  if (error) return { ok: false, error };
  return { ok: true, lista_id: listaId, ...(await volcar(sql, f, listaId, rows[0].reglas || {})) };
}

// La lista y sus contactos se conservan: solo se corta el vínculo (deja de actualizarse).
export async function desvincularLista(sql, listaId) {
  await asegurarTablaFormListas(sql);
  if (!UUID.test(String(listaId || ''))) return { ok: false, error: 'Lista inválida' };
  const { rows } = await sql.query(`DELETE FROM mk_form_listas WHERE lista_id = $1::uuid RETURNING lista_id`, [listaId]);
  return rows.length ? { ok: true } : { ok: false, error: 'Esa lista no está vinculada a un formulario' };
}

// Para la pantalla: formularios del ERP con cuántas respuestas traen correo y cuántos ya están en el Mailing, y las listas vinculadas.
export async function formulariosParaMailing(sql) {
  await asegurarTablaFormListas(sql);
  // Los armados en el ERP y los de las landings que crean tickets de venta (el de postventa no sirve para campañas).
  const claves = Object.entries(FORMULARIOS_LANDING).filter(([, v]) => v.tipo === 'lead').map(([k]) => k);
  const { rows: forms } = await sql.query(`SELECT id, clave, nombre, tipo, estado, campos FROM fm_formularios WHERE estado <> 'archivado' AND (tipo = 'erp' OR (tipo = 'tickets' AND clave = ANY($1::text[]))) ORDER BY (tipo = 'erp') DESC, nombre`, [claves]);
  const salida = [];
  for (const fila of forms) {
    const resuelto = await formularioConRespuestas(sql, fila.clave);
    if (resuelto.error) continue;
    const f = { ...fila, ...resuelto.f };
    const campos = f.campos || [];
    const idsEmail = campos.filter((c) => c.mapa === 'email' || c.tipo === 'email').map((c) => c.id);
    const rs = await respuestasDe(sql, f, {});
    const correos = new Set(); let conCorreo = 0;
    for (const r of rs) {
      const e = idsEmail.map((id) => normalizarEmail(valorDe(r, id))).find((v) => v && emailValido(v) && !CORREOS_PROPIOS.test(v));
      if (e) { conCorreo++; correos.add(e); }
    }
    const { rows: [m] } = await sql.query(`SELECT count(*)::int AS n FROM mk_contacts WHERE $1 = ANY(tags)`, ['formulario-' + f.clave]);
    salida.push({
      clave: f.clave, nombre: f.nombre, estado: f.estado, via: f.tipo === 'erp' ? 'erp' : 'landing', respuestas: rs.length, con_correo: conCorreo, correos_unicos: correos.size, ya_en_mailing: m.n, ultima_respuesta: rs[0] ? rs[0].creado_en : null,
      campos: campos.filter((c) => c.tipo !== 'archivo' && c.tipo !== 'info').map((c) => ({ id: c.id, etiqueta: c.etiqueta, tipo: c.tipo, opciones: c.opciones || [] })),
    });
  }
  const { rows: listas } = await sql.query(`SELECT fl.lista_id, fl.formulario_clave, fl.reglas, fl.creado_en, fl.ultima_sync, fl.ultimo_resultado, l.name AS lista, f.nombre AS formulario, f.tipo AS tipo_formulario, f.campos
      FROM mk_form_listas fl JOIN mk_lists l ON l.id = fl.lista_id LEFT JOIN fm_formularios f ON f.clave = fl.formulario_clave ORDER BY fl.creado_en DESC`);
  return {
    formularios: salida,
    listas: listas.map((x) => ({ lista_id: x.lista_id, lista: x.lista, formulario_clave: x.formulario_clave, formulario: x.formulario || x.formulario_clave, descripcion: describirReglas(x.reglas, x.tipo_formulario === 'tickets' ? CAMPOS_LANDING : (x.campos || [])), reglas: x.reglas, creado_en: x.creado_en, ultima_sync: x.ultima_sync, resultado: x.ultimo_resultado })),
  };
}
