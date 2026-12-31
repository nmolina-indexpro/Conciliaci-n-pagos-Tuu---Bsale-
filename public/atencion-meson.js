// /public/atencion-meson.js
// Pantalla "Atención en mesón": busca el equipo del cliente (?recurso=atencion-meson), muestra lo compatible y las sugerencias (atencion-calculo.js).
// Dos caminos para llegar al repuesto: por el modelo del equipo (esta página) o por sus características (atencion-catalogo.js, window.CATALOGO_UI).
// La boleta, factura o cotización se emite en atencion-emision.js (window.EMISION_UI) y las metas están en atencion-metas.js (window.METAS_UI).
(function () {
  const A = window.ATENCION;
  const M = window.METAS_UI;
  const C = window.CATALOGO_UI;
  const D = window.EMISION_UI;
  const H = window.HOJA;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https:\/\//i.test(String(u || '')) ? u : null);
  const VINO = [['cargador', 'Cargador'], ['bateria', 'Batería'], ['pantalla', 'Pantalla'], ['servicio', 'Mantención']];
  const E = { camino: 'modelo', modelo: null, datos: null, vino: '', umbral: 6, lista: [], cliente: false, pedido: 0, estimando: false };
  try { const u = Number(localStorage.getItem('atencionUmbral')); if (u >= 3 && u <= 6) E.umbral = u; } catch { /* almacenamiento bloqueado */ }

  function estado(texto, error) { $('estado').textContent = texto || ''; $('estado').className = error ? 'err' : ''; }

  async function api(accion, { query = '', cuerpo } = {}) {
    const res = await fetch(`/api/negocio?recurso=atencion-meson&accion=${accion}${query}`, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) } : undefined);
    const j = await res.json().catch(() => ({ error: 'El servidor no respondió como se esperaba.' }));
    if (!res.ok && !j.error) j.error = 'Error ' + res.status;
    return j;
  }

  async function buscar(texto) {
    const q = String(texto || '').trim();
    if (!q) return;
    const n = ++E.pedido;
    $('modelo').value = q;
    estado('Buscando lo compatible con ese equipo…');
    $('modelos').innerHTML = ''; $('resultado').innerHTML = '';
    let r;
    try { r = await api('buscar', { query: '&q=' + encodeURIComponent(q) }); } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
    if (n !== E.pedido) return; // ya se buscó otra cosa
    if (r.error) { E.datos = null; estado(r.error, true); return; }
    // Cambiar de equipo vacía la atención; lo agregado por características antes de buscar el modelo se conserva.
    if (r.modelo && E.modelo && E.modelo !== r.modelo) { E.lista = []; E.cliente = false; }
    if (r.modelo) E.modelo = r.modelo;
    E.datos = r; E.estimando = false;
    if (!r.modelo && r.modelos.length) estado('Hay varios modelos parecidos. ¿Cuál es exactamente? Confírmalo en la etiqueta del equipo.');
    else if (!r.modelo) { estado('No hay fichas para ese modelo en la tienda. Prueba con menos palabras o revisa el número de parte.', true); $('modelos').innerHTML = `<button type="button" class="chip" data-nuevo-modelo="${esc(q)}">Enlazar este modelo</button>`; }
    else estado(r.incompleta ? 'La búsqueda es muy amplia: puede faltar información. Escribe el modelo más completo.' : '');
    pintar();
    if (r.modelo && !r.anio) estimarAnio(r.modelo, n);
  }

  async function estimarAnio(modelo, n) {
    E.estimando = true; pintar();
    let r = null;
    try { r = await api('anio', { cuerpo: { modelo } }); } catch { r = null; }
    if (n !== E.pedido || !E.datos) return;
    E.estimando = false;
    if (r && !r.error) E.datos.anio = r;
    pintar();
  }

  async function guardarAnio() {
    const anio = Number($('anioEquipo').value);
    if (!Number.isInteger(anio) || anio < 2005 || anio > new Date().getFullYear()) { estado('Escribe un año válido (desde 2005).', true); return; }
    const modelo = E.datos.modelo;
    const r = await api('anio-guardar', { cuerpo: { modelo, anio } });
    if (r.error) { estado(r.error, true); return; }
    if (E.datos?.modelo === modelo) { E.datos.anio = r; E.estimando = false; estado('Año guardado.'); pintar(); }
  }

  const edad = () => (E.datos?.anio?.anio ? Math.max(0, new Date().getFullYear() - E.datos.anio.anio) : null);

  function badge(i) {
    if (i.stock == null) return '<span class="badge nd">Stock sin dato</span>';
    const fuente = i.fuenteStock === 'tienda' ? ' según la tienda web' : '';
    return i.stock > 0 ? `<span class="badge si">${i.stock} en stock${fuente}</span>` : `<span class="badge no">Sin stock${fuente}</span>`;
  }
  const boton = (id, nombre, precio, deshabilitado) => {
    const puesto = E.lista.some((x) => x.id === id);
    return `<button type="button" data-agregar="${esc(id)}" data-nombre="${esc(nombre)}" data-precio="${Number(precio) || 0}" aria-pressed="${puesto}" ${deshabilitado && !puesto ? 'disabled' : ''}>${puesto ? 'Agregado' : 'Agregar'}</button>`;
  };

  function tarjetaRepuesto(cat) {
    const items = E.datos.ficha[cat];
    const filas = items.map((i) => `<div class="item">
        <div><b>${esc(cat === 'pantalla' ? 'Compatible' : A.NOMBRE_CALIDAD[i.calidad])}</b>
          <div class="det">${esc(i.repuesto)}</div>
          <div class="det"><span class="sku">${esc(i.sku)}</span>${urlSegura(i.url) ? ` · <a href="${esc(i.url)}" target="_blank" rel="noopener">ver ficha</a>` : ''}${i.precioFicha ? ` · la ficha web dice ${A.pesos(i.precioFicha)}` : ''}</div>
          ${badge(i)}
        </div>
        <div class="der"><span class="precio">${i.precio ? A.pesos(i.precio) : 'Sin precio'}</span>${boton(`${cat}|${i.sku}`, cat === 'pantalla' ? 'Pantalla' : `${A.NOMBRE_CATEGORIA[cat]} ${A.NOMBRE_CALIDAD[i.calidad]}`, i.precio, i.stock === 0 || !i.precio)}</div>
      </div>`).join('');
    const nada = `<div class="vacio">Sin ${A.NOMBRE_CATEGORIA[cat].toLowerCase()} publicad${cat === 'cargador' ? 'o' : 'a'} para este modelo. Confirma con el número de parte.</div>`;
    return `<div class="panel cat ${E.vino === cat ? 'pedida' : ''}"><h3><span>${A.NOMBRE_CATEGORIA[cat]}</span>${E.vino === cat ? '<span class="tag">Lo que pide</span>' : ''}</h3>${filas || nada}</div>`;
  }

  function tarjetaServicios() {
    const marca = A.marcaDe(E.datos.modelo);
    const filas = E.datos.servicios.map((s) => `<div class="item"><div><b>${esc(s.nombre)}</b><div class="det"><span class="sku">${esc(s.sku)}</span></div></div>
        <div class="der"><span class="precio">${A.pesos(s.precio)}</span>${boton('servicio|' + s.sku, s.nombre, s.precio)}</div></div>`).join('');
    return `<div class="panel cat ${E.vino === 'servicio' ? 'pedida' : ''}"><h3><span>Mantención ${esc(marca || 'del equipo')}</span>${E.vino === 'servicio' ? '<span class="tag">Lo que pide</span>' : ''}</h3>${filas || '<div class="vacio">No se pudieron leer los precios de servicios.</div>'}</div>`;
  }

  function cabecera() {
    const d = E.datos, anio = d.anio?.anio || '';
    const origen = E.estimando ? 'estimando el año…' : d.anio?.origen === 'manual' ? 'confirmado' : anio ? 'estimado por IA, confírmalo' : 'sin dato';
    const interno = E.cliente ? '' : `<div class="anio"><label for="anioEquipo">Año del equipo</label><input type="number" id="anioEquipo" min="2005" max="${new Date().getFullYear()}" value="${anio}"><button type="button" class="btn-ghost" data-anio="1">Guardar</button><span>${origen}${edad() != null ? ` · ${edad()} años` : ''}</span></div>`;
    return `<div class="equipo"><div><h2>${esc(d.modelo)}</h2>${interno}</div><button type="button" class="btn-ghost" data-cliente="1">${E.cliente ? 'Volver a la vista vendedor' : 'Vista cliente'}</button></div>`;
  }

  function vistaCliente() {
    const d = E.datos;
    const tarjeta = (titulo, precio, texto) => `<div class="tarjeta"><h3>${titulo}</h3><span class="precio">${precio}</span><p>${esc(texto)}</p></div>`;
    const tarjetas = A.CATEGORIAS.map((c) => {
      const hay = A.conStock(d.ficha[c]).filter((i) => i.precio);
      return hay.length ? tarjeta(A.NOMBRE_CATEGORIA[c], (hay.length > 1 ? 'desde ' : '') + A.precioDesde(hay), A.POR_QUE[c]) : '';
    });
    const limpieza = d.servicios.find((s) => s.clave === 'limpieza');
    if (limpieza) tarjetas.push(tarjeta('Mantención', A.pesos(limpieza.precio), A.POR_QUE.mantencion));
    return `<div class="cliente"><h2>Para tu ${esc(d.modelo)}</h2><p>Trabajamos los repuestos de tu equipo y también su mantención.</p><div class="tarjetas">${tarjetas.join('')}</div></div>`;
  }

  function pintar() {
    $('vino').innerHTML = VINO.map(([k, v]) => `<button type="button" class="chip" data-vino="${k}" aria-pressed="${E.vino === k}">${v}</button>`).join('');
    const d = E.datos;
    $('panelBusqueda').hidden = E.cliente;
    $('tabs').hidden = E.cliente; // las metas no van en la pantalla que ve el cliente
    document.querySelector('.sub').hidden = E.cliente; // habla del cliente en tercera persona: no va en la vista que ve él
    const porCaracteristicas = E.camino === 'caracteristicas';
    document.querySelectorAll('[data-camino]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.camino === E.camino)));
    $('porModelo').hidden = porCaracteristicas;
    $('campoUmbral').hidden = porCaracteristicas;
    $('porCaracteristicas').hidden = !porCaracteristicas;
    $('estado').hidden = E.cliente || porCaracteristicas;
    $('modelos').hidden = E.cliente || porCaracteristicas;
    if (porCaracteristicas) { $('tiposCatalogo').innerHTML = C.chipsTipo(); $('resultado').innerHTML = C.html(E.lista, M.cajaLista(E)); return; }
    if (d && !d.modelo && !d.modelos.length) { $('resultado').innerHTML = E.lista.length ? M.cajaLista(E) : ''; return; } // queda el botón «Enlazar este modelo»
    $('modelos').innerHTML = d && d.modelos.length > 1 ? d.modelos.map((m) => `<button type="button" class="chip" data-modelo="${esc(m)}" aria-pressed="${m === d.modelo}">${esc(m)}</button>`).join('') : '';
    if (!d || !d.modelo || !d.ficha) { $('resultado').innerHTML = E.lista.length ? M.cajaLista(E) : ''; return; }
    if (E.cliente) { $('resultado').innerHTML = cabecera() + vistaCliente(); return; }
    const tips = E.estimando ? [] : A.sugerencias({ modelo: d.modelo, edad: edad(), umbral: E.umbral, vino: E.vino, ficha: d.ficha, servicios: d.servicios });
    const escribiendo = document.activeElement?.id === 'anioEquipo' ? document.activeElement.value : null;
    $('resultado').innerHTML = cabecera()
      + (d.avisos.length ? `<div class="avisos">${d.avisos.map((a) => `<div>${esc(a)}</div>`).join('')}</div>` : '')
      + `<div class="tips">${tips.map((t) => `<div class="tip ${t.nota ? 'nota' : ''}"><h3>${esc(t.titulo)}</h3><div class="frase">${t.nota ? esc(t.frase) : '«' + esc(t.frase) + '»'}</div>${t.porque ? `<div class="porque">${esc(t.porque)}</div>` : ''}</div>`).join('')}</div>`
      + `<div class="cuerpo"><div class="cats">${A.CATEGORIAS.filter((c) => !(c === 'pantalla' && A.reglasCatalogo(d.modelo).sinPantalla)).map(tarjetaRepuesto).join('')}${tarjetaServicios()}</div>${M.cajaLista(E)}</div>`;
    if (escribiendo != null) { const campo = $('anioEquipo'); if (campo) { campo.value = escribiendo; campo.focus(); } }
  }

  $('formBuscar').addEventListener('submit', (e) => { e.preventDefault(); buscar($('modelo').value); });
  $('umbral').value = String(E.umbral);
  $('umbral').addEventListener('change', (e) => {
    E.umbral = Number(e.target.value);
    try { localStorage.setItem('atencionUmbral', String(E.umbral)); } catch { /* almacenamiento bloqueado */ }
    pintar();
  });
  $('vino').addEventListener('click', (e) => { const b = e.target.closest('[data-vino]'); if (b) { E.vino = E.vino === b.dataset.vino ? '' : b.dataset.vino; pintar(); } });
  $('modelos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-modelo], [data-nuevo-modelo]');
    if (b?.dataset.nuevoModelo) M.prepararModelo(b.dataset.nuevoModelo); else if (b) buscar(b.dataset.modelo);
  });
  $('resultado').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (E.camino === 'caracteristicas' && C.clic(b)) return;
    if (b.dataset.emitir) D.abrir({ lista: E.lista, pidio: E.vino, equipo: E.datos?.modelo, hoja: E.datos?.ficha ? { equipo: E.datos, lista: E.lista.slice() } : null });
    else if (b.dataset.hoja) H.abrir(E.datos, () => E.lista);
    else if (b.dataset.cliente) { E.cliente = !E.cliente; pintar(); }
    else if (b.dataset.anio) guardarAnio().catch(() => estado('No se pudo guardar el año.', true));
    else if (b.dataset.agregar) alternar(b.dataset.agregar, b.dataset.nombre, Number(b.dataset.precio));
    else if (b.dataset.venta || b.dataset.nocompro) cerrar(!!b.dataset.nocompro);
    else if (b.dataset.nueva) nueva('');
  });

  // Agrega o quita un producto de «Esta atención» (desde las tarjetas o desde la hoja del equipo).
  function alternar(id, nombre, precio) {
    E.lista = E.lista.some((x) => x.id === id) ? E.lista.filter((x) => x.id !== id) : E.lista.concat([{ id, nombre, precio }]);
    pintar();
  }

  function nueva(mensaje) {
    E.pedido++; E.datos = null; E.modelo = null; E.lista = []; E.vino = ''; E.cliente = false;
    M.limpiarDocumento(); C.reiniciar(); D.reiniciar();
    $('modelo').value = ''; estado(mensaje); pintar();
    if (E.camino === 'modelo') $('modelo').focus();
  }
  async function cerrar(sinCompra) {
    estado(sinCompra ? 'Registrando…' : 'Registrando y revisando en Bsale…');
    const r = await M.registrar(E, sinCompra);
    if (r.error) estado(r.error, true); else nueva(r.mensaje);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function cargarSesionUsuario() {
    try {
      const res = await fetch('/api/auth-session');
      if (!res.ok) return;
      const u = await res.json();
      $('userBox').innerHTML = `<span>Hola, <b>${esc(u.nombre || u.email || '')}</b></span>`;
      aplicarRestriccionesUsuario(u.rol);
      aplicarRestriccionPaginas(u.paginas);
      if (u.rol === 'admin' && $('navUsuarios')) $('navUsuarios').style.display = '';
    } catch { /* sin sesión el middleware ya redirige */ }
  }
  window.cerrarSesion = async function () {
    await fetch('/api/auth-session', { method: 'DELETE' });
    location.href = '/login.html';
  };

  $('camino').addEventListener('click', (e) => {
    const b = e.target.closest('[data-camino]');
    if (!b) return;
    E.camino = b.dataset.camino; E.cliente = false;
    if (E.camino === 'caracteristicas') C.abrir();
    pintar();
  });
  C.iniciar(pintar);
  H.iniciar(alternar);
  D.iniciar((mensaje) => { nueva(mensaje); M.refrescar(); });
  pintar();
  M.iniciar(pintar);
  cargarSesionUsuario();
  $('modelo').focus();
})();
