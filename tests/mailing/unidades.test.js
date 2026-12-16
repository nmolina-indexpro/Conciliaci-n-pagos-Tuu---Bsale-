// Pruebas de las piezas puras del módulo de Mailing: correos, CSV, plantillas, eventos de SES, audiencia y reglas del envío por SES.
// Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarEmail, emailValido, excluirSuprimidos } from '../../lib/mailing/email.js';
import { parsearCsv, leerFilasCsv } from '../../lib/mailing/csv.js';
import { prepararImportacion, categoriaSupresion } from '../../lib/mailing/importar.js';
import { personalizar, congelarHtml, htmlATexto, agregarUtm } from '../../lib/mailing/plantilla.js';
import { estadisticaBotones } from '../../lib/mailing/admin.js';
import { encolarLotes, diagnosticarCola, limpiarToken } from '../../lib/mailing/firma-qstash.js';
import { normalizarEventoSes, motivoDePausa } from '../../lib/mailing/eventos-ses.js';
import { validarAudiencia, planDeLotes } from '../../lib/mailing/lanzar.js';
import { armarSolicitud, remitente, clasificarRespuesta, asuntoCodificado } from '../../lib/mailing/ses.js';

test('correos: normaliza y valida', () => {
  assert.equal(normalizarEmail('  Juan <JUAN@Correo.CL> '), 'juan@correo.cl');
  assert.equal(normalizarEmail('"ana@x.cl";'), 'ana@x.cl');
  for (const bueno of ['a@b.cl', 'nombre.apellido+tag@empresa.com.cl']) assert.equal(emailValido(bueno), true, bueno);
  for (const malo of ['', 'sin-arroba', 'a@b', 'a@@b.cl', '.a@b.cl', 'a..b@c.cl', 'a b@c.cl', 'a@-b.cl', 'x'.repeat(70) + '@b.cl']) assert.equal(emailValido(malo), false, malo);
});

test('excluirSuprimidos separa sin importar mayúsculas', () => {
  const { enviables, excluidos } = excluirSuprimidos([{ email: 'A@x.cl' }, { email: 'b@x.cl' }], new Set(['a@x.cl']));
  assert.deepEqual(enviables.map(d => d.email), ['b@x.cl']);
  assert.deepEqual(excluidos.map(d => d.email), ['A@x.cl']);
});

