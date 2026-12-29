// /lib/laboratorio-paneles.js
// Paneles propios del Laboratorio de inventario (indicadores, tablas y gráficos). Cada persona crea y cambia los suyos; puede compartirlos para que
// otros los vean (y los dupliquen), sin poder editarlos. La configuración es JSON de datos: las condiciones son fórmulas que solo interpreta el navegador.
import { unaVez } from './una-vez.js';

const MAX_PANELES = 20, MAX_BLOQUES = 24, MAX_BYTES = 30000;

async function asegurar(sql) {
  return unaVez('asegurarTablaLabPaneles', () => sql.query(`CREATE TABLE IF NOT EXISTS lab_paneles (
    id SERIAL PRIMARY KEY, usuario TEXT NOT NULL, autor TEXT, nombre TEXT NOT NULL, config JSONB NOT NULL, compartido BOOLEAN NOT NULL DEFAULT false,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (usuario, nombre));`));
}

const clave = (usuario) => String(usuario || '').trim().toLowerCase();

// Los propios y los que otros compartieron (marcados propio: false).
export async function listarPaneles(sql, usuario) {
  await asegurar(sql);
  const { rows } = await sql.query('SELECT id, usuario, autor, nombre, config, compartido FROM lab_paneles WHERE usuario = $1 OR compartido ORDER BY nombre', [clave(usuario)]);
  return rows.map(({ usuario: dueno, ...p }) => ({ ...p, propio: dueno === clave(usuario) }));
}

export async function guardarPanel(sql, usuario, autor, { id, nombre, config, compartido } = {}) {
  await asegurar(sql);
  const yo = clave(usuario), n = String(nombre || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!yo) return { error: 'No se pudo identificar al usuario' };
  if (!n) return { error: 'Ponle un nombre al panel' };
  if (!config || typeof config !== 'object' || !Array.isArray(config.bloques)) return { error: 'El panel no es válido' };
  if (config.bloques.length > MAX_BLOQUES) return { error: `Máximo ${MAX_BLOQUES} bloques por panel` };
  const json = JSON.stringify(config);
  if (Buffer.byteLength(json, 'utf8') > MAX_BYTES) return { error: 'El panel es demasiado grande' };
  const { rows: mios } = await sql.query('SELECT id, nombre FROM lab_paneles WHERE usuario = $1', [yo]);
  if (mios.some((p) => p.nombre === n && p.id !== Number(id))) return { error: 'Ya tienes un panel con ese nombre' };
  if (id) {
    const { rows } = await sql.query('UPDATE lab_paneles SET nombre = $1, config = $2::jsonb, compartido = $3, autor = $4, actualizado_en = now() WHERE id = $5 AND usuario = $6 RETURNING id',
      [n, json, !!compartido, autor || null, Number(id) || 0, yo]);
    return rows.length ? { panel: rows[0] } : { error: 'Ese panel no es tuyo: duplícalo para cambiarlo' };
  }
  if (mios.length >= MAX_PANELES) return { error: `Ya tienes ${MAX_PANELES} paneles: borra alguno` };
  const { rows: [panel] } = await sql.query('INSERT INTO lab_paneles (usuario, autor, nombre, config, compartido) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id',
    [yo, autor || null, n, json, !!compartido]);
  return { panel };
}

export async function borrarPanel(sql, usuario, id) {
  await asegurar(sql);
  const { rows } = await sql.query('DELETE FROM lab_paneles WHERE id = $1 AND usuario = $2 RETURNING id', [Number(id) || 0, clave(usuario)]);
  return rows.length > 0;
}
