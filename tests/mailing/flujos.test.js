import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, crearContacto, crearLista, crearCampana } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { flujosRecurso, normalizarDestino, ejecutarFlujosPendientes, destinatariosFlujo } from '../../lib/mailing/flujos.js';

process.env.MK_FROM_DOMAINS = '';

const BLOQUES_IA = [
  { tipo: 'titulo', texto: '¿Pudiste revisar lo que viste?' },
  { tipo: 'parrafo', texto: 'Te dejamos el enlace de nuevo para que lo termines con calma.' },
  { tipo: 'boton', texto: 'Escribir por WhatsApp', url: 'https://wa.me/56993155114' },
  { tipo: 'cierre' },
];
const generarFalso = async () => ({ asuntos: ['Sobre lo que viste', 'Un segundo vistazo'], preheader: 'Seguimos a tu lado', bloques: BLOQUES_IA, alertas: [], modelo: 'falso' });
const leerFalso = async () => ({ productos: [] });

// Campaña enviada con 4 personas: A clic en botón 1, B clic en botón 2, C abrió sin clic, D no abrió; E dada de baja y clic.
async function escenario(sql) {
  const html = '<html><body><a href="https://indexstore.cl/a?utm_source=mailing&utm_content=1-uno">Uno</a> <a href="https://indexstore.cl/b?utm_source=mailing&utm_content=2-dos">Dos</a></body></html>';
  const ids = {};
  for (const n of ['a', 'b', 'c', 'd', 'e']) ids[n] = await crearContacto(sql, `${n}@cliente.cl`, { estado: n === 'e' ? 'unsubscribed' : 'subscribed', nombre: n });
  const lista = await crearLista(sql, 'origen', Object.values(ids));
  const camp = await crearCampana(sql, { listas: [lista], html });
  await sql`UPDATE mk_campaigns SET status = 'sent', html_snapshot = ${html}, finished_at = now() - interval '4 days', total_delivered = 5 WHERE id = ${camp}`;
  const envio = async (k, { abrio = false, clic = null } = {}) => {
    const { rows: [s] } = await sql`INSERT INTO mk_sends (campaign_id, contact_id, email, status, sent_at, delivered_at, first_open_at, first_click_at)
      VALUES (${camp}, ${ids[k]}, ${k + '@cliente.cl'}, 'delivered', now() - interval '4 days', now() - interval '4 days',
              ${abrio ? new Date(Date.now() - 3.9 * 86400e3).toISOString() : null}, ${clic ? new Date(Date.now() - 3.8 * 86400e3).toISOString() : null}) RETURNING id`;
    if (clic) await sql`INSERT INTO mk_events (send_id, ses_message_id, payload, type, url, user_agent, occurred_at, event_key) VALUES (${s.id}, ${'m-' + k}, '{}'::jsonb, 'click', ${clic}, 'Mozilla/5.0 (iPhone)', ${new Date(Date.now() - 3.8 * 86400e3).toISOString()}, ${'k-' + k})`;
  };
  await envio('a', { abrio: true, clic: 'https://indexstore.cl/a?utm_source=mailing&utm_content=1-uno' });
  await envio('b', { abrio: true, clic: 'https://indexstore.cl/b?utm_source=mailing&utm_content=2-dos' });
  await envio('c', { abrio: true });
  await envio('d');
  await envio('e', { abrio: true, clic: 'https://indexstore.cl/a?utm_source=mailing&utm_content=1-uno' });
  return { ids, camp, lista };
}

test('normalizarDestino ignora utm, barra final y mayúsculas', () => {
  assert.equal(normalizarDestino('https://IndexStore.cl/a/?utm_source=x&utm_content=1-uno'), 'https://indexstore.cl/a');
  assert.equal(normalizarDestino('https://indexstore.cl/a'), 'https://indexstore.cl/a');
});

