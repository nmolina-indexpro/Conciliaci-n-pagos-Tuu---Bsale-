// /lib/tickets.js
// Módulo de Tickets del ERP (reemplazo de Zoho Desk, fase 1). Ver la especificación "Módulo de Tickets ERP IndexStore".
// Un ticket común (tabla tickets) + una tabla de detalle 1 a 1 por tipo (tk_leads, tk_postventa, tk_ordenes_servicio).
// Los agentes son los usuarios del ERP (tabla usuarios): no hay una tabla de agentes aparte.
// Las tablas llevan prefijo tk_ para no chocar con las que ya existen en el ERP (clientes de Bsale, cotizaciones, etc.).
// Sin imports de red ni de @vercel/postgres: recibe `sql` ya resuelto (patrón de lib/db.js).

import { unaVez } from './una-vez.js';
import { asegurarColumnasLogistica, causaDe, claveValida, etiquetaDe, CAUSAS, CAMPOS_LOGISTICA, ETAPAS, SOLUCIONES, SELLOS, ESTADOS_PRODUCTO, EMBALAJES } from './postventa-logistica.js';
import { ESQUEMA_FICHA, ESQUEMAS_FICHA } from './orden-servicio-esquema.js';
import { generarPdfOrden } from './orden-servicio-pdf.js';
import { textoAvisoEstado, REMITENTE_AUTOMATICO } from './tickets-aviso-estado.js';
import { agregarDocumento, quitarDocumento, leerCobroOrden, faltaDocumento, motivoSinCobro, MOTIVOS_SIN_COBRO, ESTADOS_QUE_EXIGEN_DOCUMENTO, MENSAJE_FALTA_DOCUMENTO } from './tickets-os-documentos.js';

// ---------------- Listas cerradas ----------------
export const TIPOS = ['lead', 'postventa', 'servicio_tecnico', 'soporte_ti'];
export const TIPO_ETIQUETA = { lead: 'Lead de venta', postventa: 'Postventa', servicio_tecnico: 'Servicio técnico', soporte_ti: 'Soporte TI' };

// Estados por tipo. `cierra` = el ticket queda cerrado; `sinResolucion` = cierra sin resolverse (se cuenta aparte en las métricas).
// Se mantienen los nombres que el equipo ya usa en Zoho. "abierto" es la entrada sin asignar.
export const ESTADOS = {
  lead: [
    { clave: 'abierto', etiqueta: 'Abierto' },
    { clave: 'cerrado_contactado', etiqueta: 'Contactado', cierra: true },
    { clave: 'cerrado_sin_datos', etiqueta: 'Sin datos de contacto', cierra: true, sinResolucion: true },
  ],
  postventa: [
    { clave: 'abierto', etiqueta: 'Abierto' },
    { clave: 'designado', etiqueta: 'Designado' },
    { clave: 'por_transferir', etiqueta: 'Por transferir' },
    { clave: 'cerrado', etiqueta: 'Cerrado', cierra: true },
    { clave: 'abandonado', etiqueta: 'Abandonado', cierra: true, sinResolucion: true },
  ],
  servicio_tecnico: [
    { clave: 'abierto', etiqueta: 'Recibido' },
    { clave: 'designado', etiqueta: 'Designado' },
    { clave: 'extension', etiqueta: 'Extensión' },
    { clave: 'por_retirar', etiqueta: 'Por retirar' },
    { clave: 'entregado', etiqueta: 'Entregado', cierra: true },
    { clave: 'cerrado', etiqueta: 'Cerrado', cierra: true, sinResolucion: true },
  ],
  // Soporte TI (el departamento INDEXPRO de Zoho): llega por correo (soporteti@indexpro.cl) y se atiende hasta resolver.
  soporte_ti: [
    { clave: 'abierto', etiqueta: 'Abierto' },
    { clave: 'en_desarrollo', etiqueta: 'En desarrollo' },
    { clave: 'en_espera', etiqueta: 'En espera' },
    { clave: 'cerrado', etiqueta: 'Cerrado', cierra: true },
  ],
};
export const PRIORIDADES = ['baja', 'media', 'alta'];
export const ORIGENES = ['landing_pantallas', 'landing_cargadores', 'landing_baterias', 'landing_bisagras', 'landing_limpieza', 'landing_servicio', 'formulario_web', 'carrito_abandonado', 'zohobot', 'chat', 'nas', 'sitio_postventa', 'meson', 'telefono', 'whatsapp', 'correo', 'manual', 'migracion_zoho', 'otro'];
export const ORIGEN_ETIQUETA = {
  landing_pantallas: 'Landing pantallas', landing_cargadores: 'Landing cargadores', landing_baterias: 'Landing baterías', landing_bisagras: 'Landing bisagras', landing_limpieza: 'Landing limpieza', landing_servicio: 'Landing servicio técnico', formulario_web: 'Formulario del ERP', carrito_abandonado: 'Carrito abandonado', zohobot: 'ZohoBot', chat: 'Chat',
  nas: 'Formulario NAS', sitio_postventa: 'Formulario postventa', meson: 'Mesón', telefono: 'Teléfono', whatsapp: 'WhatsApp', correo: 'Correo', manual: 'Manual',
  migracion_zoho: 'Migración Zoho', otro: 'Otro',
};
export const CANALES_CONTACTO = ['whatsapp', 'correo', 'telefono'];
export const MOTIVOS_POSTVENTA = [
  { clave: 'problema_pedido_producto', etiqueta: 'Problemas de pedidos/productos' },
  { clave: 'cancelacion', etiqueta: 'Cancelación de compra' },
  { clave: 'seguimiento', etiqueta: 'Seguimiento de pedido' },
  { clave: 'cambio_direccion', etiqueta: 'Cambio de dirección' },
  { clave: 'otra', etiqueta: 'Otras consultas' },
];
export const TIPOS_PRODUCTO = [
  { clave: 'cargador', etiqueta: 'Cargador' }, { clave: 'bateria', etiqueta: 'Batería' }, { clave: 'pantalla', etiqueta: 'Pantalla' },
  { clave: 'vitrina', etiqueta: 'Vitrina' }, { clave: 'servicio', etiqueta: 'Servicio' }, { clave: 'otro', etiqueta: 'Otro' },
];
// Un ticket sin movimiento por tantas horas se resalta en la bandeja.
export const HORAS_SIN_MOVIMIENTO = 24;

const NUMERO_INICIAL_TICKET = 26633; // el correlativo continúa el de Zoho Desk (último: 26632)
const NUMERO_INICIAL_OS = 3162;      // órdenes de servicio: continúa el N° 3161 de Zoho (se usa en el paso de servicio técnico)

export function estadoDe(tipo, clave) { return (ESTADOS[tipo] || []).find((e) => e.clave === clave) || null; }
export function estadoInicial() { return 'abierto'; }

