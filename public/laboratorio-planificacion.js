// Laboratorio de inventario: planificación por producto (demanda, ABC/XYZ, stock de seguridad, punto de reposición, compra sugerida, proyección y excepciones).
// Funciones puras, sin DOM ni base de datos: en el navegador quedan en window.PLAN y en Node se cargan con require (pruebas).
// Todo se calcula sobre las SEMANAS completas (el período en curso no entra). Un dato que no existe queda en null, nunca en 0.
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.PLAN = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const PARAMETROS = {
    semanasDemanda: 26,      // semanas que promedian la demanda
    revision: 7,             // cada cuántos días se revisa y se compra
    leadImportado: 60,       // días de reposición cuando no hay plazo por categoría en Plazos de compra
    leadNacional: 15,
    servicioA: 97.5, servicioB: 95, servicioC: 90, // nivel de servicio objetivo por clase ABC (%)
    abcA: 80, abcB: 95,      // % acumulado de la venta neta
    xyzX: 0.5, xyzY: 1.0,    // variabilidad semanal (desviación / promedio)
    coberturaExceso: 180,    // días de cobertura sobre los que hay sobrestock
    demandaPlan: 'promedio', // demanda para planificar: 'promedio' (corregido por quiebres) o 'pronostico'
  };
  const HORIZONTE = 400;

  const num = (x, def = 0) => { const n = Number(x); return Number.isFinite(n) ? n : def; };
  const redondear = (n, d = 1) => { const f = 10 ** d; return Math.round(num(n) * f) / f; };
  const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const diasEntre = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

  function normalizarParametros(p) {
    const e = p && typeof p === 'object' ? p : {};
    const entre = (k, min, max) => { const n = Number(e[k]); return e[k] !== '' && e[k] != null && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : PARAMETROS[k]; };
    const r = {
      semanasDemanda: Math.round(entre('semanasDemanda', 4, 52)), revision: Math.round(entre('revision', 0, 90)),
      leadImportado: Math.round(entre('leadImportado', 0, 365)), leadNacional: Math.round(entre('leadNacional', 0, 365)),
      servicioA: entre('servicioA', 50, 99.9), servicioB: entre('servicioB', 50, 99.9), servicioC: entre('servicioC', 50, 99.9),
      abcA: entre('abcA', 10, 99), abcB: entre('abcB', 10, 100), xyzX: entre('xyzX', 0.1, 5), xyzY: entre('xyzY', 0.1, 10),
      coberturaExceso: Math.round(entre('coberturaExceso', 30, 1000)),
      demandaPlan: e.demandaPlan === 'pronostico' ? 'pronostico' : 'promedio',
    };
    if (r.abcB < r.abcA) r.abcB = r.abcA;
    if (r.xyzY < r.xyzX) r.xyzY = r.xyzX;
    return r;
  }

  // Inversa de la normal estándar (aproximación de Acklam): cuántas desviaciones hay que guardar para un nivel de servicio.
  function zDe(porcentaje) {
    const p = Math.min(0.999, Math.max(0.5, num(porcentaje, 95) / 100));
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    if (p > 0.97575) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  const promedio = (l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : 0);
  const desviacion = (l) => { if (l.length < 2) return 0; const m = promedio(l); return Math.sqrt(l.reduce((s, x) => s + (x - m) ** 2, 0) / (l.length - 1)); };

  const indicesCompletos = (periodos) => periodos.map((x, i) => (x.enCurso ? -1 : i)).filter((i) => i >= 0);

  // Demanda por semana corregida por quiebres: ventas ÷ días con stock × 7, con tope del doble del promedio simple (igual criterio que Plazos de compra).
  function demanda(p, periodos, semanas) {
    const idx = indicesCompletos(periodos).slice(-semanas).filter((i) => p.q[i] != null || p.v[i]); // solo semanas en que el producto existía
    const ventas = idx.reduce((s, i) => s + num(p.v[i]), 0);
    const dias = idx.reduce((s, i) => s + periodos[i].dias, 0);
    const conStock = idx.reduce((s, i) => s + Math.max(0, periodos[i].dias - num(p.q[i])), 0);
    const bruta = dias ? (ventas / dias) * 7 : 0;
    const confiable = conStock >= 28;
    const semana = confiable ? Math.min((ventas / conStock) * 7, bruta * 2) : bruta;
    // Semanas con stock casi toda la semana: las de quiebre no dicen cuánto se habría vendido.
    const limpias = idx.filter((i) => num(p.q[i]) < 4).map((i) => num(p.v[i]));
    const sigma = limpias.length >= 4 ? desviacion(limpias) : Math.sqrt(Math.max(0, semana));
    return { semana, bruta, sigma, pocosDatos: !confiable, semanasUsadas: idx.length, ventas, dias, conStock };
  }

  // Stock proyectado día a día. llegadas: [{ llega, cantidad }]. niveles[0] = hoy.
  function proyectar(stock, porDia, llegadas, hoy, dias) {
    const porFecha = new Map();
    for (const e of llegadas || []) { const d = Math.max(0, diasEntre(hoy, e.llega)); porFecha.set(d, (porFecha.get(d) || 0) + num(e.cantidad)); }
    const niveles = [];
    let s = Math.max(0, num(stock)), agota = null;
    for (let d = 0; d <= dias; d++) {
      s += porFecha.get(d) || 0;
      if (d > 0) s = Math.max(0, s - porDia);
      niveles.push(s);
      if (agota == null && porDia > 0 && s <= 1e-9) agota = d;
    }
    return { niveles, agotaEn: agota, fechaAgota: agota == null ? null : sumarDias(hoy, agota) };
  }

  const RE_IMPORTADO = /daxis|importaci[oó]n directa/i;
  function origenDe(p) {
    if (RE_IMPORTADO.test(p.proveedor || '') || /daxis/i.test((p.nombre || '') + ' ' + (p.categoria || ''))) return 'importado';
    if ((p.llegadas || []).some((e) => e.origen === 'transito')) return 'importado';
    return p.proveedor ? 'nacional' : null;
  }

  function plazoDe(p, origen, lineas, par) {
    const linea = lineas && lineas[p.categoria];
    if (linea && Number.isFinite(Number(linea.dias))) return { dias: Number(linea.dias), fuente: 'Plazos de compra' };
    return origen === 'importado' ? { dias: par.leadImportado, fuente: 'supuesto para importado' } : { dias: par.leadNacional, fuente: 'supuesto para nacional' };
  }

  // Lo de un producto que no depende de los demás (la clase ABC se asigna después, con todos).
  function analizarBase(p, periodos, par) {
    const idx = indicesCompletos(periodos);
    const suma = (k, l) => l.reduce((s, i) => s + num(p[k][i]), 0);
    const activos = idx.filter((i) => p.q[i] != null || p.v[i]);
    const conStock = activos.filter((i) => num(p.q[i]) < 4).map((i) => num(p.v[i]));
    const media = promedio(conStock);
    const diasActivos = activos.reduce((s, i) => s + periodos[i].dias, 0);
    const diasSin = suma('q', idx);
    return {
      v4: redondear(suma('v', idx.slice(-4))), v13: redondear(suma('v', idx.slice(-13))), v52: redondear(suma('v', idx)),
      neto52: Math.round(suma('n', idx)), diasSin, eventos: num(p.quiebres),
      pctSin: diasActivos ? redondear((diasSin / diasActivos) * 100) : null,
      disponibilidad: diasActivos ? redondear(100 - (diasSin / diasActivos) * 100) : null,
      semanasActivas: activos.length,
      cv: media > 0 && conStock.length >= 8 ? redondear(desviacion(conStock) / media, 2) : null,
    };
  }

  // Demanda, stock de seguridad, reposición, estado y riesgo de un producto (abc ya asignado).
  function planear(p, base, periodos, par, lineas, hoy, ajuste = {}) {
    const d = demanda(p, periodos, par.semanasDemanda);
    // Si se planifica con pronóstico (y el producto tiene), la demanda y su variación salen de él; si no, del promedio corregido.
    const fc = par.demandaPlan === 'pronostico' && p.pron && p.pron.ok ? p.pron : null;
    // Se calcula con la demanda y la seguridad tal como se muestran, para que a mano (y en las fórmulas del Excel) dé lo mismo.
    const demSem = redondear((fc ? fc.semana : d.semana) * (ajuste.factor != null ? ajuste.factor : 1), 2);
    const porDia = demSem / 7;
    const origen = origenDe(p);
    const plazo = plazoDe(p, origen, lineas, par);
    const lead = ajuste.lead != null ? ajuste.lead : plazo.dias;
    const servicio = ajuste.servicio != null ? ajuste.servicio : base.abc === 'A' ? par.servicioA : base.abc === 'B' ? par.servicioB : par.servicioC;
    const llegadas = [...(p.llegadas || [])];
    if (ajuste.pedido > 0) llegadas.push({ origen: 'simulado', referencia: 'Pedido simulado', cantidad: ajuste.pedido, llega: sumarDias(hoy, lead) });
    const transito = llegadas.reduce((s, e) => s + num(e.cantidad), 0);
    const stock = num(p.stock);
    const sigmaBase = fc ? fc.rmse : d.sigma;
    const sigma = sigmaBase * (ajuste.factor != null ? ajuste.factor : 1); // si la demanda se simula más alta, su variación crece igual
    const seguridad = porDia > 0 ? Math.ceil(zDe(servicio) * sigma * Math.sqrt((lead + par.revision) / 7) - 1e-9) : 0;
    const puntoReposicion = porDia > 0 ? porDia * lead + seguridad : 0;
    const objetivo = porDia > 0 ? porDia * (lead + par.revision) + seguridad : 0;
    const sugerida = porDia > 0 ? Math.max(0, Math.ceil(objetivo - Math.max(0, stock) - transito - 1e-9)) : 0;
    const cobertura = porDia > 0 ? Math.max(0, stock) / porDia : null;
    const proy = proyectar(stock, porDia, llegadas, hoy, HORIZONTE);
    let estado;
    if (base.v52 <= 0) estado = stock > 0 ? 'sin_movimiento' : 'sin_demanda';
    else if (porDia <= 0) estado = stock > 0 ? 'sobrestock' : 'sin_demanda';
    else if (stock <= 0) estado = 'quiebre';
    else if (cobertura < lead) estado = 'critico';
    else if (stock + transito <= puntoReposicion) estado = 'reponer';
    else if (cobertura > par.coberturaExceso) estado = 'sobrestock';
    else estado = 'ok';
    const riesgo = porDia <= 0 ? null : (stock <= 0 || (proy.agotaEn != null && proy.agotaEn < lead)) ? 'alto' : (proy.agotaEn != null && proy.agotaEn < lead + par.revision) ? 'medio' : 'bajo';
    const idx = indicesCompletos(periodos);
    const previas = idx.slice(-27, -1).filter((i) => p.q[i] != null && p.q[i] < 4).map((i) => num(p.v[i]));
    const ultima = num(p.v[idx[idx.length - 1]]);
    const antes4 = idx.slice(-30, -4).reduce((s, i) => s + num(p.v[i]), 0) / 26;
    return {
      demSem, demCalculo: { ventas: d.ventas, dias: d.dias, conStock: d.conStock, semanas: d.semanasUsadas }, demBruta: redondear(d.bruta, 2), sigma: redondear(sigmaBase, 2), pocosDatos: d.pocosDatos, conPronostico: !!fc,
      origen, lead, leadFuente: ajuste.lead != null ? 'simulado' : plazo.fuente, servicio, z: redondear(zDe(servicio), 2),
      transito: redondear(transito), llegadas, atrasadas: llegadas.filter((e) => e.atrasado).length,
      seguridad: porDia > 0 ? seguridad : null, puntoReposicion: porDia > 0 ? Math.ceil(puntoReposicion - 1e-9) : null,
      necesidad: porDia > 0 ? Math.max(0, Math.ceil(objetivo - Math.max(0, stock) - 1e-9)) : 0, // lo que habría que comprar si no viniera nada en camino
      sugerida, cobertura: cobertura == null ? null : Math.round(cobertura + 1e-9), agotaEn: proy.agotaEn, fechaAgota: proy.fechaAgota, estado, riesgo,
      extraordinaria: previas.length >= 8 && ultima >= 3 && ultima > promedio(previas) + 3 * Math.max(desviacion(previas), 0.5),
      acelerada: base.v4 >= 4 && base.v4 / 4 > 2 * antes4,
      inconsistente: stock < 0 || p.categoria === 'Sin categoría',
    };
  }

  // Analiza todos los productos: deja en cada uno p.a = { ...base, abc, xyz, clase, ...planificación }. Devuelve los mismos productos.
  function analizar(productos, periodos, parametros, lineas, hoy) {
    const par = normalizarParametros(parametros);
    for (const p of productos) p.a = analizarBase(p, periodos, par);
    const conVenta = productos.filter((p) => p.a.neto52 > 0).sort((x, y) => y.a.neto52 - x.a.neto52);
    const total = conVenta.reduce((s, p) => s + p.a.neto52, 0);
    let acumulado = 0;
    for (const p of conVenta) { const antes = (acumulado / total) * 100; acumulado += p.a.neto52; p.a.abc = antes < par.abcA ? 'A' : antes < par.abcB ? 'B' : 'C'; }
    for (const p of productos) {
      p.a.abc = p.a.abc || null;
      p.a.xyz = p.a.cv == null ? null : p.a.cv <= par.xyzX ? 'X' : p.a.cv <= par.xyzY ? 'Y' : 'Z';
      p.a.clase = p.a.abc ? p.a.abc + (p.a.xyz || '–') : null;
      Object.assign(p.a, planear(p, p.a, periodos, par, lineas, hoy));
    }
    return productos;
  }

  const ESTADOS = {
    quiebre: { nombre: 'Quiebre', tono: 'rojo', orden: 0 }, critico: { nombre: 'Crítico', tono: 'rojo', orden: 1 }, reponer: { nombre: 'Por reponer', tono: 'ambar', orden: 2 },
    ok: { nombre: 'OK', tono: 'verde', orden: 3 }, sobrestock: { nombre: 'Sobrestock', tono: 'ambar', orden: 4 }, sin_movimiento: { nombre: 'Sin movimiento', tono: 'gris', orden: 5 },
    sin_demanda: { nombre: 'Sin demanda', tono: 'gris', orden: 6 },
  };
  const RIESGOS = { alto: { nombre: 'Alto', tono: 'rojo', orden: 0 }, medio: { nombre: 'Medio', tono: 'ambar', orden: 1 }, bajo: { nombre: 'Bajo', tono: 'verde', orden: 2 } };

  // Gestión por excepciones: cada una es un filtro sobre los productos analizados.
  const EXCEPCIONES = [
    { id: 'quiebre', nombre: 'Con quiebre de stock', tono: 'rojo', detalle: 'Sin stock hoy y con demanda', cumple: (p) => p.a.estado === 'quiebre' },
    { id: 'agotarse', nombre: 'Próximos a agotarse', tono: 'rojo', detalle: 'El stock alcanza menos que el plazo de reposición', cumple: (p) => p.a.estado === 'critico' },
    { id: 'reponer', nombre: 'Bajo el punto de reposición', tono: 'ambar', detalle: 'Stock más tránsito no cubre el plazo más la seguridad', cumple: (p) => p.a.estado === 'reponer' },
    { id: 'atrasadas', nombre: 'Compras atrasadas', tono: 'ambar', detalle: 'Mercadería cuya fecha de llegada ya pasó', cumple: (p) => p.a.atrasadas > 0 },
    { id: 'extraordinaria', nombre: 'Ventas extraordinarias', tono: 'ambar', detalle: 'La última semana vendió muy sobre lo habitual', cumple: (p) => p.a.extraordinaria },
    { id: 'acelerada', nombre: 'Demanda muy superior al promedio', tono: 'ambar', detalle: 'Las últimas 4 semanas duplican las 26 anteriores', cumple: (p) => p.a.acelerada },
    { id: 'exceso', nombre: 'Exceso de inventario', tono: 'ambar', detalle: 'Más días de cobertura que el máximo', cumple: (p) => p.a.estado === 'sobrestock' },
    { id: 'sin_movimiento', nombre: 'Sin movimiento', tono: 'gris', detalle: 'Con stock y sin ventas en 52 semanas', cumple: (p) => p.a.estado === 'sin_movimiento' },
    { id: 'inconsistente', nombre: 'Datos por revisar', tono: 'gris', detalle: 'Stock negativo o producto sin categoría', cumple: (p) => p.a.inconsistente },
  ];

  return { PARAMETROS, HORIZONTE, ESTADOS, RIESGOS, EXCEPCIONES, normalizarParametros, zDe, demanda, proyectar, origenDe, planear, analizar, sumarDias, diasEntre };
});
