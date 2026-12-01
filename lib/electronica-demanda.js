// Electrónica > Demanda: cuántas conversaciones de WhatsApp terminan con el ejecutivo diciendo «esto lo ve un electrónico» (falla de placa o electrónica) y
// que hoy se derivan a otro taller. Sirve para medir con datos reales cuánta demanda tendría un técnico electrónico propio.
//
// Qué se cuenta y qué no (importa para leer las cifras):
//  - Solo cuentan mensajes SALIENTES (lo que escribió el equipo). Una conversación entra una sola vez, con su mensaje más fuerte.
//  - «derivado»: el ejecutivo recomienda llevarlo a un electrónico o dice que no hacemos ese trabajo (placa, jack, líquido, BIOS…).
//  - «diagnostico»: el ejecutivo reconoce una falla electrónica y ofrece revisarla/ingresarla (la atiende nuestro servicio técnico).
//  - Los textos de los servicios de limpieza/mantención nombran la placa y el jack, pero no son una derivación: se descartan.
//  - Solo se mide en días CON DATOS: desde que el ERP guarda lo que escribe el equipo (el primer mensaje saliente) y sin los días en que WhatsApp
//    no entregó mensajes (cortes). Contar un día sin datos como «cero casos» subestimaría el ritmo.

const ZONA = 'America/Santiago';
export const MIN_MENSAJES_DIA = 5; // un día con menos mensajes que esto se considera sin datos (corte de WhatsApp)
export const MAX_CASOS = 300;
export const DESDE_DEFECTO = '2026-09-30'; // el ERP empezó a guardar los mensajes salientes el 30-sep-2026

// Mismo largo que el original (para recortar el extracto sobre el texto real): sin tildes ni mayúsculas, y las direcciones web en blanco.
export function normalizar(texto) {
  return String(texto || '')
    .replace(/https?:\S+/gi, m => ' '.repeat(m.length))
    .toLowerCase()
    .replace(/[áàä]/g, 'a').replace(/[éèë]/g, 'e').replace(/[íìï]/g, 'i').replace(/[óòö]/g, 'o').replace(/[úùü]/g, 'u').replace(/ñ/g, 'n');
}

const ELECTRONICA = /electronic[oa]s?|placa madre|placa (del|de su|de tu|de la)? ?(equipo|notebook|laptop)|falla de (la )?placa|cortocircuito|corto circuito|reballing|\bbios\b|puerto de carga|conector de carga|\bjack\b|se mojo|derram|liquido/;
const SERVICIO_LIMPIEZA = /limpieza (fisica|interna|profunda)|pasta termica|incluye:|desmontar placa|mantencion|sin mantenimiento|se calienta/;
const DERIVA = /(lleve|llevar|lleves|llevarlo|acudir|acuda|buscar|busque|consultar|consulte|recomend|sugier|sugerim|derivar|debe|mejor)[^.!?]{0,90}(electronic|especialista|especializado)|no (estamos|realizamos|hacemos|ofrecemos|contamos|reparamos|trabajamos|vemos|damos|prestamos)[^.!?]{0,70}(placa|jack|electronic|chip|bios|averia|falla)|ya no (estamos viendo|vemos|hacemos)[^.!?]{0,40}electronic/;
const OFRECE_REVISION = /diagnostico|ingres(ar|o|e)|traer|dejar(lo)?|evaluaci|revision|servicio tecnico|lo revisamos|tecnico/;

// Pre-filtro barato para la base (la clasificación fina se hace acá, en JS, donde se puede probar).
export const PREFILTRO_SQL = '(electr|placa|jack|cortocirc|reballing|bios|puerto de carga|conector de carga|liquido|líquido|derram|mojo|mojó)';

