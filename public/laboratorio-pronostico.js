// Laboratorio de inventario: pronóstico semanal por producto, con el error medido sobre semanas que ya se vendieron. UMD: window.PRON / require.
// Métodos: media móvil, suavizamiento exponencial simple, tendencia amortiguada (Holt) y Croston (SBA) para demanda intermitente.
// Con 52 semanas de historia NO se puede medir estacionalidad anual: ningún método la considera.
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.PRON = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MINIMO = 16;     // semanas con dato para pronosticar
  const PRUEBA = 13;     // semanas recientes en que se mide el error
  const Z80 = 1.2816;    // intervalo del 80 %

  const r2 = (x) => Math.round(x * 100) / 100;
  const media = (l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : null);

  // Venta semanal corregida por quiebres. Una semana con más de 4 días sin stock no dice cuánto se habría vendido: queda sin dato (null).
  function serie(p, periodos) {
    const valores = [], indices = [];
    let empezo = false;
    periodos.forEach((x, i) => {
      if (x.enCurso) return;
      const q = p.q[i], v = Number(p.v[i]) || 0;
      if (!empezo && q == null && !v) return; // todavía no existía
      empezo = true;
      const dias = x.dias || 7;
      indices.push(i);
      valores.push(q > 4 ? null : q > 0 && q < dias ? (v * dias) / (dias - q) : v);
    });
    return { valores, indices };
  }

  // Cada método recorre la serie y deja en pred[t] lo que habría pronosticado ANTES de conocer la semana t. futuro(h) usa toda la historia.
  function mediaMovil(y, { w }) {
    const pred = [], vistos = [];
    for (const v of y) {
      pred.push(vistos.length >= 3 ? media(vistos.slice(-w)) : null);
      if (v != null) vistos.push(v);
    }
    const nivel = media(vistos.slice(-w));
    return { pred, futuro: (h) => new Array(h).fill(nivel) };
  }
  function exponencial(y, { a }) {
    const pred = [], inicio = media(y.filter((v) => v != null).slice(0, 4));
    let nivel = inicio;
    for (const v of y) { pred.push(nivel); if (v != null) nivel = a * v + (1 - a) * nivel; }
    return { pred, futuro: (h) => new Array(h).fill(nivel) };
  }
  function tendencia(y, { a, b, f }) {
    const pred = [];
    let nivel = media(y.filter((v) => v != null).slice(0, 4)), t = 0;
    for (const v of y) {
      const esperado = nivel + f * t;
      pred.push(Math.max(0, esperado));
      if (v == null) { nivel = esperado; t *= f; continue; }
      const nuevo = a * v + (1 - a) * esperado;
      t = b * (nuevo - nivel) + (1 - b) * f * t;
      nivel = nuevo;
    }
    return { pred, futuro: (h) => { const l = []; let acumulado = 0; for (let k = 1; k <= h; k++) { acumulado += f ** k; l.push(Math.max(0, nivel + acumulado * t)); } return l; } };
  }
  // Croston con la corrección de Syntetos y Boylan: tamaño de cada venta ÷ semanas entre ventas.
  function croston(y, { a }) {
    const pred = [];
    let tam = null, cada = null, desde = 0;
    for (const v of y) {
      pred.push(tam == null ? null : (1 - a / 2) * (tam / cada));
      if (v == null) continue;
      desde++;
      if (v > 0) {
        if (tam == null) { tam = v; cada = desde; } else { tam += a * (v - tam); cada += a * (desde - cada); }
        desde = 0;
      }
    }
    const nivel = tam == null ? 0 : (1 - a / 2) * (tam / cada);
    return { pred, futuro: (h) => new Array(h).fill(nivel) };
  }

  const combinar = (claves) => claves.reduce((l, [k, valores]) => l.flatMap((o) => valores.map((v) => ({ ...o, [k]: v }))), [{}]);
  const FAMILIAS = [
    { id: 'media', nombre: 'Media móvil', correr: mediaMovil, opciones: combinar([['w', [4, 8, 13, 26]]]), porDefecto: 1, texto: (o) => `${o.w} semanas` },
    { id: 'exponencial', nombre: 'Suavizamiento exponencial', correr: exponencial, opciones: combinar([['a', [0.05, 0.1, 0.2, 0.3, 0.4, 0.5]]]), porDefecto: 2, texto: (o) => `alfa ${String(o.a).replace('.', ',')}` },
    { id: 'tendencia', nombre: 'Tendencia amortiguada', correr: tendencia, opciones: combinar([['a', [0.1, 0.2, 0.4]], ['b', [0.05, 0.15]], ['f', [0.8, 0.92]]]), porDefecto: 2, texto: (o) => `alfa ${String(o.a).replace('.', ',')} · beta ${String(o.b).replace('.', ',')}` },
    { id: 'croston', nombre: 'Croston (demanda intermitente)', correr: croston, opciones: combinar([['a', [0.05, 0.1, 0.2, 0.3]]]), porDefecto: 1, texto: (o) => `alfa ${String(o.a).replace('.', ',')}` },
  ];

  function errores(y, pred, en) {
    let n = 0, abs = 0, cuad = 0, sesgo = 0, real = 0;
    for (const t of en) {
      if (pred[t] == null) continue;
      const e = pred[t] - y[t];
      n++; abs += Math.abs(e); cuad += e * e; sesgo += e; real += y[t];
    }
    return n ? { n, mae: abs / n, rmse: Math.sqrt(cuad / n), sesgo: sesgo / n, wape: real > 0 ? (abs / real) * 100 : null } : null;
  }

  // → { ok: false, motivo } o { ok: true, semana, mae, rmse, sesgo, wape, metodo, intermitente, observadas, probadas, metodos?, futuro?, … }
  // opciones: { horizonte (semanas, 26), detalle (incluir las curvas de todos los métodos) }
  function pronosticar(p, periodos, opciones = {}) {
    const { valores: y, indices } = serie(p, periodos);
    const observadas = [];
    y.forEach((v, t) => { if (v != null) observadas.push(t); });
    if (observadas.length < MINIMO) return { ok: false, motivo: `Hay ${observadas.length} semanas con dato y se necesitan ${MINIMO}`, observadas: observadas.length };
    const conVenta = observadas.filter((t) => y[t] > 0).length;
    if (!conVenta) return { ok: false, motivo: 'No hay ventas en el historial', observadas: observadas.length };
    const adi = observadas.length / conVenta, intermitente = adi > 1.32;
    const probadas = Math.min(PRUEBA, observadas.length - 8);
    const prueba = observadas.slice(-probadas), ajuste = observadas.slice(4, -probadas);
    const horizonte = opciones.horizonte || 26;

    const metodos = [];
    for (const fam of FAMILIAS) {
      if (fam.id === 'croston' && !intermitente) continue;
      if (fam.id === 'tendencia' && intermitente) continue; // con ventas salteadas la «tendencia» es ruido
      // Los parámetros se eligen con las semanas anteriores a las de prueba; el error se mide en las de prueba.
      let opcion = fam.opciones[fam.porDefecto], mejor = null;
      if (ajuste.length >= 4) {
        for (const o of fam.opciones) {
          const e = errores(y, fam.correr(y, o).pred, ajuste);
          if (e && (mejor == null || e.rmse < mejor - 1e-12)) { mejor = e.rmse; opcion = o; }
        }
      }
      const corrida = fam.correr(y, opcion), e = errores(y, corrida.pred, prueba);
      if (e) metodos.push({ id: fam.id, nombre: fam.nombre, parametros: fam.texto(opcion), ...e, corrida });
    }
    // Gana el menor error cuadrático (el error absoluto premiaría pronosticar cero cuando hay muchas semanas sin venta).
    const elegido = metodos.reduce((a, b) => (b.rmse < a.rmse - 1e-9 ? b : a));
    const futuro = elegido.corrida.futuro(horizonte);
    const r = {
      ok: true, semana: r2(media(futuro.slice(0, 4))), mae: r2(elegido.mae), rmse: r2(elegido.rmse), sesgo: r2(elegido.sesgo), wape: elegido.wape == null ? null : Math.round(elegido.wape),
      metodo: { id: elegido.id, nombre: elegido.nombre, parametros: elegido.parametros }, intermitente, adi: r2(adi), observadas: observadas.length, probadas: elegido.n,
    };
    if (opciones.detalle) {
      const alinear = (l) => { const s = new Array(periodos.length).fill(null); l.forEach((v, t) => { s[indices[t]] = v == null ? null : r2(v); }); return s; };
      r.demanda = alinear(y);
      r.pruebaDesde = indices[prueba[0]];
      r.metodos = metodos.map((m) => {
        const f = m.corrida.futuro(horizonte);
        return {
          id: m.id, nombre: m.nombre, parametros: m.parametros, elegido: m === elegido, mae: r2(m.mae), rmse: r2(m.rmse), sesgo: r2(m.sesgo), wape: m.wape == null ? null : Math.round(m.wape), probadas: m.n,
          ajustado: alinear(m.corrida.pred), futuro: f.map(r2), bajo: f.map((v) => r2(Math.max(0, v - Z80 * m.rmse))), alto: f.map((v) => r2(v + Z80 * m.rmse)),
        };
      });
    }
    return r;
  }

  // ¿Vale la pena que alguien mire este pronóstico? Se aleja mucho de la demanda que se está usando, o viene sistemáticamente corrido.
  function porRevisar(f, demanda) {
    if (!f || !f.ok || demanda == null) return false;
    if (Math.abs(f.semana - demanda) >= Math.max(1, demanda * 0.5)) return true;
    return demanda >= 1 && Math.abs(f.sesgo) > demanda * 0.35;
  }

  return { MINIMO, PRUEBA, serie, pronosticar, porRevisar };
});
