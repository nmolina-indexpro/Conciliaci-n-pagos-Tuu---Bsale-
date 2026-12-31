// /public/atencion-etiqueta.js
// Botón «Leer etiqueta» de "Atención en mesón": foto de la etiqueta del notebook o del cargador, lectura con Gemini (lib/atencion-etiqueta.js) y
// confirmación del vendedor antes de buscar. En tablet o celular abre la cámara del equipo; en el notebook del mesón muestra en vivo la cámara web
// (vercel.json solo permite la cámara en atencion-meson.html). window.ETIQUETA.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const coma = (v) => String(v).replace('.', ',');
  const LADO = 2000; // la letra de las etiquetas es chica; a este tamaño la foto igual pesa poco
  const NOMBRE_FILTRO = { volt: 'voltaje', amp: 'amperaje', marca: 'marca' };
  const CLAVE_CAMARA = 'atencionCamara';

  let P = null;      // { api, parecidos(texto), buscar(modelo), verCargadores(leido) }
  let leido = null;  // última lectura
  let flujo = null;  // cámara web encendida
  let pedido = 0;

  function jpeg(origen, ancho, alto) {
    const escala = Math.min(1, LADO / Math.max(ancho, alto));
    const lienzo = document.createElement('canvas');
    lienzo.width = Math.round(ancho * escala); lienzo.height = Math.round(alto * escala);
    lienzo.getContext('2d').drawImage(origen, 0, 0, lienzo.width, lienzo.height);
    return lienzo.toDataURL('image/jpeg', 0.85);
  }
  async function reducir(archivo) {
    const foto = await createImageBitmap(archivo);
    const datos = jpeg(foto, foto.width, foto.height);
    foto.close();
    return datos;
  }

  // La cámara web solo en computadores: en tablet y celular es mejor la cámara del equipo (enfoca y deja acercarse).
  const conCamaraWeb = () => !!navigator.mediaDevices?.getUserMedia && !window.matchMedia('(pointer: coarse)').matches;
  function apagar() { flujo?.getTracks().forEach((t) => t.stop()); flujo = null; }

  function limpiar() { pedido++; leido = null; apagar(); $('etiqueta').innerHTML = ''; }

  const guardada = () => { try { return localStorage.getItem(CLAVE_CAMARA) || ''; } catch { return ''; } };
  async function pedirCamara(id) {
    const video = { width: { ideal: 3840 }, height: { ideal: 2160 } };
    if (id) {
      try { return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, deviceId: { exact: id } } }); }
      catch (e) { if (e?.name === 'NotAllowedError') throw e; /* la cámara guardada ya no está: se usa la que haya */ }
    }
    return navigator.mediaDevices.getUserMedia({ audio: false, video });
  }

  async function camara(elegida) {
    apagar(); leido = null;
    const n = ++pedido;
    $('etiqueta').innerHTML = `<div class="etiqueta"><p><b>Pon la etiqueta frente a la cámara</b>, que se vea grande y sin reflejos.</p>
      <video autoplay playsinline muted></video><select aria-label="Cámara" hidden></select>
      <div class="etq-acciones"><button type="button" class="btn-primary" data-etq="capturar" disabled>Capturar</button></div>
      <div class="etq-pie"><button type="button" class="btn-link" data-etq="archivo">Elegir una foto guardada</button><button type="button" class="btn-link" data-etq="cerrar">Cerrar</button></div></div>`;
    let nuevo;
    try { nuevo = await pedirCamara(elegida || guardada()); }
    catch (e) {
      if (n !== pedido) return;
      const motivo = e?.name === 'NotAllowedError' ? 'El navegador no tiene permiso para usar la cámara: actívalo en el candado de la barra de direcciones.' : 'No encontré una cámara disponible. Revisa que esté conectada y que no la use otro programa.';
      return caja(`<p class="etq-error">${motivo}</p><div class="etq-acciones"><button type="button" class="btn-ghost" data-etq="archivo">Elegir una foto guardada</button></div>`);
    }
    if (n !== pedido) { nuevo.getTracks().forEach((t) => t.stop()); return; } // se cerró mientras se pedía permiso
    flujo = nuevo;
    const video = $('etiqueta').querySelector('video'), boton = $('etiqueta').querySelector('[data-etq="capturar"]');
    video.addEventListener('loadeddata', () => { boton.disabled = false; boton.focus(); }, { once: true });
    video.srcObject = flujo;
    // Un notebook tiene su propia cámara (mira al vendedor) y la del mesón: se puede elegir y queda guardada.
    const camaras = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
    const lista = $('etiqueta').querySelector('select');
    if (n !== pedido || !lista || camaras.length < 2) return;
    const actual = flujo.getVideoTracks()[0]?.getSettings().deviceId;
    lista.innerHTML = camaras.map((c, i) => `<option value="${esc(c.deviceId)}" ${c.deviceId === actual ? 'selected' : ''}>${esc(c.label || 'Cámara ' + (i + 1))}</option>`).join('');
    lista.hidden = false;
    lista.addEventListener('change', () => { try { localStorage.setItem(CLAVE_CAMARA, lista.value); } catch { /* almacenamiento bloqueado */ } camara(lista.value); });
  }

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

  // foto() entrega la imagen como data URL JPEG.
  async function leer(foto) {
    const n = ++pedido;
    $('etiqueta').innerHTML = '<div class="etiqueta"><p>Leyendo la etiqueta…</p></div>';
    let r;
    try {
      const imagen = await foto();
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
    const elegirArchivo = () => { archivo.value = ''; archivo.click(); };
    const abrir = () => (conCamaraWeb() ? camara() : elegirArchivo());
    $('leerEtiqueta').addEventListener('click', abrir);
    archivo.addEventListener('change', () => { const f = archivo.files[0]; if (f) { apagar(); leer(() => reducir(f)); } });
    // No dejar la cámara encendida si se cambia de pestaña o se sale de la página.
    document.addEventListener('visibilitychange', () => { if (document.hidden && flujo) limpiar(); });
    window.addEventListener('pagehide', apagar);
    $('etiqueta').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-etq]');
      if (!b) return;
      if (b.dataset.etq === 'otra') return abrir();
      if (b.dataset.etq === 'cerrar') return limpiar();
      if (b.dataset.etq === 'archivo') return elegirArchivo();
      if (b.dataset.etq === 'capturar') {
        const video = $('etiqueta').querySelector('video');
        const imagen = jpeg(video, video.videoWidth, video.videoHeight);
        apagar();
        return leer(async () => imagen);
      }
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
