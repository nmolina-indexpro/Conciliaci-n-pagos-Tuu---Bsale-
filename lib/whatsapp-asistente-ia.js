// /lib/whatsapp-asistente-ia.js
// ══════════════════════════════════════════════════════════════════════
// El asistente IA de WhatsApp (el bot) como un ejecutivo más, con sus propios indicadores.
// ══════════════════════════════════════════════════════════════════════
// Funciones puras (sin red ni base de datos) para poder probarlas. Las consultas viven en api/negocio.js (calcularIndicadoresAsistente).
// Se usan en el correo diario de WhatsApp (lib/whatsapp-resumen-correo.js), en la analítica de ejecutivos y en el Control de ejecutivos.
//
// Qué se mide (sin montos): conversaciones en que respondió, tiempo de respuesta, cuántas quedaron solo con el asistente y cuántas pasaron a un
// ejecutivo, enlaces de compra entregados, ventas de esas conversaciones, mensajes de noche, y cómo se comportaron sus borradores (cuántos se
// enviaron solos, por qué no, cuántos pidieron ayuda a una persona y cuántos usaron los ejecutivos tal cual, editados o descartados).
// Clientes reales y pruebas internas (números de la lista de prueba) se cuentan por separado.

export const CLAVE_ASISTENTE = 'bot';
export const NOMBRE_ASISTENTE = 'Asistente IA';

// Los mensajes entre las 22:00 y las 07:59 (hora de Chile) cuentan como "de noche": cuando atiende el asistente.
export const HORA_NOCHE_DESDE = 22;
export const HORA_NOCHE_HASTA = 7;

const pct = (n, t) => (t > 0 ? Math.round((n / t) * 1000) / 10 : 0);

