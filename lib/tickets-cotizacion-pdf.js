// /lib/tickets-cotizacion-pdf.js
// PDF de la cotización creada desde un ticket, con el mismo diseño de la cotización de Bsale. Lo arma el ERP (y no se adjunta el de Bsale) porque la plantilla de Bsale
// escribe el RUT y los montos con coma de miles; aquí salen como corresponde: 12.345.678-5 y $ 1.000. El número, el neto, el IVA y el total son los de Bsale.
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFObjectCopier, StandardFonts, rgb, pushGraphicsState, popGraphicsState, translate, scale, drawObject } from 'pdf-lib';
import { rutLimpio } from './bsale-emision.js';

export const EMPRESA = {
  nombre: 'SERVICIOS INFORMATICOS INDEXPRO LIMITADA',
  giro: 'SERVICIOS INTEGRADOS DE INFORMATICA Y COMERCIALIZACION DE PRODUCTOS',
  direccion: 'LA CONCEPCION 81, DEPTO. 1904',
  ciudad: 'SANTIAGO',
  comuna: 'PROVIDENCIA',
  email: 'venta@indexstore.cl',
  telefono: '2 2231 1946',
};

const miles = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export const formatearRut = (r) => { const s = rutLimpio(r); return s.length < 2 ? String(r || '') : `${miles(s.slice(0, -1))}-${s.slice(-1)}`; };
// $ 1.000 · con decimales (valor unitario neto): $ 840,34
export const pesos = (n) => { const [ent, dec] = String(Math.round((Number(n) || 0) * 100) / 100).split('.'); return `$ ${miles(ent)}${dec ? ',' + dec.padEnd(2, '0') : ''}`; };
export const fechaCorta = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
export const netoUnitario = (precio) => Math.round((precio / 1.19) * 100) / 100;

// ───────────── Logo (se toma del PDF que genera Bsale, así siempre es el vigente) ─────────────
function imagenLogo(doc) {
  const imagenes = doc.context.enumerateIndirectObjects().map(([, o]) => o).filter((o) => o instanceof PDFRawStream && String(o.dict.get(PDFName.of('Subtype'))) === '/Image');
  return imagenes.find((o) => o.dict.get(PDFName.of('SMask'))) || imagenes.find((o) => String(o.dict.get(PDFName.of('ColorSpace'))) !== '/DeviceGray') || null;
}
const medida = (o, k) => Number(String(o.dict.get(PDFName.of(k))));

// El logo como imagen para la vista previa en pantalla. -> { mime, datos } | null
export async function logoComoImagen(pdfBytes) {
  try {
    const doc = await PDFDocument.load(pdfBytes);
    const img = imagenLogo(doc);
    if (!img) return null;
    const filtro = String(img.dict.get(PDFName.of('Filter')));
    if (filtro === '/DCTDecode') return { mime: 'image/jpeg', datos: Buffer.from(img.contents) };
    if (filtro !== '/FlateDecode') return null;
    const w = medida(img, 'Width'), h = medida(img, 'Height');
    const color = zlib.inflateSync(Buffer.from(img.contents));
    if (color.length !== w * h * 3) return null;
    const refMascara = img.dict.get(PDFName.of('SMask'));
    const mascara = refMascara ? zlib.inflateSync(Buffer.from(doc.context.lookup(refMascara).contents)) : null;
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) { color.copy(rgba, i * 4, i * 3, i * 3 + 3); rgba[i * 4 + 3] = mascara && mascara.length === w * h ? mascara[i] : 255; }
    const sharp = (await import('sharp')).default;
    return { mime: 'image/png', datos: await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer() };
  } catch { return null; }
}

// ───────────── PDF ─────────────
const W = 566.92, H = 708.67;
const NEGRO = rgb(0, 0, 0), ROJO = rgb(0.93, 0.05, 0.05);

/**
 * Devuelve el PDF (Buffer).
 * datos: { numero, emision:'AAAA-MM-DD', vence:'AAAA-MM-DD', vendedor, cliente:{nombre,rut,giro,direccion,comuna,contacto,telefono,email},
 *          lineas:[{sku,descripcion,cantidad,precio}], neto, iva, total, observacion, logoPdf (PDF de Bsale, opcional) }
 */
