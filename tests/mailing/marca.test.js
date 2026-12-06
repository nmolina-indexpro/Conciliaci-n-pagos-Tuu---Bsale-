// Configuración general de la marca de los correos: normalización, cabecera/pie, logos (subida, uso, borrado, entrega pública) y su efecto en pruebas y lanzamientos. Ejecutar: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, crearContacto, crearLista } from './_pg.js';
import { despachar } from '../../lib/mailing/admin.js';
import { lanzarCampana } from '../../lib/mailing/lanzar.js';
import { manejarMailingPublico } from '../../lib/mailing/manejar.js';
import { normalizarMarca, MARCA_POR_DEFECTO, renderCabecera, renderPie, aplicarMarca, tieneMarcas, leerLogoDataUrl, leerNombreArchivoLogo, urlLogoPublica, LOGO_PREDETERMINADO_URL } from '../../lib/mailing/marca.js';
import { armarCorreoIndexstore, PLANTILLAS_INDEXSTORE } from '../../lib/mailing/plantillas-indexstore.js';

process.env.MK_UNSUB_SECRET = 'secreto-de-prueba-largo-1234567890';
process.env.MK_PUBLIC_BASE_URL = 'https://erp.indexstore.cl';
delete process.env.MK_FROM_DOMAINS;

const call = (sql, recurso, body, extra = {}) => despachar(recurso, { metodo: body === undefined ? 'GET' : 'POST', body, sql, ...extra });
const escalar = async (sql, texto, params = []) => Object.values((await sql.query(texto, params)).rows[0])[0];

// PNG mínimo válido de 2x1 px (cabecera IHDR correcta) y un JPEG mínimo con marcador SOF0 de 3x2.
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('0000000200000001', 'hex'), Buffer.from('0806000000', 'hex'), Buffer.alloc(20)]);
const JPG = Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'), Buffer.from('ffc0000b08000200030100', 'hex'), Buffer.alloc(20)]);
const dataUrl = (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`;

test('normalizarMarca: completa con lo de siempre, sanea colores, enlaces y números', () => {
  const d = normalizarMarca(null);
  assert.deepEqual(d, normalizarMarca(MARCA_POR_DEFECTO));
  assert.equal(d.cabecera.ancho, 180); assert.equal(d.colores.boton, '#0B6B47');
  const m = normalizarMarca({
    nombre: ' Mi Tienda ', fuente: 'Comic Sans', radioBoton: 99,
    enlaces: { sitio: 'http://inseguro.cl', whatsapp: 'https://wa.me/5699999' },
    colores: { boton: '#1d6fd8', titulo: 'rojo', acento: '#12' },
    cabecera: { ancho: 5000, alineacion: 'derecha', logo_id: 'no-es-uuid', eslogan: 'Hola\nmundo' },
    pie: { redes: [{ nombre: 'Instagram', url: 'https://instagram.com/x' }, { nombre: 'Mala', url: 'javascript:alert(1)' }, { nombre: '', url: 'https://a.cl' }], mostrar_logo: 'si' },
    remitente: { correo: 'no es correo', responder_a: 'ayuda@indexstore.cl' },
  });
  assert.equal(m.nombre, 'Mi Tienda'); assert.equal(m.fuente, 'Arial'); assert.equal(m.radioBoton, 6);
  assert.equal(m.enlaces.sitio, 'https://indexstore.cl', 'solo https'); assert.equal(m.enlaces.whatsapp, 'https://wa.me/5699999');
  assert.equal(m.colores.boton, '#1D6FD8'); assert.equal(m.colores.titulo, MARCA_POR_DEFECTO.colores.titulo); assert.equal(m.colores.acento, MARCA_POR_DEFECTO.colores.acento);
  assert.equal(m.cabecera.ancho, 180); assert.equal(m.cabecera.alineacion, 'center'); assert.equal(m.cabecera.logo_id, null); assert.equal(m.cabecera.eslogan, 'Hola mundo');
  assert.deepEqual(m.pie.redes, [{ nombre: 'Instagram', url: 'https://instagram.com/x' }]); assert.equal(m.pie.mostrar_logo, false);
  assert.equal(m.remitente.correo, ''); assert.equal(m.remitente.responder_a, 'ayuda@indexstore.cl');
});

test('cabecera y pie: logo predeterminado o de la biblioteca, anuncio, eslogan, redes y enlace de baja', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const logos = new Map([[id, { id, mime: 'image/png' }]]);
  const base = normalizarMarca(null);
  const c0 = renderCabecera(base);
  assert.match(c0, /^<!--mk:cabecera-->/); assert.ok(c0.includes(LOGO_PREDETERMINADO_URL)); assert.ok(!c0.includes('Black Friday'));
  const m = normalizarMarca({ cabecera: { logo_id: id, ancho: 220, eslogan: 'Repuestos y servicio', fondo: '#0B2A4A', anuncio: { activo: true, texto: 'Black Friday', enlace: 'https://indexstore.cl/x' } },
    pie: { fondo: '#0B2A4A', mostrar_logo: true, logo_id: id, frase: 'Amamos lo que hacemos.', redes: [{ nombre: 'Instagram', url: 'https://instagram.com/x' }] } });
  const c = renderCabecera(m, { logos, base: 'https://erp.indexstore.cl' });
  assert.ok(c.includes(`https://erp.indexstore.cl/logos/${id}.png`)); assert.ok(c.includes('width="220"')); assert.ok(c.includes('Repuestos y servicio')); assert.ok(c.includes('Black Friday')); assert.ok(c.includes('background:#0B2A4A'));
  const p = renderPie(m, { logos, base: 'https://erp.indexstore.cl' });
  assert.ok(p.includes('{{unsubscribe_url}}')); assert.ok(p.includes('Amamos lo que hacemos.')); assert.ok(p.includes('instagram.com/x')); assert.ok(p.includes(`/logos/${id}.png`));
  // un logo borrado de la biblioteca vuelve al predeterminado, sin romper el correo
  assert.ok(renderCabecera(m, { logos: new Map(), base: 'x' }).includes(LOGO_PREDETERMINADO_URL));
  assert.ok(renderPie(normalizarMarca(null)).includes('{{unsubscribe_url}}'));
});

