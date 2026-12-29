// Laboratorio de inventario: la pantalla. Carga los datos una vez y todo (tabla, filtros, gráficos, excepciones) se calcula en el navegador.
// Cálculos: laboratorio-calculo.js (LAB), laboratorio-planificacion.js (PLAN), laboratorio-tabla.js (TABLA), laboratorio-formulas.js (FORM) y
// laboratorio-pronostico.js (PRON). Gráficos: laboratorio-graficos.js (GRAF). Secciones propias: laboratorio-ui-formulas.js (UIFORM) y laboratorio-paneles.js (UIPAN).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmt = (n, d = 1) => (n == null ? '—' : new Intl.NumberFormat('es-CL', { maximumFractionDigits: d }).format(n));
  const fmtPesos = (n) => (n == null ? '—' : '$' + new Intl.NumberFormat('es-CL').format(Math.round(n)));
  const fmtFecha = (f) => (f ? f.slice(8, 10) + '-' + f.slice(5, 7) + '-' + f.slice(0, 4) : '—');
  const fmtMomento = (v) => (v ? new Date(v).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const METRICAS = { v: 'Vendidas', q: 'Días sin stock', st: 'Stock al cierre', e: 'Entradas', n: 'Venta neta' };
  const AZUL = '#2563EB', TEAL = '#0F766E', ROJO = '#DC2626', AMBAR = '#D97706', OSCURO = '#1E3A8A', GRIS = '#6B7280';
  const ALTO_FILA = 26, PREFS = 'labInventario.v2';

  // ── Columnas ────────────────────────────────────────────────────────────
  const nd = '<span class="nd">—</span>';
  const n0 = (v) => (v == null ? nd : fmt(v));
  const chip = (texto, tono) => `<span class="chip ${tono}">${esc(texto)}</span>`;
  const num = (id, titulo, ancho, valor, extra = {}) => ({ id, titulo, ancho, tipo: 'num', valor, html: (p) => n0(valor(p)), suma: false, ...extra });
  const txt = (id, titulo, ancho, valor, extra = {}) => ({ id, titulo, ancho, tipo: 'texto', valor, html: (p) => (valor(p) ? esc(valor(p)) : nd), ...extra });
  const COLUMNAS = [
    txt('sku', 'SKU', 108, (p) => p.sku, { fija: true, html: (p) => `<span style="font-family:'IBM Plex Mono',monospace">${esc(p.sku)}</span>` }),
    txt('nombre', 'Producto', 220, (p) => p.nombre, { fija: true }),
    txt('categoria', 'Categoría', 112, (p) => p.categoria),
    txt('marca', 'Marca', 90, (p) => p.marca),
    txt('proveedor', 'Proveedor', 130, (p) => p.proveedor),
    txt('origen', 'Origen', 82, (p) => p.a.origen),
    num('stock', 'Disponible', 76, (p) => p.stock, { suma: true, ayuda: 'Stock de hoy en todas las bodegas', html: (p) => `<b class="${p.stock <= 0 && p.a.demSem > 0 ? 'alerta' : ''}">${fmt(p.stock)}</b>` }),
    num('transito', 'En tránsito', 74, (p) => p.a.transito, { suma: true, ayuda: 'Productos en tránsito y pedidos marcados' }),
    num('demSem', 'Demanda/sem', 84, (p) => p.a.demSem, { suma: true, ayuda: 'Promedio semanal corregido por los días sin stock', html: (p) => fmt(p.a.demSem, 2) + (p.a.pocosDatos && p.a.demSem > 0 ? ' <span class="nd" title="Menos de 4 semanas con stock: poco confiable">?</span>' : '') }),
    num('v4', 'Ventas 4 sem', 78, (p) => p.a.v4, { suma: true }),
    num('v13', 'Ventas 13 sem', 80, (p) => p.a.v13, { suma: true }),
    num('v52', 'Ventas 52 sem', 80, (p) => p.a.v52, { suma: true }),
    num('neto52', 'Venta neta 52 sem', 110, (p) => p.a.neto52, { suma: true, html: (p) => fmtPesos(p.a.neto52) }),
    num('cobertura', 'Cobertura (días)', 82, (p) => p.a.cobertura, { ayuda: 'Días que alcanza el stock disponible a la demanda actual', html: (p) => (p.a.cobertura == null ? nd : `<span class="${p.a.cobertura < p.a.lead ? 'alerta' : ''}">${p.a.cobertura > 999 ? '+999' : fmt(p.a.cobertura)}</span>`) }),
    num('diasSin', 'Días sin stock', 76, (p) => p.a.diasSin, { suma: true, ayuda: 'En las 52 semanas completas' }),
    num('pctSin', '% sin stock', 70, (p) => p.a.pctSin, { html: (p) => (p.a.pctSin == null ? nd : `<span class="${p.a.pctSin > 20 ? 'alerta' : ''}">${fmt(p.a.pctSin)}%</span>`) }),
    num('eventos', 'Eventos quiebre', 74, (p) => p.a.eventos, { suma: true, ayuda: 'Veces que se quedó sin stock' }),
    num('disponibilidad', 'Disponib. 52 sem', 84, (p) => p.a.disponibilidad, { html: (p) => (p.a.disponibilidad == null ? nd : fmt(p.a.disponibilidad) + '%') }),
    txt('clase', 'ABC/XYZ', 66, (p) => p.a.clase),
    num('cv', 'Variabilidad', 76, (p) => p.a.cv, { html: (p) => (p.a.cv == null ? nd : fmt(p.a.cv, 2)) }),
    num('lead', 'Plazo (días)', 70, (p) => p.a.lead),
    num('seguridad', 'Stock segur.', 74, (p) => p.a.seguridad, { suma: true }),
    num('puntoReposicion', 'Punto reposic.', 82, (p) => p.a.puntoReposicion, { suma: true }),
    num('necesidad', 'Falta sin tránsito', 84, (p) => p.a.necesidad, { suma: true, ayuda: 'Lo que habría que comprar si no viniera nada en camino' }),
    { id: 'llega', titulo: 'Próxima llegada', ancho: 96, tipo: 'texto', valor: (p) => proxima(p)?.llega || '', filtrable: (p) => (proxima(p) ? fmtFecha(proxima(p).llega) : ''), ayuda: 'Primera llegada prevista. En rojo: el stock se acaba antes.',
      html: (p) => {
        const l = proxima(p);
        if (!l) return nd;
        const antes = p.a.cobertura != null && p.a.cobertura < PLAN.diasEntre(base().hoy, l.llega);
        return `<span class="${antes ? 'alerta' : ''}" title="${esc(l.referencia || l.origen)}${l.atrasado ? ' · atrasado' : ''}${antes ? ' · se agota antes de que llegue' : ''}">${fmtFecha(l.llega)}</span>`;
      } },
    num('sugerida', 'Compra sugerida', 84, (p) => p.a.sugerida, { suma: true, html: (p) => (p.a.sugerida > 0 ? `<b>${fmt(p.a.sugerida)}</b>` : fmt(p.a.sugerida)) }),
    { id: 'estado', titulo: 'Estado', ancho: 104, tipo: 'texto', valor: (p) => PLAN.ESTADOS[p.a.estado].orden, filtrable: (p) => PLAN.ESTADOS[p.a.estado].nombre, html: (p) => chip(PLAN.ESTADOS[p.a.estado].nombre, PLAN.ESTADOS[p.a.estado].tono) },
    { id: 'riesgo', titulo: 'Riesgo', ancho: 66, tipo: 'texto', valor: (p) => (p.a.riesgo ? PLAN.RIESGOS[p.a.riesgo].orden : null), filtrable: (p) => (p.a.riesgo ? PLAN.RIESGOS[p.a.riesgo].nombre : ''), html: (p) => (p.a.riesgo ? chip(PLAN.RIESGOS[p.a.riesgo].nombre, PLAN.RIESGOS[p.a.riesgo].tono) : nd) },
    txt('agota', 'Se agota', 84, (p) => p.a.fechaAgota, { html: (p) => (p.a.fechaAgota ? fmtFecha(p.a.fechaAgota) : nd) }),
    txt('ultimaCompra', 'Última compra', 90, (p) => p.ultimaCompra, { html: (p) => (p.ultimaCompra ? fmtFecha(p.ultimaCompra) : nd) }),
  ];
  // ── Pronóstico: se calcula solo cuando se pide y queda guardado en el producto ──
  const pronosticoDe = (p) => p.pron || (p.pron = PRON.pronosticar(p, datos.semana.periodos));
  const fc = (p) => { const f = pronosticoDe(p); return f.ok ? f : null; };
  const dif = (p) => { const f = fc(p); return f && p.a.demSem > 0 ? Math.round(((f.semana - promedioDe(p)) / Math.max(0.01, promedioDe(p))) * 100) || 0 : null; };
  const promedioDe = (p) => p.a.demPromedio ?? p.a.demSem; // el promedio corregido, aunque se esté planificando con el pronóstico
  COLUMNAS.push(
    num('demProm', 'Promedio corregido', 86, (p) => promedioDe(p), { suma: true, ayuda: 'Promedio semanal corregido por los días sin stock', html: (p) => fmt(promedioDe(p), 2) }),
    num('pronSem', 'Pronóstico/sem', 86, (p) => (fc(p) ? fc(p).semana : null), { suma: true, ayuda: 'Pronóstico semanal (promedio de las próximas 4 semanas)', html: (p) => (fc(p) ? `<b>${fmt(fc(p).semana, 2)}</b>` : `<span class="nd" title="${esc(pronosticoDe(p).motivo)}">—</span>`) }),
    num('pronDif', 'Pronóst. vs prom.', 82, dif, { ayuda: 'Diferencia del pronóstico contra el promedio corregido', html: (p) => (dif(p) == null ? nd : `<span class="${Math.abs(dif(p)) >= 50 ? 'alerta' : ''}">${dif(p) > 0 ? '+' : ''}${fmt(dif(p))}%</span>`) }),
    txt('pronMetodo', 'Método', 150, (p) => (fc(p) ? fc(p).metodo.nombre : ''), { titular: (p) => (fc(p) ? fc(p).metodo.parametros : pronosticoDe(p).motivo) }),
    num('pronError', 'Error medio', 72, (p) => (fc(p) ? fc(p).mae : null), { ayuda: 'Cuántas unidades por semana se equivocó, en promedio, en las semanas de prueba' }),
    num('pronWape', 'Error %', 66, (p) => (fc(p) ? fc(p).wape : null), { ayuda: 'Error total sobre la venta total de las semanas de prueba', html: (p) => (fc(p) && fc(p).wape != null ? fmt(fc(p).wape) + '%' : nd) }),
    num('pronSesgo', 'Sesgo', 62, (p) => (fc(p) ? fc(p).sesgo : null), { ayuda: 'Positivo: pronostica de más. Negativo: de menos.', html: (p) => (fc(p) ? (fc(p).sesgo > 0 ? '+' : '') + fmt(fc(p).sesgo, 2) : nd) }),
  );
  const POR_ID = new Map(COLUMNAS.map((c) => [c.id, c]));
  const FIJAS = COLUMNAS.length; // de aquí en adelante van las columnas de fórmulas propias

  // ── Fórmulas propias: cada publicada es una columna «f:codigo» ──
  let formulas = [], editorFormulas = false, entornoActual = null, calculadas = new WeakMap();
  const publicadas = () => new Map(formulas.filter((f) => f.publicada).map((f) => [f.codigo, f.publicada]));
  const entorno = () => entornoActual || (entornoActual = FORM.entorno(datos.semana.periodos, S.parametros, pronosticoDe));
  const semanal = (p) => (datos.semana.porSku || (datos.semana.porSku = new Map(datos.semana.productos.map((x) => [x.sku, x])))).get(p.sku);

  function columnaFormula(codigo, def, compilada) {
    const valorDe = (prod) => {
      const p = semanal(prod) || prod;
      let m = calculadas.get(p);
      if (!m) calculadas.set(p, m = new Map());
      if (!m.has(codigo)) m.set(codigo, compilada.evaluar(p, entorno()));
      return m.get(codigo);
    };
    const mostrar = (v) => (v == null ? '' : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : typeof v === 'number' ? Math.round(v * 10 ** def.decimales) / 10 ** def.decimales : v);
    return {
      id: 'f:' + codigo, codigo, titulo: def.titulo, ancho: compilada.tipo === 'texto' ? 120 : 96, tipo: compilada.tipo === 'num' ? 'num' : 'texto', suma: false, decimales: def.decimales, unidad: def.unidad, formula: true,
      ayuda: 'Fórmula propia: ' + def.expresion, valor: (p) => { const v = valorDe(p).valor; return typeof v === 'boolean' ? (v ? 'Sí' : 'No') : v; },
      exportar: (p) => mostrar(valorDe(p).valor),
      html: (p) => { const r = valorDe(p); return r.valor == null ? `<span class="nd" title="${esc(r.motivo)}">—</span>` : typeof r.valor === 'number' ? fmt(r.valor, def.decimales) : esc(mostrar(r.valor)); },
    };
  }
  function registrarFormulas() {
    for (const c of COLUMNAS.splice(FIJAS)) POR_ID.delete(c.id);
    calculadas = new WeakMap(); entornoActual = null;
    const defs = publicadas();
    for (const [codigo, def] of defs) {
      const c = FORM.compilar(def, { codigo, formulas: defs });
      if (!c.ok) continue;
      const col = columnaFormula(codigo, def, c);
      COLUMNAS.push(col); POR_ID.set(col.id, col);
    }
  }
  async function cargarFormulas() {
    try {
      const d = await (await fetch('/api/negocio?recurso=laboratorio-formulas')).json();
      formulas = d.formulas || []; editorFormulas = !!d.editor;
    } catch { formulas = []; }
    if (datos.semana) registrarFormulas();
  }

  // Las excepciones de planificación más la del pronóstico (que necesita calcularlo).
  const EXCEPCIONES = [...PLAN.EXCEPCIONES, { id: 'pronostico', nombre: 'Pronósticos por revisar', tono: 'ambar', detalle: 'Se aleja 50 % o más de la demanda usada, o viene corrido hacia un lado',
    cumple: (p) => p.a.v52 > 0 && PRON.porRevisar(fc(p), promedioDe(p)) }];

  // ── Secciones ───────────────────────────────────────────────────────────
  const BASE = ['sku', 'nombre'];
  const SECCIONES = {
    resumen: { nombre: 'Resumen', ancha: true },
    demanda: { nombre: 'Demanda', tab: 'demanda', cols: ['categoria', 'stock', 'transito', 'demSem', 'v4', 'v52', 'cobertura', 'diasSin', 'eventos', 'clase', 'sugerida', 'estado'], orden: [{ col: 'v52', dir: -1 }], periodos: true, metrica: 'v' },
    inventario: { nombre: 'Inventario', tab: 'inventario', cols: ['categoria', 'stock', 'transito', 'llega', 'demSem', 'cobertura', 'seguridad', 'puntoReposicion', 'agota', 'disponibilidad', 'riesgo', 'estado'], orden: [{ col: 'riesgo', dir: 1 }, { col: 'v52', dir: -1 }], metrica: 'st', mostrar: 'todos' },
    abc: { nombre: 'ABC / XYZ', tab: 'demanda', matriz: true, cols: ['categoria', 'clase', 'neto52', 'v52', 'cv', 'demSem', 'stock', 'cobertura', 'estado'], orden: [{ col: 'neto52', dir: -1 }], metrica: 'v' },
    quiebres: { nombre: 'Quiebres', tab: 'demanda', cols: ['categoria', 'stock', 'diasSin', 'pctSin', 'eventos', 'demSem', 'transito', 'clase', 'sugerida', 'estado'], orden: [{ col: 'diasSin', dir: -1 }], periodos: true, metrica: 'q', mostrar: 'conquiebre' },
    sobrestock: { nombre: 'Sobrestock', tab: 'inventario', cols: ['categoria', 'stock', 'v52', 'demSem', 'cobertura', 'clase', 'proveedor', 'ultimaCompra', 'estado'], orden: [{ col: 'stock', dir: -1 }], metrica: 'st', mostrar: 'todos', filtro: (p) => p.a.estado === 'sobrestock' || p.a.estado === 'sin_movimiento' },
    // Incluye lo que no hay que comprar porque ya viene (sugerida 0 con tránsito), para que el cruce se vea.
    compra: { nombre: 'Compra sugerida', tab: 'abastecimiento', cols: ['sugerida', 'necesidad', 'transito', 'llega', 'stock', 'demSem', 'puntoReposicion', 'lead', 'proveedor', 'origen', 'clase', 'riesgo', 'estado'], orden: [{ col: 'riesgo', dir: 1 }, { col: 'sugerida', dir: -1 }], metrica: 'v', mostrar: 'todos', filtro: (p) => p.a.sugerida > 0 || (p.a.necesidad > 0 && p.a.transito > 0) },
    proveedores: { nombre: 'Proveedores', ancha: true },
    simulaciones: { nombre: 'Simulaciones', atajo: true },
    forecast: { nombre: 'Forecast', tab: 'forecast', cols: ['categoria', 'stock', 'demProm', 'pronSem', 'pronDif', 'pronMetodo', 'pronError', 'pronWape', 'pronSesgo', 'clase', 'estado'], orden: [{ col: 'v52', dir: -1 }], periodos: false, metrica: 'v' },
    formulas: { nombre: 'Fórmulas', ancha: true, propia: true },
    paneles: { nombre: 'Mis paneles', ancha: true, propia: true },
  };
  const FILTROS_VACIOS = { busca: '', categoria: '', marca: '', proveedor: '', abc: '', xyz: '', estado: '', riesgo: '', origen: '', mostrar: 'ventas', excepcion: '' };

  // ── Estado de la pantalla ───────────────────────────────────────────────
  const S = {
    seccion: 'demanda', periodo: 'semana', rango: 52, filtros: { ...FILTROS_VACIOS }, filtrosCol: {}, ordenes: [...SECCIONES.demanda.orden], agrupar: '',
    cerrados: new Set(), porPeriodo: true, metrica: 'v', columnas: {}, anchos: {}, parametros: { ...PLAN.PARAMETROS }, proporcion: 55, panel: 'ambos',
    sel: null, marcados: new Set(), tab: 'demanda', metodo: null, zoom: null, horizonte: 13, ocultas: new Set(), sim: { factor: 100, lead: null, servicio: null, pedido: 0 },
  };
  const datos = {}; // { semana, mes } tal como llegan del servidor
  let filas = [], lista = [], columnasVisibles = [], vistas = [], vistaActual = '', rolActual = null, completando = false;

  const base = () => datos.semana;
  const actual = () => datos[S.periodo] || datos.semana;
  const seccion = () => SECCIONES[S.seccion];

  function guardarPrefs() {
    try { localStorage.setItem(PREFS, JSON.stringify({ columnas: S.columnas, anchos: S.anchos, parametros: S.parametros, proporcion: S.proporcion, rango: S.rango, horizonte: S.horizonte })); } catch { /* sin almacenamiento */ }
  }
  function leerPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS) || '{}');
      Object.assign(S, { columnas: p.columnas || {}, anchos: p.anchos || {}, proporcion: p.proporcion || 55, rango: p.rango || 52, horizonte: p.horizonte || 13 });
      S.parametros = PLAN.normalizarParametros(p.parametros);
    } catch { /* preferencias dañadas: valores por defecto */ }
  }

  // ── Carga ───────────────────────────────────────────────────────────────
  async function traer(periodo) {
    const res = await fetch('/api/negocio?recurso=laboratorio-inventario&periodo=' + periodo);
    const d = await res.json();
    if (d.error) throw new Error(d.error + (d.detail ? ' — ' + d.detail : ''));
    return d;
  }

  function analizar() {
    const d = base(), conPron = S.parametros.demandaPlan === 'pronostico';
    if (conPron) for (const p of d.productos) pronosticoDe(p);
    PLAN.analizar(d.productos, d.periodos, S.parametros, d.lineas, d.hoy);
    for (const p of d.productos) {
      p.res = LAB.resumir(p, d.periodos);
      p.a.demPromedio = p.a.conPronostico ? Math.round(PLAN.demanda(p, d.periodos, S.parametros.semanasDemanda).semana * 100) / 100 : p.a.demSem;
    }
    calculadas = new WeakMap(); entornoActual = null;
    if (datos.mes) enlazarMes();
  }
  // Las cifras de planificación siempre salen de las semanas; la vista mensual solo cambia columnas y gráficos.
  function enlazarMes() {
    const porSku = new Map(base().productos.map((p) => [p.sku, p]));
    datos.mes.porSku = new Map(datos.mes.productos.map((p) => [p.sku, p]));
    for (const p of datos.mes.productos) { const s = porSku.get(p.sku); if (s) { p.a = s.a; p.res = LAB.resumir(p, datos.mes.periodos); } }
  }

  async function cargar(silencioso) {
    if (!silencioso) { $('labEstado').style.display = ''; $('labEstado').className = 'vacio'; $('labEstado').textContent = 'Cargando ventas y stock… puede tardar unos segundos.'; }
    try {
      datos.semana = await traer('semana');
      datos.mes = S.periodo === 'mes' ? await traer('mes') : null;
      registrarFormulas();
      analizar();
      $('labEstado').style.display = 'none';
      $('labSimulado').innerHTML = datos.semana.simulado ? '<div class="simulado">DATOS SIMULADOS — vista previa de diseño. Ningún producto ni cifra es real.</div>' : '';
      llenarListas();
      pintarAviso();
      mostrarSeccion();
    } catch (err) {
      if (silencioso) return;
      $('labEstado').style.display = ''; $('labEstado').className = 'error'; $('labEstado').textContent = 'No se pudo cargar: ' + err.message;
    }
  }

  async function setPeriodo(p) {
    if (p === S.periodo) return;
    // Primero llegan los datos y recién después se cambia el período: mientras tanto la tabla sigue en semanas.
    if (p === 'mes' && !datos.mes) {
      $('labEstado').style.display = ''; $('labEstado').className = 'vacio'; $('labEstado').textContent = 'Cargando la vista mensual…';
      try { datos.mes = await traer('mes'); enlazarMes(); $('labEstado').style.display = 'none'; }
      catch (err) { $('labEstado').className = 'error'; $('labEstado').textContent = 'No se pudo cargar la vista mensual: ' + err.message; return; }
    }
    S.periodo = p; S.zoom = null;
    $('btnSemana').classList.toggle('activo', p === 'semana'); $('btnMes').classList.toggle('activo', p === 'mes');
    S.ordenes = S.ordenes.filter((o) => !o.col.startsWith('p:'));
    llenarRango();
    if (seccion().ancha) return;
    armarTabla(); ficha();
  }

  // ── Datos que faltan ────────────────────────────────────────────────────
  function pintarAviso() {
    const est = base().estado;
    $('labSinc').innerHTML = `Ventas leídas: <b>${fmtMomento(est.ventasLeidasEn)}</b><br>Stock leído: <b>${fmtMomento(est.stockLeidoEn)}</b>`;
    if (completando) return;
    if (est.completo) { $('labAviso').innerHTML = ''; return; }
    const falta = [];
    if (est.ventasMesesFaltan.length) falta.push(`las ventas de ${est.ventasMesesFaltan.length} ${est.ventasMesesFaltan.length === 1 ? 'mes' : 'meses'} (${est.ventasMesesFaltan.join(', ')})`);
    falta.push(...est.stockFalta);
    $('labAviso').innerHTML = `<div class="aviso">Los datos están <b>incompletos</b>: falta traer ${esc(falta.join(', '))}. Mientras tanto las ventas, los días sin stock y las sugerencias pueden salir errados.` +
      (rolActual === 'admin' ? ' <button class="btn mini" onclick="APP.completar()">Completar desde Bsale</button>' : ' Pídele a un administrador que los complete.') + '</div>';
  }

  const pedir = async (url) => {
    const res = await fetch(url, { method: 'POST' });
    const d = await res.json();
    if (d.error) throw new Error(d.error + (d.detail ? ' — ' + d.detail : ''));
    return d;
  };

  // Trae de Bsale lo que falte, por tandas, con el avance en %.
  async function completar() {
    if (completando) return;
    completando = true;
    const est = base().estado, caja = $('labAviso');
    const avance = (pct, texto) => { caja.innerHTML = `<div class="aviso"><b>${pct}%</b><span class="avance"><i style="width:${pct}%"></i></span>${esc(texto)}. Deja la página abierta.</div>`; };
    const meses = est.ventasMesesFaltan, pasos = meses.length + (est.stockFalta.length ? 1 : 0);
    try {
      for (let m = 0; m < meses.length; m++) {
        for (let i = 0; i < 400; i++) {
          const d = await pedir('/api/negocio?recurso=ventas-detalle-sync&mes=' + meses[m]);
          avance(Math.min(99, Math.round(((m + d.porcentaje / 100) / pasos) * 100)), 'Trayendo las ventas de ' + meses[m]);
          if (d.completo || (d.docs && d.docs.completo)) break; // los costos no se usan aquí
        }
      }
      if (est.stockFalta.length) {
        for (let i = 0; i < 600; i++) {
          const d = await pedir('/api/negocio?recurso=stock-historico-sync' + (i === 0 ? '&abrir=1&forzar=1' : ''));
          avance(Math.min(99, Math.round(((meses.length + d.porcentaje / 100) / pasos) * 100)), 'Stock histórico: leyendo ' + d.fase);
          if (d.completo) break;
        }
      }
    } catch (err) {
      completando = false;
      caja.innerHTML = `<div class="error">Se cortó la lectura: ${esc(err.message)}. <button class="btn mini" onclick="APP.completar()">Continuar</button></div>`;
      return;
    }
    completando = false;
    cargar();
  }

  // Pone al día las ventas de hoy (lo mismo que hace Detalle de ventas) y vuelve a leer.
  async function ponerAlDiaHoy() {
    try {
      for (let i = 0; i < 8; i++) {
        const d = await pedir('/api/negocio?recurso=ventas-detalle-hoy');
        if (d.necesitaMes) return false;
        if (d.listo) return true;
      }
    } catch { /* se muestran las ventas ya leídas */ }
    return false;
  }
  async function actualizar() {
    if (completando) return;
    $('labSinc').innerHTML = 'Actualizando…';
    await ponerAlDiaHoy();
    await cargar(true);
    if (base()) pintarAviso();
  }

  // ── Filtros ─────────────────────────────────────────────────────────────
  function llenarListas() {
    const prods = base().productos;
    const poner = (id, clave, todos, valores) => {
      const lista = valores || [...new Set(prods.map((p) => p[clave]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
      $(id).innerHTML = `<option value="">${todos}</option>` + lista.map((v) => (Array.isArray(v) ? `<option value="${esc(v[0])}">${esc(v[1])}</option>` : `<option>${esc(v)}</option>`)).join('');
      $(id).value = S.filtros[clave] || '';
    };
    poner('fCategoria', 'categoria', 'Todas las categorías');
    poner('fMarca', 'marca', 'Todas las marcas');
    poner('fProveedor', 'proveedor', 'Todos los proveedores');
    poner('fAbc', 'abc', 'ABC', ['A', 'B', 'C']);
    poner('fXyz', 'xyz', 'XYZ', ['X', 'Y', 'Z']);
    poner('fEstado', 'estado', 'Todos los estados', Object.entries(PLAN.ESTADOS).map(([k, v]) => [k, v.nombre]));
    poner('fRiesgo', 'riesgo', 'Todo riesgo', Object.entries(PLAN.RIESGOS).map(([k, v]) => [k, 'Riesgo ' + v.nombre.toLowerCase()]));
    poner('fOrigen', 'origen', 'Nacional e importado', [['nacional', 'Nacional'], ['importado', 'Importado'], ['sin', 'Origen sin dato']]);
    $('fMostrar').value = S.filtros.mostrar;
    $('fBusca').value = S.filtros.busca;
    llenarRango();
  }
  function llenarRango() {
    const opciones = S.periodo === 'mes' ? [[52, 'Últimos 12 meses'], [26, 'Últimos 6 meses'], [13, 'Últimos 3 meses']] : [[52, 'Últimas 52 semanas'], [26, 'Últimas 26 semanas'], [13, 'Últimas 13 semanas']];
    $('selRango').innerHTML = opciones.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    $('selRango').value = S.rango;
  }
  // Períodos completos del rango elegido más el que está en curso (índices dentro de actual().periodos).
  function indicesRango() {
    const n = actual().periodos.length;
    const cuantos = S.periodo === 'mes' ? Math.round((S.rango / 52) * 12) : S.rango;
    const desde = Math.max(0, n - 1 - cuantos);
    return Array.from({ length: n - desde }, (_, i) => desde + i);
  }

  const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Filtros de arriba (sin la sección ni las columnas): son los que también usan el resumen y los proveedores.
  function filtradosGlobal(ignorarMostrar) {
    const f = S.filtros, palabras = sinTildes(f.busca).split(/\s+/).filter(Boolean);
    return base().productos.filter((p) => {
      if (f.categoria && p.categoria !== f.categoria) return false;
      if (f.marca && p.marca !== f.marca) return false;
      if (f.proveedor && p.proveedor !== f.proveedor) return false;
      if (f.abc && p.a.abc !== f.abc) return false;
      if (f.xyz && p.a.xyz !== f.xyz) return false;
      if (f.estado && p.a.estado !== f.estado) return false;
      if (f.riesgo && p.a.riesgo !== f.riesgo) return false;
      if (f.origen && (p.a.origen || 'sin') !== f.origen) return false;
      if (!ignorarMostrar) {
        if (f.mostrar === 'ventas' && !(p.a.v52 > 0)) return false;
        if (f.mostrar === 'sinstock' && !(p.stock <= 0)) return false;
        if (f.mostrar === 'conquiebre' && !(p.a.diasSin > 0 && p.a.v52 > 0)) return false;
      }
      if (palabras.length) { const t = sinTildes(p.sku + ' ' + p.nombre); if (!palabras.every((x) => t.includes(x))) return false; }
      return true;
    });
  }

  function calcularFilas() {
    const sec = seccion(), exc = EXCEPCIONES.find((e) => e.id === S.filtros.excepcion);
    let l = filtradosGlobal(!!exc);
    if (exc) l = l.filter(exc.cumple);
    else if (sec.filtro) l = l.filter(sec.filtro);
    l = TABLA.filtrarColumnas(l, S.filtrosCol, POR_ID_TABLA());
    filas = TABLA.ordenarVarias(l, S.ordenes, POR_ID_TABLA());
  }

  // Columnas de la tabla: las elegidas para la sección y, si se activan, una por período (la más nueva primero).
  function columnasDeSeccion() {
    const ids = S.columnas[S.seccion] || seccion().cols || SECCIONES.demanda.cols;
    return [...BASE, ...ids.filter((id) => POR_ID.has(id) && !BASE.includes(id))].map((id) => POR_ID.get(id));
  }
  function columnasPeriodo() {
    if (!S.porPeriodo) return [];
    const d = actual(), m = S.metrica;
    const delProducto = (p) => (S.periodo === 'mes' ? d.porSku.get(p.sku) : p);
    return indicesRango().reverse().map((i) => {
      const per = d.periodos[i];
      const valor = (p) => { const x = delProducto(p); if (!x) return null; return m === 'v' && x.q[i] == null && !x.v[i] ? null : x[m][i]; };
      return {
        id: 'p:' + i, titulo: etiqueta(per) + (per.enCurso ? ' *' : ''), ayuda: METRICAS[m] + ' — ' + rangoTexto(per), ancho: m === 'n' ? 86 : 52, tipo: 'num', valor, suma: m !== 'st', periodo: true,
        html: (p) => { const v = valor(p); return v == null ? nd : m === 'n' ? fmtPesos(v) : v ? fmt(v) : '<span class="nd">0</span>'; },
        clase: (p) => { const x = delProducto(p), q = x && x.q[i]; return q > 0 ? (q >= per.dias / 2 ? 'quiebre-fuerte' : 'quiebre') : ''; },
        titular: (p) => { const x = delProducto(p), q = x && x.q[i]; return q > 0 ? `${q} ${q === 1 ? 'día' : 'días'} sin stock` : ''; },
      };
    });
  }
  let mapaTabla = new Map();
  const POR_ID_TABLA = () => mapaTabla;

  const etiqueta = (p) => (S.periodo === 'mes' ? MESES[Number(p.ini.slice(5, 7)) - 1] + ' ' + p.ini.slice(2, 4) : p.ini.slice(8, 10) + '-' + p.ini.slice(5, 7));
  const rangoTexto = (p) => (S.periodo === 'mes' ? etiqueta(p) : `semana del ${fmtFecha(p.ini)} al ${fmtFecha(p.fin)}`) + (p.enCurso ? ' (en curso)' : '');

  // ── Tabla maestra (solo se dibujan las filas visibles) ──────────────────
  const anchoDe = (c) => S.anchos[c.id] || c.ancho;

  function armarTabla() {
    columnasVisibles = [{ id: 'marca_fila', ancho: 26, fija: true, sel: true }, ...columnasDeSeccion(), ...columnasPeriodo()];
    mapaTabla = new Map(columnasVisibles.filter((c) => !c.sel).map((c) => [c.id, c]));
    for (const c of COLUMNAS) if (!mapaTabla.has(c.id)) mapaTabla.set(c.id, c); // ordenar o filtrar por una columna oculta sigue funcionando
    S.ordenes = S.ordenes.filter((o) => mapaTabla.has(o.col));
    const movil = window.innerWidth <= 900;
    let izq = 0;
    for (const c of columnasVisibles) {
      c.w = movil && c.id === 'sku' ? 0 : movil && c.id === 'nombre' ? 150 : anchoDe(c);
      if (c.fija) { c.izq = izq; izq += c.w; }
    }
    const visibles = columnasVisibles.filter((c) => c.w > 0);
    columnasVisibles = visibles;
    const ultimaFija = [...visibles].reverse().find((c) => c.fija);
    for (const c of visibles) c.clases = `${c.fija ? 'fija' : ''} ${c === ultimaFija ? 'ultima-fija' : ''} ${c.tipo === 'num' ? 'num' : ''}`;
    const flecha = (id) => { const i = S.ordenes.findIndex((o) => o.col === id); return i < 0 ? '' : (S.ordenes[i].dir > 0 ? ' ▲' : ' ▼') + (S.ordenes.length > 1 ? i + 1 : ''); };
    const estilo = (c) => (c.fija ? ` style="left:${c.izq}px"` : '');
    const cab = visibles.map((c) => c.sel
      ? `<th class="${c.clases}"${estilo(c)}><input type="checkbox" id="chkTodos" title="Marcar todos los filtrados"></th>`
      : `<th class="${c.clases}"${estilo(c)} data-col="${c.id}" ${!c.fija && !c.periodo ? 'draggable="true"' : ''} title="${esc((c.ayuda ? c.ayuda + '. ' : '') + 'Clic: ordenar. Mayús + clic: agregar otro orden.')}">${esc(c.titulo)}${flecha(c.id)}<span class="asa" data-asa="${c.id}"></span></th>`).join('');
    const filtro = visibles.map((c) => c.sel ? `<th class="${c.clases}"${estilo(c)}></th>`
      : `<th class="${c.clases}"${estilo(c)}><input type="text" data-filtro="${c.id}" value="${esc(S.filtrosCol[c.id] || '')}" class="${S.filtrosCol[c.id] ? 'puesto' : ''}" placeholder="${c.tipo === 'num' ? '>0' : 'contiene'}" aria-label="Filtrar ${esc(c.titulo)}"></th>`).join('');
    const ancho = visibles.reduce((s, c) => s + c.w, 0);
    $('labTabla').innerHTML = `<table class="maestra" data-sin-orden style="width:${ancho}px"><colgroup>${visibles.map((c) => `<col style="width:${c.w}px">`).join('')}</colgroup>` +
      `<thead><tr>${cab}</tr><tr class="filtros">${filtro}</tr></thead><tbody></tbody><tfoot></tfoot></table>`;
    refrescarTabla();
    $('btnPeriodos').classList.toggle('activo', S.porPeriodo);
    $('selMetrica').style.display = S.porPeriodo ? '' : 'none';
    $('selMetrica').value = S.metrica;
    $('selAgrupar').value = S.agrupar;
  }

  const claveGrupo = () => ({
    categoria: (p) => p.categoria, marca: (p) => p.marca, proveedor: (p) => p.proveedor, clase: (p) => p.a.clase,
    estado: (p) => PLAN.ESTADOS[p.a.estado].nombre,
  })[S.agrupar];

  // Vuelve a filtrar, ordenar y agrupar sin redibujar los encabezados (así no se pierde el foco de los filtros).
  function refrescarTabla() {
    calcularFilas();
    const sumables = columnasVisibles.filter((c) => c.suma);
    lista = TABLA.agrupar(filas, claveGrupo(), S.cerrados, sumables);
    pintarFilas(true);
    const t = TABLA.totales(filas, sumables);
    const celdas = columnasVisibles.map((c) => `<td class="${c.clases}"${c.fija ? ` style="left:${c.izq}px"` : ''}>${c.id === 'nombre' ? `Total ${fmt(filas.length)} productos` : c.suma ? (c.id === 'neto52' || (c.periodo && S.metrica === 'n') ? fmtPesos(t[c.id]) : fmt(t[c.id])) : ''}</td>`).join('');
    $('labTabla').querySelector('tfoot').innerHTML = `<tr>${celdas}</tr>`;
    $('labCuenta').textContent = `${fmt(filas.length)} de ${fmt(base().productos.length)} productos`;
    pintarChips();
    marcados();
  }

  function pintarFilas(forzar) {
    const caja = $('labTabla'), cuerpo = caja.querySelector('tbody');
    if (!cuerpo) return;
    const alto = caja.clientHeight || 600;
    const desde = Math.max(0, Math.floor(caja.scrollTop / ALTO_FILA) - 8), hasta = Math.min(lista.length, desde + Math.ceil(alto / ALTO_FILA) + 24);
    if (!forzar && caja.dataset.desde === String(desde)) return;
    caja.dataset.desde = desde;
    const cols = columnasVisibles.length;
    let h = desde ? `<tr class="relleno"><td colspan="${cols}" style="height:${desde * ALTO_FILA}px"></td></tr>` : '';
    for (let i = desde; i < hasta; i++) {
      const f = lista[i];
      if (f.grupo != null) {
        h += `<tr class="grupo" data-grupo="${esc(f.grupo)}">` + columnasVisibles.map((c) => `<td class="${c.clases}"${c.fija ? ` style="left:${c.izq}px"` : ''}>${c.sel ? (f.cerrado ? '▸' : '▾') : c.id === 'sku' ? `${fmt(f.cuantos)} SKU` : c.id === 'nombre' ? esc(f.grupo) : c.suma ? (c.id === 'neto52' ? fmtPesos(f.totales[c.id]) : fmt(f.totales[c.id])) : ''}</td>`).join('') + '</tr>';
        continue;
      }
      const p = f.p;
      h += `<tr data-sku="${esc(p.sku)}" class="${p.sku === S.sel ? 'elegido' : ''}">` + columnasVisibles.map((c) => {
        const izq = c.fija ? ` style="left:${c.izq}px"` : '';
        if (c.sel) return `<td class="${c.clases}"${izq}><input type="checkbox" data-marca${S.marcados.has(p.sku) ? ' checked' : ''} aria-label="Marcar ${esc(p.sku)}"></td>`;
        const clase = c.clase ? c.clase(p) : '';
        const titulo = c.titular ? c.titular(p) : c.id === 'nombre' ? p.nombre : '';
        return `<td class="${c.clases} ${clase}"${izq}${titulo ? ` title="${esc(titulo)}"` : ''}>${c.html(p)}</td>`;
      }).join('') + '</tr>';
    }
    const resto = lista.length - hasta;
    if (resto > 0) h += `<tr class="relleno"><td colspan="${cols}" style="height:${resto * ALTO_FILA}px"></td></tr>`;
    if (!lista.length) h = `<tr><td colspan="${cols}" class="vacio">No hay productos que calcen con los filtros.</td></tr>`;
    cuerpo.innerHTML = h;
  }

  function pintarChips() {
    const exc = EXCEPCIONES.find((e) => e.id === S.filtros.excepcion);
    $('chips').innerHTML = exc ? `<span class="chip-filtro">Excepción: ${esc(exc.nombre)} <button onclick="APP.filtrar('excepcion','')" title="Quitar">×</button></span>` : '';
    for (const [id, k] of [['fCategoria', 'categoria'], ['fMarca', 'marca'], ['fProveedor', 'proveedor'], ['fAbc', 'abc'], ['fXyz', 'xyz'], ['fEstado', 'estado'], ['fRiesgo', 'riesgo'], ['fOrigen', 'origen'], ['fBusca', 'busca']]) $(id).classList.toggle('puesto', !!S.filtros[k]);
  }

  function marcados() {
    const n = S.marcados.size;
    $('labMarcados').innerHTML = n ? `<span class="chip azul">${fmt(n)} marcados</span> <button class="btn mini" onclick="APP.desmarcar()">Quitar marcas</button>` : '';
  }

  function elegir(sku, desplazar) {
    S.sel = sku; S.metodo = null; S.sim = { factor: 100, lead: null, servicio: null, pedido: 0 };
    $('labTabla').querySelectorAll('tbody tr[data-sku]').forEach((tr) => tr.classList.toggle('elegido', tr.dataset.sku === sku));
    ficha();
    if (desplazar && window.innerWidth <= 1100) document.querySelector('.panel-ficha').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Eventos de la tabla (una sola vez, por delegación) ──────────────────
  function prepararTabla() {
    const caja = $('labTabla');
    let pendiente = false, arrastrando = null, redimensionando = false;
    caja.addEventListener('scroll', () => { if (pendiente) return; pendiente = true; requestAnimationFrame(() => { pendiente = false; pintarFilas(); }); });
    caja.addEventListener('click', (ev) => {
      if (redimensionando) return;
      const t = ev.target;
      if (t.id === 'chkTodos') { if (t.checked) filas.forEach((p) => S.marcados.add(p.sku)); else S.marcados.clear(); pintarFilas(true); marcados(); ficha(); return; }
      if (t.matches('input[data-marca]')) { const sku = t.closest('tr').dataset.sku; if (t.checked) S.marcados.add(sku); else S.marcados.delete(sku); marcados(); ficha(); return; }
      if (t.matches('.asa, thead input')) return;
      const th = t.closest('th[data-col]');
      if (th) {
        const id = th.dataset.col, c = mapaTabla.get(id), previo = S.ordenes.find((o) => o.col === id);
        const dir = previo ? -previo.dir : c.tipo === 'num' ? -1 : 1;
        if (ev.shiftKey) { if (previo) previo.dir = dir; else S.ordenes.push({ col: id, dir }); }
        else S.ordenes = [{ col: id, dir }];
        armarTabla(); return;
      }
      const g = t.closest('tr.grupo');
      if (g) { const k = g.dataset.grupo; if (S.cerrados.has(k)) S.cerrados.delete(k); else S.cerrados.add(k); refrescarTabla(); return; }
      const tr = t.closest('tr[data-sku]');
      if (tr) elegir(tr.dataset.sku, true);
    });
    let espera = null;
    caja.addEventListener('input', (ev) => {
      const id = ev.target.dataset && ev.target.dataset.filtro;
      if (!id) return;
      if (ev.target.value) S.filtrosCol[id] = ev.target.value; else delete S.filtrosCol[id];
      ev.target.classList.toggle('puesto', !!ev.target.value);
      clearTimeout(espera); espera = setTimeout(() => { caja.scrollTop = 0; refrescarTabla(); ficha(); }, 180);
    });
    caja.addEventListener('keydown', (ev) => {
      if (ev.target !== caja || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
      ev.preventDefault();
      const prods = lista.filter((f) => f.p);
      if (!prods.length) return;
      const i = prods.findIndex((f) => f.p.sku === S.sel);
      const nuevo = prods[Math.max(0, Math.min(prods.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
      const pos = lista.indexOf(nuevo) * ALTO_FILA, cabecera = 54;
      if (pos < caja.scrollTop) caja.scrollTop = pos; else if (pos > caja.scrollTop + caja.clientHeight - cabecera - ALTO_FILA * 2) caja.scrollTop = pos - caja.clientHeight + cabecera + ALTO_FILA * 2;
      pintarFilas(true); elegir(nuevo.p.sku);
    });
    // Ancho de columnas
    caja.addEventListener('mousedown', (ev) => {
      const id = ev.target.dataset && ev.target.dataset.asa;
      if (!id) return;
      ev.preventDefault(); ev.stopPropagation();
      const c = mapaTabla.get(id), inicio = ev.clientX, w = c.w;
      redimensionando = true;
      const mover = (e) => { S.anchos[id] = Math.max(40, Math.min(600, w + e.clientX - inicio)); };
      const soltar = (e) => { mover(e); document.removeEventListener('mouseup', soltar); guardarPrefs(); armarTabla(); setTimeout(() => { redimensionando = false; }, 0); };
      document.addEventListener('mouseup', soltar);
    });
    // Reordenar columnas arrastrando el encabezado
    caja.addEventListener('dragstart', (ev) => { const th = ev.target.closest && ev.target.closest('th[data-col]'); if (!th) return; arrastrando = th.dataset.col; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', arrastrando); });
    caja.addEventListener('dragover', (ev) => { const th = ev.target.closest && ev.target.closest('th[draggable]'); if (!arrastrando || !th) return; ev.preventDefault(); caja.querySelectorAll('th.soltar').forEach((x) => x.classList.remove('soltar')); th.classList.add('soltar'); });
    caja.addEventListener('drop', (ev) => {
      const th = ev.target.closest && ev.target.closest('th[draggable]');
      if (!arrastrando || !th) return;
      ev.preventDefault();
      const ids = columnasDeSeccion().map((c) => c.id).filter((id) => !BASE.includes(id));
      const de = ids.indexOf(arrastrando), a = ids.indexOf(th.dataset.col);
      if (de >= 0 && a >= 0 && de !== a) { ids.splice(a, 0, ids.splice(de, 1)[0]); S.columnas[S.seccion] = ids; guardarPrefs(); armarTabla(); }
      arrastrando = null;
    });
    caja.addEventListener('dragend', () => { arrastrando = null; caja.querySelectorAll('th.soltar').forEach((x) => x.classList.remove('soltar')); });
  }

  // ── Ficha del producto ──────────────────────────────────────────────────
  const dato = (t, v, ayuda) => `<div class="dato"${ayuda ? ` title="${esc(ayuda)}"` : ''}><span>${t}</span><b>${v}</b></div>`;

  // Lo que se está analizando: un producto, los marcados o todo lo filtrado.
  function objetivo() {
    const p = S.sel && base().productos.find((x) => x.sku === S.sel);
    if (p) return { p, grupo: null };
    const grupo = S.marcados.size ? base().productos.filter((x) => S.marcados.has(x.sku)) : filas;
    return { p: null, grupo, marcados: !!S.marcados.size };
  }

  function ficha() {
    const caja = $('labFicha');
    if (!base()) return;
    const { p, grupo, marcados: porMarcas } = objetivo();
    $('btnTotal').style.display = p ? '' : 'none';
    const TABS = [['demanda', 'Demanda'], ['inventario', 'Inventario'], ['forecast', 'Forecast'], ['abastecimiento', 'Abastecimiento'], ['formulas', 'Fórmulas'], ['simulacion', 'Simulación'], ['historial', 'Historial']];
    let h = '';
    if (p) {
      const a = p.a;
      h += `<h2>${esc(p.nombre)}</h2><div class="sku">${esc(p.sku)} · ${esc(p.categoria)}${p.marca ? ' · ' + esc(p.marca) : ''}</div>` +
        `<div style="margin-top:5px;display:flex;gap:4px;flex-wrap:wrap;">${chip(PLAN.ESTADOS[a.estado].nombre, PLAN.ESTADOS[a.estado].tono)}${a.riesgo ? chip('Riesgo ' + PLAN.RIESGOS[a.riesgo].nombre.toLowerCase(), PLAN.RIESGOS[a.riesgo].tono) : ''}${a.clase ? chip(a.clase, 'azul') : ''}${a.origen ? chip(a.origen === 'importado' ? 'Importado' : 'Nacional', 'gris') : ''}${a.pocosDatos ? chip('Pocos datos', 'ambar') : ''}</div>` +
        '<div class="datos">' +
          dato('Disponible', fmt(p.stock)) + dato('En tránsito', fmt(a.transito)) + dato('Demanda / semana', fmt(a.demSem, 2), 'Corregida por los días sin stock') +
          dato('Cobertura', a.cobertura == null ? '—' : fmt(a.cobertura) + ' días') + dato('Proveedor', esc(p.proveedor || '—'), p.proveedor) + dato('ABC / XYZ', a.clase || '—') +
          dato('Nivel de servicio', fmt(a.servicio) + '%', 'Objetivo para su clase ABC') + dato('Disponibilidad', a.disponibilidad == null ? '—' : fmt(a.disponibilidad) + '%', 'Del tiempo con stock en las 52 semanas') +
          dato('Se agota', p.stock <= 0 && a.demSem > 0 ? 'Ya sin stock' : a.fechaAgota ? fmtFecha(a.fechaAgota) : '—','Fecha probable con la demanda actual y lo que viene en camino') +
          dato('Punto reposición', fmt(a.puntoReposicion)) + dato('Compra sugerida', fmt(a.sugerida)) + dato('Plazo', fmt(a.lead) + ' días', 'Fuente: ' + a.leadFuente) +
        '</div>';
    } else {
      const s = (f) => grupo.reduce((t, x) => t + (Number(f(x)) || 0), 0);
      h += `<h2>${porMarcas ? `${fmt(grupo.length)} productos marcados` : `Total de ${fmt(grupo.length)} productos filtrados`}</h2>` +
        '<div class="sku">Haz clic en un producto de la tabla para analizarlo solo.</div><div class="datos">' +
          dato('Disponible', fmt(s((x) => x.stock))) + dato('En tránsito', fmt(s((x) => x.a.transito))) + dato('Demanda / semana', fmt(s((x) => x.a.demSem))) +
          dato('Ventas 52 sem', fmt(s((x) => x.a.v52))) + dato('En quiebre', fmt(grupo.filter((x) => x.a.estado === 'quiebre').length)) + dato('Compra sugerida', fmt(s((x) => x.a.sugerida))) +
        '</div>';
    }
    const disponibles = p ? TABS : TABS.filter(([k]) => ['demanda', 'inventario', 'historial'].includes(k));
    if (!disponibles.some(([k]) => k === S.tab)) S.tab = 'demanda';
    h += `<div class="pestanas">${disponibles.map(([k, t]) => `<button class="${k === S.tab ? 'activo' : ''}" onclick="APP.setTab('${k}')">${t}</button>`).join('')}</div><div id="tabCuerpo"></div>`;
    caja.innerHTML = h;
    ({ demanda: tabDemanda, inventario: tabInventario, forecast: tabForecast, abastecimiento: tabAbastecimiento, formulas: tabFormulas, simulacion: tabSimulacion, historial: tabHistorial })[S.tab](p, grupo);
    // Los botones de descarga que se dibujan después de leer la sesión también quedan bloqueados para el rol «usuario».
    if (rolActual === 'usuario') caja.querySelectorAll('.btn-exportar').forEach((b) => { b.disabled = true; b.title = 'Tu perfil no tiene permiso para descargar información.'; });
  }

  // Series de un producto (o suma de varios) en el período de la pantalla.
  function seriesDe(p, grupo) {
    const d = actual(), n = d.periodos.length;
    if (p) return S.periodo === 'mes' ? d.porSku.get(p.sku) || null : p;
    return LAB.totalizar(S.periodo === 'mes' ? grupo.map((x) => d.porSku.get(x.sku)).filter(Boolean) : grupo, n);
  }

  // Eje común de los gráficos: el rango elegido más el horizonte de proyección.
  function eje() {
    const d = actual(), idx = indicesRango();
    const pasos = S.periodo === 'mes' ? Math.max(1, Math.round(S.horizonte / 4.33)) : S.horizonte;
    const puntos = idx.map((i) => ({ i, per: d.periodos[i] }));
    let ini = d.periodos[d.periodos.length - 1].ini;
    for (let k = 1; k <= pasos; k++) {
      if (S.periodo === 'mes') { const x = new Date(ini + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + 1); ini = x.toISOString().slice(0, 10); }
      else ini = PLAN.sumarDias(ini, 7);
      const fin = S.periodo === 'mes' ? (() => { const x = new Date(ini + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + 1); return PLAN.sumarDias(x.toISOString().slice(0, 10), -1); })() : PLAN.sumarDias(ini, 6);
      puntos.push({ futuro: k, per: { ini, fin, dias: PLAN.diasEntre(ini, fin) + 1 } });
    }
    const [a, b] = S.zoom || [0, puntos.length - 1];
    return { puntos: puntos.slice(a, b + 1), desde: a, total: puntos.length, corte: Math.max(0, idx.length - a) };
  }

  function controlesGrafico(conHorizonte) {
    const e = [13, 26, 52];
    return '<div class="controles">' +
      `<span class="campo">Zoom</span>${e.map((v) => `<button class="btn mini" onclick="APP.zoomUltimos(${v})">${S.periodo === 'mes' ? Math.round(v / 4.33) + ' m' : v + ' sem'}</button>`).join('')}<button class="btn mini${S.zoom ? '' : ' activo'}" onclick="APP.zoomTodo()">Todo</button>` +
      (conHorizonte ? `<span class="der"><label class="campo">Horizonte <select onchange="APP.setHorizonte(this.value)">${[4, 8, 13, 26].map((v) => `<option value="${v}"${v === S.horizonte ? ' selected' : ''}>${v} semanas</option>`).join('')}</select></label><button class="btn mini btn-exportar" onclick="APP.descargarSerie()">Descargar</button></span>` : '') +
      '</div>';
  }
  const leyenda = (series) => `<div class="leyenda">${series.map((s) => `<button class="${S.ocultas.has(s.clave) ? 'apagada' : ''}" onclick="APP.alternarSerie('${s.clave}')"><i style="background:${s.color}"></i>${esc(s.nombre)}</button>`).join('')}</div>`;

  let graficos = [];
  function pintarGrafico(id, o) {
    const caja = $(id);
    if (!caja) return;
    const g = GRAF.dibujar(caja, {
      ...o,
      onCursor: (i) => graficos.forEach((x) => x.cursor(i)),
      onZoom: (a, b) => { const e = eje(); S.zoom = [e.desde + a, e.desde + b]; ficha(); },
      onReset: () => { S.zoom = null; ficha(); },
    });
    graficos.push(g);
  }

  // Demanda por período de un producto o de un grupo, para la proyección simple.
  const demandaPeriodo = (p, grupo, per) => ((p ? p.a.demSem : grupo.reduce((s, x) => s + x.a.demSem, 0)) / 7) * per.dias;

  function graficoDemanda(id, p, grupo, ser, e) {
    const d = actual(), hoy = d.periodos.length - 1;
    const existe = (i) => !p || ser.q[i] != null || ser.v[i];
    const ventana = S.periodo === 'mes' ? 3 : 4;
    const val = (x, f) => (x.futuro ? null : f(x.i));
    const series = [
      { clave: 'ventas', nombre: 'Ventas reales', tipo: 'barra', color: AZUL, tenue: (k) => e.puntos[k] && e.puntos[k].i === hoy, valores: e.puntos.map((x) => val(x, (i) => (existe(i) ? ser.v[i] : null))) },
      { clave: 'proy', nombre: 'Proyección simple', tipo: 'barra', color: TEAL, valores: e.puntos.map((x) => (x.futuro ? Math.round(demandaPeriodo(p, grupo, x.per) * 10) / 10 : null)) },
      { clave: 'media', nombre: `Promedio móvil ${ventana}`, tipo: 'linea', color: OSCURO, valores: e.puntos.map((x) => val(x, (i) => {
        if (i === hoy || i < ventana - 1) return null;
        const t = Array.from({ length: ventana }, (_, k) => i - k);
        return t.every(existe) ? Math.round((t.reduce((s, k) => s + ser.v[k], 0) / ventana) * 100) / 100 : null;
      })) },
      ...(p ? [{ clave: 'corr', nombre: 'Demanda estimada en quiebre', tipo: 'punteada', color: AMBAR, valores: e.puntos.map((x) => val(x, (i) => {
        const q = ser.q[i], dias = d.periodos[i].dias;
        if (!(q > 0) || i === hoy) return null;
        return Math.round((dias - q >= 3 ? Math.max(ser.v[i], Math.min((ser.v[i] * dias) / (dias - q), demandaPeriodo(p, grupo, d.periodos[i]) * 2)) : demandaPeriodo(p, grupo, d.periodos[i])) * 10) / 10;
      })) }] : []),
    ];
    pintarGrafico(id, {
      largo: e.puntos.length, corte: e.corte, alto: 180,
      etiqueta: (k) => etiqueta(e.puntos[k].per), titulo: (k) => rangoTexto(e.puntos[k].per) + (e.puntos[k].futuro ? ' (proyección)' : ''),
      series: series.filter((s) => !S.ocultas.has(s.clave)),
      bandas: p && !S.ocultas.has('quiebre') ? e.puntos.map((x) => (x.futuro ? 0 : (ser.q[x.i] || 0) / x.per.dias)) : [],
      notaDe: (k) => { const x = e.puntos[k]; return !x.futuro && ser.q[x.i] > 0 ? `${fmt(ser.q[x.i])} ${p ? 'días sin stock' : 'días-producto sin stock'}` : ''; },
    });
    return series;
  }

  function graficoInventario(id, p, grupo, ser, e, alto, ajustado) {
    const d = actual(), hoy = base().hoy;
    const a = ajustado || (p && p.a);
    const prods = p ? [{ stock: p.stock, a }] : grupo;
    const finFuturo = e.puntos.filter((x) => x.futuro).map((x) => x.per.fin);
    const lejos = finFuturo.length ? PLAN.diasEntre(hoy, finFuturo[finFuturo.length - 1]) : 0;
    const total = new Array(lejos + 1).fill(0);
    for (const x of prods) PLAN.proyectar(x.stock, x.a.demSem / 7, x.a.llegadas, hoy, lejos).niveles.forEach((v, i) => { total[i] += v; });
    const series = [
      { clave: 'stock', nombre: 'Stock histórico (cierre)', tipo: 'linea', color: AZUL, valores: e.puntos.map((x) => (x.futuro ? null : ser.st[x.i])) },
      { clave: 'stockProy', nombre: 'Stock proyectado', tipo: 'linea', color: TEAL, valores: e.puntos.map((x) => {
        if (x.futuro) return Math.round(total[Math.min(lejos, Math.max(0, PLAN.diasEntre(hoy, x.per.fin)))] * 10) / 10;
        return x.i === d.periodos.length - 1 ? ser.st[x.i] : null;
      }) },
    ];
    const marcas = [];
    const posicion = (fecha) => e.puntos.findIndex((x) => fecha >= x.per.ini && fecha <= x.per.fin);
    if (p) {
      for (const l of a.llegadas) marcas.push({ i: posicion(l.llega < hoy ? hoy : l.llega), color: l.atrasado ? AMBAR : TEAL, texto: `Llegan ${fmt(l.cantidad)} (${l.referencia || l.origen}) el ${fmtFecha(l.llega)}${l.atrasado ? ' · atrasado' : ''}` });
      if (a.fechaAgota && a.demSem > 0) marcas.push({ i: posicion(a.fechaAgota), color: ROJO, texto: `Se agota hacia el ${fmtFecha(a.fechaAgota)}` });
    }
    pintarGrafico(id, {
      largo: e.puntos.length, corte: e.corte, alto: alto || 170,
      etiqueta: (k) => etiqueta(e.puntos[k].per), titulo: (k) => rangoTexto(e.puntos[k].per) + (e.puntos[k].futuro ? ' (proyección)' : ''),
      series: series.filter((s) => !S.ocultas.has(s.clave)), marcas,
      bandas: p ? e.puntos.map((x) => (x.futuro ? 0 : (ser.q[x.i] || 0) / x.per.dias)) : [],
      referencias: p && a.demSem > 0 ? [{ valor: a.puntoReposicion, nombre: 'Punto de reposición', color: GRIS }, { valor: a.seguridad, nombre: 'Stock de seguridad', color: AMBAR }] : [],
    });
    return series;
  }

  const LEY_DEMANDA = [{ clave: 'ventas', nombre: 'Ventas reales', color: AZUL }, { clave: 'media', nombre: 'Promedio móvil', color: OSCURO }, { clave: 'proy', nombre: 'Proyección simple', color: TEAL }];
  const NOTA_PROY = '<div class="nota">La proyección simple repite la demanda por semana (ventas corregidas por los días sin stock) en cada período futuro: <b>no es un pronóstico</b>. Los métodos con su error y su intervalo están en la pestaña «Forecast».</div>';

  function tabDemanda(p, grupo) {
    graficos = [];
    const ser = seriesDe(p, grupo), c = $('tabCuerpo'), e = eje();
    if (!ser) { c.innerHTML = '<div class="sin-dato">No hay datos mensuales de este producto.</div>'; return; }
    c.innerHTML = controlesGrafico(true) +
      leyenda(p ? [...LEY_DEMANDA, { clave: 'corr', nombre: 'Estimada en quiebre', color: AMBAR }, { clave: 'quiebre', nombre: 'Período con quiebre', color: '#F2A5A5' }] : LEY_DEMANDA) +
      '<div class="graf" id="gDemanda"></div>' +
      `<div class="titulo-graf">Stock y proyección</div><div class="graf" id="gStock"></div>` +
      `<div class="titulo-graf">Días sin stock${p ? '' : ' (suma entre productos)'}</div><div class="graf" id="gQuiebre"></div>` + NOTA_PROY;
    graficoDemanda('gDemanda', p, grupo, ser, e);
    graficoInventario('gStock', p, grupo, ser, e, 150);
    pintarGrafico('gQuiebre', { largo: e.puntos.length, corte: e.corte, alto: 100, etiqueta: (k) => etiqueta(e.puntos[k].per), titulo: (k) => rangoTexto(e.puntos[k].per), series: [{ nombre: 'Días sin stock', tipo: 'barra', color: ROJO, valores: e.puntos.map((x) => (x.futuro ? null : ser.q[x.i])) }] });
  }

  function tabInventario(p, grupo) {
    graficos = [];
    const ser = seriesDe(p, grupo), c = $('tabCuerpo'), e = eje();
    if (!ser) { c.innerHTML = '<div class="sin-dato">No hay datos mensuales de este producto.</div>'; return; }
    c.innerHTML = controlesGrafico(true) + leyenda([{ clave: 'stock', nombre: 'Stock histórico', color: AZUL }, { clave: 'stockProy', nombre: 'Stock proyectado', color: TEAL }]) +
      '<div class="graf" id="gStock"></div>' +
      (p ? '<div class="nota">Línea gris: punto de reposición. Ámbar: stock de seguridad. Marcas: llegadas previstas (verde azulado) y fecha estimada de agotamiento (rojo). Fondo rojo: períodos con quiebre.</div>' : '') +
      '<div class="titulo-graf">Entradas a bodega (compras, devoluciones y traslados)</div><div class="graf" id="gEntradas"></div>';
    graficoInventario('gStock', p, grupo, ser, e, 230);
    pintarGrafico('gEntradas', { largo: e.puntos.length, corte: e.corte, alto: 100, etiqueta: (k) => etiqueta(e.puntos[k].per), titulo: (k) => rangoTexto(e.puntos[k].per), series: [{ nombre: 'Entradas', tipo: 'barra', color: AZUL, valores: e.puntos.map((x) => (x.futuro ? null : ser.e[x.i])) }] });
  }

  const METODO_COLOR = { media: OSCURO, exponencial: '#7C3AED', tendencia: '#B45309', croston: '#BE185D' };
  function tabForecast(p) {
    graficos = [];
    const c = $('tabCuerpo'), d = base();
    const f = PRON.pronosticar(p, d.periodos, { detalle: true, horizonte: S.horizonte });
    if (!f.ok) { c.innerHTML = `<div class="sin-dato"><b>Sin pronóstico.</b><br>${esc(f.motivo)}.</div>`; return; }
    const m = f.metodos.find((x) => x.id === S.metodo) || f.metodos.find((x) => x.elegido);
    const total = (l) => l.slice(0, Math.min(l.length, 4)).reduce((s, v) => s + v, 0);
    c.innerHTML = '<div class="controles"><span class="campo">Horizonte</span>' + [4, 8, 13, 26].map((v) => `<button class="btn mini${v === S.horizonte ? ' activo' : ''}" onclick="APP.setHorizonte(${v})">${v} sem</button>`).join('') + '</div>' +
      '<div class="datos">' + dato('Pronóstico / semana', fmt(f.semana, 2), 'Del método elegido: promedio de las próximas 4 semanas') + dato('Promedio corregido', fmt(promedioDe(p), 2)) +
      dato('Próximas 4 semanas', fmt(total(m.futuro))) + dato('Error medio', fmt(m.mae, 2) + ' u./sem', 'En las semanas de prueba') + dato('Error %', m.wape == null ? '—' : fmt(m.wape) + '%') +
      dato('Sesgo', (m.sesgo > 0 ? '+' : '') + fmt(m.sesgo, 2), 'Positivo: pronostica de más') + '</div>' +
      leyenda([{ clave: 'ventas', nombre: 'Ventas reales', color: AZUL }, { clave: 'corr', nombre: 'Corregida por quiebre', color: AMBAR }, { clave: 'ajuste', nombre: m.nombre + ' (lo que habría dicho)', color: METODO_COLOR[m.id] },
        { clave: 'pron', nombre: 'Pronóstico e intervalo 80 %', color: TEAL }, { clave: 'quiebre', nombre: 'Semana con quiebre', color: '#F2A5A5' }]) +
      '<div class="graf" id="gPron"></div>' +
      '<div class="titulo-graf">Métodos comparados</div><table class="tabla-mini" data-sin-orden><thead><tr><th>Método</th><th>Ajuste</th><th class="num">Error medio</th><th class="num">Error %</th><th class="num">Sesgo</th><th class="num">Pron./sem</th></tr></thead><tbody>' +
      f.metodos.map((x) => `<tr class="pron-metodo${x.id === m.id ? ' elegido' : ''}" onclick="APP.verMetodo('${x.id}')" title="Ver en el gráfico"><td>${esc(x.nombre)} ${x.elegido ? '<span class="chip verde">menor error</span>' : ''}</td><td>${esc(x.parametros)}</td><td class="num">${fmt(x.mae, 2)}</td><td class="num">${x.wape == null ? '—' : fmt(x.wape) + '%'}</td><td class="num">${(x.sesgo > 0 ? '+' : '') + fmt(x.sesgo, 2)}</td><td class="num">${fmt(x.futuro.slice(0, 4).reduce((s, v) => s + v, 0) / Math.min(4, x.futuro.length), 2)}</td></tr>`).join('') +
      '</tbody></table>' +
      `<div class="nota">Error medido pronosticando, semana por semana, las últimas ${f.probadas} con dato, usando solo lo anterior a cada una. Gana el de menor error cuadrático. ${f.intermitente ? `Este producto tiene demanda intermitente (una venta cada ${fmt(f.adi)} semanas): el error % suele ser alto. ` : ''}` +
      'La franja es el intervalo del 80 % según el error a una semana. Las semanas con más de 4 días sin stock no se usan; las de quiebre parcial se corrigen. Con 52 semanas de historia no se mide estacionalidad anual.</div>' +
      (S.parametros.demandaPlan === 'pronostico' ? '<div class="nota">La planificación (cobertura, reposición y compra sugerida) está usando el pronóstico.</div>' : '<div class="nota">La planificación usa hoy el promedio corregido. Se puede cambiar a pronóstico en «Configurar panel».</div>');

    const idx = indicesRangoSemanal(), futuro = m.futuro.length;
    let ini = d.periodos[d.periodos.length - 1].ini;
    const puntos = idx.map((i) => ({ i, ini: d.periodos[i].ini, enCurso: d.periodos[i].enCurso }));
    for (let k = 0; k < futuro; k++) { puntos.push({ futuro: k, ini }); ini = PLAN.sumarDias(ini, 7); }
    // El período en curso se reemplaza por la primera semana pronosticada: está incompleto.
    const vistos = puntos.filter((x) => !x.enCurso);
    const corto = (x) => x.ini.slice(8, 10) + '-' + x.ini.slice(5, 7);
    const col = (hist, fut) => vistos.map((x) => (x.futuro != null ? (fut ? fut[x.futuro] : null) : hist ? hist(x.i) : null));
    // Sin zoom: el gráfico del pronóstico tiene su propio eje (historia + horizonte).
    GRAF.dibujar($('gPron'), {
      largo: vistos.length, corte: vistos.findIndex((x) => x.futuro != null), alto: 230,
      etiqueta: (k) => corto(vistos[k]), titulo: (k) => 'Semana del ' + fmtFecha(vistos[k].ini) + (vistos[k].futuro != null ? ' (pronóstico)' : ''),
      series: [
        { clave: 'ventas', nombre: 'Ventas reales', tipo: 'barra', color: AZUL, valores: col((i) => (p.q[i] == null && !p.v[i] ? null : p.v[i])) },
        { clave: 'corr', nombre: 'Corregida por quiebre', tipo: 'punteada', color: AMBAR, valores: col((i) => (p.q[i] > 0 ? f.demanda[i] : null)) },
        { clave: 'ajuste', nombre: m.nombre + ' (lo que habría dicho)', tipo: 'linea', color: METODO_COLOR[m.id], valores: col((i) => m.ajustado[i]) },
        { clave: 'pron', nombre: 'Pronóstico', tipo: 'linea', color: TEAL, valores: col(null, m.futuro) },
      ].filter((s) => !S.ocultas.has(s.clave)),
      intervalo: S.ocultas.has('pron') ? null : { nombre: 'Intervalo 80 %', color: TEAL, bajo: col(null, m.bajo), alto: col(null, m.alto) },
      bandas: S.ocultas.has('quiebre') ? [] : vistos.map((x) => (x.futuro != null ? 0 : (p.q[x.i] || 0) / 7)),
    });
  }
  // Semanas completas del rango elegido (aunque la pantalla esté en meses).
  function indicesRangoSemanal() {
    const n = base().periodos.length;
    return Array.from({ length: Math.min(n, S.rango + 1) }, (_, i) => n - Math.min(n, S.rango + 1) + i);
  }

  function tabFormulas(p) {
    const c = $('tabCuerpo'), mias = COLUMNAS.slice(FIJAS);
    const variables = FORM.VARIABLES.filter((v) => ['stock', 'transito', 'demanda_semana', 'sigma', 'ventas_4', 'ventas_13', 'ventas_52', 'dias_sin_stock', 'cobertura', 'plazo', 'nivel_servicio'].includes(v.nombre));
    const e = entorno(), prod = semanal(p) || p;
    c.innerHTML = (mias.length ? '<table class="tabla-mini" data-sin-orden><thead><tr><th>Fórmula</th><th class="num">Resultado</th></tr></thead><tbody>' +
        mias.map((col) => `<tr title="${esc(col.ayuda)}"><td>${esc(col.titulo)} <code class="nd">${esc(col.codigo)}</code></td><td class="num"><b>${col.html(p)}</b>${col.unidad ? ' ' + esc(col.unidad) : ''}</td></tr>`).join('') + '</tbody></table>'
      : `<div class="sin-dato">Todavía no hay fórmulas publicadas.${editorFormulas ? ' Se crean en la sección «Fórmulas».' : ''}</div>`) +
      '<div class="titulo-graf">Datos de este producto que se pueden usar</div><table class="tabla-mini" data-sin-orden><tbody>' +
      variables.map((v) => { const x = FORM.compilar({ expresion: v.nombre }).evaluar(prod, e).valor; return `<tr title="${esc(v.ayuda)}"><td><code>${v.nombre}</code></td><td class="num">${fmt(x, 2)}</td></tr>`; }).join('') + '</tbody></table>' +
      '<div class="controles" style="margin-top:8px;"><button class="btn mini" onclick="APP.irSeccion(\'formulas\')">Abrir el editor de fórmulas</button></div>';
  }

  function desglose(p, a) {
    const porDia = a.demSem / 7;
    return `<table class="tabla-mini" data-sin-orden><tbody>` + [
      [`Demanda diaria (${fmt(a.demSem, 2)} por semana ÷ 7)`, fmt(porDia, 3)],
      [`× días a cubrir (plazo ${fmt(a.lead)} + revisión ${fmt(S.parametros.revision)})`, fmt(porDia * (a.lead + S.parametros.revision))],
      [`+ stock de seguridad (z ${fmt(a.z, 2)} × variación semanal ${fmt(a.sigma, 2)} × √semanas)`, fmt(a.seguridad)],
      ['− stock disponible', fmt(Math.max(0, p.stock))], ['− en tránsito', fmt(a.transito)],
      ['<b>Compra sugerida (redondeada hacia arriba)</b>', `<b>${fmt(a.sugerida)}</b>`],
    ].map(([k, v]) => `<tr><td>${k}</td><td class="num">${v}</td></tr>`).join('') + '</tbody></table>';
  }

  function tabAbastecimiento(p) {
    const a = p.a;
    $('tabCuerpo').innerHTML =
      `<div class="datos">${dato('Proveedor (última compra)', esc(p.proveedor || '—'), p.proveedor)}${dato('Última compra', fmtFecha(p.ultimaCompra))}${dato('Origen', a.origen === 'importado' ? 'Importado' : a.origen === 'nacional' ? 'Nacional' : '—', 'Se deduce del proveedor o del tránsito')}${dato('Plazo usado', fmt(a.lead) + ' días', a.leadFuente)}</div>` +
      `<div class="nota">Plazo: ${esc(a.leadFuente)}. Los plazos por categoría se cambian en Compras &gt; Plazos de compra; los supuestos, en «Configurar panel».</div>` +
      '<div class="titulo-graf">Llegadas previstas</div>' +
      (a.llegadas.length ? `<table class="tabla-mini" data-sin-orden><thead><tr><th>Referencia</th><th>Llega</th><th class="num">Unidades</th><th></th></tr></thead><tbody>${a.llegadas.map((l) => `<tr><td>${esc(l.referencia || l.origen)}</td><td>${fmtFecha(l.llega)}</td><td class="num">${fmt(l.cantidad)}</td><td>${l.atrasado ? chip('Atrasado', 'ambar') : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="vacio">No hay mercadería en camino registrada.</div>') +
      '<div class="titulo-graf">Cómo se calcula la compra sugerida</div>' + desglose(p, a) +
      '<div class="nota">Es una sugerencia para revisar, no un pedido: el laboratorio no escribe nada en Bsale ni en Shopify.</div>';
  }

  function simulado(p) {
    const s = S.sim;
    return { ...p.a, ...PLAN.planear(p, p.a, base().periodos, S.parametros, base().lineas, base().hoy, { factor: s.factor / 100, lead: s.lead, servicio: s.servicio, pedido: s.pedido }) };
  }
  function tabSimulacion(p) {
    const campo = (id, t, v, paso) => `<label>${t}<input type="number" step="${paso}" min="0" value="${v}" onchange="APP.simular('${id}', this.value)"></label>`;
    $('tabCuerpo').innerHTML = '<div class="nota" style="margin:0;">Prueba supuestos para este SKU. No se guarda ni cambia nada del ERP.</div>' +
      `<div class="sim-campos">${campo('factor', 'Demanda (% de la actual)', S.sim.factor, 5)}${campo('lead', 'Plazo de reposición (días)', S.sim.lead ?? p.a.lead, 1)}${campo('servicio', 'Nivel de servicio (%)', S.sim.servicio ?? p.a.servicio, 0.5)}${campo('pedido', 'Pedido que haría hoy (unidades)', S.sim.pedido, 1)}</div>` +
      '<button class="btn mini" onclick="APP.simularReset()">Volver a los valores reales</button><div id="simCuerpo"></div>';
    pintarSimulacion(p);
  }
  function pintarSimulacion(p) {
    const s = simulado(p), a = p.a;
    const fila = (t, x, y) => `<tr><td>${t}</td><td class="num">${x}</td><td class="num"><b>${y}</b></td></tr>`;
    $('simCuerpo').innerHTML = `<table class="tabla-mini" data-sin-orden style="margin-top:8px;"><thead><tr><th>Resultado</th><th class="num">Actual</th><th class="num">Simulado</th></tr></thead><tbody>` +
      fila('Demanda por semana', fmt(a.demSem, 2), fmt(s.demSem, 2)) + fila('Cobertura (días)', fmt(a.cobertura), fmt(s.cobertura)) + fila('Stock de seguridad', fmt(a.seguridad), fmt(s.seguridad)) +
      fila('Punto de reposición', fmt(a.puntoReposicion), fmt(s.puntoReposicion)) + fila('Compra sugerida', fmt(a.sugerida), fmt(s.sugerida)) + fila('Se agota', fmtFecha(a.fechaAgota), fmtFecha(s.fechaAgota)) +
      fila('Riesgo', a.riesgo ? PLAN.RIESGOS[a.riesgo].nombre : '—', s.riesgo ? PLAN.RIESGOS[s.riesgo].nombre : '—') +
      '</tbody></table><div class="titulo-graf">Stock proyectado con la simulación</div><div class="graf" id="gSim"></div>';
    graficos = [];
    const ser = seriesDe(p);
    if (ser) graficoInventario('gSim', p, null, ser, eje(), 190, s);
  }

  function tabHistorial(p, grupo) {
    const d = actual(), ser = seriesDe(p, grupo);
    if (!ser) { $('tabCuerpo').innerHTML = '<div class="sin-dato">No hay datos mensuales de este producto.</div>'; return; }
    $('tabCuerpo').innerHTML = '<div class="controles"><span class="der"><button class="btn mini btn-exportar" onclick="APP.descargarSerie()">Descargar</button></span></div>' +
      `<table class="tabla-mini"><thead><tr><th>${S.periodo === 'mes' ? 'Mes' : 'Semana desde'}</th><th class="num">Vendidas</th><th class="num">Días sin stock</th><th class="num">Stock cierre</th><th class="num">Entradas</th><th class="num">Venta neta</th></tr></thead><tbody>` +
      indicesRango().reverse().map((i) => {
        const per = d.periodos[i];
        return `<tr><td data-valor="${per.ini}">${S.periodo === 'mes' ? etiqueta(per) : fmtFecha(per.ini)}${per.enCurso ? ' *' : ''}</td><td class="num">${fmt(p && ser.q[i] == null && !ser.v[i] ? null : ser.v[i])}</td><td class="num${ser.q[i] > 0 ? ' alerta' : ''}">${fmt(ser.q[i])}</td><td class="num">${fmt(ser.st[i])}</td><td class="num">${fmt(ser.e[i])}</td><td class="num">${fmtPesos(ser.n[i])}</td></tr>`;
      }).join('') + '</tbody></table><div class="nota">* período en curso. «—» = el producto todavía no existía (no es cero).</div>';
  }

  // ── Cruce con Compras > Productos en tránsito ──────────────────────────
  const proxima = (p) => p.a.llegadas.reduce((m, l) => (!m || l.llega < m.llega ? l : m), null);
  function cuentaTransito() {
    const t = { envios: 0, contadas: 0, fuera: 0, recibidas: 0, llegados: 0 };
    for (const e of base().transito || []) {
      t.envios++;
      if (e.llego) t.llegados++;
      for (const l of e.lineas) {
        if (!l.cruces.length) t.fuera += l.cantidad;
        else if (l.cruces.some((c) => c.contado)) t.contadas += l.cantidad;
        else t.recibidas += l.cantidad;
      }
    }
    return t;
  }
  function pintarTransito() {
    const caja = $('labTransito');
    const t = base() && S.seccion === 'compra' && base().transito ? cuentaTransito() : null;
    caja.style.display = t ? '' : 'none';
    if (!t) return;
    caja.innerHTML = t.envios
      ? `<span><b>Productos en tránsito:</b> ${fmt(t.envios)} ${t.envios === 1 ? 'envío' : 'envíos'} · <b>${fmt(t.contadas)}</b> unidades descontadas de la compra sugerida` +
        (t.fuera ? ` · <span class="alerta">${fmt(t.fuera)} sin cruzar con un SKU</span>` : '') + (t.recibidas ? ` · ${fmt(t.recibidas)} ya recibidas en Bsale` : '') + '</span>' +
        '<button class="btn mini" onclick="APP.verTransito()">Ver el cruce</button>'
      : '<span><b>Productos en tránsito:</b> no hay envíos pendientes.</span>';
  }
  function verTransito() {
    const fila = (l) => `<tr><td>${esc(l.sku || '—')}<div class="nd">${esc(l.nombre)}</div></td><td class="num">${fmt(l.cantidad)}</td><td>${l.cruces.length
      ? l.cruces.map((c) => `<a href="#" data-ver="${esc(c.sku)}">${esc(c.sku)}</a> ${c.contado ? chip('Se descuenta', 'verde') : chip('Ya recibido', 'gris')}`).join('<br>')
      : chip('No calza con ningún SKU', 'rojo')}</td></tr>`;
    const html = (base().transito || []).map((e) => `<h3>${esc(e.referencia)}</h3><div class="nota" style="margin:0 0 4px;">Llega: ${e.eta ? fmtFecha(e.eta) : 'sin fecha (se supone en 30 días)'}${e.eta && e.eta < base().hoy && !e.llego ? ' · atrasado' : ''}</div>` +
      (e.llego ? '<div class="aviso">Bsale ya muestra este envío recibido. Márcalo como Entregado en Productos en tránsito para que las demás pantallas no lo sigan sumando.</div>' : '') +
      `<table class="tabla-mini" data-sin-orden><thead><tr><th>Línea del envío</th><th class="num">Unid.</th><th>SKU en Bsale</th></tr></thead><tbody>${e.lineas.map(fila).join('') || '<tr><td colspan="3" class="nd">Sin productos cargados.</td></tr>'}</tbody></table>`).join('') +
      '<div class="nota">El cruce busca el código de Bsale en el SKU o en el nombre de cada línea. Si algo no calza, corrige el SKU en <a href="productos-en-transito.html">Productos en tránsito</a>.</div>';
    contexto().cajon('Cruce con Productos en tránsito', html, (cuerpo) => {
      cuerpo.onclick = (ev) => { const a = ev.target.closest('[data-ver]'); if (a) { ev.preventDefault(); cerrarConfig(); irProducto(a.dataset.ver); } };
    });
  }

  // ── Vistas anchas: resumen, proveedores y matriz ABC ────────────────────
  function resumen() {
    const todos = filtradosGlobal(true);
    const s = (l, f) => l.reduce((t, x) => t + (Number(f(x)) || 0), 0);
    const conDisp = todos.filter((p) => p.a.disponibilidad != null && p.a.v52 > 0);
    const demandaDia = s(todos, (p) => p.a.demSem) / 7;
    let h = '<div class="indicadores">' +
      dato('SKU analizados', fmt(todos.length)) + dato('Unidades disponibles', fmt(s(todos, (p) => Math.max(0, p.stock)))) + dato('En tránsito', fmt(s(todos, (p) => p.a.transito))) +
      dato('Ventas 52 semanas', fmt(s(todos, (p) => p.a.v52))) + dato('Disponibilidad media', conDisp.length ? fmt(s(conDisp, (p) => p.a.disponibilidad) / conDisp.length) + '%' : '—', 'Promedio del tiempo con stock de los productos con ventas') +
      dato('Cobertura general', demandaDia > 0 ? fmt(s(todos, (p) => Math.max(0, p.stock)) / demandaDia, 0) + ' días' : '—') + dato('Compra sugerida', fmt(s(todos, (p) => p.a.sugerida)) + ' u.') +
      '</div><div class="excepciones">';
    for (const e of EXCEPCIONES) {
      const l = todos.filter(e.cumple).sort((x, y) => y.a.neto52 - x.a.neto52 || y.stock - x.stock);
      h += `<div class="exc ${e.tono}"><div class="exc-cab"><b>${fmt(l.length)}</b><span>${esc(e.nombre)}</span>${l.length ? `<button class="btn mini" onclick="APP.verExcepcion('${e.id}')">Ver todos</button>` : ''}</div><div class="detalle">${esc(e.detalle)}</div>` +
        (l.length ? `<table class="tabla-mini" data-sin-orden><colgroup><col><col style="width:58px"><col style="width:58px"></colgroup><thead><tr><th>Producto (mayor venta primero)</th><th class="num">Stock</th><th class="num">Dem./s</th></tr></thead><tbody>${l.slice(0, 5).map((p) => `<tr data-ir="${esc(p.sku)}" title="${esc(p.sku + ' · ' + p.nombre)}"><td>${esc(p.nombre)}</td><td class="num">${fmt(p.stock)}</td><td class="num">${fmt(p.a.demSem)}</td></tr>`).join('')}</tbody></table>` : '') + '</div>';
    }
    h += '</div>';
    $('vistaAncha').innerHTML = h;
  }

  let ordenProv = { col: 'v52', dir: -1 };
  function proveedores() {
    const mapa = new Map();
    for (const p of filtradosGlobal(true)) {
      const k = p.proveedor || '';
      let g = mapa.get(k);
      if (!g) mapa.set(k, g = { proveedor: k, origen: p.a.origen, skus: 0, stock: 0, transito: 0, v52: 0, quiebre: 0, reponer: 0, sugerida: 0, atrasadas: 0 });
      g.skus++; g.stock += Math.max(0, p.stock); g.transito += p.a.transito; g.v52 += p.a.v52; g.sugerida += p.a.sugerida;
      if (p.a.estado === 'quiebre') g.quiebre++;
      if (['critico', 'reponer'].includes(p.a.estado)) g.reponer++;
      if (p.a.atrasadas) g.atrasadas++;
    }
    const cols = [['proveedor', 'Proveedor'], ['origen', 'Origen'], ['skus', 'SKU'], ['stock', 'Disponible'], ['transito', 'En tránsito'], ['v52', 'Ventas 52 sem'], ['quiebre', 'En quiebre'], ['reponer', 'Por reponer'], ['sugerida', 'Compra sugerida'], ['atrasadas', 'Con atraso']];
    const l = [...mapa.values()].sort((a, b) => (typeof a[ordenProv.col] === 'number' ? a[ordenProv.col] - b[ordenProv.col] : String(a[ordenProv.col] || '').localeCompare(String(b[ordenProv.col] || ''), 'es')) * ordenProv.dir);
    $('vistaAncha').innerHTML = `<table class="tabla-mini" data-sin-orden><thead><tr>${cols.map(([k, t], i) => `<th class="${i > 1 ? 'num' : ''}" data-prov-orden="${k}">${t}${ordenProv.col === k ? (ordenProv.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>` +
      l.map((g) => `<tr style="cursor:pointer" data-prov="${esc(g.proveedor)}"><td>${g.proveedor ? esc(g.proveedor) : '<span class="nd">Sin proveedor registrado</span>'}</td><td>${g.origen ? esc(g.origen) : nd}</td>${cols.slice(2).map(([k]) => `<td class="num">${fmt(g[k])}</td>`).join('')}</tr>`).join('') +
      '</tbody></table><div class="nota">El proveedor es el de la última compra registrada en las recepciones de Bsale. Haz clic para ver sus productos.</div>';
  }

  function matriz() {
    const todos = filtradosGlobalSinClase();
    const total = todos.reduce((s, p) => s + p.a.neto52, 0);
    const tono = { AX: 'h1', AY: 'h1', AZ: 'h3', BX: 'h2', BY: 'h3', BZ: 'h4', CX: 'h3', CY: 'h4', CZ: 'h5' };
    let h = '<table class="matriz" data-sin-orden><thead><tr><th></th><th>X · estable</th><th>Y · variable</th><th>Z · irregular</th><th>Sin dato</th></tr></thead><tbody>';
    for (const abc of ['A', 'B', 'C']) {
      h += `<tr><th>${abc}</th>` + ['X', 'Y', 'Z', null].map((xyz) => {
        const l = todos.filter((p) => p.a.abc === abc && p.a.xyz === xyz);
        const neto = l.reduce((s, p) => s + p.a.neto52, 0);
        const puesta = S.filtros.abc === abc && S.filtros.xyz === xyz;
        return `<td class="${xyz ? tono[abc + xyz] : 'h0'}${puesta ? ' puesta' : ''}" ${xyz ? `data-abc="${abc}" data-xyz="${xyz}"` : ''}><b>${fmt(l.length)}</b><small>${total ? fmt((neto / total) * 100) : 0}% de la venta · ${fmt(l.reduce((s, p) => s + Math.max(0, p.stock), 0))} u.</small></td>`;
      }).join('') + '</tr>';
    }
    h += `</tbody></table><div class="nota">ABC por venta neta de 52 semanas (A hasta ${fmt(S.parametros.abcA)}%, B hasta ${fmt(S.parametros.abcB)}%). XYZ por variabilidad semanal en semanas con stock (X hasta ${fmt(S.parametros.xyzX, 2)}, Y hasta ${fmt(S.parametros.xyzY, 2)}). Haz clic en una celda para filtrar; los cortes se cambian en «Configurar panel».</div>`;
    $('vistaAncha').innerHTML = h;
  }
  function filtradosGlobalSinClase() {
    const { abc, xyz } = S.filtros;
    S.filtros.abc = ''; S.filtros.xyz = '';
    const l = filtradosGlobal(true);
    S.filtros.abc = abc; S.filtros.xyz = xyz;
    return l;
  }

  // ── Secciones y navegación ──────────────────────────────────────────────
  function pintarSecciones() {
    $('secciones').innerHTML = Object.entries(SECCIONES).map(([k, s]) => `<button type="button" class="${k === S.seccion ? 'active' : ''}" onclick="APP.irSeccion('${k}')">${s.nombre}</button>`).join('');
  }

  function mostrarSeccion() {
    const sec = seccion();
    pintarSecciones();
    const ancha = !!sec.ancha;
    $('fMostrar').style.display = ancha ? 'none' : ''; // el resumen y los proveedores miran todos los productos
    $('paneles').style.display = ancha ? 'none' : '';
    $('vistaAncha').style.display = ancha || sec.matriz ? '' : 'none';
    pintarTransito();
    if (S.seccion === 'formulas') UIFORM.render($('vistaAncha'), contexto());
    else if (S.seccion === 'paneles') UIPAN.render($('vistaAncha'), contexto());
    else if (S.seccion === 'resumen') resumen();
    else if (S.seccion === 'proveedores') proveedores();
    else if (sec.matriz) matriz();
    if (ancha) { $('labCuenta').textContent = `${fmt(filtradosGlobal(true).length)} de ${fmt(base().productos.length)} productos`; pintarChips(); return; }
    armarTabla();
    ajustarAlto();
    pintarFilas(true);
    ficha();
  }

  function irSeccion(k) {
    const s = SECCIONES[k];
    if (!s) return;
    if (s.atajo) {
      // «Simulaciones» es un atajo a la pestaña Simulación del producto elegido.
      if (seccion().ancha) irSeccion('demanda');
      if (!S.sel && filas.length) S.sel = filas[0].sku;
      S.tab = 'simulacion'; pintarFilas(true); ficha(); return;
    }
    S.seccion = k;
    S.filtros.excepcion = ''; S.filtrosCol = {}; S.cerrados.clear();
    if (!s.ancha) {
      S.ordenes = s.orden.map((o) => ({ ...o }));
      S.porPeriodo = !!s.periodos; S.metrica = s.metrica; S.tab = s.tab;
      S.filtros.mostrar = s.mostrar || 'ventas'; $('fMostrar').value = S.filtros.mostrar;
    }
    $('labTabla').scrollTop = 0;
    mostrarSeccion();
    // El pronóstico es por producto: si no hay uno elegido, se abre el primero de la lista.
    if (k === 'forecast' && !S.sel && filas.length) { S.sel = filas[0].sku; S.tab = 'forecast'; pintarFilas(true); ficha(); }
  }

  function refrescarTodo() {
    if (seccion().ancha) { mostrarSeccion(); return; }
    if (seccion().matriz) matriz();
    $('labTabla').scrollTop = 0;
    refrescarTabla();
    ficha();
  }

  function filtrar(clave, valor) {
    S.filtros[clave] = valor;
    if (clave === 'excepcion' && !valor) S.filtros.excepcion = '';
    refrescarTodo();
  }
  function limpiar() {
    S.filtros = { ...FILTROS_VACIOS, mostrar: seccion().mostrar || 'ventas' };
    S.filtrosCol = {};
    llenarListas();
    if (!seccion().ancha) armarTabla();
    refrescarTodo();
  }
  function verExcepcion(id) {
    irSeccion(id === 'exceso' || id === 'sin_movimiento' ? 'inventario' : id === 'quiebre' ? 'demanda' : id === 'pronostico' ? 'forecast' : 'compra');
    S.filtros.excepcion = id;
    refrescarTodo();
  }
  function irProducto(sku) {
    irSeccion('demanda');
    S.filtros.mostrar = 'todos'; $('fMostrar').value = 'todos';
    S.sel = sku;
    refrescarTabla();
    const i = lista.findIndex((f) => f.p && f.p.sku === sku);
    if (i >= 0) $('labTabla').scrollTop = Math.max(0, (i - 3) * ALTO_FILA);
    pintarFilas(true); ficha();
  }

  // Lo que las secciones «Fórmulas» y «Mis paneles» necesitan de la pantalla.
  function contexto() {
    return {
      productos: () => base().productos, filtrados: () => filtradosGlobal(true), periodos: () => base().periodos, entorno, elegido: () => S.sel,
      formulas: () => formulas, publicadas, editor: editorFormulas,
      recargarFormulas: async () => { await cargarFormulas(); if (!seccion().ancha) armarTabla(); },
      columnas: () => COLUMNAS, columna: (id) => POR_ID.get(id), fmt, fmtPesos,
      grupoDe: (p, k) => (k === 'clase' ? p.a.clase : k === 'estado' ? PLAN.ESTADOS[p.a.estado].nombre : k === 'origen' ? p.a.origen : p[k]),
      cajon: (titulo, html, preparar) => {
        const cuerpo = $('cajonCuerpo');
        cuerpo.onchange = cuerpo.oninput = cuerpo.onclick = null;
        $('cajonTitulo').textContent = titulo; cuerpo.innerHTML = html; preparar(cuerpo);
        $('cajon').classList.add('abierto'); $('fondoCajon').classList.add('abierto');
      },
      cerrarCajon: () => cerrarConfig(),
    };
  }

  // ── Paneles ─────────────────────────────────────────────────────────────
  function ajustarAlto() {
    const p = $('paneles');
    if (window.innerWidth <= 1100) { p.style.height = ''; p.style.gridTemplateColumns = ''; return; }
    p.style.height = Math.max(520, window.innerHeight - (p.getBoundingClientRect().top + window.scrollY) - 10) + 'px';
    p.classList.toggle('solo-tabla', S.panel === 'tabla');
    p.classList.toggle('solo-ficha', S.panel === 'ficha');
    p.style.gridTemplateColumns = S.panel === 'ambos' ? `minmax(0,${S.proporcion}fr) 7px minmax(0,${100 - S.proporcion}fr)` : '';
  }
  function verPanel(cual) {
    S.panel = S.panel === cual ? 'ambos' : cual;
    ajustarAlto(); pintarFilas(true); ficha();
  }
  function prepararDivisor() {
    const d = $('divisor');
    d.addEventListener('mousedown', (ev) => {
      ev.preventDefault(); d.classList.add('arrastrando');
      const r = $('paneles').getBoundingClientRect();
      const mover = (e) => { S.proporcion = Math.max(25, Math.min(80, Math.round(((e.clientX - r.left) / r.width) * 100))); ajustarAlto(); };
      const soltar = () => { d.classList.remove('arrastrando'); document.removeEventListener('mousemove', mover); document.removeEventListener('mouseup', soltar); guardarPrefs(); pintarFilas(true); ficha(); };
      document.addEventListener('mousemove', mover); document.addEventListener('mouseup', soltar);
    });
    d.addEventListener('dblclick', () => { S.proporcion = 55; ajustarAlto(); guardarPrefs(); ficha(); });
  }

  // ── Configuración del panel ─────────────────────────────────────────────
  const CAMPOS_PAR = [['semanasDemanda', 'Semanas para promediar la demanda'], ['revision', 'Días entre revisiones de compra'], ['leadImportado', 'Plazo importado sin dato (días)'], ['leadNacional', 'Plazo nacional sin dato (días)'],
    ['servicioA', 'Nivel de servicio clase A (%)'], ['servicioB', 'Nivel de servicio clase B (%)'], ['servicioC', 'Nivel de servicio clase C (%)'], ['abcA', 'Corte A (% de la venta)'], ['abcB', 'Corte B (% de la venta)'],
    ['xyzX', 'Variabilidad máxima X'], ['xyzY', 'Variabilidad máxima Y'], ['coberturaExceso', 'Sobrestock sobre (días)']];
  function pintarConfig() {
    const puestas = seccion().ancha ? [] : columnasDeSeccion().map((c) => c.id).filter((id) => !BASE.includes(id));
    const resto = COLUMNAS.map((c) => c.id).filter((id) => !BASE.includes(id) && !puestas.includes(id));
    const item = (id, on) => `<div class="item"><label><input type="checkbox" ${on ? 'checked' : ''} onchange="APP.columna('${id}', this.checked)"> ${esc(POR_ID.get(id).titulo)}</label>${on ? `<button class="btn mini" onclick="APP.moverColumna('${id}',-1)" title="Subir">↑</button><button class="btn mini" onclick="APP.moverColumna('${id}',1)" title="Bajar">↓</button>` : ''}</div>`;
    $('cajonCuerpo').innerHTML =
      (seccion().ancha ? '' : `<h3>Columnas de «${esc(seccion().nombre)}»</h3><div class="nota">SKU y Producto quedan fijos. También puedes arrastrar los encabezados y sus bordes.</div><div class="lista-col">${puestas.map((id) => item(id, true)).join('')}${resto.map((id) => item(id, false)).join('')}</div><button class="btn mini" onclick="APP.columnasPorDefecto()">Restaurar columnas</button>`) +
      `<h3>Parámetros de cálculo</h3><div class="par"><label for="par_demandaPlan">Demanda para planificar</label><select id="par_demandaPlan" onchange="APP.parametro('demandaPlan', this.value)"><option value="promedio"${S.parametros.demandaPlan === 'promedio' ? ' selected' : ''}>Promedio corregido</option><option value="pronostico"${S.parametros.demandaPlan === 'pronostico' ? ' selected' : ''}>Pronóstico</option></select>${CAMPOS_PAR.map(([k, t]) => `<label for="par_${k}">${t}</label><input type="number" id="par_${k}" step="any" value="${S.parametros[k]}" onchange="APP.parametro('${k}', this.value)">`).join('')}</div><button class="btn mini" onclick="APP.parametrosPorDefecto()" style="margin-top:8px;">Restaurar parámetros</button>` +
      '<h3>Cómo leerlo</h3><div class="nota">La venta es la de boletas y facturas menos notas de crédito (sin notas de venta ni pedidos). Un <b>día sin stock</b> cerró en 0 y sin ventas; el stock pasado se reconstruye desde el de hoy, así que es una estimación. ' +
      'La <b>demanda por semana</b> divide las ventas por los días con stock (tope: el doble del promedio simple). <b>Stock de seguridad</b> = z del nivel de servicio × variación semanal × √((plazo + revisión) ÷ 7). ' +
      '<b>Punto de reposición</b> = demanda diaria × plazo + seguridad. El período en curso se muestra pero no entra en los cálculos. Sin costos ni márgenes.</div>';
  }
  const abrirConfig = () => {
    const cuerpo = $('cajonCuerpo');
    cuerpo.onchange = cuerpo.oninput = cuerpo.onclick = null; // lo que haya dejado el editor de bloques
    $('cajonTitulo').textContent = 'Configurar panel';
    pintarConfig(); $('cajon').classList.add('abierto'); $('fondoCajon').classList.add('abierto');
  };
  const cerrarConfig = () => { $('cajon').classList.remove('abierto'); $('fondoCajon').classList.remove('abierto'); };
  const idsColumnas = () => columnasDeSeccion().map((c) => c.id).filter((id) => !BASE.includes(id));
  function aplicarColumnas(ids) { if (ids) S.columnas[S.seccion] = ids; else delete S.columnas[S.seccion]; guardarPrefs(); armarTabla(); pintarConfig(); }
  function columna(id, on) { const ids = idsColumnas().filter((x) => x !== id); if (on) ids.push(id); aplicarColumnas(ids); }
  function moverColumna(id, paso) { const ids = idsColumnas(), i = ids.indexOf(id), j = i + paso; if (i < 0 || j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; aplicarColumnas(ids); }
  function parametros(p) { S.parametros = PLAN.normalizarParametros(p); analizar(); guardarPrefs(); mostrarSeccion(); pintarConfig(); }

  // ── Vistas guardadas ────────────────────────────────────────────────────
  async function cargarVistas() {
    try {
      const res = await fetch('/api/negocio?recurso=laboratorio-vistas');
      vistas = (await res.json()).vistas || [];
    } catch { vistas = []; }
    pintarVistas();
  }
  function pintarVistas() {
    $('selVista').innerHTML = '<option value="">Predeterminada</option>' + vistas.map((v) => `<option value="${v.id}">${esc(v.nombre)}</option>`).join('');
    $('selVista').value = vistaActual;
    $('btnBorrarVista').style.display = vistaActual ? '' : 'none';
  }
  const configActual = () => ({ seccion: S.seccion, columnas: S.columnas, anchos: S.anchos, ordenes: S.ordenes, filtros: { ...S.filtros, excepcion: '' }, filtrosCol: S.filtrosCol, agrupar: S.agrupar,
    porPeriodo: S.porPeriodo, metrica: S.metrica, rango: S.rango, horizonte: S.horizonte, parametros: S.parametros, proporcion: S.proporcion });
  function elegirVista(id) {
    vistaActual = id;
    const v = vistas.find((x) => String(x.id) === String(id));
    const c = v ? v.config : null;
    pintarVistas();
    if (!c) { S.columnas = {}; S.anchos = {}; S.agrupar = ''; S.proporcion = 55; S.filtros = { ...FILTROS_VACIOS }; S.parametros = { ...PLAN.PARAMETROS }; analizar(); llenarListas(); irSeccion('demanda'); guardarPrefs(); return; }
    S.columnas = c.columnas || {}; S.anchos = c.anchos || {}; S.parametros = PLAN.normalizarParametros(c.parametros); S.proporcion = c.proporcion || 55; S.rango = c.rango || 52; S.horizonte = c.horizonte || 13;
    analizar();
    irSeccion(SECCIONES[c.seccion] ? c.seccion : 'demanda');
    S.filtros = { ...FILTROS_VACIOS, ...c.filtros }; S.filtrosCol = { ...c.filtrosCol }; S.ordenes = c.ordenes || S.ordenes; S.agrupar = c.agrupar || ''; S.porPeriodo = !!c.porPeriodo; S.metrica = c.metrica || 'v';
    llenarListas(); mostrarSeccion(); guardarPrefs();
  }
  async function guardarVista() {
    const previa = vistas.find((x) => String(x.id) === String(vistaActual));
    const nombre = prompt('Nombre de la vista (si ya existe, se reemplaza):', previa ? previa.nombre : '');
    if (!nombre || !nombre.trim()) return;
    try {
      const res = await fetch('/api/negocio?recurso=laboratorio-vistas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nombre, config: configActual() }) });
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      vistaActual = String(d.vista.id);
      await cargarVistas();
    } catch (err) { alert('No se pudo guardar la vista: ' + err.message); }
  }
  async function borrarVista() {
    const v = vistas.find((x) => String(x.id) === String(vistaActual));
    if (!v || !confirm(`¿Borrar la vista «${v.nombre}»?`)) return;
    await fetch('/api/negocio?recurso=laboratorio-vistas&id=' + v.id, { method: 'DELETE' });
    vistaActual = '';
    await cargarVistas();
  }

  // ── Descargas ───────────────────────────────────────────────────────────
  const paraExportar = () => (S.marcados.size ? base().productos.filter((p) => S.marcados.has(p.sku)) : seccion().ancha ? filtradosGlobal(true) : filas);
  const textoFiltros = () => Object.entries(S.filtros).filter(([k, v]) => v && !(k === 'mostrar' && v === 'todos')).map(([k, v]) => `${k}: ${v}`).concat(Object.entries(S.filtrosCol).map(([k, v]) => `${k} ${v}`)).join(' · ') + (S.marcados.size ? ` · solo ${S.marcados.size} marcados` : '');

  // Columnas que se agregan a las descargas: el pronóstico y cada fórmula publicada (valores ya calculados).
  const extras = () => [
    { titulo: 'Próxima llegada', valor: (p) => proxima(p)?.llega || '' },
    ...['pronSem', 'pronMetodo', 'pronError'].map((id) => ({ titulo: POR_ID.get(id).titulo, valor: (p) => POR_ID.get(id).valor(semanal(p) || p) })),
    ...COLUMNAS.slice(FIJAS).map((c) => ({ titulo: c.titulo + (c.unidad ? ` (${c.unidad})` : ''), valor: (p) => c.exportar(p) })),
  ];

  const cargarScript = (src) => new Promise((ok, mal) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => mal(new Error('no se pudo cargar el generador de Excel')); document.head.appendChild(s); });
  async function excel() {
    if (!base() || rolActual === 'usuario') return;
    const lista = paraExportar();
    if (!lista.length) { alert('No hay productos para exportar.'); return; }
    try {
      if (!window.XLSX) await cargarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
      const d = actual();
      const filasX = lista.map((p) => {
        const s = S.periodo === 'mes' ? d.porSku.get(p.sku) || p : p;
        return { ...s, a: { ...p.a, estadoNombre: PLAN.ESTADOS[p.a.estado].nombre, riesgoNombre: p.a.riesgo ? PLAN.RIESGOS[p.a.riesgo].nombre : '' } };
      });
      const hojas = TABLA.hojasExcel({ filas: filasX, periodos: d.periodos, parametros: S.parametros, hoy: d.hoy, filtrosTexto: textoFiltros(), simulado: !!base().simulado, extras: extras() });
      XLSX.writeFile(TABLA.libro(XLSX, hojas), `laboratorio-inventario_${d.hoy}.xlsx`, { compression: true });
    } catch (err) { alert('No se pudo exportar: ' + err.message); }
  }
  function bajar(nombre, texto) {
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function csv() {
    if (!base() || rolActual === 'usuario') return;
    const d = actual(), lista = paraExportar().map((p) => (S.periodo === 'mes' ? d.porSku.get(p.sku) : p)).filter(Boolean);
    if (!lista.length) { alert('No hay productos para descargar.'); return; }
    bajar(`laboratorio-${S.periodo}-${METRICAS[S.metrica].toLowerCase().replace(/ /g, '-')}-${d.hoy}.csv`, LAB.csv(lista, d.periodos, S.metrica, METRICAS[S.metrica], extras()));
  }
  function descargarSerie() {
    if (rolActual === 'usuario') return;
    const { p, grupo } = objetivo(), d = actual(), s = seriesDe(p, grupo);
    if (!s) return;
    const filasCsv = [['Desde', 'Hasta', 'En curso', 'Vendidas', 'Días sin stock', 'Stock al cierre', 'Entradas', 'Venta neta'], ...indicesRango().map((i) => [d.periodos[i].ini, d.periodos[i].fin, d.periodos[i].enCurso ? 'sí' : '', s.v[i], s.q[i], s.st[i], s.e[i], s.n[i]])];
    const limpio = (v) => (v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v));
    bajar(`serie-${p ? p.sku : 'total'}-${d.hoy}.csv`.replace(/[^\w.\-]+/g, '_'), '﻿' + filasCsv.map((f) => f.map(limpio).join(';')).join('\r\n'));
  }

  // ── Arranque ────────────────────────────────────────────────────────────
  async function sesion() {
    try {
      const res = await fetch('/api/auth-session');
      if (!res.ok) return;
      const u = await res.json();
      $('userBox').innerHTML = `<span>Hola, <b>${esc(u.nombre || u.email)}</b></span>`;
      rolActual = u.rol;
      aplicarRestriccionesUsuario(u.rol);
      aplicarRestriccionPaginas(u.paginas);
      if (u.rol === 'admin') ['navUsuarios', 'navActualizaciones', 'navMercadoLibre'].forEach((id) => { const n = $(id); if (n) n.style.display = ''; });
    } catch { /* silencioso */ }
  }
  window.cerrarSesion = async () => { await fetch('/api/auth-session', { method: 'DELETE' }); location.href = '/login.html'; };

  // ── Chat flotante: lo que la persona está viendo, para que las respuestas usen las mismas cifras ──
  function datosChat() {
    if (!base()) return null;
    const sec = seccion(), productos = base().productos;
    const exc = EXCEPCIONES.find((e) => e.id === S.filtros.excepcion);
    const filtros = Object.entries(S.filtros).filter(([k, v]) => v && v !== FILTROS_VACIOS[k]).map(([k, v]) => `${k}: ${k === 'excepcion' && exc ? exc.nombre : v}`)
      .concat(Object.entries(S.filtrosCol).filter(([, v]) => v).map(([k, v]) => `${POR_ID.get(k)?.titulo || k} ${v}`));
    return {
      hoy: base().hoy, seccion: sec.nombre, parametros: S.parametros, filtros, productos, filtrados: sec.ancha ? filtradosGlobal() : filas,
      elegido: S.sel ? productos.find((p) => p.sku === S.sel) : null, transito: base().transito || [], periodos: base().periodos,
      excepciones: EXCEPCIONES.map((e) => [e.nombre, productos.filter(e.cumple).length]), formulas: [...publicadas()].map(([codigo, f]) => [codigo, f.expresion]),
      estados: PLAN.ESTADOS, riesgos: PLAN.RIESGOS,
    };
  }
  if (window.UICHAT) window.UICHAT.iniciar(datosChat);

  window.APP = {
    irSeccion, filtrar, limpiar, verExcepcion, setPeriodo, actualizar, completar, excel, csv, descargarSerie, abrirConfig, cerrarConfig, verPanel,
    elegirVista, guardarVista, borrarVista, columna, moverColumna,
    columnasPorDefecto: () => aplicarColumnas(null),
    parametro: (k, v) => parametros({ ...S.parametros, [k]: v }),
    parametrosPorDefecto: () => parametros({}),
    setRango: (v) => { S.rango = Number(v); S.zoom = null; guardarPrefs(); if (!seccion().ancha) { armarTabla(); ficha(); } },
    setMetrica: (v) => { S.metrica = v; armarTabla(); },
    setAgrupar: (v) => { S.agrupar = v; S.cerrados.clear(); $('labTabla').scrollTop = 0; refrescarTabla(); },
    alternarPeriodos: () => { S.porPeriodo = !S.porPeriodo; armarTabla(); },
    desmarcar: () => { S.marcados.clear(); refrescarTabla(); ficha(); },
    quitarSeleccion: () => { S.sel = null; pintarFilas(true); ficha(); },
    setTab: (t) => { S.tab = t; ficha(); },
    verMetodo: (id) => { S.metodo = id; ficha(); }, verTransito,
    setHorizonte: (v) => { S.horizonte = Number(v); S.zoom = null; guardarPrefs(); ficha(); },
    zoomTodo: () => { S.zoom = null; ficha(); },
    zoomUltimos: (semanas) => {
      S.zoom = null;
      const e = eje(), largo = S.periodo === 'mes' ? Math.round(semanas / 4.33) : semanas;
      S.zoom = [Math.max(0, e.corte - largo), e.total - 1];
      ficha();
    },
    alternarSerie: (k) => { if (S.ocultas.has(k)) S.ocultas.delete(k); else S.ocultas.add(k); ficha(); },
    simular: (k, v) => {
      const n = v === '' ? null : Number(v);
      if (k === 'factor') S.sim.factor = n == null ? 100 : Math.max(0, n);
      else if (k === 'pedido') S.sim.pedido = n == null ? 0 : Math.max(0, n);
      else S.sim[k] = n == null ? null : Math.max(0, n);
      pintarSimulacion(objetivo().p);
    },
    simularReset: () => { S.sim = { factor: 100, lead: null, servicio: null, pedido: 0 }; ficha(); },
  };

  $('vistaAncha').addEventListener('click', (ev) => {
    const ir = ev.target.closest('[data-ir]');
    if (ir) { irProducto(ir.dataset.ir); return; }
    const o = ev.target.closest('[data-prov-orden]');
    if (o) { const k = o.dataset.provOrden; ordenProv = { col: k, dir: ordenProv.col === k ? -ordenProv.dir : k === 'proveedor' || k === 'origen' ? 1 : -1 }; proveedores(); return; }
    const pr = ev.target.closest('[data-prov]');
    if (pr && pr.dataset.prov) { S.filtros.proveedor = pr.dataset.prov; irSeccion('demanda'); llenarListas(); refrescarTodo(); return; }
    const c = ev.target.closest('[data-abc]');
    if (c) {
      const puesta = S.filtros.abc === c.dataset.abc && S.filtros.xyz === c.dataset.xyz;
      S.filtros.abc = puesta ? '' : c.dataset.abc; S.filtros.xyz = puesta ? '' : c.dataset.xyz;
      $('fAbc').value = S.filtros.abc; $('fXyz').value = S.filtros.xyz;
      refrescarTodo(); ajustarAlto();
    }
  });

  let espera = null;
  window.addEventListener('beforeunload', (ev) => { if (window.UIFORM && (UIFORM.sucio() || UIPAN.sucio())) { ev.preventDefault(); ev.returnValue = ''; } });
  window.addEventListener('resize', () => { clearTimeout(espera); espera = setTimeout(() => { if (base() && !seccion().ancha) { armarTabla(); ajustarAlto(); pintarFilas(true); ficha(); } }, 150); });

  (async () => {
    leerPrefs();
    prepararTabla();
    prepararDivisor();
    pintarSecciones();
    await sesion();
    await cargarFormulas();
    await cargar();
    if (!base()) return;
    cargarVistas();
    if (await ponerAlDiaHoy()) cargar(true);
  })();
})();
