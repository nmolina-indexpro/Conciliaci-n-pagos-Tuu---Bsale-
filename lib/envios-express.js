// /lib/envios-express.js
// ══════════════════════════════════════════════════════════════════════
// Envíos express (Sitio Web > Envíos express): los pedidos de la tienda con envío "Express" se piden a un courier de entrega el mismo día
// (hoy Uber Direct, ver lib/uber-direct.js) y se siguen desde el ERP. El operador revisa el pedido, pide el courier con un botón y copia el link
// de seguimiento al cliente. El courier es una pieza intercambiable: todo lo de Uber está en este archivo y en uber-direct.js.
// ══════════════════════════════════════════════════════════════════════
import { cotizarUber, crearEntregaUber, leerEntregaUber, cancelarEntregaUber, clavesUber, probarConexionUber } from './uber-direct.js';
import { COMUNAS_CHILE } from './comunas-chile.js';
import { asegurarTablaEnviosExpress } from './db.js';

export const ESTADOS = ['por_pedir', 'courier_pedido', 'en_camino', 'entregado', 'cancelado', 'fallido'];
const ESTADOS_ACTIVOS = ['courier_pedido', 'en_camino'];

// ---------- helpers puros (con pruebas en tests/envios-express.test.js) ----------

// Teléfono chileno a formato internacional (+569XXXXXXXX). Devuelve '' si no se puede.
export function normalizarTelefonoCL(t) {
  let d = String(t || '').replace(/[^\d+]/g, '');
  if (!d) return '';
  if (d.startsWith('+')) return /^\+\d{8,15}$/.test(d) ? d : '';
  d = d.replace(/^0+/, '');
  if (d.startsWith('56') && d.length >= 11) return '+' + d;
  if (d.length === 9) return '+56' + d;
  if (d.length === 8) return '+569' + d; // celular sin el 9 inicial
  return '';
}

// Dirección en el formato de Uber: un JSON (como texto) con la calle, ciudad, región y país.
export function direccionUber({ direccion, comuna, region }) {
  return JSON.stringify({
    street_address: [String(direccion || '').trim()],
    city: String(comuna || '').trim(),
    state: String(region || 'Región Metropolitana').trim(),
    zip_code: '',
    country: 'CL',
  });
}

// Estado interno a partir del estado de Uber (pending, pickup, pickup_complete, dropoff, delivered, canceled, returned).
export function estadoDesdeUber(estadoUber, completa) {
  const e = String(estadoUber || '').toLowerCase();
  if (e === 'delivered') return 'entregado';
  if (e === 'canceled' || e === 'cancelled') return 'cancelado';
  if (e === 'returned') return 'fallido';
  if (e === 'pickup_complete' || e === 'dropoff') return 'en_camino';
  if (e === 'pending' || e === 'pickup') return 'courier_pedido';
  return completa ? 'entregado' : 'courier_pedido';
}

// Uber entrega el monto multiplicado por 100 (en su documentación "fee: 558" es US$5,58), también en pesos chilenos: una cotización de 427500 son $4.275.
// Se guarda y muestra en pesos enteros.
export function montoDesdeUber(fee) {
  if (fee == null || !isFinite(Number(fee))) return null;
  return Math.round(Number(fee) / 100);
}

export function comunaPermitida(config, comuna) {
  const lista = Array.isArray(config && config.comunas) ? config.comunas : [];
  if (!lista.length) return true; // sin lista = todas
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  return lista.some(c => norm(c) === norm(comuna));
}