test('aplicarMarca: reemplaza solo las zonas marcadas y deja intacto el HTML sin marcas', () => {
  const html = armarCorreoIndexstore({ preheader: 'p', bloques: [{ tipo: 'parrafo', texto: 'Hola' }] });
  assert.ok(tieneMarcas(html));
  const m = normalizarMarca({ cabecera: { eslogan: 'Nuevo eslogan' }, pie: { frase: 'Frase nueva' } });
  const out = aplicarMarca(html, m);
  assert.ok(out.includes('Nuevo eslogan') && out.includes('Frase nueva') && out.includes('Hola'));
  assert.equal(out.match(/<!--mk:cabecera-->/g).length, 1);
  const libre = '<html><body><p>Sin marcas</p></body></html>';
  assert.equal(aplicarMarca(libre, m), libre); assert.ok(!tieneMarcas(libre));
});

test('bloques: usan los colores, el botón, la tipografía y el WhatsApp de la marca', () => {
  const m = normalizarMarca({ colores: { boton: '#1D6FD8', acento: '#1D6FD8', textoBoton: '#FFFFFF' }, fuente: 'Georgia', radioBoton: 20, enlaces: { whatsapp: 'https://wa.me/56911112222' } });
  const html = armarCorreoIndexstore({ bloques: [{ tipo: 'boton', texto: 'Ir', url: 'https://indexstore.cl' }, { tipo: 'whatsapp', titulo: 'Hola', texto: 'Escríbenos' }], marca: m });
  assert.ok(html.includes('background:#1D6FD8')); assert.ok(html.includes('border-radius:20px')); assert.ok(html.includes('Georgia')); assert.ok(html.includes('https://wa.me/56911112222'));
  // por defecto, nada cambia respecto de las plantillas de IndexStore
  const d = armarCorreoIndexstore({ bloques: [{ tipo: 'boton', texto: 'Ir', url: 'https://indexstore.cl' }] });
  assert.ok(d.includes('background:#0B6B47')); assert.ok(d.includes('Cancelar suscripción')); assert.ok(PLANTILLAS_INDEXSTORE.every(p => tieneMarcas(p.html)));
});

test('logos: solo PNG o JPG verdaderos, tamaño y nombre de archivo público', () => {
  const ok = leerLogoDataUrl(dataUrl(PNG, 'image/png')); assert.equal(ok.mime, 'image/png'); assert.equal(ok.ancho, 2); assert.equal(ok.alto, 1);
  const j = leerLogoDataUrl(dataUrl(JPG, 'image/jpeg')); assert.equal(j.mime, 'image/jpeg'); assert.equal(j.ancho, 3); assert.equal(j.alto, 2);
  assert.ok(leerLogoDataUrl(dataUrl(Buffer.from('<svg></svg>'), 'image/png')).error, 'el tipo declarado no basta');
  assert.ok(leerLogoDataUrl('data:image/webp;base64,AAAA').error); assert.ok(leerLogoDataUrl('data:image/svg+xml;base64,AAAA').error); assert.ok(leerLogoDataUrl('hola').error);
  assert.ok(leerLogoDataUrl(dataUrl(Buffer.concat([PNG, Buffer.alloc(1_100_000)]), 'image/png')).error, 'más de 1 MB');
  const id = '11111111-2222-3333-4444-555555555555';
  assert.deepEqual(leerNombreArchivoLogo(id + '.png'), { id, mime: 'image/png' }); assert.deepEqual(leerNombreArchivoLogo(id + '.JPG'), { id, mime: 'image/jpeg' });
  assert.equal(leerNombreArchivoLogo('../etc/passwd'), null); assert.equal(leerNombreArchivoLogo(id + '.svg'), null);
  assert.equal(urlLogoPublica({ id, mime: 'image/jpeg' }, 'https://erp.indexstore.cl/'), `https://erp.indexstore.cl/logos/${id}.jpg`);
});

