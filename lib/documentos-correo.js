// /lib/documentos-correo.js
// Correo propio de boletas y facturas (para reemplazar el que manda Bsale). ETAPA 1: SOLO REGISTRA, no envía ningún correo.
// Anota cada boleta o factura que avisa Bsale (webhook de documentos) y si trae un correo al que se le podría enviar.
// No guarda el correo, ni datos del cliente, ni montos. "Revisar documentos recientes" lee los de los últimos días desde Bsale:
// sirve para medir sin esperar los avisos y para ver cuáles se emitieron y no se avisaron.

import { clasificarDocumento, nombreVendedor, VENDEDOR_WEB } from './detalle-ventas.js';
import { normalizarEmail, emailValido } from './mailing/email.js';
import { corregirCorreo } from './correos-corregidos.js';

const BSALE_BASE = 'https://api.bsale.io/v1';
const POR_PAGINA = 50;
const PRESUPUESTO_MS = 25000;
const MAX_DIAS = 7;
const HORAS_AVISO_VIGENTE = 48; // un aviso sobre un documento más antiguo no se registra (ni se enviará en la etapa de envío)
const CORREOS_PROPIOS = /@(indexstore|indexpro)\.cl$/;
// Correos de relleno que se escriben en caja para saltarse el campo
const CORREOS_GENERICOS = /^(sin|no)[._-]?(correo|mail|email|tiene)|^(cliente|boleta|test|prueba|correo|aaa+|xxx+|123+)@|@(sincorreo|sinmail|nomail|noemail)\./;

export const TEXTO_ESTADO = {
  se_enviaria: 'tiene correo',
  sin_correo: 'sin correo',
  correo_invalido: 'correo mal escrito',
  correo_generico: 'correo de relleno',
  correo_propio: 'correo de la empresa',
  anulado: 'anulado',
};

export async function asegurarTablaDocumentosCorreo(sql) {
  await sql`CREATE TABLE IF NOT EXISTS doc_correo_registro (
    documento_id BIGINT PRIMARY KEY,
    tipo TEXT NOT NULL,
    tipo_nombre TEXT,
    numero TEXT,
    canal TEXT,
    estado TEXT NOT NULL,
    generado_en TIMESTAMPTZ,
    registrado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    avisado_en TIMESTAMPTZ
  );`;
}

// Función pura: null si el documento no es una boleta o factura de venta.
export function revisarDocumento(doc, vendedores) {
  const tipoNombre = String(doc?.document_type?.name || '').trim();
  if (!/boleta|factura/i.test(tipoNombre) || /compra/i.test(tipoNombre) || clasificarDocumento(doc.document_type) !== 'venta') return null;
  const correo = normalizarEmail(corregirCorreo(String(doc.client?.email || '').trim()));
  let estado = 'se_enviaria';
  if (Number(doc.state || 0) !== 0 || doc.cancellationStatus) estado = 'anulado';
  else if (!correo) estado = 'sin_correo';
  else if (CORREOS_GENERICOS.test(correo)) estado = 'correo_generico';
  else if (!emailValido(correo)) estado = 'correo_invalido';
  else if (CORREOS_PROPIOS.test(correo)) estado = 'correo_propio';
  return {
    documentoId: Number(doc.id),
    tipo: /factura/i.test(tipoNombre) ? 'factura' : 'boleta',
    tipoNombre: tipoNombre.slice(0, 60),
    numero: String(doc.number ?? ''),
    canal: vendedores && vendedores.size ? (nombreVendedor(doc, vendedores) === VENDEDOR_WEB ? 'web' : 'tienda') : null,
    estado,
    generadoEn: doc.generationDate ? new Date(Number(doc.generationDate) * 1000).toISOString() : null,
  };
}

async function guardar(sql, f, avisadoEn) {
  await sql`INSERT INTO doc_correo_registro (documento_id, tipo, tipo_nombre, numero, canal, estado, generado_en, avisado_en)
    VALUES (${f.documentoId}, ${f.tipo}, ${f.tipoNombre}, ${f.numero}, ${f.canal}, ${f.estado}, ${f.generadoEn}, ${avisadoEn})
    ON CONFLICT (documento_id) DO UPDATE SET tipo = EXCLUDED.tipo, tipo_nombre = EXCLUDED.tipo_nombre, numero = EXCLUDED.numero,
      canal = COALESCE(EXCLUDED.canal, doc_correo_registro.canal), estado = EXCLUDED.estado,
      generado_en = COALESCE(EXCLUDED.generado_en, doc_correo_registro.generado_en),
      avisado_en = COALESCE(doc_correo_registro.avisado_en, EXCLUDED.avisado_en);`;
}

