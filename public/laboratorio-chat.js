// Chat flotante del Laboratorio de inventario. Pregunta al Asistente del ERP (?recurso=asistente) y le manda un resumen de lo que está en pantalla, porque las
// cifras del laboratorio se calculan en el navegador. UMD: window.UICHAT (pantalla) y require (pruebas de resumenPantalla y md).
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.UICHAT = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MAXIMO = 14000;
  const n2 = (x) => (x == null || Number.isNaN(x) ? 'sin dato' : String(Math.round(x * 100) / 100).replace('.', ','));
  const corto = (s, n) => String(s || '').replace(/[\s<>]+/g, ' ').trim().slice(0, n);
  const suma = (l, f) => l.reduce((s, p) => s + (Number(f(p)) || 0), 0);
  const llegada = (p) => (p.a.llegadas || []).reduce((m, l) => (!m || l.llega < m.llega ? l : m), null);
  const diasHasta = (hoy, f) => Math.round((Date.parse(f) - Date.parse(hoy)) / 86400000);

  // La cuenta de la compra sugerida ya hecha, con los decimales: así la explicación cuadra con la cifra de la tabla y no redondea por el camino.
  function cuenta(p, d) {
    const a = p.a;
    if (!(a.demSem > 0)) return null;
    const dia = a.demSem / 7, dias = a.lead + d.parametros.revision, necesario = dia * dias + a.seguridad, resto = necesario - Math.max(0, p.stock) - a.transito;
    return `cuenta de la compra sugerida: demanda diaria ${n2(a.demSem)} ÷ 7 = ${n2(dia)}; × (${a.lead} + ${d.parametros.revision} días) = ${n2(dia * dias)}; + seguridad ${a.seguridad} = ${n2(necesario)}; − stock ${n2(Math.max(0, p.stock))} − en tránsito ${n2(a.transito)} = ${n2(resto)} → ` +
      (a.sugerida > 0 ? `redondeado hacia arriba: ${a.sugerida}` : 'no hay que comprar (0)');
  }

  // Cómo salió la demanda por semana de este producto: sin esto el asistente la llama «promedio de 26 semanas» y no cuenta la corrección por quiebres.
  function cuentaDemanda(a) {
    const c = a.demCalculo;
    if (a.conPronostico) return `cómo sale la demanda/sem: es el pronóstico semanal (${n2(a.demSem)})`;
    if (!c || !c.dias) return null;
    const base = `cómo sale la demanda/sem: ${n2(c.ventas)} unidades vendidas en las últimas ${c.semanas} semanas completas (${c.dias} días), con stock ${n2(c.conStock)} de esos días; `;
    if (a.pocosDatos) return base + `con menos de 28 días con stock se usa el promedio simple: ${n2(c.ventas)} ÷ ${c.dias} × 7 = ${n2(a.demSem)}`;
    const directa = (c.ventas / c.conStock) * 7;
    return base + `${n2(c.ventas)} ÷ ${n2(c.conStock)} × 7 = ${n2(directa)}` +
      (directa > a.demBruta * 2 + 0.01 ? `, pero tiene tope del doble del promedio simple: ${n2(a.demSem)}` : ` (el promedio simple, sin corregir quiebres, sería ${n2(a.demBruta)})`);
  }

  function detalle(p, d) {
    const a = p.a, completas = d.periodos.map((x, i) => (x.enCurso ? -1 : i)).filter((i) => i >= 0).slice(-Math.max(26, d.parametros.semanasDemanda));
    return [
      `SKU ${p.sku} · ${corto(p.nombre, 90)} · ${corto(p.categoria, 40)} · marca ${corto(p.marca, 20) || 'sin dato'} · proveedor ${corto(p.proveedor, 30) || 'sin dato'} (${a.origen || 'origen sin dato'})`,
      `stock ${n2(p.stock)} · en tránsito ${n2(a.transito)} · demanda/sem ${n2(a.demSem)}${a.pocosDatos ? ' (poco confiable: menos de 28 días con stock)' : ''} · promedio simple ${n2(a.demBruta)} · sigma ${n2(a.sigma)} · usa pronóstico: ${a.conPronostico ? 'sí' : 'no'}`,
      `plazo ${n2(a.lead)} días (${a.leadFuente}) · revisión ${d.parametros.revision} · nivel de servicio ${n2(a.servicio)} % (z ${n2(a.z)}) · stock de seguridad ${n2(a.seguridad)} · punto de reposición ${n2(a.puntoReposicion)}`,
      `compra sugerida ${n2(a.sugerida)} · falta sin tránsito ${n2(a.necesidad)} · cobertura ${n2(a.cobertura)} días · se agota ${a.fechaAgota || 'no en el horizonte'} · estado ${d.estados[a.estado]?.nombre || a.estado} · riesgo ${d.riesgos[a.riesgo]?.nombre || 'sin dato'} · clase ${a.clase || 'sin dato'} · CV ${n2(a.cv)}`,
      cuentaDemanda(a),
      cuenta(p, d),
      `vendido 4/13/52 semanas: ${n2(a.v4)} / ${n2(a.v13)} / ${n2(a.v52)} · días sin stock ${n2(a.diasSin)} · disponibilidad ${n2(a.disponibilidad)} % · quiebres ${n2(a.eventos)}`,
      (a.llegadas || []).length ? 'llegadas: ' + a.llegadas.map((l) => `${n2(l.cantidad)} el ${l.llega} (${corto(l.referencia || l.origen, 40)}${l.atrasado ? ', atrasada' : ''})`).join('; ') : 'llegadas: ninguna',
      p.pron && p.pron.ok ? `pronóstico/sem ${n2(p.pron.semana)} · ${p.pron.metodo.nombre} (${p.pron.metodo.parametros}) · RMSE ${n2(p.pron.rmse)} · WAPE ${n2(p.pron.wape)} % · sesgo ${n2(p.pron.sesgo)}` : null,
      'ventas por semana (inicio:unidades/días sin stock), de la más antigua a la última completa: ' + completas.map((i) => `${d.periodos[i].ini.slice(5)}:${p.v[i] || 0}/${p.q[i] == null ? '-' : p.q[i]}`).join(' '),
    ].filter(Boolean).join('\n');
  }

  // Productos que la pregunta nombra por su SKU (palabra completa).
  function mencionados(pregunta, productos) {
    const palabras = new Set(String(pregunta || '').toUpperCase().split(/[^A-Z0-9_\-\/.]+/).map((x) => x.replace(/[.\-\/]+$/, '')).filter((x) => x.length >= 4));
    return productos.filter((p) => palabras.has(String(p.sku).toUpperCase())).slice(0, 4);
  }

  function lista(titulo, productos, hoy, max) {
    if (!productos.length) return `${titulo}: ninguno.`;
    return `${titulo} (${productos.length}; se muestran ${Math.min(max, productos.length)}):\nsku | producto | stock | en tránsito | demanda/sem | compra sugerida | próxima llegada\n` +
      productos.slice(0, max).map((p) => `${p.sku} | ${corto(p.nombre, 45)} | ${n2(p.stock)} | ${n2(p.a.transito)} | ${n2(p.a.demSem)} | ${n2(p.a.sugerida)} | ${llegada(p)?.llega || '-'}`).join('\n');
  }

  // d: lo que entrega la pantalla (ver datosChat en laboratorio-app.js). Primero lo específico, para que un recorte no se lo lleve.
  function resumenPantalla(d, pregunta) {
    const f = d.filtrados, hoy = d.hoy;
    const porCompra = [...f].filter((p) => p.a.sugerida > 0).sort((x, y) => y.a.sugerida - x.a.sugerida);
    const porDemanda = (l) => l.sort((x, y) => y.a.demSem - x.a.demSem);
    const antesDeLlegar = porDemanda(d.productos.filter((p) => { const l = llegada(p); return l && p.a.cobertura != null && p.a.cobertura < diasHasta(hoy, l.llega); }));
    const nombrados = mencionados(pregunta, d.productos).filter((p) => p !== d.elegido);
    const par = d.parametros;
    const partes = [
      `Hoy ${hoy}. Sección abierta: ${d.seccion}. Filtros: ${d.filtros.length ? d.filtros.join('; ') : 'ninguno'}.`,
      `Parámetros: semanas de demanda ${par.semanasDemanda}, revisión ${par.revision} días, plazo importado ${par.leadImportado} y nacional ${par.leadNacional}, servicio A/B/C ${n2(par.servicioA)}/${n2(par.servicioB)}/${n2(par.servicioC)} %, ABC ${par.abcA}/${par.abcB}, XYZ ${n2(par.xyzX)}/${n2(par.xyzY)}, sobrestock sobre ${par.coberturaExceso} días, demanda para planificar: ${par.demandaPlan}.`,
      d.elegido ? 'PRODUCTO ELEGIDO EN LA TABLA:\n' + detalle(d.elegido, d) : 'No hay un producto elegido.',
      ...nombrados.map((p) => 'PRODUCTO MENCIONADO:\n' + detalle(p, d)),
      `TOTALES DE LO QUE SE VE (${f.length} de ${d.productos.length} productos): stock ${n2(suma(f, (p) => p.stock))}, en tránsito ${n2(suma(f, (p) => p.a.transito))}, demanda/sem ${n2(suma(f, (p) => p.a.demSem))}, compra sugerida ${n2(suma(porCompra, (p) => p.a.sugerida))} unidades en ${porCompra.length} productos.`,
      'EXCEPCIONES (todos los productos): ' + d.excepciones.map(([nombre, n]) => `${nombre} ${n}`).join(', ') + '.',
      d.transito.length ? 'ENVÍOS EN TRÁNSITO:\n' + d.transito.map((e) => {
        const fuera = e.lineas.filter((l) => !l.cruces.length);
        return `${corto(e.referencia, 60)}: llega ${e.eta || 'sin fecha'}, ${n2(suma(e.lineas, (l) => l.cantidad))} unidades en ${e.lineas.length} líneas${e.llego ? ', Bsale ya lo muestra recibido' : ''}${fuera.length ? `, sin cruzar: ${fuera.map((l) => corto(l.sku || l.nombre, 30) + ' (' + l.cantidad + ')').join(', ')}` : ''}`;
      }).join('\n') : 'ENVÍOS EN TRÁNSITO: ninguno.',
      lista('MAYOR COMPRA SUGERIDA (de lo que se ve)', porCompra, hoy, 15),
      lista('EN QUIEBRE CON DEMANDA', porDemanda(d.productos.filter((p) => p.a.estado === 'quiebre')), hoy, 12),
      lista('SE AGOTAN ANTES DE QUE LLEGUE LO QUE VIENE', antesDeLlegar, hoy, 12),
      d.formulas.length ? 'FÓRMULAS PUBLICADAS: ' + d.formulas.map(([c, e]) => `${c} = ${corto(e, 120)}`).join(' · ') : null,
    ];
    return partes.filter(Boolean).join('\n\n').slice(0, MAXIMO);
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Markdown mínimo y seguro: se escapa todo y solo se reconocen negrita, código, títulos, listas y tablas.
  function md(texto) {
    const linea = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*(?!\s)([^*]+?)(?<!\s)\*(?=[\s).,:;!?]|$)/g, '$1<i>$2</i>'); // cursiva, sin confundir los «*» de una multiplicación
    const celdas = (s) => s.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const filas = String(texto || '').replace(/```\w*\n?/g, '').split(/\r?\n/);
    let html = '', abierta = '';
    const cerrar = () => { if (abierta) html += `</${abierta}>`; abierta = ''; };
    for (let i = 0; i < filas.length; i++) {
      const s = filas[i];
      if (/^\s*\|.*\|\s*$/.test(s) && /^\s*\|[\s:|-]+\|\s*$/.test(filas[i + 1] || '')) {
        cerrar();
        const cab = celdas(s); const cuerpo = [];
        for (i += 2; i < filas.length && /^\s*\|.*\|\s*$/.test(filas[i]); i++) cuerpo.push(celdas(filas[i]));
        i--;
        html += `<div class="chat-tabla"><table class="tabla-mini"><thead><tr>${cab.map((c) => `<th>${linea(c)}</th>`).join('')}</tr></thead><tbody>${cuerpo.map((r) => `<tr>${r.map((c) => `<td>${linea(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        continue;
      }
      const item = s.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/);
      if (item) {
        const tipo = item[1] ? 'ul' : 'ol';
        if (abierta !== tipo) { cerrar(); html += `<${tipo}>`; abierta = tipo; }
        html += `<li>${linea(item[2])}</li>`;
        continue;
      }
      cerrar();
      const titulo = s.match(/^#{1,6}\s+(.*)$/);
      if (titulo) html += `<h4>${linea(titulo[1])}</h4>`;
      else if (s.trim()) html += `<p>${linea(s)}</p>`;
    }
    cerrar();
    return html;
  }

  // ── Pantalla ────────────────────────────────────────────────────────────
  function iniciar(datos) {
    if (typeof document === 'undefined' || document.getElementById('chatInv')) return;
    let conversacion = null, control = null;
    const caja = document.createElement('section');
    caja.id = 'chatInv'; caja.className = 'chat-caja'; caja.setAttribute('aria-label', 'Preguntas de inventario');
    caja.innerHTML = '<div class="chat-cab"><b>Preguntas de inventario</b><button class="btn mini" data-nueva>Nueva</button><button class="btn mini" data-cerrar>Cerrar</button></div>' +
      '<div class="chat-hilo" aria-live="polite"></div>' +
      '<form class="chat-pie"><textarea rows="1" maxlength="2000" placeholder="Pregunta por un cálculo o un producto…" aria-label="Tu pregunta"></textarea><button class="btn primario" type="submit">Enviar</button></form>';
    const boton = document.createElement('button');
    boton.type = 'button'; boton.className = 'chat-boton'; boton.textContent = 'Preguntar';
    document.body.append(caja, boton);
    const hilo = caja.querySelector('.chat-hilo'), campo = caja.querySelector('textarea'), enviar = caja.querySelector('[type=submit]');
    const alFinal = () => { hilo.scrollTop = hilo.scrollHeight; };
    const burbuja = (clase, html) => { const d = document.createElement('div'); d.className = 'chat-msg ' + clase; d.innerHTML = html; hilo.appendChild(d); alFinal(); return d; };

    function bienvenida() {
      const p = datos()?.elegido;
      const preguntas = ['¿Cómo está calculada la proyección simple?', p ? `¿Por qué ${p.sku} tiene compra sugerida ${n2(p.a.sugerida)}?` : '¿Cómo se calcula la compra sugerida?',
        '¿Qué se agota antes de que llegue lo que viene en camino?', '¿Qué viene en camino y cuándo llega?'];
      hilo.innerHTML = '<div class="chat-nota">Pregunta cómo se calcula cualquier cifra o qué dicen tus datos. Responde con lo que estás viendo (filtros y producto elegido). La IA puede equivocarse: revisa las cifras importantes.</div>' +
        `<div class="chat-sug">${preguntas.map((q) => `<button type="button">${esc(q)}</button>`).join('')}</div>`;
    }
    function abrir(si) {
      caja.classList.toggle('abierto', si);
      boton.textContent = si ? 'Ocultar' : 'Preguntar';
      if (si) { if (!hilo.children.length) bienvenida(); campo.focus(); alFinal(); }
    }

    async function preguntar(texto) {
      const pregunta = texto.trim();
      if (!pregunta || control) return;
      const d = datos();
      if (!d) { burbuja('ia error', 'Espera a que terminen de cargar los datos.'); return; }
      hilo.querySelector('.chat-sug')?.remove();
      burbuja('yo', esc(pregunta));
      const respuesta = burbuja('ia', '<span class="chat-nota">Pensando…</span>');
      control = new AbortController(); enviar.textContent = 'Detener'; campo.value = '';
      let acumulado = '';
      const pintar = (nota) => { respuesta.innerHTML = md(acumulado) + (nota ? `<div class="chat-nota">${esc(nota)}</div>` : ''); alFinal(); };
      try {
        const res = await fetch('/api/negocio?recurso=asistente', {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: control.signal,
          body: JSON.stringify({ mensaje: pregunta, conversacion_id: conversacion, laboratorio: { pantalla: resumenPantalla(d, pregunta) } }),
        });
        if (!(res.headers.get('content-type') || '').includes('ndjson')) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error || 'No se pudo responder (error ' + res.status + ').');
        }
        const lector = res.body.getReader(), dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await lector.read();
          if (value) buf += dec.decode(value, { stream: true });
          const lineas = buf.split('\n'); buf = done ? '' : lineas.pop();
          for (const l of lineas) {
            if (!l.trim()) continue;
            const ev = JSON.parse(l);
            if (ev.t === 'inicio') conversacion = ev.conversacion_id;
            else if (ev.t === 'texto') { acumulado += ev.d; pintar(); }
            else if (ev.t === 'herramienta') pintar('Consultando ' + ev.etiqueta + '…');
            else if (ev.t === 'error') throw new Error(ev.mensaje);
          }
          if (done) break;
        }
        pintar();
      } catch (e) {
        const parado = e.name === 'AbortError';
        if (acumulado) pintar(parado ? 'Respuesta detenida.' : e.message);
        else { respuesta.classList.add('error'); respuesta.textContent = parado ? 'Respuesta detenida.' : e.message; }
      } finally { control = null; enviar.textContent = 'Enviar'; alFinal(); }
    }

    boton.onclick = () => abrir(!caja.classList.contains('abierto'));
    caja.querySelector('[data-cerrar]').onclick = () => abrir(false);
    caja.querySelector('[data-nueva]').onclick = () => { control?.abort(); conversacion = null; bienvenida(); campo.focus(); };
    hilo.onclick = (ev) => { const b = ev.target.closest('.chat-sug button'); if (b) preguntar(b.textContent); };
    caja.querySelector('form').onsubmit = (ev) => { ev.preventDefault(); if (control) control.abort(); else preguntar(campo.value); };
    campo.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); if (!control) preguntar(campo.value); } };
    caja.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') abrir(false); });
  }

  return { MAXIMO, iniciar, resumenPantalla, mencionados, md };
});