export function mediana(valores) {
  const v = valores.filter(x => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

// "8 s", "3 min", "1,5 h". null => "—".
export function textoDuracion(seg) {
  if (seg == null || !Number.isFinite(seg)) return '—';
  if (seg < 60) return `${Math.round(seg)} s`;
  if (seg < 3600) return `${Math.round(seg / 60)} min`;
  return `${String(Math.round((seg / 3600) * 10) / 10).replace('.', ',')} h`;
}

// Por qué un borrador del asistente no se envió solo. El texto viene de evaluarEnvioAutomatico (lib/whatsapp-bot.js) y de atenderConversacionConBot.
export function clasificarMotivoNoEnvio(texto) {
  const t = String(texto || '').trim();
  if (!t) return { clave: 'sin_registro', etiqueta: 'Sin motivo registrado' };
  if (/Un ejecutivo escribió/i.test(t)) return { clave: 'ejecutivo_conversando', etiqueta: 'Un ejecutivo ya estaba conversando' };
  if (/tope diario/i.test(t)) return { clave: 'tope_diario', etiqueta: 'Se alcanzó el tope diario de envíos' };
  if (/respuestas automáticas en esta conversación en la última hora/i.test(t)) return { clave: 'tope_hora', etiqueta: 'Tope por hora en la conversación' };
  if (/revisión automática marcó/i.test(t)) return { clave: 'revision', etiqueta: 'La revisión automática lo frenó' };
  if (/Confianza /.test(t)) return { clave: 'confianza', etiqueta: 'Confianza no alta: lo revisa una persona' };
  if (/audio|video|documento|no entiende/i.test(t)) return { clave: 'multimedia', etiqueta: 'El cliente mandó audio, video o documento' };
  if (/conversación cambió/i.test(t)) return { clave: 'cambio', etiqueta: 'La conversación cambió mientras preparaba la respuesta' };
  if (/error al enviar/i.test(t)) return { clave: 'error_envio', etiqueta: 'Error al enviar por WhatsApp' };
  if (/no escribió ningún texto/i.test(t)) return { clave: 'sin_texto', etiqueta: 'La IA no escribió texto' };
  if (/no está en modo|no está en la lista/i.test(t)) return { clave: 'modo', etiqueta: 'Fuera del modo o de la lista de prueba' };
  if (/Fuera del horario/i.test(t)) return { clave: 'horario', etiqueta: 'Fuera del horario del asistente' };
  return { clave: 'otro', etiqueta: 'Otro motivo' };
}

function agregarUno({ msgs, convs, borradores, auditorias }) {
  // ---- mensajes que mandó el asistente
  const horas = Array(24).fill(0);
  for (const m of msgs) if (m.hora >= 0 && m.hora <= 23) horas[m.hora]++;
  const noche = horas.reduce((s, n, h) => s + ((h >= HORA_NOCHE_DESDE || h <= HORA_NOCHE_HASTA) ? n : 0), 0);
  const conversaciones = new Set(msgs.map(m => m.conversacion_id)).size || convs.length;
  const conEnlace = new Set(msgs.filter(m => m.enlace).map(m => m.conversacion_id)).size;

  // ---- conversaciones en que respondió
  const nuevas = convs.filter(c => c.es_primera).length;
  const conEjecutivo = convs.filter(c => c.paso_a_ejecutivo).length;
  const soloAsistente = convs.length - conEjecutivo;
  const ventas = convs.filter(c => c.venta).length;
  const ventasSoloAsistente = convs.filter(c => c.venta && !c.paso_a_ejecutivo).length;

  // ---- borradores del asistente
  const auto = borradores.filter(b => b.origen === 'auto');
  const enviados = auto.filter(b => b.estado === 'enviado_automatico').length;
  const motivosMapa = new Map();
  const sumarMotivo = texto => {
    const m = clasificarMotivoNoEnvio(texto);
    const f = motivosMapa.get(m.clave) || { ...m, n: 0 };
    f.n++; motivosMapa.set(m.clave, f);
  };
  for (const b of auto) if (b.estado !== 'enviado_automatico') sumarMotivo(b.auto_resultado);
  for (const a of auditorias) sumarMotivo(a.detalle); // casos en que ni siquiera se preparó respuesta (por ejemplo, un ejecutivo conversando)
  const motivos = [...motivosMapa.values()].sort((a, b) => b.n - a.n);
  const noEnviados = motivos.reduce((s, m) => s + m.n, 0);

  const escalados = borradores.filter(b => b.escalar);
  const escMapa = new Map();
  for (const b of escalados) {
    const k = String(b.motivo_esc || 'Sin motivo indicado').trim().slice(0, 110) || 'Sin motivo indicado';
    escMapa.set(k, (escMapa.get(k) || 0) + 1);
  }
  const motivosEscalamiento = [...escMapa.entries()].map(([motivo, n]) => ({ motivo, n })).sort((a, b) => b.n - a.n).slice(0, 5);

  const alertasMapa = new Map();
  for (const b of borradores) for (const a of (Array.isArray(b.alertas) ? b.alertas : [])) {
    const k = String(a).split(':')[0].trim();
    if (k) alertasMapa.set(k, (alertasMapa.get(k) || 0) + 1);
  }
  const alertas = [...alertasMapa.entries()].map(([alerta, n]) => ({ alerta, n })).sort((a, b) => b.n - a.n).slice(0, 5);

  // Qué hicieron las personas con los borradores del asistente (modo sombra y panel)
  const usadosTalCual = borradores.filter(b => b.estado === 'enviado_igual').length;
  const usadosEditados = borradores.filter(b => b.estado === 'enviado_editado').length;
  const descartados = borradores.filter(b => b.estado === 'descartado').length;
  const decididos = usadosTalCual + usadosEditados + descartados;

  return {
    conversaciones, mensajes: msgs.length, respuestaMedianaSeg: mediana(msgs.map(m => m.seg)),
    nuevas, vuelven: convs.length - nuevas,
    soloAsistente, conEjecutivo, pctSolo: pct(soloAsistente, convs.length), pctEjecutivo: pct(conEjecutivo, convs.length),
    conEnlace, pctEnlace: pct(conEnlace, conversaciones),
    ventas, ventasSoloAsistente, pctVenta: pct(ventas, convs.length),
    horas, noche, pctNoche: pct(noche, msgs.length),
    auto: { preparados: auto.length, enviados, noEnviados, motivos, escalados: escalados.length, motivosEscalamiento },
    borradores: { total: borradores.length, usadosTalCual, usadosEditados, descartados, decididos, pctTalCual: pct(usadosTalCual, decididos), pctEditados: pct(usadosEditados, decididos), pctDescartados: pct(descartados, decididos) },
    alertas,
    tokensEntrada: borradores.reduce((s, b) => s + (Number(b.tokens_in) || 0), 0),
    tokensSalida: borradores.reduce((s, b) => s + (Number(b.tokens_out) || 0), 0),
  };
}

// Entradas: filas ya leídas de la base. Cada una trae `prueba` (true si el número está en la lista de prueba del asistente).
// Devuelve { reales, pruebas } con los mismos indicadores para cada grupo.
export function agregarAsistente({ msgs = [], convs = [], borradores = [], auditorias = [] } = {}) {
  const grupo = prueba => agregarUno({
    msgs: msgs.filter(x => !!x.prueba === prueba), convs: convs.filter(x => !!x.prueba === prueba),
    borradores: borradores.filter(x => !!x.prueba === prueba), auditorias: auditorias.filter(x => !!x.prueba === prueba),
  });
  return { reales: grupo(false), pruebas: grupo(true) };
}

// Lee de la base lo que hace falta y lo agrega. `sql` es el cliente de la base (sql.query con parámetros posicionales); `numerosPrueba` son los números
// de la lista de prueba del asistente (solo dígitos; se comparan por los últimos 9). desde / hasta: límites del período (hasta exclusivo).
export async function consultarIndicadoresAsistente(sql, desde, hasta, numerosPrueba = []) {
  const numeros = (numerosPrueba || []).map(n => String(n).replace(/\D/g, '').slice(-9)).filter(Boolean);
  const esPrueba = "COALESCE(right(regexp_replace(ct.whatsapp_id, '[^0-9]', '', 'g'), 9) = ANY($3::text[]), false)";
  const { rows: msgs } = await sql.query(
    `SELECT m.conversacion_id,
            extract(hour FROM m.marca_tiempo AT TIME ZONE 'America/Santiago')::int AS hora,
            ${esPrueba} AS prueba,
            COALESCE(m.contenido_texto ~* 'https?://', false) AS enlace,
            extract(epoch FROM (m.marca_tiempo - prev.marca_tiempo))::int AS seg
     FROM whatsapp_mensajes m
     JOIN whatsapp_conversaciones c ON c.id = m.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     LEFT JOIN LATERAL (
       SELECT p.marca_tiempo FROM whatsapp_mensajes p
       WHERE p.conversacion_id = m.conversacion_id AND p.direccion = 'in' AND p.marca_tiempo <= m.marca_tiempo
       ORDER BY p.marca_tiempo DESC LIMIT 1
     ) prev ON true
     WHERE m.direccion = 'out' AND m.origen = 'bot' AND COALESCE(m.estado, '') <> 'failed' AND m.marca_tiempo >= $1 AND m.marca_tiempo < $2
     LIMIT 20000;`,
    [desde, hasta, numeros]
  );
  const { rows: convs } = await sql.query(
    `WITH primeros AS (SELECT contacto_id, MIN(id) AS primer_conversacion_id FROM whatsapp_conversaciones GROUP BY contacto_id),
          bot AS (
            SELECT m.conversacion_id, MIN(m.marca_tiempo) AS primera FROM whatsapp_mensajes m
            WHERE m.direccion = 'out' AND m.origen = 'bot' AND COALESCE(m.estado, '') <> 'failed' AND m.marca_tiempo >= $1 AND m.marca_tiempo < $2
            GROUP BY m.conversacion_id
          )
     SELECT c.id, ${esPrueba} AS prueba, (c.id = p.primer_conversacion_id) AS es_primera, c.venta_detectada AS venta,
            EXISTS (SELECT 1 FROM whatsapp_mensajes h WHERE h.conversacion_id = c.id AND h.direccion = 'out' AND COALESCE(h.origen, '') <> 'bot'
                      AND COALESCE(h.estado, '') <> 'failed' AND h.marca_tiempo > bot.primera) AS paso_a_ejecutivo
     FROM bot
     JOIN whatsapp_conversaciones c ON c.id = bot.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     JOIN primeros p ON p.contacto_id = c.contacto_id
     LIMIT 20000;`,
    [desde, hasta, numeros]
  );
  const { rows: borradores } = await sql.query(
    `SELECT b.origen, b.estado, b.escalar, left(b.motivo_escalamiento, 110) AS motivo_esc, b.auto_resultado, b.alertas, b.tokens_entrada AS tokens_in, b.tokens_salida AS tokens_out, ${esPrueba} AS prueba
     FROM whatsapp_bot_borradores b
     JOIN whatsapp_conversaciones c ON c.id = b.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     WHERE b.creado_en >= $1 AND b.creado_en < $2 AND b.estado <> 'reemplazado'
     LIMIT 20000;`,
    [desde, hasta, numeros]
  );
  const { rows: auditorias } = await sql.query(
    `SELECT a.detalle, ${esPrueba} AS prueba
     FROM whatsapp_auditoria a
     JOIN whatsapp_conversaciones c ON c.id = a.conversacion_id
     JOIN whatsapp_contactos ct ON ct.id = c.contacto_id AND ct.es_demo = false
     WHERE a.accion = 'bot_no_responde' AND a.created_at >= $1 AND a.created_at < $2
     LIMIT 20000;`,
    [desde, hasta, numeros]
  );
  return agregarAsistente({ msgs, convs, borradores, auditorias });
}

const MODOS = { sombra: 'sombra', prueba: 'prueba', activo: 'activo' };
const TEXTO_MODO = {
  sombra: 'Modo sombra: prepara borradores para que los usen los ejecutivos, pero no envía mensajes a los clientes.',
  prueba: 'Modo prueba: responde solo a los números de la lista de prueba; a los clientes reales les deja borradores.',
  activo: 'Modo activo: responde a los clientes reales dentro de su horario.',
};

// Junta los dos períodos (la semana y la anterior) y decide qué mostrar: clientes reales si los hubo en la semana; si no, las pruebas internas (rotuladas así).
// semana / anterior: resultado de agregarAsistente.
export function resumirAsistente({ semana, anterior, modo = 'sombra' }) {
  const hayReales = (semana.reales.conversaciones || 0) + (semana.reales.auto.preparados || 0) + (semana.reales.borradores.total || 0) > 0;
  const hayPruebas = (semana.pruebas.conversaciones || 0) + (semana.pruebas.auto.preparados || 0) + (semana.pruebas.borradores.total || 0) > 0;
  const alcance = hayReales || !hayPruebas ? 'reales' : 'pruebas';
  const s = semana[alcance], p = anterior[alcance];
  const m = MODOS[modo] || 'sombra';
  const destaca = [];
  if (s.conversaciones) destaca.push({ tono: 'azul', texto: `El asistente IA respondió en <b>${s.conversaciones}</b> ${s.conversaciones === 1 ? 'conversación' : 'conversaciones'} en la semana${alcance === 'pruebas' ? ' (pruebas internas)' : ''}: <b>${s.soloAsistente}</b> ${s.soloAsistente === 1 ? 'quedó' : 'quedaron'} solo con él y <b>${s.conEjecutivo}</b> ${s.conEjecutivo === 1 ? 'pasó' : 'pasaron'} a un ejecutivo.` });
  if (s.auto.noEnviados && s.auto.motivos[0]) destaca.push({ tono: 'amarillo', texto: `Principal motivo por el que el asistente no respondió solo en la semana: <b>${s.auto.motivos[0].etiqueta}</b> (${s.auto.motivos[0].n} de ${s.auto.noEnviados}).` });
  return { modo: m, textoModo: TEXTO_MODO[m], alcance, hayDatos: hayReales || hayPruebas, hayReales, hayPruebas, semana: s, anterior: p, destaca };
}

// Lo mismo para un solo período (la página de Ejecutivos WhatsApp, con el rango que elija la persona). periodo: resultado de agregarAsistente.
export function resumirAsistentePeriodo({ periodo, modo = 'sombra' }) {
  const hayReales = (periodo.reales.conversaciones || 0) + (periodo.reales.auto.preparados || 0) + (periodo.reales.borradores.total || 0) > 0;
  const hayPruebas = (periodo.pruebas.conversaciones || 0) + (periodo.pruebas.auto.preparados || 0) + (periodo.pruebas.borradores.total || 0) > 0;
  const alcance = hayReales || !hayPruebas ? 'reales' : 'pruebas';
  const m = MODOS[modo] || 'sombra';
  return { modo: m, textoModo: TEXTO_MODO[m], alcance, hayDatos: hayReales || hayPruebas, hayReales, hayPruebas, ...periodo[alcance] };
}

// Fila del asistente para la tabla de ejecutivos (mismas columnas que los ejecutivos): solo las conversaciones en que respondió y ningún ejecutivo
// quedó asignado ni se presentó. El asistente nunca inicia ni recontacta.
export function filaAsistente({ total = 0, nuevas = 0, clienteVuelveAHablar = 0 } = {}) {
  return { nombre: NOMBRE_ASISTENTE, nombreCorto: NOMBRE_ASISTENTE, esAsistente: true, total, inicia: 0, nuevas, clienteVuelveAHablar, recontactaProactivo: 0, seguimientos: null };
}
