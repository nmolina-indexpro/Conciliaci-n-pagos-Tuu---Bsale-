// /lib/laboratorio-formulas.js
// Fórmulas del Laboratorio de inventario: borrador, publicación con versiones y archivo. Editar es solo de administradores (lo controla la API);
// quien tiene acceso al laboratorio ve las publicadas. La fórmula es texto de datos: se valida con el analizador de public/laboratorio-formulas.js y
// NUNCA se ejecuta como código ni como SQL.
import { unaVez } from './una-vez.js';
import FORM from '../public/laboratorio-formulas.js';

const MAX_FORMULAS = 100;

async function asegurar(sql) {
  return unaVez('asegurarTablasLabFormulas', async () => {
    await sql.query(`CREATE TABLE IF NOT EXISTS lab_formulas (
      id SERIAL PRIMARY KEY, codigo TEXT NOT NULL UNIQUE, borrador JSONB NOT NULL, publicada JSONB, version INTEGER NOT NULL DEFAULT 0,
      actualizada_por TEXT, actualizada_en TIMESTAMPTZ NOT NULL DEFAULT now(), publicada_por TEXT, publicada_en TIMESTAMPTZ, archivada BOOLEAN NOT NULL DEFAULT false);`);
    await sql.query(`CREATE TABLE IF NOT EXISTS lab_formulas_versiones (
      id SERIAL PRIMARY KEY, formula_id INTEGER NOT NULL REFERENCES lab_formulas(id), version INTEGER NOT NULL, definicion JSONB NOT NULL,
      publicada_por TEXT, publicada_en TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (formula_id, version));`);
  });
}

const activas = async (sql) => (await sql.query(
  'SELECT id, codigo, borrador, publicada, version, actualizada_por, actualizada_en, publicada_por, publicada_en FROM lab_formulas WHERE NOT archivada ORDER BY codigo')).rows;

const iguales = (a, b) => JSON.stringify(ordenado(a)) === JSON.stringify(ordenado(b)); // jsonb no conserva el orden de las claves
const ordenado = (v) => (Array.isArray(v) ? v.map(ordenado) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenado(v[k])])) : v);

// Editor: borrador y publicada de cada una. Los demás: solo lo publicado.
export async function listarFormulas(sql, { editor = false } = {}) {
  await asegurar(sql);
  const filas = await activas(sql);
  if (!editor) return filas.filter((f) => f.publicada).map((f) => ({ id: f.id, codigo: f.codigo, publicada: f.publicada, version: f.version, publicada_por: f.publicada_por, publicada_en: f.publicada_en }));
  return filas.map((f) => ({ ...f, conCambios: !!f.publicada && !iguales(f.borrador, f.publicada) }));
}

// Guarda el borrador (crea la fórmula si no trae id). El código no cambia después de creada: otras fórmulas, vistas y paneles lo usan.
export async function guardarFormula(sql, quien, { id, codigo, definicion } = {}) {
  await asegurar(sql);
  const filas = await activas(sql);
  const actual = id ? filas.find((f) => f.id === Number(id)) : null;
  if (id && !actual) return { error: 'La fórmula ya no existe' };
  const cod = actual ? actual.codigo : String(codigo || '').trim().toLowerCase();
  if (!actual) {
    if (filas.some((f) => f.codigo === cod)) return { error: `Ya existe una fórmula con el código «${cod}»` };
    if (filas.length >= MAX_FORMULAS) return { error: `Hay ${MAX_FORMULAS} fórmulas: archiva alguna` };
  }
  const otras = new Map(filas.filter((f) => f.codigo !== cod).map((f) => [f.codigo, f.borrador]));
  const v = FORM.validarDefinicion(definicion, { codigo: cod, formulas: otras });
  if (v.error) return { error: v.error };
  const json = JSON.stringify(v.definicion);
  const { rows: [f] } = actual
    ? await sql.query('UPDATE lab_formulas SET borrador = $1::jsonb, actualizada_por = $2, actualizada_en = now() WHERE id = $3 RETURNING id, codigo', [json, quien, actual.id])
    : await sql.query('INSERT INTO lab_formulas (codigo, borrador, actualizada_por) VALUES ($1, $2::jsonb, $3) RETURNING id, codigo', [cod, json, quien]);
  return { formula: f };
}

