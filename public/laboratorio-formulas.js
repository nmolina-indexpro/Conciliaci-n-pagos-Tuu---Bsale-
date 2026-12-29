// Laboratorio de inventario: motor de fórmulas. UMD: en el navegador window.FORM; en Node con require / import (servidor y pruebas).
// Una fórmula es TEXTO DE DATOS: se lee con un analizador propio (sin eval, Function, ni SQL) y solo puede usar las variables y funciones de la lista.
// Sintaxis de hoja de cálculo en español: decimales con coma (1,5), valores separados con «;», nombres sin importar mayúsculas ni tildes.
// Un dato que falta NO es cero: se propaga como «sin dato» (SI_FALTA permite reemplazarlo a propósito).
(function (raiz, fabrica) {
  const esNode = typeof module === 'object' && module.exports;
  const api = fabrica(esNode ? require('./laboratorio-planificacion.js') : raiz.PLAN);
  if (esNode) module.exports = api;
  else raiz.FORM = api;
})(typeof self !== 'undefined' ? self : this, function (PLAN) {
  const MAX_TEXTO = 2000, MAX_NODOS = 400, MAX_HONDO = 40, MAX_REFERENCIAS = 8, MAX_PARAMETROS = 20;

  const normal = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // ── Variables ───────────────────────────────────────────────────────────
  // [nombre, tipo, para qué sirve, (producto analizado, entorno) → valor]
  const semanasDe = (p, e, n) => e.idx.slice(-n).filter((i) => p.q[i] != null || p.v[i]); // solo semanas en que el producto existía
  const sumaDe = (p, k, l) => (l.length ? l.reduce((s, i) => s + (Number(p[k][i]) || 0), 0) : null);
  const pron = (p, e) => (e.pronostico ? e.pronostico(p) : null);
  const LISTA_VARIABLES = [
    ['stock', 'num', 'Unidades disponibles hoy', (p) => p.stock],
    ['transito', 'num', 'Unidades en camino', (p) => p.a.transito],
    ['demanda_semana', 'num', 'Demanda por semana que usa la planificación', (p) => p.a.demSem],
    ['demanda_dia', 'num', 'Demanda por semana ÷ 7', (p) => p.a.demSem / 7],
    ['sigma', 'num', 'Variación (desviación) de la venta semanal', (p) => p.a.sigma],
    ['ventas_4', 'num', 'Unidades vendidas en las últimas 4 semanas', (p) => p.a.v4],
    ['ventas_13', 'num', 'Unidades vendidas en 13 semanas', (p) => p.a.v13],
    ['ventas_26', 'num', 'Unidades vendidas en 26 semanas', (p, e) => sumaDe(p, 'v', semanasDe(p, e, 26))],
    ['ventas_52', 'num', 'Unidades vendidas en 52 semanas', (p) => p.a.v52],
    ['venta_neta_52', 'num', 'Venta neta (sin IVA) de 52 semanas, en pesos', (p) => p.a.neto52],
    ['dias_sin_stock', 'num', 'Días sin stock en 52 semanas', (p) => p.a.diasSin],
    ['eventos_quiebre', 'num', 'Veces que se quedó sin stock', (p) => p.a.eventos],
    ['disponibilidad', 'num', '% del tiempo con stock', (p) => p.a.disponibilidad],
    ['semanas_activas', 'num', 'Semanas completas en que el producto ya existía', (p) => p.a.semanasActivas],
    ['cobertura', 'num', 'Días que alcanza el stock', (p) => p.a.cobertura],
    ['plazo', 'num', 'Plazo de reposición en días', (p) => p.a.lead],
    ['revision', 'num', 'Días entre revisiones de compra', (p, e) => e.parametros.revision],
    ['nivel_servicio', 'num', 'Nivel de servicio objetivo (%) de su clase ABC', (p) => p.a.servicio],
    ['z', 'num', 'Factor z del nivel de servicio', (p) => p.a.z],
    ['stock_seguridad', 'num', 'Stock de seguridad calculado', (p) => p.a.seguridad],
    ['punto_reposicion', 'num', 'Punto de reposición calculado', (p) => p.a.puntoReposicion],
    ['compra_sugerida', 'num', 'Compra sugerida calculada', (p) => p.a.sugerida],
    ['cv', 'num', 'Variabilidad (desviación ÷ promedio)', (p) => p.a.cv],
    ['pronostico_semana', 'num', 'Pronóstico por semana (próximas 4)', (p, e) => { const f = pron(p, e); return f && f.ok ? f.semana : null; }],
    ['error_pronostico', 'num', 'Error típico del pronóstico, en unidades por semana', (p, e) => { const f = pron(p, e); return f && f.ok ? f.mae : null; }],
    ['metodo_pronostico', 'texto', 'Método de pronóstico elegido', (p, e) => { const f = pron(p, e); return f && f.ok ? f.metodo.nombre : null; }],
    ['abc', 'texto', 'Clase A, B o C por venta', (p) => p.a.abc],
    ['xyz', 'texto', 'Clase X, Y o Z por variabilidad', (p) => p.a.xyz],
    ['origen', 'texto', '"nacional" o "importado"', (p) => p.a.origen],
    ['categoria', 'texto', 'Categoría del producto', (p) => p.categoria],
    ['marca', 'texto', 'Marca', (p) => p.marca],
    ['proveedor', 'texto', 'Proveedor de la última compra', (p) => p.proveedor],
    ['sku', 'texto', 'Código SKU', (p) => p.sku],
    ['nombre', 'texto', 'Nombre del producto', (p) => p.nombre],
    ['verdadero', 'bool', 'Constante', () => true],
    ['falso', 'bool', 'Constante', () => false],
  ];
  const VARIABLES = new Map(LISTA_VARIABLES.map(([nombre, tipo, ayuda, valor]) => [nombre, { nombre, tipo, ayuda, valor }]));
  VARIABLES.set('lead', { ...VARIABLES.get('plazo'), nombre: 'lead', alias: true });

  // ── Funciones ───────────────────────────────────────────────────────────
  // args: tipos esperados ('num', 'bool', 'igual' = del mismo tipo entre sí); el último se repite si varios = true.
  const ventana = (nombre, ayuda, calcular) => ({ nombre, firma: nombre + '(semanas)', ayuda, args: ['num'], tipo: 'num', serie: calcular });
  const LISTA_FUNCIONES = [
    ventana('ventas', 'Unidades vendidas en las últimas N semanas completas', (p, l) => sumaDe(p, 'v', l)),
    ventana('promedio', 'Venta promedio por semana en las últimas N semanas', (p, l) => (l.length ? sumaDe(p, 'v', l) / l.length : null)),
    ventana('maximo', 'La semana que más vendió entre las últimas N', (p, l) => (l.length ? Math.max(...l.map((i) => Number(p.v[i]) || 0)) : null)),
    ventana('minimo', 'La semana que menos vendió entre las últimas N', (p, l) => (l.length ? Math.min(...l.map((i) => Number(p.v[i]) || 0)) : null)),
    ventana('mediana', 'Venta semanal del medio en las últimas N semanas', (p, l) => mediana(l.map((i) => Number(p.v[i]) || 0))),
    ventana('desviacion', 'Desviación estándar de la venta semanal (mínimo 2 semanas)', (p, l) => desviacion(l.map((i) => Number(p.v[i]) || 0))),
    ventana('dias_quiebre', 'Días sin stock en las últimas N semanas', (p, l) => sumaDe(p, 'q', l)),
    { nombre: 'semana', firma: 'semana(n)', ayuda: 'Venta de una semana: semana(1) es la última completa', args: ['num'], tipo: 'num', unaSemana: true },
    { nombre: 'si', firma: 'SI(condición; si se cumple; si no)', ayuda: 'Elige un valor según una condición', args: ['bool', 'igual', 'igual'], tipo: 'igual' },
    { nombre: 'y', firma: 'Y(condición; condición; …)', ayuda: 'Verdadero si todas se cumplen', args: ['bool'], varios: 2, tipo: 'bool' },
    { nombre: 'o', firma: 'O(condición; condición; …)', ayuda: 'Verdadero si alguna se cumple', args: ['bool'], varios: 2, tipo: 'bool' },
    { nombre: 'no', firma: 'NO(condición)', ayuda: 'Invierte una condición', args: ['bool'], tipo: 'bool' },
    { nombre: 'si_falta', firma: 'SI_FALTA(valor; reemplazo)', ayuda: 'Usa el reemplazo cuando no hay dato', args: ['igual', 'igual'], tipo: 'igual' },
    { nombre: 'min', firma: 'MIN(a; b; …)', ayuda: 'El menor', args: ['num'], varios: 2, tipo: 'num', num: (a) => Math.min(...a) },
    { nombre: 'max', firma: 'MAX(a; b; …)', ayuda: 'El mayor', args: ['num'], varios: 2, tipo: 'num', num: (a) => Math.max(...a) },
    { nombre: 'suma', firma: 'SUMA(a; b; …)', ayuda: 'Suma de los valores', args: ['num'], varios: 2, tipo: 'num', num: (a) => a.reduce((s, x) => s + x, 0) },
    { nombre: 'abs', firma: 'ABS(x)', ayuda: 'Valor sin signo', args: ['num'], tipo: 'num', num: ([x]) => Math.abs(x) },
    { nombre: 'raiz', firma: 'RAIZ(x)', ayuda: 'Raíz cuadrada', args: ['num'], tipo: 'num', num: ([x]) => (x < 0 ? { falla: 'raíz de un número negativo' } : Math.sqrt(x)) },
    { nombre: 'potencia', firma: 'POTENCIA(base; exponente)', ayuda: 'Igual que base ^ exponente', args: ['num', 'num'], tipo: 'num', num: ([a, b]) => Math.pow(a, b) },
    { nombre: 'redondear', firma: 'REDONDEAR(x; decimales)', ayuda: 'Redondeo normal', args: ['num', 'num'], tipo: 'num', num: ([x, d]) => redondeo(Math.round, x, d) },
    { nombre: 'redondear_arriba', firma: 'REDONDEAR_ARRIBA(x; decimales)', ayuda: 'Redondea hacia arriba', args: ['num', 'num'], tipo: 'num', num: ([x, d]) => redondeo((v) => Math.ceil(v - 1e-9), x, d) },
    { nombre: 'redondear_abajo', firma: 'REDONDEAR_ABAJO(x; decimales)', ayuda: 'Redondea hacia abajo', args: ['num', 'num'], tipo: 'num', num: ([x, d]) => redondeo((v) => Math.floor(v + 1e-9), x, d) },
    { nombre: 'entero', firma: 'ENTERO(x)', ayuda: 'Parte entera hacia abajo', args: ['num'], tipo: 'num', num: ([x]) => Math.floor(x + 1e-9) },
    { nombre: 'z_servicio', firma: 'Z_SERVICIO(porcentaje)', ayuda: 'Factor z de un nivel de servicio (p. ej. 95)', args: ['num'], tipo: 'num', num: ([x]) => (x < 50 || x > 99.9 ? { falla: 'el nivel de servicio va entre 50 y 99,9' } : PLAN.zDe(x)) },
  ];
  const FUNCIONES = new Map(LISTA_FUNCIONES.map((f) => [f.nombre, f]));

  function redondeo(metodo, x, d) { const f = 10 ** Math.min(6, Math.max(0, Math.round(d))); return metodo(x * f) / f; }
  function mediana(l) { if (!l.length) return null; const o = [...l].sort((a, b) => a - b), m = o.length >> 1; return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2; }
  function desviacion(l) { if (l.length < 2) return null; const m = l.reduce((s, x) => s + x, 0) / l.length; return Math.sqrt(l.reduce((s, x) => s + (x - m) ** 2, 0) / (l.length - 1)); }

  // ── Lectura del texto ───────────────────────────────────────────────────
  class ErrorFormula extends Error { constructor(mensaje, pos) { super(mensaje); this.pos = pos ?? null; } }
  const falla = (mensaje, pos) => { throw new ErrorFormula(mensaje, pos); };

  function trozos(texto) {
    const t = String(texto ?? '');
    if (t.length > MAX_TEXTO) falla(`La fórmula es demasiado larga (máximo ${MAX_TEXTO} caracteres)`);
    const salida = [];
    let i = 0;
    if (/^\s*=/.test(t)) i = t.indexOf('=') + 1; // costumbre de planilla: «=stock*2»
    while (i < t.length) {
      const c = t[i], resto = t.slice(i);
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9]/.test(c)) {
        const crudo = resto.match(/^[0-9][0-9.,]*/)[0];
        if (/^\d+\.\d{3}(?!\d)/.test(crudo) || (crudo.match(/[.,]/g) || []).length > 1) falla(`«${crudo}» es ambiguo: escribe los miles sin separador (1000) y los decimales con coma (0,5). Para separar valores usa «;».`, i);
        const m = resto.match(/^\d+([.,]\d+)?/)[0];
        salida.push({ t: 'num', v: Number(m.replace(',', '.')), pos: i }); i += m.length; continue;
      }
      if (c === '"' || c === "'" || c === '“') {
        const cierre = c === '“' ? '”' : c, f = t.indexOf(cierre, i + 1);
        if (f < 0) falla('Falta cerrar las comillas', i);
        salida.push({ t: 'str', v: t.slice(i + 1, f), pos: i }); i = f + 1; continue;
      }
      const id = resto.match(/^[\p{L}_][\p{L}\p{N}_]*/u);
      if (id) { salida.push({ t: 'id', v: normal(id[0]), escrito: id[0], pos: i }); i += id[0].length; continue; }
      const op = resto.match(/^(<=|>=|<>|!=|=|<|>|\+|-|\*|\/|\^|\(|\)|;|×|÷|−)/);
      if (op) { const v = { '×': '*', '÷': '/', '−': '-', '!=': '<>' }[op[0]] || op[0]; salida.push({ t: 'op', v, pos: i }); i += op[0].length; continue; }
      if (c === ',') falla('La coma es el separador decimal: para separar valores usa «;»', i);
      if (c === '%') falla('Escribe el porcentaje como número (95) o como fracción (0,95), sin «%»', i);
      if (c === '&' || c === '|') falla('Para combinar condiciones usa Y(…; …) u O(…; …)', i);
      falla(`No se entiende «${c}»`, i);
    }
    return salida;
  }

  // comparación → suma → producto → signo → potencia → valor
  function arbol(texto) {
    const l = trozos(texto);
    if (!l.length) falla('La fórmula está vacía');
    let i = 0, nodos = 0, hondo = 0;
    const ver = () => l[i];
    const es = (v) => l[i] && l[i].t === 'op' && l[i].v === v;
    const fin = () => (l.length ? l[l.length - 1].pos + 1 : 0);
    const nodo = (n) => { if (++nodos > MAX_NODOS) falla('La fórmula es demasiado larga: divídela en varias'); return n; };
    const esperar = (v) => { if (!es(v)) falla(`Falta «${v}»`, ver() ? ver().pos : fin()); i++; };
    const entrar = () => { if (++hondo > MAX_HONDO) falla('Demasiados paréntesis anidados'); };

    function comparacion() {
      entrar();
      let a = adicion();
      if (ver() && ver().t === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(ver().v)) {
        const o = l[i++];
        a = nodo({ t: 'bin', op: o.v, a, b: adicion(), pos: o.pos });
        if (ver() && ver().t === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(ver().v)) falla('No encadenes comparaciones: usa Y(a < b; b < c)', ver().pos);
      }
      hondo--;
      return a;
    }
    function adicion() { let a = producto(); while (es('+') || es('-')) { const o = l[i++]; a = nodo({ t: 'bin', op: o.v, a, b: producto(), pos: o.pos }); } return a; }
    function producto() { let a = signo(); while (es('*') || es('/')) { const o = l[i++]; a = nodo({ t: 'bin', op: o.v, a, b: signo(), pos: o.pos }); } return a; }
    function signo() {
      if (es('-') || es('+')) { const o = l[i++]; entrar(); const a = signo(); hondo--; return o.v === '-' ? nodo({ t: 'neg', a, pos: o.pos }) : a; }
      return potencia();
    }
    function potencia() {
      const a = valor();
      if (!es('^')) return a;
      const o = l[i++];
      entrar(); const b = signo(); hondo--;
      return nodo({ t: 'bin', op: '^', a, b, pos: o.pos });
    }
    function valor() {
      const x = ver();
      if (!x) falla('La fórmula está incompleta', fin());
      if (x.t === 'num' || x.t === 'str') { i++; return nodo({ t: x.t, v: x.v, pos: x.pos }); }
      if (x.t === 'id') {
        i++;
        if (!es('(')) return nodo({ t: 'id', v: x.v, escrito: x.escrito, pos: x.pos });
        i++;
        const args = [];
        if (!es(')')) for (;;) { args.push(comparacion()); if (!es(';')) break; i++; }
        esperar(')');
        return nodo({ t: 'call', fn: x.v, escrito: x.escrito, args, pos: x.pos });
      }
      if (x.v === '(') { i++; const a = comparacion(); esperar(')'); return a; }
      return falla(`Se esperaba un valor y hay «${x.v}»`, x.pos);
    }
    const raizArbol = comparacion();
    if (i < l.length) falla(l[i].v === ';' ? '«;» solo separa valores dentro de una función' : `Sobra «${l[i].escrito || l[i].v}»: ¿falta un operador?`, l[i].pos);
    return raizArbol;
  }

  // ── Tipos: se revisan antes de calcular, para avisar en el editor y no en cada producto ──
  const NOMBRE_TIPO = { num: 'un número', texto: 'un texto', bool: 'una condición' };
  function revisar(n, c) {
    if (n.t === 'num') return 'num';
    if (n.t === 'str') return 'texto';
    if (n.t === 'neg') { exigir(revisar(n.a, c), 'num', n.pos, 'El signo «-»'); return 'num'; }
    if (n.t === 'id') {
      if (c.parametros.has(n.v)) { n.ref = 'param'; return 'num'; }
      if (VARIABLES.has(n.v)) { n.ref = 'var'; c.variables.add(n.v); return VARIABLES.get(n.v).tipo; }
      if (c.formulas.has(n.v)) { n.ref = 'formula'; return c.referencia(n.v, n.pos); }
      if (FUNCIONES.has(n.v)) falla(`«${n.escrito}» es una función: se usa como ${FUNCIONES.get(n.v).firma}`, n.pos);
      return falla(`No existe la variable «${n.escrito}»`, n.pos);
    }
    if (n.t === 'bin') {
      const a = revisar(n.a, c), b = revisar(n.b, c);
      if (['=', '<>'].includes(n.op)) { if (a !== b) falla(`No se puede comparar ${NOMBRE_TIPO[a]} con ${NOMBRE_TIPO[b]}`, n.pos); return 'bool'; }
      exigir(a, 'num', n.pos, `«${n.op}»`); exigir(b, 'num', n.pos, `«${n.op}»`);
      return ['<', '<=', '>', '>='].includes(n.op) ? 'bool' : 'num';
    }
    const f = FUNCIONES.get(n.fn);
    if (!f) falla(`No existe la función «${n.escrito}»`, n.pos);
    const minimo = f.varios || f.args.length;
    if (n.args.length < minimo || (!f.varios && n.args.length > f.args.length)) falla(`${f.firma}: ${f.varios ? `necesita al menos ${minimo}` : `lleva ${minimo}`} ${minimo === 1 ? 'valor' : 'valores'} separados con «;»`, n.pos);
    let igual = null;
    n.args.forEach((arg, k) => {
      const t = revisar(arg, c), pide = f.args[Math.min(k, f.args.length - 1)];
      if (pide === 'igual') { if (igual && t !== igual) falla(`${f.firma}: los dos resultados deben ser del mismo tipo`, arg.pos); igual = t; }
      else exigir(t, pide, arg.pos, f.firma);
    });
    if ((f.serie || f.unaSemana) && n.args[0].t === 'num' && (n.args[0].v < 1 || n.args[0].v > 52 || n.args[0].v % 1)) falla(`${f.firma}: entre 1 y 52 semanas completas`, n.args[0].pos);
    c.variables.add(n.fn + '()');
    return f.tipo === 'igual' ? igual : f.tipo;
  }
  function exigir(tengo, pido, pos, quien) { if (tengo !== pido) falla(`${quien} necesita ${NOMBRE_TIPO[pido]} y recibió ${NOMBRE_TIPO[tengo]}`, pos); }

  // ── Cálculo ─────────────────────────────────────────────────────────────
  const anotar = (m, texto) => { if (!m.motivo) m.motivo = texto; return null; };
  const finito = (v, m) => (typeof v === 'number' && !Number.isFinite(v) ? anotar(m, 'el resultado no es un número') : v);

  // m = { p, e (entorno), params: Map, formulas: Map compiladas, cache, motivo }
  function calcular(n, m) {
    if (n.t === 'num' || n.t === 'str') return n.v;
    if (n.t === 'neg') { const a = calcular(n.a, m); return a == null ? null : -a; }
    if (n.t === 'id') {
      if (n.ref === 'param') return m.params.get(n.v);
      if (n.ref === 'var') { const v = VARIABLES.get(n.v).valor(m.p, m.e); return v == null || v === '' ? anotar(m, `sin dato en «${n.v}»`) : finito(v, m); }
      if (!m.cache.has(n.v)) {
        const f = m.formulas.get(n.v), sub = { ...m, params: f.params, motivo: null };
        const v = calcular(f.arbol, sub);
        m.cache.set(n.v, { v, motivo: sub.motivo });
      }
      const r = m.cache.get(n.v);
      return r.v == null ? anotar(m, r.motivo || `sin dato en «${n.v}»`) : r.v;
    }
    if (n.t === 'bin') {
      const a = calcular(n.a, m), b = calcular(n.b, m);
      if (a == null || b == null) return null;
      switch (n.op) {
        case '+': return finito(a + b, m);
        case '-': return finito(a - b, m);
        case '*': return finito(a * b, m);
        case '/': return b === 0 ? anotar(m, 'división por cero') : finito(a / b, m);
        case '^': return finito(Math.pow(a, b), m);
        case '=': return typeof a === 'string' ? normal(a) === normal(b) : Math.abs(a - b) < 1e-9 || a === b;
        case '<>': return typeof a === 'string' ? normal(a) !== normal(b) : !(Math.abs(a - b) < 1e-9 || a === b);
        case '<': return a < b;
        case '<=': return a <= b + 1e-9;
        case '>': return a > b;
        default: return a >= b - 1e-9;
      }
    }
    const f = FUNCIONES.get(n.fn);
    if (f.nombre === 'si') { const c = calcular(n.args[0], m); return c == null ? null : calcular(n.args[c ? 1 : 2], m); }
    if (f.nombre === 'si_falta') { const antes = m.motivo, v = calcular(n.args[0], m); if (v != null) return v; m.motivo = antes; return calcular(n.args[1], m); }
    if (f.nombre === 'no') { const v = calcular(n.args[0], m); return v == null ? null : !v; }
    if (f.nombre === 'y' || f.nombre === 'o') {
      const busca = f.nombre === 'o'; let dudoso = false;
      for (const a of n.args) { const v = calcular(a, m); if (v == null) dudoso = true; else if (v === busca) return busca; }
      return dudoso ? null : !busca;
    }
    const args = n.args.map((a) => calcular(a, m));
    if (args.some((v) => v == null)) return null;
    if (f.serie || f.unaSemana) {
      const k = Math.round(args[0]);
      if (!(k >= 1 && k <= 52)) return anotar(m, 'la ventana debe estar entre 1 y 52 semanas');
      if (f.unaSemana) { const i = m.e.idx[m.e.idx.length - k]; return i == null || (m.p.q[i] == null && !m.p.v[i]) ? anotar(m, 'el producto no existía en esa semana') : Number(m.p.v[i]) || 0; }
      const v = f.serie(m.p, semanasDe(m.p, m.e, k));
      return v == null ? anotar(m, 'no hay semanas suficientes con el producto') : v;
    }
    const v = f.num(args);
    return v && typeof v === 'object' ? anotar(m, v.falla) : finito(v, m);
  }

  // ── Compilar ────────────────────────────────────────────────────────────
  const paramsDe = (lista) => new Map((lista || []).map((x) => [normal(x.nombre), Number(x.valor)]));

  // def: { expresion, parametros: [{ nombre, valor }] }. opciones: { codigo (la propia), formulas: Map codigo → def }.
  // → { ok: true, tipo, variables, referencias, evaluar(producto, entorno) → { valor, motivo } } | { ok: false, error, pos }
  function compilar(def, opciones = {}) {
    const disponibles = opciones.formulas || new Map();
    const compiladas = new Map(), pila = new Set(opciones.codigo ? [opciones.codigo] : []);
    const variables = new Set();
    function una(d) {
      const c = {
        parametros: paramsDe(d.parametros), formulas: disponibles, variables,
        referencia(codigo, pos) {
          if (pila.has(codigo)) falla(`Referencia circular: «${codigo}» termina usándose a sí misma`, pos);
          if (!compiladas.has(codigo)) {
            if (pila.size > MAX_REFERENCIAS) falla('Demasiadas fórmulas encadenadas', pos);
            pila.add(codigo);
            try { compiladas.set(codigo, una(disponibles.get(codigo))); }
            catch (err) { if (err instanceof ErrorFormula) falla(`En «${codigo}»: ${err.message.replace(/^En «[^»]+»: /, '')}`, pos); throw err; }
            pila.delete(codigo);
          }
          return compiladas.get(codigo).tipo;
        },
      };
      const a = arbol(d.expresion);
      return { arbol: a, tipo: revisar(a, c), params: c.parametros };
    }
    let principal;
    try { principal = una(def); }
    catch (err) { if (err instanceof ErrorFormula) return { ok: false, error: err.message, pos: err.pos }; throw err; }
    return {
      ok: true, tipo: principal.tipo, variables: [...variables], referencias: [...compiladas.keys()],
      evaluar(p, entorno) {
        const m = { p, e: entorno, params: principal.params, formulas: compiladas, cache: new Map(), motivo: null };
        const valor = calcular(principal.arbol, m);
        return { valor: valor ?? null, motivo: valor == null ? m.motivo || 'sin dato' : null };
      },
      // Los datos que entraron al cálculo, para mostrar de dónde sale el número.
      entradas(p, entorno) {
        const salida = [];
        for (const [nombre, valor] of principal.params) salida.push({ nombre, valor, tipo: 'parámetro' });
        for (const nombre of variables) if (VARIABLES.has(nombre) && !['verdadero', 'falso'].includes(nombre)) salida.push({ nombre, valor: VARIABLES.get(nombre).valor(p, entorno), tipo: 'variable' });
        for (const codigo of compiladas.keys()) {
          const f = compiladas.get(codigo), m = { p, e: entorno, params: f.params, formulas: compiladas, cache: new Map(), motivo: null };
          salida.push({ nombre: codigo, valor: calcular(f.arbol, m), tipo: 'fórmula' });
        }
        return salida;
      },
    };
  }

  // ── Definiciones ────────────────────────────────────────────────────────
  const reservado = (s) => VARIABLES.has(s) || FUNCIONES.has(s);
  const RE_CODIGO = /^[a-z][a-z0-9_]{1,39}$/;
  function codigoDe(titulo) {
    let c = normal(titulo).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 38).replace(/_+$/, '');
    if (!c) return '';
    if (!/^[a-z]/.test(c)) c = 'f_' + c;
    if (c.length < 2 || reservado(c)) c += '_f';
    return c.slice(0, 40);
  }

  // Revisa y limpia una definición. → { error } | { definicion, tipo, referencias }
  function validarDefinicion(d, { codigo, formulas } = {}) {
    const x = d && typeof d === 'object' ? d : {};
    const texto = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const titulo = texto(x.titulo, 60);
    if (!titulo) return { error: 'Ponle un nombre a la fórmula' };
    if (!RE_CODIGO.test(String(codigo || ''))) return { error: 'El código debe empezar con una letra y usar solo letras sin tilde, números y «_» (2 a 40)' };
    if (reservado(codigo)) return { error: `«${codigo}» ya es una variable o función: elige otro código` };
    const expresion = String(x.expresion ?? '').trim();
    if (expresion.length > MAX_TEXTO) return { error: `La fórmula es demasiado larga (máximo ${MAX_TEXTO} caracteres)` };
    const lista = Array.isArray(x.parametros) ? x.parametros : [];
    if (lista.length > MAX_PARAMETROS) return { error: `Máximo ${MAX_PARAMETROS} parámetros` };
    const parametros = [], vistos = new Set();
    for (const p of lista) {
      const nombre = normal(p && p.nombre).trim(), valor = Number(String((p && p.valor) ?? '').replace(',', '.'));
      if (!nombre) continue;
      if (!RE_CODIGO.test(nombre) && !/^[a-z]$/.test(nombre)) return { error: `Parámetro «${p.nombre}»: usa letras sin tilde, números y «_»` };
      if (reservado(nombre)) return { error: `Parámetro «${nombre}»: ese nombre ya es una variable o función` };
      if (vistos.has(nombre)) return { error: `El parámetro «${nombre}» está repetido` };
      if (String(p.valor ?? '').trim() === '' || !Number.isFinite(valor)) return { error: `Parámetro «${nombre}»: falta un número` };
      vistos.add(nombre);
      parametros.push({ nombre, valor });
    }
    const decimales = Math.min(4, Math.max(0, Math.round(Number(x.decimales ?? 1)) || 0));
    const definicion = { titulo, descripcion: texto(x.descripcion, 300), expresion, parametros, decimales, unidad: texto(x.unidad, 12) };
    const otras = new Map(formulas || []);
    otras.delete(codigo);
    const r = compilar(definicion, { codigo, formulas: otras });
    if (!r.ok) return { error: r.error, pos: r.pos, definicion };
    return { definicion, tipo: r.tipo, referencias: r.referencias };
  }

  // Entorno común para calcular: los períodos semanales completos, los parámetros de planificación y (opcional) el pronóstico.
  const entorno = (periodos, parametros, pronostico) => ({ idx: periodos.map((x, i) => (x.enCurso ? -1 : i)).filter((i) => i >= 0), parametros, pronostico });

  return { compilar, validarDefinicion, codigoDe, entorno, VARIABLES: LISTA_VARIABLES.map(([nombre, tipo, ayuda]) => ({ nombre, tipo, ayuda })), FUNCIONES: LISTA_FUNCIONES.map(({ nombre, firma, ayuda }) => ({ nombre, firma, ayuda })), MAX_PARAMETROS };
});
