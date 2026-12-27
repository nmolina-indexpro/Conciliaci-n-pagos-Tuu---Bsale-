// /lib/notas.js
// Notas y pendientes PERSONALES del dueño (página public/notas.html, ?recurso=notas). Privadas: la página (lib/acceso-privado.js), esta API y el
// correo diario son solo para el dueño; ni los administradores entran. No se reparten por perfil ni están en Usuarios > Notificaciones (ahí un
// admin podría agregar suscriptores o ver el último correo enviado).

import { DUENOS_PROYECCION, esDuenoProyeccion } from './acceso-privado.js';
import { transcribirAudio } from './asistente.js';
import { esc, num, plural, fechaCorta, fechaLarga, hoyChile, tarjetas, seccion, tabla, chip, masEnElErp, armarCorreo } from './correo-base.js';

export const CATEGORIAS_BASE = ['Negocio y operación', 'IA y automatización', 'Contenido y marketing', 'Casa y oficina', 'Personal y seguros'];
export const PRIORIDADES = ['alta', 'normal', 'baja'];
export const ESTADOS = ['activa', 'hecha', 'papelera'];
export const DIAS_AVISO = 3; // el correo incluye lo atrasado, lo de hoy y lo que vence en los próximos 3 días
const MAX_ITEMS = 200, MAX_TEXTO = 20000, MAX_IMPORTAR = 300;

const texto = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