export async function generarPdfCotizacion(datos) {
  const { numero, cliente = {}, lineas = [], observacion = '' } = datos;
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Cotización N°${numero}`);
  pdf.setAuthor(EMPRESA.nombre);
  pdf.setProducer('ERP IndexStore');
  const f = await pdf.embedFont(StandardFonts.Helvetica);
  const fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const soportados = new Set(f.getCharacterSet());
  const limpio = (t) => String(t ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ')
    .split('').map((c) => (soportados.has(c.codePointAt(0)) ? c : '?')).join('');

  let page;
  // `y` se mide desde arriba de la hoja (línea base del texto)
  const escribir = (t, x, y, { tam = 8, fuente = f, color = NEGRO, derecha = false, centro = false, ancho = 0 } = {}) => {
    let s = limpio(t);
    if (ancho) { while (s.length > 1 && fuente.widthOfTextAtSize(s, tam) > ancho) s = s.slice(0, -2).trimEnd() + '…'; }
    if (!s) return;
    const w = fuente.widthOfTextAtSize(s, tam);
    page.drawText(s, { x: derecha ? x - w : centro ? x - w / 2 : x, y: H - y, size: tam, font: fuente, color });
  };
  const partir = (texto, tam, ancho) => {
    const out = []; let linea = '';
    for (let pal of limpio(texto).split(' ')) {
      while (f.widthOfTextAtSize(pal, tam) > ancho) { let n = pal.length; while (n > 1 && f.widthOfTextAtSize(pal.slice(0, n), tam) > ancho) n--; if (linea) { out.push(linea); linea = ''; } out.push(pal.slice(0, n)); pal = pal.slice(n); }
      const prueba = linea ? `${linea} ${pal}` : pal;
      if (f.widthOfTextAtSize(prueba, tam) <= ancho) linea = prueba; else { out.push(linea); linea = pal; }
    }
    if (linea) out.push(linea);
    return out;
  };
  const cabeceraTabla = (y) => {
    page.drawLine({ start: { x: 4, y: H - (y - 16) }, end: { x: W - 4, y: H - (y - 16) }, thickness: 0.8, color: NEGRO });
    const b = { tam: 8.5, fuente: fb };
    escribir('SKU', 12, y, b); escribir('Cantidad', 98, y, b); escribir('Descripción', 250, y, b);
    escribir('Valor Unitario', 482, y, { ...b, derecha: true }); escribir('Subtotal', 545, y, { ...b, derecha: true });
  };

  page = pdf.addPage([W, H]);
  escribir(`COTIZACIÓN N°: ${numero}`, 28, 40, { tam: 23, fuente: fb, color: ROJO });
  let conLogo = false;
  if (datos.logoPdf) {
    try {
      const origen = await PDFDocument.load(datos.logoPdf);
      const img = imagenLogo(origen);
      if (img) {
        const ref = pdf.context.register(PDFObjectCopier.for(origen.context, pdf.context).copy(img));
        const ancho = 170, alto = ancho * medida(img, 'Height') / medida(img, 'Width');
        page.node.setXObject(PDFName.of('LogoEmpresa'), ref);
        page.pushOperators(pushGraphicsState(), translate(370, H - 24 - alto), scale(ancho, alto), drawObject('LogoEmpresa'), popGraphicsState());
        conLogo = true;
      }
    } catch { /* sin logo: se escribe el nombre */ }
  }
  if (!conLogo) escribir('IndexPro', 540, 40, { tam: 24, fuente: fb, color: rgb(0.17, 0.25, 0.38), derecha: true });

  // Datos de la empresa
  escribir(EMPRESA.nombre, 22, 72, { tam: 13, fuente: fb });
  [['Giro:', EMPRESA.giro], ['Dirección:', EMPRESA.direccion], ['Ciudad:', EMPRESA.ciudad], ['Comuna:', EMPRESA.comuna]].forEach(([k, v], i) => { escribir(k, 22, 89 + i * 12, { fuente: fb }); escribir(v, 74, 89 + i * 12); });
  [['E-mail:', EMPRESA.email], ['Tel. Oficina:', EMPRESA.telefono]].forEach(([k, v], i) => { escribir(k, 262, 113 + i * 12, { fuente: fb }); escribir(v, 320, 113 + i * 12); });

  // Recuadro del cliente
  page.drawRectangle({ x: 11, y: H - 236, width: 544, height: 94, borderColor: ROJO, borderWidth: 1 });
  [['SEÑOR(ES):', cliente.nombre], ['RUT:', formatearRut(cliente.rut)], ['GIRO:', cliente.giro], ['DIRECCIÓN:', cliente.direccion], ['COMUNA:', cliente.comuna], ['CONTACTO:', cliente.contacto]]
    .forEach(([k, v], i) => { escribir(k, 17, 156 + i * 14, { fuente: fb }); escribir(v, 78, 156 + i * 14, { ancho: 280 }); });
  [['FECHA EMISIÓN:', fechaCorta(datos.emision)], ['TELÉFONO:', cliente.telefono], ['CORREO:', cliente.email], ['FECHA VENC.:', fechaCorta(datos.vence)], ['VENDEDOR:', datos.vendedor]]
    .forEach(([k, v], i) => { escribir(k, 366, 156 + i * 14, { fuente: fb }); escribir(v, 442, 156 + i * 14, { ancho: 108 }); });

  // Detalle
  let y = 266;
  cabeceraTabla(y);
  y += 14;
  for (const l of lineas) {
    const desc = partir(l.descripcion, 8, 258);
    if (y + desc.length * 10 > 660) { page = pdf.addPage([W, H]); y = 40; cabeceraTabla(y); y += 14; }
    const neto = netoUnitario(l.precio);
    escribir(l.sku, 12, y, { ancho: 82 });
    escribir(String(l.cantidad), 118, y, { centro: true });
    escribir(pesos(neto), 482, y, { derecha: true });
    escribir(pesos(Math.round(neto * l.cantidad)), 545, y, { derecha: true });
    desc.forEach((t, i) => escribir(t, 150, y + i * 10));
    y += Math.max(desc.length, 1) * 10 + 4;
  }

  // Observaciones y totales, al pie
  if (y > 555) { page = pdf.addPage([W, H]); }
  escribir('Observaciones:', 12, 582, { tam: 8.5, fuente: fb });
  partir(observacion, 8, 340).slice(0, 6).forEach((t, i) => escribir(t, 12, 595 + i * 10));
  page.drawRectangle({ x: 372, y: H - 626, width: 173, height: 58, borderColor: NEGRO, borderWidth: 1.2 });
  [['NETO($)', datos.neto], ['I.V.A(19%)', datos.iva], ['TOTAL', datos.total]].forEach(([k, v], i) => {
    escribir(k, 378, 582 + i * 18, { tam: 8.5, fuente: fb });
    escribir(pesos(v), 539, 582 + i * 18, { tam: 8.5, derecha: true });
  });
  return Buffer.from(await pdf.save());
}
