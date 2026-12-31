// /public/atencion-etiqueta.js
// Botón «Leer etiqueta» de "Atención en mesón": foto de la etiqueta del notebook o del cargador con la cámara de la tablet, lectura con Gemini
// (lib/atencion-etiqueta.js) y confirmación del vendedor antes de buscar. window.ETIQUETA.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const coma = (v) => String(v).replace('.', ',');
  const LADO = 1600; // con esto la etiqueta se lee y la foto pesa poco
  const NOMBRE_FILTRO = { volt: 'voltaje', amp: 'amperaje', marca: 'marca' };

  let P = null;      // { api, parecidos(texto), buscar(modelo), verCargadores(leido) }
  let leido = null;  // última lectura
  let pedido = 0;

  async function reducir(archivo) {
    const foto = await createImageBitmap(archivo);
    const escala = Math.min(1, LADO / Math.max(foto.width, foto.height));
    const lienzo = document.createElement('canvas');
    lienzo.width = Math.round(foto.width * escala); lienzo.height = Math.round(foto.height * escala);
    lienzo.getContext('2d').drawImage(foto, 0, 0, lienzo.width, lienzo.height);
    foto.close();
    return lienzo.toDataURL('image/jpeg', 0.85);
  }

  function limpiar() { pedido++; leido = null; $('etiqueta').innerHTML = ''; }

  const caja = (cuerpo) => { $('etiqueta').innerHTML = `<div class="etiqueta">${cuerpo}<div class="etq-pie"><button type="button" class="btn-link" data-etq="otra">Tomar otra foto</button><button type="button" class="btn-link" data-etq="cerrar">Cerrar</button></div></div>`; };

  function pintar() {
    const l = leido;
    const electrico = [l.volt && coma(l.volt) + ' V', l.amp && coma(l.amp) + ' A', l.watt && coma(l.watt) + ' W'].filter(Boolean).join(' · ');
    const datos = [l.marca, l.modelo, l.parte && 'parte ' + l.parte, electrico].filter(Boolean).join(' · ');
    if (!l.equipo && !l.volt) {
      return caja(`<p><b>No alcancé a leer un modelo ni el voltaje.</b> Acerca la cámara a la etiqueta, con buena luz y sin reflejos.</p>${datos ? `<p class="det">Se leyó: ${esc(datos)}</p>` : ''}`);
    }
    const parecidos = l.equipo ? P.parecidos(l.equipo).filter((m) => m.toLowerCase() !== l.equipo.toLowerCase()) : [];
    caja(`<p class="det">Leído en la etiqueta del ${l.tipo === 'cargador' ? 'cargador' : 'equipo'}. Revisa que coincida:</p><p class="etq-leido">${esc(datos)}</p>
      <div class="etq-acciones">
        ${l.equipo ? `<button type="button" class="btn-primary" data-etq="buscar" data-modelo="${esc(l.equipo)}">Buscar ${esc(l.equipo)}</button>` : ''}
        ${l.volt ? `<button type="button" class="${l.equipo ? 'btn-ghost' : 'btn-primary'}" data-etq="cargadores">Ver cargadores de ${esc(coma(l.volt))} V${l.amp ? ' · ' + esc(coma(l.amp)) + ' A' : ''}</button>` : ''}
      </div>
      ${parecidos.length ? `<p class="det">¿O es alguno de estos?</p><div class="chips">${parecidos.map((m) => `<button type="button" class="chip" data-etq="buscar" data-modelo="${esc(m)}">${esc(m)}</button>`).join('')}</div>` : ''}
      ${l.volt ? '<p class="det">La punta no sale en la etiqueta: compárala con la del equipo antes de vender el cargador.</p>' : ''}`);
  }

  async function leer(archivo) {
    const n = ++pedido;
    $('etiqueta').innerHTML = '<div class="etiqueta"><p>Leyendo la etiqueta…</p></div>';
    let r;
    try {
      const imagen = await reducir(archivo);
      r = await P.api('etiqueta', { cuerpo: { imagen } });
    } catch { r = { error: 'No pude abrir o enviar la foto. Intenta de nuevo.' }; }
    if (n !== pedido) return; // se cerró o se tomó otra
    if (r.error) return caja(`<p class="etq-error">${esc(r.error)}</p>`);
    leido = r;
    pintar();
  }

  function iniciar(opciones) {
    P = opciones;
    const archivo = $('fotoEtiqueta');
    const abrir = () => { archivo.value = ''; archivo.click(); };
    $('leerEtiqueta').addEventListener('click', abrir);
    archivo.addEventListener('change', () => { if (archivo.files[0]) leer(archivo.files[0]); });
    $('etiqueta').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-etq]');
      if (!b) return;
      if (b.dataset.etq === 'otra') return abrir();
      if (b.dataset.etq === 'cerrar') return limpiar();
      if (b.dataset.etq === 'buscar') { const modelo = b.dataset.modelo; limpiar(); return P.buscar(modelo); }
      // La tarjeta se cierra antes de mostrar los cargadores: si se cerrara después, la pantalla quedaría desplazada de más.
      const datos = leido;
      limpiar();
      const n = pedido;
      const sin = await P.verCargadores(datos);
      if (!sin?.length || n !== pedido) return;
      const faltan = sin.map((f) => NOMBRE_FILTRO[f]).join(' ni ');
      caja(`<p><b>No hay cargadores en stock con ese ${esc(faltan)}.</b></p><p class="det">${sin.includes('volt') ? 'Un cargador de otro voltaje no sirve: no lo ofrezcas.' : 'Sirve uno del mismo voltaje, con amperaje igual o mayor y la misma punta.'}</p>`);
    });
  }

  window.ETIQUETA = { iniciar, limpiar };
})();
