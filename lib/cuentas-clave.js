// /lib/cuentas-clave.js
// Cuentas clave y rubros de "Clientes recurrentes": solo empresas. Sin base de datos ni red, para poder probarlo (tests/cuentas-clave.test.js).
// Recibe las filas por cliente de Bsale que ya calcula el análisis (api/negocio.js) y devuelve una cuenta por empresa.

export const RUBROS = ['tec', 'edu', 'con', 'pro', 'com', 'sin'];
export const PRIORIDAD_A = 30;          // las primeras 30 por puntaje
export const PRIORIDAD_B = 50;          // las 50 siguientes
const MONTO_MINIMO_LISTA = 200000;      // con una sola compra, desde este monto entra a la lista
const RANGO_ESTADO = { sin_contactar: 0, contactado: 1, fidelizado: 2 };

const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

// RUT sin puntos, guion ni dígito verificador.
export function rutBase(rut) {
  let s = String(rut || '').toUpperCase().replace(/[.\s]/g, '');
  if (s.includes('-')) s = s.split('-')[0];
  else if (s.length >= 8) s = s.slice(0, -1);
  return s.replace(/\D/g, '');
}

// Proveedores extranjeros (RUT 59 millones) y las empresas propias aparecen como clientes por documentos que no son ventas a terceros.
export function esClienteAjeno({ rut, nombre } = {}) {
  const base = rutBase(rut);
  if (base.length === 8 && base.startsWith('59')) return true;
  return /\bINDEX ?(STORE|PRO)\b/.test(sinTildes(nombre));
}

const SOCIETARIA = /\b(SPA|S\.P\.A|LTDA|LIMITADA|S\.?A\.?|EIRL|E\.I\.R\.L|SOCIEDAD|COLEGIO|FUNDACION|CORPORACION|UNIVERSIDAD|MUNICIPALIDAD|SERVICIOS|COMERCIAL|COMERCIALIZADORA|CONSTRUCTORA|INGENIERIA|INSTITUTO)\b/;

export function esEmpresa({ rut, nombre } = {}) {
  const base = rutBase(rut);
  return SOCIETARIA.test(sinTildes(nombre)) || (base.length === 8 && Number(base) >= 50000000);
}

const G_EDU = 'EDUCA|ENSENANZA|COLEGIO|ESCUELA|LICEO|UNIVERSIDAD|INSTITUTO|JARDIN INFANTIL|CAPACITA|SCHOOL|COLLEGE|MUNICIPAL|MUNICIPIO|SERVICIO LOCAL|FUNDACION|CORPORACION|CONGREGACION|HOGAR DE|CONSEJO DE|PARROQUIA|IGLESIA|SERVICIO DE SALUD|GOBIERNO|MINISTERIO';
const G_TEC = /INFORMATIC|COMPUTA|COMPUTER|COMPUTO|TECNOLOG|TECHNOLOG|TECH|TECNO(?!TERM)|SOFTWARE|TELECOM|COMUNICACIONES|SERVICIO TECNICO|SERVICIOS TECNICO|ELECTRONIC|CELULAR|PHONE|SYSTEM|SISTEMAS|DIGITAL|SOPORTE|REDES|TEKN/;
const ORDEN = [
  ['tec', G_TEC],
  ['con', /CONSTRUC|CONTRUCC|INGENIER|ARQUITECT|INSTALACION|ELECTRIC|MONTAJE|OBRAS|MINERIA|MINAS|MINERO|ASCENSOR|CLIMATIZA|CALEFACCION|TERMINACION|ACONDICIONAMIENTO|METALURG|MECANICA INDUSTRIAL|GEOLOG|TOPOGRAF|POWER|ENERG/],
  ['pro', /CONSULT|ASESOR|CONTAB|CONTADOR|AUDITOR|JURIDIC|ABOGAD|LEGAL|PUBLICIDAD|MARKETING|RRHH|RECURSOS HUMANOS|INVERSION|INMOBILIARIA|CORRED|SEGUROS|AJUSTADOR|SALUD|MEDIC|CLINIC|DENTAL|ODONTOLOG|DIAGNOSTIC|LABORATORIO|ADMINISTRACION|VIAJES|TURISMO|EVENTOS|PRODUCCION|SEGURIDAD|ADUANA|AG\. AD|DISENO/],
  ['com', /COMERCIAL|COMERCIALIZA|VENTA|IMPORT|EXPORT|DISTRIBU|TRANSPORT|AUTOMOTR|FERRETER|ALIMENT|FOODS|RESTAUR|AGRIC|INDUSTR|FABRICA|CINE|MADERA|ACUICULT|PESQUER|ASEO|MAQUINARIA|MOBILIARIO|TEXTIL|FARMAC|MOLIEN|LAVAND/],
];
// Palabras menos seguras: solo si ni el giro ni el nombre calzaron arriba.
const EXTRA = [
  ['con', /IMPERMEAB|PERFILES|VIDRIOS|GENERACION Y SERV/],
  ['pro', /\bVET\b|TERAPEUT|EMPRESARIAL|TRANSITORIOS|COOPERATIVA|CONDOMINIO/],
  ['com', /LOGISTIC|AUTOCENTRO|GARAGE|EXPRESS|LIBROS|ASERRADERO|POLLOS|NUTRI|AGRO|HUERTO|NEGOCIOS/],
];

