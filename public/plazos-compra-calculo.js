// /public/plazos-compra-calculo.js
// Cálculo de "Compras > Plazos de compra": hasta qué fecha hay que pagar cada producto para no quedar sin stock, y cuántas unidades pedir. Funciones puras (sin DOM ni red):
// en el navegador quedan en window.PLAZOS (así cambiar la fecha de pago es instantáneo) y en Node se cargan con import (correo de aviso y pruebas).
//
//  · RITMO = unidades vendidas por día en los últimos 6 meses (183 días). Si el producto estuvo sin stock, se calcula solo sobre los días con stock (tope: el doble del promedio simple).
//  · SE AGOTA = día en que se termina lo que hay hoy más lo que viene en camino (envíos y pedidos ya marcados).
//  · PAGAR ANTES DE = día en que se agota − días que demora en llegar − colchón.
//  · PEDIR = lo que falta para vender durante los meses elegidos (más el colchón) desde que llega, descontando lo que quede en bodega ese día.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(); else raiz.PLAZOS = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const VENTANA_DIAS = 183;
  const DIAS_MES = 30.4;
  const HORIZONTE = 900; // días que se simulan hacia adelante
  const CONFIG_DEFECTO = {
    lineas: {
      'CARGADOR ORIGINAL': { dias: 60, meses: 3, colchon: 14 },
      'BATERIA ORIGINAL': { dias: 60, meses: 3, colchon: 14 },
      'CARGADOR DAXIS': { dias: 60, meses: 3, colchon: 14 },
      'BATERIA DAXIS': { dias: 60, meses: 3, colchon: 14 },
    },
    agrupar: 30, // se juntan en un mismo pedido los productos cuyo plazo cae dentro de estos días desde el primero
    aviso: 14,   // el correo avisa cuando faltan estos días o menos para un plazo
    minimo: 6,   // unidades vendidas en 6 meses para avisar (menos que eso es demasiado irregular)
  };

  const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
  const entre = (x, min, max, def) => { const n = Number(x); return x !== '' && x != null && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const diasEntre = (desde, hasta) => Math.round((Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000);

  function normalizarConfig(c) {
    const e = c && typeof c === 'object' ? c : {};
    const origen = e.lineas && typeof e.lineas === 'object' && Object.keys(e.lineas).length ? e.lineas : CONFIG_DEFECTO.lineas;
    const lineas = {};
    for (const [cat, v] of Object.entries(origen).slice(0, 40)) {
      lineas[String(cat).slice(0, 80)] = { dias: Math.round(entre(v?.dias, 0, 365, 60)), meses: entre(v?.meses, 0.5, 12, 3), colchon: Math.round(entre(v?.colchon, 0, 120, 14)) };
    }
    return { lineas, agrupar: Math.round(entre(e.agrupar, 0, 120, 30)), aviso: Math.round(entre(e.aviso, 0, 90, 14)), minimo: Math.round(entre(e.minimo, 1, 500, 6)) };
  }

  // p: { ventas, diasSin, diasVida, dudoso } de los últimos 183 días.
  function ritmo(p) {
    const dias = Math.max(30, Math.min(VENTANA_DIAS, num(p.diasVida) || VENTANA_DIAS)); // un producto recién creado no se promedia sobre menos de 30 días
    const base = Math.max(0, num(p.ventas)) / dias;
    const sin = Math.min(dias, num(p.diasSin));
    let r = base;
    if (!p.dudoso && sin > 0 && dias - sin >= 60) {
      const conStock = Math.max(0, num(p.ventas)) / (dias - sin);
      r = Math.min(Math.max(base, conStock), base * 2);
    }
    return { dia: r, mes: r * DIAS_MES, baseMes: base * DIAS_MES, corregido: r > base * 1.05 };
  }

  // Stock simulado día a día. entradas: [{ d (días desde hoy, ≥ 0), cantidad }]. Devuelve el nivel al COMIENZO del día `hasta` (con lo que llega ese día) o, sin `hasta`, cuándo se agota.
  function simular(stock, porDia, entradas, hasta) {
    const llega = new Map();
    for (const e of entradas) llega.set(e.d, (llega.get(e.d) || 0) + e.cantidad);
    const ultima = entradas.reduce((m, e) => Math.max(m, e.d), 0);
    let s = Math.max(0, stock), primerQuiebre = null;
    for (let d = 0; d <= HORIZONTE; d++) {
      s += llega.get(d) || 0;
      if (hasta != null && d === hasta) return { nivel: s };
      if (s <= 1e-9) {
        if (primerQuiebre == null) primerQuiebre = d;
        if (hasta == null && d >= ultima) return { agota: d, primerQuiebre };
      }
      s = Math.max(0, s - porDia);
    }
    return hasta != null ? { nivel: s } : { agota: HORIZONTE, primerQuiebre };
  }

  // Todo lo de un producto. `pago` = días desde hoy en que se pagaría (si no se pasa, el día límite).
  function evaluar(p, linea, hoy, pago) {
    const r = ritmo(p);
    const entradas = (p.enCamino || []).map((e) => ({ d: Math.max(0, diasEntre(hoy, e.llega)), cantidad: num(e.cantidad) }));
    const camino = entradas.reduce((s, e) => s + e.cantidad, 0);
    const { agota, primerQuiebre } = r.dia > 0 ? simular(p.stock, r.dia, entradas) : { agota: HORIZONTE, primerQuiebre: null };
    const limite = agota - linea.dias - linea.colchon;
    const diaPago = Math.max(0, pago != null ? pago : limite);
    const llegada = diaPago + linea.dias;
    const nivel = simular(p.stock, r.dia, entradas, llegada).nivel;
    const despues = entradas.filter((e) => e.d > llegada).reduce((s, e) => s + e.cantidad, 0);
    const cantidad = Math.max(0, Math.ceil(r.dia * (linea.meses * DIAS_MES + linea.colchon) - nivel - despues - 1e-9));
    return {
      ...p, ritmo: r, enCaminoTotal: camino, agota, fechaAgota: sumarDias(hoy, agota), limite, fechaLimite: sumarDias(hoy, Math.max(0, limite)),
      atrasado: limite <= 0, cantidad, diaPago, fechaLlegada: sumarDias(hoy, llegada), diasSinStockSiPaga: Math.max(0, llegada - agota),
      // Se agota antes de que llegue algo que ya está pedido
      huecoAntesDeLlegar: primerQuiebre != null && primerQuiebre < agota ? sumarDias(hoy, primerQuiebre) : null,
    };
  }

  // datos: { hoy, productos: [{ sku, nombre, categoria, stock, ventas, diasSin, diasVida, dudoso, excluido, enCamino }] }
  // fechaPago (opcional, 'AAAA-MM-DD'): "si pago este día, qué se me quiebra y cuánto pido".
  function planificar(datos, config, fechaPago) {
    const cfg = normalizarConfig(config);
    const hoy = datos.hoy;
    const pago = fechaPago ? Math.max(0, diasEntre(hoy, fechaPago)) : null;
    const activos = [], excluidos = [];
    for (const p of datos.productos || []) {
      const linea = cfg.lineas[p.categoria];
      if (!linea) continue;
      if (p.excluido) { excluidos.push(p); continue; }
      if (num(p.ventas) < cfg.minimo) continue;
      activos.push({ p, linea, e: evaluar(p, linea, hoy, pago) });
    }
    // Fecha del próximo pedido: la que se pidió o el primer plazo (entre los que de verdad necesitan unidades)
    const conCompra = activos.filter((a) => evaluar(a.p, a.linea, hoy, Math.max(0, a.e.limite)).cantidad > 0);
    const diaProximo = pago != null ? pago : (conCompra.length ? Math.max(0, Math.min(...conCompra.map((a) => a.e.limite))) : null);
    const filas = activos.map((a) => {
      const enPedido = diaProximo != null && a.e.limite <= diaProximo + cfg.agrupar && conCompra.includes(a);
      const e = enPedido ? evaluar(a.p, a.linea, hoy, diaProximo) : a.e;
      return { ...e, linea: a.linea, enPedido: enPedido && e.cantidad > 0 };
    }).sort((x, y) => x.limite - y.limite || y.ritmo.dia - x.ritmo.dia);
    const pedido = filas.filter((f) => f.enPedido);
    return {
      hoy, config: cfg, filas, excluidos,
      proximo: diaProximo == null || !pedido.length ? null : {
        fecha: sumarDias(hoy, diaProximo), dias: diaProximo, productos: pedido.length, unidades: pedido.reduce((s, f) => s + f.cantidad, 0),
        conQuiebre: pedido.filter((f) => f.diasSinStockSiPaga > 0).length,
      },
      atrasados: filas.filter((f) => f.atrasado && f.cantidad > 0).length,
      porVencer: filas.filter((f) => !f.atrasado && f.limite <= cfg.aviso && f.cantidad > 0).length,
    };
  }

  return { VENTANA_DIAS, CONFIG_DEFECTO, normalizarConfig, ritmo, simular, evaluar, planificar, sumarDias, diasEntre };
});
