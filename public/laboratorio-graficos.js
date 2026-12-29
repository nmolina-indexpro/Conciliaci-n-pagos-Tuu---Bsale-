// Laboratorio de inventario: gráficos en SVG (barras y líneas sobre el mismo eje, bandas de quiebre, líneas de referencia, marcas, zoom y cursor sincronizado).
// window.GRAF.dibujar(caja, opciones) → { cursor(i) }. Las posiciones son índices del eje: todos los gráficos que comparten eje se sincronizan.
// opciones: { largo, etiqueta(i), titulo(i), series: [{ nombre, tipo: 'barra'|'linea'|'punteada', color, valores: [número|null] }], bandas: [0..1], marcas: [{ i, texto, color }],
//             referencias: [{ valor, nombre, color }], intervalo: { nombre, color, bajo: [], alto: [] }, corte (índice donde empieza la proyección), alto, onCursor(i|null), onZoom(i0, i1), onReset(), notaDe(i) }
(function () {
  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmt = (n) => (n == null ? 'sin dato' : new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 }).format(n));
  const IZQ = 40, DER = 8, ARR = 8, ABA = 18;

  function tope(max) {
    if (max <= 4) return 4;
    const paso = Math.pow(10, Math.floor(Math.log10(max)));
    for (const m of [1, 2, 2.5, 4, 5, 10]) if (m * paso >= max) return m * paso;
    return 10 * paso;
  }

  function tip() {
    let t = document.getElementById('grafTip');
    if (!t) { t = document.createElement('div'); t.id = 'grafTip'; t.className = 'graf-tip'; document.body.appendChild(t); }
    return t;
  }

  function dibujar(caja, o) {
    const n = o.largo;
    const W = Math.max(280, Math.round(caja.clientWidth || 560)), H = o.alto || 150;
    if (!n) { caja.innerHTML = '<div class="sin-dato">Sin datos para graficar.</div>'; return { cursor() {} }; }
    const rango = o.intervalo;
    const valores = o.series.flatMap((s) => s.valores).concat((o.referencias || []).map((r) => r.valor), rango ? rango.alto : []).filter((v) => v != null);
    const max = tope(Math.max(1, ...valores)), min = Math.min(0, ...valores);
    const ancho = (W - IZQ - DER) / n;
    const x = (i) => IZQ + ancho * i, cx = (i) => x(i) + ancho / 2;
    const y = (v) => ARR + (H - ARR - ABA) * (1 - (v - min) / (max - min));
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.series.map((q) => q.nombre).join(', '))}">`;
    (o.bandas || []).forEach((b, i) => { if (b > 0) s += `<rect x="${x(i).toFixed(1)}" y="${ARR}" width="${(ancho + 0.3).toFixed(1)}" height="${H - ARR - ABA}" fill="#DC2626" opacity="${(0.08 + 0.2 * Math.min(1, b)).toFixed(2)}"/>`; });
    if (o.corte != null && o.corte < n) s += `<rect x="${x(o.corte).toFixed(1)}" y="${ARR}" width="${(W - DER - x(o.corte)).toFixed(1)}" height="${H - ARR - ABA}" fill="#0F766E" opacity="0.05"/><line x1="${x(o.corte).toFixed(1)}" x2="${x(o.corte).toFixed(1)}" y1="${ARR}" y2="${H - ABA}" stroke="#0F766E" stroke-width="1" stroke-dasharray="3 3"/>`;
    for (const g of [...new Set([min, max / 2, max])]) s += `<line x1="${IZQ}" x2="${W - DER}" y1="${y(g).toFixed(1)}" y2="${y(g).toFixed(1)}" stroke="#E5E7EB"/><text x="${IZQ - 5}" y="${(y(g) + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#6B7280">${fmt(Math.round(g))}</text>`;
    const cada = Math.max(1, Math.ceil(n / Math.max(1, Math.floor((W - IZQ) / 46))));
    for (let i = 0; i < n; i += cada) s += `<text x="${cx(i).toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9.5" fill="#6B7280">${esc(o.etiqueta(i))}</text>`;
    if (rango) { // franja entre el límite bajo y el alto, un polígono por tramo continuo
      const tramos = [[]];
      rango.alto.forEach((v, i) => { if (v == null || rango.bajo[i] == null) { if (tramos[tramos.length - 1].length) tramos.push([]); } else tramos[tramos.length - 1].push(i); });
      for (const t of tramos) if (t.length) {
        const arriba = t.map((i) => `${cx(i).toFixed(1)} ${y(rango.alto[i]).toFixed(1)}`), abajo = [...t].reverse().map((i) => `${cx(i).toFixed(1)} ${y(rango.bajo[i]).toFixed(1)}`);
        s += `<path d="M${arriba.concat(abajo).join('L')}Z" fill="${rango.color}" opacity="0.14" stroke="${rango.color}" stroke-width="${t.length === 1 ? 4 : 0}" stroke-opacity="0.3"/>`;
      }
    }
    const barras = o.series.filter((q) => q.tipo === 'barra');
    barras.forEach((q) => q.valores.forEach((v, i) => {
      if (!v) return;
      const a = y(Math.max(v, 0)), b = y(Math.min(v, 0)), w = Math.max(1, ancho - Math.min(2, ancho * 0.25));
      s += `<rect x="${(x(i) + (ancho - w) / 2).toFixed(1)}" y="${a.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1, b - a).toFixed(1)}" rx="${w > 5 ? 2 : 0}" fill="${q.color}"${q.tenue && q.tenue(i) ? ' opacity="0.45"' : ''}/>`;
    }));
    for (const q of o.series.filter((z) => z.tipo !== 'barra')) {
      let d = '', abierto = false, sueltos = '';
      q.valores.forEach((v, i) => {
        if (v == null) { abierto = false; return; }
        d += `${abierto ? 'L' : 'M'}${cx(i).toFixed(1)} ${y(v).toFixed(1)} `; abierto = true;
        if (q.valores[i - 1] == null && q.valores[i + 1] == null) sueltos += `<circle cx="${cx(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.5" fill="${q.color}"/>`;
      });
      s += `<path d="${d}" fill="none" stroke="${q.color}" stroke-width="2" stroke-linejoin="round"${q.tipo === 'punteada' ? ' stroke-dasharray="5 3"' : ''}/>${sueltos}`;
    }
    // Si dos líneas de referencia quedan muy juntas, la segunda lleva su nombre a la izquierda para que no se enciman.
    const rotulos = [];
    for (const r of o.referencias || []) if (r.valor != null) {
      const yr = y(r.valor), chocan = rotulos.some((otro) => Math.abs(otro - yr) < 12);
      rotulos.push(yr);
      s += `<line x1="${IZQ}" x2="${W - DER}" y1="${yr.toFixed(1)}" y2="${yr.toFixed(1)}" stroke="${r.color}" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${chocan ? IZQ + 3 : W - DER - 3}" y="${(yr - 3).toFixed(1)}" text-anchor="${chocan ? 'start' : 'end'}" font-size="9.5" fill="#4B5563">${esc(r.nombre)}: ${fmt(r.valor)}</text>`;
    }
    for (const m of o.marcas || []) if (m.i >= 0 && m.i < n) s += `<line x1="${cx(m.i).toFixed(1)}" x2="${cx(m.i).toFixed(1)}" y1="${ARR}" y2="${H - ABA}" stroke="${m.color}" stroke-width="1.5"/><path d="M${(cx(m.i) - 4).toFixed(1)} ${ARR - 6}h8l-4 7z" fill="${m.color}"/>`;
    s += `<line class="graf-cursor" x1="0" x2="0" y1="${ARR}" y2="${H - ABA}" stroke="#374151" stroke-width="1" opacity="0"/>`;
    s += `<rect class="graf-zoom" x="0" y="${ARR}" width="0" height="${H - ARR - ABA}" fill="#2563EB" opacity="0.14"/>`;
    s += `<rect class="graf-toque" x="${IZQ}" y="0" width="${W - IZQ - DER}" height="${H - ABA}" fill="transparent"/></svg>`;
    caja.innerHTML = s;

    const svg = caja.querySelector('svg'), linea = svg.querySelector('.graf-cursor'), sel = svg.querySelector('.graf-zoom'), toque = svg.querySelector('.graf-toque');
    const indice = (ev) => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(((ev.clientX - r.left) * (W / r.width) - IZQ) / ancho))); };
    const cursor = (i) => { if (i == null || i < 0 || i >= n) { linea.setAttribute('opacity', 0); return; } linea.setAttribute('x1', cx(i)); linea.setAttribute('x2', cx(i)); linea.setAttribute('opacity', 0.55); };
    let desde = null;
    toque.addEventListener('mousemove', (ev) => {
      const i = indice(ev);
      if (desde != null) { const a = Math.min(desde, i), b = Math.max(desde, i); sel.setAttribute('x', x(a)); sel.setAttribute('width', ancho * (b - a + 1)); }
      if (o.onCursor) o.onCursor(i); else cursor(i);
      const t = tip();
      const marcas = (o.marcas || []).filter((m) => m.i === i).map((m) => `<div>${esc(m.texto)}</div>`).join('');
      t.innerHTML = `<b>${esc(o.titulo(i))}</b>` + o.series.map((q) => `<div><i style="background:${q.color}"></i>${esc(q.nombre)}: <b>${fmt(q.valores[i])}</b></div>`).join('') +
        (rango && rango.alto[i] != null ? `<div><i style="background:${rango.color};opacity:.35"></i>${esc(rango.nombre)}: <b>${fmt(rango.bajo[i])} a ${fmt(rango.alto[i])}</b></div>` : '') +
        (o.notaDe && o.notaDe(i) ? `<div class="nota-tip">${esc(o.notaDe(i))}</div>` : '') + marcas;
      t.style.display = 'block';
      t.style.left = Math.max(8, Math.min(ev.clientX + 14, window.innerWidth - t.offsetWidth - 8)) + 'px';
      t.style.top = Math.max(8, ev.clientY - t.offsetHeight - 12) + 'px';
    });
    toque.addEventListener('mouseleave', () => { tip().style.display = 'none'; desde = null; sel.setAttribute('width', 0); if (o.onCursor) o.onCursor(null); else cursor(null); });
    toque.addEventListener('mousedown', (ev) => { desde = indice(ev); ev.preventDefault(); });
    toque.addEventListener('mouseup', (ev) => {
      const i = indice(ev), a = desde;
      desde = null; sel.setAttribute('width', 0);
      if (a != null && Math.abs(i - a) >= 2 && o.onZoom) { tip().style.display = 'none'; o.onZoom(Math.min(a, i), Math.max(a, i)); }
    });
    toque.addEventListener('dblclick', () => { if (o.onReset) o.onReset(); });
    return { cursor };
  }

  window.GRAF = { dibujar, fmt };
})();