export function clasificarRubro(nombre, giro) {
  const n = sinTildes(nombre), g = sinTildes(giro);
  // Educación e instituciones se reconocen primero por nombre o giro. "Corporación" en el giro no basta.
  if (new RegExp(G_EDU).test(n) || new RegExp(G_EDU.replace('|CORPORACION', '')).test(g)) return 'edu';
  // Un nombre claramente tecnológico pesa más que un giro genérico ("venta al por mayor", "consultoría").
  if (G_TEC.test(n)) return 'tec';
  for (const texto of [g, n]) {
    if (!texto) continue;
    const hallado = ORDEN.find(([, re]) => re.test(texto));
    if (hallado) return hallado[0];
  }
  const extra = EXTRA.find(([, re]) => re.test(n));
  return extra ? extra[0] : 'sin';
}

// Bsale junta a veces la empresa y el contacto como "EMPRESA (Contacto)", y hay nombres escritos dos veces.
export function separarNombre(completo) {
  let titulo = String(completo || '').replace(/\s+/g, ' ').trim(), contacto = '';
  const m = titulo.match(/^(.*?)\s*\((.*?)\)?\s*$/);
  if (m && titulo.includes('(') && m[1].length >= 6) { titulo = m[1].trim(); contacto = m[2].replace(/\)+$/, '').trim(); }
  const palabras = titulo.split(' ');
  for (let largo = 1; largo <= palabras.length / 2; largo++) {
    if (palabras.length % largo) continue;
    if (palabras.every((p, i) => p === palabras[i % largo])) { titulo = palabras.slice(0, largo).join(' '); break; }
  }
  if (contacto && sinTildes(contacto).startsWith(sinTildes(titulo).slice(0, 8))) contacto = '';
  return { titulo, contacto };
}

export function puntaje(cuenta, hoy) {
  const monto = Math.max(cuenta.montoTotal, 1);
  const pMonto = Math.min(45, Math.max(0, (Math.log10(monto) - Math.log10(30000)) / (Math.log10(1200000) - Math.log10(30000)) * 45));
  const n = cuenta.numCompras;
  const pFrec = n <= 1 ? 0 : n === 2 ? 10 : n <= 4 ? 16 : n <= 7 ? 22 : 30;
  const dias = cuenta.ultimaCompra ? Math.round((Date.parse(hoy) - Date.parse(cuenta.ultimaCompra)) / 86400000) : 999;
  const pRec = dias <= 60 ? 15 : dias <= 120 ? 10 : dias <= 180 ? 6 : 2;
  const pRubro = { tec: 10, edu: 10, con: 6, pro: 6, com: 4, sin: 3 }[cuenta.rubro] ?? 3;
  return Math.round(pMonto + pFrec + pRec + pRubro);
}

