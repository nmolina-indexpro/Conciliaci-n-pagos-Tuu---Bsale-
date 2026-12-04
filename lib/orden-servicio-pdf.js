// /lib/orden-servicio-pdf.js
// PDF de la orden de servicio (réplica de la ficha que generaba Zoho Forms): se adjunta al ticket de Servicio técnico.
// Se dibuja desde el esquema de la ficha (lib/orden-servicio-esquema.js), así que siempre coincide con el formulario.
// Sin ficha (orden creada a mano) sale el mismo formato con los datos conocidos y las casillas en blanco, listo para completar al recibir el equipo.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { esquemaFicha } from './orden-servicio-esquema.js';

const W = 612, H = 792, MX = 54, MT = 52, MB = 50, ANCHO = W - 2 * MX;
const TEAL = rgb(0.06, 0.46, 0.43), GRIS = rgb(0.35, 0.38, 0.34), CLARO = rgb(0.78, 0.8, 0.76), NEGRO = rgb(0.1, 0.1, 0.1);
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// "2026-12-01T15:31" -> "01-dic-2026 03:31 PM"; "2026-12-03" -> "03-dic-2026"
export function formatearFechaFicha(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(v || ''));
  if (!m) return String(v || '');
  let s = `${m[3]}-${MESES[Number(m[2]) - 1] || m[2]}-${m[1]}`;
  if (m[4]) { const h = Number(m[4]); s += ` ${String(h % 12 || 12).padStart(2, '0')}:${m[5]} ${h >= 12 ? 'PM' : 'AM'}`; }
  return s;
}

async function reducirFoto(buf) {
  // Para que el PDF pese poco (el cliente puede subir fotos de ~2 MB): JPEG de hasta 900 px.
  try {
    const sharp = (await import('sharp')).default;
    return await sharp(buf).rotate().resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 72 }).toBuffer();
  } catch { return null; }
}

/**
 * Devuelve el PDF (Buffer).
 * datos: { numeroOs, creado, cliente:{nombre,rut,telefono,email}, orden:{modelo,servicio_codigo,motivo_ingreso,accesorios_recibidos,fecha_entrega_estimada},
 *          ficha ({respuestas}|null), servicioNombre, condiciones (texto), firma (Buffer|null), fotos (Buffer[]) }
 */