export function fechaValida(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

// Devuelve la nota limpia, o null si no tiene nada escrito.
export function normalizarNota(n) {
  const o = n && typeof n === 'object' ? n : {};
  const items = (Array.isArray(o.items) ? o.items : [])
    .map((i) => { const vence = fechaValida(i && i.vence); return { t: texto(i && i.t, 500), ok: Boolean(i && i.ok), ...(vence ? { vence } : {}) }; }).filter((i) => i.t).slice(0, MAX_ITEMS);
  const nota = {
    titulo: texto(o.titulo, 200),
    cuerpo: texto(o.cuerpo, MAX_TEXTO),
    items,
    categoria: texto(o.categoria, 40) || CATEGORIAS_BASE[0],
    prioridad: PRIORIDADES.includes(o.prioridad) ? o.prioridad : 'normal',
    vence: fechaValida(o.vence),
    fijada: Boolean(o.fijada),
  };
  return nota.titulo || nota.cuerpo || nota.items.length ? nota : null;
}

export async function asegurarTablasNotas(sql) {
  await sql`CREATE TABLE IF NOT EXISTS notas (
    id SERIAL PRIMARY KEY,
    titulo TEXT NOT NULL DEFAULT '',
    cuerpo TEXT NOT NULL DEFAULT '',
    items JSONB NOT NULL DEFAULT '[]',
    categoria TEXT NOT NULL DEFAULT 'Negocio',
    prioridad TEXT NOT NULL DEFAULT 'normal',
    vence DATE,
    fijada BOOLEAN NOT NULL DEFAULT false,
    estado TEXT NOT NULL DEFAULT 'activa',
    creada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    hecha_en TIMESTAMPTZ
  );`;
  await sql`CREATE TABLE IF NOT EXISTS notas_config (
    id INTEGER PRIMARY KEY,
    aviso_diario BOOLEAN NOT NULL DEFAULT true,
    aviso_titulos BOOLEAN NOT NULL DEFAULT false
  );`;
}

async function leerConfig(sql) {
  const { rows } = await sql`SELECT aviso_diario, aviso_titulos FROM notas_config WHERE id = 1;`;
  return { aviso: rows[0] ? rows[0].aviso_diario : true, titulos: rows[0] ? rows[0].aviso_titulos : false };
}

async function listar(sql) {
  const { rows } = await sql`SELECT id, titulo, cuerpo, items, categoria, prioridad, to_char(vence, 'YYYY-MM-DD') AS vence, fijada, estado, creada_en, actualizada_en, hecha_en
    FROM notas ORDER BY actualizada_en DESC LIMIT 2000;`;
  return rows;
}

async function insertar(sql, n) {
  const { rows } = await sql`INSERT INTO notas (titulo, cuerpo, items, categoria, prioridad, vence, fijada)
    VALUES (${n.titulo}, ${n.cuerpo}, ${JSON.stringify(n.items)}, ${n.categoria}, ${n.prioridad}, ${n.vence}, ${n.fijada}) RETURNING id;`;
  return rows[0].id;
}

// ── Correo diario de pendientes ──────────────────────────────────────
// Sin títulos (por defecto) el correo solo dice cuántos hay: el contenido de las notas no sale del ERP salvo que el dueño lo pida.
export function armarCorreoNotas({ notas, hoy, urlBase, titulos = false }) {
  const atrasadas = notas.filter((n) => n.vence < hoy), deHoy = notas.filter((n) => n.vence === hoy), proximas = notas.filter((n) => n.vence > hoy);
  let cuerpo = tarjetas([
    { etiqueta: 'Atrasados', cifra: num(atrasadas.length), sub: atrasadas.length ? 'ya pasó su fecha' : 'ninguno', tono: atrasadas.length ? 'rojo' : 'gris' },
    { etiqueta: 'Para hoy', cifra: num(deHoy.length), sub: fechaCorta(hoy), tono: deHoy.length ? 'naranja' : 'gris' },
    { etiqueta: 'Próximos días', cifra: num(proximas.length), sub: `en ${DIAS_AVISO} días o menos`, tono: 'azul' },
  ]);
  if (titulos) {
    const visibles = notas.slice(0, 30);
    cuerpo += seccion('Pendientes', 'Los más urgentes primero.', tabla(
      [{ titulo: 'Fecha', ancho: 70 }, { titulo: 'Pendiente' }, { titulo: 'Categoría', ancho: 100 }],
      visibles.map((n) => {
        const abiertos = (n.items || []).filter((i) => !i.ok).length;
        const porVencer = (n.items || []).filter((i) => !i.ok && i.vence && i.vence <= n.hasta);
        const nombre = n.titulo || String(n.cuerpo || (n.items || []).map((i) => i.t).join(', ')).split('\n')[0].slice(0, 80);
        return [
          chip(esc(fechaCorta(n.vence)), n.vence < hoy ? 'rojo' : n.vence === hoy ? 'naranja' : 'azul'),
          `${n.prioridad === 'alta' ? '<b>' + esc(nombre) + '</b> ' + chip('Alta', 'rojo') : esc(nombre)}${porVencer.length ? `<br><span style="font-size:12px;">${porVencer.slice(0, 10).map((i) => `• ${esc(i.t.slice(0, 120))} (${esc(fechaCorta(i.vence))})`).join('<br>')}</span>` : abiertos ? `<br><span style="color:#64748b;font-size:12px;">${abiertos} ${plural(abiertos, 'ítem', 'ítems')} sin marcar</span>` : ''}`,
          esc(n.categoria),
        ];
      }),
      { pie: notas.length > visibles.length ? masEnElErp(notas.length - visibles.length) : null },
    ));
  }
  const n = notas.length;
  return {
    asunto: `Tus pendientes: ${num(n)} ${plural(n, 'por revisar', 'por revisar')}${atrasadas.length ? ` (${num(atrasadas.length)} ${plural(atrasadas.length, 'atrasado', 'atrasados')})` : ''}`,
    html: armarCorreo({
      etiqueta: 'IndexStore · Personal',
      titulo: 'Tus pendientes de hoy',
      subtitulo: fechaLarga(hoy),
      cuerpo,
      boton: { url: `${urlBase}/notas.html`, texto: 'Abrir mis notas' },
      leyenda: titulos ? 'son tus notas con fecha, atrasadas o por vencer.' : 'por privacidad el correo no incluye el texto de las notas; puedes activarlo en la página.',
      pie: '<b style="color:#0b2a5b;">Aviso personal del ERP · IndexStore</b><br>Mensaje automático: no respondas. Se activa o apaga en la página Mis notas.',
    }),
  };
}

export async function enviarAvisoNotas(sql, { enviarCorreo, urlBase, hoy = hoyChile(), forzar = false }) {
  await asegurarTablasNotas(sql);
  const config = await leerConfig(sql);
  if (!config.aviso && !forzar) return { enviado: false, motivo: 'aviso apagado', pendientes: 0 };
  const limite = new Date(Date.parse(hoy + 'T00:00:00Z') + DIAS_AVISO * 86400000).toISOString().slice(0, 10);
  const { rows: activas } = await sql`SELECT titulo, cuerpo, items, categoria, prioridad, to_char(vence, 'YYYY-MM-DD') AS vence FROM notas WHERE estado = 'activa' ORDER BY id ASC;`;
  // La fecha de una nota es la más próxima entre la suya y las de sus ítems sin marcar.
  const rows = activas.map((n) => {
    const fechas = [n.vence, ...(n.items || []).filter((i) => !i.ok).map((i) => i.vence)].filter(Boolean).sort();
    return { ...n, vence: fechas[0] || null, hasta: limite };
  }).filter((n) => n.vence && n.vence <= limite)
    .sort((a, b) => a.vence.localeCompare(b.vence) || (b.prioridad === 'alta' ? 1 : 0) - (a.prioridad === 'alta' ? 1 : 0));
  if (!rows.length) return { enviado: false, motivo: 'no hay pendientes con fecha para avisar', pendientes: 0 };
  const { asunto, html } = armarCorreoNotas({ notas: rows, hoy, urlBase, titulos: config.titulos });
  let enviado = false;
  for (const para of DUENOS_PROYECCION) {
    const r = await enviarCorreo({ para, asunto, html });
    enviado = enviado || Boolean(r && r.enviado);
  }
  return { enviado, pendientes: rows.length, ...(enviado ? {} : { motivo: 'no se pudo enviar el correo' }) };
}

// ── API (?recurso=notas) ─────────────────────────────────────────────
export async function manejarNotas(req, res, sesion, { getSql, enviarCorreo, urlBase }) {
  if (!esDuenoProyeccion(sesion && sesion.email)) return res.status(403).json({ error: 'Esta página es privada' });
  try {
    const sql = await getSql();
    await asegurarTablasNotas(sql);
    if (req.method === 'GET') {
      const config = await leerConfig(sql);
      return res.status(200).json({ notas: await listar(sql), aviso: config.aviso, titulos: config.titulos, categorias: CATEGORIAS_BASE, hoy: hoyChile() });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};
    // Voz: respaldo cuando el navegador no devuelve texto (la misma transcripción del Asistente; el audio no se guarda).
    if (b.accion === 'transcribir') return await transcribirAudio(req, res, sql, 'notas');
    const id = Number.isInteger(Number(b.id)) && Number(b.id) > 0 ? Number(b.id) : null;

    if (b.accion === 'guardar') {
      const n = normalizarNota(b.nota);
      if (!n) return res.status(400).json({ error: 'La nota está vacía' });
      if (!id) return res.status(200).json({ ok: true, id: await insertar(sql, n) });
      const { rows } = await sql`UPDATE notas SET titulo = ${n.titulo}, cuerpo = ${n.cuerpo}, items = ${JSON.stringify(n.items)}, categoria = ${n.categoria},
        prioridad = ${n.prioridad}, vence = ${n.vence}, fijada = ${n.fijada}, actualizada_en = now() WHERE id = ${id} RETURNING id;`;
      if (!rows[0]) return res.status(404).json({ error: 'Nota no encontrada' });
      return res.status(200).json({ ok: true, id });
    }
    // Arrastrar un ítem a otra lista (o a otra posición de la misma). No cambia la fecha de actualización para que las tarjetas no salten de lugar.
    if (b.accion === 'mover') {
      const aId = Number(b.a) || 0, desde = Number(b.indice);
      const { rows } = await sql`SELECT id, items FROM notas WHERE estado = 'activa' AND (id = ${id || 0} OR id = ${aId});`;
      const origen = rows.find((r) => r.id === id), destino = rows.find((r) => r.id === aId);
      if (!origen || !destino) return res.status(404).json({ error: 'No se encontró la lista' });
      const items = [...(origen.items || [])];
      const k = items[desde] && items[desde].t === b.texto ? desde : items.findIndex((i) => i.t === b.texto);
      if (k < 0) return res.status(409).json({ error: 'Ese pendiente cambió; recarga la página' });
      const [item] = items.splice(k, 1);
      const pos = Number.isInteger(b.posicion) && b.posicion >= 0 ? b.posicion : null;
      if (id === aId) {
        items.splice(pos === null ? items.length : pos > k ? pos - 1 : pos, 0, item);
        await sql`UPDATE notas SET items = ${JSON.stringify(items)} WHERE id = ${id};`;
      } else {
        const otros = [...(destino.items || [])];
        if (otros.length >= MAX_ITEMS) return res.status(400).json({ error: 'Esa lista ya está llena' });
        otros.splice(pos === null ? otros.length : pos, 0, item);
        // Primero se agrega y después se quita: si algo falla a medias queda repetido, nunca perdido.
        await sql`UPDATE notas SET items = ${JSON.stringify(otros)} WHERE id = ${aId};`;
        await sql`UPDATE notas SET items = ${JSON.stringify(items)} WHERE id = ${id};`;
      }
      return res.status(200).json({ ok: true });
    }
    if (b.accion === 'estado') {
      if (!id || !ESTADOS.includes(b.estado)) return res.status(400).json({ error: 'Datos inválidos' });
      const { rows } = await sql`UPDATE notas SET estado = ${b.estado}, hecha_en = CASE WHEN ${b.estado} = 'hecha' THEN now() ELSE NULL END, actualizada_en = now() WHERE id = ${id} RETURNING id;`;
      if (!rows[0]) return res.status(404).json({ error: 'Nota no encontrada' });
      return res.status(200).json({ ok: true });
    }
    if (b.accion === 'eliminar') { // definitivo: solo desde la papelera
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const { rows } = await sql`DELETE FROM notas WHERE id = ${id} AND estado = 'papelera' RETURNING id;`;
      if (!rows[0]) return res.status(404).json({ error: 'La nota no está en la papelera' });
      return res.status(200).json({ ok: true });
    }
    if (b.accion === 'importar') {
      const lista = (Array.isArray(b.notas) ? b.notas : []).map(normalizarNota).filter(Boolean);
      if (!lista.length) return res.status(400).json({ error: 'No hay nada que importar' });
      if (lista.length > MAX_IMPORTAR) return res.status(400).json({ error: `Importa de a ${MAX_IMPORTAR} como máximo` });
      for (const n of lista) await insertar(sql, n);
      return res.status(200).json({ ok: true, importadas: lista.length });
    }
    if (b.accion === 'config') {
      const actual = await leerConfig(sql);
      const aviso = typeof b.aviso === 'boolean' ? b.aviso : actual.aviso;
      const titulos = typeof b.titulos === 'boolean' ? b.titulos : actual.titulos;
      await sql`INSERT INTO notas_config (id, aviso_diario, aviso_titulos) VALUES (1, ${aviso}, ${titulos})
        ON CONFLICT (id) DO UPDATE SET aviso_diario = EXCLUDED.aviso_diario, aviso_titulos = EXCLUDED.aviso_titulos;`;
      return res.status(200).json({ ok: true, aviso, titulos });
    }
    if (b.accion === 'probar-aviso') {
      return res.status(200).json({ ok: true, ...(await enviarAvisoNotas(sql, { enviarCorreo, urlBase, forzar: true })) });
    }
    return res.status(400).json({ error: 'Acción desconocida' });
  } catch (err) {
    console.error('[notas]', String((err && err.message) || err).slice(0, 200)); // sin el contenido de las notas
    return res.status(500).json({ error: 'No se pudo usar Mis notas' });
  }
}

// Cron diario (sin sesión, protegido por CRON_SECRET). La respuesta solo lleva cantidades, nunca el contenido.
export async function manejarNotasAvisoCron(req, res, { getSql, enviarCorreo, urlBase }) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || (req.headers.authorization || '') !== `Bearer ${secreto}`) return res.status(401).json({ error: 'No autorizado' });
  try {
    return res.status(200).json({ ok: true, ...(await enviarAvisoNotas(await getSql(), { enviarCorreo, urlBase })) });
  } catch (err) {
    console.error('[notas-aviso]', String((err && err.message) || err).slice(0, 200));
    return res.status(500).json({ error: 'No se pudo enviar el aviso de notas' });
  }
}