// filas: una por cliente de Bsale { clienteId, clienteNombre, empresa, rut, telefono, email, giro, comuna, numCompras, montoTotal,
//   montoServicios, montoPantallas, montoCargadores, montoBaterias, ultimaCompra, estado, estadoEn, rubroManual, historial }.
// hoy: 'AAAA-MM-DD'. Devuelve las empresas, una por RUT, con rubro, puntaje, prioridad ('A' | 'B' | 'C' | null) y orden de contacto (null si no está en el plan).
export function armarCuentas(filas, hoy) {
  const grupos = new Map();
  for (const f of filas) {
    const nombre = f.empresa || f.clienteNombre || '';
    if (esClienteAjeno({ rut: f.rut, nombre })) continue;
    const base = rutBase(f.rut);
    const clave = base.length >= 7 ? `rut:${base}` : `id:${f.clienteId}`;
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(f);
  }

  const cuentas = [];
  for (const grupo of grupos.values()) {
    const principal = grupo.reduce((a, b) => (b.montoTotal > a.montoTotal ? b : a));
    const primero = (campo) => principal[campo] || grupo.find((f) => f[campo])?.[campo] || '';
    const { titulo, contacto } = separarNombre(primero('empresa') || principal.clienteNombre);
    const otroContacto = separarNombre(principal.clienteNombre).contacto;
    const rubroManual = grupo.find((f) => RUBROS.includes(f.rubroManual))?.rubroManual || null;
    const rut = primero('rut');
    if (!rubroManual && !esEmpresa({ rut, nombre: titulo })) continue;
    const suma = (campo) => grupo.reduce((s, f) => s + (Number(f[campo]) || 0), 0);
    const avanzado = grupo.reduce((a, b) => ((RANGO_ESTADO[b.estado] || 0) > (RANGO_ESTADO[a.estado] || 0) ? b : a));
    const giro = primero('giro');
    const cuenta = {
      id: Math.min(...grupo.map((f) => f.clienteId)),
      ids: grupo.map((f) => f.clienteId).sort((a, b) => a - b),
      titulo, contacto: contacto || otroContacto, rut, giro, comuna: primero('comuna'), email: primero('email'), telefono: primero('telefono'),
      numCompras: suma('numCompras'), montoTotal: suma('montoTotal'), montoServicios: suma('montoServicios'),
      montoPantallas: suma('montoPantallas'), montoCargadores: suma('montoCargadores'), montoBaterias: suma('montoBaterias'),
      ultimaCompra: grupo.map((f) => f.ultimaCompra).filter(Boolean).sort().pop() || null,
      estado: avanzado.estado || 'sin_contactar',
      estadoEn: (avanzado.estado && avanzado.estado !== 'sin_contactar' && avanzado.estadoEn) || null,
      historial: grupo.flatMap((f) => (f.historial || []).map((h) => ({ ...h, clienteId: f.clienteId }))).sort((a, b) => new Date(b.creadoEn) - new Date(a.creadoEn)),
      rubro: rubroManual || clasificarRubro(titulo, giro),
    };
    cuenta.puntaje = puntaje(cuenta, hoy);
    cuenta.prioridad = null;
    cuenta.orden = null;
    cuentas.push(cuenta);
  }

  const mejor = (a, b) => b.puntaje - a.puntaje || b.montoTotal - a.montoTotal || a.id - b.id;
  const lista = cuentas.filter((c) => c.numCompras >= 2 || c.montoTotal >= MONTO_MINIMO_LISTA).sort(mejor);
  lista.forEach((c, i) => { c.prioridad = i < PRIORIDAD_A ? 'A' : i < PRIORIDAD_A + PRIORIDAD_B ? 'B' : 'C'; });
  // Orden de contacto: las A, con educación primero (el verano es su ventana antes de marzo), y después las B.
  const cola = [
    ...lista.filter((c) => c.prioridad === 'A').sort((a, b) => Number(b.rubro === 'edu') - Number(a.rubro === 'edu') || mejor(a, b)),
    ...lista.filter((c) => c.prioridad === 'B'),
  ];
  cola.forEach((c, i) => { c.orden = i + 1; });
  return cuentas;
}
