// /lib/metas-ventas.js
// Metas de venta (Comercial > Metas de venta): período a consultar, metas y bono configurables, y quién gana el bono.
//  - Metas por vendedor y por mes: accesorios/vitrina (monto con IVA) y servicios (cantidad de limpiezas). Si se cumplen LAS DOS, hay un bono (monto líquido).
//  - Los valores se cambian en Usuarios > Metas de venta: unos "generales" (valen para todos los meses) y, si un mes es distinto, valores propios de ese mes
//    (cada campo puede quedar vacío y entonces usa el general). Sin nada configurado rigen los valores de siempre (ver *_DEFECTO).
// La lógica pura (período, metas, bono) no toca red ni base de datos; la base de datos es solo la tabla metas_venta_config.
import { unaVez } from './una-vez.js';

export const META_ACCESORIOS_DEFECTO = 200000; // venta con IVA por vendedor al mes
export const META_SERVICIOS_DEFECTO = 10;      // limpiezas por vendedor al mes
export const BONO_DEFECTO = 60000;             // bono líquido si se cumplen las dos metas
export const MAX_DIAS_PERIODO = 62;            // un período más largo hace demasiadas consultas a Bsale
export const CAMPOS_META = ['meta_accesorios', 'meta_servicios', 'bono'];
export const LIMITES_META = { meta_accesorios: [1000, 100000000], meta_servicios: [1, 1000], bono: [0, 100000000] };
export const ETIQUETA_META = { meta_accesorios: 'La meta de accesorios', meta_servicios: 'La meta de servicios', bono: 'El bono' };

// ---------------------------------------------------------------- fechas (todas en texto AAAA-MM-DD, sin zona horaria)
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
const esMesTxt = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
export const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const diasEntre = (desde, hasta) => Math.round((Date.parse(hasta + 'T12:00:00Z') - Date.parse(desde + 'T12:00:00Z')) / 86400000);
export const ultimoDiaDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); };
export function mesesEntre(desde, hasta) {
  const out = []; let [a, m] = desde.slice(0, 7).split('-').map(Number);
  const fin = hasta.slice(0, 7);
  for (;;) { const k = `${a}-${String(m).padStart(2, '0')}`; out.push(k); if (k >= fin) break; m++; if (m > 12) { m = 1; a++; } }
  return out;
}

// Período a mostrar. Entradas: { desde, hasta } (AAAA-MM-DD) o { mes } (AAAA-MM, como antes); sin nada, el mes actual hasta hoy. hoy: día de Chile.
//  - Nunca pasa de hoy (no hay ventas futuras) ni de MAX_DIAS_PERIODO días (se recorta el inicio y se avisa con recortado).
//  - esMesCompleto: empieza el día 1 y llega al fin del mes (o a hoy, si es el mes en curso): solo ahí se evalúa el bono, que es mensual.
export function resolverPeriodo({ desde, hasta, mes } = {}, hoy) {
  let d, h;
  if (esFecha(desde) && esFecha(hasta)) { d = desde; h = hasta; if (d > h) [d, h] = [h, d]; }
  else if (esMesTxt(mes) && mes <= hoy.slice(0, 7)) { d = mes + '-01'; h = ultimoDiaDelMes(mes); }
  else { d = hoy.slice(0, 8) + '01'; h = hoy; }
  if (h > hoy) h = hoy;
  if (d > h) d = h;
  let recortado = false;
  if (diasEntre(d, h) + 1 > MAX_DIAS_PERIODO) { d = sumarDias(h, -(MAX_DIAS_PERIODO - 1)); recortado = true; }
  const meses = mesesEntre(d, h);
  const unMes = meses.length === 1;
  const esMesCompleto = unMes && d.endsWith('-01') && (h === ultimoDiaDelMes(meses[0]) || h === hoy);
  return { desde: d, hasta: h, meses, unMes, esMesCompleto, recortado, dias: diasEntre(d, h) + 1 };
}

// ---------------------------------------------------------------- valores configurables
export function validarValorMeta(campo, valor) {
  const lim = LIMITES_META[campo];
  if (!lim) return { error: 'Campo no válido' };
  const n = Number(valor);
  if (valor === '' || valor === null || valor === undefined || !Number.isFinite(n) || !Number.isInteger(n)) return { error: `${ETIQUETA_META[campo]} debe ser un número entero` };
  if (n < lim[0] || n > lim[1]) return { error: `${ETIQUETA_META[campo]} debe estar entre ${lim[0].toLocaleString('es-CL')} y ${lim[1].toLocaleString('es-CL')}` };
  return { valor: n };
}

