// /public/clientes-recurrentes.js
// Clientes recurrentes: cuentas clave (a quién llamar primero), rubros y clientes por cantidad de compras.
// Las tablas muestran de a 50: dibujar miles de filas juntas congelaba la página.
const $ = id => document.getElementById(id);
let rolActual = 'usuario';
let nombreActual = '';
let sincronizando = false;
let autoSincronizacionIntentada = false;

const FILAS_POR_PAGINA = 50;
const INICIO_PLAN = '2027-01-04'; // primer lunes de contacto
const ESTADOS = { sin_contactar: 'Sin contactar', contactado: 'Contactado', fidelizado: 'Fidelizado' };
const CATEGORIAS = [['montoServicios', 'Servicio técnico'], ['montoPantallas', 'Pantallas'], ['montoCargadores', 'Cargadores'], ['montoBaterias', 'Baterías']];

// Los cinco temas de conversación (más "por confirmar"). [empresa] y [nombre] se completan solos.
const RUBROS = {
  tec: { nombre: 'Tecnología y servicio técnico', color: '#2563EB',
    porque: 'Compran para revender o reparar. Vuelven seguido si encuentran el repuesto rápido y saben que hay stock.',
    mensaje: 'Hola, soy [nombre], de IndexStore. Vi que [empresa] nos ha comprado durante el año y quería agradecerlo personalmente. En 2027 queremos atender mejor a quienes reparan o revenden equipos. ¿Qué repuestos se les hacen más difíciles de conseguir?',
    ofrecer: ['Pantallas, baterías y cargadores: cotización por modelo o foto de la etiqueta', 'Condiciones por volumen (definirlas antes de llamar)', 'Cargadores USB-C y para auto como producto complementario'],
    preguntar: ['¿Cuántos equipos reparan al mes?', '¿Qué modelos se repiten?', '¿Quién hace el pedido y cómo prefieren pedir?'] },
  edu: { nombre: 'Educación e instituciones', color: '#0F766E',
    porque: 'Tienen parques de notebooks y presupuesto anual. El verano es el momento de dejarlos listos para marzo.',
    mensaje: 'Hola, soy [nombre], de IndexStore. [empresa] ya ha trabajado con nosotros y antes de marzo quería ofrecerles revisar sus notebooks: baterías, pantallas, bisagras, cargadores y limpieza. ¿Con quién conviene coordinarlo?',
    ofrecer: ['Revisión y mantención del parque en vacaciones', 'Cargadores y baterías de reemplazo cotizados por cantidad', 'Respaldo de archivos con NAS (IndexPro) y soporte informático'],
    preguntar: ['¿Cuántos notebooks tienen y de qué marcas?', '¿Cómo compran: orden de compra, convenio o caja chica?', '¿Cuándo cierran el presupuesto?'] },
  con: { nombre: 'Construcción, ingeniería y terreno', color: '#B45309',
    porque: 'Los equipos salen a terreno: se dañan cargadores, baterías y bisagras, y un notebook detenido frena el trabajo.',
    mensaje: 'Hola, soy [nombre], de IndexStore. Gracias por las compras de [empresa] este año. Sabemos que en terreno los equipos sufren. ¿Les sirve que revisemos cuáles están con la batería, el cargador o las bisagras malas y les cotizamos todo junto?',
    ofrecer: ['Cargadores de repuesto para oficina y obra, y cargador para auto', 'Cambio de baterías, bisagras y carcasas', 'Limpieza interna por polvo'],
    preguntar: ['¿Cuántos equipos andan en terreno?', '¿Qué falla se repite?', '¿Quién autoriza las compras?'] },
  pro: { nombre: 'Servicios profesionales, oficinas y salud', color: '#6D28D9',
    porque: 'Su trabajo está en el computador. Les importa no perder información ni quedarse sin equipo en los meses de cierre.',
    mensaje: 'Hola, soy [nombre], de IndexStore. Quería agradecer a [empresa] su preferencia y contarles que podemos ayudar antes de que un equipo falle: mantención, cambio a disco SSD, más memoria y respaldo de archivos. ¿Les acomoda una conversación corta?',
    ofrecer: ['Mantención preventiva una o dos veces al año', 'Mejora con SSD y memoria para alargar la vida del equipo', 'Respaldo con NAS y soporte informático (IndexPro)'],
    preguntar: ['¿Qué pasa hoy cuando un equipo falla?', '¿Dónde respaldan los archivos?', '¿Cuándo es su período más exigido?'] },
  com: { nombre: 'Comercio, industria y transporte', color: '#C2410C',
    porque: 'Necesitan que la operación no pare y compran cuando algo se rompe. Se puede pasar de la urgencia a una compra planificada.',
    mensaje: 'Hola, soy [nombre], de IndexStore. [empresa] nos ha comprado este año y quería saber cómo quedaron. ¿Tienen otros equipos con fallas o sin cargador de respaldo? Puedo prepararles una sola cotización con factura.',
    ofrecer: ['Cargadores y baterías de respaldo', 'Cambio de pantallas y servicio técnico', 'Soporte informático y respaldo (IndexPro)'],
    preguntar: ['¿Cuántos puestos usan notebook?', '¿Tienen encargado de informática?', '¿Cada cuánto renuevan equipos?'] },
  sin: { nombre: 'Rubro por confirmar', color: '#6B7568',
    porque: 'No tienen giro en Bsale y el nombre no lo dice. La primera llamada sirve para saberlo y elegirles el rubro en la tabla.',
    mensaje: 'Hola, soy [nombre], de IndexStore. Quería agradecer a [empresa] sus compras y conocerlos mejor para atenderlos como corresponde. ¿A qué se dedican y cuántos equipos usan?',
    ofrecer: ['Primero escuchar; después ofrecer según su rubro'],
    preguntar: ['¿Rubro y cantidad de equipos?', '¿Quién decide las compras?'] },
};

const escapeHtml = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmtNum = n => new Intl.NumberFormat('es-CL').format(n || 0);
const fmtMoneda = n => '$' + fmtNum(Math.round(n || 0));
const fmtFecha = s => s ? String(s).slice(0, 10).split('-').reverse().join('-') : '—';
const sinTildes = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const vacio = '<span class="empty-note">—</span>';
const dato = v => v ? escapeHtml(v) : vacio;

