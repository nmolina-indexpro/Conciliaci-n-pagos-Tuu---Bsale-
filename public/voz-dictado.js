// /public/voz-dictado.js
// Dictado por voz para una caja de texto (mismo funcionamiento que el micrófono del Asistente): el navegador transcribe en vivo (Chrome, Edge, Safari)
// mientras se dibuja la onda del micrófono; si oye pero no devuelve texto, el audio grabado se transcribe en el servidor (Gemini) y no se guarda.
// Uso: iniciarDictado({ boton, aviso, onda, lienzo, caja, urlTranscribir, porFrases })
//   porFrases(): true = cada pausa al hablar queda en una línea distinta (para listas de pendientes).
(function (raiz) {
  // Une las frases reconocidas: por líneas (una por pausa) o de corrido.
  function unirFrases(frases, porLineas) {
    const limpias = frases.map((f) => String(f || '').trim()).filter(Boolean);
    return limpias.join(porLineas ? '\n' : ' ');
  }

  function iniciarDictado({ boton, aviso: est, onda, lienzo, caja, urlTranscribir, porFrases = () => false, maximo = 2000, alEscribir = () => {} }) {
    const SR = raiz.SpeechRecognition || raiz.webkitSpeechRecognition, txtBtn = boton.querySelector('.mic-txt');
    const aviso = (t, error) => { est.textContent = t || ''; est.hidden = !t; est.classList.toggle('error', !!error); };
    if (!SR) { boton.addEventListener('click', () => aviso('Este navegador no permite dictar por voz. Usa Chrome, Edge o Safari, o el micrófono del teclado de tu teléfono.', true)); return { parar() {} }; }

    let rec = null, escuchando = false, querer = false, base = '', huboTexto = false, flujo = null, ctxAudio = null, analizador = null, raf = 0, niveles = [], sono = false, t0 = 0, diag = 0, reinicios = [], cierre = 0, grabador = null, trozos = [];
    const MAX_SEG = 90;
    const unir = (a, b) => { const x = a.replace(/\s+$/, ''); return x && b ? x + (porFrases() ? '\n' : ' ') + b : x || b; };
    const escribir = (t) => { caja.value = t.slice(0, maximo); caja.scrollTop = caja.scrollHeight; alEscribir(); };

    function iniciarGrabacion() {
      grabador = null; trozos = [];
      if (!raiz.MediaRecorder || !flujo) return;
      const tipo = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
      try { grabador = new MediaRecorder(flujo, { ...(tipo ? { mimeType: tipo } : {}), audioBitsPerSecond: 24000 }); } catch (e) { grabador = null; return; }
      grabador.ondataavailable = (ev) => { if (ev.data && ev.data.size) trozos.push(ev.data); };
      try { grabador.start(1000); } catch (e) { grabador = null; }
    }
    const aBase64 = (blob) => new Promise((ok, mal) => { const f = new FileReader(); f.onload = () => ok(String(f.result).split(',')[1] || ''); f.onerror = () => mal(f.error); f.readAsDataURL(blob); });
    async function transcribir(blob) {
      boton.disabled = true; aviso('Transcribiendo tu audio…');
      try {
        const r = await fetch(urlTranscribir, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'transcribir', audio: await aBase64(blob), mime: blob.type || 'audio/webm' }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) throw new Error(j.error || 'No se pudo transcribir el audio.');
        if (!j.texto) return aviso('No alcancé a entender el audio. Toca el micrófono y habla de nuevo.', true);
        escribir(unir(caja.value, j.texto)); caja.focus(); aviso('Revisa el texto y toca Guardar.');
      } catch (e) { aviso(String(e.message || e), true); } finally { boton.disabled = false; }
    }

    // Onda de voz: nivel del micrófono, una barra cada ~40 ms que va corriendo hacia la izquierda.
    function iniciarOnda() {
      const AC = raiz.AudioContext || raiz.webkitAudioContext; if (!AC || !flujo) return;
      try {
        ctxAudio = new AC(); analizador = ctxAudio.createAnalyser(); analizador.fftSize = 1024;
        ctxAudio.createMediaStreamSource(flujo).connect(analizador); if (ctxAudio.state === 'suspended') ctxAudio.resume();
      } catch (e) { analizador = null; return; }
      onda.hidden = false;
      const d = raiz.devicePixelRatio || 1, w = lienzo.clientWidth, h = lienzo.clientHeight; lienzo.width = Math.round(w * d); lienzo.height = Math.round(h * d);
      const cx = lienzo.getContext('2d'), datos = new Uint8Array(analizador.fftSize);
      const color = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#0F766E', max = Math.max(8, Math.floor(w / 5));
      let ultimo = 0; niveles = [];
      const pintar = (ahora) => {
        raf = requestAnimationFrame(pintar); if (!analizador) return;
        analizador.getByteTimeDomainData(datos); let s = 0; for (let i = 0; i < datos.length; i++) { const x = (datos[i] - 128) / 128; s += x * x; }
        const rms = Math.sqrt(s / datos.length); if (rms > 0.012) sono = true;
        if (ahora - ultimo >= 40) { ultimo = ahora; niveles.push(Math.min(1, rms * 6)); if (niveles.length > max) niveles.shift(); }
        cx.setTransform(d, 0, 0, d, 0, 0); cx.clearRect(0, 0, w, h); cx.fillStyle = color;
        for (let i = 0; i < niveles.length; i++) { const alto = Math.max(3, niveles[i] * h), x = w - (niveles.length - i) * 5; cx.globalAlpha = 0.35 + 0.65 * (i / niveles.length); cx.fillRect(x, (h - alto) / 2, 3, alto); }
        cx.globalAlpha = 1;
      };
      raf = requestAnimationFrame(pintar);
    }
    function cerrarAudio() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (flujo) { flujo.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} }); flujo = null; }
      if (ctxAudio) { try { ctxAudio.close(); } catch (e) {} ctxAudio = null; }
      analizador = null; onda.hidden = true;
    }
    const msgAudio = (e) => e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'El navegador no deja usar el micrófono en este sitio. Toca el candado junto a la dirección > Micrófono > Permitir, y recarga.'
      : e && e.name === 'NotFoundError' ? 'No encuentro un micrófono conectado.'
      : e && e.name === 'NotReadableError' ? 'El micrófono lo está usando otra aplicación (Meet, Teams, Zoom…). Ciérrala e inténtalo de nuevo.'
      : 'No se pudo activar el micrófono' + (e && e.name ? ' (' + e.name + ')' : '') + '.';

    function finalizar() {
      // ¿Oyó pero no devolvió texto? Entonces se transcribe el audio grabado.
      const g = grabador, respaldo = !!g && !huboTexto && sono && Date.now() - t0 > 900 && !est.classList.contains('error');
      const tipoGrab = g ? g.mimeType : '';
      querer = false; escuchando = false; rec = null; grabador = null; clearInterval(diag); clearTimeout(cierre);
      if (g && g.state !== 'inactive') { g.onstop = () => { const blob = new Blob(trozos, { type: tipoGrab || 'audio/webm' }); trozos = []; if (respaldo && blob.size > 1500) transcribir(blob); }; try { g.stop(); } catch (e) {} }
      cerrarAudio();
      boton.classList.remove('escuchando'); if (txtBtn) txtBtn.textContent = 'Hablar'; boton.setAttribute('aria-label', 'Dictar por voz');
      if (huboTexto) aviso('Revisa el texto y toca Guardar.');
      else if (respaldo) aviso('Transcribiendo tu audio…');
      else if (!est.classList.contains('error')) aviso('');
    }
    function parar() {
      if (!escuchando) return;
      querer = false;
      if (rec) { try { rec.stop(); } catch (e) {} cierre = setTimeout(() => { if (escuchando) finalizar(); }, 2500); } else finalizar();
    }
    function lanzar() {
      const r = new SR(); rec = r; r.lang = 'es-CL'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1; base = caja.value;
      r.onresult = (e) => {
        const frases = []; for (let i = 0; i < e.results.length; i++) frases.push(e.results[i][0].transcript);
        const t = unirFrases(frases, porFrases());
        if (!t) return;
        if (!huboTexto) { huboTexto = true; aviso(porFrases() ? 'Escuchando… haz una pausa entre cada pendiente y toca Detener al terminar.' : 'Escuchando… sigue hablando y toca Detener al terminar.'); }
        escribir(unir(base, t));
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        const m = { 'not-allowed': 'El navegador no deja usar el micrófono en este sitio. Toca el candado junto a la dirección > Micrófono > Permitir, y recarga.', 'audio-capture': 'No encuentro un micrófono disponible.', 'network': 'El dictado necesita conexión a internet.' };
        querer = false; aviso(m[e.error] || 'No se pudo usar el dictado por voz (' + e.error + ').', true);
      };
      r.onend = () => {
        if (rec !== r) return;
        if (!querer) return finalizar();
        const ahora = Date.now(); reinicios = reinicios.filter((x) => ahora - x < 4000); reinicios.push(ahora);
        if (reinicios.length > 4) { aviso('El dictado se cierra solo. Prueba de nuevo o escribe el texto.', true); return finalizar(); }
        try { lanzar(); } catch (e) { aviso('No se pudo seguir escuchando: ' + e.message, true); finalizar(); }
      };
      r.start();
    }
    async function empezar() {
      if (escuchando) return;
      aviso('Activando el micrófono…'); boton.disabled = true;
      try { flujo = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { boton.disabled = false; return aviso(msgAudio(e), true); }
      boton.disabled = false;
      escuchando = true; querer = true; huboTexto = false; sono = false; reinicios = []; t0 = Date.now();
      boton.classList.add('escuchando'); if (txtBtn) txtBtn.textContent = 'Detener'; boton.setAttribute('aria-label', 'Dejar de escuchar');
      aviso('Escuchando… habla ahora'); iniciarOnda(); iniciarGrabacion();
      try { lanzar(); } catch (e) { aviso('No se pudo iniciar el dictado: ' + e.message, true); return finalizar(); }
      diag = setInterval(() => {
        if (!escuchando) return; const seg = (Date.now() - t0) / 1000;
        if (seg >= MAX_SEG) return parar();
        if (huboTexto) return;
        if (!sono && seg >= 5) aviso('No detecto sonido en el micrófono. Revisa que sea el correcto y que no esté silenciado.', true);
        else if (sono && seg >= 6) aviso(grabador ? 'El texto no aparece en vivo. Sigue hablando y toca Detener: se transcribirá tu audio.' : 'Se escucha tu voz, pero todavía no llega texto. Sigue hablando o inténtalo de nuevo.', !grabador);
      }, 1000);
    }
    boton.addEventListener('click', () => { if (escuchando) parar(); else empezar(); });
    raiz.addEventListener('pagehide', () => { querer = false; if (rec) { try { rec.abort(); } catch (e) {} } cerrarAudio(); });
    return { parar };
  }

  if (typeof module === 'object' && module.exports) module.exports = { unirFrases };
  else raiz.iniciarDictado = iniciarDictado;
})(typeof window !== 'undefined' ? window : globalThis);