// Devuelve { tipo: 'derivado' | 'diagnostico', desde, hasta } (posición del calce en el texto original) o null.
export function clasificarMensaje(texto) {
  const n = normalizar(texto);
  const e = n.match(ELECTRONICA);
  if (!e) return null;
  const d = n.match(DERIVA);
  if (d) return { tipo: 'derivado', desde: d.index, hasta: d.index + d[0].length };
  if (SERVICIO_LIMPIEZA.test(n)) return null;
  if (OFRECE_REVISION.test(n)) return { tipo: 'diagnostico', desde: Math.max(0, e.index - 60), hasta: e.index + e[0].length + 80 };
  return null;
}

export function extracto(texto, c) {
  const original = String(texto || '');
  const ini = Math.max(0, c.desde - 30), fin = Math.min(original.length, c.hasta + 40);
  let t = original.slice(ini, fin).replace(/\s+/g, ' ').trim();
  t = t.replace(/\d[\d\s.\-+]{5,}\d/g, '…').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '…'); // sin teléfonos ni correos
  return (ini > 0 ? '… ' : '') + t.slice(0, 220) + (fin < original.length ? ' …' : '');
}

export const diaChile = x => new Date(x).toLocaleDateString('sv-SE', { timeZone: ZONA });
const lunesDe = dia => { const d = new Date(dia + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const r1 = n => Math.round(n * 10) / 10;

// dias: [{ dia: 'YYYY-MM-DD', mensajes, salientes, conversaciones, servicio_tecnico }]
// mensajes: salientes ya pre-filtrados, de más antiguo a más nuevo: [{ conversacion_id, marca_tiempo, texto, categoria, marca, modelo, venta_detectada }]
export function analizarDemanda({ dias = [], mensajes = [] }) {
  const primerSaliente = dias.filter(d => d.salientes > 0).map(d => d.dia).sort()[0] || null;
  const valido = d => primerSaliente && d.dia >= primerSaliente && d.mensajes >= MIN_MENSAJES_DIA;
  const diasValidos = new Set(dias.filter(valido).map(d => d.dia));

  // Una conversación = un caso; manda el mensaje más fuerte (derivado sobre diagnóstico) y, a igual tipo, el primero.
  const porConv = new Map();
  for (const m of mensajes) {
    const c = clasificarMensaje(m.texto);
    if (!c) continue;
    const previo = porConv.get(m.conversacion_id);
    if (previo && (previo.tipo === 'derivado' || c.tipo !== 'derivado')) continue;
    porConv.set(m.conversacion_id, { id: m.conversacion_id, fecha: m.marca_tiempo, dia: diaChile(m.marca_tiempo), tipo: c.tipo, categoria: m.categoria || null, marca: m.marca || null, modelo: m.modelo || null, venta: !!m.venta_detectada, extracto: extracto(m.texto, c) });
  }
  const todos = [...porConv.values()].sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const casos = todos.filter(c => diasValidos.has(c.dia));
  const fueraDePeriodo = todos.length - casos.length;

  const cuenta = (lista, tipo) => lista.filter(c => c.tipo === tipo).length;
  const sumaDias = (campo, filtro = () => true) => dias.filter(d => valido(d) && filtro(d)).reduce((s, d) => s + (d[campo] || 0), 0);
  const nDias = diasValidos.size;
  const derivadas = cuenta(casos, 'derivado'), diagnostico = cuenta(casos, 'diagnostico');
  const servicioTecnico = sumaDias('servicio_tecnico'), conversaciones = sumaDias('conversaciones');
  const ritmo = n => (nDias ? r1((n / nDias) * 30) : 0);

  const agrupa = clave => {
    const g = new Map();
    for (const d of dias.filter(valido)) { const k = clave(d.dia); g.set(k, g.get(k) || { dias: 0, derivadas: 0, diagnostico: 0 }); g.get(k).dias++; }
    for (const c of casos) { const k = clave(c.dia); const x = g.get(k); if (x) x[c.tipo === 'derivado' ? 'derivadas' : 'diagnostico']++; }
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, x]) => ({ clave: k, diasConDatos: x.dias, derivadas: x.derivadas, diagnostico: x.diagnostico, ritmoMensual: x.dias ? r1((x.derivadas / x.dias) * 30) : 0 }));
  };

  // Tramos sin datos dentro del registro (cortes): días consecutivos sin datos suficientes.
  const sinDatos = [];
  if (primerSaliente) {
    const porDia = new Map(dias.map(d => [d.dia, d]));
    const fin = dias.map(d => d.dia).sort().slice(-1)[0];
    let cursor = new Date(primerSaliente + 'T00:00:00Z'), tramo = null;
    const limite = new Date(fin + 'T00:00:00Z');
    while (cursor <= limite) {
      const k = cursor.toISOString().slice(0, 10), d = porDia.get(k);
      if (!d || d.mensajes < MIN_MENSAJES_DIA) { tramo = tramo ? { ...tramo, hasta: k, dias: tramo.dias + 1 } : { desde: k, hasta: k, dias: 1 }; }
      else if (tramo) { sinDatos.push(tramo); tramo = null; }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    if (tramo) sinDatos.push(tramo);
  }

  return {
    registroDesde: primerSaliente,
    diasConDatos: nDias,
    sinDatos: sinDatos.filter(t => t.dias >= 2),
    conversaciones, servicioTecnico,
    derivadas, diagnostico,
    ritmoMensualDerivadas: ritmo(derivadas), ritmoMensualDiagnostico: ritmo(diagnostico),
    porcentajeDeServicioTecnico: servicioTecnico ? Math.round((derivadas / servicioTecnico) * 100) : null,
    conVenta: casos.filter(c => c.venta).length,
    fueraDePeriodo,
    semanas: agrupa(lunesDe).map(x => ({ ...x, desde: x.clave })),
    meses: agrupa(dia => dia.slice(0, 7)).map(x => ({ ...x, mes: x.clave })),
    casos: casos.slice(0, MAX_CASOS),
  };
}

