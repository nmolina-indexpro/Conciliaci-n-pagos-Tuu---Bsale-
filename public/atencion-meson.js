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
  const VINO = [['cargador', 'Cargador'], ['bateria', 'Batería'], ['pantalla', 'Pantalla'], ['servicio', 'Mantención'], ['producto', 'Otro']];
  const B = window.BUSCADOR;
  const Q = window.ETIQUETA; // «Leer etiqueta» con la cámara (atencion-etiqueta.js)
  const P = window.PANTALLA; // lo que ve el cliente en el segundo monitor (atencion-pantalla.js)
  const T = window.TIENDA_UI; // la tienda web abierta desde aquí, con su burbuja «Venta» (atencion-tienda.js)
  const E = { camino: 'modelo', modelo: null, datos: null, vino: '', umbral: 6, lista: [], detalles: {}, fundasPantalla: null, cliente: false, pedido: 0, estimando: false, ofrecer: true, busqueda: [], datosCliente: null, indice: { modelos: [], servicios: [] } };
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
    Q.limpiar();
    $('modelo').value = q;
    estado('Buscando lo compatible con ese equipo…');
    $('modelos').innerHTML = '';
    if (E.camino === 'modelo') $('resultado').innerHTML = ''; // por características el catálogo queda a la vista mientras se busca
    let r;
    try { r = await api('buscar', { query: '&q=' + encodeURIComponent(q) }); } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
    if (n !== E.pedido) return; // ya se buscó otra cosa
    if (r.error) { E.datos = null; estado(r.error, true); return; }
    // Cambiar de equipo saca lo agregado por el equipo anterior; lo elegido por sus características se conserva.
    if (r.modelo && E.modelo && E.modelo !== r.modelo) { E.lista = E.lista.filter((x) => x.catalogo); E.cliente = false; limpiarCorreo(); }
    if (r.modelo) E.modelo = r.modelo;
    E.datos = r; E.estimando = false; E.ofrecer = true;
    if (!r.modelo && r.modelos.length) estado('Hay varios modelos parecidos. ¿Cuál es exactamente? Confírmalo en la etiqueta del equipo.');
    else if (!r.modelo) { estado('No hay fichas para ese modelo en la tienda. Prueba con menos palabras o revisa el número de parte.', true); $('modelos').innerHTML = `<button type="button" class="chip" data-nuevo-modelo="${esc(q)}">Enlazar este modelo</button>`; }
    else estado(r.incompleta ? 'La búsqueda es muy amplia: puede faltar información. Escribe el modelo más completo.' : '');
    pintar();
    if (r.modelo && E.camino === 'caracteristicas') verOfrecer();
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

  // Las dos fundas que sugiere el servidor, de la medida del equipo.
  function tarjetaFundas(datos = E.datos) {
    const fundas = datos?.fundas || [];
    if (!fundas.length) return '';
    const filas = fundas.map((f) => `<div class="item"><div><b>${esc(f.nombre)}</b><div class="det"><span class="sku">${esc(f.sku)}</span></div>${badge(f)}</div>
        <div class="der"><span class="precio">${A.pesos(f.precio)}</span>${boton('funda|' + f.sku, `Funda ${f.pulgadas}"`, f.precio, f.stock === 0)}</div></div>`).join('');
    return `<div class="panel cat"><h3><span>${datos.pulgadas ? `Funda ${esc(datos.pulgadas)}"` : 'Fundas 14" y 15,6"'}</span></h3>${filas}</div>`;
  }

  function tarjetaServicios(servicios = E.datos.servicios, modelo = E.datos.modelo) {
    const marca = A.marcaDe(modelo);
    const filas = servicios.map((s) => `<div class="item"><div><b>${esc(s.nombre)}</b><div class="det"><span class="sku">${esc(s.sku)}</span></div></div>
        <div class="der"><span class="precio">${A.pesos(s.precio)}</span>${boton('servicio|' + s.sku, s.nombre, s.precio)}</div></div>`).join('');
    return `<div class="panel cat ${E.vino === 'servicio' ? 'pedida' : ''}"><h3><span>Mantención ${esc(marca || 'del equipo')}</span>${E.vino === 'servicio' ? '<span class="tag">Lo que pide</span>' : ''}</h3>${filas || '<div class="vacio">No se pudieron leer los precios de servicios.</div>'}</div>`;
  }

  function cabecera() {
    const d = E.datos, anio = d.anio?.anio || '';
    const origen = E.estimando ? 'estimando el año…' : d.anio?.origen === 'manual' ? 'confirmado' : anio ? 'estimado por IA, confírmalo' : 'sin dato';
    const interno = E.cliente ? '' : `<div class="anio"><label for="anioEquipo">Año del equipo</label><input type="number" id="anioEquipo" min="2005" max="${new Date().getFullYear()}" value="${anio}"><button type="button" class="btn-ghost" data-anio="1">Guardar</button><span>${origen}${edad() != null ? ` · ${edad()} años` : ''}</span></div>`;
    const correo = E.cliente ? '' : `<button type="button" class="btn-ghost" data-correo="1">${E.enviado === d.modelo ? 'Correo enviado · reenviar' : 'Enviar al correo'}</button>`;
    return `<div class="equipo"><div><h2>${esc(d.modelo)}</h2>${interno}</div><div class="equipo-botones">${correo}<button type="button" class="btn-ghost" data-cliente="1">${E.cliente ? 'Volver a la vista vendedor' : 'Vista cliente'}</button></div></div>`;
  }

  // ---- Correo al cliente (el servidor arma el contenido; de aquí va el modelo, la dirección y lo elegido) ----
  function avisoCorreo(texto, clase = '') { $('hojaEnvio').textContent = texto; $('hojaEnvio').className = clase; }
  function limpiarCorreo() {
    E.enviado = null; $('hojaEmail').value = ''; $('hojaEnviar').disabled = false;
    avisoCorreo('Se usa solo para mandarle esta información.');
  }
  function abrirCorreo() {
    H.abrir(E.datos, () => E.lista);
    $('hojaEmail').focus();
  }
  async function enviarCorreo(e) {
    e.preventDefault();
    const d = E.datos;
    if (!d?.ficha) return;
    const email = $('hojaEmail').value.trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(email)) { avisoCorreo('Revisa el correo: no parece válido.', 'err'); return; }
    const n = E.pedido;
    $('hojaEnviar').disabled = true;
    avisoCorreo('Enviando…');
    let r;
    try { r = await api('correo-equipo', { cuerpo: { modelo: d.modelo, email, elegidos: E.lista.map((x) => x.id) } }); } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
    if (n !== E.pedido) return; // ya es otra atención
    $('hojaEnviar').disabled = false;
    if (r.error) { avisoCorreo(r.error, 'err'); return; }
    E.enviado = d.modelo;
    avisoCorreo(`Enviado a ${email}.`, 'ok');
    pintar();
  }

  // ---- Lo que va en el carrito del cliente ----
  function detalleDe(id) {
    const [tipo, sku] = id.split('|');
    const igual = (x) => String(x.sku).toUpperCase() === String(sku).toUpperCase();
    const d = E.datos;
    if (tipo === 'servicio') { const s = (d?.servicios || []).concat(E.indice.servicios).find(igual); return { titulo: s?.nombre, imagen: s?.imagen }; }
    if (tipo === 'funda') { const f = (d?.fundas || []).concat(E.fundasPantalla?.fundas || [], E.fundasComunes?.fundas || []).find(igual); return { titulo: f?.nombre, imagen: f?.imagen }; }
    const p = d?.ficha?.[tipo]?.find(igual), c = C.detalle(tipo, sku);
    return { titulo: p?.repuesto || c?.titulo, imagen: p?.imagen || c?.imagen };
  }
  // Sin modelo escrito, la medida para sugerir fundas sale del título de la pantalla que eligió; si no, una de cada medida común.
  const pantallaPuesta = () => E.lista.find((x) => x.id.startsWith('pantalla|'));
  const fundasSueltas = () => {
    if (E.datos?.ficha) return null;
    const propia = E.fundasPantalla && E.fundasPantalla.id === pantallaPuesta()?.id && E.fundasPantalla.pulgadas ? E.fundasPantalla : null;
    return propia || E.fundasComunes || null;
  };
  async function cargarFundasComunes() {
    try {
      const r = await api('fundas');
      if (r.error) return;
      E.fundasComunes = { pulgadas: null, fundas: r.fundas || [] };
      if (E.lista.length || E.vino) pintar();
    } catch { /* las fundas son un agregado: sin ellas se atiende igual */ }
  }
  async function buscarFundas() {
    const p = pantallaPuesta();
    if (!p || E.datos?.ficha || E.fundasPantalla?.id === p.id || !E.detalles[p.id]?.titulo) return;
    const pedidas = (E.fundasPantalla = { id: p.id, pulgadas: null, fundas: [] });
    let r;
    try { r = await api('fundas', { query: '&pantalla=' + encodeURIComponent(E.detalles[p.id].titulo) }); } catch { r = null; }
    if (E.fundasPantalla !== pedidas) return;
    if (!r || r.error) { E.fundasPantalla = null; return; }
    pedidas.pulgadas = r.pulgadas; pedidas.fundas = r.fundas || [];
    pintar();
  }

  // «Vista cliente» en esta misma pantalla: la misma que sale en el segundo monitor.
  const yaEnviado = () => !!E.enviado && E.enviado === E.datos?.modelo;
  const vistaActual = (catalogo = null) => P.vista({ equipo: E.datos, vino: E.vino, lista: E.lista, detalles: E.detalles, catalogo, correo: yaEnviado(), servicios: E.indice.servicios, fundas: fundasSueltas(), busqueda: E.busqueda, cliente: E.datosCliente });
  const vistaCliente = () => `<div class="cliente">${P.html(vistaActual())}</div>`;

  // Segundo monitor (atencion-cliente.html): cada vez que se repinta se le manda lo que el cliente puede ver.
  const canal = window.BroadcastChannel ? new BroadcastChannel(P.CANAL) : null;
  function publicar() {
    if (!canal) return;
    // Por características el cliente ve lo que el vendedor está mirando, aunque todavía no marque un filtro; al volver a ofrecer lo compatible, ve el equipo.
    const mirando = E.camino === 'caracteristicas' && !(E.datos?.ficha && E.ofrecer) && (C.viendo().buscando || !E.ofrecer || E.lista.length > 0);
    canal.postMessage({ tipo: 'vista', vista: vistaActual(mirando ? C.paraCliente() : null) });
  }
  if (canal) canal.onmessage = (e) => { if (e.data?.tipo === 'hola') publicar(); };
  window.addEventListener('pagehide', () => canal?.postMessage({ tipo: 'vista', vista: P.vista() }));
  $('abrirCliente').addEventListener('click', () => {
    if (!window.open('atencion-cliente.html', 'pantallaCliente', 'popup,width=1280,height=720')) estado('El navegador bloqueó la ventana. Permite las ventanas emergentes de esta página.', true);
  });

  function pintar() { pintarPagina(); publicar(); T.publicar(); }

  function pintarPagina() {
    $('vino').innerHTML = VINO.map(([k, v]) => `<button type="button" class="chip" data-vino="${k}" aria-pressed="${E.vino === k}">${v}</button>`).join('');
    const d = E.datos;
    $('panelBusqueda').hidden = E.cliente;
    $('tabs').hidden = E.cliente; // las metas no van en la pantalla que ve el cliente
    document.querySelector('.sub').hidden = E.cliente; // habla del cliente en tercera persona: no va en la vista que ve él
    const porCaracteristicas = E.camino === 'caracteristicas';
    document.querySelectorAll('[data-camino]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.camino === E.camino)));
    $('porCaracteristicas').hidden = !porCaracteristicas;
    $('lblModelo').textContent = porCaracteristicas ? '¿Qué equipo tiene? Para ofrecerle lo compatible' : '¿Qué equipo tienes?';
    $('estado').hidden = E.cliente;
    $('modelos').hidden = E.cliente;
    if (porCaracteristicas) $('tiposCatalogo').innerHTML = C.chipsTipo();
    // Si no se encontró el modelo, en #modelos queda el botón «Enlazar este modelo».
    if (!(d && !d.modelo && !d.modelos.length)) $('modelos').innerHTML = d && d.modelos.length > 1 ? d.modelos.map((m) => `<button type="button" class="chip" data-modelo="${esc(m)}" aria-pressed="${m === d.modelo}">${esc(m)}</button>`).join('') : '';
    const conFicha = !!(d && d.modelo && d.ficha);
    if (conFicha && E.cliente) { $('resultado').innerHTML = cabecera() + vistaCliente(); return; }
    const escribiendo = document.activeElement?.id === 'anioEquipo' ? document.activeElement.value : null;
    if (porCaracteristicas) $('resultado').innerHTML = C.html(E.lista, M.cajaLista(E), ofrecer());
    // Sin el equipo igual se ofrecen las fundas, apenas se sabe qué vino a buscar o se agrega algo.
    else if (!conFicha) $('resultado').innerHTML = (E.lista.length || E.vino ? tarjetaFundas(fundasSueltas()) : '') + (E.lista.length ? M.cajaLista(E) : '');
    else $('resultado').innerHTML = equipoArriba() + `<div class="cuerpo">${tarjetasEquipo()}${M.cajaLista(E)}</div>`;
    if (escribiendo != null) { const campo = $('anioEquipo'); if (campo) { campo.value = escribiendo; campo.focus(); } }
  }

  const tarjetasTips = (tips) => `<div class="tips">${tips.map((t) => `<div class="tip ${t.nota ? 'nota' : ''}"><h3>${esc(t.titulo)}</h3><div class="frase">${t.nota ? esc(t.frase) : '«' + esc(t.frase) + '»'}</div>${t.porque ? `<div class="porque">${esc(t.porque)}</div>` : ''}</div>`).join('')}</div>`;
  const verOfrecer = () => document.querySelector('#resultado .ofrecer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // Lo mismo en los dos caminos: equipo, avisos, qué ofrecer y sus repuestos compatibles.
  function equipoArriba() {
    const d = E.datos;
    // Si todavía no se marcó qué vino a buscar, las sugerencias parten de lo primero que se agregó.
    const vino = E.vino || E.lista[0]?.id.split('|')[0] || '';
    const tips = E.estimando ? [] : A.sugerencias({ modelo: d.modelo, edad: edad(), umbral: E.umbral, vino, ficha: d.ficha, servicios: d.servicios });
    const avisos = noCompatibles().concat(d.avisos);
    return cabecera()
      + (avisos.length ? `<div class="avisos">${avisos.map((a) => `<div>${esc(a)}</div>`).join('')}</div>` : '')
      + tarjetasTips(tips);
  }
  const tarjetasEquipo = () => `<div class="cats">${A.CATEGORIAS.filter((c) => !(c === 'pantalla' && A.reglasCatalogo(E.datos.modelo).sinPantalla)).map(tarjetaRepuesto).join('')}${tarjetaServicios()}${tarjetaFundas()}</div>`;

  // Los repuestos en juego: lo agregado y, si los filtros ya dejaron pocos, lo que se está viendo.
  function skusEnJuego() {
    const agregados = E.lista.map((x) => x.id.split('|')).filter(([tipo]) => A.CATEGORIAS.includes(tipo)).map(([, sku]) => sku);
    const visibles = E.camino === 'caracteristicas' ? C.viendo().visibles : [];
    return [...new Set(agregados.concat(visibles.length <= 6 ? visibles.map((i) => i.sku) : []).map((s) => String(s).toUpperCase()))];
  }
  // Cuántos de esos repuestos sirven para ese modelo.
  const calzan = (m, skus = skusEnJuego()) => skus.filter((s) => m.s.includes(s)).length;

  // Lo elegido por características puede no servir para el equipo que se escribió después: se avisa antes de venderlo.
  function noCompatibles() {
    return E.lista.filter((x) => {
      const [tipo, sku] = x.id.split('|');
      return x.catalogo && A.CATEGORIAS.includes(tipo) && !E.datos.ficha[tipo].some((i) => i.sku === sku.toUpperCase());
    }).map((x) => `Ojo: ${x.nombre} (${x.id.split('|')[1]}) no aparece entre los compatibles de ${E.datos.modelo}. Confírmalo antes de venderlo.`);
  }

  // Por características: lo que se le puede ofrecer además, apenas se filtra o se agrega algo. Sin el modelo no se sabe qué es compatible: se sugiere
  // qué preguntar y se pide el equipo (proponiendo los que calzan).
  function ofrecer() {
    const d = E.datos, viendo = C.viendo();
    const conFicha = !!(d && d.modelo && d.ficha);
    if (!conFicha && !E.lista.length && !viendo.buscando) return '';
    const cabeza = (titulo, boton) => `<div class="ofrecer-cab"><h3>${titulo}</h3>${boton}</div>`;
    if (conFicha) {
      const titulo = `Ofrécele también · ${esc(d.modelo)}`;
      // Plegado mientras se sigue buscando en el catálogo: quedan las sugerencias y los productos a la vista.
      if (!E.ofrecer) return `<div class="ofrecer">${cabeza(titulo, '<button type="button" class="btn-ghost" data-ver-ofrecer="1">Ver repuestos compatibles</button>')}${equipoArriba()}</div>`;
      return `<div class="ofrecer">${cabeza('Ofrécele también', '<button type="button" class="btn-link" data-seguir="1">Seguir buscando repuestos</button>')}${equipoArriba()}${tarjetasEquipo()}</div>`;
    }
    const skus = skusEnJuego();
    const marcas = [...new Set(viendo.visibles.map((i) => A.marcaDe(i.titulo)))];
    const tipo = E.vino || E.lista[0]?.id.split('|')[0] || viendo.tipo;
    const tips = A.sugerenciasSinEquipo({ tipo, marca: marcas.length === 1 ? marcas[0] : null, servicios: E.indice.servicios });
    const posibles = E.indice.modelos.filter((m) => calzan(m, skus)).sort((a, b) => calzan(b, skus) - calzan(a, skus) || a.n.localeCompare(b.n, 'es', { numeric: true }));
    const opciones = !posibles.length ? ''
      : posibles.length > 12 ? `<p class="det">Esto calza con ${posibles.length} modelos: al escribir el suyo aparecen primero.</p>`
        : `<p class="det">Esto calza con estos equipos. ¿Cuál es el suyo?</p><div class="chips">${posibles.map((m) => `<button type="button" class="chip" data-modelo="${esc(m.n)}">${esc(m.n)}</button>`).join('')}</div>`;
    return `<div class="ofrecer">${cabeza('Ofrécele también', '')}${tarjetasTips(tips)}<p><b>Pregunta qué equipo es</b> para ofrecerle cargador, batería y pantalla compatibles.</p>${opciones}
      <button type="button" class="btn-ghost" data-escribir="1">Escribir el modelo</button>
      ${tarjetaFundas(fundasSueltas())}${mantencionSinEquipo()}</div>`;
  }

  // Sin el modelo la mantención va plegada, para que no tape el catálogo.
  function mantencionSinEquipo() {
    if (!E.indice.servicios.length) return '';
    const abierta = E.vino === 'servicio' || E.lista.some((x) => x.id.startsWith('servicio|'));
    return `<details class="mant" ${abierta ? 'open' : ''}><summary>Ofrecer también una mantención</summary>${tarjetaServicios(E.indice.servicios, '')}</details>`;
  }

  // Previsualización de modelos: los más parecidos, primero los que calzan con lo agregado.
  function sugerirModelos(texto, n = 5) {
    const skus = skusEnJuego();
    return B.mejores(texto, E.indice.modelos, { texto: (m) => m.n, extra: (m) => calzan(m, skus) * 1500, n })
      .map((m) => ({ valor: { modelo: m.n }, titulo: m.n, nota: calzan(m, skus) ? 'calza con lo elegido' : 'equipo' }));
  }

  async function cargarIndice() {
    try { const r = await api('modelos'); if (r.modelos) { E.indice = r; if (E.camino === 'caracteristicas' || E.lista.length) pintar(); } } catch { /* sin la lista se busca igual, solo no hay previsualización */ }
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
    if (E.camino === 'caracteristicas') {
      if (b.dataset.filtro || b.dataset.limpiar) plegar();
      if (C.clic(b)) return;
    }
    if (b.dataset.emitir) D.abrir({ lista: E.lista.map((x) => ({ ...x, imagen: E.detalles[x.id]?.imagen })), pidio: E.vino, equipo: E.datos?.modelo, hoja: E.datos?.ficha ? { equipo: E.datos, lista: E.lista.slice() } : null });
    else if (b.dataset.hoja) H.abrir(E.datos, () => E.lista);
    else if (b.dataset.correo) abrirCorreo();
    else if (b.dataset.quitar) alternar(b.dataset.quitar);
    else if (b.dataset.cliente) { E.cliente = !E.cliente; pintar(); }
    else if (b.dataset.anio) guardarAnio().catch(() => estado('No se pudo guardar el año.', true));
    else if (b.dataset.agregar) alternar(b.dataset.agregar, b.dataset.nombre, Number(b.dataset.precio), !!b.closest('.prods'));
    else if (b.dataset.modelo) buscar(b.dataset.modelo);
    else if (b.dataset.escribir) { $('modelo').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('modelo').focus({ preventScroll: true }); }
    else if (b.dataset.seguir) { plegar(); pintar(); document.querySelector('#resultado .filtros')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else if (b.dataset.verOfrecer) { E.ofrecer = true; pintar(); }
    else if (b.dataset.venta || b.dataset.nocompro) cerrar(!!b.dataset.nocompro);
    else if (b.dataset.nueva) nueva('');
  });

  // Agrega o quita un producto de «Esta atención» (desde las tarjetas o desde la hoja del equipo).
  function alternar(id, nombre, precio, catalogo = false) {
    const quitar = E.lista.some((x) => x.id === id);
    if (!quitar) E.detalles[id] = detalleDe(id);
    E.lista = quitar ? E.lista.filter((x) => x.id !== id) : E.lista.concat([{ id, nombre, precio, catalogo }]);
    const mostrar = !quitar && catalogo; // se eligió algo en el catálogo: toca ofrecerle lo demás
    if (mostrar) E.ofrecer = true;
    pintar();
    if (mostrar) verOfrecer();
    buscarFundas();
  }

  const plegar = () => { E.ofrecer = false; };

  // ---- Cualquier otro producto de la tienda, por nombre o SKU ----
  const AVISO_OTRO = 'Toca un resultado para agregarlo. Con el código exacto basta Enter.';
  const hallados = new Map(); // lo ya consultado en esta atención
  function avisoOtro(texto, error) { $('otroAviso').textContent = texto || AVISO_OTRO; $('otroAviso').classList.toggle('falta', !!error); }
  async function buscarEnTienda(texto) {
    const q = texto.trim();
    if (!hallados.has(q)) {
      let r;
      try { r = await api('producto', { query: '&q=' + encodeURIComponent(q) }); } catch { r = { error: 'No hay conexión. Intenta de nuevo.' }; }
      if (r.error) { avisoOtro(r.error, true); return []; }
      hallados.set(q, r.productos || []);
    }
    const lista = hallados.get(q);
    if ($('otroProducto').value.trim() === q) avisoOtro(lista.length ? '' : 'Nada con ese nombre o código.', !lista.length);
    return lista.map((p) => ({
      valor: p, titulo: H.sinSigla(p.titulo), imagen: p.imagen,
      nota: [p.sku, p.precio ? A.pesos(p.precio) : 'sin precio', p.tipo === 'servicio' ? '' : p.stock == null ? 'stock sin dato' : p.stock > 0 ? `${p.stock} en stock` : 'sin stock', p.soloBsale && 'solo en Bsale'].filter(Boolean).join(' · '),
    }));
  }
  function agregarProducto(p) {
    $('otroProducto').value = '';
    let nombre = H.sinSigla(p.titulo);
    const id = `${p.tipo}|${p.sku}`;
    // El cliente tiene que saber qué cargador o batería lleva: si el título no dice la calidad, se agrega.
    if ((p.tipo === 'cargador' || p.tipo === 'bateria') && !/original|daxis|alternativ/i.test(nombre)) {
      nombre += ' - ' + { original: 'Original', daxis: 'Daxis', alternativo: 'Alternativo' }[A.calidadDe(p.sku, p.titulo)];
    }
    const responder = (texto, falta) => { avisoOtro(texto, falta); return { texto, falta: !!falta }; };
    if (E.lista.some((x) => x.id.split('|')[1].toUpperCase() === p.sku)) return responder('Ya está en la atención. La cantidad se cambia al emitir.', true);
    if (!(p.precio > 0)) return responder('Ese producto no tiene precio publicado: revísalo en Bsale.', true);
    E.detalles[id] = { titulo: nombre, imagen: p.imagen, handle: p.handle };
    E.lista = E.lista.concat([{ id, nombre, precio: p.precio, catalogo: true }]);
    // Si no había marcado qué vino a buscar, se toma lo primero que agrega (se cambia arriba).
    if (!E.vino) E.vino = ['cargador', 'bateria', 'pantalla', 'servicio'].includes(p.tipo) ? p.tipo : 'producto';
    if (E.camino === 'caracteristicas') E.ofrecer = true;
    const agotado = p.stock === 0 && p.tipo !== 'servicio';
    const respuesta = responder(`Agregado: ${nombre}${agotado ? ' (sin stock en la tienda: revísalo)' : ''}`, agotado);
    pintar();
    buscarFundas();
    return respuesta;
  }

  function nueva(mensaje) {
    E.pedido++; E.datos = null; E.modelo = null; E.lista = []; E.vino = ''; E.cliente = false; E.ofrecer = true; E.detalles = {}; E.fundasPantalla = null; E.busqueda = []; E.datosCliente = null; cargarFundasComunes();
    hallados.clear(); $('otroProducto').value = ''; avisoOtro('');
    M.limpiarDocumento(); C.reiniciar(); D.reiniciar(); Q.limpiar(); limpiarCorreo();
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
  // Van antes de C.iniciar: al seguir buscando se pliega y después se repinta el catálogo.
  $('buscarCatalogo').addEventListener('input', plegar);
  $('tiposCatalogo').addEventListener('click', plegar);
  C.iniciar(pintar);
  H.iniciar(alternar);
  $('hojaCorreo').addEventListener('submit', enviarCorreo);
  const sugModelo = B.sugeridor($('modelo'), { opciones: (t) => sugerirModelos(t), elegir: (v) => buscar(v.modelo) });
  $('formBuscar').addEventListener('submit', sugModelo.cerrar);
  // Por características se muestran productos y, si lo escrito parece un equipo, también modelos.
  B.sugeridor($('buscarCatalogo'), {
    opciones: (t) => (/\d/.test(t) ? sugerirModelos(t, 3) : []).concat(C.sugerir(t)).slice(0, 5),
    elegir: (v) => { if (v.sku) { plegar(); return C.ver(v.sku); } C.reiniciar(); buscar(v.modelo); pintar(); },
  });
  // Lo que se está buscando en la tienda se le muestra también al cliente (con foto y sin códigos).
  B.sugeridor($('otroProducto'), {
    opciones: buscarEnTienda, elegir: agregarProducto, pausa: 250, fotos: true,
    exacta: (p, texto) => p.sku === texto.toUpperCase(),
    alCambiar: (opciones) => { E.busqueda = opciones.map((o) => o.valor); publicar(); },
  });
  const quitarDeAtencion = (id) => { if (E.lista.some((x) => x.id === id)) alternar(id); };
  T.iniciar({
    api, agregar: agregarProducto, quitar: quitarDeAtencion,
    lista: () => E.lista.map((x) => ({ id: x.id, nombre: x.nombre, precio: x.precio, imagen: E.detalles[x.id]?.imagen || null, handle: E.detalles[x.id]?.handle || null })),
    aviso: (texto) => estado(texto, true),
  });
  cargarIndice();
  cargarFundasComunes();
  Q.iniciar({
    api,
    buscar,
    parecidos: (t) => B.mejores(t, E.indice.modelos, { texto: (m) => m.n, n: 3 }).map((m) => m.n),
    // Con el voltaje de la etiqueta se pasa a «Por características» con los cargadores que calzan.
    verCargadores: async (leido) => {
      E.camino = 'caracteristicas'; E.cliente = false; plegar(); pintar();
      const sin = await C.porEtiqueta(leido);
      if (!sin?.length) document.querySelector('#resultado .filtros')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return sin;
    },
  });
  D.iniciar((mensaje) => { nueva(mensaje); M.refrescar(); }, (datos) => { E.datosCliente = datos; publicar(); }, quitarDeAtencion);
  pintar();
  M.iniciar(pintar);
  cargarSesionUsuario();
  $('modelo').focus();
})();