test('destinatarios: clic, clic en un botón, abrió sin clic y no abrió', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp } = await escenario(sql);
    const clic = await destinatariosFlujo(sql, { tipo: 'clic', campaign_id: camp, exclude_lists: [] });
    assert.deepEqual(clic.elegibles.map(r => r.email), ['a@cliente.cl', 'b@cliente.cl']); // e está dada de baja
    const boton = await destinatariosFlujo(sql, { tipo: 'clic', campaign_id: camp, enlace: 'https://indexstore.cl/b?utm_source=zz', exclude_lists: [] });
    assert.deepEqual(boton.elegibles.map(r => r.email), ['b@cliente.cl']);
    const abrio = await destinatariosFlujo(sql, { tipo: 'abrio_sin_clic', campaign_id: camp, exclude_lists: [] });
    assert.deepEqual(abrio.elegibles.map(r => r.email), ['c@cliente.cl']);
    const no = await destinatariosFlujo(sql, { tipo: 'no_abrio', campaign_id: camp, exclude_lists: [] });
    assert.deepEqual(no.elegibles.map(r => r.email), ['d@cliente.cl']);
  } finally { await cerrar(); }
});

test('las listas excluidas, las suprimidas y las internas quedan fuera', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp, ids } = await escenario(sql);
    const excl = await crearLista(sql, 'no molestar', [ids.a]);
    await sql`INSERT INTO mk_suppressions (email, reason) VALUES ('b@cliente.cl', 'manual')`;
    const r = await destinatariosFlujo(sql, { tipo: 'clic', campaign_id: camp, exclude_lists: [excl] });
    assert.equal(r.elegibles.length, 0);
    assert.equal(r.descartados.en_listas_excluidas, 1);
    assert.equal(r.descartados.no_suscritos, 2); // b suprimida + e dada de baja
  } finally { await cerrar(); }
});

test('enlaces de la campaña: personas por destino y botones sin clics', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp } = await escenario(sql);
    const r = await despachar('mk-flujos', { metodo: 'POST', body: { accion: 'enlaces', campaign_id: camp }, sql });
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.enlaces.map(e => [e.url, e.personas]), [['https://indexstore.cl/a', 1], ['https://indexstore.cl/b', 1]]); // la baja de e no cuenta
  } finally { await cerrar(); }
});

test('crear flujo, proponer con IA, ejecutar: lista + campaña en borrador (modo revisar)', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp } = await escenario(sql);
    await sql`UPDATE mk_campaigns SET from_email = 'tienda@indexstore.cl' WHERE id = ${camp}`;
    const g = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'Seguimiento clic', tipo: 'clic', campaign_id: camp, espera_dias: 2 } });
    assert.equal(g.status, 200, JSON.stringify(g.cuerpo));
    const id = g.cuerpo.id;
    const sinCorreo = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'ejecutar', id } });
    assert.equal(sinCorreo.status, 400);
    const p = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'proponer', id }, generar: generarFalso, leer: leerFalso });
    assert.equal(p.status, 200, JSON.stringify(p.cuerpo));
    assert.equal(p.cuerpo.subject, 'Sobre lo que viste');
    assert.match(p.cuerpo.html, /Escribir por WhatsApp/);
    const e = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'ejecutar', id }, ahora: Date.now() });
    assert.equal(e.status, 200, JSON.stringify(e.cuerpo));
    assert.equal(e.cuerpo.resultado.destinatarios, 2);
    const { rows: [c] } = await sql`SELECT status::text AS status, subject, audience FROM mk_campaigns WHERE id = ${e.cuerpo.resultado.campana_id}`;
    assert.equal(c.status, 'draft');
    assert.equal(c.subject, 'Sobre lo que viste');
    const { rows: m } = await sql`SELECT count(*)::int AS n FROM mk_list_members WHERE list_id = ${e.cuerpo.resultado.lista_id}`;
    assert.equal(m[0].n, 2);
    const otra = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'ejecutar', id } });
    assert.equal(otra.status, 409); // se ejecuta una sola vez
  } finally { await cerrar(); }
});

