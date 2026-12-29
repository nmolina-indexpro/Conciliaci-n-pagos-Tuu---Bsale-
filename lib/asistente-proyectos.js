// /lib/asistente-proyectos.js
// ═════════════════════════════════════════════════════════════════
// Proyectos del Asistente del ERP: carpetas para agrupar conversaciones. Son PRIVADOS de cada persona, igual que sus conversaciones.
// Borrar un proyecto no borra sus conversaciones: vuelven a la lista general.
// ═════════════════════════════════════════════════════════════════
import crypto from 'node:crypto';
import { unaVez } from './una-vez.js';

const MAX_PROYECTOS = 50;
const nombreLimpio = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
const id64 = (v) => String(v ?? '').slice(0, 64);

export async function asegurarTablasProyectos(sql) { return unaVez('asegurarTablasProyectosAsistente', async () => {
  await sql.query(`CREATE TABLE IF NOT EXISTS asistente_proyectos (
    id TEXT PRIMARY KEY, usuario TEXT NOT NULL, nombre TEXT NOT NULL, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), eliminado_en TIMESTAMPTZ)`);
  await sql.query('CREATE INDEX IF NOT EXISTS idx_asistente_proy_usuario ON asistente_proyectos (usuario)');
  await sql.query('ALTER TABLE asistente_conversaciones ADD COLUMN IF NOT EXISTS proyecto_id TEXT');
}); }

// Proyectos y conversaciones de la barra lateral: las 40 sueltas más recientes y, aparte, todas las que están dentro de un proyecto (hasta 300).
export async function listarHistorial(sql, usuario) {
  const { rows: proyectos } = await sql.query('SELECT id, nombre FROM asistente_proyectos WHERE usuario = $1 AND eliminado_en IS NULL ORDER BY lower(nombre)', [usuario]);
  const base = 'SELECT id, titulo, actualizado_en, proyecto_id FROM asistente_conversaciones WHERE usuario = $1 AND eliminada_en IS NULL';
  const { rows: sueltas } = await sql.query(`${base} AND proyecto_id IS NULL ORDER BY actualizado_en DESC LIMIT 40`, [usuario]);
  const { rows: agrupadas } = await sql.query(`${base} AND proyecto_id IS NOT NULL ORDER BY actualizado_en DESC LIMIT 300`, [usuario]);
  return { proyectos, conversaciones: [...sueltas, ...agrupadas] };
}

// El proyecto, solo si es de esta persona y sigue vigente.
export async function proyectoPropio(sql, usuario, id) {
  if (!id) return null;
  const { rows: [p] } = await sql.query('SELECT id, nombre FROM asistente_proyectos WHERE id = $1 AND usuario = $2 AND eliminado_en IS NULL', [id64(id), usuario]);
  return p || null;
}

export const ACCIONES_PROYECTO = ['proyecto-crear', 'proyecto-renombrar', 'proyecto-borrar', 'conversacion-mover'];

export async function accionProyecto(sql, usuario, accion, cuerpo = {}) {
  const nombre = nombreLimpio(cuerpo.nombre);
  if (accion === 'proyecto-crear') {
    if (!nombre) return { codigo: 400, error: 'Ponle un nombre al proyecto.' };
    const { rows: [{ n }] } = await sql.query('SELECT count(*)::int AS n FROM asistente_proyectos WHERE usuario = $1 AND eliminado_en IS NULL', [usuario]);
    if (n >= MAX_PROYECTOS) return { codigo: 409, error: `Puedes tener hasta ${MAX_PROYECTOS} proyectos.` };
    const id = crypto.randomUUID();
    await sql.query('INSERT INTO asistente_proyectos (id, usuario, nombre) VALUES ($1, $2, $3)', [id, usuario, nombre]);
    return { ok: true, proyecto: { id, nombre } };
  }
  if (accion === 'conversacion-mover') {
    const destino = cuerpo.proyecto_id ? await proyectoPropio(sql, usuario, cuerpo.proyecto_id) : null;
    if (cuerpo.proyecto_id && !destino) return { codigo: 404, error: 'No encontré ese proyecto.' };
    const { rows } = await sql.query('UPDATE asistente_conversaciones SET proyecto_id = $1 WHERE id = $2 AND usuario = $3 AND eliminada_en IS NULL RETURNING id', [destino?.id ?? null, id64(cuerpo.conversacion_id), usuario]);
    return rows.length ? { ok: true } : { codigo: 404, error: 'No encontré esa conversación.' };
  }
  const p = await proyectoPropio(sql, usuario, cuerpo.id);
  if (!p) return { codigo: 404, error: 'No encontré ese proyecto.' };
  if (accion === 'proyecto-renombrar') {
    if (!nombre) return { codigo: 400, error: 'Ponle un nombre al proyecto.' };
    await sql.query('UPDATE asistente_proyectos SET nombre = $1 WHERE id = $2', [nombre, p.id]);
    return { ok: true, proyecto: { id: p.id, nombre } };
  }
  await sql.query('UPDATE asistente_conversaciones SET proyecto_id = NULL WHERE proyecto_id = $1 AND usuario = $2', [p.id, usuario]);
  await sql.query('UPDATE asistente_proyectos SET eliminado_en = now() WHERE id = $1', [p.id]);
  return { ok: true };
}