// ---------------------------------------------------------------- tabla con orden, búsqueda y páginas
const tablas = {};
function crearTabla(id, { columnas, filas, buscar, orden = null, asc = true, claseFila = () => '', vacia = 'Sin clientes.' }) {
  tablas[id] = { id, columnas, filas, buscar, orden, asc, claseFila, vacia, pagina: 1 };
}
function filasDeTabla(t) {
  let filas = t.filas();
  const q = sinTildes(($(t.id + 'Buscar')?.value || '').trim());
  if (q) {
    const rut = q.replace(/[.\-]/g, '');
    filas = filas.filter(f => sinTildes(t.buscar(f)).includes(q) || (rut && sinTildes(f.rut).replace(/[.\-]/g, '').includes(rut)));
  }
  const col = t.columnas.find(c => c.clave === t.orden);
  if (col && col.valor) {
    filas = [...filas].sort((a, b) => {
      const x = col.valor(a) ?? '', y = col.valor(b) ?? '';
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es');
      return t.asc ? d : -d;
    });
  }
  return filas;
}
function pintarTabla(id) {
  const t = tablas[id];
  if (!t) return;
  const todas = filasDeTabla(t);
  const paginas = Math.max(1, Math.ceil(todas.length / FILAS_POR_PAGINA));
  t.pagina = Math.min(Math.max(t.pagina, 1), paginas);
  const desde = (t.pagina - 1) * FILAS_POR_PAGINA;
  const filas = todas.slice(desde, desde + FILAS_POR_PAGINA);
  $(id + 'Info').textContent = todas.length ? `${fmtNum(desde + 1)}–${fmtNum(desde + filas.length)} de ${fmtNum(todas.length)}` : '';
  $(id + 'Ant').disabled = t.pagina <= 1;
  $(id + 'Sig').disabled = t.pagina >= paginas;
  if (!filas.length) { $(id + 'Tabla').innerHTML = `<p class="empty-note">${$(id + 'Buscar').value.trim() ? 'Nada coincide con la búsqueda.' : t.vacia}</p>`; return; }
  $(id + 'Tabla').innerHTML = `<div class="tabla-wrap"><table>
    <thead><tr>${t.columnas.map(c => c.valor
      ? `<th class="ordenable${c.num ? ' amount' : ''}" onclick="ordenarTabla('${id}','${c.clave}')">${c.titulo}${t.orden === c.clave ? (t.asc ? ' ▲' : ' ▼') : ''}</th>`
      : `<th>${c.titulo}</th>`).join('')}</tr></thead>
    <tbody>${filas.map(f => `<tr class="${t.claseFila(f)}">${t.columnas.map(c => `<td class="${c.num ? 'amount' : ''}${c.clase ? ' ' + c.clase : ''}">${c.html(f)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}
function ordenarTabla(id, clave) {
  const t = tablas[id];
  if (t.orden === clave) t.asc = !t.asc; else { t.orden = clave; t.asc = true; }
  t.pagina = 1;
  pintarTabla(id);
}
function buscarEnTabla(id) { tablas[id].pagina = 1; pintarTabla(id); }
function cambiarPagina(id, paso) { tablas[id].pagina += paso; pintarTabla(id); $(id + 'Barra').scrollIntoView({ block: 'start' }); }
function barraTabla(id, filtros = '') {
  return `<div class="barra-lista" id="${id}Barra">
      <input type="search" id="${id}Buscar" placeholder="Buscar por empresa, contacto o RUT" aria-label="Buscar" oninput="buscarEnTabla('${id}')">${filtros}
      <div class="paginacion"><span id="${id}Info"></span>
        <button class="btn-ghost btn-compact" id="${id}Ant" onclick="cambiarPagina('${id}',-1)">Anterior</button>
        <button class="btn-ghost btn-compact" id="${id}Sig" onclick="cambiarPagina('${id}',1)">Siguiente</button></div>
    </div><div id="${id}Tabla"><p class="empty-note">Cargando...</p></div>`;
}

// ---------------------------------------------------------------- pestañas
let vistaActual = 'cuentas';
let cuentas = null;       // una fila por empresa (vista=cuentas)
let compras = null;       // clientes por cantidad de compras
let rubroAbierto = null;
let segmento = null;

function verPestana(vista) {
  vistaActual = vista;
  for (const v of ['cuentas', 'rubro', 'compras']) {
    $('panel-' + v).style.display = v === vista ? '' : 'none';
    $('tab-' + v).classList.toggle('active', v === vista);
    $('tab-' + v).setAttribute('aria-selected', v === vista);
  }
  cargarVista();
}
async function cargarVista() {
  if (vistaActual === 'compras') { if (!compras) await cargarCompras(); else pintarCompras(); }
  else if (!cuentas) await cargarCuentas();
  else if (vistaActual === 'cuentas') pintarCuentas();
  else pintarRubros();
}
async function pedir(url, opciones) {
  const res = await fetch(url, opciones);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || 'No se pudo completar.');
  return data;
}
async function cargarCuentas() {
  try {
    const data = await pedir('/api/negocio?recurso=analisis-clientes&vista=cuentas');
    cuentas = data.cuentas;
    mostrarSincronizacion(data.sync);
    if (vistaActual === 'rubro') pintarRubros(); else pintarCuentas();
  } catch (err) {
    $('cuentasTabla').innerHTML = `<p class="empty-note">${escapeHtml(err.message)}</p>`;
  }
}
async function cargarCompras() {
  try {
    compras = await pedir('/api/negocio?recurso=analisis-clientes');
    mostrarSincronizacion(compras.sync);
    pintarCompras();
  } catch (err) {
    $('wrapResumenCompras').innerHTML = `<p class="empty-note">${escapeHtml(err.message)}</p>`;
  }
}

// ---------------------------------------------------------------- piezas comunes de las filas
const enLista = c => c.prioridad !== null;
const aunNoCompra = c => CATEGORIAS.filter(([k]) => !(c[k] > 0)).map(([, n]) => n);
const telefonoWa = tel => { const d = String(tel || '').replace(/\D/g, ''); return !d ? '' : d.startsWith('56') ? d : '56' + d; };
const primerNombre = () => nombreActual.split(/[ @]/)[0];
const mensajeDe = c => RUBROS[c.rubro].mensaje.replace('[empresa]', c.titulo).replace('[nombre]', primerNombre());
const pildora = c => c.prioridad ? `<span class="pri pri-${c.prioridad}">${c.prioridad}</span>` : vacio;
const esAdmin = () => rolActual === 'admin';

const fmtFono = t => {
  const d = String(t || '').replace(/\D/g, '');
  const n = d.length === 11 && d.startsWith('56') ? d.slice(2) : d;
  return n.length === 9 ? `+56 ${n[0]} ${n.slice(1, 5)} ${n.slice(5)}` : String(t || '');
};
const datoContacto = (tipo, id, telefono, email) => `<div class="contacto-dato">
    <button class="enlace tel" onclick="abrirFicha('${tipo}', ${id})">${telefono ? escapeHtml(fmtFono(telefono)) : 'Sin teléfono'}</button>
    ${email ? `<small title="${escapeHtml(email)}">${escapeHtml(email)}</small>` : ''}</div>`;
function botonesCuenta(c) {
  const wa = telefonoWa(c.telefono);
  return `${datoContacto('cuenta', c.id, c.telefono, c.email)}<button class="btn-accion ficha" onclick="abrirFicha('cuenta', ${c.id})">Ver ficha</button>
    ${wa ? `<a class="btn-accion" href="https://wa.me/${wa}?text=${encodeURIComponent(mensajeDe(c))}" target="_blank" rel="noopener" title="Abre WhatsApp con el mensaje escrito">WhatsApp</a>` : ''}
    ${c.email ? `<a class="btn-accion" href="mailto:${encodeURIComponent(c.email)}?body=${encodeURIComponent(mensajeDe(c))}" title="${escapeHtml(c.email)}">Correo</a>` : ''}
    <button class="btn-accion" onclick="abrirGuia('${c.rubro}', ${c.id})">Mensaje</button>
    <button class="btn-accion" onclick="abrirComentarios('cuenta', ${c.id})">Notas${c.historial.length ? ' (' + c.historial.length + ')' : ''}</button>
    ${esAdmin() ? `<button class="btn-accion" title="Sacar de estas listas" onclick="quitarCuenta(${c.id})">Quitar</button>` : ''}`;
}
const selectorEstado = c => esAdmin()
  ? `<select class="selectEstado" aria-label="Estado" onchange="cambiarEstadoCuenta(${c.id}, this.value)">${Object.entries(ESTADOS).map(([v, l]) => `<option value="${v}" ${c.estado === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`
  : (ESTADOS[c.estado] || escapeHtml(c.estado));
const selectorRubro = c => esAdmin()
  ? `<select class="selectEstado" aria-label="Rubro" style="border-left:4px solid ${RUBROS[c.rubro].color}" onchange="cambiarRubro(${c.id}, this.value)">${Object.entries(RUBROS).map(([v, r]) => `<option value="${v}" ${c.rubro === v ? 'selected' : ''}>${r.nombre}</option>`).join('')}</select>`
  : RUBROS[c.rubro].nombre;
const colEmpresa = { clave: 'titulo', titulo: 'Empresa', valor: c => c.titulo, clase: 'col-empresa', html: c => `<button class="enlace nombre" onclick="abrirFicha('cuenta', ${c.id})">${escapeHtml(c.titulo)}</button><small>${escapeHtml(c.contacto || c.giro || '')}</small>
  <small>${aunNoCompra(c).length ? 'Aún no compra: ' + aunNoCompra(c).join(', ').toLowerCase() : 'Compra de todo'}</small>` };
const colComunes = [
  { clave: 'prioridad', titulo: 'Prior.', valor: c => c.prioridad || 'Z', html: pildora },
  { clave: 'numCompras', titulo: 'Compras', num: true, valor: c => c.numCompras, html: c => fmtNum(c.numCompras) },
  { clave: 'montoTotal', titulo: 'Monto 12 m.', num: true, valor: c => c.montoTotal, html: c => fmtMoneda(c.montoTotal) },
  { clave: 'ultimaCompra', titulo: 'Última compra', valor: c => c.ultimaCompra, html: c => fmtFecha(c.ultimaCompra) },
];
const colAcciones = [
  { clave: 'estado', titulo: 'Estado', valor: c => ESTADOS[c.estado], html: selectorEstado },
  { clave: 'acciones', titulo: 'Contactar', clase: 'col-acciones', html: botonesCuenta },
];

// ---------------------------------------------------------------- cuentas clave y plan semanal
const isoDia = d => d.toISOString().slice(0, 10);
function lunesDe(fecha) {
  const d = new Date(Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}
const fmtDia = d => d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const porSemana = () => Number($('porSemana').value) || 5;

// Reparte las cuentas A y B sin contactar por semana. Al marcar una como contactada sale del plan y las siguientes avanzan;
// las que se contactaron esta semana descuentan del cupo de la semana.
function armarPlan() {
  const lunes = lunesDe(new Date());
  const partida = new Date(INICIO_PLAN + 'T00:00:00Z');
  const partio = lunes >= partida;
  const inicio = partio ? lunes : partida;
  const hechas = cuentas.filter(c => c.orden && c.estado !== 'sin_contactar' && c.estadoEn && new Date(c.estadoEn) >= lunes).length;
  const n = porSemana();
  const cupo = partio ? Math.max(n - hechas, 0) : n;
  cuentas.forEach(c => { c.semana = null; });
  cuentas.filter(c => c.orden && c.estado === 'sin_contactar').sort((a, b) => a.orden - b.orden).forEach((c, i) => {
    const s = i < cupo ? 0 : 1 + Math.floor((i - cupo) / n);
    const d = new Date(inicio); d.setUTCDate(d.getUTCDate() + s * 7);
    c.semana = { numero: s, fecha: isoDia(d), texto: fmtDia(d) };
    c.puesto = i;
  });
  const total = cuentas.filter(c => c.orden).length;
  const contactadas = cuentas.filter(c => c.orden && c.estado !== 'sin_contactar').length;
  $('resumenPlan').innerHTML = (partio
    ? `<b>Esta semana:</b> ${fmtNum(Math.min(hechas, n))} de ${n} contactadas.`
    : `<b>El plan parte el lunes ${fmtDia(partida)}:</b> las primeras ${n} cuentas están marcadas en la tabla.`)
    + ` En total van ${fmtNum(contactadas)} de ${fmtNum(total)} cuentas A y B.`;
}
function filtrarCuentas() {
  const pri = $('fPrioridad').value, rubro = $('fRubro').value, estado = $('fEstado').value;
  return cuentas.filter(c => enLista(c) && (!pri || (pri === 'AB' ? c.prioridad !== 'C' : c.prioridad === pri)) && (!rubro || c.rubro === rubro) && (!estado || c.estado === estado));
}
function pintarCuentas() {
  if (!cuentas) return;
  armarPlan();
  pintarTabla('cuentas');
}
const ordenPlan = c => c.semana ? c.puesto : c.orden ? 100000 + c.orden : 200000 - c.puntaje;

// ---------------------------------------------------------------- por rubro
function pintarRubros() {
  if (!cuentas) return;
  $('tarjetasRubro').innerHTML = Object.entries(RUBROS).map(([clave, r]) => {
    const del = cuentas.filter(c => c.rubro === clave);
    const lista = del.filter(enLista);
    return `<button class="rubro-card${rubroAbierto === clave ? ' active' : ''}" style="--c:${r.color}" aria-pressed="${rubroAbierto === clave}" onclick="abrirRubro('${clave}')">
      <span class="rubro-nombre">${r.nombre}</span><span class="rubro-total">${fmtNum(del.length)}</span>
      <span class="rubro-sub">${fmtNum(lista.length)} cuentas clave, ${fmtNum(lista.filter(c => c.prioridad === 'A').length)} en prioridad A</span>
      <span class="rubro-sub">Contactadas: ${fmtNum(del.filter(c => c.estado !== 'sin_contactar').length)}</span></button>`;
  }).join('');
  $('detalleRubro').style.display = rubroAbierto ? '' : 'none';
  if (!rubroAbierto) return;
  const r = RUBROS[rubroAbierto];
  $('guiaRubro').innerHTML = `<h2>${r.nombre}</h2><p class="sub">${r.porque}</p>
    <button class="btn-ghost btn-compact" onclick="abrirGuia('${rubroAbierto}')">Ver mensaje, qué ofrecer y qué preguntar</button>`;
  pintarTabla('rubro');
}
function abrirRubro(clave) {
  const cambia = rubroAbierto !== clave;
  rubroAbierto = clave;
  if (cambia) { tablas.rubro.pagina = 1; $('rubroBuscar').value = ''; }
  pintarRubros();
  if (cambia) $('detalleRubro').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------- guía de conversación
function abrirGuia(rubro, cuentaId) {
  const r = RUBROS[rubro];
  const c = cuentaId != null ? cuentas.find(x => x.id === cuentaId) : null;
  $('guiaTitulo').textContent = c ? c.titulo : r.nombre;
  $('guiaDatos').textContent = c ? [c.contacto, c.telefono, c.email, c.rut].filter(Boolean).join(' · ') : '';
  $('guiaMensaje').value = c ? mensajeDe(c) : r.mensaje.replace('[nombre]', primerNombre());
  $('guiaOfrecer').innerHTML = r.ofrecer.map(x => `<li>${x}</li>`).join('');
  $('guiaPreguntar').innerHTML = r.preguntar.map(x => `<li>${x}</li>`).join('');
  $('btnCopiarGuia').textContent = 'Copiar mensaje';
  $('modalGuiaOverlay').classList.add('open');
}
function cerrarGuia() { $('modalGuiaOverlay').classList.remove('open'); }
async function copiarGuia() {
  try { await navigator.clipboard.writeText($('guiaMensaje').value); $('btnCopiarGuia').textContent = 'Copiado'; }
  catch (err) { $('guiaMensaje').select(); $('btnCopiarGuia').textContent = 'Selecciona y copia'; }
}

// ---------------------------------------------------------------- cambios en una cuenta
const guardar = cuerpo => pedir('/api/negocio?recurso=analisis-clientes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
function repintar() { if (vistaActual === 'cuentas') pintarCuentas(); else if (vistaActual === 'rubro') pintarRubros(); else pintarCompras(); }

async function cambiarEstadoCuenta(id, estado) {
  const c = cuentas.find(x => x.id === id);
  try {
    // Una empresa puede tener más de un registro en Bsale: todos quedan con el mismo estado.
    for (const clienteId of c.ids) await guardar({ clienteId, estado });
    c.estado = estado;
    c.estadoEn = estado === 'sin_contactar' ? null : new Date().toISOString();
    compras = null;
  } catch (err) { alert(err.message); }
  repintar();
}
async function cambiarRubro(id, rubro) {
  const c = cuentas.find(x => x.id === id);
  try {
    for (const clienteId of c.ids) await guardar({ clienteId, rubro });
    c.rubro = rubro;
  } catch (err) { alert(err.message); }
  repintar();
}
async function quitarCuenta(id) {
  const c = cuentas.find(x => x.id === id);
  if (!confirm(`¿Sacar a "${c.titulo}" de estas listas? No va a volver a aparecer aunque compre de nuevo.`)) return;
  try {
    for (const clienteId of c.ids) await pedir(`/api/negocio?recurso=analisis-clientes&clienteId=${clienteId}`, { method: 'DELETE' });
    cuentas = null;
    compras = null;
    await cargarVista();
    return;
  } catch (err) { alert(err.message); }
  repintar();
}

// ---------------------------------------------------------------- notas (historial completo, no se pisa)
let notas = null;           // { tipo: 'cuenta' | 'cliente', id }
let notaEditandoId = null;

const objetivoNotas = () => !notas ? null : notas.tipo === 'cuenta' ? cuentas?.find(c => c.id === notas.id) : buscarCliente(notas.id);
function abrirComentarios(tipo, id) {
  notas = { tipo, id };
  cancelarEdicionComentario();
  const o = objetivoNotas();
  if (!o) return;
  $('modalComentariosTitulo').textContent = o.titulo || o.clienteNombre || `Cliente #${id}`;
  pintarNotas(o.historial || []);
  $('modalComentariosOverlay').classList.add('open');
}
function pintarNotas(historial) {
  $('nuevaNota').style.display = esAdmin() ? '' : 'none';
  $('modalComentariosLista').innerHTML = historial.length
    ? historial.map(h => `<div class="comentario-item"><div style="flex:1;"><div>${escapeHtml(h.comentario)}</div>
          <div class="comentario-meta">${escapeHtml(h.autor || 'Desconocido')} — ${new Date(h.creadoEn).toLocaleString('es-CL')}${h.editadoEn ? ' (editado)' : ''}</div></div>
          ${h.id != null && h.autor === nombreActual && esAdmin() ? `<button class="btn-accion" onclick="editarNota(${h.id})">Editar</button>` : ''}</div>`).join('')
    : '<p class="empty-note">Todavía no hay notas guardadas.</p>';
}
function editarNota(id) {
  const entrada = (objetivoNotas()?.historial || []).find(h => h.id === id);
  if (!entrada) return;
  notaEditandoId = id;
  $('modalComentarioNuevo').value = entrada.comentario;
  $('modalComentarioNuevo').focus();
  $('btnGuardarComentario').textContent = 'Guardar edición';
  $('btnCancelarEdicionComentario').style.display = '';
}
function cancelarEdicionComentario() {
  notaEditandoId = null;
  $('modalComentarioNuevo').value = '';
  $('btnGuardarComentario').textContent = 'Agregar nota';
  $('btnCancelarEdicionComentario').style.display = 'none';
}
async function guardarComentarioModal() {
  const texto = $('modalComentarioNuevo').value.trim();
  const o = objetivoNotas();
  if (!texto || !o) return;
  const entrada = (o.historial || []).find(h => h.id === notaEditandoId);
  const clienteId = entrada?.clienteId ?? (notas.tipo === 'cuenta' ? o.id : o.clienteId);
  try {
    const data = await guardar({ clienteId, comentario: texto, ...(notaEditandoId ? { comentarioId: notaEditandoId } : {}) });
    if (entrada) { entrada.comentario = texto; entrada.editadoEn = new Date().toISOString(); }
    else o.historial = [{ id: data.id, clienteId, comentario: texto, autor: nombreActual, creadoEn: new Date().toISOString(), editadoEn: null }, ...(o.historial || [])];
    o.comentario = o.historial[0]?.comentario || null;
    if (notas.tipo === 'cuenta') compras = null; else cuentas = null;
    cancelarEdicionComentario();
    pintarNotas(o.historial);
    pintarFicha();
    if (vistaActual !== 'compras') repintar(); else pintarTabla('compras');
  } catch (err) { alert(err.message); }
}
function cerrarModalComentarios() { $('modalComentariosOverlay').classList.remove('open'); }

// ---------------------------------------------------------------- ficha del cliente (contacto y facturas, leídos de Bsale al abrirla)
const fichas = new Map(); // ids -> datos ya leídos en esta visita
let fichaAbierta = null;  // { tipo, id, clave, ids }

const enlaceExterno = (url, texto) => /^https?:\/\//i.test(url || '') ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${texto}</a>` : vacio;
const enlaceTel = t => t ? `<a href="tel:+${telefonoWa(t)}">${escapeHtml(fmtFono(t))}</a>` : vacio;
const enlaceCorreo = e => e ? `<a href="mailto:${encodeURIComponent(e)}">${escapeHtml(e)}</a>` : vacio;
const tablaFicha = (encabezados, filas) => `<div class="tabla-wrap"><table><thead><tr>${encabezados.map(([t, num]) => `<th${num ? ' class="amount"' : ''}>${t}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`;
const celdaFecha = f => `<td data-valor="${escapeHtml(f || '')}">${fmtFecha(f)}</td>`;
const celdaNum = (n, texto) => `<td class="amount" data-valor="${Math.round(n || 0)}">${texto ?? fmtNum(n)}</td>`;

function abrirFicha(tipo, id) {
  const o = tipo === 'cuenta' ? cuentas?.find(c => c.id === id) : buscarCliente(id);
  if (!o) return;
  const ids = o.ids || [o.clienteId];
  fichaAbierta = { tipo, id, clave: ids.join(','), ids };
  $('fichaTitulo').textContent = o.titulo || o.empresa || o.clienteNombre || `Cliente #${id}`;
  $('modalFichaOverlay').classList.add('open');
  $('modalFichaOverlay').querySelector('.modal-box').scrollTop = 0;
  pintarFicha();
  if (!fichas.has(fichaAbierta.clave)) cargarFicha(fichaAbierta);
}
async function cargarFicha(pedida) {
  try {
    const data = await pedir(`/api/negocio?recurso=analisis-clientes&vista=ficha&ids=${pedida.clave}`);
    if (!data.avisos.length) fichas.set(pedida.clave, data);
    if (fichaAbierta === pedida) pintarFicha(data);
  } catch (err) {
    if (fichaAbierta === pedida) $('fichaCuerpo').innerHTML = `<p class="empty-note">No se pudo cargar la ficha: ${escapeHtml(err.message)} <button class="btn-accion" onclick="abrirFicha('${pedida.tipo}', ${pedida.id})">Reintentar</button></p>`;
  }
}
function cerrarFicha() { fichaAbierta = null; $('modalFichaOverlay').classList.remove('open'); }

function pintarFicha(recien) {
  if (!fichaAbierta) return;
  const { tipo, id, clave } = fichaAbierta;
  const o = tipo === 'cuenta' ? cuentas?.find(c => c.id === id) : buscarCliente(id);
  if (!o) return cerrarFicha();
  const f = recien || fichas.get(clave);
  const clientes = f?.clientes || [];
  // Una empresa repetida en Bsale trae los mismos datos varias veces.
  const sinRepetir = lista => [...new Map(lista.map(x => [JSON.stringify(x).toLowerCase(), x])).values()];
  const primero = campo => clientes.map(c => c[campo]).find(Boolean) || '';
  // Cada registro de Bsale es además una persona con quien se puede hablar.
  const contactos = sinRepetir([
    ...(clientes.length > 1 ? clientes.filter(c => c.nombre && (c.email || c.telefono)).map(c => ({ nombre: c.nombre, email: c.email, telefono: c.telefono })) : []),
    ...clientes.flatMap(c => c.contactos),
  ]);
  const telefono = primero('telefono') || o.telefono || contactos.map(c => c.telefono).find(Boolean) || '';
  const email = primero('email') || o.email || contactos.map(c => c.email).find(Boolean) || '';
  const rubro = o.rubro ? RUBROS[o.rubro].nombre : '';
  $('fichaSub').textContent = [rubro, o.prioridad ? 'Prioridad ' + o.prioridad : '', ESTADOS[o.estado] || ''].filter(Boolean).join(' · ');

  const wa = telefonoWa(telefono);
  const mensaje = tipo === 'cuenta' ? mensajeDe(o) : '';
  $('fichaAcciones').innerHTML = `
    ${wa ? `<a class="btn-accion" href="https://wa.me/${wa}${mensaje ? '?text=' + encodeURIComponent(mensaje) : ''}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
    ${wa ? `<a class="btn-accion" href="tel:+${wa}">Llamar</a>` : ''}
    ${email ? `<a class="btn-accion" href="mailto:${encodeURIComponent(email)}${mensaje ? '?body=' + encodeURIComponent(mensaje) : ''}">Correo</a>` : ''}
    ${tipo === 'cuenta' ? `<button class="btn-accion" onclick="abrirGuia('${o.rubro}', ${o.id})">Mensaje sugerido</button>` : ''}
    <button class="btn-accion" onclick="abrirComentarios('${tipo}', ${id})">Notas${o.historial.length ? ' (' + o.historial.length + ')' : ''}</button>
    ${f?.whatsapp ? `<a class="btn-accion" href="clientes-whatsapp.html?abrirConversacion=${f.whatsapp.conversacionId}" target="_blank" rel="noopener">Chat en el ERP (${fmtFecha(f.whatsapp.fecha)})</a>` : ''}`;

  const datos = [
    ['RUT', escapeHtml(primero('rut') || o.rut || '')], ['Razón social', escapeHtml(primero('razonSocial') || o.titulo || o.empresa || '')], ['Giro', escapeHtml(primero('giro') || o.giro || '')],
    ['Dirección', escapeHtml(primero('direccion'))], ['Comuna', escapeHtml(primero('comuna') || o.comuna || '')], ['Ciudad', escapeHtml(primero('ciudad'))],
    ['Teléfono', telefono ? enlaceTel(telefono) : ''], ['Correo', email ? enlaceCorreo(email) : ''],
    ['Sitio web probable', (f?.sitios || []).map(d => enlaceExterno('https://' + d, escapeHtml(d))).join(', ')],
    ['Contacto principal', escapeHtml(o.contacto || primero('nombre') || o.clienteNombre || '')],
    ...sinRepetir(clientes.flatMap(c => c.atributos)).map(a => [escapeHtml(a.nombre), escapeHtml(a.valor)]),
    ['Nota en Bsale', escapeHtml(primero('nota'))],
  ];
  let html = `<div class="ficha-datos">${datos.map(([k, v]) => `<div><span>${k}</span><b>${v || '—'}</b></div>`).join('')}</div>`;
  if (!f) { $('fichaCuerpo').innerHTML = html + '<p class="empty-note">Leyendo facturas y contactos en Bsale...</p>'; return; }

  if (f.avisos.length) html = `<p class="ficha-aviso">${f.avisos.map(escapeHtml).join(' ')} <button class="btn-accion" onclick="abrirFicha('${tipo}', ${id})">Reintentar</button></p>` + html;

  if (contactos.length) html += `<h4>Personas de contacto</h4>` + tablaFicha([['Nombre'], ['Correo'], ['Teléfono']],
    contactos.map(c => `<tr><td>${dato(c.nombre)}</td><td>${enlaceCorreo(c.email)}</td><td>${enlaceTel(c.telefono)}</td></tr>`));
  const direcciones = sinRepetir(clientes.flatMap(c => c.direcciones));
  if (direcciones.length) html += `<h4>Direcciones</h4>` + tablaFicha([['Nombre'], ['Dirección'], ['Comuna'], ['Ciudad']],
    direcciones.map(d => `<tr><td>${dato(d.nombre)}</td><td>${dato(d.direccion)}</td><td>${dato(d.comuna)}</td><td>${dato(d.ciudad)}</td></tr>`));

  const r = f.resumen;
  const notasCredito = f.documentos.filter(d => d.nc);
  html += `<h4>Resumen de compras (últimos ${r.anios} años, con IVA)</h4>`;
  if (!f.documentos.length) html += '<p class="empty-note">No hay facturas ni boletas en Bsale para este cliente en ese período.</p>';
  else {
    html += `<div class="ficha-cifras"><div><span>Facturas y boletas</span><b>${fmtNum(r.compras)}</b></div><div><span>Total comprado</span><b>${fmtMoneda(r.total)}</b>${notasCredito.length ? `<small>Ya descontadas ${fmtNum(notasCredito.length)} notas de crédito por ${fmtMoneda(-notasCredito.reduce((t, d) => t + d.monto, 0))}</small>` : ''}</div>
      <div><span>Primera compra</span><b>${fmtFecha(r.primera)}</b></div><div><span>Última compra</span><b>${fmtFecha(r.ultima)}</b></div></div>`;
    html += tablaFicha([['Categoría'], ['Unidades', true], ['Monto', true]],
      r.categorias.map(c => `<tr><td>${escapeHtml(c.nombre)}</td>${celdaNum(c.unidades)}${celdaNum(c.monto, fmtMoneda(c.monto))}</tr>`));
    html += `<h4>Productos que ha comprado (${fmtNum(r.productos.length)})</h4>` + tablaFicha([['Producto'], ['Categoría'], ['Unidades', true], ['Veces', true], ['Última'], ['Monto', true]],
      r.productos.map(p => `<tr><td>${escapeHtml(p.nombre)}<small>${escapeHtml([p.sku, p.detalle].filter(Boolean).join(' · '))}</small></td><td>${escapeHtml(p.categoria)}</td>
        ${celdaNum(p.unidades)}${celdaNum(p.veces)}${celdaFecha(p.ultima)}${celdaNum(p.monto, fmtMoneda(p.monto))}</tr>`));
    html += `<h4>${notasCredito.length ? 'Facturas, boletas y notas de crédito' : 'Facturas y boletas'} (${fmtNum(f.documentos.length)})</h4>` + tablaFicha([['Fecha'], ['Documento'], ['N°', true], ['Productos'], ['Monto', true], ['Bsale']],
      f.documentos.map(d => `<tr>${celdaFecha(d.fecha)}<td>${escapeHtml(d.tipo)}</td>${celdaNum(Number(d.numero), escapeHtml(d.numero))}
        <td class="ficha-lineas">${d.productos.map(p => `<div>${fmtNum(Math.abs(p.unidades))} × ${escapeHtml(p.nombre)}</div>`).join('') || vacio}</td>
        ${celdaNum(d.monto, fmtMoneda(d.monto))}<td>${enlaceExterno(d.url, 'Ver documento')}</td></tr>`));
  }
  if (f.cotizaciones.length) html += `<h4>Cotizaciones (${fmtNum(f.cotizaciones.length)})</h4>` + tablaFicha([['Fecha'], ['N°', true], ['Vendedor'], ['Estado'], ['Monto', true], ['Bsale']],
    f.cotizaciones.map(c => `<tr>${celdaFecha(c.fecha)}${celdaNum(Number(c.numero), escapeHtml(c.numero || '—'))}<td>${dato(c.vendedor)}</td><td>${escapeHtml(String(c.estado || '').replace(/_/g, ' '))}</td>
      ${celdaNum(c.monto, fmtMoneda(c.monto))}<td>${enlaceExterno(c.url, 'Ver cotización')}</td></tr>`));
  if (f.tickets.length) html += `<h4>Tickets y servicio técnico (${fmtNum(f.tickets.length)})</h4>` + tablaFicha([['Fecha'], ['N°', true], ['Tipo'], ['Asunto'], ['Estado']],
    f.tickets.map(t => `<tr>${celdaFecha(t.creado)}<td class="amount"><a href="tickets.html#t=${t.id}" target="_blank" rel="noopener">#${t.numero}</a></td><td>${escapeHtml(String(t.tipo || '').replace(/_/g, ' '))}</td><td>${dato(t.asunto)}</td><td>${escapeHtml(String(t.estado || '').replace(/_/g, ' '))}</td></tr>`));
  $('fichaCuerpo').innerHTML = html;
}

// ---------------------------------------------------------------- por cantidad de compras
const SEGMENTOS = { ocasionales: 'Ocasionales (1 compra)', recurrentes: 'Recurrentes (2 compras)', pro: 'Pro (3+ compras)' };
function pintarCompras() {
  if (!compras) return;
  if (!compras.totalClientes) {
    $('wrapResumenCompras').innerHTML = '<p class="empty-note">Todavía no hay datos sincronizados.</p>';
    return;
  }
  $('wrapResumenCompras').innerHTML = `<div class="grid">
    <div class="card"><div class="lbl">Clientes con compras (12 meses)</div><div class="big">${fmtNum(compras.totalClientes)}</div></div>
    ${Object.entries(SEGMENTOS).map(([clave, titulo]) => `<div class="card clicable${clave === 'recurrentes' ? ' destacada' : clave === 'pro' ? ' pro' : ''}" onclick="mostrarDetalle('${clave}')">
      <div class="lbl">${titulo}</div><div class="big">${fmtNum(compras[clave].cantidad)}</div><div class="pct">${compras[clave].porcentaje}%</div><div class="ver-detalle">Ver clientes →</div></div>`).join('')}
  </div>`;
  $('seccionDetalle').style.display = segmento ? '' : 'none';
  if (!segmento) return;
  $('detalleTitulo').textContent = SEGMENTOS[segmento];
  pintarTabla('compras');
}
function mostrarDetalle(clave) {
  const cambia = segmento !== clave;
  segmento = clave;
  if (cambia) { tablas.compras.pagina = 1; $('comprasBuscar').value = ''; }
  pintarCompras();
  if (cambia) $('seccionDetalle').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function cerrarDetalle() { segmento = null; $('seccionDetalle').style.display = 'none'; }
function buscarCliente(clienteId) {
  for (const clave of Object.keys(SEGMENTOS)) {
    const c = compras?.[clave]?.clientes.find(x => x.clienteId === clienteId);
    if (c) return c;
  }
  return null;
}
async function cambiarEstadoAnalisis(clienteId, estado) {
  try {
    await guardar({ clienteId, estado });
    const c = buscarCliente(clienteId);
    if (c) c.estado = estado;
    cuentas = null;
  } catch (err) { alert(err.message); pintarTabla('compras'); }
}
async function eliminarClienteAnalisis(clienteId) {
  const nombre = buscarCliente(clienteId)?.clienteNombre || `Cliente #${clienteId}`;
  if (!confirm(`¿Sacar a "${nombre}" del análisis? No va a volver a aparecer aunque compre de nuevo, salvo que lo saques de la lista de exclusión.`)) return;
  try {
    await pedir(`/api/negocio?recurso=analisis-clientes&clienteId=${clienteId}`, { method: 'DELETE' });
    compras = null; cuentas = null;
    await cargarCompras();
  } catch (err) { alert(err.message); }
}

// ---------------------------------------------------------------- sincronización con Bsale
function mostrarSincronizacion(sync) {
  const fecha = sync?.ultima_pasada_completa_en;
  $('ultimaSync').textContent = fecha ? `Última sincronización completa: ${new Date(fecha).toLocaleString('es-CL')}.` : 'Todavía no hay una sincronización completa.';
  if (!esAdmin() || autoSincronizacionIntentada) return;
  autoSincronizacionIntentada = true;
  // Sola al abrir la página si la última pasada completa tiene 12 horas o más.
  if (!sincronizando && Date.now() - (fecha ? new Date(fecha).getTime() : 0) >= 12 * 60 * 60 * 1000) iniciarSincronizacion();
}
async function iniciarSincronizacion() {
  if (sincronizando) return;
  sincronizando = true;
  $('btnSincronizar').disabled = true;
  $('syncStatus').className = '';
  $('syncStatus').textContent = 'Sincronizando con Bsale...';
  try {
    let completo = false;
    while (!completo) {
      const data = await pedir('/api/negocio?recurso=sync-analisis', { method: 'POST' });
      completo = data.completo;
      const pct = data.totalDocumentos ? ` — ${Math.round(data.offsetActual / data.totalDocumentos * 100)}%` : '';
      $('syncStatus').textContent = completo ? 'Sincronización completa.' : `Sincronizando...${pct} (${fmtNum(data.offsetActual)}${data.totalDocumentos ? ' de ' + fmtNum(data.totalDocumentos) : ''} documentos revisados)`;
    }
    cuentas = null; compras = null;
    await cargarVista();
  } catch (err) {
    $('syncStatus').className = 'err';
    $('syncStatus').textContent = 'Error: ' + err.message;
  } finally {
    sincronizando = false;
    $('btnSincronizar').disabled = false;
  }
}

// ---------------------------------------------------------------- inicio
function prepararPantalla() {
  const opciones = obj => Object.entries(obj).map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  $('panel-cuentas').querySelector('.zona-tabla').innerHTML = barraTabla('cuentas', `
    <select id="fPrioridad" aria-label="Prioridad" onchange="buscarEnTabla('cuentas')"><option value="">Todas las prioridades</option><option value="AB">A y B (plan)</option><option value="A">Solo A</option><option value="B">Solo B</option><option value="C">Solo C</option></select>
    <select id="fRubro" aria-label="Rubro" onchange="buscarEnTabla('cuentas')"><option value="">Todos los rubros</option>${opciones(Object.fromEntries(Object.entries(RUBROS).map(([k, r]) => [k, r.nombre])))}</select>
    <select id="fEstado" aria-label="Estado" onchange="buscarEnTabla('cuentas')"><option value="">Todos los estados</option>${opciones(ESTADOS)}</select>
    <label class="por-semana">Por semana <select id="porSemana" onchange="cambiarPorSemana(this.value)"><option>3</option><option selected>5</option><option>8</option><option>10</option></select></label>`);
  $('zonaRubro').innerHTML = barraTabla('rubro');
  $('zonaCompras').innerHTML = barraTabla('compras');
  try { const n = localStorage.getItem('clientesPorSemana'); if (n) $('porSemana').value = n; } catch (err) { /* almacenamiento bloqueado */ }

  const textoCuenta = c => `${c.titulo} ${c.contacto} ${c.giro} ${c.comuna}`;
  crearTabla('cuentas', {
    orden: 'semana', filas: filtrarCuentas, buscar: textoCuenta, vacia: 'No hay cuentas con esos filtros.',
    claseFila: c => c.semana?.numero === 0 ? 'fila-semana' : '',
    columnas: [{ clave: 'semana', titulo: 'Semana del', valor: ordenPlan, html: c => c.semana ? c.semana.texto : vacio }, colEmpresa,
      { clave: 'rubro', titulo: 'Rubro', valor: c => RUBROS[c.rubro].nombre, html: selectorRubro }, ...colComunes, ...colAcciones],
  });
  crearTabla('rubro', {
    orden: 'montoTotal', asc: false, filas: () => cuentas.filter(c => c.rubro === rubroAbierto), buscar: textoCuenta, vacia: 'No hay empresas en este rubro.',
    columnas: [colEmpresa, ...colComunes, ...colAcciones, { clave: 'rubro', titulo: 'Cambiar rubro', html: selectorRubro }],
  });

  const monto = (clave, titulo) => ({ clave, titulo, num: true, valor: c => c[clave], html: c => c[clave] ? fmtMoneda(c[clave]) : vacio });
  crearTabla('compras', {
    orden: 'montoTotal', asc: false, filas: () => compras?.[segmento]?.clientes || [], buscar: c => `${c.empresa || ''} ${c.clienteNombre || ''}`, vacia: 'Sin clientes en este grupo.',
    columnas: [
      { clave: 'empresa', titulo: 'Nombre empresa', valor: c => c.empresa || '', html: c => dato(c.empresa) },
      { clave: 'clienteNombre', titulo: 'Cliente', valor: c => c.clienteNombre || '', html: c => `<button class="enlace nombre" onclick="abrirFicha('cliente', ${c.clienteId})">${escapeHtml(c.clienteNombre || `Cliente #${c.clienteId}`)}</button>` },
      { clave: 'rut', titulo: 'RUT', valor: c => c.rut || '', html: c => dato(c.rut) },
      { clave: 'numCompras', titulo: 'N° compras', num: true, valor: c => c.numCompras, html: c => fmtNum(c.numCompras) },
      monto('montoTotal', 'Monto total'), monto('montoCargadores', 'Cargadores'), monto('montoBaterias', 'Baterías'), monto('montoPantallas', 'Pantallas'), monto('montoServicios', 'Servicios'),
      { clave: 'ultimaCompra', titulo: 'Última compra', valor: c => c.ultimaCompra || '', html: c => fmtFecha(c.ultimaCompra) },
      { clave: 'acciones', titulo: 'Contactar', clase: 'col-acciones', html: c => `${datoContacto('cliente', c.clienteId, c.telefono, c.email)}<button class="btn-accion ficha" onclick="abrirFicha('cliente', ${c.clienteId})">Ver ficha</button>
          ${telefonoWa(c.telefono) ? `<a class="btn-accion" href="https://wa.me/${telefonoWa(c.telefono)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
          ${c.email ? `<a class="btn-accion" href="mailto:${encodeURIComponent(c.email)}" title="${escapeHtml(c.email)}">Correo</a>` : ''}
          <button class="btn-accion" onclick="abrirComentarios('cliente', ${c.clienteId})">Notas${c.historial.length ? ' (' + c.historial.length + ')' : ''}</button>
          ${esAdmin() ? `<button class="btn-accion" onclick="eliminarClienteAnalisis(${c.clienteId})">Quitar</button>` : ''}` },
      { clave: 'estado', titulo: 'Estado', valor: c => ESTADOS[c.estado] || '', html: c => esAdmin()
        ? `<select class="selectEstado" aria-label="Estado" onchange="cambiarEstadoAnalisis(${c.clienteId}, this.value)">${Object.entries(ESTADOS).map(([v, l]) => `<option value="${v}" ${c.estado === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`
        : (ESTADOS[c.estado] || escapeHtml(c.estado)) },
    ],
  });
}
function cambiarPorSemana(n) {
  try { localStorage.setItem('clientesPorSemana', n); } catch (err) { /* almacenamiento bloqueado */ }
  pintarCuentas();
}

async function cargarSesionUsuario() {
  try {
    const res = await fetch('/api/auth-session');
    if (!res.ok) return;
    const u = await res.json();
    rolActual = u.rol;
    nombreActual = u.nombre || u.email || '';
    $('userBox').innerHTML = `<span>Hola, <b>${escapeHtml(nombreActual)}</b></span>`;
    aplicarRestriccionesUsuario(u.rol);
    aplicarRestriccionPaginas(u.paginas);
    if (u.rol === 'admin') {
      const nav = $('navUsuarios');
      if (nav) nav.style.display = '';
      $('btnSincronizar').style.display = '';
    }
    cargarVista();
  } catch (err) { /* silencioso */ }
}
async function cerrarSesion() {
  await fetch('/api/auth-session', { method: 'DELETE' });
  location.href = '/login.html';
}

prepararPantalla();
cargarSesionUsuario();