export function validarDesde(v) {
  const s = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s + 'T00:00:00Z').getTime()) ? s : DESDE_DEFECTO;
}

export async function cargarDemanda(sql, { desde } = {}) {
  const d0 = validarDesde(desde);
  const inicio = "($1::date)::timestamp AT TIME ZONE 'America/Santiago'";
  const [{ rows: dias }, { rows: convs }, { rows: mensajes }] = await Promise.all([
    sql.query(`SELECT (m.marca_tiempo AT TIME ZONE 'America/Santiago')::date::text AS dia, COUNT(*)::int AS mensajes, (COUNT(*) FILTER (WHERE m.direccion = 'out'))::int AS salientes
               FROM whatsapp_mensajes m WHERE m.marca_tiempo >= ${inicio} GROUP BY 1 ORDER BY 1`, [d0]),
    sql.query(`SELECT (c.iniciada_en AT TIME ZONE 'America/Santiago')::date::text AS dia, COUNT(*)::int AS conversaciones, (COUNT(*) FILTER (WHERE c.categoria = 'servicio_tecnico'))::int AS servicio_tecnico
               FROM whatsapp_conversaciones c WHERE c.iniciada_en >= ${inicio} GROUP BY 1`, [d0]),
    sql.query(`SELECT m.conversacion_id, m.marca_tiempo, m.contenido_texto AS texto, c.categoria, c.marca, c.modelo, c.venta_detectada
               FROM whatsapp_mensajes m JOIN whatsapp_conversaciones c ON c.id = m.conversacion_id
               WHERE m.direccion = 'out' AND m.marca_tiempo >= ${inicio} AND m.contenido_texto ~* '${PREFILTRO_SQL}'
               ORDER BY m.marca_tiempo LIMIT 20000`, [d0]),
  ]);
  const porDia = new Map(convs.map(c => [c.dia, c]));
  const unidos = dias.map(d => ({ ...d, conversaciones: porDia.get(d.dia)?.conversaciones || 0, servicio_tecnico: porDia.get(d.dia)?.servicio_tecnico || 0 }));
  return { desde: d0, ...analizarDemanda({ dias: unidos, mensajes }) };
}
