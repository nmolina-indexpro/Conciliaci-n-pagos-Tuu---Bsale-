// /public/atencion-emision.js
// Boleta, factura o cotización de Bsale desde la atención (ventana #emision). El servidor está en lib/atencion-emision.js. Lo usan atencion-meson.js y
// atencion-metas.js (interruptor de Configurar) a través de window.EMISION_UI.
(function () {
  const A = window.ATENCION;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);
  const NOMBRES = { boleta: 'Boleta', factura: 'Factura', cotizacion: 'Cotización' };
  const clienteVacio = () => ({ rut: '', nombre: '', razonSocial: '', giro: '', direccion: '', comuna: '', ciudad: '', email: '' });

  let S = null;            // documento en preparación
  let alEmitir = () => {}; // atencion-meson.js: limpiar la atención

  async function api(accion, { query = '', cuerpo } = {}) {
    try {
      const res = await fetch(`/api/negocio?recurso=atencion-meson&accion=${accion}${query}`, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) } : undefined);
      const j = await res.json().catch(() => ({ error: 'El servidor no respondió como se esperaba.', sinRespuesta: true }));
      if (!res.ok && !j.error) j.error = 'Error ' + res.status;
      if (res.status >= 500) j.sinRespuesta = true;
      return j;
    } catch { return { error: 'No hay conexión. Intenta de nuevo.', sinRespuesta: true }; }
  }

  const clave = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const total = () => S.lineas.reduce((a, l) => a + (Number(l.precio) || 0) * (Number(l.cantidad) || 0), 0);
  const conSii = () => S.tipo !== 'cotizacion';
  // Con un solo medio de pago el monto sigue al total.
  const montos = () => (S.pagos.length === 1 ? [{ ...S.pagos[0], monto: total() }] : S.pagos);

  // pedido = { lista: [{id, nombre, precio}], pidio, equipo }
  async function abrir(pedido) {
    const firma = JSON.stringify([pedido.lista.map((x) => x.id), pedido.pidio]);
    // Si quedó un documento en duda se retoma ese: reintentarlo no lo duplica.
    if (!S || (!S.duda && S.firma !== firma) || S.listo) {
      S = {
        firma, clave: clave(), tipo: 'boleta', paso: 'formulario', pidio: pedido.pidio, equipo: pedido.equipo || '', cliente: clienteVacio(), existente: null, buscadoRut: '',
        lineas: pedido.lista.map((x) => { const [tipo, sku] = x.id.split('|'); return { tipo, sku, nombre: x.nombre, precio: x.precio, cantidad: 1, precioCarro: x.precio, precioLista: null, stock: null, enBsale: null }; }),
        datos: null, pagos: [{ medioId: '', monto: 0 }], vendedorId: '', error: '', ocupado: false, duda: false, listo: null,
      };
      cargarDatos();
    }
    // La hoja del equipo se guarda aparte: al emitir se limpia la atención y todavía hay que poder imprimirla.
    if (S.firma === firma) S.hoja = pedido.hoja || null;
    pintar();
    if (!$('emision').open) $('emision').showModal();
  }

  async function cargarDatos() {
    const doc = S;
    doc.ocupado = true; doc.error = '';
    const [datos, prep] = await Promise.all([
      api('emision-datos'),
      api('emision-preparar', { cuerpo: { lineas: doc.lineas.map((l) => ({ tipo: l.tipo, sku: l.sku, nombre: l.nombre, cantidad: l.cantidad, precio: l.precioCarro })) } }),
    ]);
    if (S !== doc) return;
    doc.ocupado = false;
    if (datos.error || prep.error) doc.error = datos.error || prep.error;
    else {
      doc.datos = datos; doc.vendedorId = datos.vendedorId || '';
      doc.sucursal = prep.sucursal;
      for (const p of prep.lineas) {
        const l = doc.lineas.find((x) => x.sku === p.sku);
        if (l) Object.assign(l, { enBsale: p.enBsale, precioLista: p.precioLista, stock: p.stock, precio: p.precio || l.precio });
      }
    }
    pintar();
  }

  async function buscarRut() {
    const rut = S.cliente.rut.trim();
    if (!rut || rut === S.buscadoRut) return;
    const doc = S;
    doc.buscadoRut = rut; doc.existente = null; doc.error = ''; doc.avisoRut = 'Buscando en Bsale…';
    pintar();
    const r = await api('emision-cliente', { query: '&rut=' + encodeURIComponent(rut) });
    if (S !== doc || doc.cliente.rut.trim() !== rut) return;
    doc.avisoRut = '';
    if (r.error) { doc.error = r.error; doc.buscadoRut = ''; }
    else { doc.cliente.rut = r.rut; doc.buscadoRut = r.rut; doc.existente = r.existe ? r.cliente : null; doc.avisoRut = r.existe ? '' : 'Cliente nuevo: completa sus datos.'; }
    pintar();
  }

  function faltaAlgo() {
    if (!S.datos) return 'Cargando los datos de Bsale…';
    if (S.lineas.some((l) => l.enBsale === false)) return `Hay un código que no existe en Bsale: emite este documento allá.`;
    if (S.lineas.some((l) => !(l.precio >= 1) || !(l.cantidad >= 1))) return 'Revisa precios y cantidades.';
    const c = S.cliente;
    if (S.tipo === 'factura' && !c.rut.trim()) return 'Escribe el RUT de la empresa.';
    if (c.rut.trim() && !S.existente) {
      if (S.tipo === 'factura') { if (![c.razonSocial, c.giro, c.direccion, c.comuna, c.ciudad].every((x) => x.trim())) return 'Completa los datos de la factura.'; } else if (c.nombre.trim().length < 2) return 'Escribe el nombre del cliente.';
    }
    if (conSii()) {
      const p = montos();
      if (p.some((x) => !x.medioId)) return 'Elige cómo paga.';
      const suma = p.reduce((a, x) => a + (Number(x.monto) || 0), 0);
      if (suma !== total()) return `Los pagos suman ${A.pesos(suma)} y el total es ${A.pesos(total())}.`;
      if (!S.datos.activo) return 'La emisión de boletas y facturas está apagada: enciéndela en «Configurar», o emítela en Bsale y regístrala con su número.';
    }
    return '';
  }

  const campo = (k, etiqueta, extra = '') => `<div><label class="lbl" for="em-${k}">${etiqueta}</label><input id="em-${k}" data-cliente-campo="${k}" value="${esc(S.cliente[k])}" ${extra}></div>`;

  function bloqueCliente() {
    const opcional = S.tipo === 'factura' ? '' : ' (opcional)';
    const e = S.existente;
    const datos = !S.cliente.rut.trim() || S.buscadoRut !== S.cliente.rut.trim() ? ''
      : e ? `<div class="ficha-cliente"><b>${esc(e.nombre)}</b><div class="det">${[e.giro, e.direccion, e.comuna, e.ciudad, e.email].filter(Boolean).map(esc).join(' · ')}</div><div class="det">Se usan los datos guardados en Bsale.</div></div>`
        : `<div class="campos">${S.tipo === 'factura' ? campo('razonSocial', 'Razón social', 'maxlength="120"') + campo('giro', 'Giro', 'maxlength="120"') + campo('direccion', 'Dirección', 'maxlength="150"') + campo('comuna', 'Comuna', 'maxlength="60"') + campo('ciudad', 'Ciudad', 'maxlength="60"') : campo('nombre', 'Nombre', 'maxlength="120"')}${campo('email', 'Correo (opcional)', 'type="email" maxlength="120"')}</div>`;
    return `<div class="em-bloque"><label class="lbl" for="em-rut">RUT del cliente${opcional}</label>
      <div class="doc"><input id="em-rut" data-cliente-campo="rut" value="${esc(S.cliente.rut)}" maxlength="14" placeholder="12.345.678-9" autocomplete="off"><button type="button" class="btn-ghost" data-em="rut">Buscar</button></div>
      ${S.avisoRut ? `<div class="nota-ficha">${esc(S.avisoRut)}</div>` : ''}${datos}</div>`;
  }

  function filaLinea(l, n) {
    const notas = [
      l.enBsale === false && '<span class="badge no">No existe en Bsale</span>',
      l.enBsale && l.stock != null && `<span class="badge ${l.stock >= l.cantidad ? 'si' : 'no'}">${l.stock} en ${esc(S.sucursal || 'la sucursal')}</span>`,
      l.precioLista && l.precioLista !== l.precioCarro && `<span class="det">En la tienda web: ${A.pesos(l.precioCarro)}</span>`,
    ].filter(Boolean).join(' ');
    return `<div class="em-linea"><div><b>${esc(l.nombre)}</b> <span class="sku">${esc(l.sku)}</span><div>${notas}</div></div>
      <label>Cant.<input type="number" min="1" max="50" value="${esc(l.cantidad)}" data-linea="${n}" data-k="cantidad"></label>
      <label>Precio c/u<input type="number" min="1" value="${esc(l.precio)}" data-linea="${n}" data-k="precio"></label></div>`;
  }

  function bloquePagos() {
    if (!conSii()) return '';
    const medios = S.datos?.medios || [];
    const filas = montos().map((p, n) => `<div class="doc"><select data-pago="${n}" data-k="medioId" aria-label="Medio de pago"><option value="">Elige el medio de pago</option>${medios.map((m) => `<option value="${m.id}" ${String(p.medioId) === String(m.id) ? 'selected' : ''}>${esc(m.nombre)}</option>`).join('')}</select>
      <input type="number" min="1" value="${esc(p.monto)}" data-pago="${n}" data-k="monto" aria-label="Monto" ${S.pagos.length === 1 ? 'readonly' : ''}>${S.pagos.length > 1 ? `<button type="button" class="btn-link" data-em="quitar-pago" data-n="${n}">Quitar</button>` : ''}</div>`).join('');
    return `<div class="em-bloque"><span class="lbl">Forma de pago</span>${filas}${S.pagos.length < 4 ? '<button type="button" class="btn-link" data-em="dividir">Dividir el pago</button>' : ''}</div>`;
  }

  function formulario() {
    const falta = faltaAlgo();
    const pendientes = (S.datos?.pendientes || []).map((p) => `<div>Quedó sin confirmar una ${NOMBRES[p.tipo].toLowerCase()} por ${A.pesos(p.total)} (${esc(p.hora)}). Revisa en Bsale antes de emitir de nuevo.</div>`).join('');
    return `${pendientes ? `<div class="avisos">${pendientes}</div>` : ''}<div class="chips">${Object.entries(NOMBRES).map(([k, v]) => `<button type="button" class="chip" data-em="tipo" data-v="${k}" aria-pressed="${S.tipo === k}">${v}</button>`).join('')}</div>
      ${bloqueCliente()}
      <div class="em-bloque"><span class="lbl">Productos (precios con IVA)</span>${S.lineas.map(filaLinea).join('')}</div>
      <div class="total"><span>Total</span><span id="emTotal">${A.pesos(total())}</span></div>
      ${bloquePagos()}
      <div class="em-bloque"><label class="lbl" for="em-vendedor">Vendedor</label><select id="em-vendedor"><option value="">El usuario de la conexión con Bsale</option>${(S.datos?.vendedores || []).map((v) => `<option value="${v.id}" ${String(S.vendedorId) === String(v.id) ? 'selected' : ''}>${esc(v.nombre)}</option>`).join('')}</select></div>
      ${S.error ? `<div class="avisos">${esc(S.error)}${S.datos ? '' : ' <button type="button" class="btn-ghost" data-em="recargar">Reintentar</button>'}</div>` : ''}
      <div class="nota-ficha falta" id="emFalta">${esc(falta)}</div>
      <div class="acciones"><button type="button" class="btn-primary" data-em="revisar" id="emRevisar" ${falta || S.ocupado ? 'disabled' : ''}>Revisar ${NOMBRES[S.tipo].toLowerCase()}</button></div>`;
  }

  function confirmacion() {
    const c = S.existente || S.cliente, rut = S.cliente.rut.trim();
    const nombre = rut ? (S.existente ? c.nombre : S.tipo === 'factura' ? c.razonSocial : c.nombre) : '';
    const pagos = conSii() ? montos().map((p) => `${esc(S.datos.medios.find((m) => String(m.id) === String(p.medioId))?.nombre || '')} ${A.pesos(p.monto)}`).join(' + ') : '';
    const sinStock = conSii() && S.lineas.some((l) => l.stock != null && l.stock < l.cantidad);
    return `<h4>${NOMBRES[S.tipo]} por ${A.pesos(total())}</h4>
      <ul class="lista">${S.lineas.map((l) => `<li>${esc(l.cantidad)} × ${esc(l.nombre)} <span class="sku">${esc(l.sku)}</span> · ${A.pesos(l.precio)} c/u</li>`).join('')}</ul>
      <p>${rut ? `Cliente: <b>${esc(nombre)}</b> · ${esc(rut)}` : 'Sin datos de cliente.'}${pagos ? `<br>Pago: ${pagos}` : ''}</p>
      <div class="avisos">${conSii() ? 'Queda declarada en el SII y rebaja el stock. Para anularla hace falta una nota de crédito.' : 'La cotización no se declara al SII, no rebaja stock y no cuenta como venta.'}${sinStock ? '<div>Bsale no muestra stock suficiente de algún producto.</div>' : ''}</div>
      ${S.error ? `<div class="avisos">${esc(S.error)}</div>` : ''}
      <div class="acciones">${S.duda ? '' : `<button type="button" class="btn-ghost" data-em="volver" ${S.ocupado ? 'disabled' : ''}>Volver</button>`}
        <button type="button" class="btn-primary" data-em="emitir" ${S.ocupado ? 'disabled' : ''}>${S.ocupado ? 'Emitiendo en Bsale…' : S.duda ? 'Reintentar' : 'Sí, emitir'}</button></div>`;
  }

  function resultado() {
    const r = S.listo;
    return `<h4>${NOMBRES[r.tipo]} N° ${esc(r.numero)} emitida</h4><p>Total ${A.pesos(r.total)}.</p>
      ${r.aviso ? `<div class="avisos">${esc(r.aviso)}</div>` : ''}
      <div class="acciones">${urlSegura(r.url) ? `<a class="btn-primary" href="${esc(r.url)}" target="_blank" rel="noopener">Ver e imprimir</a>` : ''}${S.hoja ? '<button type="button" class="btn-ghost" data-em="hoja">Imprimir hoja del equipo</button>' : ''}<button type="button" class="btn-ghost" data-em="cerrar">Nueva atención</button></div>`;
  }

  function pintar() {
    const activo = document.activeElement, foco = activo?.closest?.('#emision') ? activo.id : '';
    $('emisionCuerpo').innerHTML = S.paso === 'listo' ? resultado() : S.paso === 'confirmar' ? confirmacion() : formulario();
    if (foco && $(foco)) $(foco).focus();
  }

  // Mientras se escribe no se repinta todo (se perdería el cursor): solo el total, lo que falta y el botón.
  function refrescar() {
    const falta = faltaAlgo();
    if ($('emTotal')) $('emTotal').textContent = A.pesos(total());
    if ($('emFalta')) $('emFalta').textContent = falta;
    if ($('emRevisar')) $('emRevisar').disabled = !!falta || S.ocupado;
    if (S.pagos.length === 1) { const m = document.querySelector('#emision [data-pago="0"][data-k="monto"]'); if (m) m.value = total(); }
  }

  async function emitir() {
    const doc = S;
    doc.ocupado = true; doc.error = ''; pintar();
    const c = doc.cliente;
    const r = await api('emitir', {
      cuerpo: {
        clave: doc.clave, confirmar: 'EMITIR', tipo: doc.tipo, pidio: doc.pidio, equipo: doc.equipo, vendedorId: Number(doc.vendedorId) || null,
        lineas: doc.lineas.map((l) => ({ tipo: l.tipo, sku: l.sku, nombre: l.nombre, cantidad: Number(l.cantidad), precio: Number(l.precio) })),
        cliente: { ...c, rut: c.rut.trim() },
        pagos: doc.tipo === 'cotizacion' ? [] : montos().map((p) => ({ medioId: Number(p.medioId), monto: Number(p.monto) })),
      },
    });
    if (S !== doc) return;
    doc.ocupado = false;
    if (r.error) {
      // Sin una respuesta clara del servidor tampoco se sabe si alcanzó a emitirse.
      doc.error = r.sinRespuesta ? 'No sabemos si el documento alcanzó a emitirse. Toca «Reintentar»: no se duplica.' : r.error;
      doc.duda = !!(r.incierto || r.sinRespuesta);
      if (!doc.duda) doc.paso = 'formulario';
    } else { doc.listo = r; doc.paso = 'listo'; doc.duda = false; alEmitir(`${NOMBRES[r.tipo]} N° ${r.numero} emitida.`); }
    pintar();
  }

  function iniciar(callback) {
    alEmitir = callback;
    const d = $('emision');
    d.addEventListener('input', (e) => {
      const t = e.target;
      if (!S) return;
      if (t.dataset.clienteCampo) { S.cliente[t.dataset.clienteCampo] = t.value; if (t.dataset.clienteCampo === 'rut' && t.value.trim() !== S.buscadoRut) { S.existente = null; S.avisoRut = ''; } }
      else if (t.dataset.linea != null) S.lineas[t.dataset.linea][t.dataset.k] = Math.round(Number(t.value)) || 0;
      else if (t.dataset.pago != null && t.dataset.k === 'monto') S.pagos[t.dataset.pago].monto = Math.round(Number(t.value)) || 0;
      else if (t.dataset.pago != null) S.pagos[t.dataset.pago].medioId = t.value;
      else if (t.id === 'em-vendedor') S.vendedorId = t.value;
      refrescar();
    });
    d.addEventListener('change', (e) => { if (S && e.target.dataset.clienteCampo === 'rut') buscarRut(); });
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-em-cerrar]')) { if (!S?.ocupado) d.close(); return; }
      const b = e.target.closest('[data-em]');
      if (!b || !S) return;
      const accion = b.dataset.em;
      if (accion === 'tipo') { S.tipo = b.dataset.v; S.error = ''; pintar(); }
      else if (accion === 'rut') { S.buscadoRut = ''; buscarRut(); }
      else if (accion === 'dividir') { S.pagos = montos().concat({ medioId: '', monto: 0 }); pintar(); }
      else if (accion === 'quitar-pago') { S.pagos.splice(Number(b.dataset.n), 1); pintar(); }
      else if (accion === 'recargar') { cargarDatos(); pintar(); }
      else if (accion === 'revisar') { if (!faltaAlgo()) { S.paso = 'confirmar'; S.error = ''; pintar(); } }
      else if (accion === 'volver') { S.paso = 'formulario'; pintar(); }
      else if (accion === 'emitir') { if (!S.ocupado) emitir(); }
      else if (accion === 'hoja') window.HOJA.imprimir(S.hoja.equipo, S.hoja.lista, 'Lo llevas');
      else if (accion === 'cerrar') d.close();
    });
    d.addEventListener('cancel', (e) => { if (S?.ocupado) e.preventDefault(); });
  }

  // Panel «Emisión de documentos» de la pestaña Configurar.
  async function interruptor(caja, activo) {
    if (!caja) return;
    if (activo === undefined) {
      const r = await api('emision-config');
      if (r.error) { caja.textContent = r.error; return; }
      activo = r.activo;
    }
    caja.innerHTML = `<p><b>Boletas y facturas desde esta página: ${activo ? 'encendida' : 'apagada'}.</b></p>
      <div class="nota-ficha">Encendida, «Emitir» crea el documento real en Bsale: se declara al SII y rebaja stock. La cotización funciona siempre.</div>
      <button type="button" class="${activo ? 'btn-ghost' : 'btn-primary'}">${activo ? 'Apagar' : 'Encender'}</button> <span class="nota-ficha" role="status"></span>`;
    caja.querySelector('button').addEventListener('click', async () => {
      if (!activo && !confirm('¿Encender la emisión de boletas y facturas? Desde ese momento los documentos emitidos aquí son reales.')) return;
      const r = await api('emision-config', { cuerpo: { activo: !activo } });
      if (r.error) { caja.querySelector('[role="status"]').textContent = r.error; return; }
      if (S) S = null;
      interruptor(caja, r.activo);
    });
  }

  window.EMISION_UI = { iniciar, abrir, interruptor, reiniciar: () => { if (S && !S.duda && !$('emision').open) S = null; } };
})();