export async function asegurarTablaMetasVenta(sql) { return unaVez('asegurarTablaMetasVenta', () => _asegurarTablaMetasVenta(sql)); }
async function _asegurarTablaMetasVenta(sql) {
  await sql.query(`CREATE TABLE IF NOT EXISTS metas_venta_config (
    mes TEXT PRIMARY KEY, meta_accesorios INTEGER, meta_servicios INTEGER, bono INTEGER, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
}

// mes: 'general' (vale para todos los meses) o AAAA-MM. Devuelve { general: {campos|null}, meses: { 'AAAA-MM': {campos|null} } }.
export async function leerConfigsMeta(sql) {
  await asegurarTablaMetasVenta(sql);
  const { rows } = await sql.query('SELECT mes, meta_accesorios, meta_servicios, bono, actualizado_por, actualizado_en FROM metas_venta_config ORDER BY mes');
  const out = { general: { meta_accesorios: null, meta_servicios: null, bono: null }, meses: {}, filas: rows };
  for (const r of rows) {
    const v = { meta_accesorios: r.meta_accesorios, meta_servicios: r.meta_servicios, bono: r.bono, actualizado_por: r.actualizado_por, actualizado_en: r.actualizado_en };
    if (r.mes === 'general') out.general = v; else if (esMesTxt(r.mes)) out.meses[r.mes] = v;
  }
  return out;
}

// Valores que rigen un mes: el propio del mes si lo tiene, si no el general, si no el de siempre. origen dice de dónde salió cada uno.
export function configDeMes(configs, mes) {
  const c = configs || { general: {}, meses: {} };
  const defecto = { meta_accesorios: META_ACCESORIOS_DEFECTO, meta_servicios: META_SERVICIOS_DEFECTO, bono: BONO_DEFECTO };
  const out = { origen: {} };
  for (const campo of CAMPOS_META) {
    const delMes = c.meses && c.meses[mes] ? c.meses[mes][campo] : null, general = c.general ? c.general[campo] : null;
    if (delMes != null) { out[campo] = delMes; out.origen[campo] = 'mes'; }
    else if (general != null) { out[campo] = general; out.origen[campo] = 'general'; }
    else { out[campo] = defecto[campo]; out.origen[campo] = 'sistema'; }
  }
  return out;
}

// Metas de un período: si toca varios meses, cada mes aporta su meta (se suman). El bono solo existe cuando el período es un mes.
export function configDePeriodo(configs, periodo) {
  const porMes = periodo.meses.map((m) => configDeMes(configs, m));
  return {
    meta_accesorios: porMes.reduce((s, c) => s + c.meta_accesorios, 0),
    meta_servicios: porMes.reduce((s, c) => s + c.meta_servicios, 0),
    bono: periodo.unMes ? porMes[0].bono : null,
    origen: periodo.unMes ? porMes[0].origen : null,
    meses: periodo.meses.length,
  };
}

// Guarda valores de 'general' o de un mes. Cada campo: número = lo fija; null o '' = lo quita (vuelve a regir el general / el de siempre); no venir = no se toca.
export async function guardarConfigMeta(sql, { mes, usuario, ...campos }) {
  if (mes !== 'general' && !esMesTxt(mes)) return { error: 'El mes no es válido', status: 400 };
  await asegurarTablaMetasVenta(sql);
  const nuevos = {};
  for (const campo of CAMPOS_META) {
    if (campos[campo] === undefined) continue;
    if (campos[campo] === null || campos[campo] === '') { nuevos[campo] = null; continue; }
    const v = validarValorMeta(campo, campos[campo]);
    if (v.error) return { error: v.error, status: 400 };
    nuevos[campo] = v.valor;
  }
  if (!Object.keys(nuevos).length) return { error: 'No hay nada que guardar', status: 400 };
  const sets = Object.keys(nuevos).map((c, i) => `${c} = $${i + 3}`);
  await sql.query(
    `INSERT INTO metas_venta_config (mes, actualizado_por) VALUES ($1, $2) ON CONFLICT (mes) DO NOTHING`, [mes, usuario || null]);
  await sql.query(`UPDATE metas_venta_config SET ${sets.join(', ')}, actualizado_por = $2, actualizado_en = now() WHERE mes = $1`, [mes, usuario || null, ...Object.values(nuevos)]);
  // un mes sin ningún valor propio no tiene sentido: se borra la fila (el general no se borra nunca)
  if (mes !== 'general') await sql.query('DELETE FROM metas_venta_config WHERE mes = $1 AND meta_accesorios IS NULL AND meta_servicios IS NULL AND bono IS NULL', [mes]);
  return { ok: true };
}
export async function quitarConfigMes(sql, mes) {
  if (!esMesTxt(mes)) return { error: 'El mes no es válido', status: 400 };
  await asegurarTablaMetasVenta(sql);
  await sql.query('DELETE FROM metas_venta_config WHERE mes = $1', [mes]);
  return { ok: true };
}

// ---------------------------------------------------------------- bono
// filas: [{ vendedorId, nombre, accesorios (monto con IVA), limpiezas (cantidad) }]. Gana el bono quien cumple las DOS metas.
export function evaluarBono(filas, { metaAcc, metaServ, bono }) {
  return (filas || []).map((f) => {
    const accesorios = Math.round(Number(f.accesorios) || 0), limpiezas = Number(f.limpiezas) || 0;
    const cumpleAcc = accesorios >= metaAcc, cumpleServ = limpiezas >= metaServ;
    return {
      vendedorId: f.vendedorId, nombre: f.nombre, accesorios, limpiezas,
      pctAccesorios: metaAcc > 0 ? Math.min(100, Math.round(accesorios / metaAcc * 100)) : 100,
      pctServicios: metaServ > 0 ? Math.min(100, Math.round(limpiezas / metaServ * 100)) : 100,
      faltaAccesorios: Math.max(0, metaAcc - accesorios), faltaServicios: Math.max(0, metaServ - limpiezas),
      cumpleAccesorios: cumpleAcc, cumpleServicios: cumpleServ, gana: cumpleAcc && cumpleServ, bono: cumpleAcc && cumpleServ ? bono : 0,
    };
  }).sort((a, b) => Number(b.gana) - Number(a.gana) || (b.pctAccesorios + b.pctServicios) - (a.pctAccesorios + a.pctServicios) || a.nombre.localeCompare(b.nombre));
}