// Publica el borrador como una versión nueva. Lo que usa de otras fórmulas tiene que estar publicado.
export async function publicarFormula(sql, quien, id) {
  await asegurar(sql);
  const filas = await activas(sql);
  const f = filas.find((x) => x.id === Number(id));
  if (!f) return { error: 'La fórmula ya no existe' };
  if (f.publicada && iguales(f.borrador, f.publicada)) return { error: 'El borrador es igual a la versión publicada' };
  const publicadas = new Map(filas.filter((x) => x.publicada && x.id !== f.id).map((x) => [x.codigo, x.publicada]));
  const v = FORM.validarDefinicion(f.borrador, { codigo: f.codigo, formulas: publicadas });
  if (v.error) return { error: v.error + ' (lo que use de otras fórmulas debe estar publicado)' };
  // El tipo (número, texto o condición) no cambia al republicar si otra fórmula publicada la usa: la dejaría inválida.
  const rotas = [];
  const nuevas = new Map([...publicadas, [f.codigo, v.definicion]]);
  for (const [codigo, def] of publicadas) if (!FORM.compilar(def, { codigo, formulas: nuevas }).ok) rotas.push(codigo);
  if (rotas.length) return { error: `Con este cambio dejaría de funcionar: ${rotas.join(', ')}` };
  const version = f.version + 1, json = JSON.stringify(v.definicion);
  await sql.query('INSERT INTO lab_formulas_versiones (formula_id, version, definicion, publicada_por) VALUES ($1, $2, $3::jsonb, $4)', [f.id, version, json, quien]);
  await sql.query('UPDATE lab_formulas SET publicada = $1::jsonb, borrador = $1::jsonb, version = $2, publicada_por = $3, publicada_en = now() WHERE id = $4', [json, version, quien, f.id]);
  return { version };
}

export async function versionesFormula(sql, id) {
  await asegurar(sql);
  return (await sql.query('SELECT version, definicion, publicada_por, publicada_en FROM lab_formulas_versiones WHERE formula_id = $1 ORDER BY version DESC LIMIT 50', [Number(id) || 0])).rows;
}

// Copia una versión anterior al borrador. No la publica: hay que revisarla y publicar.
export async function restaurarVersion(sql, quien, id, version) {
  await asegurar(sql);
  const { rows: [v] } = await sql.query('SELECT definicion FROM lab_formulas_versiones WHERE formula_id = $1 AND version = $2', [Number(id) || 0, Number(version) || 0]);
  if (!v) return { error: 'No existe esa versión' };
  const { rows } = await sql.query('UPDATE lab_formulas SET borrador = $1::jsonb, actualizada_por = $2, actualizada_en = now() WHERE id = $3 AND NOT archivada RETURNING id', [JSON.stringify(v.definicion), quien, Number(id)]);
  return rows.length ? { restaurada: true } : { error: 'La fórmula ya no existe' };
}

// Archivar la saca de la pantalla (queda en la base con sus versiones) y libera el código.
export async function archivarFormula(sql, quien, id) {
  await asegurar(sql);
  const filas = await activas(sql);
  const f = filas.find((x) => x.id === Number(id));
  if (!f) return { error: 'La fórmula ya no existe' };
  const publicadas = new Map(filas.filter((x) => x.publicada).map((x) => [x.codigo, x.publicada]));
  const usada = filas.filter((x) => x.id !== f.id).filter((x) => [x.borrador, x.publicada].some((def) => {
    if (!def) return false;
    const r = FORM.compilar(def, { codigo: x.codigo, formulas: new Map([...publicadas, [f.codigo, f.publicada || f.borrador]]) });
    return r.ok && r.referencias.includes(f.codigo);
  }));
  if (usada.length) return { error: `La usan otras fórmulas: ${usada.map((x) => x.codigo).join(', ')}` };
  await sql.query("UPDATE lab_formulas SET archivada = true, codigo = codigo || '~' || id, actualizada_por = $1, actualizada_en = now() WHERE id = $2", [quien, f.id]);
  return { archivada: true };
}