const RE_HORA = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const aMinutos = h => { const m = RE_HORA.exec(String(h || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

// Deja las franjas en su forma canónica: { dia 0-6, desde 'HH:MM', hasta 'HH:MM' }, con desde < hasta; descarta lo inválido.
export function normalizarFranjas(franjas) {
  const pad = h => { const m = RE_HORA.exec(String(h)); return m ? String(m[1]).padStart(2, '0') + ':' + m[2] : null; };
  return (Array.isArray(franjas) ? franjas : [])
    .map(f => ({ dia: Number(f && f.dia), desde: pad(f && f.desde), hasta: pad(f && f.hasta) }))
    .filter(f => Number.isInteger(f.dia) && f.dia >= 0 && f.dia <= 6 && f.desde && f.hasta && aMinutos(f.desde) < aMinutos(f.hasta))
    .sort((a, b) => a.dia - b.dia || aMinutos(a.desde) - aMinutos(b.desde))
    .slice(0, 50);
}

// Día de la semana (0 = domingo) y minutos desde medianoche en hora de Chile.
export function horaChile(ahora = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ahora);
  const g = t => (p.find(x => x.type === t) || {}).value;
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday'));
  return { dia, minutos: Number(g('hour')) * 60 + Number(g('minute')) };
}

// ¿Está disponible el Envío Express en este momento? Interruptor apagado = no. Sin franjas = sí. Con franjas = solo dentro de alguna.
export function estadoExpress(config, ahora = new Date()) {
  if (!config || !config.activo) return { abierto: false, motivo: 'apagado' };
  const franjas = normalizarFranjas(config.franjas);
  if (!franjas.length) return { abierto: true, motivo: 'sin_horario' };
  const { dia, minutos } = horaChile(ahora);
  const dentro = franjas.some(f => f.dia === dia && minutos >= aMinutos(f.desde) && minutos < aMinutos(f.hasta));
  return { abierto: dentro, motivo: dentro ? 'en_horario' : 'fuera_de_horario' };
}

// Lo mínimo para poder pedir el courier. Devuelve un mensaje en español o null si está todo.
export function faltantesDelPedido(p, config) {
  if (!config || !config.pickup_direccion || !config.pickup_comuna) return 'Falta configurar la dirección de retiro (la tienda) en la pestaña Configuración';
  if (!normalizarTelefonoCL(config.pickup_telefono)) return 'Falta el teléfono de la tienda en la configuración (para que el repartidor pueda llamar)';
  if (!p.direccion || !p.comuna) return 'Al pedido le falta la dirección o la comuna';
  if (!p.cliente_nombre) return 'Al pedido le falta el nombre del cliente';
  if (!normalizarTelefonoCL(p.telefono)) return 'El teléfono del cliente no es válido (el repartidor lo necesita para coordinar)';
  return null;
}

export function armarCuerpoUber(p, config, quoteId) {
  const items = Array.isArray(p.items) && p.items.length ? p.items : [{ nombre: 'Pedido ' + (p.pedido_ref || p.id), cantidad: 1 }];
  const cuerpo = {
    pickup_address: direccionUber({ direccion: config.pickup_direccion, comuna: config.pickup_comuna, region: config.pickup_region }),
    pickup_name: config.pickup_nombre || 'IndexStore',
    pickup_phone_number: normalizarTelefonoCL(config.pickup_telefono),
    dropoff_address: direccionUber({ direccion: p.direccion, comuna: p.comuna, region: p.region }),
    dropoff_name: p.cliente_nombre,
    dropoff_phone_number: normalizarTelefonoCL(p.telefono),
    manifest_items: items.slice(0, 20).map(i => ({ name: String(i.nombre || 'Producto').slice(0, 80), quantity: Math.max(1, Number(i.cantidad) || 1), size: 'small' })),
    external_id: String(p.pedido_ref || p.id).slice(0, 60),
  };
  if (config.pickup_notas) cuerpo.pickup_notes = String(config.pickup_notas).slice(0, 280);
  if (p.indicaciones) cuerpo.dropoff_notes = String(p.indicaciones).slice(0, 280);
  if (config.pickup_lat != null && config.pickup_lng != null) { cuerpo.pickup_latitude = Number(config.pickup_lat); cuerpo.pickup_longitude = Number(config.pickup_lng); }
  if (p.lat != null && p.lng != null) { cuerpo.dropoff_latitude = Number(p.lat); cuerpo.dropoff_longitude = Number(p.lng); }
  if (quoteId) cuerpo.quote_id = quoteId;
  return cuerpo;
}

// ---------- acceso a datos ----------

async function leerConfig(sql) {
  await asegurarTablaEnviosExpress(sql);
  const { rows } = await sql.query('SELECT * FROM envios_express_config WHERE id = 1');
  const c = rows[0] || {};
  return { ...c, comunas: Array.isArray(c.comunas) ? c.comunas : [] };
}

async function leerPedido(sql, id) {
  const { rows } = await sql.query('SELECT * FROM envios_express WHERE id = $1', [id]);
  return rows[0] || null;
}

function guardarEntrega(sql, id, entrega, estado) {
  const d = entrega || {};
  return sql.query(
    `UPDATE envios_express SET courier_ref = COALESCE($2, courier_ref), tracking_url = COALESCE($3, tracking_url), uber_estado = COALESCE($4, uber_estado),
       live_mode = COALESCE($5, live_mode), costo_courier = COALESCE($6, costo_courier), moneda = COALESCE($7, moneda), estado = $8,
       entregado_en = CASE WHEN $8 = 'entregado' AND entregado_en IS NULL THEN now() ELSE entregado_en END, actualizado_en = now()
     WHERE id = $1`,
    [id, d.id || null, d.tracking_url || null, d.status || null, typeof d.live_mode === 'boolean' ? d.live_mode : null,
      montoDesdeUber(d.fee), d.currency || null, estado],
  );
}

// Trae de Shopify los pedidos recientes que eligieron un envío "Express" y los agrega a la cola (los que ya están no se tocan).
async function sincronizarShopify(sql, gql, dias = 10) {
  const desde = new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10);
  const body = await gql(
    `query($q: String!) { orders(first: 60, sortKey: CREATED_AT, reverse: true, query: $q) { nodes {
       id name createdAt cancelledAt displayFinancialStatus email phone note
       shippingLines(first: 3) { nodes { title } }
       shippingAddress { name phone address1 address2 city province latitude longitude }
       customer { displayName phone }
       lineItems(first: 20) { nodes { title quantity } }
     } } }`,
    { q: `created_at:>=${desde} status:open` },
  );
  if (body.errors) throw new Error('Shopify: ' + (body.errors[0] && body.errors[0].message || 'error'));
  let nuevos = 0, revisados = 0;
  for (const o of (body.data && body.data.orders && body.data.orders.nodes) || []) {
    const esExpress = ((o.shippingLines && o.shippingLines.nodes) || []).some(s => /express/i.test(s.title || ''));
    if (!esExpress || o.cancelledAt) continue;
    revisados++;
    const a = o.shippingAddress || {};
    const items = ((o.lineItems && o.lineItems.nodes) || []).map(i => ({ nombre: i.title, cantidad: i.quantity }));
    const r = await sql.query(
      `INSERT INTO envios_express (origen, shopify_order_id, pedido_ref, cliente_nombre, telefono, email, direccion, comuna, region, lat, lng, indicaciones, items)
       VALUES ('shopify', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (shopify_order_id) DO NOTHING RETURNING id`,
      [o.id, o.name, a.name || (o.customer && o.customer.displayName) || null, a.phone || o.phone || (o.customer && o.customer.phone) || null, o.email || null,
        [a.address1, a.address2].filter(Boolean).join(', ') || null, a.city || null, a.province || null,
        a.latitude != null ? a.latitude : null, a.longitude != null ? a.longitude : null, o.note || null, JSON.stringify(items)],
    );
    if (r.rows.length) nuevos++;
  }
  return { nuevos, revisados };
}

// ---------- Sincronización con la tienda (función de Shopify "envio-express-comunas") ----------
// Una Shopify Function no puede leer la hora, así que el ERP le deja escrito en su configuración si el Envío Express está abierto ahora
// (interruptor encendido y dentro de las franjas) y qué comunas tienen cobertura. Se vuelve a escribir cuando cambia algo y, por el cron,
// cuando se cruza el borde de una franja.
export const TITULO_PERSONALIZACION = 'Envío Express por comuna';
const NAMESPACE_FUNCION = '$app:envio-express-comunas';

export function configParaTienda(config, ahora = new Date()) {
  return { abierto: estadoExpress(config, ahora).abierto, comunas: (Array.isArray(config && config.comunas) ? config.comunas : []).map(String).sort(), palabra: 'express' };
}

export async function sincronizarTienda(sql, gql, { forzar = false, ahora = new Date() } = {}) {
  const { rows } = await sql.query('SELECT * FROM envios_express_config WHERE id = 1');
  const config = rows[0];
  if (!config) return { ok: false, error: 'No hay configuración' };
  const carga = configParaTienda(config, ahora);
  const valor = JSON.stringify(carga);
  if (!forzar && config.tienda_estado === valor) return { ok: true, sinCambios: true, abierto: carga.abierto };
  const q = async (consulta, variables) => {
    const b = await gql(consulta, variables);
    if (b.errors && b.errors.length) throw new Error('Shopify: ' + b.errors.map(e => e.message).join('; '));
    return b.data || {};
  };
  const metafields = [{ namespace: NAMESPACE_FUNCION, key: 'function-configuration', type: 'json', value: valor }];
  const existentes = await q(`{ deliveryCustomizations(first: 25) { nodes { id title enabled } } }`);
  const actual = ((existentes.deliveryCustomizations && existentes.deliveryCustomizations.nodes) || []).find(n => n.title === TITULO_PERSONALIZACION);
  let accion;
  if (actual) {
    const r = await q(`mutation($id: ID!, $c: DeliveryCustomizationInput!) { deliveryCustomizationUpdate(id: $id, deliveryCustomization: $c) { userErrors { message } } }`,
      { id: actual.id, c: { title: TITULO_PERSONALIZACION, enabled: true, metafields } });
    const err = r.deliveryCustomizationUpdate && r.deliveryCustomizationUpdate.userErrors;
    if (err && err.length) throw new Error('Shopify: ' + err.map(e => e.message).join('; '));
    accion = 'actualizada';
  } else {
    const fns = await q(`{ shopifyFunctions(first: 50, apiType: "delivery_customization") { nodes { id title handle } } }`);
    const f = ((fns.shopifyFunctions && fns.shopifyFunctions.nodes) || []).find(n => n.handle === 'envio-express-comunas' || /envio-express-comunas/i.test(n.title || ''));
    if (!f) throw new Error('La función "envio-express-comunas" todavía no está desplegada en la tienda (falta ejecutar el despliegue de la app de Shopify)');
    const r = await q(`mutation($c: DeliveryCustomizationInput!) { deliveryCustomizationCreate(deliveryCustomization: $c) { deliveryCustomization { id } userErrors { message } } }`,
      { c: { functionId: f.id, title: TITULO_PERSONALIZACION, enabled: true, metafields } });
    const err = r.deliveryCustomizationCreate && r.deliveryCustomizationCreate.userErrors;
    if (err && err.length) throw new Error('Shopify: ' + err.map(e => e.message).join('; '));
    accion = 'creada';
  }
  await sql.query('UPDATE envios_express_config SET tienda_estado = $1, tienda_sincronizada_en = now() WHERE id = 1', [valor]);
  return { ok: true, accion, abierto: carga.abierto };
}

// Para los guardados de la página: si la tienda no se puede actualizar (permiso faltante, función sin desplegar) no se pierde lo guardado; se avisa.
async function intentarSincronizar(sql, gql) {
  try { return await sincronizarTienda(sql, await gql()); } catch (e) { return { ok: false, error: e.message }; }
}

// Cron cada 10 minutos (Vercel manda Authorization: Bearer CRON_SECRET): si cambió el estado abierto/cerrado, lo escribe en la tienda.
export async function manejarEnviosExpressCron(req, res, { getSql, gql }) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || (req.headers.authorization || '') !== `Bearer ${secreto}`) return res.status(401).json({ error: 'No autorizado' });
  try {
    const sql = await getSql();
    await asegurarTablaEnviosExpress(sql);
    return res.status(200).json(await sincronizarTienda(sql, await gql()));
  } catch (e) {
    return res.status(200).json({ ok: false, error: e.message });
  }
}

