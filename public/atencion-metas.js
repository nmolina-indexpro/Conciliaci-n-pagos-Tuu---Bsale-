// /public/atencion-metas.js
// Metas por agregados de "Atención en mesón": cierre de la venta en la pestaña Atención, pestañas «Mi mes» y «Configurar». Cálculo en atencion-calculo.js;
// se guarda y se verifica contra Bsale en lib/atencion-metas.js. Lo usa atencion-meson.js a través de window.METAS_UI.
(function () {
  const A = window.ATENCION;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NOMBRE_TIPO = { cargador: 'cargador', bateria: 'batería', pantalla: 'pantalla' };
  const ESTADOS = { confirmado: 'Confirmado', por_confirmar: 'Por confirmar', devuelto: 'Devuelto', no_esta: 'No está en el documento', cotizado: 'Cotizado' };
  const DOCUMENTOS = { boleta: 'Boleta', factura: 'Factura', cotizacion: 'Cotización' };
  // actual = mes en curso (lo usa la caja de la atención); vista = mes que se está mirando en «Mi mes».
  const S = { actual: null, vista: null, ocupado: false, manual: false, doc: { tipo: 'boleta', numero: '' },modelo: { marca: '', modelo: '', cargador: '', bateria: '', pantalla: '' }, aviso: '', config: null };
  let cambiar = () => {}; // atencion-meson.js: volver a pintar la atención

  async function api(accion, { query = '', cuerpo, recurso = 'atencion-meson' } = {}) {
    const url = `/api/negocio?recurso=${recurso}${accion ? '&accion=' + accion : ''}${query}`;
    try {
      const res = await fetch(url, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) } : undefined);
      const j = await res.json().catch(() => ({ error: 'El servidor no respondió como se esperaba.' }));
      if (!res.ok && !j.error) j.error = 'Error ' + res.status;
      return j;
    } catch { return { error: 'No hay conexión. Intenta de nuevo.' }; }
  }

  const config = () => S.actual?.config || A.CONFIG_METAS;
  const esActual = (r) => r.mes === r.hoy.slice(0, 7);
  function guardar(r) { if (esActual(r)) S.actual = r; if (!S.vista || S.vista.mes === r.mes) S.vista = r; }
  const yo = (datos) => datos?.vendedores.find((v) => v.nombre === datos.yo)
    || { atenciones: 0, conAgregado: 0, confirmados: 0, porConfirmar: 0, porAgregado: 0, bono: 0, bonoModelos: 0, total: 0, nivel: null, modelos: { completos: [], porAprobar: [], aMedias: [] } };

  async function cargar(mes) {
    const r = await api('metas', { query: mes ? '&mes=' + mes : '' });
    if (r.error) return r;
    if (mes) S.vista = r;
    guardar(r);
    return r;
  }

  const conComa = (n) => String(n).replace('.', ',');
  const resumenTarifas = (cfg) => A.tarifas(cfg).map((t) => `${t.clave === 'otros' ? 'lo demás' : t.clave === 'daxis' ? 'Daxis' : t.nombre.toLowerCase()} ${conComa(t.porcentaje)}%`).join(' · ');

  // ── Pestaña Atención: la caja «Esta atención» ───────────────────
  const itemsDe = (lista) => lista.map((x) => { const [tipo, sku] = x.id.split('|'); return { tipo, sku, nombre: x.nombre, precio: x.precio }; });

  function progreso(cantidad, niveles) {
    const sig = A.siguienteNivel(niveles, cantidad), nivel = A.nivelDe(niveles, cantidad);
    if (!sig) return `<div class="barra"><i style="width:100%"></i></div><div class="nota-ficha">Nivel máximo: ${esc(nivel?.n || '')}.</div>`;
    const falta = sig.min - cantidad;
    return `<div class="barra"><i style="width:${Math.min(100, Math.round((cantidad / sig.min) * 100))}%"></i></div>
      <div class="nota-ficha">${nivel ? esc(nivel.n) + ' alcanzado. ' : ''}Te ${falta === 1 ? 'falta 1 agregado' : `faltan ${falta} agregados`} para ${esc(sig.n)} (${A.pesos(sig.bono)}).</div>`;
  }

  function agregadosDeHoy() {
    const d = S.actual;
    if (!d) return 0;
    return d.atenciones.filter((a) => a.vendedor === d.yo && a.fecha === d.hoy).flatMap((a) => a.items).filter((i) => !i.base && (i.estado === 'confirmado' || i.estado === 'por_confirmar')).length;
  }

  function cajaLista(E) {
    const cfg = config(), items = itemsDe(E.lista), pidio = E.vino;
    const marcados = pidio && items.length ? A.marcarPedido(items, pidio) : items;
    const extras = pidio ? marcados.filter((i) => !i.base) : [];
    const ganaDe = (i) => A.comision(i.precio, A.porcentajeDe(i, cfg));
    const ganas = extras.reduce((a, i) => a + ganaDe(i), 0);
    const total = E.lista.reduce((a, x) => a + x.precio, 0);
    const lineas = marcados.map((i, n) => {
      const x = E.lista[n], imagen = E.detalles?.[x.id]?.imagen;
      return `<div class="linea">${/^https:\/\//i.test(imagen || '') ? `<img src="${esc(imagen)}" alt="">` : '<i class="sin-foto-mini"></i>'}<div>${esc(i.nombre)}${pidio ? (i.base ? '<small>lo que pidió</small>' : `<small class="gana">agregado · ${conComa(A.porcentajeDe(i, cfg))}% = +${A.pesos(ganaDe(i))}</small>`) : ''}</div><span>${A.pesos(i.precio)}</span><button type="button" class="quitar" data-quitar="${esc(x.id)}" aria-label="Quitar ${esc(i.nombre)}">×</button></div>`;
    }).join('');
    const notas = [E.lista.some((x) => x.id.startsWith('pantalla|')) && 'La instalación de la pantalla es gratis.', E.lista.some((x) => x.id.startsWith('bateria|')) && 'Instalación de batería: confirmar el precio.'].filter(Boolean);
    const hechos = yo(S.actual).confirmados;
    return `<div class="panel ficha"><h3>Esta atención</h3>${lineas || '<div class="nota-ficha">Todavía no hay productos. Usa «Agregar» o el buscador de la tienda.</div>'}
      <div class="total"><span>Total</span><span>${A.pesos(total)}</span></div>
      ${ganas ? `<div class="ganas"><span>Ganas al confirmarse</span><b>${A.pesos(ganas)}</b></div>
        <div class="nota-ficha"><b>Cómo se calcula:</b> cada agregado paga un porcentaje de lo cobrado: ${esc(resumenTarifas(cfg))}. Lo que el cliente vino a buscar no suma. Se confirma con la boleta o factura de Bsale, del mismo día o de los 7 siguientes. El bono por nivel va aparte.</div>` : ''}
      ${progreso(hechos, cfg.niveles)}
      <div class="nota-ficha">Hoy: ${agregadosDeHoy()} de ${cfg.metaDia} agregados.</div>
      ${notas.map((t) => `<div class="nota-ficha">${esc(t)}</div>`).join('')}
      ${!pidio ? '<div class="nota-ficha falta">Marca arriba qué vino a buscar el cliente.</div>' : ''}
      ${E.datos?.ficha ? '<div class="acciones"><button type="button" class="btn-ghost" data-hoja="1">Hoja para el cliente</button></div>'
        : E.lista.length ? '<div class="nota-ficha">Para entregar la hoja de repuestos, escribe qué equipo es.</div>' : ''}
      <div class="acciones"><button type="button" class="btn-primary" data-emitir="1"${!pidio || !items.length || S.ocupado ? 'disabled' : ''}>Emitir boleta, factura o cotización</button></div>
      <details class="manual" ${S.manual ? 'open' : ''}><summary>Ya lo emití en Bsale</summary>
        <div class="doc"><select id="docTipo" aria-label="Tipo de documento"><option value="boleta">Boleta</option><option value="factura" ${S.doc.tipo === 'factura' ? 'selected' : ''}>Factura</option></select>
          <input id="docNumero" inputmode="numeric" maxlength="10" placeholder="N°" aria-label="Número del documento" value="${esc(S.doc.numero)}"></div>
        <div class="nota-ficha">Sin número queda «por confirmar»: lo completas después en «Mi mes».</div>
        <div class="acciones"><button type="button" class="btn-ghost" data-venta="1" ${!pidio || !items.length || S.ocupado ? 'disabled' : ''}>Registrar venta</button></div>
      </details>
      <div class="acciones"><button type="button" class="btn-ghost" data-nocompro="1" ${S.ocupado ? 'disabled' : ''}>No compró</button></div>
      <button type="button" class="btn-link" data-nueva="1">Limpiar y empezar de nuevo</button></div>`;
  }

  // Registra la venta (o la atención sin compra). Devuelve { mensaje } o { error }.
  async function registrar(E, sinCompra) {
    S.ocupado = true; cambiar();
    const antes = yo(S.actual).porAgregado;
    const cuerpo = { equipo: E.datos?.modelo, pidio: E.vino || null };
    if (!sinCompra) Object.assign(cuerpo, { items: itemsDe(E.lista), doc: { ...S.doc } });
    const r = await api(sinCompra ? 'sin-compra' : 'venta', { cuerpo });
    S.ocupado = false;
    if (r.error) { cambiar(); return { error: r.error }; }
    guardar(r);
    const sumado = yo(r).porAgregado - antes;
    const conDoc = !sinCompra && S.doc.numero.trim();
    S.doc = { tipo: 'boleta', numero: '' };
    return { mensaje: sinCompra ? 'Atención registrada sin compra.' : r.aviso || (conDoc ? `Venta confirmada en Bsale.${sumado > 0 ? ` Sumaste ${A.pesos(sumado)}.` : ''}` : 'Venta registrada: queda por confirmar en «Mi mes».') };
  }

  // ── Pestaña «Mi mes» ────────────────────────────────────────────
  const cifra = (titulo, valor, detalle) => `<div class="cifra"><span class="lbl">${titulo}</span><b>${valor}</b>${detalle ? `<small>${detalle}</small>` : ''}</div>`;

  function niveles(mio, cfg) {
    return `<div class="niveles">${[...cfg.niveles].sort((a, b) => a.min - b.min).map((n) => `<div class="nivel ${mio.confirmados >= n.min ? 'logrado' : ''}">
      <h3>${esc(n.n)}</h3><span class="precio">${A.pesos(n.bono)}</span><div>${n.min} agregados${n.ben ? ' · ' + esc(n.ben) : ''}</div><small>${mio.confirmados >= n.min ? 'Logrado' : `${mio.confirmados} de ${n.min}`}</small></div>`).join('')}</div>
      <div class="nota-ficha">No se acumulan: se paga el nivel más alto que alcances en el mes.</div>`;
  }

  function modelos(mio, cfg) {
    const m = mio.modelos, hechos = m.completos.length, meta = cfg.modelos.meta;
    const lista = [
      ...m.aMedias.map((x) => `<li><b>${esc(x.modelo)}</b>: falta ${x.faltan.map((f) => NOMBRE_TIPO[f]).join(' y ')}</li>`),
      ...m.porAprobar.map((x) => `<li><b>${esc(x.modelo)}</b>: completo, por aprobar en <a href="modelos-compatibles.html">Modelos compatibles</a></li>`),
    ].join('');
    return `<div class="panel"><h3>Modelos nuevos</h3>
      <div class="barra"><i style="width:${Math.min(100, Math.round((hechos / meta) * 100))}%"></i></div>
      <div class="nota-ficha">${hechos} de ${meta} modelos con cargador, batería y pantalla aprobados · bono ${A.pesos(cfg.modelos.bono)}${hechos >= meta ? ' (logrado)' : ''} · ${m.porAprobar.length} por aprobar · ${m.aMedias.length} a medias</div>
      ${lista ? `<ul class="lista">${lista}</ul>` : ''}
      <form id="formModelo" class="modelo-nuevo">
        ${['marca', 'modelo', 'cargador', 'bateria', 'pantalla'].map((k) => `<div><label class="lbl" for="mn-${k}">${k === 'marca' ? 'Marca' : k === 'modelo' ? 'Modelo' : (k === 'bateria' ? 'Batería' : k[0].toUpperCase() + k.slice(1)) + ' (SKU o enlace)'}</label>
          <input id="mn-${k}" data-modelo-campo="${k}" maxlength="${k === 'marca' || k === 'modelo' ? 60 : 300}" value="${esc(S.modelo[k])}"></div>`).join('')}
        <button type="submit" class="btn-primary" ${S.ocupado ? 'disabled' : ''}>Enlazar modelo</button>
      </form>
      <div class="nota-ficha" id="avisoModelo" role="status">${esc(S.aviso)}</div></div>`;
  }

  function tablaEquipo(d) {
    if (!d.vendedores.length) return '';
    const filas = d.vendedores.map((v) => `<tr><td>${esc(v.nombre)}</td><td class="num">${v.atenciones}</td><td class="num">${v.atenciones ? Math.round((v.conAgregado / v.atenciones) * 100) : 0}%</td><td class="num">${v.confirmados}</td><td class="num">${v.modelos.completos.length}</td>
      <td class="num">${A.pesos(v.porAgregado)}</td><td class="num">${A.pesos(v.bono + v.bonoModelos)}</td><td class="num"><b>${A.pesos(v.total)}</b></td></tr>`).join('');
    return `<div class="panel"><h3>Por persona</h3><div class="scroll"><table><thead><tr><th>Persona</th><th class="num">Atenciones</th><th class="num">Con agregado</th><th class="num">Agregados</th><th class="num">Modelos</th><th class="num">Por agregados</th><th class="num">Bonos</th><th class="num">Total</th></tr></thead><tbody>${filas}</tbody></table></div></div>`;
  }

  function filaAtencion(a, cfg) {
    const extras = a.items.filter((i) => !i.base);
    const gana = extras.reduce((t, i) => t + (i.estado === 'confirmado' ? A.comision(i.monto, A.porcentajeDe(i, cfg)) : 0), 0);
    const detalle = a.estado === 'sin_compra' ? 'No compró' : a.items.map((i) => `${esc(i.nombre)}${i.base ? ' <small>pedido</small>' : ` <small class="e-${i.estado}">${ESTADOS[i.estado] || ''}</small>`}`).join('<br>');
    // Una cotizada puede haber comprado después: se confirma con su boleta o factura igual que una pendiente.
    const confirmar = a.estado === 'pendiente' || a.estado === 'cotizada' ? `<div class="doc"><select data-doc-tipo="${a.id}" aria-label="Tipo de documento"><option value="boleta">Boleta</option><option value="factura">Factura</option></select><input data-doc-num="${a.id}" inputmode="numeric" maxlength="10" placeholder="N°" aria-label="Número"><button type="button" class="btn-ghost" data-confirmar="${a.id}">Confirmar</button></div>` : '';
    const documento = (a.doc_numero ? `<div>${DOCUMENTOS[a.doc_tipo] || ''} ${esc(a.doc_numero)}</div>` : '') + confirmar || '—';
    return `<tr><td>${esc(a.fecha.slice(8, 10) + '-' + a.fecha.slice(5, 7))}</td><td>${esc(a.vendedor)}</td><td>${esc(a.equipo || '—')}</td><td>${detalle}</td><td>${documento}</td><td class="num">${gana ? A.pesos(gana) : '—'}</td>
      <td class="botones">${a.doc_numero && a.doc_tipo !== 'cotizacion' ? `<button type="button" class="btn-link" data-revisar="${a.id}">Revisar devolución</button>` : ''}<button type="button" class="btn-link" data-borrar="${a.id}">Borrar</button></td></tr>`;
  }

  function pintarMes() {
    const caja = $('vistaMes'), d = S.vista;
    if (!d) { caja.innerHTML = '<div class="nota-ficha">Cargando…</div>'; return; }
    const cfg = d.config, mio = yo(d);
    caja.innerHTML = `<div class="fila-mes"><label class="lbl" for="mes">Mes</label><input type="month" id="mes" value="${d.mes}" max="${d.hoy.slice(0, 7)}"></div>
      <div class="cifras">${cifra('Ganado', A.pesos(mio.total), 'agregados + bonos')}${cifra('Por agregados', A.pesos(mio.porAgregado), `${mio.confirmados} confirmados · ${mio.porConfirmar} por confirmar`)}
        ${cifra('Bono por nivel', A.pesos(mio.bono), mio.nivel ? esc(mio.nivel.n) : 'sin nivel todavía')}${cifra('Bono por modelos', A.pesos(mio.bonoModelos), `${mio.modelos.completos.length} de ${cfg.modelos.meta}`)}
        ${cifra('Atenciones con agregado', (mio.atenciones ? Math.round((mio.conAgregado / mio.atenciones) * 100) : 0) + '%', `${mio.conAgregado} de ${mio.atenciones}`)}</div>
      ${niveles(mio, cfg)}
      ${modelos(mio, cfg)}
      ${tablaEquipo(d)}
      <div class="panel"><h3>Atenciones del mes</h3>${d.atenciones.length ? `<div class="scroll"><table><thead><tr><th>Fecha</th><th>Persona</th><th>Equipo</th><th>Productos</th><th>Documento</th><th class="num">Ganancia</th><th data-sin-orden></th></tr></thead><tbody>${d.atenciones.map((a) => filaAtencion(a, cfg)).join('')}</tbody></table></div>` : '<div class="nota-ficha">Todavía no hay atenciones registradas este mes.</div>'}</div>`;
  }

  async function accionMes(accion, cuerpo, mensaje) {
    const r = await api(accion, { cuerpo: { ...cuerpo, mes: S.vista.mes } });
    if (r.error) { alert(r.error); return; }
    if (r.vendedores) guardar(r); else await cargar(S.vista.mes);
    pintarMes();
    const texto = mensaje ? mensaje(r) : r.aviso;
    if (texto) alert(texto);
  }

  // Modelo nuevo: una propuesta por categoría escrita, con el mismo registro de «Modelos compatibles».
  async function enviarModelo() {
    const m = S.modelo;
    const marca = m.marca.trim(), modelo = m.modelo.trim();
    const escritas = A.CATEGORIAS.filter((c) => m[c].trim());
    if (!marca || !modelo || !escritas.length) { S.aviso = 'Escribe la marca, el modelo y al menos un producto.'; pintarMes(); return; }
    S.ocupado = true;
    const partes = [];
    for (const [n, c] of escritas.entries()) {
      S.aviso = `Enlazando… ${Math.round((n / escritas.length) * 100)}%`; pintarMes();
      const r = await api('', { recurso: 'compat-propuestas', cuerpo: { tipo: c, marca, modelo, producto: m[c].trim() } });
      const nombre = c === 'bateria' ? 'batería' : c;
      if (r.error) partes.push(`${nombre}: ${r.error}`);
      else if (r.yaAsociado) { partes.push(`${nombre}: ya estaba en la base`); m[c] = ''; }
      else { partes.push(`${nombre}: ${r.nueva ? 'enviado a aprobación' : 'ya estaba propuesto'}`); m[c] = ''; }
    }
    S.ocupado = false;
    S.aviso = `${marca} ${modelo} — ${partes.join(' · ')}.`;
    await cargar(S.vista.mes);
    pintarMes();
  }

  // Abre «Mi mes» con el formulario listo para el modelo que no se encontró.
  function prepararModelo(texto) {
    const marca = A.marcaDe(texto) || String(texto).trim().split(/\s+/)[0] || '';
    const resto = String(texto).trim().replace(new RegExp('^' + marca.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), '');
    S.modelo = { marca, modelo: resto, cargador: '', bateria: '', pantalla: '' };
    S.aviso = '';
    abrir('mes').then(() => $('formModelo')?.scrollIntoView({ block: 'center' }));
  }

  // ── Pestaña «Configurar» ────────────────────────────────────────
  function filaNivel(n, i) {
    const campo = (k, etiqueta, tipo) => `<input data-nivel="${i}" data-k="${k}" type="${tipo}" min="0" value="${esc(n[k])}" aria-label="${etiqueta}">`;
    return `<tr><td>${campo('n', 'Nombre', 'text')}</td><td>${campo('min', 'Desde', 'number')}</td><td>${campo('bono', 'Bono', 'number')}</td><td>${campo('ben', 'Beneficio', 'text')}</td><td><button type="button" class="btn-link" data-quitar-nivel="${i}">Quitar</button></td></tr>`;
  }

  function pintarConfig() {
    const caja = $('vistaConfig');
    if (!S.config) { caja.innerHTML = '<div class="nota-ficha">Cargando…</div>'; return; }
    const c = S.config;
    setTimeout(() => window.EMISION_UI.interruptor($('cfgEmision'))); // va aparte: lo suyo se guarda solo
    const num =(id, etiqueta, valor, paso = 1) => `<div><label class="lbl" for="${id}">${etiqueta}</label><input type="number" id="${id}" min="0" step="${paso}" value="${esc(valor)}"></div>`;
    caja.innerHTML = `<div class="panel"><h3>Emisión de documentos</h3><div id="cfgEmision" class="nota-ficha">Cargando…</div></div>
      <div class="panel"><h3>Pago por cada agregado (% de lo cobrado)</h3><div class="campos">${A.tarifas(c).map((t) => num('cfgPct-' + t.clave, t.nombre, t.porcentaje, 0.1)).join('')}${num('cfgMetaDia', 'Meta diaria (agregados)', c.metaDia)}</div>
        <div class="nota-ficha">Un producto Daxis paga como Daxis, sea cargador o batería.</div></div>
      <div class="panel"><h3>Bonos por nivel (mensual)</h3><div class="scroll"><table data-sin-orden><thead><tr><th>Nivel</th><th>Desde (agregados)</th><th>Bono $</th><th>Beneficio</th><th></th></tr></thead><tbody>${c.niveles.map(filaNivel).join('')}</tbody></table></div>
        ${c.niveles.length < 6 ? '<button type="button" class="btn-ghost" data-nuevo-nivel="1">Agregar nivel</button>' : ''}</div>
      <div class="panel"><h3>Bono por modelos nuevos (mensual)</h3><div class="campos">${num('cfgModelosMeta', 'Modelos completos', c.modelos.meta)}${num('cfgModelosBono', 'Bono $', c.modelos.bono)}</div>
        <div class="nota-ficha">Cuenta un modelo cuando la misma persona enlazó su cargador, batería y pantalla, y las tres propuestas están aprobadas.</div></div>
      <button type="button" class="btn-primary" data-guardar-config="1">Guardar cambios</button> <span class="nota-ficha" id="avisoConfig" role="status"></span>
      <div class="panel reglas"><h3>Reglas</h3><ul class="lista">
        <li>Lo que el cliente vino a buscar no cuenta; todo lo demás es agregado.</li>
        <li>Apretar «Agregar» no paga: cuenta cuando aparece en una boleta o factura de Bsale, del día de la atención o de los 7 siguientes, y cada documento se usa una sola vez.</li>
        <li>El porcentaje se calcula sobre lo cobrado en el documento, con descuentos. Una nota de crédito lo descuenta (botón «Revisar devolución»).</li>
        <li>En Chile un bono por venta es remuneración: es imponible y puede generar semana corrida. Revísalo con el contador antes de anunciarlo.</li>
      </ul></div>`;
  }

  function leerCampos() {
    const c = S.config;
    c.porcentaje = $('cfgPct-otros').value; c.metaDia = $('cfgMetaDia').value;
    c.porcentajes = Object.fromEntries(A.TARIFAS.map((t) => [t.clave, $('cfgPct-' + t.clave).value]));
    c.modelos = { meta: $('cfgModelosMeta').value, bono: $('cfgModelosBono').value };
    document.querySelectorAll('[data-nivel]').forEach((i) => { c.niveles[i.dataset.nivel][i.dataset.k] = i.value; });
  }

  async function guardarConfig() {
    leerCampos();
    const r = await api('config', { cuerpo: { config: S.config } });
    if (r.error) { $('avisoConfig').textContent = r.error; return; }
    guardar(r);
    S.config = JSON.parse(JSON.stringify(r.config));
    pintarConfig();
    $('avisoConfig').textContent = 'Guardado.';
    cambiar();
  }

  // ── Pestañas y eventos ──────────────────────────────────────────
  async function abrir(tab) {
    document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    $('vistaAtencion').hidden = tab !== 'atencion';
    $('vistaMes').hidden = tab !== 'mes';
    $('vistaConfig').hidden = tab !== 'config';
    if (tab === 'atencion') { cambiar(); return; }
    (tab === 'mes' ? pintarMes : pintarConfig)();
    const r = await cargar(tab === 'mes' ? S.vista?.mes : undefined);
    if (r.error) { $(tab === 'mes' ? 'vistaMes' : 'vistaConfig').innerHTML = `<div class="avisos">${esc(r.error)}</div>`; return; }
    if (tab === 'config') { S.config = JSON.parse(JSON.stringify(S.actual.config)); pintarConfig(); } else pintarMes();
  }

  function iniciar(alCambiar) {
    cambiar = alCambiar;
    $('tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) abrir(b.dataset.tab); });
    $('resultado').addEventListener('input', (e) => {
      if (e.target.id === 'docNumero') S.doc.numero = e.target.value;
      if (e.target.id === 'docTipo') S.doc.tipo = e.target.value;
    });
    $('resultado').addEventListener('toggle', (e) => { if (e.target.classList?.contains('manual')) S.manual = e.target.open; }, true);
    $('vistaMes').addEventListener('input', (e) => { const k = e.target.dataset.modeloCampo; if (k) S.modelo[k] = e.target.value; });
    $('vistaMes').addEventListener('change', async (e) => { if (e.target.id === 'mes' && e.target.value) { await cargar(e.target.value); pintarMes(); } });
    $('vistaMes').addEventListener('submit', (e) => { e.preventDefault(); if (!S.ocupado) enviarModelo(); });
    $('vistaMes').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.confirmar) {
        const id = b.dataset.confirmar;
        accionMes('confirmar', { id, doc: { tipo: document.querySelector(`[data-doc-tipo="${id}"]`).value, numero: document.querySelector(`[data-doc-num="${id}"]`).value } });
      } else if (b.dataset.revisar) accionMes('revisar', { id: b.dataset.revisar }, (r) => (r.devueltos ? `Se descontaron ${r.devueltos} producto(s) devueltos.` : 'Sin devoluciones nuevas.'));
      else if (b.dataset.borrar && confirm('¿Borrar esta atención? Deja de sumar en las metas.')) accionMes('borrar', { id: b.dataset.borrar });
    });
    $('vistaConfig').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.guardarConfig) guardarConfig();
      else if (b.dataset.nuevoNivel) { leerCampos(); S.config.niveles.push({ n: '', min: '', bono: '', ben: '' }); pintarConfig(); }
      else if (b.dataset.quitarNivel) { leerCampos(); S.config.niveles.splice(Number(b.dataset.quitarNivel), 1); pintarConfig(); }
    });
    cargar().then((r) => { if (!r.error) cambiar(); });
  }

  window.METAS_UI = { iniciar, cajaLista, registrar, prepararModelo, refrescar: () => cargar().then(() => cambiar()), limpiarDocumento: () => { S.doc = { tipo: 'boleta', numero: '' }; S.manual = false; } };
})();