test('CSV: comillas, saltos de línea dentro de campos, BOM, ; y tabulaciones', () => {
  assert.deepEqual(parsearCsv('﻿a,b\r\n"x, y","línea1\nlínea2"\r\n'), [['a', 'b'], ['x, y', 'línea1\nlínea2']]);
  assert.deepEqual(parsearCsv('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parsearCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parsearCsv('a,"di ""hola"""\n'), [['a', 'di "hola"']]);
  assert.deepEqual(parsearCsv(''), []);
});

test('CSV: reconoce columnas de Zoho en inglés y español y exige la del correo', () => {
  const r = leerFilasCsv('Contact Email,First Name,Last Name,Empresa,Ciudad\na@x.cl,Ana,Soto,ACME,Santiago');
  assert.equal(r.filas[0].email, 'a@x.cl');
  assert.equal(r.filas[0].company_name, 'ACME');
  assert.deepEqual(r.filas[0].extra, { ciudad: 'Santiago' }, 'las columnas conocidas se guardan con un nombre estable en attributes');
  assert.match(leerFilasCsv('Nombre,Teléfono\nAna,123').error, /columna del correo/);
  assert.match(leerFilasCsv('').error, /vacío/);
});

test('CSV: una comilla suelta dentro de un campo no junta filas (caso real del export de Zoho: 25.193 filas se leían como 7.664)', () => {
  const csv = ['Email,Nombre,Nota', 'a@x.cl,Ana,Pantalla 15" HD', 'b@x.cl,"Luis ""el jefe""",ok', 'c@x.cl,Eva,5" y 7"', 'd@x.cl,"Dirección, con coma",fin', 'e@x.cl,Zoe,"nota\nen dos líneas"', 'f@x.cl,Max,"sin cerrar', 'g@x.cl,Ian,fin'].join('\n');
  const f = parsearCsv(csv);
  assert.equal(f.length, 8, 'una fila por línea, salvo el campo entre comillas con salto de línea');
  assert.deepEqual(f.map(x => x[0]), ['Email', 'a@x.cl', 'b@x.cl', 'c@x.cl', 'd@x.cl', 'e@x.cl', 'f@x.cl', 'g@x.cl']);
  assert.equal(f[1][2], 'Pantalla 15" HD');
  assert.equal(f[2][1], 'Luis "el jefe"');
  assert.equal(f[3][2], '5" y 7"');
  assert.equal(f[4][1], 'Dirección, con coma');
  assert.equal(f[5][2], 'nota\nen dos líneas');
  assert.equal(f[6][2], '"sin cerrar', 'una comilla de apertura sin cierre es texto y no se traga el resto del archivo');
  assert.equal(f[7][0], 'g@x.cl');
  // Un archivo grande con una sola comilla suelta al comienzo conserva todas sus filas.
  const grande = ['Email,Nota', 'x@x.cl,5" mal', ...Array.from({ length: 3000 }, (_, i) => `u${i}@x.cl,"con ""comillas"" ${i}"`)].join('\n');
  assert.equal(parsearCsv(grande).length, 3002);
  // Campo entre comillas vacío y cierre seguido de fin de archivo.
  assert.deepEqual(parsearCsv('a,b\n"",x'), [['a', 'b'], ['', 'x']]);
  assert.deepEqual(parsearCsv('a,b\n"",""'), [['a', 'b']], 'una fila totalmente vacía se descarta');
  assert.deepEqual(parsearCsv('a,b\n1,"2"'), [['a', 'b'], ['1', '2']]);
});

test('CSV de Zoho: RUT, Región, Comuna, teléfono y fecha de alta quedan en atributos con nombre estable; «Rut Empresa» es el RUT de la empresa', () => {
  const csv = 'Contact Email,First Name,Phone,Added Time,RUT,Rut Empresa,Giro,Región,Comuna,Contact Score,Industry (Zoho CRM),Opt_in\na@x.cl,Ana,+56911111111,"Aug 11, 2026 12:37 PM",11111111-1,76123456-7,Comercio,Región Metropolitana de Santiago,Providencia,20,--,false';
  const p = prepararImportacion(csv, { tipo: 'contactos' });
  assert.equal(p.contactos.length, 1);
  const c = p.contactos[0];
  assert.equal(c.company_rut, '76123456-7');
  assert.equal(c.consent_at, '2026-08-11T15:37:00.000Z'.replace('15:37', new Date('Aug 11, 2026 12:37 PM').toISOString().slice(11, 16)));
  assert.deepEqual(c.attributes, { telefono: '+56911111111', rut: '11111111-1', giro: 'Comercio', region: 'Región Metropolitana de Santiago', comuna: 'Providencia', puntuacion_zoho: '0'.replace('0', '20'), Opt_in: 'false' });
});

test('importación (pura): deduplica por correo normalizado, junta datos del duplicado y separa inválidos', () => {
  const p = prepararImportacion('Email,Nombre,Etiquetas\nAna@X.cl,,vip\nana@x.cl,Ana,"vip; vip, otra"\nroto,Luis,\n', { tipo: 'contactos' });
  assert.equal(p.contactos.length, 1);
  assert.equal(p.contactos[0].first_name, 'Ana', 'completa el dato vacío con el de la fila repetida');
  assert.deepEqual(p.contactos[0].tags, ['vip']);
  assert.equal(p.duplicados, 1);
  assert.equal(p.invalidos.length, 1);
  assert.equal(p.contactos[0].consent_source, 'zoho_import');
});

test('importación (pura): tope de filas por llamada', () => {
  const filas = ['Email', ...Array.from({ length: 20001 }, (_, i) => `u${i}@x.cl`)].join('\n');
  assert.match(prepararImportacion(filas).error, /Demasiadas filas/);
});

test('categorías de supresión de Zoho', () => {
  for (const [t, c] of [['Unsubscribed', 'unsubscribe'], ['Baja', 'unsubscribe'], ['Hard Bounce', 'hard_bounce'], ['rebotado', 'hard_bounce'], ['Spam complaint', 'complaint'], ['queja', 'complaint'], ['??', null], ['', null]]) {
    assert.equal(categoriaSupresion(t), c, t);
  }
});

test('plantilla: escapa HTML, valor por defecto y nunca deja {{...}} sin resolver', () => {
  const vars = { first_name: '<b>Ana & "Co"</b>', last_name: '', unsubscribe_url: 'https://erp/u/a.b?x=1&y=2' };
  assert.equal(personalizar('Hola {{first_name}}', vars), 'Hola &lt;b&gt;Ana &amp; &quot;Co&quot;&lt;/b&gt;');
  assert.equal(personalizar('Hola {{ last_name | cliente }}!', vars), 'Hola cliente!');
  assert.equal(personalizar('{{desconocida}}-{{company_name}}-', vars), '--');
  assert.equal(personalizar('<a href="{{unsubscribe_url}}">', vars), '<a href="https://erp/u/a.b?x=1&y=2">', 'las URL no se escapan');
  assert.equal(personalizar('Asunto {{first_name}}', { first_name: 'A & B' }, { html: false }), 'Asunto A & B', 'el asunto no es HTML');
});

test('plantilla: preheader oculto y pie de baja obligatorio (Ley 19.496) si falta el enlace', () => {
  const sin = congelarHtml({ html: '<html><body><p>Hola</p></body></html>', preheader: 'Oferta <hoy>', fromName: 'IndexStore', fromEmail: 'o@news.indexstore.cl' });
  assert.match(sin, /<body[^>]*><div style="display:none[^>]*>Oferta &lt;hoy&gt;<\/div>/);
  assert.match(sin, /correo publicitario enviado por IndexStore \(o@news\.indexstore\.cl\)/);
  assert.match(sin, /href="\{\{unsubscribe_url\}\}"/);
  assert.ok(sin.indexOf('date de baja') < sin.indexOf('</body>'));
  const con = congelarHtml({ html: '<p>Chao <a href="{{unsubscribe_url}}">baja</a></p>', fromName: 'X', fromEmail: 'x@y.cl' });
  assert.equal((con.match(/unsubscribe_url/g) || []).length, 1, 'no se duplica el enlace si la plantilla ya lo trae');
});

test('plantilla: no repite el preheader si el HTML ya lo trae oculto (diseñador de bloques)', () => {
  const yaTiene = '<html><body><div style="display:none">¿Tu notebook tiene fallas? Lo reparamos</div><p>Hola</p><a href="{{unsubscribe_url}}">baja</a></body></html>';
  const h = congelarHtml({ html: yaTiene, preheader: '¿Tu notebook tiene fallas? Lo reparamos', fromName: 'X', fromEmail: 'x@y.cl' });
  assert.equal((h.match(/Lo reparamos/g) || []).length, 1);
  assert.equal((congelarHtml({ html: '<html><body><p>Hola</p></body></html>', preheader: 'Lo reparamos', fromName: 'X', fromEmail: 'x@y.cl' }).match(/Lo reparamos/g) || []).length, 1, 'sin preheader previo sí lo agrega');
});

test('UTM: cada botón sale con source/medium/campaign/content y no se tocan baja, mailto ni variables', () => {
  const html = '<body>' +
    '<a href="https://wa.me/56993155114?utm_source=ERP&amp;utm_medium=erp-mailing" style="x"><b>WhatsApp Principal</b></a>' +
    '<a href="https://www.indexstore.cl/collections/cargadores?marca=dell">Ir a la web 🛒</a>' +
    '<a href="https://www.indexstore.cl/">Ir a la web 🛒</a>' +
    '<a href="https://x.cl/?utm_campaign=manual&utm_source=google">Mantiene lo escrito</a>' +
    '<a href="mailto:tienda@indexstore.cl">Correo</a><a href="tel:+56993155114">Llamar</a><a href="#arriba">Subir</a>' +
    '<a href="https://x.cl/?e={{email}}">Con variable</a><a href="{{unsubscribe_url}}">Baja</a>' +
    '<a href="https://y.cl/p"><img src="i.png" alt="Banner Dell"></a></body>';
  const h = congelarHtml({ html, fromName: 'X', fromEmail: 'x@y.cl', campana: 'Aviso Horario Feriado – Julio 2026' });
  const hrefs = [...h.matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
  const q = i => new URL(hrefs[i]).searchParams;
  assert.equal(q(0).get('utm_source'), 'mailing', 'la marca antigua ERP / erp-mailing se reemplaza');
  assert.equal(q(0).get('utm_medium'), 'email');
  assert.equal(q(0).get('utm_campaign'), 'aviso-horario-feriado-julio-2026');
  assert.equal(q(0).get('utm_content'), '1-whatsapp-principal');
  assert.equal(q(1).get('marca'), 'dell', 'conserva los parámetros que ya tenía');
  assert.equal(q(1).get('utm_content'), '2-ir-a-la-web', 'el emoji no entra al nombre');
  assert.equal(q(2).get('utm_content'), '3-ir-a-la-web', 'mismo texto, otro orden: no se mezclan');
  assert.equal(q(3).get('utm_source'), 'google', 'una UTM escrita a mano se respeta');
  assert.equal(q(3).get('utm_campaign'), 'manual');
  assert.equal(q(3).get('utm_medium'), 'email');
  assert.equal(hrefs[4], 'mailto:tienda@indexstore.cl');
  assert.equal(hrefs[5], 'tel:+56993155114');
  assert.equal(hrefs[6], '#arriba');
  assert.equal(hrefs[7], 'https://x.cl/?e={{email}}');
  assert.equal(hrefs[8], '{{unsubscribe_url}}');
  assert.equal(q(9).get('utm_content'), '5-banner-dell', 'un enlace de imagen usa el alt');
  assert.equal(agregarUtm(h, { campana: 'otra' }), h, 'repetirlo no cambia nada (idempotente)');
});

test('estadística por botón: lista todos (también con 0 clics), con UTM o sin ella (campañas antiguas)', () => {
  const nuevo = congelarHtml({ html: '<a href="https://wa.me/569">WhatsApp</a><a href="https://x.cl/web">Ir a la web</a>', fromName: 'X', fromEmail: 'x@y.cl', campana: 'Prueba' });
  const urlWa = [...nuevo.matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'))[0];
  const r = estadisticaBotones(nuevo, [{ url: urlWa, clics: 5, personas: 4 }], 200);
  assert.deepEqual(r.map(b => [b.boton, b.clics, b.personas, b.ctr]), [['1-whatsapp', 5, 4, 2], ['2-ir-a-la-web', 0, 0, 0]], 'el botón sin clics aparece con 0');
  // campaña enviada antes de las UTM: el HTML guardado no las trae y los clics llegan con la URL original
  const viejo = '<a href="https://wa.me/569">WhatsApp</a><a href="https://x.cl/web">Ir a la web</a>';
  const r2 = estadisticaBotones(viejo, [{ url: 'https://x.cl/web', clics: 3, personas: 3 }], 100);
  assert.deepEqual(r2.map(b => [b.boton, b.clics, b.ctr]), [['1-whatsapp', 0, 0], ['2-ir-a-la-web', 3, 3]]);
  assert.deepEqual(estadisticaBotones(null, [], 0), []);
});

test('QStash: limpia el token pegado, usa el endpoint regional y explica el 401', async () => {
  const llamadas = [];
  const ok = async (url, init) => { llamadas.push({ url, auth: init.headers.Authorization }); return { ok: true, text: async () => '' }; };
  await encolarLotes([{ destino: 'https://e.cl/w', cuerpo: { a: 1 } }], { token: '  "Bearer tok123"\n', base: ' https://qstash-us-east-1.upstash.io/ ', fetchFn: ok });
  assert.deepEqual(llamadas, [{ url: 'https://qstash-us-east-1.upstash.io/v2/batch', auth: 'Bearer tok123' }]);
  const malo = async () => ({ ok: false, status: 401, text: async () => '{"error":"unable to authenticate: invalid token"}' });
  await assert.rejects(encolarLotes([{ destino: 'https://e.cl/w', cuerpo: {} }], { token: 't', base: 'https://qstash.upstash.io', fetchFn: malo }), /401.*QSTASH_URL/s);
  await assert.rejects(encolarLotes([{ destino: 'https://e.cl/w', cuerpo: {} }], { token: 't', base: 'https://qstash-eu-central-1.upstash.io', fetchFn: malo }), /misma región/);
  await assert.rejects(encolarLotes([{ destino: 'x', cuerpo: {} }], { token: '', fetchFn: ok }), /QSTASH_TOKEN no está configurada/);
});

test('QStash: si al copiar el token se perdió el «=» final, el servidor lo repone', async () => {
  const completo = Buffer.from(JSON.stringify({ UserID: 'u-1', Password: 'clave-larga' })).toString('base64'); // termina en «=»
  assert.ok(completo.endsWith('=') && completo.length % 4 === 0);
  const sinIgual = completo.replace(/=+$/, '');
  assert.equal(limpiarToken(sinIgual), completo);
  assert.equal(limpiarToken(completo), completo, 'uno completo no se toca');
  assert.equal(limpiarToken(` "${sinIgual}"\n`), completo);
  const auth = [];
  await encolarLotes([{ destino: 'https://e.cl/w', cuerpo: {} }], { token: sinIgual, base: 'https://qstash-us-east-1.upstash.io', fetchFn: async (u, init) => { auth.push(init.headers.Authorization); return { ok: true, text: async () => '' }; } });
  assert.deepEqual(auth, ['Bearer ' + completo]);
  const d = await diagnosticarCola({ env: { QSTASH_TOKEN: sinIgual, QSTASH_URL: 'https://qstash-us-east-1.upstash.io' }, fetchFn: async (u, init) => ({ ok: init.headers.Authorization === 'Bearer ' + completo, status: init.headers.Authorization === 'Bearer ' + completo ? 200 : 401 }) });
  assert.equal(d.ok, true); assert.match(d.token_forma, /falta el «=»/);
});

test('QStash: el diagnóstico dice qué está mal sin revelar el token', async () => {
  const tokenOk = Buffer.from(JSON.stringify({ UserID: 'u', Password: 'p' })).toString('base64');
  const env = { QSTASH_TOKEN: tokenOk, QSTASH_URL: 'https://qstash-us-east-1.upstash.io', QSTASH_CURRENT_SIGNING_KEY: 'sig_a', QSTASH_NEXT_SIGNING_KEY: 'sig_b' };
  const bueno = await diagnosticarCola({ env, fetchFn: async () => ({ ok: true, status: 200 }) });
  assert.equal(bueno.ok, true); assert.equal(bueno.endpoint_regional, true); assert.match(bueno.token_forma, /formato esperado/);
  assert.ok(!JSON.stringify(bueno).includes(tokenOk), 'no devuelve el token');
  assert.equal(bueno.token_final, tokenOk.slice(-6), 'solo los últimos 6 caracteres, para comparar con Upstash');
  const firma = await diagnosticarCola({ env: { ...env, QSTASH_TOKEN: 'sig_abc' }, fetchFn: async () => ({ ok: false, status: 401 }) });
  assert.equal(firma.ok, false); assert.match(firma.token_forma, /CLAVE DE FIRMA/); assert.match(firma.mensaje, /401/);
  const repetida = await diagnosticarCola({ env: { ...env, QSTASH_CURRENT_SIGNING_KEY: tokenOk }, fetchFn: async () => ({ ok: true, status: 200 }) });
  assert.equal(repetida.claves_firma.iguales_al_token, true);
  assert.equal((await diagnosticarCola({ env: {}, fetchFn: async () => { throw new Error('no debe llamar'); } })).ok, false);
  // 401 en la región configurada: prueba las otras y dice dónde sí sirve (o que ninguna lo reconoce)
  const enEu = await diagnosticarCola({ env, fetchFn: async (url) => ({ ok: url.includes('eu-central-1'), status: url.includes('eu-central-1') ? 200 : 401 }) });
  assert.equal(enEu.ok, false); assert.match(enEu.mensaje, /SÍ en https:\/\/qstash-eu-central-1\.upstash\.io/);
  const ninguna = await diagnosticarCola({ env, fetchFn: async () => ({ ok: false, status: 401 }) });
  assert.match(ninguna.mensaje, /ninguna|tampoco/); assert.equal(ninguna.otras_regiones.length, 2);
  const global = await diagnosticarCola({ env: { QSTASH_TOKEN: tokenOk }, fetchFn: async () => ({ ok: false, status: 401 }) });
  assert.equal(global.endpoint_regional, false);
});

test('htmlATexto: versión de texto con los enlaces visibles', () => {
  assert.equal(htmlATexto('<style>p{}</style><p>Hola <b>Ana</b></p><p><a href="https://x.cl/o">Ver oferta</a></p>'), 'Hola Ana\nVer oferta (https://x.cl/o)');
});

test('eventos SES: normaliza cada tipo y genera clave estable para deduplicar', () => {
  const base = { mail: { messageId: 'm1', timestamp: '2026-11-16T12:00:00.000Z', destination: ['a@x.cl'] } };
  const e = normalizarEventoSes({ eventType: 'Bounce', ...base, bounce: { bounceType: 'Permanent', timestamp: '2026-11-16T12:01:00.000Z', bouncedRecipients: [{ emailAddress: 'A@x.cl' }] } });
  assert.equal(e.tipo, 'bounce'); assert.equal(e.bounceType, 'Permanent'); assert.deepEqual(e.destinatarios, ['a@x.cl']);
  assert.equal(normalizarEventoSes({ eventType: 'Click', ...base, click: { link: 'https://x.cl', timestamp: '2026-11-16T12:02:00.000Z' } }).url, 'https://x.cl');
  assert.equal(normalizarEventoSes({ notificationType: 'Complaint', ...base, complaint: { complainedRecipients: [{ emailAddress: 'a@x.cl' }] } }).tipo, 'complaint');
  assert.equal(normalizarEventoSes({ eventType: 'Rendering Failure', ...base, failure: { errorMessage: 'x' } }).tipo, 'rendering_failure');
  assert.equal(normalizarEventoSes({ eventType: 'DeliveryDelay', ...base }).tipo, 'delivery_delay');
  assert.equal(normalizarEventoSes({ eventType: 'Raro', ...base }), null);
  assert.equal(normalizarEventoSes({ eventType: 'Delivery' }), null, 'sin messageId no hay a qué asociarlo');
  const a = normalizarEventoSes({ eventType: 'Delivery', ...base, delivery: { timestamp: '2026-11-16T12:00:05.000Z' } });
  const b = normalizarEventoSes({ eventType: 'Delivery', ...base, delivery: { timestamp: '2026-11-16T12:00:05.000Z' } });
  assert.equal(a.clave, b.clave);
});

test('pausa automática: rebotes > 5 % o quejas > 0,1 %, solo con muestra suficiente', () => {
  assert.equal(motivoDePausa({ enviados: 100, rebotes: 50, quejas: 5 }), null, 'muestra chica');
  assert.equal(motivoDePausa({ enviados: 1000, rebotes: 50, quejas: 0 }), null, 'justo 5 % no pausa');
  assert.match(motivoDePausa({ enviados: 1000, rebotes: 51, quejas: 0 }), /Rebotes 5\.1 %/);
  assert.equal(motivoDePausa({ enviados: 1000, rebotes: 0, quejas: 1 }), null, 'justo 0,1 % no pausa');
  assert.match(motivoDePausa({ enviados: 1000, rebotes: 0, quejas: 2 }), /Quejas/);
});

test('audiencia y lotes', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(validarAudiencia({ lists: [id], exclude_lists: [] }), { listas: [id], excluidas: [] });
  assert.match(validarAudiencia({ lists: [] }).error, /sin listas|no tiene listas/);
  assert.match(validarAudiencia({ lists: [id], segments: ['x'] }).error, /segmentos/i);
  assert.match(validarAudiencia({ lists: ['no-uuid'] }).error, /inválidos/);
  assert.deepEqual(planDeLotes(0), []);
  assert.deepEqual(planDeLotes(10000, { ratePorSeg: 14 }).slice(-1)[0], { indice: 199, retrasoSeg: Math.floor((199 * 50) / 14) });
  assert.equal(planDeLotes(10000).length, 200);
  assert.equal(planDeLotes(51).length, 2);
});

test('SES: solicitud con encabezados de baja en un clic y remitente codificado', () => {
  const s = armarSolicitud({ para: 'a@x.cl', nombreRemitente: 'Index Store', correoRemitente: 'o@news.indexstore.cl', asunto: 'Hola', html: '<p>x</p>', texto: 'x', urlBaja: 'https://erp/u/t', configurationSet: 'mk-marketing', responderA: 'v@indexstore.cl' });
  assert.equal(s.FromEmailAddress, '"Index Store" <o@news.indexstore.cl>');
  assert.deepEqual(s.Content.Simple.Headers, [{ Name: 'List-Unsubscribe', Value: '<https://erp/u/t>' }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }]);
  assert.equal(s.ConfigurationSetName, 'mk-marketing');
  assert.deepEqual(s.ReplyToAddresses, ['v@indexstore.cl']);
  assert.match(remitente('Cámaras Ñandú', 'o@x.cl'), /^=\?UTF-8\?B\?.+\?= <o@x\.cl>$/);
  assert.equal(remitente('', 'o@x.cl'), 'o@x.cl');
});

test('SES: clasificación de errores', () => {
  assert.equal(clasificarRespuesta(429, {}), 'throttle');
  assert.equal(clasificarRespuesta(400, { __type: 'com.amazon#TooManyRequestsException' }), 'throttle');
  assert.equal(clasificarRespuesta(403, {}), 'config');
  assert.equal(clasificarRespuesta(400, { __type: 'AccountSuspendedException' }), 'config');
  assert.equal(clasificarRespuesta(503, {}), 'temporal');
  assert.equal(clasificarRespuesta(400, { __type: 'MessageRejected' }), 'permanente');
});

test('asunto: ASCII intacto; con tildes/emojis va codificado (RFC 2047) y se decodifica igual, sin partir caracteres', () => {
  assert.equal(asuntoCodificado('Hola mundo'), 'Hola mundo');
  const decodificar = h => h.split(' ').map(w => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ''), 'base64').toString('utf8')).join('');
  for (const a of ['Más IA, más aplicaciones, más calor. ¿Tu PC está preparado?', '¿Tu notebook se calienta demasiado? 🔥 Ñandú año', 'á'.repeat(120)]) {
    const h = asuntoCodificado(a);
    assert.match(h, /^[\x20-\x7e]+$/, 'solo ASCII');
    for (const w of h.split(' ')) assert.ok(w.length <= 75, 'palabra codificada de a lo más 75 caracteres');
    assert.equal(decodificar(h), a);
  }
  assert.equal(armarSolicitud({ para: 'a@x.cl', nombreRemitente: 'X', correoRemitente: 'o@x.cl', asunto: 'Más calor', html: '<p>x</p>', urlBaja: 'u' }).Content.Simple.Subject.Data, asuntoCodificado('Más calor'));
});
