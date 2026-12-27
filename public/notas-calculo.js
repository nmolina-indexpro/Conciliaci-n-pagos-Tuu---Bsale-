// /public/notas-calculo.js
// Lógica pura de la página Mis notas (UMD: navegador window.NOTAS y Node para las pruebas): interpretar lo pegado desde el Bloc de notas,
// editar listas de verificación como texto, filtrar y ordenar.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.NOTAS = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const PRIORIDAD = { alta: 0, normal: 1, baja: 2 };

  // "- [x] comprar tinta" -> { t: 'comprar tinta', ok: true }. Sin marca, queda pendiente.
  function lineaAItem(linea) {
    let t = String(linea || '').trim().replace(/^(?:[-*•·▪]|\d{1,3}[.)])\s+/, '');
    let ok = false;
    const caja = t.match(/^\[\s*([xX✓✔]?)\s*\]\s*/);
    if (caja) { ok = Boolean(caja[1]); t = t.slice(caja[0].length); }
    else if (/^[☑✅✔✓]\s*/.test(t)) { ok = true; t = t.replace(/^[☑✅✔✓]️?\s*/, ''); }
    else if (/^☐\s*/.test(t)) t = t.replace(/^☐\s*/, '');
    return { t: t.trim(), ok };
  }

  const textoAItems = (texto) => String(texto || '').split(/\r?\n/).map(lineaAItem).filter((i) => i.t);
  const itemsATexto = (items) => (items || []).map((i) => (i.ok ? '[x] ' : '') + i.t).join('\n');

  // modo 'bloques': cada bloque separado por una línea en blanco es una nota (la primera línea es el título).
  // modo 'lineas': cada línea es un pendiente propio.
  function interpretarPegado(texto, modo) {
    const limpio = String(texto || '').replace(/\r\n?/g, '\n');
    if (modo === 'lineas') return textoAItems(limpio).map((i) => ({ titulo: i.t.slice(0, 200), cuerpo: i.t.length > 200 ? i.t : '', items: [] }));
    return limpio.split(/\n[ \t]*\n+/).map((b) => b.split('\n').filter((l) => l.trim())).filter((l) => l.length).map((l) => {
      const titulo = l[0].trim().slice(0, 200), resto = l.slice(1);
      const esLista = resto.length > 0 && resto.every((x) => /^\s*(?:[-*•·▪☐☑✅✔✓]|\d{1,3}[.)]\s|\[)/.test(x));
      return esLista ? { titulo, cuerpo: '', items: textoAItems(resto.join('\n')) } : { titulo, cuerpo: resto.join('\n').trim(), items: [] };
    });
  }

  const sumarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  // La fecha de una nota es la más próxima entre la suya y las de sus ítems sin marcar.
  const fechaEfectiva = (n) => [n.vence, ...(n.items || []).filter((i) => !i.ok).map((i) => i.vence)].filter(Boolean).sort()[0] || null;

  // Al editar una lista como texto, cada ítem que sigue igual conserva su fecha.
  function conservarFechas(nuevos, viejos) {
    const fechas = new Map((viejos || []).filter((i) => i.vence).map((i) => [i.t, i.vence]));
    return nuevos.map((i) => (fechas.has(i.t) ? { ...i, vence: fechas.get(i.t) } : i));
  }

  // vista: 'pendientes' | 'hoy' (atrasadas y de hoy) | 'semana' (hasta 7 días) | 'hechas' | 'papelera'
  function enVista(n, vista, hoy) {
    if (vista === 'hechas') return n.estado === 'hecha';
    if (vista === 'papelera') return n.estado === 'papelera';
    if (n.estado !== 'activa') return false;
    const vence = fechaEfectiva(n);
    if (vista === 'hoy') return Boolean(vence) && vence <= hoy;
    if (vista === 'semana') return Boolean(vence) && vence <= sumarDias(hoy, 7);
    return true;
  }

  const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function coincide(n, busqueda) {
    const q = sinTildes(busqueda).trim();
    if (!q) return true;
    const todo = sinTildes([n.titulo, n.cuerpo, n.categoria, (n.items || []).map((i) => i.t).join(' ')].join(' '));
    return q.split(/\s+/).every((p) => todo.includes(p));
  }

  // Fijadas primero; después según el orden elegido.
  function ordenar(notas, orden) {
    const fecha = (n) => fechaEfectiva(n) || '9999-99-99';
    const reciente = (a, b) => String(b.actualizada_en || '').localeCompare(String(a.actualizada_en || ''));
    const reglas = {
      fecha: (a, b) => fecha(a).localeCompare(fecha(b)) || PRIORIDAD[a.prioridad] - PRIORIDAD[b.prioridad] || reciente(a, b),
      prioridad: (a, b) => PRIORIDAD[a.prioridad] - PRIORIDAD[b.prioridad] || fecha(a).localeCompare(fecha(b)) || reciente(a, b),
      categoria: (a, b) => String(a.categoria).localeCompare(String(b.categoria), 'es') || fecha(a).localeCompare(fecha(b)) || reciente(a, b),
      reciente,
    };
    const regla = reglas[orden] || reglas.fecha;
    return [...notas].sort((a, b) => (b.fijada ? 1 : 0) - (a.fijada ? 1 : 0) || regla(a, b));
  }

  return { lineaAItem, textoAItems, itemsATexto, interpretarPegado, enVista, coincide, ordenar, sumarDias, fechaEfectiva, conservarFechas };
});