// ---------------- Normalización ----------------
// Teléfono chileno a formato +56XXXXXXXXX. Si no se reconoce, se devuelve lo que haya (solo dígitos y +).
export function normalizarTelefono(valor) {
  const d = String(valor ?? '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 9 && d[0] === '9') return '+56' + d;
  if (d.length === 8) return '+569' + d;
  if (d.length === 11 && d.startsWith('56')) return '+' + d;
  if (d.length === 12 && d.startsWith('569')) return '+' + d.slice(0, 11);
  if (d.length === 9) return '+56' + d;
  return '+' + d;
}
export function normalizarEmail(valor) {
  const e = String(valor ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e.slice(0, 200) : null;
}
export function ultimos9(valor) { return String(valor ?? '').replace(/\D/g, '').slice(-9); }
function texto(v, max = 500) { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t ? t.slice(0, max) : null; }
function textoLargo(v, max = 4000) { const t = String(v ?? '').trim(); return t ? t.slice(0, max) : null; }
function entre(v, lista, defecto = null) { return lista.includes(v) ? v : defecto; }
function claveDe(lista, v) { return (Array.isArray(lista) && lista.some((x) => x && x.clave) ? lista.map((x) => x.clave) : lista).includes(v) ? v : null; }

// Quita de un correo (texto plano) la cita de los mensajes anteriores —"El lun, 10 ago … escribió:", "On … wrote:", "-----Original Message-----", "De: … Enviado:" y las líneas que
// empiezan con ">"—, que repetiría todo el hilo en cada respuesta.
export function recortarCita(texto) {
  let t = String(texto ?? '').replace(/\r/g, '');
  const marcadores = [
    /^-{2,}\s*(?:Original Message|Mensaje original|Forwarded message|Mensaje reenviado)\s*-{2,}.*$/im,
    /^-{3,}\s*(?:en|el|on)\s+.{3,160}?(?:escribi[oó]|wrote)\s*-{3,}.*$/im,
    /^(?:El|On)\s[\s\S]{5,200}?(?:escribi[oó]|wrote):?[ \t]*$/im,
    /^De:\s.+\n\s*(?:Enviado(?:\s+el)?|Fecha|Date|Sent)\s*:/im,
    /^From:\s.+\n\s*(?:Sent|Date)\s*:/im,
    // Correo de confirmación de la orden de servicio que el cliente citó sin marcas (o con las marcas rotas): sus términos y condiciones no se repiten en el ticket.
    /^\W*Estos son los t[eé]rminos y condiciones que aceptaste al firmar tu orden de servicio.*$/im,
    /^(?:Hola[^\n]*\n+)?\W*Recibimos tu equipo con la Orden de Servicio N[°º]\s*\d+/im,
  ];
  let corte = t.length;
  for (const re of marcadores) { const m = re.exec(t); if (m && m.index < corte) corte = m.index; }
  t = t.slice(0, corte).split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// "Caragdor" -> cargador: el tipo de producto era texto libre en Zoho; acá es una lista cerrada. Se usa también en la migración.
export function normalizarTipoProducto(valor) {
  const t = String(valor ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!t) return null;
  if (/carg|cagr|charg|^c[a-z]{0,3}gd/.test(t)) return 'cargador';
  if (/bat|bater/.test(t)) return 'bateria';
  if (/pant|displ|screen|lcd|led/.test(t)) return 'pantalla';
  if (/vitrin/.test(t)) return 'vitrina';
  if (/serv|repar|tecn/.test(t)) return 'servicio';
  return 'otro';
}

// ---------------- Migraciones ----------------
export async function asegurarTablasTickets(sql) { return unaVez('asegurarTablasTickets', () => _asegurarTablasTickets(sql)); }
async function _asegurarTablasTickets(sql) {
  await sql.query(`CREATE SEQUENCE IF NOT EXISTS tk_ticket_numero_seq START ${NUMERO_INICIAL_TICKET}`);
  await sql.query(`CREATE SEQUENCE IF NOT EXISTS tk_os_numero_seq START ${NUMERO_INICIAL_OS}`);
  await sql`CREATE TABLE IF NOT EXISTS tk_clientes (
    id SERIAL PRIMARY KEY, rut TEXT, nombre TEXT, email TEXT, telefono TEXT, telefono9 TEXT,
    shopify_customer_id TEXT, bsale_client_id TEXT, zoho_contact_id TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE INDEX IF NOT EXISTS tk_clientes_email_idx ON tk_clientes (email);`;
  await sql`CREATE INDEX IF NOT EXISTS tk_clientes_tel9_idx ON tk_clientes (telefono9);`;
  await sql`CREATE INDEX IF NOT EXISTS tk_clientes_rut_idx ON tk_clientes (rut);`;
  await sql.query(`CREATE TABLE IF NOT EXISTS tickets (
    id SERIAL PRIMARY KEY, numero INTEGER NOT NULL UNIQUE DEFAULT nextval('tk_ticket_numero_seq'),
    tipo TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'abierto', prioridad TEXT NOT NULL DEFAULT 'media',
    cliente_id INTEGER REFERENCES tk_clientes(id) ON DELETE SET NULL, agente_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    origen TEXT NOT NULL DEFAULT 'manual', asunto TEXT, descripcion TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    ultimo_movimiento_en TIMESTAMPTZ NOT NULL DEFAULT now(), cerrado_en TIMESTAMPTZ, zoho_ticket_id TEXT UNIQUE)`);
  await sql`CREATE INDEX IF NOT EXISTS tickets_tipo_estado_idx ON tickets (tipo, estado);`;
  await sql`CREATE INDEX IF NOT EXISTS tickets_agente_estado_idx ON tickets (agente_id, estado);`;
  await sql`CREATE INDEX IF NOT EXISTS tickets_cliente_idx ON tickets (cliente_id);`;
  await sql`CREATE INDEX IF NOT EXISTS tickets_creado_idx ON tickets (creado_en DESC);`;
  // Migración desde Zoho Desk (ver lib/tickets-zoho.js): N° y departamento de origen y cuándo se copió por última vez.
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_numero INTEGER;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_dept_id TEXT;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_sync_en TIMESTAMPTZ;`;
  await sql`CREATE INDEX IF NOT EXISTS tickets_zoho_dept_idx ON tickets (zoho_dept_id);`;
  // Respaldo de las conversaciones de Zoho: cuántos hilos y comentarios tenía el ticket, cuándo se copiaron, y la referencia de cada mensaje (para no duplicarlo al repetir).
  // Correo entrante (soporteti@indexpro.cl): el hilo de Gmail al que pertenece el ticket y los mensajes ya recibidos (para no duplicar).
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS correo_hilo TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS tickets_correo_hilo_idx ON tickets (correo_hilo);`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS correo_cc TEXT;`; // personas en copia de la conversación por correo (Soporte TI)
  await sql`CREATE TABLE IF NOT EXISTS tk_correos (mensaje_id TEXT PRIMARY KEY, ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE, resultado TEXT, recibido_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  // Registro de cada correo recibido (diagnóstico: quién lo envió, con qué asunto y qué hizo el ERP con él).
  await sql`ALTER TABLE tk_correos ADD COLUMN IF NOT EXISTS remitente TEXT;`;
  await sql`ALTER TABLE tk_correos ADD COLUMN IF NOT EXISTS asunto TEXT;`;
  await sql`ALTER TABLE tk_correos ADD COLUMN IF NOT EXISTS buzon TEXT;`;
  // Aviso de "el cliente respondió": cuándo escribió por última vez y cuándo lo vio el equipo (abrió el ticket).
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS cliente_respondio_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS cliente_visto_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_hilos_n INTEGER;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_hilos_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_desc_hilo TEXT;`; // hilo de Zoho que se usó como descripción del ticket (para no repetirlo como mensaje)
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS vencimiento_en TIMESTAMPTZ;`; // "Fecha de vencimiento" de la lista de tickets (como en Zoho Desk)
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS resolucion TEXT;`; // pestaña "Resolución" del ticket (como en Zoho Desk): cómo se resolvió
  await sql`CREATE TABLE IF NOT EXISTS tk_leads (
    ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, producto_interes TEXT, origen_detalle TEXT,
    canal_contacto TEXT, shopify_checkout_id TEXT, monto_estimado NUMERIC);`;
  // Página, campaña y gclid con los que llegó el lead (sirve para medir qué anuncios traen leads reales y, más adelante, subir la conversión).
  await sql`ALTER TABLE tk_leads ADD COLUMN IF NOT EXISTS atribucion JSONB;`;
  await sql`CREATE INDEX IF NOT EXISTS tk_leads_checkout_idx ON tk_leads (shopify_checkout_id);`;
  await sql`CREATE TABLE IF NOT EXISTS tk_postventa (
    ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, motivo TEXT, tipo_producto TEXT, shopify_order_id TEXT, numero_pedido TEXT,
    bsale_document_id TEXT, numero_documento TEXT, nota_credito_numero TEXT, resolucion TEXT, resumen_resolucion TEXT);`;
  await sql`CREATE INDEX IF NOT EXISTS tk_postventa_shopify_idx ON tk_postventa (shopify_order_id);`;
  await asegurarColumnasLogistica(sql);
  await sql`CREATE TABLE IF NOT EXISTS tk_servicios (
    codigo TEXT PRIMARY KEY, nombre TEXT NOT NULL, precio_clp INTEGER, tiempo_estimado_h NUMERIC, activo BOOLEAN NOT NULL DEFAULT true);`;
  await sql`CREATE TABLE IF NOT EXISTS tk_ordenes_servicio (
    ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, numero_os INTEGER UNIQUE, servicio_codigo TEXT REFERENCES tk_servicios(codigo),
    equipo_tipo TEXT, marca TEXT, modelo TEXT, numero_serie TEXT, accesorios_recibidos TEXT, motivo_ingreso TEXT, diagnostico TEXT,
    retiro_inmediato BOOLEAN NOT NULL DEFAULT false, presupuesto_clp INTEGER, aprobado_cliente BOOLEAN, bsale_document_id TEXT,
    fecha_entrega_estimada DATE, fecha_entrega DATE);`;
  await sql`CREATE TABLE IF NOT EXISTS tk_eventos (
    id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, tipo TEXT NOT NULL,
    autor_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, autor_nombre TEXT, contenido TEXT, estado_anterior TEXT, estado_nuevo TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE INDEX IF NOT EXISTS tk_eventos_ticket_idx ON tk_eventos (ticket_id, creado_en);`;
  await sql`ALTER TABLE tk_eventos ADD COLUMN IF NOT EXISTS zoho_ref TEXT;`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS tk_eventos_zoho_ref_idx ON tk_eventos (ticket_id, zoho_ref) WHERE zoho_ref IS NOT NULL;`;
  // Respuestas por correo escritas en el ERP (Soporte TI): quedan en cola y el Google Apps Script del buzón las envía desde soporteti@ (ver lib/tickets-correo.js).
  await sql`CREATE TABLE IF NOT EXISTS tk_salida (
    id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, evento_id INTEGER REFERENCES tk_eventos(id) ON DELETE SET NULL,
    para TEXT NOT NULL, asunto TEXT NOT NULL, cuerpo TEXT NOT NULL, hilo TEXT, autor_nombre TEXT, estado TEXT NOT NULL DEFAULT 'pendiente', error TEXT,
    intentos INTEGER NOT NULL DEFAULT 0, tomado_en TIMESTAMPTZ, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), enviado_en TIMESTAMPTZ);`;
  await sql`CREATE INDEX IF NOT EXISTS tk_salida_estado_idx ON tk_salida (estado, id);`;
  await sql`ALTER TABLE tk_salida ADD COLUMN IF NOT EXISTS adjuntos JSONB;`; // ids de tk_adjuntos que viajan con el correo
  await sql`ALTER TABLE tk_salida ADD COLUMN IF NOT EXISTS nombre_remitente TEXT;`; // nombre que ve el cliente como remitente (según la tiquetera)
  await sql`ALTER TABLE tk_salida ADD COLUMN IF NOT EXISTS cc TEXT;`; // "Con copia" (separados por coma)
  await sql`ALTER TABLE tk_salida ADD COLUMN IF NOT EXISTS acuse BOOLEAN NOT NULL DEFAULT false;`; // acuse de recibo automático (ver lib/tickets-correo.js)
  // Adjuntos guardados en la propia base (bytea): sin servicio de archivos aparte. Tope por archivo: ver MAX_ADJUNTO_BYTES.
  await sql`CREATE TABLE IF NOT EXISTS tk_adjuntos (
    id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, evento_id INTEGER REFERENCES tk_eventos(id) ON DELETE SET NULL,
    nombre TEXT NOT NULL, mime TEXT, bytes INTEGER NOT NULL, contenido BYTEA NOT NULL, autor_nombre TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE INDEX IF NOT EXISTS tk_adjuntos_ticket_idx ON tk_adjuntos (ticket_id);`;
  // Adjuntos copiados desde Zoho Desk (ver lib/tickets-zoho.js): el id de Zoho evita copiar dos veces el mismo archivo.
  await sql`ALTER TABLE tk_adjuntos ADD COLUMN IF NOT EXISTS zoho_adjunto_id TEXT;`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS tk_adjuntos_zoho_idx ON tk_adjuntos (ticket_id, zoho_adjunto_id) WHERE zoho_adjunto_id IS NOT NULL;`;
  await sql`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS zoho_adjuntos_en TIMESTAMPTZ;`;
  await sql`CREATE TABLE IF NOT EXISTS tk_config (clave TEXT PRIMARY KEY, valor TEXT NOT NULL, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE INDEX IF NOT EXISTS tk_os_numero_idx ON tk_ordenes_servicio (numero_os);`;
  await sql`ALTER TABLE tk_ordenes_servicio ADD COLUMN IF NOT EXISTS ficha JSONB;`; // ficha de ingreso completa (formulario paso a paso de la orden de servicio)
  // Boletas y facturas de la orden, o el motivo por el que no se cobró (ver lib/tickets-os-documentos.js).
  await sql`ALTER TABLE tk_ordenes_servicio ADD COLUMN IF NOT EXISTS documentos JSONB;`;
  await sql`ALTER TABLE tk_ordenes_servicio ADD COLUMN IF NOT EXISTS sin_cobro TEXT;`;
  // Catálogo inicial con los códigos SER más usados en Zoho (nombre según el análisis del historial; sin precio: se completa en "Catálogo de servicios").
  const { rows: hay } = await sql`SELECT 1 FROM tk_servicios LIMIT 1;`;
  if (!hay.length) {
    for (const [codigo, nombre] of [['SER003', 'Formateo'], ['SER009', 'Limpieza'], ['SER013', 'Cambio de pantalla'], ['SER020', 'Limpieza'], ['SER038', 'Reparación de bisagra']]) {
      await sql.query('INSERT INTO tk_servicios (codigo, nombre) VALUES ($1, $2) ON CONFLICT DO NOTHING', [codigo, nombre]);
    }
  }
}

// ---------------- Listas editables y plantillas de WhatsApp ----------------
// Los motivos de postventa y los tipos de producto son listas cerradas, pero el equipo las puede ajustar (Configuración). Nunca se borra un ítem (los tickets
// antiguos lo siguen usando): se desactiva. `LISTAS` se refresca desde la base como máximo una vez por minuto en cada instancia.
export let LISTAS = { motivos: MOTIVOS_POSTVENTA.map((m) => ({ ...m, activo: true })), tipos: TIPOS_PRODUCTO.map((m) => ({ ...m, activo: true })) };
let _listasHasta = 0;
function slug(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40); }
export async function cargarListas(sql, forzar = false) {
  if (!forzar && Date.now() < _listasHasta) return LISTAS;
  const { rows } = await sql.query(`SELECT valor FROM tk_config WHERE clave = 'listas'`);
  if (rows[0]) { try { const v = JSON.parse(rows[0].valor); if (Array.isArray(v.motivos) && Array.isArray(v.tipos)) LISTAS = v; } catch { /* se queda con las de fábrica */ } }
  _listasHasta = Date.now() + 60000;
  return LISTAS;
}
// Une lo que llega de la pantalla con lo guardado: se conservan las claves existentes, los ítems nuevos reciben una clave a partir de su nombre.
function fusionarLista(actual, nueva) {
  const out = []; const usadas = new Set();
  for (const x of Array.isArray(nueva) ? nueva : []) {
    const etiqueta = texto(x.etiqueta, 80); if (!etiqueta) continue;
    let clave = actual.some((a) => a.clave === x.clave) && !usadas.has(x.clave) ? x.clave : null;
    if (!clave) {
      const base = slug(etiqueta) || 'otro';
      clave = base;
      for (let i = 2; usadas.has(clave) || actual.some((a) => a.clave === clave); i++) clave = `${base}_${i}`;
    }
    usadas.add(clave); out.push({ clave, etiqueta, activo: x.activo !== false });
  }
  // lo que existía y no vino se conserva desactivado (los tickets viejos lo usan)
  for (const a of actual) if (!usadas.has(a.clave)) out.push({ ...a, activo: false });
  return out;
}
export async function guardarListas(sql, b, autor) {
  await cargarListas(sql, true);
  const motivos = fusionarLista(LISTAS.motivos, b.motivos), tipos = fusionarLista(LISTAS.tipos, b.tipos);
  if (!motivos.some((x) => x.activo) || !tipos.some((x) => x.activo)) return { error: 'Cada lista necesita al menos una opción activa', status: 400 };
  await sql.query(`INSERT INTO tk_config (clave, valor, actualizado_por) VALUES ('listas', $1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
    [JSON.stringify({ motivos, tipos }), autor?.nombre ?? null]);
  LISTAS = { motivos, tipos }; _listasHasta = Date.now() + 60000;
  return { ok: true };
}
export const PLANTILLAS_WA_DEFECTO = {
  lead: 'Hola {nombre}, te escribimos de IndexStore por tu consulta{producto}. ¿En qué podemos ayudarte?',
  postventa: 'Hola {nombre}, te escribimos de IndexStore por tu solicitud de postventa{pedido}.',
  servicio_tecnico: 'Hola {nombre}, te escribimos de IndexStore por tu equipo{orden} en servicio técnico.',
  soporte_ti: 'Hola {nombre}, te escribimos de IndexPro por tu solicitud de soporte.',
  por_retirar: 'Hola {nombre}, tu equipo{orden} está listo para retirar en IndexStore. Te esperamos con tu orden de servicio y tu documento de identidad.',
};
export async function leerPlantillasWa(sql) {
  const { rows } = await sql.query(`SELECT valor FROM tk_config WHERE clave = 'plantillas_wa'`);
  let g = {}; try { g = rows[0] ? JSON.parse(rows[0].valor) : {}; } catch { g = {}; }
  const out = {}; for (const k of Object.keys(PLANTILLAS_WA_DEFECTO)) out[k] = typeof g[k] === 'string' && g[k].trim() ? g[k] : PLANTILLAS_WA_DEFECTO[k];
  return out;
}
export async function guardarPlantillasWa(sql, b, autor) {
  const out = {};
  for (const k of Object.keys(PLANTILLAS_WA_DEFECTO)) { const v = textoLargo(b[k], 600); out[k] = v || PLANTILLAS_WA_DEFECTO[k]; }
  await sql.query(`INSERT INTO tk_config (clave, valor, actualizado_por) VALUES ('plantillas_wa', $1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`, [JSON.stringify(out), autor?.nombre ?? null]);
  return { ok: true, plantillas: out };
}

// ---------------- Macros (respuestas guardadas, "Aplicar macro" de Zoho) ----------------
// Lista [{ id, nombre, texto }] en tk_config; el texto admite {nombre}, {producto}, {pedido} y {orden} como las plantillas de WhatsApp.
export async function leerMacros(sql) {
  const { rows } = await sql.query(`SELECT valor FROM tk_config WHERE clave = 'macros'`);
  try { const l = rows[0] ? JSON.parse(rows[0].valor) : []; return Array.isArray(l) ? l : []; } catch { return []; }
}
export async function guardarMacros(sql, lista, autor) {
  if (!Array.isArray(lista)) return { error: 'Lista de macros no válida', status: 400 };
  const out = [];
  for (const m of lista.slice(0, 50)) {
    const nombre = texto(m && m.nombre, 80), cuerpo = textoLargo(m && m.texto, 2000);
    if (nombre && cuerpo) out.push({ id: String((m && m.id) || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || Math.random().toString(36).slice(2, 10), nombre, texto: cuerpo });
  }
  await sql.query(`INSERT INTO tk_config (clave, valor, actualizado_por) VALUES ('macros', $1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`, [JSON.stringify(out), autor?.nombre ?? null]);
  return { ok: true, macros: out };
}

// ---------------- Respuestas rápidas (textos listos para contestarle al cliente, botón "Respuesta rápida") ----------------
// Lista [{ id, nombre, tipo, texto }] en tk_config. `tipo` = tiquetera en la que se ofrece ('' = todas). Admite las mismas variables que las macros.
// Mientras nadie la haya guardado se ofrece la lista inicial; una vez guardada manda lo guardado (aunque quede vacía).
export const RESPUESTAS_RAPIDAS_INICIALES = [{
  id: 'devolucion_dinero', nombre: 'Devolución de dinero realizada', tipo: 'postventa',
  texto: 'Buenas tardes Estimado/a\n\nSe realiza devolución de dinero y se adjunta comprobante al correo y ticket\nLamentamos la demora en este proceso.\nQuedamos atento a sus comentarios.\n\nAtte. Equipo de Postventa\nIndexStore.cl',
}];
export async function leerRespuestasRapidas(sql) {
  const { rows } = await sql.query(`SELECT valor FROM tk_config WHERE clave = 'respuestas_rapidas'`);
  if (!rows[0]) return RESPUESTAS_RAPIDAS_INICIALES;
  try { const l = JSON.parse(rows[0].valor); return Array.isArray(l) ? l : []; } catch { return []; }
}
export async function guardarRespuestasRapidas(sql, lista, autor) {
  if (!Array.isArray(lista)) return { error: 'Lista de respuestas rápidas no válida', status: 400 };
  const out = [];
  for (const m of lista.slice(0, 50)) {
    const nombre = texto(m && m.nombre, 80), cuerpo = textoLargo(m && m.texto, 2000);
    if (nombre && cuerpo) out.push({ id: String((m && m.id) || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || Math.random().toString(36).slice(2, 10), nombre, tipo: TIPOS.includes(m.tipo) ? m.tipo : '', texto: cuerpo });
  }
  await sql.query(`INSERT INTO tk_config (clave, valor, actualizado_por) VALUES ('respuestas_rapidas', $1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`, [JSON.stringify(out), autor?.nombre ?? null]);
  return { ok: true, respuestasRapidas: out };
}
export async function guardarResolucion(sql, id, valor, autor) {
  const v = textoLargo(valor, 4000) || null;
  const { rows } = await sql.query('UPDATE tickets SET resolucion = $2, actualizado_en = now() WHERE id = $1 RETURNING id', [id, v]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: v ? 'Resolución actualizada' : 'Resolución borrada' });
  return { ok: true };
}

// ---------------- Servicios, condiciones y búsqueda de clientes ----------------
// Términos y condiciones que IndexStore ya envía en sus órdenes de servicio de Zoho Desk (copiados de una orden real, ago-2026). Se pueden editar en Configuración.
export const CONDICIONES_OS_DEFECTO = [
  'TÉRMINOS Y CONDICIONES (INDEXSTORE)',
  'INVENTARIO ADJUNTO: El cliente valida este inventario; no se aceptan reclamos por faltantes o daños físicos tras el retiro.',
  'RESPALDO Y PRIVACIDAD: Es responsabilidad exclusiva del cliente respaldar sus datos. IndexStore NO manipula ni accede a la información del usuario, salvo consentimiento previo y explícito para fines de recuperación o respaldo solicitado. No nos responsabilizamos por pérdida de información bajo ninguna circunstancia.',
  'INTERVENCIONES PREVIAS: El cliente tiene la obligación de declarar si el computador ha sido intervenido, reparado o manipulado previamente por terceros o por el mismo usuario. En caso de omitir esta información y detectarse rastros de intervenciones anteriores (ej: limpiezas con químicos inadecuados, soldaduras, piezas adaptadas), IndexStore declina toda responsabilidad por fallas derivadas o colaterales que surjan durante o después del servicio.',
  'RIESGOS: Se aceptan riesgos inherentes en reparaciones de microelectrónica o manipulación de piezas fatigadas.',
  'GARANTÍA: 6 meses solo sobre la reparación específica. Sellos rotos anulan garantía.',
  'ABANDONO: Equipos no retirados en 15 días desde el aviso de término generarán un cobro por acopio de $1.000 diarios. Transcurridos 365 días, se considerarán legalmente abandonados (Art. 42 Ley 19.496).',
].join('\n\n');
export async function listarServicios(sql, { soloActivos = true } = {}) {
  const { rows } = await sql.query(`SELECT codigo, nombre, precio_clp, tiempo_estimado_h, activo FROM tk_servicios ${soloActivos ? 'WHERE activo = true' : ''} ORDER BY codigo`);
  return rows;
}
export async function guardarServicio(sql, b) {
  const codigo = String(b.codigo || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
  const nombre = texto(b.nombre, 120);
  if (!codigo || !nombre) return { error: 'Falta el código o el nombre del servicio', status: 400 };
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
  await sql.query(
    `INSERT INTO tk_servicios (codigo, nombre, precio_clp, tiempo_estimado_h, activo) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre, precio_clp = EXCLUDED.precio_clp, tiempo_estimado_h = EXCLUDED.tiempo_estimado_h, activo = EXCLUDED.activo`,
    [codigo, nombre, num(b.precio_clp) == null ? null : Math.round(num(b.precio_clp)), num(b.tiempo_estimado_h), b.activo !== false]);
  return { ok: true };
}
export async function leerCondicionesOS(sql) {
  const { rows } = await sql.query(`SELECT valor FROM tk_config WHERE clave = 'condiciones_os'`);
  return rows[0]?.valor || CONDICIONES_OS_DEFECTO;
}
export async function guardarCondicionesOS(sql, valor, autor) {
  const v = textoLargo(valor, 3000);
  if (!v) return { error: 'Las condiciones no pueden quedar vacías', status: 400 };
  await sql.query(`INSERT INTO tk_config (clave, valor, actualizado_por) VALUES ('condiciones_os', $1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`, [v, autor?.nombre ?? null]);
  return { ok: true };
}
// RUT sin puntos ni espacios, con guion y K en mayúscula: 12.345.678-k -> 12345678-K.
export function normalizarRut(valor) {
  const t = String(valor ?? '').replace(/[^0-9kK]/g, '').toUpperCase();
  return t.length >= 2 ? t.slice(0, -1) + '-' + t.slice(-1) : (t || null);
}
// Búsqueda del mesón: por RUT, teléfono, correo o nombre.
export async function buscarClientes(sql, q) {
  const busca = String(q || '').trim().slice(0, 80);
  if (busca.length < 3) return [];
  const rut = normalizarRut(busca); const dig = busca.replace(/\D/g, '');
  const { rows } = await sql.query(
    `SELECT id, rut, nombre, email, telefono FROM tk_clientes
     WHERE ($1::text IS NOT NULL AND length($1) >= 4 AND rut = $1) OR ($2::text <> '' AND length($2) >= 6 AND telefono9 LIKE $3) OR email ILIKE $4 OR nombre ILIKE $4
     ORDER BY id DESC LIMIT 8`,
    [rut, dig, '%' + dig.slice(-9) + '%', '%' + busca.replace(/[%_\\]/g, (m) => '\\' + m) + '%']);
  return rows;
}

// ---------------- Adjuntos ----------------
// Vercel limita el cuerpo de una petición a 4,5 MB y el archivo viaja en base64 (+33%): 3 MB reales es el máximo seguro.
// La página reduce las fotos antes de subirlas.
export const MAX_ADJUNTO_BYTES = 3 * 1024 * 1024;
const MIME_INLINE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'];
export async function agregarAdjunto(sql, id, { nombre, mime, datos }, autor) {
  const n = String(nombre || 'archivo').replace(/[\\/\r\n"]/g, '_').slice(0, 150);
  const b64 = String(datos || '').replace(/^data:[^,]*,/, '');
  if (!b64) return { error: 'Falta el archivo', status: 400 };
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return { error: 'El archivo está vacío', status: 400 };
  if (buf.length > MAX_ADJUNTO_BYTES) return { error: 'El archivo pesa más de 3 MB', status: 413 };
  const { rows } = await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1 RETURNING id', [id]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  const m = MIME_INLINE.includes(String(mime)) ? String(mime) : 'application/octet-stream';
  const { rows: ev } = await sql.query(
    `INSERT INTO tk_eventos (ticket_id, tipo, autor_id, autor_nombre, contenido) VALUES ($1, 'adjunto', $2, $3, $4) RETURNING id`, [id, autor?.id ?? null, autor?.nombre ?? null, n]);
  const { rows: ad } = await sql.query('INSERT INTO tk_adjuntos (ticket_id, evento_id, nombre, mime, bytes, contenido, autor_nombre) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    [id, ev[0].id, n, m, buf.length, buf, autor?.nombre ?? null]);
  return { ok: true, adjuntoId: ad[0].id };
}
export async function leerAdjunto(sql, adjuntoId) {
  const { rows } = await sql.query('SELECT nombre, mime, contenido FROM tk_adjuntos WHERE id = $1', [adjuntoId]);
  return rows[0] || null;
}
export function esMimeInline(m) { return MIME_INLINE.includes(m); }

// PDF de la orden de servicio ("Orden de Servicio N°XXXX.pdf"): toda orden de Servicio técnico lo lleva adjunto en su ticket.
// Si ya había uno (regeneración) se reemplaza, así no quedan copias viejas. Es secundario: si falla, la orden igual queda creada.
export async function adjuntarPdfOrden(sql, ticketId, autor = null) {
  const d = await leerTicket(sql, ticketId);
  if (!d || d.tipo !== 'servicio_tecnico' || !d.orden) return { error: 'El ticket no es una orden de servicio técnico', status: 400 };
  const o = d.orden;
  const firmaId = o.ficha && o.ficha.firma_adjunto_id;
  const { rows: imgs } = await sql.query(
    `SELECT id, nombre, contenido FROM tk_adjuntos WHERE ticket_id = $1 AND (id = $2 OR nombre ~ '^Equipo [0-9]+\\.') ORDER BY id`, [ticketId, firmaId || 0]);
  const firma = imgs.find((a) => a.id === firmaId)?.contenido || null;
  const fotos = imgs.filter((a) => a.id !== firmaId).map((a) => a.contenido);
  const servicios = await listarServicios(sql, { soloActivos: false });
  const buf = await generarPdfOrden({
    numeroOs: o.numero_os, creado: d.creado_en, cliente: d.cliente || {}, orden: o, ficha: o.ficha || null,
    servicioNombre: servicios.find((x) => x.codigo === o.servicio_codigo)?.nombre || '', condiciones: await leerCondicionesOS(sql), firma, fotos,
  });
  const nombre = `Orden de Servicio N°${o.numero_os}.pdf`;
  const { rows: previos } = await sql.query('SELECT id, evento_id FROM tk_adjuntos WHERE ticket_id = $1 AND nombre = $2', [ticketId, nombre]);
  for (const p of previos) { await sql.query('DELETE FROM tk_adjuntos WHERE id = $1', [p.id]); if (p.evento_id) await sql.query('DELETE FROM tk_eventos WHERE id = $1', [p.evento_id]); }
  const a = await agregarAdjunto(sql, ticketId, { nombre, mime: 'application/pdf', datos: buf.toString('base64') }, autor);
  return a.error ? a : { ok: true, nombre, bytes: buf.length };
}

// ---------------- Clientes ----------------
// Busca por email o por los últimos 9 dígitos del teléfono; si no existe lo crea. Completa los datos que le falten a un cliente existente.
export async function buscarOCrearCliente(sql, d) {
  const email = normalizarEmail(d.email);
  const telefono = normalizarTelefono(d.telefono);
  const tel9 = telefono ? ultimos9(telefono) : '';
  const nombre = texto(d.nombre, 200);
  const rut = normalizarRut(texto(d.rut, 20));
  if (!email && !tel9 && !nombre && !rut) return null;
  let fila = null;
  if (email || tel9 || (rut && rut.length >= 5)) {
    const { rows } = await sql.query(
      'SELECT * FROM tk_clientes WHERE ($1::text IS NOT NULL AND email = $1) OR ($2::text <> \'\' AND telefono9 = $2) OR ($3::text IS NOT NULL AND rut = $3) ORDER BY id LIMIT 1',
      [email, tel9, rut && rut.length >= 5 ? rut : null]);
    fila = rows[0] || null;
  }
  if (fila) {
    const { rows } = await sql.query(
      `UPDATE tk_clientes SET nombre = COALESCE(nombre, $2), email = COALESCE(email, $3), telefono = COALESCE(telefono, $4), telefono9 = COALESCE(NULLIF(telefono9, ''), $5),
              rut = COALESCE(rut, $6) WHERE id = $1 RETURNING *`,
      [fila.id, nombre, email, telefono, tel9 || null, rut]);
    return rows[0];
  }
  const { rows } = await sql.query(
    'INSERT INTO tk_clientes (nombre, email, telefono, telefono9, rut) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [nombre, email, telefono, tel9 || null, rut]);
  return rows[0];
}

// ---------------- Eventos ----------------
export async function registrarEvento(sql, ticketId, { tipo, autor, contenido = null, estadoAnterior = null, estadoNuevo = null }) {
  await sql.query(
    'INSERT INTO tk_eventos (ticket_id, tipo, autor_id, autor_nombre, contenido, estado_anterior, estado_nuevo) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [ticketId, tipo, autor?.id ?? null, autor?.nombre ?? null, contenido, estadoAnterior, estadoNuevo]);
}

// ---------------- Crear ----------------
// Punto único de entrada de todo ticket (formularios, webhooks, ingreso manual). Valida, busca o crea el cliente y registra el origen.
// `datos`: { tipo, cliente: {nombre,email,telefono,rut}, asunto, descripcion, prioridad, origen, agente_id, lead:{...}, postventa:{...} }
export async function crearTicket(sql, datos, autor = null) {
  const tipo = entre(datos.tipo, TIPOS);
  if (!tipo) return { error: 'Tipo de ticket no válido', status: 400 };
  await cargarListas(sql);
  const origen = entre(datos.origen, ORIGENES, 'manual');
  const c = datos.cliente || {};
  const cliente = await buscarOCrearCliente(sql, c);
  const asunto = texto(datos.asunto, 200) || (tipo === 'lead' ? `Consulta de ${cliente?.nombre || 'cliente'}` : tipo === 'servicio_tecnico' ? 'Orden de servicio' : tipo === 'soporte_ti' ? 'Solicitud de soporte' : null);
  if (!asunto) return { error: 'Falta el asunto del ticket', status: 400 };
  const prioridad = entre(datos.prioridad, PRIORIDADES, 'media');
  const agenteId = Number.isInteger(Number(datos.agente_id)) && Number(datos.agente_id) > 0 ? Number(datos.agente_id) : null;
  const { rows } = await sql.query(
    `INSERT INTO tickets (tipo, estado, prioridad, cliente_id, agente_id, origen, asunto, descripcion, zoho_ticket_id, creado_en)
     VALUES ($1, 'abierto', $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now())) RETURNING *`,
    [tipo, prioridad, cliente?.id ?? null, agenteId, origen, asunto, textoLargo(datos.descripcion, 6000),texto(datos.zoho_ticket_id, 40), datos.creado_en || null]);
  const t = rows[0];
  if (tipo === 'lead') {
    const l = datos.lead || {};
    await sql.query(
      'INSERT INTO tk_leads (ticket_id, producto_interes, origen_detalle, canal_contacto, shopify_checkout_id, monto_estimado, atribucion) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)',
      [t.id, texto(l.producto_interes, 200), entre(l.origen_detalle, ORIGENES, origen), entre(l.canal_contacto, CANALES_CONTACTO), texto(l.shopify_checkout_id, 80),
        Number.isFinite(Number(l.monto_estimado)) && l.monto_estimado !== '' && l.monto_estimado != null ? Number(l.monto_estimado) : null,
        l.atribucion && Object.keys(l.atribucion).length ? JSON.stringify(l.atribucion) : null]);
  } else if (tipo === 'postventa') {
    const p = datos.postventa || {};
    await sql.query(
      'INSERT INTO tk_postventa (ticket_id, motivo, tipo_producto, shopify_order_id, numero_pedido, numero_documento) VALUES ($1, $2, $3, $4, $5, $6)',
      [t.id, claveDe(LISTAS.motivos, p.motivo), claveDe(LISTAS.tipos, p.tipo_producto) || claveDe(LISTAS.tipos, normalizarTipoProducto(p.tipo_producto)), texto(p.shopify_order_id, 40), texto(p.numero_pedido, 40), texto(p.numero_documento, 40)]);
  }
  let numeroOs = null;
  if (tipo === 'servicio_tecnico') {
    const o = datos.orden || {};
    let servicio = texto(o.servicio_codigo, 20);
    if (servicio) { const { rows: s } = await sql.query('SELECT codigo FROM tk_servicios WHERE codigo = $1', [servicio]); servicio = s[0]?.codigo || null; }
    const entero = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Math.round(Number(v)));
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(o.fecha_entrega_estimada || '') ? o.fecha_entrega_estimada : null;
    const { rows: os } = await sql.query(
      `INSERT INTO tk_ordenes_servicio (ticket_id, numero_os, servicio_codigo, equipo_tipo, marca, modelo, numero_serie, accesorios_recibidos, motivo_ingreso, diagnostico,
         retiro_inmediato, presupuesto_clp, fecha_entrega_estimada)
       VALUES ($1, nextval('tk_os_numero_seq'), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING numero_os`,
      [t.id, servicio, texto(o.equipo_tipo, 40), texto(o.marca, 60), texto(o.modelo, 100), texto(o.numero_serie, 80), textoLargo(o.accesorios_recibidos, 500), textoLargo(o.motivo_ingreso, 2000),
        textoLargo(o.diagnostico, 2000), o.retiro_inmediato === true || o.retiro_inmediato === 'true', entero(o.presupuesto_clp), fecha]);
    numeroOs = os[0].numero_os;
    // Si no vino un asunto, se arma con el número de orden y el equipo.
    if (!datos.asunto) await sql.query('UPDATE tickets SET asunto = $2 WHERE id = $1', [t.id, `OS N° ${numeroOs} — ${[o.marca, o.modelo].map((x) => texto(x, 60)).filter(Boolean).join(' ') || 'equipo'}`]);
    t.numero_os = numeroOs;
  }
  await registrarEvento(sql, t.id, { tipo: 'cambio_estado', autor, contenido: numeroOs ? `Orden de servicio N° ${numeroOs} creada` : 'Ticket creado', estadoNuevo: 'abierto' });
  if (t.agente_id) await registrarEvento(sql, t.id, { tipo: 'asignacion', autor, contenido: 'Asignado al crear' });
  return { ok: true, ticket: t };
}

// ---------------- Cambios ----------------
const MENSAJE_FALTA_CAUSA = 'Elige la causa de la resolución antes de cerrar el ticket';

// Avisa al CLIENTE (no al responsable) que su ticket cambió de estado. Soporte TI: queda en la cola del buzón soporteti@; Servicio técnico y Postventa: se envía de
// inmediato desde soporteapp@. Nunca hace fallar el cambio de estado. `enviar` se puede inyectar (pruebas).
export async function avisarCambioEstado(sql, id, anterior, nuevo, { enviar = null } = {}) {
  try {
    const { rows } = await sql.query(
      `SELECT t.numero, t.tipo, t.asunto, t.correo_hilo, c.email, c.nombre, o.numero_os FROM tickets t
       LEFT JOIN tk_clientes c ON c.id = t.cliente_id LEFT JOIN tk_ordenes_servicio o ON o.ticket_id = t.id WHERE t.id = $1`, [id]);
    const t = rows[0];
    const destino = normalizarEmail(t?.email);
    if (!destino || esBuzonPropio(destino) || REMITENTE_AUTOMATICO.test(destino)) return { avisado: false };
    const [, firma] = FIRMA_POR_TIPO[t.tipo] || FIRMA_POR_TIPO.soporte_ti;
    const m = textoAvisoEstado({ tipo: t.tipo, numero: t.numero, numeroOs: t.numero_os, asunto: t.asunto, nombre: t.nombre, anterior: estadoDe(t.tipo, anterior), nuevo: estadoDe(t.tipo, nuevo), firma });
    if (!m) return { avisado: false };
    const enCola = t.tipo === 'soporte_ti';
    if (!enCola) {
      const envio = enviar || (await import('./mailer.js')).enviarCorreo;
      let r;
      try { r = await envio({ para: destino, asunto: m.asunto, texto: m.cuerpo, responderA: DIRECCION_SERVICIO, nombreRemitente: firma }); }
      catch (e) { r = { enviado: false, motivo: String(e.message || e) }; }
      if (!r || r.enviado === false) {
        await registrarEvento(sql, id, { tipo: 'actualizacion', autor: { id: null, nombre: 'Aviso al cliente' }, contenido: `No se pudo avisar el cambio de estado a ${destino}${r?.motivo ? ': ' + String(r.motivo).slice(0, 200) : ''}` });
        return { avisado: false };
      }
    }
    // Se anota como actividad y no como "contacto con cliente": un aviso automático no es una respuesta del equipo.
    const { rows: ev } = await sql.query(
      `INSERT INTO tk_eventos (ticket_id, tipo, autor_nombre, contenido) VALUES ($1, 'actualizacion', 'Aviso al cliente', $2) RETURNING id`,
      [id, `Cambio de estado avisado por correo a ${destino}`]);
    await sql.query(
      `INSERT INTO tk_salida (ticket_id, evento_id, para, asunto, cuerpo, hilo, autor_nombre, nombre_remitente, estado, intentos, enviado_en)
       VALUES ($1, $2, $3, $4, $5, $6, 'Aviso al cliente', $7, $8, $9, $10)`,
      [id, ev[0].id, destino, m.asunto, m.cuerpo, t.correo_hilo || null, firma, enCola ? 'pendiente' : 'enviado', enCola ? 0 : 1, enCola ? null : new Date().toISOString()]);
    return { avisado: true };
  } catch (e) {
    console.warn('[tickets] aviso de cambio de estado:', e.message);
    return { avisado: false };
  }
}

export async function cambiarEstado(sql, id, nuevo, autor, { canal = null, nota = null, causa = null, sinCobro = null, enviar = null } = {}) {
  const { rows } = await sql.query('SELECT * FROM tickets WHERE id = $1', [id]);
  const t = rows[0];
  if (!t) return { error: 'Ticket no encontrado', status: 404 };
  const est = estadoDe(t.tipo, nuevo);
  if (!est) return { error: 'Estado no válido para este tipo de ticket', status: 400 };
  if (t.estado === nuevo) return { ok: true, ticket: t, sinCambio: true };
  if (t.tipo === 'lead' && nuevo === 'cerrado_contactado') {
    const canalOk = entre(canal, CANALES_CONTACTO);
    if (!canalOk) return { error: 'Indica por qué canal se contactó (WhatsApp, correo o teléfono)', status: 400 };
    await sql.query('UPDATE tk_leads SET canal_contacto = $2 WHERE ticket_id = $1', [id, canalOk]);
  }
  // Postventa: para cerrar hay que decir la causa (la que ya tenga, la de Zoho o la que venga en la petición). "Abandonado" no la pide.
  if (t.tipo === 'postventa' && nuevo === 'cerrado') {
    const { rows: pv } = await sql.query('SELECT causa, resumen_resolucion FROM tk_postventa WHERE ticket_id = $1', [id]);
    const elegida = claveValida(CAUSAS, causa);
    if (!elegida && !causaDe(pv[0])) return { error: MENSAJE_FALTA_CAUSA, status: 400 };
    await sql.query(`INSERT INTO tk_postventa (ticket_id) VALUES ($1) ON CONFLICT (ticket_id) DO NOTHING`, [id]);
    await sql.query(`UPDATE tk_postventa SET causa = COALESCE($2, causa), etapa = CASE WHEN etapa IS NULL THEN NULL ELSE 'resuelta' END WHERE ticket_id = $1`, [id, elegida]);
  }
  // Orden de servicio: para entregar o cerrar hay que tener la boleta o factura, o decir por qué no se cobró.
  if (t.tipo === 'servicio_tecnico' && ESTADOS_QUE_EXIGEN_DOCUMENTO.includes(nuevo)) {
    const cobro = await leerCobroOrden(sql, id);
    if (cobro) {
      if (faltaDocumento(cobro, sinCobro)) return { error: MENSAJE_FALTA_DOCUMENTO, status: 400 };
      if (motivoSinCobro(sinCobro) && !(cobro.documentos || []).length) await sql.query('UPDATE tk_ordenes_servicio SET sin_cobro = $2 WHERE ticket_id = $1', [id, sinCobro]);
    }
  }
  const { rows: r2 } = await sql.query(
    `UPDATE tickets SET estado = $2, actualizado_en = now(), ultimo_movimiento_en = now(), cerrado_en = CASE WHEN $3 THEN COALESCE(cerrado_en, now()) ELSE NULL END
     WHERE id = $1 RETURNING *`, [id, nuevo, !!est.cierra]);
  // Orden de servicio: la fecha de entrega queda al marcarla "Entregado" y se borra si se reabre.
  if (t.tipo === 'servicio_tecnico') {
    await sql.query(`UPDATE tk_ordenes_servicio SET fecha_entrega = CASE WHEN $2 THEN (now() AT TIME ZONE 'America/Santiago')::date ELSE NULL END WHERE ticket_id = $1`, [id, nuevo === 'entregado']);
  }
  await registrarEvento(sql, id, { tipo: 'cambio_estado', autor, contenido: texto(nota, 1000), estadoAnterior: t.estado, estadoNuevo: nuevo });
  const aviso = await avisarCambioEstado(sql, id, t.estado, nuevo, { enviar });
  return { ok: true, ticket: r2[0], clienteAvisado: aviso.avisado };
}

export async function asignarAgente(sql, id, agenteId, autor) {
  const { rows } = await sql.query('SELECT id, agente_id FROM tickets WHERE id = $1', [id]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  let nombre = 'Sin asignar';
  if (agenteId != null) {
    const { rows: u } = await sql.query('SELECT id, COALESCE(NULLIF(nombre, \'\'), email) AS nombre FROM usuarios WHERE id = $1 AND activo = true', [agenteId]);
    if (!u[0]) return { error: 'Agente no válido', status: 400 };
    nombre = u[0].nombre;
  }
  if ((rows[0].agente_id ?? null) === (agenteId ?? null)) return { ok: true, sinCambio: true };
  const { rows: r2 } = await sql.query('UPDATE tickets SET agente_id = $2, actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1 RETURNING *', [id, agenteId]);
  await registrarEvento(sql, id, { tipo: 'asignacion', autor, contenido: agenteId == null ? 'Asignación quitada' : `Asignado a ${nombre}` });
  return { ok: true, ticket: r2[0] };
}

export async function agregarComentario(sql, id, contenido, autor, tipo = 'comentario_interno') {
  const c = textoLargo(contenido, 4000);
  if (!c) return { error: 'El comentario está vacío', status: 400 };
  const { rows } = await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1 RETURNING id', [id]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  await registrarEvento(sql, id, { tipo: entre(tipo, ['comentario_interno', 'contacto_cliente'], 'comentario_interno'), autor, contenido: c });
  return { ok: true };
}

// Respuesta por correo al cliente de un ticket de Soporte TI. NO se envía desde el servidor: queda en cola (tk_salida) y el Google Apps Script instalado en el buzón de
// soporteti@indexpro.cl la manda desde esa cuenta (así el cliente la ve como un correo normal de soporteti@ y sus respuestas vuelven al ticket). Sale en hasta ~1 minuto.
// Sirve para todas las tiqueteras (Soporte TI, Servicio técnico, Postventa, Lead). Puede llevar archivos adjuntos del propio ticket (por ejemplo el PDF de la orden de servicio):
// `adjuntos` = ids de tk_adjuntos: hasta MAX_ADJUNTOS_CORREO archivos y MAX_ADJUNTOS_CORREO_BYTES entre todos. Brevo acepta 20 MB por mensaje y los archivos
// viajan en base64 (+37 %); Gmail (Soporte TI) acepta 25 MB. La página usa los mismos topes (public/tickets.html).
export const MAX_ADJUNTOS_CORREO = 30;
export const MAX_ADJUNTOS_CORREO_BYTES = 14 * 1024 * 1024;
const FIRMA_POR_TIPO = { soporte_ti: ['Soporte TI', 'Soporte TI · IndexPro'], servicio_tecnico: ['Servicio Técnico', 'Servicio Técnico · IndexStore'], postventa: ['Postventa', 'Postventa · IndexStore'], lead: ['Ventas', 'IndexStore'] };
// Desde qué correo habla cada tiquetera con el cliente (y a cuál responde él): SOLO Soporte TI usa soporteti@indexpro.cl; todas las demás usan soporteapp@indexstore.cl.
export const DIRECCION_SOPORTE_TI = 'soporteti@indexpro.cl';
export const DIRECCION_SERVICIO = 'soporteapp@indexstore.cl';
export const direccionDeTipo = (tipo) => (tipo === 'soporte_ti' ? DIRECCION_SOPORTE_TI : DIRECCION_SERVICIO);
// "Con copia". Los buzones propios nunca van en copia (el correo volvería a entrar como si fuera del cliente).
export const MAX_CORREOS_COPIA = 10;
export const esBuzonPropio = (e) => e === DIRECCION_SOPORTE_TI || e === DIRECCION_SERVICIO || e.endsWith('@indexpro.zohodesk.com');
// Direcciones que aparecen en una cabecera de correo ("Nombre <a@b.cl>, c@d.cl"): únicas y en minúsculas.
export function correosEn(valor) { return [...new Set(String(valor ?? '').toLowerCase().match(/[^\s<>()\[\],;:"']+@[^\s<>()\[\],;:"'@]+\.[^\s<>()\[\],;:"']+/g) || [])]; }
// Lo que la persona escribe en "Con copia": correos separados por coma o punto y coma. Si algo no es un correo se avisa (no se descarta en silencio).
function leerCopias(valor, destino) {
  const lista = [];
  for (const pieza of String(valor ?? '').split(/[;,]+/).map((s) => s.trim()).filter(Boolean)) {
    const e = normalizarEmail(pieza.match(/<([^>]*)>/)?.[1] ?? pieza);
    if (!e) return { error: `«${pieza.slice(0, 80)}» no es un correo válido en "Con copia"` };
    if (e !== destino && !esBuzonPropio(e) && !lista.includes(e)) lista.push(e);
  }
  if (lista.length > MAX_CORREOS_COPIA) return { error: `Máximo ${MAX_CORREOS_COPIA} correos en "Con copia"` };
  return { lista };
}
// Soporte TI: NO se envía desde el servidor, queda en cola (tk_salida) y el Apps Script del buzón soporteti@ lo manda (así sale desde esa cuenta, en su hilo de Gmail).
// Las demás tiqueteras: se envía de inmediato por el servidor de correo del ERP desde soporteapp@indexstore.cl (con Reply-To a esa misma dirección); si falla, no se guarda nada y se avisa.
// `enviar` se puede inyectar (pruebas); por defecto es lib/mailer.js.
export async function encolarRespuesta(sql, ticketId, { texto, para, cc, asunto, adjuntos }, autor, { enviar = null } = {}) {
  const { rows } = await sql.query(
    `SELECT t.id, t.numero, t.tipo, t.asunto, t.correo_hilo, c.email FROM tickets t LEFT JOIN tk_clientes c ON c.id = t.cliente_id WHERE t.id = $1`, [ticketId]);
  const t = rows[0];
  if (!t) return { error: 'Ticket no encontrado', status: 404 };
  const destino = normalizarEmail(para || t.email);
  if (!destino) return { error: 'El cliente no tiene un correo válido: escribe el destinatario', status: 400 };
  const cuerpo = textoLargo(texto, 8000);
  if (!cuerpo) return { error: 'El mensaje está vacío', status: 400 };
  // "Con copia": en Soporte TI la envía el script del buzón; en las demás tiqueteras, el servidor de correo del ERP.
  const leidas = leerCopias(cc, destino);
  if (leidas.error) return { error: leidas.error, status: 400 };
  const copias = leidas.lista;
  const marca = `[#${t.numero}]`;
  let asuntoFinal = texto_(asunto, 200) || `Re: ${String(t.asunto || 'Solicitud de soporte').replace(/^(?:re|rv|fw|fwd)\s*:\s*/gi, '').trim()}`;
  if (!asuntoFinal.includes(marca)) asuntoFinal = `${asuntoFinal} ${marca}`.slice(0, 220); // el N° en el asunto une la respuesta del cliente a este ticket aunque se pierda el hilo
  const [areaCorta, areaFirma] = FIRMA_POR_TIPO[t.tipo] || FIRMA_POR_TIPO.soporte_ti;
  const firma = `\n\n--\n${autor?.nombre || areaCorta}\n${areaFirma}`;
  // Adjuntos: solo archivos de este mismo ticket.
  const ids = [...new Set((Array.isArray(adjuntos) ? adjuntos : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length > MAX_ADJUNTOS_CORREO) return { error: `Máximo ${MAX_ADJUNTOS_CORREO} archivos por correo: quita alguno`, status: 400 };
  let nombresAdj = [];
  let adjuntosListos = [];
  if (ids.length) {
    const { rows: ad } = await sql.query('SELECT id, nombre, mime, bytes FROM tk_adjuntos WHERE ticket_id = $1 AND id = ANY($2::int[]) ORDER BY id', [ticketId, ids]);
    if (ad.length !== ids.length) return { error: 'Alguno de los archivos elegidos ya no está en el ticket', status: 400 };
    if (ad.reduce((s, a) => s + Number(a.bytes || 0), 0) > MAX_ADJUNTOS_CORREO_BYTES) return { error: 'Los archivos elegidos pesan más de 14 MB en total: elige menos o más livianos', status: 413 };
    nombresAdj = ad.map((a) => a.nombre);
    if (t.tipo !== 'soporte_ti') {
      // Un archivo por consulta: juntos podrían pasar del tope de respuesta de la base.
      for (const a of ad) {
        const { rows: bin } = await sql.query('SELECT contenido FROM tk_adjuntos WHERE id = $1', [a.id]);
        adjuntosListos.push({ nombre: a.nombre, tipo: a.mime, base64: Buffer.from(bin[0].contenido).toString('base64') });
      }
    }
  }
  if (t.tipo !== 'soporte_ti') {
    const envio = enviar || (await import('./mailer.js')).enviarCorreo;
    let r;
    try { r = await envio({ para: destino, cc: copias.length ? copias : undefined, asunto: asuntoFinal, texto: cuerpo + firma, responderA: DIRECCION_SERVICIO, nombreRemitente: areaFirma, adjuntos: adjuntosListos.length ? adjuntosListos : undefined }); }
    catch (e) { r = { enviado: false, motivo: String(e.message || e) }; }
    if (!r || r.enviado === false) return { error: 'No se pudo enviar el correo' + (r && r.motivo ? ': ' + String(r.motivo).slice(0, 200) : ''), status: 502 };
    const { rows: ev2 } = await sql.query(
      `INSERT INTO tk_eventos (ticket_id, tipo, autor_id, autor_nombre, contenido) VALUES ($1, 'contacto_cliente', $2, $3, $4) RETURNING id`,
      [ticketId, autor?.id ?? null, autor?.nombre ?? null, `Correo enviado a ${destino}${copias.length ? ` (con copia a ${copias.join(', ')})` : ''}\n${cuerpo}${nombresAdj.length ? `\n[Adjuntos: ${nombresAdj.join(', ')}]` : ''}`]);
    const { rows: sa2 } = await sql.query(
      `INSERT INTO tk_salida (ticket_id, evento_id, para, asunto, cuerpo, hilo, autor_nombre, adjuntos, nombre_remitente, cc, estado, intentos, enviado_en) VALUES ($1, $2, $3, $4, $5, NULL, $6, $7::jsonb, $8, $9, 'enviado', 1, now()) RETURNING id`,
      [ticketId, ev2[0].id, destino, asuntoFinal, cuerpo + firma, autor?.nombre ?? null, JSON.stringify(ids), areaFirma, copias.join(', ') || null]);
    await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1', [ticketId]);
    if (cc !== undefined) await sql.query('UPDATE tickets SET correo_cc = $2 WHERE id = $1', [ticketId, copias.join(', ') || null]);
    return { ok: true, salidaId: sa2[0].id, enviado: true };
  }
  const { rows: ev } = await sql.query(
    `INSERT INTO tk_eventos (ticket_id, tipo, autor_id, autor_nombre, contenido) VALUES ($1, 'contacto_cliente', $2, $3, $4) RETURNING id`,
    [ticketId, autor?.id ?? null, autor?.nombre ?? null, `Correo enviado a ${destino}${copias.length ? ` (con copia a ${copias.join(', ')})` : ''}\n${cuerpo}${nombresAdj.length ? `\n[Adjuntos: ${nombresAdj.join(', ')}]` : ''}`]);
  const { rows: sa } = await sql.query(
    `INSERT INTO tk_salida (ticket_id, evento_id, para, asunto, cuerpo, hilo, autor_nombre, adjuntos, nombre_remitente, cc) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10) RETURNING id`,
    [ticketId, ev[0].id, destino, asuntoFinal, cuerpo + firma, t.correo_hilo || null, autor?.nombre ?? null, JSON.stringify(ids), areaFirma, copias.join(', ') || null]);
  await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1', [ticketId]);
  // Lo que quedó en copia es lo que se propone la próxima vez (si se quitó a alguien, no vuelve solo).
  if (cc !== undefined) await sql.query('UPDATE tickets SET correo_cc = $2 WHERE id = $1', [ticketId, copias.join(', ') || null]);
  return { ok: true, salidaId: sa[0].id };
}
const texto_ = (v, max) => texto(v, max); // (texto() es el normalizador de línea de este archivo; el parámetro "texto" de encolarRespuesta lo tapa)

export async function cambiarPrioridad(sql, id, prioridad, autor) {
  const p = entre(prioridad, PRIORIDADES);
  if (!p) return { error: 'Prioridad no válida', status: 400 };
  const { rows } = await sql.query('UPDATE tickets SET prioridad = $2, actualizado_en = now() WHERE id = $1 RETURNING *', [id, p]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: `Prioridad cambiada a ${p}` });
  return { ok: true, ticket: rows[0] };
}

// Fecha de vencimiento del ticket. Acepta una fecha ISO con zona horaria, o "YYYY-MM-DDTHH:mm" (hora de Chile, como la entrega el campo de fecha del navegador).
// Vacío = sin vencimiento.
export async function cambiarVencimiento(sql, id, valor, autor) {
  const v = String(valor ?? '').trim();
  let sentencia; let param = null;
  if (!v) sentencia = 'UPDATE tickets SET vencimiento_en = NULL, actualizado_en = now() WHERE id = $1 RETURNING id';
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) { sentencia = "UPDATE tickets SET vencimiento_en = ($2::timestamp AT TIME ZONE 'America/Santiago'), actualizado_en = now() WHERE id = $1 RETURNING id"; param = v; }
  else if (!Number.isNaN(new Date(v).getTime())) { sentencia = 'UPDATE tickets SET vencimiento_en = $2::timestamptz, actualizado_en = now() WHERE id = $1 RETURNING id'; param = new Date(v).toISOString(); }
  else return { error: 'Fecha de vencimiento no válida', status: 400 };
  const { rows } = await sql.query(sentencia, param === null ? [id] : [id, param]);
  if (!rows[0]) return { error: 'Ticket no encontrado', status: 404 };
  await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: v ? 'Fecha de vencimiento actualizada' : 'Fecha de vencimiento quitada' });
  return { ok: true };
}

// Campos propios del tipo (producto de interés, motivo, pedido, etc.), editables desde el detalle.
export async function actualizarDetalle(sql, id, cambios, autor, { sinEvento = false } = {}) {
  const { rows } = await sql.query('SELECT id, tipo FROM tickets WHERE id = $1', [id]);
  const t = rows[0];
  if (!t) return { error: 'Ticket no encontrado', status: 404 };
  await cargarListas(sql);
  const c = cambios || {};
  const tiene = (k) => k in c;
  if (t.tipo === 'lead') {
    // Cada campo se actualiza solo si vino en la petición (también para vaciarlo).
    const sets = []; const vals = [id];
    const poner = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (tiene('producto_interes')) poner('producto_interes', texto(c.producto_interes, 200));
    if (tiene('canal_contacto') && entre(c.canal_contacto, CANALES_CONTACTO)) poner('canal_contacto', c.canal_contacto);
    if (sets.length) await sql.query(`UPDATE tk_leads SET ${sets.join(', ')} WHERE ticket_id = $1`, vals);
  } else if (t.tipo === 'postventa') {
    const sets = []; const vals = [id];
    const poner = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (tiene('motivo')) poner('motivo', claveDe(LISTAS.motivos, c.motivo));
    if (tiene('tipo_producto')) poner('tipo_producto', claveDe(LISTAS.tipos, c.tipo_producto));
    if (tiene('numero_pedido')) poner('numero_pedido', texto(c.numero_pedido, 40));
    if (tiene('numero_documento')) poner('numero_documento', texto(c.numero_documento, 40));
    if (tiene('resumen_resolucion')) poner('resumen_resolucion', textoLargo(c.resumen_resolucion, 2000));
    if (tiene('sku')) poner('sku', texto(c.sku, 60));
    if (tiene('revision_notas')) poner('revision_notas', textoLargo(c.revision_notas, 2000));
    const dePasos = []; // lo que cambió queda escrito en el historial
    const { rows: antes } = await sql.query('SELECT * FROM tk_postventa WHERE ticket_id = $1', [id]);
    for (const [campo, lista, nombre] of CAMPOS_LOGISTICA) {
      if (!tiene(campo)) continue;
      const v = claveValida(lista, c[campo]);
      poner(campo, v);
      if (v !== (antes[0]?.[campo] ?? null)) dePasos.push(`${nombre}: ${etiquetaDe(lista, v) || 'sin definir'}`);
    }
    const revisionNueva = ['revision_sello', 'revision_estado', 'revision_embalaje', 'revision_notas'].some((k) => tiene(k) && String(c[k] || '') !== String(antes[0]?.[k] || ''));
    if (revisionNueva) { poner('revision_por', autor?.nombre || null); sets.push('revision_en = now()'); }
    if (sets.length) await sql.query(`UPDATE tk_postventa SET ${sets.join(', ')} WHERE ticket_id = $1`, vals);
    if (dePasos.length && !sinEvento) await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: dePasos.join(' · ') });
  } else if (t.tipo === 'servicio_tecnico') {
    const entero = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Math.round(Number(v)));
    let servicio = null;
    if (tiene('servicio_codigo') && c.servicio_codigo) { const { rows: s } = await sql.query('SELECT codigo FROM tk_servicios WHERE codigo = $1', [String(c.servicio_codigo)]); servicio = s[0]?.codigo || null; }
    // Cada campo se actualiza solo si vino en la petición (también para vaciarlo); "aprobado_cliente": 'si' | 'no' | '' (pendiente).
    const sets = []; const vals = [id];
    const poner = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (tiene('servicio_codigo')) poner('servicio_codigo', servicio);
    for (const [k, max] of [['equipo_tipo', 40], ['marca', 60], ['modelo', 100], ['numero_serie', 80]]) if (tiene(k)) poner(k, texto(c[k], max));
    for (const [k, max] of [['accesorios_recibidos', 500], ['motivo_ingreso', 2000], ['diagnostico', 2000]]) if (tiene(k)) poner(k, textoLargo(c[k], max));
    if (tiene('presupuesto_clp')) poner('presupuesto_clp', entero(c.presupuesto_clp));
    if (tiene('aprobado_cliente')) poner('aprobado_cliente', c.aprobado_cliente === 'si' ? true : c.aprobado_cliente === 'no' ? false : null);
    if (tiene('retiro_inmediato')) poner('retiro_inmediato', c.retiro_inmediato === true || c.retiro_inmediato === 'true');
    if (tiene('sin_cobro')) poner('sin_cobro', motivoSinCobro(c.sin_cobro));
    if (tiene('fecha_entrega_estimada')) poner('fecha_entrega_estimada', /^\d{4}-\d{2}-\d{2}$/.test(c.fecha_entrega_estimada || '') ? c.fecha_entrega_estimada : null);
    if (sets.length) await sql.query(`UPDATE tk_ordenes_servicio SET ${sets.join(', ')} WHERE ticket_id = $1`, vals);
  }
  await sql.query('UPDATE tickets SET actualizado_en = now() WHERE id = $1', [id]);
  if (!sinEvento) await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: 'Datos del ticket actualizados' });
  return { ok: true };
}

// Edición completa del ticket (pantalla "Editar ticket", como la de Zoho Desk): tiquetera, contacto, asunto, descripción, estado, propietario, prioridad, canal (origen),
// vencimiento, resolución y los datos propios del tipo. Cada campo se cambia solo si vino en la petición. Todo se valida antes de escribir nada y queda UN registro
// en el historial con lo que cambió (además de los que ya dejan el estado, la asignación, la prioridad y el vencimiento).
// OJO: el contacto es del cliente, no del ticket: si cambia el nombre, correo o teléfono cambia en todos los tickets de ese cliente.
export async function editarTicket(sql, id, b, autor) {
  const { rows } = await sql.query(
    `SELECT t.*, c.nombre AS c_nombre, c.email AS c_email, c.telefono AS c_telefono, c.rut AS c_rut
     FROM tickets t LEFT JOIN tk_clientes c ON c.id = t.cliente_id WHERE t.id = $1`, [id]);
  const t = rows[0];
  if (!t) return { error: 'Ticket no encontrado', status: 404 };
  await cargarListas(sql);
  const c = b || {};
  const tiene = (k) => k in c;
  const cambios = [];

  // ---- Validaciones (nada se escribe hasta que todas pasan) ----
  let asunto = t.asunto;
  if (tiene('asunto')) { asunto = texto(c.asunto, 200); if (!asunto) return { error: 'El asunto no puede quedar vacío', status: 400 }; }
  let tipo = t.tipo;
  if (tiene('tipo') && c.tipo !== t.tipo) { tipo = entre(c.tipo, TIPOS); if (!tipo) return { error: 'Tiquetera no válida', status: 400 }; }
  let origen = t.origen;
  if (tiene('origen') && c.origen !== t.origen) { origen = entre(c.origen, ORIGENES); if (!origen) return { error: 'Canal no válido', status: 400 }; }
  let prioridad = t.prioridad;
  if (tiene('prioridad') && c.prioridad !== t.prioridad) { prioridad = entre(c.prioridad, PRIORIDADES); if (!prioridad) return { error: 'Prioridad no válida', status: 400 }; }
  let estado = null;
  if (tiene('estado') && c.estado) { if (!estadoDe(tipo, c.estado)) return { error: 'Ese estado no existe en la tiquetera elegida', status: 400 }; estado = c.estado; }
  if (estado === 'cerrado' && tipo === 'postventa' && t.estado !== 'cerrado' && !claveValida(CAUSAS, c.causa)) {
    const { rows: pv } = await sql.query('SELECT causa, resumen_resolucion FROM tk_postventa WHERE ticket_id = $1', [id]);
    if (!causaDe({ causa: pv[0]?.causa, resumen_resolucion: tiene('resumen_resolucion') ? c.resumen_resolucion : pv[0]?.resumen_resolucion })) return { error: MENSAJE_FALTA_CAUSA, status: 400 };
  }
  if (estado && estado !== t.estado && tipo === 'servicio_tecnico' && ESTADOS_QUE_EXIGEN_DOCUMENTO.includes(estado)) {
    if (faltaDocumento(await leerCobroOrden(sql, id), c.sin_cobro)) return { error: MENSAJE_FALTA_DOCUMENTO, status: 400 };
  }
  let agenteId; // undefined = no tocar
  if (tiene('agente_id')) {
    agenteId = c.agente_id == null || c.agente_id === '' ? null : Number(c.agente_id);
    if (agenteId !== null) { const { rows: u } = await sql.query('SELECT 1 FROM usuarios WHERE id = $1 AND activo = true', [agenteId]); if (!u[0]) return { error: 'Propietario no válido', status: 400 }; }
  }
  if (tiene('vencimiento')) {
    const v = String(c.vencimiento ?? '').trim();
    if (v && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) && Number.isNaN(new Date(v).getTime())) return { error: 'Fecha de vencimiento no válida', status: 400 };
  }
  const datosCliente = ['cliente_nombre', 'cliente_email', 'cliente_telefono', 'cliente_rut'].some(tiene);
  let cli = null;
  if (datosCliente) {
    let email = t.c_email;
    if (tiene('cliente_email')) {
      const crudo = String(c.cliente_email ?? '').trim();
      email = crudo ? normalizarEmail(crudo) : null;
      if (crudo && !email) return { error: 'El correo del contacto no es válido', status: 400 };
    }
    cli = {
      nombre: tiene('cliente_nombre') ? texto(c.cliente_nombre, 200) : t.c_nombre,
      email,
      telefono: tiene('cliente_telefono') ? normalizarTelefono(c.cliente_telefono) : t.c_telefono,
      rut: tiene('cliente_rut') ? normalizarRut(texto(c.cliente_rut, 20)) : t.c_rut,
    };
    if (!cli.nombre && !cli.email && !cli.telefono) return { error: 'El contacto necesita al menos un nombre, un correo o un teléfono', status: 400 };
  }

  // ---- Escritura ----
  if (datosCliente) {
    const tel9 = cli.telefono ? ultimos9(cli.telefono) : null;
    const antes = [t.c_nombre, t.c_email, t.c_telefono, t.c_rut].map((x) => x || '').join('|');
    if (antes !== [cli.nombre, cli.email, cli.telefono, cli.rut].map((x) => x || '').join('|')) {
      if (t.cliente_id) await sql.query('UPDATE tk_clientes SET nombre = $2, email = $3, telefono = $4, telefono9 = $5, rut = $6 WHERE id = $1', [t.cliente_id, cli.nombre, cli.email, cli.telefono, tel9, cli.rut]);
      else {
        const { rows: n } = await sql.query('INSERT INTO tk_clientes (nombre, email, telefono, telefono9, rut) VALUES ($1, $2, $3, $4, $5) RETURNING id', [cli.nombre, cli.email, cli.telefono, tel9, cli.rut]);
        await sql.query('UPDATE tickets SET cliente_id = $2 WHERE id = $1', [id, n[0].id]);
      }
      cambios.push('contacto');
    }
  }
  if (asunto !== t.asunto) { await sql.query('UPDATE tickets SET asunto = $2 WHERE id = $1', [id, asunto]); cambios.push('asunto'); }
  if (tiene('descripcion')) {
    const d = textoLargo(c.descripcion, 20000);
    if ((d || '') !== (t.descripcion || '')) { await sql.query('UPDATE tickets SET descripcion = $2 WHERE id = $1', [id, d]); cambios.push('descripción'); }
  }
  if (origen !== t.origen) { await sql.query('UPDATE tickets SET origen = $2 WHERE id = $1', [id, origen]); cambios.push('canal'); }
  if (tipo !== t.tipo) {
    await sql.query('UPDATE tickets SET tipo = $2 WHERE id = $1', [id, tipo]);
    // Cada tiquetera lleva su propia ficha de datos: se crea la que falte (la anterior queda guardada por si se vuelve atrás).
    if (tipo === 'lead') await sql.query('INSERT INTO tk_leads (ticket_id, origen_detalle) VALUES ($1, $2) ON CONFLICT (ticket_id) DO NOTHING', [id, origen]);
    else if (tipo === 'postventa') await sql.query('INSERT INTO tk_postventa (ticket_id) VALUES ($1) ON CONFLICT (ticket_id) DO NOTHING', [id]);
    else if (tipo === 'servicio_tecnico') await sql.query(`INSERT INTO tk_ordenes_servicio (ticket_id, numero_os) VALUES ($1, nextval('tk_os_numero_seq')) ON CONFLICT (ticket_id) DO NOTHING`, [id]);
    // Si el estado actual no existe en la nueva tiquetera, vuelve a "abierto" (y deja de estar cerrado) salvo que se haya elegido otro.
    if (!estadoDe(tipo, t.estado)) await sql.query(`UPDATE tickets SET estado = 'abierto', cerrado_en = NULL WHERE id = $1`, [id]);
    cambios.push(`tiquetera (${TIPO_ETIQUETA[t.tipo] || t.tipo} → ${TIPO_ETIQUETA[tipo]})`);
  }
  if (prioridad !== t.prioridad) { const r = await cambiarPrioridad(sql, id, prioridad, autor); if (r.error) return r; }
  if (agenteId !== undefined) { const r = await asignarAgente(sql, id, agenteId, autor); if (r.error) return r; }
  if (estado) { const r = await cambiarEstado(sql, id, estado, autor, { canal: c.canal_contacto, causa: c.causa, sinCobro: c.sin_cobro }); if (r.error) return r; }
  if (tiene('vencimiento') && c.vencimiento !== undefined) { const r = await cambiarVencimiento(sql, id, c.vencimiento, autor); if (r.error) return r; }
  if (tiene('resolucion')) {
    const v = textoLargo(c.resolucion, 4000);
    if ((v || '') !== (t.resolucion || '')) { const r = await guardarResolucion(sql, id, c.resolucion, autor); if (r.error) return r; }
  }
  const r = await actualizarDetalle(sql, id, c, autor, { sinEvento: true });
  if (r.error) return r;
  if (['equipo_tipo', 'marca', 'modelo', 'numero_serie', 'accesorios_recibidos', 'motivo_ingreso', 'servicio_codigo', 'diagnostico', 'presupuesto_clp', 'aprobado_cliente', 'fecha_entrega_estimada', 'retiro_inmediato',
    'producto_interes', 'canal_contacto', 'motivo', 'tipo_producto', 'numero_pedido', 'numero_documento', 'resumen_resolucion',
    'sku', 'etapa', 'causa', 'solucion', 'revision_sello', 'revision_estado', 'revision_embalaje', 'revision_notas', 'sin_cobro'].some(tiene)) cambios.push('datos del tipo de ticket');
  await sql.query('UPDATE tickets SET actualizado_en = now() WHERE id = $1', [id]);
  if (cambios.length) await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: 'Ticket editado: ' + cambios.join(', ') });
  return { ok: true };
}

// ---------------- Consultas ----------------
const SELECT_LISTA = `
  SELECT t.id, t.numero, t.zoho_numero, t.zoho_ticket_id, t.tipo, t.estado, t.prioridad, t.origen, t.asunto, t.creado_en, t.actualizado_en, t.ultimo_movimiento_en, t.cerrado_en, t.vencimiento_en,
         t.agente_id, COALESCE(NULLIF(u.nombre, ''), u.email) AS agente_nombre,
         c.id AS cliente_id, c.nombre AS cliente_nombre, c.telefono AS cliente_telefono, c.email AS cliente_email,
         l.producto_interes, p.tipo_producto, p.numero_pedido, p.motivo, os.numero_os, os.retiro_inmediato,
         t.cliente_respondio_en, (t.cliente_respondio_en IS NOT NULL AND (t.cliente_visto_en IS NULL OR t.cliente_visto_en < t.cliente_respondio_en)) AS respuesta_sin_ver
  FROM tickets t
  LEFT JOIN usuarios u ON u.id = t.agente_id
  LEFT JOIN tk_clientes c ON c.id = t.cliente_id
  LEFT JOIN tk_leads l ON l.ticket_id = t.id
  LEFT JOIN tk_postventa p ON p.ticket_id = t.id
  LEFT JOIN tk_ordenes_servicio os ON os.ticket_id = t.id`;

function cierraEstado(tipo, clave) { const e = estadoDe(tipo, clave); return !!(e && e.cierra); }
function marcarFlags(f) {
  const cerrado = cierraEstado(f.tipo, f.estado);
  const horas = (Date.now() - new Date(f.ultimo_movimiento_en).getTime()) / 3600000;
  return { ...f, cerrado, sin_asignar: !cerrado && !f.agente_id, sin_movimiento: !cerrado && horas >= HORAS_SIN_MOVIMIENTO };
}

export async function listarTickets(sql, q = {}, sesion = null) {
  const where = []; const params = [];
  const p = (v) => { params.push(v); return '$' + params.length; };
  const aplicarComunes = () => {
    if (entre(q.tipo, TIPOS)) where.push(`t.tipo = ${p(q.tipo)}`);
    if (q.agente === 'sin') where.push('t.agente_id IS NULL');
    else if (q.agente === 'yo' && sesion?.uid) where.push(`t.agente_id = ${p(Number(sesion.uid))}`);
    else if (Number.isInteger(Number(q.agente)) && Number(q.agente) > 0) where.push(`t.agente_id = ${p(Number(q.agente))}`);
    if (entre(q.origen, ORIGENES)) where.push(`t.origen = ${p(q.origen)}`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.desde || '')) where.push(`t.creado_en >= (${p(q.desde)}::date)::timestamp AT TIME ZONE 'America/Santiago'`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.hasta || '')) where.push(`t.creado_en < ((${p(q.hasta)}::date + 1)::timestamp AT TIME ZONE 'America/Santiago')`);
    const busca = String(q.q || '').trim().slice(0, 80);
    if (busca) {
      const like = p('%' + busca.replace(/[%_\\]/g, (m) => '\\' + m) + '%');
      const dig = busca.replace(/\D/g, '');
      const condNum = /^\d{3,}$/.test(busca) ? ` OR t.numero::text = ${p(busca)} OR os.numero_os::text = ${p(busca)} OR t.zoho_numero::text = ${p(busca)}` : '';
      const condTel = dig.length >= 6 ? ` OR c.telefono9 LIKE ${p('%' + dig.slice(-9) + '%')}` : '';
      where.push(`(t.asunto ILIKE ${like} OR c.nombre ILIKE ${like} OR c.email ILIKE ${like} OR p.numero_pedido ILIKE ${like}${condNum}${condTel})`);
    }
  };
  aplicarComunes();
  const baseWhere = where.slice(); const baseParams = params.slice();
  // Los contadores por estado se calculan con todos los filtros MENOS el de estado.
  const { rows: cuentas } = await sql.query(
    `SELECT t.tipo, t.estado, count(*)::int AS n FROM tickets t LEFT JOIN tk_clientes c ON c.id = t.cliente_id LEFT JOIN tk_postventa p ON p.ticket_id = t.id
     LEFT JOIN tk_ordenes_servicio os ON os.ticket_id = t.id
     ${baseWhere.length ? 'WHERE ' + baseWhere.join(' AND ') : ''} GROUP BY t.tipo, t.estado`, baseParams);
  if (q.estado === 'abiertos' || q.estado === 'cerrados') {
    const quiereCerrados = q.estado === 'cerrados';
    const pares = []; for (const tipo of TIPOS) for (const e of ESTADOS[tipo]) if (!!e.cierra === quiereCerrados) pares.push([tipo, e.clave]);
    where.push('(' + pares.map(([tp, es]) => `(t.tipo = ${p(tp)} AND t.estado = ${p(es)})`).join(' OR ') + ')');
  } else if (q.estado && q.estado !== 'todos') where.push(`t.estado = ${p(String(q.estado))}`);
  const limite = Math.min(Math.max(parseInt(q.limite, 10) || 300, 1), 1000);
  const { rows } = await sql.query(
    `${SELECT_LISTA} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.creado_en DESC LIMIT ${limite}`, params);
  const tickets = rows.map(marcarFlags);
  const porEstado = {}; let total = 0;
  for (const c of cuentas) { porEstado[c.estado] = (porEstado[c.estado] || 0) + c.n; total += c.n; }
  let abiertosTotal = 0, sinAsignar = 0, sinMovimiento = 0;
  const { rows: pend } = await sql.query(`SELECT t.tipo, t.estado, t.agente_id, t.ultimo_movimiento_en FROM tickets t`);
  const propietarios = new Set(); // quienes tienen tickets abiertos (para el filtro por propietario)
  for (const r of pend) {
    if (cierraEstado(r.tipo, r.estado)) continue;
    abiertosTotal++;
    if (r.agente_id) propietarios.add(r.agente_id);
    if (!r.agente_id) sinAsignar++;
    if ((Date.now() - new Date(r.ultimo_movimiento_en).getTime()) / 3600000 >= HORAS_SIN_MOVIMIENTO) sinMovimiento++;
  }
  const { rows: [rs] } = await sql.query(`SELECT count(*)::int AS n FROM tickets WHERE cliente_respondio_en IS NOT NULL AND (cliente_visto_en IS NULL OR cliente_visto_en < cliente_respondio_en)`);
  return { tickets, contadores: { porEstado, total, abiertos: abiertosTotal, sinAsignar, sinMovimiento, respuestasSinVer: rs ? rs.n : 0, propietarios: [...propietarios] }, truncado: rows.length >= limite };
}

// "Huellas" para que la página sepa si algo cambió sin bajar la bandeja completa (una consulta liviana cada ~30 s en vez de ~8 consultas con 1.000 filas).
// Cambia cuando cambia el estado, el propietario, el último movimiento, el aviso de respuesta o la cantidad de tickets. Solo mira los movidos en los últimos 45 días
// (un cambio en un ticket viejo siempre lo "mueve"); en la página, además, la bandeja se recarga completa cada 5 minutos como red de seguridad.
export async function huellaLista(sql) {
  const { rows: [r] } = await sql.query(
    `SELECT count(*)::int AS n,
            md5(COALESCE(string_agg(t.id::text || ':' || t.estado || ':' || COALESCE(t.agente_id, 0)::text || ':' || COALESCE(extract(epoch FROM t.actualizado_en), 0)::text || ':' ||
              COALESCE(extract(epoch FROM t.ultimo_movimiento_en), 0)::text || ':' || COALESCE(extract(epoch FROM t.cliente_respondio_en), 0)::text || ':' ||
              COALESCE(extract(epoch FROM t.cliente_visto_en), 0)::text || ':' || COALESCE(extract(epoch FROM t.vencimiento_en), 0)::text, ',' ORDER BY t.id)
              FILTER (WHERE t.actualizado_en >= now() - interval '45 days'), '')) AS h
     FROM tickets t`);
  return `${r.n}-${r.h}`;
}
export async function huellaTicket(sql, id) {
  const { rows: [r] } = await sql.query(
    `SELECT md5(concat_ws(':', t.estado, t.agente_id, extract(epoch FROM t.actualizado_en), extract(epoch FROM t.ultimo_movimiento_en), extract(epoch FROM t.cliente_respondio_en), extract(epoch FROM t.vencimiento_en),
              (SELECT max(id) FROM tk_eventos WHERE ticket_id = t.id), (SELECT count(*) FROM tk_eventos WHERE ticket_id = t.id),
              (SELECT count(*) FROM tk_adjuntos WHERE ticket_id = t.id),
              (SELECT string_agg(id::text || estado, ',' ORDER BY id) FROM tk_salida WHERE ticket_id = t.id))) AS h
     FROM tickets t WHERE t.id = $1`, [id]);
  return r ? r.h : null;
}

export async function leerTicket(sql, id) {
  const { rows } = await sql.query(`${SELECT_LISTA} WHERE t.id = $1`, [id]);
  if (!rows[0]) return null;
  const base = marcarFlags(rows[0]);
  const { rows: tk } = await sql.query('SELECT descripcion, zoho_ticket_id, resolucion, correo_cc FROM tickets WHERE id = $1', [id]);
  const { rows: cli } = base.cliente_id ? await sql.query('SELECT * FROM tk_clientes WHERE id = $1', [base.cliente_id]) : { rows: [] };
  const { rows: lead } = await sql.query('SELECT * FROM tk_leads WHERE ticket_id = $1', [id]);
  const { rows: pv } = await sql.query('SELECT * FROM tk_postventa WHERE ticket_id = $1', [id]);
  const { rows: ord } = await sql.query(
    `SELECT o.*, s.nombre AS servicio_nombre, s.precio_clp AS servicio_precio_clp FROM tk_ordenes_servicio o LEFT JOIN tk_servicios s ON s.codigo = o.servicio_codigo WHERE o.ticket_id = $1`, [id]);
  const { rows: ev } = await sql.query('SELECT id, tipo, autor_nombre, contenido, estado_anterior, estado_nuevo, creado_en FROM tk_eventos WHERE ticket_id = $1 ORDER BY creado_en, id', [id]);
  const { rows: otros } = base.cliente_id
    ? await sql.query('SELECT id, numero, tipo, estado, asunto, creado_en FROM tickets WHERE cliente_id = $1 AND id <> $2 ORDER BY creado_en DESC LIMIT 15', [base.cliente_id, id])
    : { rows: [] };
  const { rows: adj } = await sql.query('SELECT id, evento_id, nombre, mime, bytes, autor_nombre, creado_en FROM tk_adjuntos WHERE ticket_id = $1 ORDER BY creado_en', [id]);
  const { rows: salidas } = await sql.query('SELECT evento_id, estado, error, para, enviado_en FROM tk_salida WHERE ticket_id = $1 ORDER BY id', [id]);
  // Desde cuándo está el ticket en su estado actual (la "espera" de Zoho) y quiénes interactuaron.
  const ultimoCambio = [...ev].reverse().find((e) => e.tipo === 'cambio_estado');
  const enEstadoDesde = ultimoCambio ? ultimoCambio.creado_en : base.creado_en;
  const primerContacto = ev.find((e) => e.tipo === 'contacto_cliente');
  const personasMap = new Map();
  for (const e of ev) { if (e.autor_nombre) personasMap.set(e.autor_nombre, (personasMap.get(e.autor_nombre) || 0) + 1); }
  const personas = [...personasMap].map(([nombre, acciones]) => ({ nombre, acciones })).sort((a, b) => b.acciones - a.acciones);
  return { ...base, descripcion: tk[0]?.descripcion || null, resolucion: tk[0]?.resolucion || null, zoho_ticket_id: tk[0]?.zoho_ticket_id || null, correo_cc: tk[0]?.correo_cc || null, cliente: cli[0] || null, lead: lead[0] || null, postventa: pv[0] || null, orden: ord[0] || null,
    eventos: ev, otrosTickets: otros, adjuntos: adj, salidas, en_estado_desde: enEstadoDesde, primer_contacto_en: primerContacto ? primerContacto.creado_en : null, personas };
}

export async function listarAgentes(sql) {
  const { rows } = await sql.query(`SELECT id, COALESCE(NULLIF(nombre, ''), email) AS nombre FROM usuarios WHERE activo = true ORDER BY COALESCE(NULLIF(nombre, ''), email)`);
  return rows;
}

export function configuracionPublica() {
  return { tipos: TIPOS.map((t) => ({ clave: t, etiqueta: TIPO_ETIQUETA[t] })), estados: ESTADOS, prioridades: PRIORIDADES, origenes: ORIGENES.map((o) => ({ clave: o, etiqueta: ORIGEN_ETIQUETA[o] })),
    motivosPostventa: LISTAS.motivos, tiposProducto: LISTAS.tipos, causasPostventa: CAUSAS, motivosSinCobro: MOTIVOS_SIN_COBRO, logistica: { etapas: ETAPAS, causas: CAUSAS, soluciones: SOLUCIONES, sellos: SELLOS, estadosProducto: ESTADOS_PRODUCTO, embalajes: EMBALAJES }, canalesContacto: CANALES_CONTACTO, horasSinMovimiento: HORAS_SIN_MOVIMIENTO, fichaEsquema: ESQUEMA_FICHA, fichaEsquemas: ESQUEMAS_FICHA };
}

// ---------------- Manejador del recurso `tickets` (sesión) ----------------
// GET ?id=N -> detalle; GET -> bandeja con filtros (tipo, estado, agente, origen, desde, hasta, q).
// POST { accion: crear | estado | asignar | comentario | prioridad | detalle | contacto, id, ... }.
export async function manejarTickets(req, res, sesion, getSql, { buscarDocumento = null } = {}) {
  try {
    const sql = await getSql();
    await asegurarTablasTickets(sql);
    const autor = { id: sesion.uid ? Number(sesion.uid) : null, nombre: sesion.nombre || sesion.email };

    if (req.method === 'GET') {
      if (req.query.adjunto !== undefined) {
        const a = Number.isInteger(Number(req.query.adjunto)) ? await leerAdjunto(sql, Number(req.query.adjunto)) : null;
        if (!a) return res.status(404).json({ error: 'Adjunto no encontrado' });
        const inline = esMimeInline(a.mime);
        res.setHeader('Content-Type', inline ? a.mime : 'application/octet-stream');
        res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.nombre)}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.status(200).send(a.contenido);
      }
      if (req.query.diag_flujo !== undefined) return (await import('./respuesta-grande.js')).responderJson(res, { relleno: 'x'.repeat(6 * 1024 * 1024) }); // comprobación temporal
      if (req.query.cambios !== undefined) {
        // Revisión liviana: ¿cambió algo desde la última carga? (la página llama a esto cada ~30 s; solo recarga lo que cambió)
        const id = Number(req.query.id);
        const [lista, ticket] = await Promise.all([huellaLista(sql), Number.isInteger(id) && req.query.id !== '' ? huellaTicket(sql, id) : null]);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ lista, ticket });
      }
      if (req.query.id !== undefined) {
        const id = Number(req.query.id);
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'Ticket no válido' });
        const huella = await huellaTicket(sql, id); // se toma ANTES de leer: si algo cambia en medio, la próxima revisión lo detecta
        const t = await leerTicket(sql, id);
        if (t) t.huella = huella;
        // Quien abre el ticket ya vio la respuesta del cliente: se apaga el aviso.
        if (t && t.respuesta_sin_ver) await sql.query(`UPDATE tickets SET cliente_visto_en = now() WHERE id = $1`, [id]);
        return t ? res.status(200).json({ ticket: t }) : res.status(404).json({ error: 'Ticket no encontrado' });
      }
      if (req.query.correos !== undefined) {
        // Diagnóstico de correo entrante (solo administradores): los últimos correos que llegaron desde los buzones y qué se hizo con cada uno.
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede ver el registro de correos' });
        const { rows } = await sql.query(
          `SELECT c.mensaje_id, c.resultado, c.recibido_en, c.remitente, c.asunto, c.buzon, t.numero FROM tk_correos c LEFT JOIN tickets t ON t.id = c.ticket_id ORDER BY c.recibido_en DESC LIMIT 40`);
        return res.status(200).json({ correos: rows });
      }
      if (req.query.clientes !== undefined) return res.status(200).json({ clientes: await buscarClientes(sql, req.query.clientes) });
      if (req.query.liviano !== undefined) {
        // Recarga de la bandeja sin la configuración (tiqueteras, servicios, macros…), que la página ya tiene: menos consultas.
        const huella = await huellaLista(sql); // antes de leer la lista, por si algo cambia en medio
        const [lista, agentes] = await Promise.all([listarTickets(sql, req.query, sesion), listarAgentes(sql)]);
        return res.status(200).json({ ...lista, agentes, huella, yo: autor.id });
      }
      const huellaCompleta = await huellaLista(sql);
      const [lista, agentes, servicios, condiciones, plantillas, macros, respuestasRapidas] = await Promise.all([listarTickets(sql, req.query, sesion), listarAgentes(sql), listarServicios(sql, { soloActivos: false }), leerCondicionesOS(sql), leerPlantillasWa(sql), leerMacros(sql), leerRespuestasRapidas(sql), cargarListas(sql)]);
      return res.status(200).json({ ...lista, agentes, huella: huellaCompleta, config: { ...configuracionPublica(), servicios, condicionesOs: condiciones, plantillasWa: plantillas, macros, respuestasRapidas }, yo: autor.id });
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      const accion = String(b.accion || 'crear');
      const id = Number(b.id);
      let r;
      if (accion === 'listas_guardar' || accion === 'plantillas_guardar') {
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede editar la configuración' });
        const rr = accion === 'listas_guardar' ? await guardarListas(sql, b, autor) : await guardarPlantillasWa(sql, b, autor);
        if (rr.error) return res.status(rr.status || 400).json({ error: rr.error });
        return res.status(200).json({ ok: true, motivosPostventa: LISTAS.motivos, tiposProducto: LISTAS.tipos, plantillasWa: await leerPlantillasWa(sql) });
      }
      if (accion === 'macros_guardar') {
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede editar las macros' });
        const rr = await guardarMacros(sql, b.macros, autor);
        if (rr.error) return res.status(rr.status || 400).json({ error: rr.error });
        return res.status(200).json({ ok: true, macros: rr.macros });
      }
      if (accion === 'respuestas_rapidas_guardar') {
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede editar las respuestas rápidas' });
        const rr = await guardarRespuestasRapidas(sql, b.respuestas, autor);
        if (rr.error) return res.status(rr.status || 400).json({ error: rr.error });
        return res.status(200).json({ ok: true, respuestasRapidas: rr.respuestasRapidas });
      }
      if (accion === 'servicio_guardar' || accion === 'condiciones_guardar') {
        // El catálogo y las condiciones impresas en la orden las edita solo un administrador.
        if (sesion.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede editar el catálogo' });
        const rr = accion === 'servicio_guardar' ? await guardarServicio(sql, b) : await guardarCondicionesOS(sql, b.condiciones, autor);
        if (rr.error) return res.status(rr.status || 400).json({ error: rr.error });
        return res.status(200).json({ ok: true, servicios: await listarServicios(sql, { soloActivos: false }), condicionesOs: await leerCondicionesOS(sql) });
      }
      if (accion === 'crear') {
        r = await crearTicket(sql, { ...b, origen: b.origen || 'manual' }, autor);
        if (!r.error && r.ticket && r.ticket.tipo === 'servicio_tecnico') { try { await adjuntarPdfOrden(sql, r.ticket.id, autor); } catch { /* el PDF se puede regenerar desde el ticket */ } }
      }
      else if (!Number.isInteger(id)) return res.status(400).json({ error: 'Falta el ticket' });
      else if (accion === 'estado') r = await cambiarEstado(sql, id, String(b.estado || ''), autor, { canal: b.canal, nota: b.nota, causa: b.causa, sinCobro: b.sin_cobro });
      else if (accion === 'asignar') r = await asignarAgente(sql, id, b.agente_id == null || b.agente_id === '' ? null : Number(b.agente_id), autor);
      else if (accion === 'comentario') r = await agregarComentario(sql, id, b.contenido, autor, 'comentario_interno');
      else if (accion === 'contacto') r = await agregarComentario(sql, id, b.contenido, autor, 'contacto_cliente');
      else if (accion === 'responder') r = await encolarRespuesta(sql, id, { texto: b.contenido, para: b.para, cc: b.cc, asunto: b.asunto, adjuntos: b.adjuntos }, autor);
      else if (accion === 'prioridad') r = await cambiarPrioridad(sql, id, b.prioridad, autor);
      else if (accion === 'vencimiento') r = await cambiarVencimiento(sql, id, b.vencimiento, autor);
      else if (accion === 'detalle') r = await actualizarDetalle(sql, id, b, autor);
      else if (accion === 'editar') r = await editarTicket(sql, id, b, autor);
      else if (accion === 'adjunto') r = await agregarAdjunto(sql, id, b, autor);
      else if (accion === 'resolucion') r = await guardarResolucion(sql, id, b.resolucion, autor);
      else if (accion === 'pdf_orden') r = await adjuntarPdfOrden(sql, id, autor);
      else if (accion === 'os_documento_agregar' || accion === 'os_documento_quitar') {
        r = accion === 'os_documento_agregar' ? await agregarDocumento(sql, id, b, { buscarDocumento, autor }) : await quitarDocumento(sql, id, b);
        if (!r.error) {
          await registrarEvento(sql, id, { tipo: 'actualizacion', autor, contenido: r.evento });
          await sql.query('UPDATE tickets SET actualizado_en = now(), ultimo_movimiento_en = now() WHERE id = $1', [id]);
        }
      }
      else return res.status(400).json({ error: 'Acción no válida' });
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      const ticketId = accion === 'crear' ? r.ticket.id : id;
      return res.status(200).json({ ok: true, ticket: await leerTicket(sql, ticketId), cliente_avisado: !!r.clienteAvisado, adjunto_id: r.adjuntoId, aviso: r.aviso || undefined });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(200).json({ error: 'Error en Tickets', detail: String(err.message || err).slice(0, 300) });
  }
}
