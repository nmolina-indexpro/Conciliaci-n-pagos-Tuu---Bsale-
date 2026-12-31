// /public/atencion-buscador.js
// Previsualización mientras se escribe en "Atención en mesón": las 5 opciones más parecidas (modelos de equipo o productos).
// `puntaje` y `mejores` son puras (se prueban en Node); `sugeridor` arma la lista bajo un campo de texto.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('./atencion-calculo.js')); else raiz.BUSCADOR = fabrica(raiz.ATENCION);
})(typeof self !== 'undefined' ? self : this, function (A) {
  // ¿Las dos palabras difieren en una sola letra (cambiada, de más o de menos)? Para «inspirion» -> «inspiron».
  function casiIgual(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
  }

  // Cuánto se parece `nombre` a lo escrito (0 = nada). completo: exige que estén todas las palabras.
  function puntaje(nombre, consulta, completo = false) {
    const q = A.palabras(consulta), t = A.palabras(nombre);
    if (!q.length) return 0;
    let total = 0, halladas = 0, numeros = 0, numerosHallados = 0;
    for (const p of q) {
      const esNumero = /\d/.test(p);
      let mejor = 0;
      for (const x of t) {
        const v = x === p ? 10 : x.startsWith(p) ? 7 : p.length >= 3 && x.includes(p) ? 4 : !esNumero && p.length >= 5 && casiIgual(p, x) ? 5 : 0;
        if (v > mejor) mejor = v;
      }
      if (esNumero) numeros++;
      if (mejor) { halladas++; total += mejor; if (esNumero) numerosHallados++; }
    }
    const junto = q.join(''), titulo = t.join(''), seguido = titulo.includes(junto); // «240g6» o «hp240» escritos sin espacio
    if (seguido) total += titulo.startsWith(junto) ? 40 : 25;
    else if (!halladas || (completo && halladas < q.length) || (numeros && !numerosHallados)) return 0;
    if (halladas === q.length) total += 20;
    return total * 100 - titulo.length; // a igual parecido, gana el nombre más corto
  }

  function mejores(consulta, opciones, { texto = (o) => o, extra = () => 0, completo = false, n = 5 } = {}) {
    return opciones.map((o) => ({ o, p: puntaje(texto(o), consulta, completo) })).filter((x) => x.p > 0)
      .map((x) => ({ o: x.o, p: x.p + extra(x.o) }))
      .sort((a, b) => b.p - a.p || texto(a.o).localeCompare(texto(b.o), 'es', { numeric: true })).slice(0, n).map((x) => x.o);
  }

  // ---- En la página ----
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // opciones(texto) -> [{ valor, titulo, nota?, imagen? }]; elegir(valor). El campo va dentro de un contenedor .con-sug.
  function sugeridor(campo, { opciones, elegir }) {
    const caja = document.createElement('div');
    caja.className = 'sug'; caja.id = campo.id + 'Sug'; caja.setAttribute('role', 'listbox'); caja.hidden = true;
    campo.after(caja);
    campo.setAttribute('role', 'combobox'); campo.setAttribute('aria-controls', caja.id); campo.setAttribute('aria-expanded', 'false');
    let lista = [], marcada = -1;
    const cerrar = () => { caja.hidden = true; marcada = -1; campo.setAttribute('aria-expanded', 'false'); campo.removeAttribute('aria-activedescendant'); };
    function pintar() {
      caja.innerHTML = lista.map((o, i) => `<div role="option" id="${caja.id}-${i}" data-n="${i}" aria-selected="${i === marcada}">
          ${/^https:\/\//i.test(o.imagen || '') ? `<img src="${esc(o.imagen)}" alt="" width="40" height="40">` : ''}
          <span><b>${esc(o.titulo)}</b>${o.nota ? `<small>${esc(o.nota)}</small>` : ''}</span></div>`).join('');
      if (marcada >= 0) campo.setAttribute('aria-activedescendant', `${caja.id}-${marcada}`);
    }
    function actualizar() {
      lista = campo.value.trim().length >= 2 ? opciones(campo.value) : [];
      marcada = -1;
      if (!lista.length) return cerrar();
      pintar(); caja.hidden = false; campo.setAttribute('aria-expanded', 'true');
    }
    function tomar(i) { const o = lista[i]; cerrar(); if (o) elegir(o.valor); }
    campo.addEventListener('input', actualizar);
    campo.addEventListener('focus', actualizar);
    campo.addEventListener('blur', cerrar);
    campo.addEventListener('keydown', (e) => {
      if (caja.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); marcada = (marcada + (e.key === 'ArrowDown' ? 1 : marcada < 0 ? 0 : -1) + lista.length) % lista.length; pintar(); }
      else if (e.key === 'Enter' && marcada >= 0) { e.preventDefault(); tomar(marcada); }
      else if (e.key === 'Enter') cerrar(); // sin opción marcada se busca lo escrito
      else if (e.key === 'Escape') { e.preventDefault(); cerrar(); }
    });
    caja.addEventListener('mousedown', (e) => e.preventDefault()); // que el campo no pierda el foco antes del clic
    caja.addEventListener('click', (e) => { const f = e.target.closest('[data-n]'); if (f) tomar(Number(f.dataset.n)); });
    return { cerrar };
  }

  return { casiIgual, puntaje, mejores, sugeridor };
});