test('mk-marca: guardar, restaurar, subir/renombrar/eliminar logos y vista previa', async () => {
  const { sql, cerrar } = await crearBase();
  const g = await call(sql, 'mk-marca'); assert.equal(g.status, 200); assert.equal(g.cuerpo.guardada, false); assert.deepEqual(g.cuerpo.logos, []); assert.equal(g.cuerpo.marca.nombre, 'IndexStore');

  assert.equal((await call(sql, 'mk-marca', { accion: 'logo_subir', nombre: '', imagen: dataUrl(PNG, 'image/png') })).status, 400);
  assert.equal((await call(sql, 'mk-marca', { accion: 'logo_subir', nombre: 'Malo', imagen: 'data:image/png;base64,AAAA' })).status, 400);
  const sub = await call(sql, 'mk-marca', { accion: 'logo_subir', nombre: 'Navidad 2026', etiqueta: 'Campaña', imagen: dataUrl(PNG, 'image/png') });
  assert.equal(sub.status, 200, JSON.stringify(sub.cuerpo));
  const logoId = sub.cuerpo.id;
  const lista = (await call(sql, 'mk-marca')).cuerpo.logos;
  assert.equal(lista.length, 1); assert.equal(lista[0].nombre, 'Navidad 2026'); assert.equal(lista[0].etiqueta, 'Campaña'); assert.equal(lista[0].url, `https://erp.indexstore.cl/logos/${logoId}.png`); assert.equal(lista[0].ancho, 2);

  assert.equal((await call(sql, 'mk-marca', { accion: 'logo_renombrar', id: logoId, nombre: 'Navidad 2026 (blanco)', etiqueta: '' })).status, 200);
  assert.equal(await escalar(sql, `SELECT name FROM mk_logos WHERE id = $1`, [logoId]), 'Navidad 2026 (blanco)');

  const marca = { cabecera: { logo_id: logoId, eslogan: 'Hola' }, pie: { frase: 'Chao' }, remitente: { nombre: 'Equipo', correo: 'tienda@news.indexstore.cl' } };
  const gu = await call(sql, 'mk-marca', { accion: 'guardar', marca });
  assert.equal(gu.status, 200); assert.equal(gu.cuerpo.marca.cabecera.logo_id, logoId);
  assert.equal((await call(sql, 'mk-marca')).cuerpo.guardada, true);
  assert.equal((await call(sql, 'mk-panel')).cuerpo.remitente.nombre, 'Equipo', 'el panel entrega el remitente por defecto');

  const bloqueado = await call(sql, 'mk-marca', { accion: 'logo_eliminar', id: logoId });
  assert.equal(bloqueado.status, 409, 'un logo en uso no se borra');
  // un logo inexistente guardado en la configuración se descarta
  const fantasma = await call(sql, 'mk-marca', { accion: 'guardar', marca: { cabecera: { logo_id: '99999999-2222-3333-4444-555555555555' } } });
  assert.equal(fantasma.cuerpo.marca.cabecera.logo_id, null);
  assert.equal((await call(sql, 'mk-marca', { accion: 'logo_eliminar', id: logoId })).status, 200);
  assert.equal((await call(sql, 'mk-marca', { accion: 'logo_eliminar', id: logoId })).status, 404);

  const v = await call(sql, 'mk-marca', { accion: 'vista', marca: { cabecera: { eslogan: 'Eslogan de prueba' }, colores: { boton: '#1D6FD8' } } });
  assert.equal(v.status, 200); assert.ok(v.cuerpo.html.includes('Eslogan de prueba') && v.cuerpo.html.includes('#1D6FD8')); assert.ok(!v.cuerpo.html.includes('{{unsubscribe_url}}'));

  const r = await call(sql, 'mk-marca', { accion: 'restaurar' }); assert.equal(r.cuerpo.marca.cabecera.eslogan, '');
  assert.equal((await call(sql, 'mk-marca')).cuerpo.guardada, false);
  assert.equal((await call(sql, 'mk-marca', { accion: 'otra' })).status, 400);
  await cerrar();
});