async function leerBsale(url, token, fetchFn) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetchFn(url, { headers: { access_token: token }, signal: ctrl.signal });
    if (!r.ok) throw new Error('Bsale respondió ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// Si el cliente viene solo como enlace (sin expandir), se lee su ficha: si no, se contaría como "sin correo".
async function completarCliente(doc, token, fetchFn) {
  const c = doc.client;
  if (!c || c.email !== undefined || c.firstName !== undefined || c.company !== undefined) return doc;
  const id = String(c.id ?? (String(c.href || '').match(/(\d+)\.json/) || [])[1] ?? '');
  if (!/^\d+$/.test(id)) return doc;
  return { ...doc, client: await leerBsale(`${BSALE_BASE}/clients/${id}.json`, token, fetchFn) };
}

const vendedoresSeguro = async (vendedores, token) => {
  try { return vendedores ? await vendedores(token) : null; } catch { return null; }
};

// Aviso de documento (webhook). Del aviso solo se usa el número de documento: todo se vuelve a leer desde Bsale.
export async function registrarAvisoDocumento(sql, { recurso, accion }, { token, fetchFn = fetch, vendedores = null, ahora = Date.now() } = {}) {
  const id = (String(recurso || '').match(/\/documents\/(\d+)\.json/) || [])[1];
  if (!id) return { nota: 'aviso guardado (no apunta a un documento)' };
  const act = String(accion || '').toUpperCase();
  if (act === 'DELETE') return { nota: 'aviso de borrado: no se registra' };
  if (!token) return { error: 'BSALE_ACCESS_TOKEN no está configurada' };
  let doc = await leerBsale(`${BSALE_BASE}/documents/${id}.json?expand=[client,document_type]`, token, fetchFn);
  doc = await completarCliente(doc, token, fetchFn);
  const fila = revisarDocumento(doc, await vendedoresSeguro(vendedores, token));
  if (!fila) return { nota: 'no es boleta ni factura: no se registra' };
  await asegurarTablaDocumentosCorreo(sql);
  const { rows: previo } = await sql`SELECT 1 FROM doc_correo_registro WHERE documento_id = ${fila.documentoId};`;
  if (!previo.length) {
    if (act === 'PUT') return { nota: 'cambio de un documento que no estaba registrado' };
    if (fila.generadoEn && ahora - Date.parse(fila.generadoEn) > HORAS_AVISO_VIGENTE * 3600000) return { nota: 'documento antiguo: no se registra' };
  }
  await guardar(sql, fila, act === 'PUT' ? null : new Date(ahora).toISOString());
  return { nota: `${fila.tipo} N° ${fila.numero}: ${TEXTO_ESTADO[fila.estado]} (no se envía nada)` };
}

const diaChile = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

// Lee desde Bsale las boletas y facturas de los últimos días, por tandas (se repite con `cursor` hasta `terminado`).
export async function revisarPeriodo(sql, { dias, cursor } = {}, { token, fetchFn = fetch, vendedores = null, ahora = Date.now(), reloj = Date.now } = {}) {
  if (!token) return { ok: false, error: 'BSALE_ACCESS_TOKEN no está configurada en el servidor' };
  const n = Math.min(MAX_DIAS, Math.max(1, Math.round(Number(dias) || MAX_DIAS)));
  // Bsale guarda la fecha de emisión como medianoche UTC del día chileno: el rango se arma en UTC
  const desde = Math.floor(Date.parse(diaChile(ahora - (n - 1) * 86400000) + 'T00:00:00Z') / 1000);
  const hasta = Math.floor(Date.parse(diaChile(ahora) + 'T23:59:59Z') / 1000);
  await asegurarTablaDocumentosCorreo(sql);
  const mapa = await vendedoresSeguro(vendedores, token);
  const inicio = reloj();
  let offset = Math.max(0, Number(cursor) || 0), total = null, terminado = false;
  while (!terminado && reloj() - inicio < PRESUPUESTO_MS) {
    const pagina = await leerBsale(`${BSALE_BASE}/documents.json?emissiondaterange=[${desde},${hasta}]&expand=[client,document_type]&limit=${POR_PAGINA}&offset=${offset}`, token, fetchFn);
    const items = pagina.items || [];
    if (typeof pagina.count === 'number') total = pagina.count;
    for (const doc of items) {
      const fila = revisarDocumento(doc, mapa);
      if (fila) await guardar(sql, fila, null);
    }
    offset += items.length;
    terminado = items.length < POR_PAGINA || (total != null && offset >= total);
  }
  return { ok: true, terminado, cursor: terminado ? null : offset, total, revisados: offset };
}

// Función pura con las cifras de la pantalla. `primerAviso` = cuándo llegó el primer aviso de documento (null = ninguno).
export function resumirRegistro(filas, primerAviso, ahora = Date.now()) {
  const vigentes = filas.filter(f => f.estado !== 'anulado');
  const contar = lista => ({ total: lista.length, conCorreo: lista.filter(f => f.estado === 'se_enviaria').length });
  const porEstado = {};
  for (const f of filas) porEstado[f.estado] = (porEstado[f.estado] || 0) + 1;
  const ms = v => v ? new Date(v).getTime() : null;
  const inicio = ms(primerAviso);
  // Solo se puede saber si faltó un aviso desde que llegó el primero; se dan 10 minutos de margen
  const esperables = inicio == null ? [] : filas.filter(f => ms(f.generado_en) != null && ms(f.generado_en) >= inicio && ms(f.generado_en) < ahora - 600000);
  const demoras = filas.filter(f => f.avisado_en && f.generado_en).map(f => (ms(f.avisado_en) - ms(f.generado_en)) / 1000).filter(s => s >= 0).sort((a, b) => a - b);
  return {
    ...contar(vigentes),
    web: contar(vigentes.filter(f => f.canal === 'web')),
    tienda: contar(vigentes.filter(f => f.canal === 'tienda')),
    porEstado,
    avisos: {
      desde: inicio == null ? null : new Date(inicio).toISOString(),
      avisados: filas.filter(f => f.avisado_en).length,
      sinAviso: esperables.filter(f => !f.avisado_en).length,
      demoraSegundos: demoras.length ? Math.round(demoras[Math.floor(demoras.length / 2)]) : null,
    },
  };
}

export async function consultarRegistro(sql, { dias } = {}, { ahora = Date.now() } = {}) {
  const n = Math.min(30, Math.max(1, Math.round(Number(dias) || MAX_DIAS)));
  await asegurarTablaDocumentosCorreo(sql);
  await sql`DELETE FROM doc_correo_registro WHERE registrado_en < now() - interval '90 days';`;
  const desde = new Date(ahora - n * 86400000).toISOString();
  const { rows } = await sql`SELECT documento_id, tipo, numero, canal, estado, generado_en, avisado_en FROM doc_correo_registro
    WHERE COALESCE(generado_en, registrado_en) >= ${desde} ORDER BY COALESCE(generado_en, registrado_en) DESC LIMIT 5000;`;
  const { rows: [p] } = await sql`SELECT min(avisado_en) AS primero FROM doc_correo_registro;`;
  return { dias: n, resumen: resumirRegistro(rows, p?.primero, ahora), filas: rows.slice(0, 300) };
}

// GET = registro y cifras · POST {accion:'revisar', dias, cursor} = leer documentos recientes. Solo administradores.
export async function manejarDocumentosCorreo(req, res, sesion, { getSql, vendedores, env = process.env }) {
  try {
    if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo administradores' });
    const sql = await getSql();
    if (req.method === 'POST') {
      const b = req.body || {};
      if (b.accion !== 'revisar') return res.status(400).json({ error: 'Acción inválida' });
      return res.status(200).json(await revisarPeriodo(sql, b, { token: env.BSALE_ACCESS_TOKEN, vendedores }));
    }
    return res.status(200).json(await consultarRegistro(sql, { dias: req.query.dias }));
  } catch (err) {
    return res.status(200).json({ error: 'Error en el registro de boletas y facturas', detail: String(err.message || err).slice(0, 200) });
  }
}