// ---------- endpoint (?recurso=envios-express) ----------
export async function manejarEnviosExpress(req, res, sesion, { getSql, gql }) {
  const esAdmin = sesion.rol === 'admin';
  const usuario = sesion.nombre || sesion.email || null;
  try {
    const sql = await getSql();
    await asegurarTablaEnviosExpress(sql);

    if (req.method === 'POST') {
      const b = req.body || {};
      const accion = b.accion;

      if (accion === 'guardar-config') {
        if (!esAdmin) return res.status(403).json({ error: 'Solo un administrador puede cambiar la configuración' });
        const comunas = (Array.isArray(b.comunas) ? b.comunas : []).map(c => String(c).trim()).filter(Boolean).slice(0, 200);
        const num = v => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
        await sql.query(
          `UPDATE envios_express_config SET activo = $1, comunas = $2, hora_corte = $3, pickup_nombre = $4, pickup_direccion = $5, pickup_comuna = $6, pickup_region = $7,
             pickup_telefono = $8, pickup_lat = $9, pickup_lng = $10, pickup_notas = $11, franjas = $12, actualizado_en = now() WHERE id = 1`,
          [!!b.activo, JSON.stringify(comunas), /^\d{1,2}:\d{2}$/.test(b.hora_corte || '') ? b.hora_corte : '15:00', String(b.pickup_nombre || 'IndexStore').trim(),
            String(b.pickup_direccion || '').trim(), String(b.pickup_comuna || '').trim(), String(b.pickup_region || 'Región Metropolitana').trim(),
            String(b.pickup_telefono || '').trim(), num(b.pickup_lat), num(b.pickup_lng), String(b.pickup_notas || '').slice(0, 280), JSON.stringify(normalizarFranjas(b.franjas))],
        );
        return res.status(200).json({ ok: true, tienda: await intentarSincronizar(sql, gql) });
      }

      if (accion === 'sincronizar-tienda') {
        if (!esAdmin) return res.status(403).json({ error: 'Solo un administrador puede sincronizar con la tienda' });
        try { return res.status(200).json(await sincronizarTienda(sql, await gql(), { forzar: true })); } catch (e) { return res.status(200).json({ ok: false, error: e.message }); }
      }

      // Interruptor de encendido y apagado (solo cambia "activo"; las franjas y comunas quedan como están).
      if (accion === 'interruptor') {
        if (!esAdmin) return res.status(403).json({ error: 'Solo un administrador puede encender o apagar el Envío Express' });
        await sql.query(`UPDATE envios_express_config SET activo = $1, actualizado_en = now() WHERE id = 1`, [!!b.activo]);
        return res.status(200).json({ ok: true, activo: !!b.activo, tienda: await intentarSincronizar(sql, gql) });
      }

      if (accion === 'probar-conexion') {
        if (!esAdmin) return res.status(403).json({ error: 'Solo un administrador puede probar la conexión' });
        try { return res.status(200).json(await probarConexionUber()); } catch (e) { return res.status(200).json({ ok: false, error: e.message }); }
      }

      if (accion === 'sincronizar-shopify') {
        const r = await sincronizarShopify(sql, await gql(), Math.max(1, Math.min(30, Number(b.dias) || 10)));
        return res.status(200).json({ ok: true, ...r });
      }

      if (accion === 'crear') {
        const nombre = String(b.cliente_nombre || '').trim(), direccion = String(b.direccion || '').trim(), comuna = String(b.comuna || '').trim();
        if (!nombre || !direccion || !comuna) return res.status(200).json({ error: 'Faltan el nombre, la dirección o la comuna' });
        const items = (Array.isArray(b.items) ? b.items : []).map(i => ({ nombre: String(i.nombre || '').slice(0, 80), cantidad: Math.max(1, Number(i.cantidad) || 1) })).filter(i => i.nombre);
        const { rows } = await sql.query(
          `INSERT INTO envios_express (origen, pedido_ref, cliente_nombre, telefono, direccion, comuna, region, indicaciones, items, precio_cobrado, creado_por)
           VALUES ('manual', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [String(b.pedido_ref || '').trim() || null, nombre, String(b.telefono || '').trim() || null, direccion, comuna, String(b.region || 'Región Metropolitana').trim(),
            String(b.indicaciones || '').slice(0, 280) || null, JSON.stringify(items), b.precio_cobrado ? Math.round(Number(b.precio_cobrado)) : null, usuario],
        );
        return res.status(200).json({ ok: true, id: rows[0].id });
      }

      const id = Number(b.id);
      if (!id) return res.status(400).json({ error: 'Acción desconocida' });
      const pedido = await leerPedido(sql, id);
      if (!pedido) return res.status(200).json({ error: 'No existe ese pedido' });

      if (accion === 'editar') {
        await sql.query(
          `UPDATE envios_express SET cliente_nombre = $2, telefono = $3, direccion = $4, comuna = $5, indicaciones = $6, precio_cobrado = $7, notas = $8, actualizado_en = now() WHERE id = $1`,
          [id, String(b.cliente_nombre || '').trim() || null, String(b.telefono || '').trim() || null, String(b.direccion || '').trim() || null, String(b.comuna || '').trim() || null,
            String(b.indicaciones || '').slice(0, 280) || null, b.precio_cobrado ? Math.round(Number(b.precio_cobrado)) : null, String(b.notas || '').slice(0, 500) || null],
        );
        return res.status(200).json({ ok: true });
      }

      if (accion === 'cotizar' || accion === 'pedir-courier') {
        const config = await leerConfig(sql);
        const falta = faltantesDelPedido(pedido, config);
        if (falta) return res.status(200).json({ error: falta });
        if (accion === 'pedir-courier') {
          if (pedido.courier_ref && pedido.estado !== 'cancelado' && pedido.estado !== 'fallido') return res.status(200).json({ error: 'Este pedido ya tiene un courier pedido' });
          if (!comunaPermitida(config, pedido.comuna) && !b.forzar) return res.status(200).json({ error: 'La comuna ' + pedido.comuna + ' no está en la cobertura configurada', fueraDeCobertura: true });
        }
        let cot;
        try { cot = await cotizarUber(armarCuerpoUber(pedido, config)); } catch (e) { return res.status(200).json({ error: e.message }); }
        if (accion === 'cotizar') {
          await sql.query('UPDATE envios_express SET cotizacion_id = $2, costo_courier = $3, moneda = $4, actualizado_en = now() WHERE id = $1', [id, cot.id || null, montoDesdeUber(cot.fee), cot.currency || null]);
          return res.status(200).json({ ok: true, cotizacion: { fee: montoDesdeUber(cot.fee), moneda: cot.currency, minutos: cot.duration, retiro_min: cot.pickup_duration } });
        }
        let ent;
        try { ent = await crearEntregaUber(armarCuerpoUber(pedido, config, cot.id)); } catch (e) {
          await sql.query('UPDATE envios_express SET notas = $2, actualizado_en = now() WHERE id = $1', [id, 'Último intento: ' + e.message]);
          return res.status(200).json({ error: e.message });
        }
        await sql.query('UPDATE envios_express SET cotizacion_id = $2, pedido_courier_en = now(), pedido_courier_por = $3 WHERE id = $1', [id, cot.id || null, usuario]);
        await guardarEntrega(sql, id, ent, estadoDesdeUber(ent.status, ent.complete));
        return res.status(200).json({ ok: true, tracking_url: ent.tracking_url || null, live_mode: ent.live_mode });
      }

      if (accion === 'actualizar-estado') {
        if (!pedido.courier_ref) return res.status(200).json({ error: 'Este pedido no tiene courier pedido' });
        let ent;
        try { ent = await leerEntregaUber(pedido.courier_ref); } catch (e) { return res.status(200).json({ error: e.message }); }
        await guardarEntrega(sql, id, ent, estadoDesdeUber(ent.status, ent.complete));
        return res.status(200).json({ ok: true, estado: estadoDesdeUber(ent.status, ent.complete) });
      }

      if (accion === 'marcar') {
        if (!ESTADOS.includes(b.estado)) return res.status(200).json({ error: 'Estado no válido' });
        await sql.query(`UPDATE envios_express SET estado = $2, entregado_en = CASE WHEN $2 = 'entregado' AND entregado_en IS NULL THEN now() ELSE entregado_en END, actualizado_en = now() WHERE id = $1`, [id, b.estado]);
        return res.status(200).json({ ok: true });
      }

      if (accion === 'cancelar') {
        if (pedido.courier_ref && ESTADOS_ACTIVOS.includes(pedido.estado)) {
          try { await cancelarEntregaUber(pedido.courier_ref); } catch (e) { return res.status(200).json({ error: 'Uber no pudo cancelar la entrega: ' + e.message }); }
        }
        await sql.query(`UPDATE envios_express SET estado = 'cancelado', actualizado_en = now() WHERE id = $1`, [id]);
        return res.status(200).json({ ok: true });
      }

      if (accion === 'eliminar') {
        if (!esAdmin) return res.status(403).json({ error: 'Solo un administrador puede eliminar' });
        if (pedido.courier_ref && ESTADOS_ACTIVOS.includes(pedido.estado)) return res.status(200).json({ error: 'Cancela primero la entrega con el courier' });
        await sql.query('DELETE FROM envios_express WHERE id = $1', [id]);
        return res.status(200).json({ ok: true });
      }

      return res.status(400).json({ error: 'Acción desconocida' });
    }
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    // Los envíos con courier en curso se refrescan al abrir la página (máximo 8 por visita para no demorar).
    const { rows: activos } = await sql.query(`SELECT id, courier_ref FROM envios_express WHERE estado = ANY($1) AND courier_ref IS NOT NULL ORDER BY actualizado_en ASC LIMIT 8`, [ESTADOS_ACTIVOS]);
    await Promise.all(activos.map(async a => {
      try { const ent = await leerEntregaUber(a.courier_ref); await guardarEntrega(sql, a.id, ent, estadoDesdeUber(ent.status, ent.complete)); } catch { /* se reintenta en la próxima visita */ }
    }));
    const config = await leerConfig(sql);
    const { rows: pedidos } = await sql.query('SELECT * FROM envios_express ORDER BY creado_en DESC LIMIT 300');
    const claves = clavesUber();
    const rm = COMUNAS_CHILE.regiones.find(r => r.codigo === 'RM');
    return res.status(200).json({
      esAdmin, config: { ...config, tienda_estado: undefined }, pedidos, ahora: estadoExpress(config),
      tienda: { sincronizada_en: config.tienda_sincronizada_en || null, estado: config.tienda_estado ? JSON.parse(config.tienda_estado) : null },
      uber: { configurado: !claves.faltan.length, faltan: claves.faltan },
      comunasRM: rm ? rm.comunas : [],
    });
  } catch (err) {
    return res.status(200).json({ error: 'No se pudo leer Envíos express: ' + err.message });
  }
}
