// /public/atencion-emision.js
// Boleta, factura o cotización de Bsale desde la atención (ventana #emision). El servidor está en lib/atencion-emision.js. Lo usan atencion-meson.js y
// atencion-metas.js (interruptor de Configurar) a través de window.EMISION_UI.
// El cliente se busca como en Bsale (nombre, RUT o correo) o se crea aquí; lo que se escribe se le muestra en su pantalla para que lo revise.
(function () {
  const A = window.ATENCION;
  const B = window.BUSCADOR;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);
  const NOMBRES = { boleta: 'Boleta', factura: 'Factura', cotizacion: 'Cotización' };
  const clienteVacio = () => ({ rut: '', nombre: '', apellido: '', razonSocial: '', giro: '', direccion: '', comuna: '', ciudad: '', email: '', telefono: '' });
  const soloRut = (t) => String(t || '').replace(/[^0-9kK]/g, '').toUpperCase();
  // RUT escrito entero y con su dígito verificador correcto.
  function rutCompleto(texto) {
    const r = soloRut(texto);
    if (!/^\d{6,8}[0-9K]$/.test(r) || /[^0-9kK.\s-]/.test(texto)) return false;
    let suma = 0, factor = 2;
    for (let i = r.length - 2; i >= 0; i--) { suma += Number(r[i]) * factor; factor = factor === 7 ? 2 : factor + 1; }
    const dv = 11 - (suma % 11);
    return r.slice(-1) === (dv === 11 ? '0' : dv === 10 ? 'K' : String(dv));
  }

  let S = null;            // documento en preparación
  let alEmitir = () => {}; // atencion-meson.js: limpiar la atención
  let alCliente = () => {}; // atencion-meson.js: lo que el cliente revisa en su pantalla
  let relojCliente = 0;
  let alQuitar = () => {}; // atencion-meson.js: sacarlo también de «Esta atención»
  const BASURA = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg>';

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

  // pedido = { lista: [{id, nombre, precio, imagen}], pidio, equipo }
  async function abrir(pedido) {
    const firma = JSON.stringify([pedido.lista.map((x) => x.id), pedido.pidio]);
    // Si quedó un documento en duda se retoma ese: reintentarlo no lo duplica.
    if (!S || (!S.duda && S.firma !== firma) || S.listo) {
      S = {
        firma, clave: clave(), tipo: 'boleta', paso: 'formulario', pidio: pedido.pidio, equipo: pedido.equipo || '', cliente: clienteVacio(), existente: null, buscadoRut: '', elegidoId: null, varios: null, edicion: null, cambiados: null, avisoEdicion: '', errorEdicion: '', guardando: false,
        persona: '', nuevo: false, sinDatos: false, busca: '', avisoRut: '', verDireccion: false,
        lineas: pedido.lista.map((x) => { const [tipo, sku] = x.id.split('|'); return { tipo, sku, nombre: x.nombre, imagen: urlSegura(x.imagen), precio: x.precio, cantidad: 1, precioCarro: x.precio, precioLista: null, stock: null, enBsale: null }; }),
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

  // Empresa: siempre en factura; en boleta lo que se marque y, si no se marca nada, según el RUT.
  const esEmpresa = () => S.tipo === 'factura' || (S.persona ? S.persona === 'empresa' : rutCompleto(S.cliente.rut) && Number(soloRut(S.cliente.rut).slice(0, -1)) >= 50000000);
  const sinCliente = () => S.sinDatos && S.tipo !== 'factura';
  function datosCliente() {
    const c = S.cliente;
    if (sinCliente()) return { rut: '' };
    if (S.existente) return { rut: c.rut.trim(), ...(S.elegidoId ? { id: S.elegidoId } : {}) };
    const empresa = esEmpresa();
    return { ...c, rut: c.rut.trim(), empresa, ...(empresa ? { nombre: '', apellido: '' } : { razonSocial: '', giro: '' }) };
  }

  // Lo que se le muestra al cliente para que revise; se agrupa lo tecleado para no repintar su pantalla en cada letra.
  function avisarCliente() {
    clearTimeout(relojCliente);
    relojCliente = setTimeout(() => {
      const d = $('emision').open && S && S.paso !== 'listo' ? datosCliente() : null;
      if (!d?.rut) { alCliente(null); return; }
      if (!S.existente) { alCliente({ documento: NOMBRES[S.tipo], guardado: false, datos: d }); return; }
      // Mientras se corrige, el cliente ve lo nuevo para revisarlo.
      const ed = S.edicion, datos = { ...S.existente, ...(ed || {}), rut: d.rut };
      const cambios = ed ? editados() : S.cambiados || [];
      if (ed && cambios.some((k) => ['nombres', 'apellidos', 'razonSocial'].includes(k))) datos.nombre = datos.razonSocial || `${datos.nombres || ''} ${datos.apellidos || ''}`.trim();
      alCliente({ documento: NOMBRES[S.tipo], guardado: true, datos, cambios });
    }, 300);
  }

  // ---- Corregir los datos de un cliente que ya está en Bsale ----
  const editados = () => Object.keys(S.edicion || {}).filter((k) => S.edicion[k].trim() !== (S.existente?.[k] || ''));
  const olvidarEdicion = () => { S.edicion = null; S.cambiados = null; S.avisoEdicion = ''; S.errorEdicion = ''; };
  function empezarEdicion() {
    const e = S.existente;
    S.edicion = Object.fromEntries(['nombres', 'apellidos', 'razonSocial', 'giro', 'direccion', 'comuna', 'ciudad', 'email', 'telefono'].map((k) => [k, e[k] || '']));
    // De una empresa no se tocan los nombres; de una persona, la razón social solo hace falta para facturar.
    if (e.razonSocial) { delete S.edicion.nombres; delete S.edicion.apellidos; }
    else if (S.tipo !== 'factura') delete S.edicion.razonSocial;
    S.errorEdicion = ''; S.avisoEdicion = '';
  }
  async function guardarCliente() {
    const doc = S;
    if (doc.guardando || !doc.edicion) return;
    doc.guardando = true; doc.errorEdicion = ''; pintar();
    const r = await api('emision-cliente-editar', { cuerpo: { rut: doc.cliente.rut.trim(), id: doc.elegidoId, datos: doc.edicion } });
    if (S !== doc) return;
    doc.guardando = false;
    if (r.error) doc.errorEdicion = r.error;
    else { doc.existente = r.cliente; doc.edicion = null; doc.cambiados = r.cambios; doc.avisoEdicion = r.aviso || ''; doc.error = ''; }
    pintar();
  }
  function formularioEdicion() {
    const ed = S.edicion;
    const campos = [['razonSocial', 'Razón social'], ['nombres', 'Nombres', 'maxlength="60"'], ['apellidos', 'Apellidos', 'maxlength="60"'], ['giro', 'Giro'], ['direccion', 'Dirección', 'maxlength="150"'],
      ['comuna', 'Comuna', 'maxlength="60" list="emComunas" autocomplete="off"'], ['ciudad', 'Ciudad', 'maxlength="60"'], ['email', 'Correo', 'type="email" maxlength="120"'], ['telefono', 'Teléfono', 'type="tel" maxlength="30"']];
    return `<div class="em-bloque"><div class="em-cliente-cab"><span class="lbl">Editar cliente · ${esc(S.cliente.rut)}</span></div>
      <div class="campos">${campos.filter(([k]) => k in ed).map(([k, etiqueta, extra]) => `<div><label class="lbl" for="em-ed-${k}">${etiqueta}</label><input id="em-ed-${k}" data-edicion="${k}" value="${esc(ed[k])}" ${extra || 'maxlength="120"'}></div>`).join('')}</div>
      <datalist id="emComunas">${(S.datos?.comunas || []).map(([c]) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="nota-ficha">Al guardar cambia la ficha del cliente en Bsale.</div>
      ${S.errorEdicion ? `<div class="avisos">${esc(S.errorEdicion)}</div>` : ''}
      <div class="em-edicion"><button type="button" class="btn-primary" data-em="guardar-cliente" ${S.guardando ? 'disabled' : ''}>${S.guardando ? 'Guardando…' : 'Guardar en Bsale'}</button>
        <button type="button" class="btn-ghost" data-em="cancelar-edicion" ${S.guardando ? 'disabled' : ''}>Cancelar</button></div></div>`;
  }

  function avisoRut(texto) { S.avisoRut = texto; if ($('emAvisoRut')) $('emAvisoRut').textContent = texto; }

  async function buscarRut() {
    const rut = S.cliente.rut.trim();
    if (!rutCompleto(rut) || rut === S.buscadoRut) return;
    const doc = S;
    doc.buscadoRut = rut; doc.existente = null; doc.varios = null; doc.error = ''; avisoRut('Buscando en Bsale…');
    const r = await api('emision-cliente', { query: '&rut=' + encodeURIComponent(rut) + (doc.elegidoId ? '&id=' + doc.elegidoId : '') });
    if (S !== doc || doc.cliente.rut.trim() !== rut) return;
    if (r.error) { doc.error = r.error; doc.buscadoRut = ''; avisoRut(''); pintar(); return; }
    doc.cliente.rut = r.rut; doc.buscadoRut = r.rut; doc.busca = '';
    if (r.existe) { doc.existente = r.cliente; doc.elegidoId = r.id; doc.nuevo = false; doc.avisoRut = ''; pintar(); return; }
    // RUT compartido por varios clientes: no se adivina cuál es.
    if (r.varios) {
      doc.varios = r.varios; doc.nuevo = false;
      doc.avisoRut = r.varios.length ? 'Varios clientes usan este RUT: elige cuál es.' : 'Es un RUT genérico: busca al cliente por nombre o correo.';
      pintar(); return;
    }
    const estaba = doc.nuevo;
    doc.nuevo = true; doc.avisoRut = 'No está en Bsale: completa sus datos.';
    // Si el formulario ya está a la vista no se repinta entero, para no sacarlo del campo donde está escribiendo.
    if (!estaba || doc.pintadoEmpresa !== esEmpresa()) { pintar(); if (!estaba) $(esEmpresa() ? 'em-razonSocial' : 'em-nombre')?.focus(); }
    else { avisoRut(doc.avisoRut); if ($('em-rut')) $('em-rut').value = r.rut; refrescar(); }
  }

  async function sugerirClientes(texto) {
    const r = await api('clientes', { query: '&q=' + encodeURIComponent(texto.trim()) });
    return (r.clientes || []).map((c) => ({ valor: c, titulo: c.nombre || c.rut, nota: [c.rut, c.email].filter(Boolean).join(' · ') }));
  }
  function elegirCliente(c) {
    Object.assign(S.cliente, clienteVacio(), { rut: c.rut });
    olvidarEdicion();
    S.busca = ''; S.buscadoRut = ''; S.persona = ''; S.elegidoId = c.id || null; S.varios = null;
    if (rutCompleto(c.rut)) buscarRut();
    else { S.nuevo = true; S.avisoRut = 'El RUT guardado no es válido: corrígelo.'; pintar(); }
  }
  // Un RUT entero que no salió en la lista se consulta directo en Bsale.
  function buscarEscrito() {
    const texto = (S?.busca || '').trim();
    if (!rutCompleto(texto)) return false;
    elegirCliente({ rut: texto });
    return true;
  }

  function faltaCliente() {
    const c = S.cliente, factura = S.tipo === 'factura';
    if (sinCliente()) return '';
    if (S.existente) return S.edicion ? 'Guarda o cancela los cambios del cliente.' : '';
    if (S.varios) return S.varios.length ? 'Elige cuál de los clientes es.' : `Con ese RUT genérico no se puede: busca al cliente por nombre o correo${factura ? '' : ', o marca que no entrega sus datos'}.`;
    if (!c.rut.trim()) return factura ? 'Busca o crea la empresa por su RUT.' : 'Busca o crea al cliente, o marca que no entrega sus datos.';
    if (!rutCompleto(c.rut)) return 'Revisa el RUT.';
    if (factura) { if (![c.razonSocial, c.giro, c.direccion, c.comuna, c.ciudad].every((x) => x.trim())) return 'Completa los datos de la factura.'; }
    else if (esEmpresa()) { if (c.razonSocial.trim().length < 2) return 'Escribe la razón social.'; }
    else if (c.nombre.trim().length < 2 || c.apellido.trim().length < 2) return 'Escribe nombres y apellidos.';
    return c.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()) ? 'Revisa el correo.' : '';
  }

  function faltaAlgo() {
    if (!S.datos) return 'Cargando los datos de Bsale…';
    if (!S.lineas.length) return 'No quedan productos en el documento.';
    if (S.lineas.some((l) => l.enBsale === false)) return `Hay un código que no existe en Bsale: emite este documento allá.`;
    if (S.lineas.some((l) => !(l.precio >= 1) || !(l.cantidad >= 1))) return 'Revisa precios y cantidades.';
    const cliente = faltaCliente();
    if (cliente) return cliente;
    if (conSii()) {
      const p = montos();
      if (p.some((x) => !x.medioId)) return 'Elige cómo paga.';
      const suma = p.reduce((a, x) => a + (Number(x.monto) || 0), 0);
      if (suma !== total()) return `Los pagos suman ${A.pesos(suma)} y el total es ${A.pesos(total())}.`;
      if (!S.datos.activo) return 'La emisión de boletas y facturas está apagada: enciéndela en «Configurar», o emítela en Bsale y regístrala con su número.';
    }
    return '';
  }

  const campo = (k, etiqueta, extra = 'maxlength="120"') => `<div><label class="lbl" for="em-${k}">${etiqueta}</label><input id="em-${k}" data-cliente-campo="${k}" value="${esc(S.cliente[k])}" ${extra}></div>`;

  function bloqueCliente() {
    const factura = S.tipo === 'factura';
    const cabeza = `<div class="em-cliente-cab"><span class="lbl">${factura ? 'Cliente (obligatorio)' : 'Cliente'}</span>${factura ? '' : `<label class="em-sin"><input type="checkbox" id="em-sin" ${S.sinDatos ? 'checked' : ''}> No entrega sus datos</label>`}</div>`;
    if (sinCliente()) return `<div class="em-bloque">${cabeza}<div class="nota-ficha">Sale sin datos del cliente.</div></div>`;
    const e = S.existente;
    if (e && S.edicion) return formularioEdicion();
    if (e) {
      const faltan = factura ? [['razonSocial', 'razón social'], ['giro', 'giro'], ['direccion', 'dirección'], ['comuna', 'comuna'], ['ciudad', 'ciudad']].filter(([k]) => !e[k]).map(([, n]) => n) : [];
      return `<div class="em-bloque">${cabeza}<div class="ficha-cliente"><b>${esc(e.nombre)}</b> · ${esc(S.cliente.rut)}
        <div class="det">${[e.giro, e.direccion, e.comuna, e.ciudad, e.email, e.telefono].filter(Boolean).map(esc).join(' · ')}</div><div class="det">${S.cambiados?.length ? 'Datos actualizados en Bsale.' : 'Se usan los datos guardados en Bsale.'}</div>
        ${S.avisoEdicion ? `<div class="det falta">${esc(S.avisoEdicion)}</div>` : ''}
        ${faltan.length ? `<div class="det falta">Le falta: ${faltan.join(', ')}. Complétalo con «Editar datos».</div>` : ''}</div>
        <div class="em-edicion"><button type="button" class="btn-link" data-em="editar-cliente">Editar datos</button><button type="button" class="btn-link" data-em="otro-cliente">Cambiar de cliente</button></div></div>`;
    }
    const buscador = `<div class="con-sug"><input type="search" id="emBusca" value="${esc(S.busca)}" maxlength="60" autocomplete="off" placeholder="Cliente: nombre, RUT o correo" aria-label="Buscar cliente por nombre, RUT o correo"></div>
      <div class="nota-ficha" id="emAvisoRut" role="status">${esc(S.avisoRut)}</div>`;
    const varios = S.varios?.length ? `<div class="em-varios">${S.varios.map((v, n) => `<button type="button" data-em="vario" data-n="${n}"><b>${esc(v.nombre)}</b>${v.email ? ` <span class="det">${esc(v.email)}</span>` : ''}</button>`).join('')}</div>` : '';
    if (!S.nuevo) return `<div class="em-bloque">${cabeza}${buscador}${varios}<button type="button" class="btn-ghost" data-em="nuevo">Cliente nuevo</button></div>`;
    const empresa = (S.pintadoEmpresa = esEmpresa());
    const personas = factura ? '' : `<div class="chips">${[['persona', 'Persona'], ['empresa', 'Empresa']].map(([k, v]) => `<button type="button" class="chip" data-em="persona" data-v="${k}" aria-pressed="${empresa === (k === 'empresa')}">${v}</button>`).join('')}</div>`;
    const obligado = factura ? ' *' : '';
    const principales = campo('rut', 'RUT *', 'maxlength="14" placeholder="12.345.678-9" autocomplete="off"')
      + (empresa ? campo('razonSocial', 'Razón social *') + campo('giro', 'Giro' + obligado) : campo('nombre', 'Nombres *', 'maxlength="60"') + campo('apellido', 'Apellidos *', 'maxlength="60"'))
      + campo('email', 'Correo', 'type="email" maxlength="120"') + campo('telefono', 'Teléfono', 'type="tel" maxlength="20"');
    const direccion = campo('direccion', 'Dirección' + obligado, 'maxlength="150"') + campo('comuna', 'Comuna' + obligado, 'maxlength="60" list="emComunas" autocomplete="off"') + campo('ciudad', 'Ciudad' + obligado, 'maxlength="60"');
    return `<div class="em-bloque">${cabeza}${buscador}${personas}<div class="campos">${principales}${factura ? direccion : ''}</div>
      ${factura ? '' : `<details class="manual" ${S.verDireccion || S.cliente.direccion ? 'open' : ''}><summary data-em="direccion">Agregar dirección</summary><div class="campos">${direccion}</div></details>`}
      <datalist id="emComunas">${(S.datos?.comunas || []).map(([c]) => `<option value="${esc(c)}">`).join('')}</datalist></div>`;
  }

  const foto = (u) => (u ? `<img src="${esc(u)}" alt="">` : '<i class="sin-foto-mini"></i>');
  function filaLinea(l, n) {
    const notas = [
      l.enBsale === false && '<span class="badge no">No existe en Bsale</span>',
      l.enBsale && l.stock != null && `<span class="badge ${l.stock >= l.cantidad ? 'si' : 'no'}">${l.stock} en ${esc(S.sucursal || 'la sucursal')}</span>`,
      l.precioLista && l.precioLista !== l.precioCarro && `<span class="det">En la tienda web: ${A.pesos(l.precioCarro)}</span>`,
    ].filter(Boolean).join(' ');
    return `<div class="em-linea"><div class="em-prod">${foto(l.imagen)}<div><b>${esc(l.nombre)}</b> <span class="sku">${esc(l.sku)}</span><div>${notas}</div></div></div>
      <label>Cant.<input type="number" min="1" max="50" value="${esc(l.cantidad)}" data-linea="${n}" data-k="cantidad"></label>
      <label>Precio c/u<input type="number" min="1" value="${esc(l.precio)}" data-linea="${n}" data-k="precio"></label>
      <button type="button" class="em-borrar" data-em="borrar-linea" data-n="${n}" title="Eliminar producto" aria-label="Eliminar ${esc(l.nombre)}">${BASURA}</button></div>`;
  }

  function bloquePagos() {
    if (!conSii()) return '';
    const medios = S.datos?.medios || [];
    const filas = montos().map((p, n) => `<div class="doc"><select data-pago="${n}" data-k="medioId" aria-label="Medio de pago"><option value="">Elige el medio de pago</option>${medios.map((m) => `<option value="${m.id}" ${String(p.medioId) === String(m.id) ? 'selected' : ''}>${esc(m.nombre)}</option>`).join('')}</select>
      <input type="number" min="1" value="${esc(p.monto)}" data-pago="${n}" data-k="monto" aria-label="Monto" ${S.pagos.length === 1 ? 'readonly' : ''}>${S.pagos.length > 1 ? `<button type="button" class="btn-link" data-em="quitar-pago" data-n="${n}">Quitar</button>` : ''}</div>`).join('');
    return `<div class="em-bloque"><span class="lbl">Forma de pago</span>${filas}${S.pagos.length < 4 ? '<button type="button" class="btn-link" data-em="dividir">Dividir el pago</button>' : ''}${S.datos?.mediosFaltan?.length ? `<p class="det">No encontré en Bsale: ${esc(S.datos.mediosFaltan.join(', '))}.</p>` : ''}</div>`;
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
    const c = S.cliente, rut = datosCliente().rut;
    const nombre = S.existente ? S.existente.nombre : esEmpresa() ? c.razonSocial : `${c.nombre} ${c.apellido}`.trim();
    const pagos = conSii() ? montos().map((p) => `${esc(S.datos.medios.find((m) => String(m.id) === String(p.medioId))?.nombre || '')} ${A.pesos(p.monto)}`).join(' + ') : '';
    const sinStock = conSii() && S.lineas.some((l) => l.stock != null && l.stock < l.cantidad);
    return `<h4>${NOMBRES[S.tipo]} por ${A.pesos(total())}</h4>
      <ul class="lista em-resumen">${S.lineas.map((l) => `<li class="em-prod">${foto(l.imagen)}<div>${esc(l.cantidad)} × ${esc(l.nombre)} <span class="sku">${esc(l.sku)}</span> · ${A.pesos(l.precio)} c/u</div></li>`).join('')}</ul>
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
    if ($('emBusca')) B.sugeridor($('emBusca'), { opciones: sugerirClientes, elegir: elegirCliente, pausa: 250 });
    const campoFoco = foco && $(foco);
    if (campoFoco) { campoFoco.focus(); if (campoFoco.type === 'text' || campoFoco.type === 'search') campoFoco.setSelectionRange(campoFoco.value.length, campoFoco.value.length); }
    avisarCliente();
  }

  // Mientras se escribe no se repinta todo (se perdería el cursor): solo el total, lo que falta y el botón.
  function refrescar() {
    const falta = faltaAlgo();
    if ($('emTotal')) $('emTotal').textContent = A.pesos(total());
    if ($('emFalta')) $('emFalta').textContent = falta;
    if ($('emRevisar')) $('emRevisar').disabled = !!falta || S.ocupado;
    if (S.pagos.length === 1) { const m = document.querySelector('#emision [data-pago="0"][data-k="monto"]'); if (m) m.value = total(); }
    avisarCliente();
  }

  async function emitir() {
    const doc = S;
    doc.ocupado = true; doc.error = ''; pintar();
    const r = await api('emitir', {
      cuerpo: {
        clave: doc.clave, confirmar: 'EMITIR', tipo: doc.tipo, pidio: doc.pidio, equipo: doc.equipo, vendedorId: Number(doc.vendedorId) || null,
        lineas: doc.lineas.map((l) => ({ tipo: l.tipo, sku: l.sku, nombre: l.nombre, cantidad: Number(l.cantidad), precio: Number(l.precio) })),
        cliente: datosCliente(),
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

  // Quita un producto del documento. La firma se actualiza para que, al reabrir, se conserve lo ya escrito.
  function borrarLinea(n) {
    const [l] = S.lineas.splice(n, 1);
    if (!l) return;
    const id = `${l.tipo}|${l.sku}`;
    S.firma = JSON.stringify([S.lineas.map((x) => `${x.tipo}|${x.sku}`), S.pidio]);
    if (S.hoja) S.hoja.lista = S.hoja.lista.filter((x) => x.id !== id);
    S.error = '';
    alQuitar(id);
    pintar();
  }

  function iniciar(callback, verCliente, quitar) {
    alEmitir = callback;
    alQuitar = quitar || alQuitar;
    alCliente = verCliente || alCliente;
    const d = $('emision');
    d.addEventListener('close', avisarCliente);
    d.addEventListener('input', (e) => {
      const t = e.target;
      if (!S) return;
      if (t.id === 'emBusca') { S.busca = t.value; return; }
      if (t.id === 'em-sin') return;
      if (t.dataset.clienteCampo) {
        S.cliente[t.dataset.clienteCampo] = t.value;
        if (t.dataset.clienteCampo === 'rut' && t.value.trim() !== S.buscadoRut) { S.existente = null; S.elegidoId = null; S.varios = null; avisoRut(''); }
        // La comuna elegida de la lista completa la ciudad.
        const comuna = t.dataset.clienteCampo === 'comuna' && (S.datos?.comunas || []).find(([c]) => c.toLowerCase() === t.value.trim().toLowerCase());
        if (comuna) { S.cliente.ciudad = comuna[1]; if ($('em-ciudad')) $('em-ciudad').value = comuna[1]; }
      }
      else if (t.dataset.edicion) {
        if (!S.edicion) return;
        S.edicion[t.dataset.edicion] = t.value;
        const comuna = t.dataset.edicion === 'comuna' && (S.datos?.comunas || []).find(([c]) => c.toLowerCase() === t.value.trim().toLowerCase());
        if (comuna) { S.edicion.ciudad = comuna[1]; if ($('em-ed-ciudad')) $('em-ed-ciudad').value = comuna[1]; }
      }
      else if (t.dataset.linea != null) S.lineas[t.dataset.linea][t.dataset.k] = Math.round(Number(t.value)) || 0;
      else if (t.dataset.pago != null && t.dataset.k === 'monto') S.pagos[t.dataset.pago].monto = Math.round(Number(t.value)) || 0;
      else if (t.dataset.pago != null) S.pagos[t.dataset.pago].medioId = t.value;
      else if (t.id === 'em-vendedor') S.vendedorId = t.value;
      refrescar();
    });
    d.addEventListener('change', (e) => {
      if (!S) return;
      if (e.target.id === 'em-sin') { S.sinDatos = e.target.checked; S.error = ''; pintar(); }
      else if (e.target.id === 'emBusca') buscarEscrito();
      else if (e.target.dataset.clienteCampo === 'rut') buscarRut();
    });
    d.addEventListener('keydown', (e) => { if (S && e.target.id === 'emBusca' && e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); buscarEscrito(); } });
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-em-cerrar]')) { if (!S?.ocupado) d.close(); return; }
      const b = e.target.closest('[data-em]');
      if (!b || !S) return;
      const accion = b.dataset.em;
      if (accion === 'tipo') { S.tipo = b.dataset.v; S.error = ''; pintar(); }
      else if (accion === 'nuevo') {
        // Lo que ya escribió en el buscador pasa al formulario.
        const escrito = S.busca.trim(), arroba = escrito.includes('@'), numero = /^[\d.\s-]+[kK]?$/.test(escrito);
        if (escrito) { if (numero) S.cliente.rut = escrito; else if (arroba) S.cliente.email = escrito; else { const [primero, ...resto] = escrito.split(/\s+/); S.cliente.nombre = primero; S.cliente.apellido = resto.join(' '); } }
        if (S.varios) S.cliente.rut = '';
        S.nuevo = true; S.busca = ''; S.avisoRut = ''; S.buscadoRut = ''; S.elegidoId = null; S.varios = null; pintar(); $('em-rut')?.focus(); buscarRut();
      }
      else if (accion === 'vario') elegirCliente({ rut: S.cliente.rut.trim(), id: S.varios[Number(b.dataset.n)].id });
      else if (accion === 'editar-cliente') { empezarEdicion(); pintar(); $('emision').querySelector('[data-edicion]')?.focus(); }
      else if (accion === 'cancelar-edicion') { S.edicion = null; S.errorEdicion = ''; pintar(); }
      else if (accion === 'guardar-cliente') guardarCliente();
      else if (accion === 'otro-cliente') { olvidarEdicion(); S.cliente = clienteVacio(); S.existente = null; S.elegidoId = null; S.varios = null; S.buscadoRut = ''; S.nuevo = false; S.persona = ''; S.avisoRut = ''; pintar(); $('emBusca')?.focus(); }
      else if (accion === 'persona') { S.persona = b.dataset.v; pintar(); }
      else if (accion === 'direccion') S.verDireccion = !S.verDireccion;
      else if (accion === 'dividir') { S.pagos = montos().concat({ medioId: '', monto: 0 }); pintar(); }
      else if (accion === 'borrar-linea') borrarLinea(Number(b.dataset.n));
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