export async function generarPdfOrden(datos) {
  const { numeroOs, cliente = {}, orden = {}, ficha = null, servicioNombre = '', condiciones = '', firma = null, fotos = [] } = datos;
  const r = { ...(ficha?.respuestas || {}) };
  // Orden creada a mano: se rellenan los datos que sí conocemos.
  if (!ficha) {
    r.equipo = [orden.marca, orden.modelo, orden.numero_serie].filter(Boolean).join(' ') || orden.modelo || '';
    r.servicio = orden.servicio_codigo || '';
    r.motivo_diagnostico = orden.motivo_ingreso || '';
    r.nombre = cliente.nombre || ''; r.rut = cliente.rut || ''; r.telefono = cliente.telefono || ''; r.email = cliente.email || '';
    if (orden.accesorios_recibidos) {
      // "Deja cargador ORG / ALT / mochila" se marcan en el estado del equipo; el resto son accesorios.
      const items = String(orden.accesorios_recibidos).split(/\s*,\s*/).filter(Boolean);
      const deja = items.filter((x) => /^Deja /.test(x));
      if (deja.length) r.estado_equipo = deja;
      r.accesorios = items.filter((x) => !/^Deja /.test(x));
    }
    if (orden.fecha_entrega_estimada) r.fecha_entrega = String(orden.fecha_entrega_estimada).slice(0, 10);
    if (datos.creado) r.fecha_ingreso = new Date(datos.creado).toISOString().slice(0, 16);
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle(`Orden de Servicio N°${numeroOs}`);
  pdf.setAuthor('IndexStore');
  pdf.setProducer('ERP IndexStore');
  const f = await pdf.embedFont(StandardFonts.Helvetica);
  const fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const soportados = new Set(f.getCharacterSet());
  const limpio = (t) => String(t ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/ /g, ' ')
    .replace(/[\r\t]/g, ' ').split('').map((c) => (c === '\n' || soportados.has(c.codePointAt(0)) ? c : '?')).join('');

  let page, y;
  const nueva = () => { page = pdf.addPage([W, H]); y = H - MT; };
  const asegurar = (alto) => { if (y - alto < MB) nueva(); };
  nueva();

  // Parte el texto en líneas que caben en `ancho`.
  const lineas = (texto, fuente, tam, ancho) => {
    const out = [];
    for (const parrafo of limpio(texto).split('\n')) {
      let linea = '';
      for (const pal of parrafo.split(' ')) {
        const prueba = linea ? linea + ' ' + pal : pal;
        if (fuente.widthOfTextAtSize(prueba, tam) <= ancho || !linea) {
          if (fuente.widthOfTextAtSize(prueba, tam) > ancho) { // palabra larguísima: se corta
            let resto = prueba;
            while (fuente.widthOfTextAtSize(resto, tam) > ancho) { let n = resto.length; while (n > 1 && fuente.widthOfTextAtSize(resto.slice(0, n), tam) > ancho) n--; out.push(resto.slice(0, n)); resto = resto.slice(n); }
            linea = resto;
          } else linea = prueba;
        } else { out.push(linea); linea = pal; }
      }
      out.push(linea);
    }
    return out;
  };
  const texto = (t, { x = MX, tam = 9.5, fuente = f, color = NEGRO, ancho = ANCHO, interlinea = 1.3 } = {}) => {
    for (const l of lineas(t, fuente, tam, ancho)) { asegurar(tam * interlinea); y -= tam * interlinea; if (l) page.drawText(l, { x, y, size: tam, font: fuente, color }); }
  };
  const regla = (color = CLARO) => { asegurar(8); y -= 4; page.drawLine({ start: { x: MX, y }, end: { x: MX + ANCHO, y }, thickness: 0.7, color }); y -= 5; };
  const casilla = (x, yy, marcada) => {
    page.drawRectangle({ x, y: yy, width: 9, height: 9, borderColor: marcada ? TEAL : GRIS, borderWidth: 0.9 });
    if (marcada) { page.drawLine({ start: { x: x + 1.8, y: yy + 4.5 }, end: { x: x + 3.9, y: yy + 2 }, thickness: 1.4, color: TEAL }); page.drawLine({ start: { x: x + 3.9, y: yy + 2 }, end: { x: x + 7.6, y: yy + 7.4 }, thickness: 1.4, color: TEAL }); }
  };
  const titulo = (t) => { asegurar(110); y -= 14; texto(t, { tam: 13, fuente: f, color: NEGRO }); regla(GRIS); };
  const etiqueta = (t) => { asegurar(24); y -= 5; texto(t, { tam: 9, color: GRIS, fuente: fb }); };
  const campo = (valor, { alto = 20 } = {}) => {
    const ls = valor ? lineas(valor, f, 10, ANCHO - 12) : [''];
    const h = Math.max(alto, ls.length * 13 + 8);
    asegurar(h + 4); y -= 2;
    page.drawRectangle({ x: MX, y: y - h, width: ANCHO, height: h, borderColor: CLARO, borderWidth: 0.8 });
    ls.forEach((l, i) => { if (l) page.drawText(l, { x: MX + 6, y: y - 14 - i * 13, size: 10, font: f, color: NEGRO }); });
    y -= h + 4;
  };
  // Casillas en 3 columnas, todas las opciones visibles (marcadas o no), como en la ficha de Zoho.
  const casillas = (opciones, marcadas) => {
    const sel = new Set(Array.isArray(marcadas) ? marcadas : (marcadas ? [marcadas] : []));
    const colW = ANCHO / 3; y -= 3;
    for (let i = 0; i < opciones.length; i += 3) {
      const fila = opciones.slice(i, i + 3).map((o) => ({ o, ls: lineas(o, f, 8.5, colW - 18) }));
      const h = Math.max(...fila.map((c) => c.ls.length)) * 11 + 4;
      asegurar(h + 2); y -= h;
      fila.forEach((c, j) => { const x = MX + j * colW; casilla(x, y + h - 11, sel.has(c.o)); c.ls.forEach((l, k) => page.drawText(l, { x: x + 15, y: y + h - 9 - k * 11, size: 8.5, font: f, color: NEGRO })); });
    }
    y -= 4;
  };
  // Casillas de una por línea, con texto largo (cláusulas).
  const clausulas = (opciones, marcadas) => {
    const sel = new Set(Array.isArray(marcadas) ? marcadas : []);
    for (const o of opciones) {
      const ls = lineas(o, f, 8.5, ANCHO - 20); const h = ls.length * 11 + 6;
      asegurar(h + 2); y -= h; casilla(MX, y + h - 11, sel.has(o));
      ls.forEach((l, k) => page.drawText(l, { x: MX + 16, y: y + h - 9 - k * 11, size: 8.5, font: f, color: NEGRO }));
      page.drawLine({ start: { x: MX, y: y - 1 }, end: { x: MX + ANCHO, y: y - 1 }, thickness: 0.4, color: rgb(0.85, 0.85, 0.92) });
    }
    y -= 4;
  };
  const matriz = (b, valores) => {
    const filas = b.filas, cols = b.columnas, v = valores && typeof valores === 'object' ? valores : {};
    const w0 = 120, wc = (ANCHO - w0) / cols.length, hFila = 20;
    asegurar(hFila * (filas.length + 1) + 8); y -= 4;
    const dibujarFila = (cel, esCab) => {
      y -= hFila; let x = MX;
      cel.forEach((c, i) => { const w = i === 0 ? w0 : wc; page.drawRectangle({ x, y, width: w, height: hFila, borderColor: NEGRO, borderWidth: 0.6 }); const t = limpio(c).slice(0, 60); if (t) page.drawText(t, { x: x + 5, y: y + 6, size: 8.5, font: esCab ? fb : f, color: NEGRO }); x += w; });
    };
    dibujarFila(['', ...cols], true);
    for (const fl of filas) dibujarFila([fl, ...cols.map((c) => (v[fl] || {})[c] || '')], false);
    y -= 6;
  };
  const imagen = async (img, anchoMax, altoMax) => {
    const sc = Math.min(anchoMax / img.width, altoMax / img.height, 1); const w = img.width * sc, h = img.height * sc;
    asegurar(h + 6); y -= h + 2; page.drawImage(img, { x: MX, y, width: w, height: h }); y -= 4;
  };

  // ---- Encabezado
  const tit = 'Orden de Servicio'; page.drawText(tit, { x: (W - f.widthOfTextAtSize(tit, 20)) / 2, y: y - 14, size: 20, font: f, color: NEGRO }); y -= 30;
  page.drawText('IndexStore', { x: MX, y: y + 2, size: 9, font: fb, color: TEAL });
  const fecha = datos.creado ? `Ingreso: ${formatearFechaFicha(new Date(datos.creado).toISOString().slice(0, 16))}` : '';
  if (fecha) page.drawText(fecha, { x: MX + ANCHO - f.widthOfTextAtSize(fecha, 9), y: y + 2, size: 9, font: f, color: GRIS });
  y -= 6;
  etiqueta('Orden de Servicio'); campo(`Orden de Servicio N°${numeroOs}`);

  // ---- Pasos del formulario
  // Cada ficha se dibuja con el esquema de la versión con que se llenó; las órdenes hechas a mano usan el vigente.
  for (const paso of esquemaFicha(ficha?.version).pasos) {
    titulo(paso.titulo);
    for (const b of paso.bloques) {
      const v = r[b.id];
      if (b.tipo === 'aviso') { texto(b.texto, { tam: 8, color: GRIS }); continue; }
      if (b.tipo === 'texto') { etiqueta(b.etiqueta + (b.requerido ? ' *' : '') + ':'); campo(v, { alto: b.multilinea ? 34 : 20 }); continue; }
      if (b.tipo === 'servicio') { etiqueta(b.etiqueta + ':'); campo(v ? `(${v}) - ${servicioNombre || ''}`.replace(/ - $/, '') : ''); continue; }
      if (b.tipo === 'fecha') { etiqueta(b.etiqueta + (b.requerido ? ' *' : '')); campo(v ? formatearFechaFicha(v) : ''); continue; }
      if (b.tipo === 'casillas') {
        // Las cláusulas largas van una por línea; las demás en columnas.
        etiqueta(b.etiqueta + ':');
        if (b.opciones.some((o) => o.length > 60)) clausulas(b.opciones, v); else casillas(b.opciones, v);
        if (b.ayuda) texto(b.ayuda, { tam: 8, color: GRIS });
        regla(rgb(0.85, 0.85, 0.92));
        continue;
      }
      if (b.tipo === 'seleccion') {
        etiqueta(b.etiqueta + (b.requerido ? ' *' : '')); const actual = String(v || '');
        const esOtro = b.otro && actual && !b.opciones.includes(actual);
        casillas(b.otro ? [...b.opciones, 'Otro'] : b.opciones, esOtro ? 'Otro' : actual);
        if (esOtro) campo(actual.replace(/^Otro:\s*/, ''));
        continue;
      }
      if (b.tipo === 'matriz') { etiqueta(b.etiqueta + ':'); matriz(b, v); continue; }
      if (b.tipo === 'aceptacion') {
        // Antes de la aceptación van los términos y condiciones, como en el formulario.
        if (b.terminos) {
          etiqueta('TÉRMINOS Y CONDICIONES (INDEXSTORE): *');
          const ls = lineas(condiciones || '', f, 7.5, ANCHO - 16); const h = ls.length * 9.6 + 12;
          if (h < H - MT - MB) { asegurar(h + 4); y -= 2; page.drawRectangle({ x: MX, y: y - h, width: ANCHO, height: h, borderColor: NEGRO, borderWidth: 0.9 }); ls.forEach((l, i) => { if (l) page.drawText(l, { x: MX + 8, y: y - 12 - i * 9.6, size: 7.5, font: f, color: NEGRO }); }); y -= h + 8; }
          else texto(condiciones, { tam: 7.5 });
        }
        asegurar(20); y -= 14; casilla(MX, y - 1, !!v); page.drawText(limpio(b.etiqueta + (b.requerido ? ' *' : '')), { x: MX + 15, y, size: 9, font: f, color: NEGRO }); y -= 6;
        continue;
      }
      if (b.tipo === 'firma') {
        etiqueta(b.etiqueta + (b.requerido ? ' *' : '') + ':');
        if (firma) { try { await imagen(await pdf.embedPng(firma), 260, 90); } catch { campo('(firma registrada en el ticket)'); } } else campo('', { alto: 60 });
        continue;
      }
      if (b.tipo === 'fotos') {
        if (!fotos.length) continue;
        etiqueta(b.etiqueta + ':');
        const imgs = [];
        for (const buf of fotos) { const j = await reducirFoto(buf); if (!j) continue; try { imgs.push(await pdf.embedJpg(j)); } catch { /* foto ilegible: se omite del PDF */ } }
        // Dos fotos por fila.
        for (let i = 0; i < imgs.length; i += 2) {
          const par = imgs.slice(i, i + 2).map((img) => { const sc = Math.min(245 / img.width, 185 / img.height, 1); return { img, w: img.width * sc, h: img.height * sc }; });
          const h = Math.max(...par.map((q) => q.h)); asegurar(h + 8); y -= h + 2;
          par.forEach((q, k) => page.drawImage(q.img, { x: MX + k * (ANCHO / 2 + 4), y: y + (h - q.h), width: q.w, height: q.h }));
          y -= 6;
        }
      }
    }
  }

  // ---- Pie con numeración
  const paginas = pdf.getPages();
  paginas.forEach((p, i) => {
    const t = `Orden de Servicio N°${numeroOs}  ·  IndexStore  ·  Página ${i + 1} de ${paginas.length}`;
    p.drawText(limpio(t), { x: (W - f.widthOfTextAtSize(limpio(t), 8)) / 2, y: 28, size: 8, font: f, color: GRIS });
  });
  return Buffer.from(await pdf.save());
}