test('la configuración alcanza a la vista previa, la prueba y el lanzamiento (con bloques y con HTML propio)', async () => {
  const { sql, cerrar } = await crearBase();
  const sub = await call(sql, 'mk-marca', { accion: 'logo_subir', nombre: 'Temporada', imagen: dataUrl(JPG, 'image/jpeg') });
  const logoId = sub.cuerpo.id;
  await call(sql, 'mk-marca', { accion: 'guardar', marca: { cabecera: { logo_id: logoId, eslogan: 'Eslogan vigente', fondo: '#0B2A4A' }, pie: { frase: 'Pie vigente' }, colores: { boton: '#1D6FD8' } } });

  // plantilla con bloques: se vuelve a dibujar completa; plantilla con HTML propio y marcas: solo cabecera y pie
  const bloques = [{ tipo: 'titulo', texto: 'Hola' }, { tipo: 'boton', texto: 'Ir', url: 'https://indexstore.cl' }];
  const conBloques = armarCorreoIndexstore({ bloques });
  const propio = '<html><body><table>' + renderCabecera(null) + '<tr><td>Cuerpo propio</td></tr>' + renderPie(null) + '</table></body></html>';
  const t1 = (await sql.query(`INSERT INTO mk_templates (name, subject, html, bloques) VALUES ('Con bloques', 'Asunto', $1, $2::jsonb) RETURNING id`, [conBloques, JSON.stringify(bloques)])).rows[0].id;
  const t2 = (await sql.query(`INSERT INTO mk_templates (name, subject, html) VALUES ('Propia', 'Asunto', $1) RETURNING id`, [propio])).rows[0].id;
  const contacto = await crearContacto(sql, 'a@ejemplo.cl'); const lista = await crearLista(sql, 'L', [contacto]);

  const vista = await call(sql, 'mk-plantillas', { accion: 'vista', html: propio, subject: 'x' });
  assert.ok(vista.cuerpo.html.includes('Eslogan vigente') && vista.cuerpo.html.includes('Pie vigente') && vista.cuerpo.html.includes(`/logos/${logoId}.jpg`));

  for (const [t, esperado] of [[t1, '#1D6FD8'], [t2, 'Cuerpo propio']]) {
    const c = (await call(sql, 'mk-campanas', { accion: 'guardar', name: 'C' + t.slice(0, 4), template_id: t, subject: 'Asunto', from_name: 'IndexStore', from_email: 'ofertas@news.indexstore.cl', lists: [lista], exclude_lists: [], rate_per_sec: 14 })).cuerpo.id;
    const enviados = [];
    const pr = await call(sql, 'mk-campana-probar', { id: c, para: 'x@ejemplo.cl' }, { enviar: async m => { enviados.push(m.html); } });
    assert.equal(pr.status, 200, JSON.stringify(pr.cuerpo));
    const h = enviados[0];
    assert.ok(h.includes('Eslogan vigente') && h.includes('Pie vigente') && h.includes(`/logos/${logoId}.jpg`) && h.includes(esperado), t);
    const l = await lanzarCampana(sql, c, { encolar: async () => {} });
    assert.equal(l.status, 200, JSON.stringify(l));
    const snap = await escalar(sql, `SELECT html_snapshot FROM mk_campaigns WHERE id = $1`, [c]);
    assert.ok(snap.includes('Eslogan vigente') && snap.includes(`/logos/${logoId}.jpg`) && snap.includes(esperado), 'el lanzamiento congela la marca vigente');
  }
  await cerrar();
});

test('mk-logo (público): entrega la imagen con caché larga y rechaza ids o extensiones que no existen', async () => {
  const { sql, cerrar } = await crearBase();
  const sub = await call(sql, 'mk-marca', { accion: 'logo_subir', nombre: 'L', imagen: dataUrl(PNG, 'image/png') });
  const id = sub.cuerpo.id;
  const pedir = async archivo => {
    const r = { cabeceras: {}, status: 0, cuerpo: null };
    const res = { setHeader: (k, v) => { r.cabeceras[k] = v; }, status(c) { r.status = c; return this; }, json(o) { r.cuerpo = o; return this; }, send(b) { r.cuerpo = b; return this; } };
    await manejarMailingPublico({ method: 'GET', query: { recurso: 'mk-logo', archivo }, headers: {} }, res, { getSql: async () => sql });
    return r;
  };
  const ok = await pedir(id + '.png');
  assert.equal(ok.status, 200); assert.equal(ok.cabeceras['Content-Type'], 'image/png'); assert.match(ok.cabeceras['Cache-Control'], /immutable/); assert.ok(Buffer.isBuffer(ok.cuerpo) && ok.cuerpo.equals(PNG));
  assert.equal((await pedir(id + '.jpg')).status, 404, 'extensión que no corresponde');
  assert.equal((await pedir('99999999-2222-3333-4444-555555555555.png')).status, 404);
  assert.equal((await pedir('../../secreto.png')).status, 404);
  await cerrar();
});