test('modo automático deja la campaña programada y el cron ejecuta solo los flujos que ya cumplieron la espera', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp } = await escenario(sql);
    await sql`UPDATE mk_campaigns SET from_email = 'tienda@indexstore.cl' WHERE id = ${camp}`;
    const crear = async (name, dias) => {
      const g = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name, tipo: 'abrio_sin_clic', campaign_id: camp, espera_dias: dias, modo: 'automatico' } });
      await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'proponer', id: g.cuerpo.id }, generar: generarFalso, leer: leerFalso });
      const a = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'activar', id: g.cuerpo.id } });
      assert.equal(a.status, 200, JSON.stringify(a.cuerpo));
      return g.cuerpo.id;
    };
    const listo = await crear('listo', 3);   // campaña terminó hace 4 días: ya toca
    const luego = await crear('luego', 10);  // faltan 6 días
    const r = await ejecutarFlujosPendientes(sql);
    assert.equal(r.ejecutados.length, 1);
    assert.equal(r.ejecutados[0].id, listo);
    const { rows: [f] } = await sql`SELECT estado FROM mk_flows WHERE id = ${luego}`;
    assert.equal(f.estado, 'activo');
    const { rows: [c] } = await sql`SELECT status::text AS status, scheduled_at FROM mk_campaigns WHERE id = ${r.ejecutados[0].campana_id}`;
    assert.equal(c.status, 'scheduled');
    assert.ok(new Date(c.scheduled_at).getTime() > Date.now());
  } finally { await cerrar(); }
});

test('tipo lista: usa una lista existente; sin destinatarios elegibles se marca ejecutado sin crear campaña', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const baja = await crearContacto(sql, 'x@cliente.cl', { estado: 'unsubscribed' });
    const lista = await crearLista(sql, 'solo bajas', [baja]);
    const { rows: [t] } = await sql`INSERT INTO mk_templates (name, subject, html) VALUES ('t', 's', '<p>x</p>') RETURNING id`;
    const g = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'A lista', tipo: 'lista', list_id: lista, subject: 'Hola' } });
    assert.equal(g.status, 200, JSON.stringify(g.cuerpo));
    await sql`UPDATE mk_flows SET template_id = ${t.id} WHERE id = ${g.cuerpo.id}`;
    const e = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'ejecutar', id: g.cuerpo.id } });
    assert.equal(e.status, 200);
    assert.equal(e.cuerpo.resultado.destinatarios, 0);
    const { rows: [n] } = await sql`SELECT count(*)::int AS n FROM mk_campaigns WHERE created_by = 'flow'`;
    assert.equal(n.n, 0);
  } finally { await cerrar(); }
});

test('validaciones: campaña sin enviar, tipo inválido, lista inexistente', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const borrador = await crearCampana(sql, { listas: [] });
    assert.equal((await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'x', tipo: 'clic', campaign_id: borrador } })).status, 400);
    assert.equal((await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'x', tipo: 'otro' } })).status, 400);
    assert.equal((await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'x', tipo: 'lista', list_id: crypto.randomUUID() } })).status, 400);
    assert.equal((await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: '', tipo: 'lista' } })).status, 400);
  } finally { await cerrar(); }
});

test('el detalle de un flujo con correo propuesto indica tiene_correo y trae la vista previa', async () => {
  const { sql, cerrar } = await crearBase();
  try {
    const { camp } = await escenario(sql);
    const g = await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'guardar', name: 'D', tipo: 'clic', campaign_id: camp } });
    assert.equal((await flujosRecurso(sql, { query: { id: g.cuerpo.id } })).cuerpo.flujo.tiene_correo, false);
    await flujosRecurso(sql, { metodo: 'POST', body: { accion: 'proponer', id: g.cuerpo.id }, generar: generarFalso, leer: leerFalso });
    const d = await flujosRecurso(sql, { query: { id: g.cuerpo.id } });
    assert.equal(d.cuerpo.flujo.tiene_correo, true);
    assert.match(d.cuerpo.html, /Escribir por WhatsApp/);
  } finally { await cerrar(); }
});
