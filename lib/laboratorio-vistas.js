// /lib/laboratorio-vistas.js
// Vistas guardadas del Laboratorio de inventario (columnas, filtros, orden, parámetros y proporción de los paneles). Cada persona ve y cambia solo las suyas.
// La configuración es JSON de datos: no se ejecuta nada de lo que viene en ella.
import { unaVez } from './una-vez.js';

const MAX_VISTAS = 30, MAX_BYTES = 20000;

async function asegurar(sql) {
  return unaVez('asegurarTablaLabVistas', () => sql.query(`CREATE TABLE IF NOT EXISTS lab_vistas (
    id SERIAL PRIMARY KEY, usuario TEXT NOT NULL, nombre TEXT NOT NULL, config JSONB NOT NULL, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (usuario, nombre));`));
}

const clave = (usuario) => String(usuario || '').trim().toLowerCase();

export async function listarVistas(sql, usuario) {
  await asegurar(sql);
  const { rows } = await sql.query('SELECT id, nombre, config FROM lab_vistas WHERE usuario = $1 ORDER BY nombre', [clave(usuario)]);
  return rows;
}

// Crea la vista o reemplaza la del mismo nombre. Devuelve { error } o { vista }.
export async function guardarVista(sql, usuario, { nombre, config } = {}) {
  await asegurar(sql);
  const n = String(nombre || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clave(usuario)) return { error: 'No se pudo identificar al usuario' };
  if (!n) return { error: 'Ponle un nombre a la vista' };
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { error: 'La vista no es válida' };
  const json = JSON.stringify(config);
  if (Buffer.byteLength(json, 'utf8') > MAX_BYTES) return { error: 'La vista es demasiado grande' };
  const { rows: [{ c }] } = await sql.query('SELECT count(*)::int AS c FROM lab_vistas WHERE usuario = $1 AND nombre <> $2', [clave(usuario), n]);
  if (c >= MAX_VISTAS) return { error: `Ya tienes ${MAX_VISTAS} vistas guardadas: borra alguna` };
  const { rows: [vista] } = await sql.query(
    `INSERT INTO lab_vistas (usuario, nombre, config) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (usuario, nombre) DO UPDATE SET config = EXCLUDED.config, actualizado_en = now() RETURNING id, nombre, config`, [clave(usuario), n, json]);
  return { vista };
}

export async function borrarVista(sql, usuario, id) {
  await asegurar(sql);
  const { rows } = await sql.query('DELETE FROM lab_vistas WHERE id = $1 AND usuario = $2 RETURNING id', [Number(id) || 0, clave(usuario)]);
  return rows.length > 0;
}
