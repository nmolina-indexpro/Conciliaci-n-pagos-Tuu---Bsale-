// Laboratorio de inventario: la sección «Mis paneles». Cada persona arma bloques (indicador, tabla, ranking, grupos y tendencia) sobre los productos
// filtrados; las condiciones son fórmulas (FORM). window.UIPAN.render(caja, ctx). Se guarda por persona en la API.
(function () {
  const RECURSO = '/api/negocio?recurso=laboratorio-paneles';
  const TIPOS = { indicador: 'Indicador', tabla: 'Tabla', ranking: 'Ranking de productos', grupos: 'Comparación por grupo', tendencia: 'Evolución semanal' };
  const OPERACIONES = { suma: 'Suma', promedio: 'Promedio', mediana: 'Mediana', max: 'Máximo', min: 'Mínimo', contar: 'Cantidad de productos' };
  const GRUPOS = { categoria: 'Categoría', marca: 'Marca', proveedor: 'Proveedor', clase: 'ABC/XYZ', estado: 'Estado', origen: 'Origen' };
  const SERIES = { v: 'Unidades vendidas', q: 'Días-producto sin stock', st: 'Stock al cierre', e: 'Entradas a bodega', n: 'Venta neta ($)' };

  const id = () => Math.random().toString(36).slice(2, 9);
  const inicial = () => [
    { id: id(), tipo: 'indicador', titulo: 'Productos', ancho: 1, medida: 'stock', operacion: 'contar', filtro: '' },
    { id: id(), tipo: 'indicador', titulo: 'Unidades disponibles', ancho: 1, medida: 'stock', operacion: 'suma', filtro: 'stock > 0' },
    { id: id(), tipo: 'indicador', titulo: 'Compra sugerida (u.)', ancho: 1, medida: 'sugerida', operacion: 'suma', filtro: '' },
    { id: id(), tipo: 'indicador', titulo: 'En quiebre', ancho: 1, medida: 'stock', operacion: 'contar', filtro: 'Y(stock <= 0; demanda_semana > 0)' },
    { id: id(), tipo: 'tendencia', titulo: 'Ventas por semana', ancho: 2, serie: 'v', filtro: '' },
    { id: id(), tipo: 'grupos', titulo: 'Ventas 52 semanas por categoría', ancho: 2, medida: 'v52', operacion: 'suma', grupo: 'categoria', filas: 10, filtro: '' },
    { id: id(), tipo: 'ranking', titulo: 'Mayor compra sugerida', ancho: 2, medida: 'sugerida', filas: 10, filtro: '' },
    { id: id(), tipo: 'tabla', titulo: 'Sin stock y con venta', ancho: 2, columnas: ['sku', 'nombre', 'v13', 'transito', 'sugerida'], orden: { col: 'v13', dir: -1 }, filas: 10, filtro: 'Y(stock <= 0; ventas_13 > 0)' },
  ];

  const P = { paneles: null, sel: null, nombre: 'Panel inicial', bloques: null, compartido: false, propio: true, editando: false, sucio: false, aviso: null, form: null };
  let ctx = null, caja = null, preparado = false, arrastrado = null;

  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const copia = (x) => JSON.parse(JSON.stringify(x));
  const visible = () => !!caja && !!caja.querySelector('.pan-lab');

  async function cargar() {
    try { P.paneles = (await (await fetch(RECURSO)).json()).paneles || []; }
    catch { P.paneles = []; }
    if (!P.bloques) {
      const mio = P.paneles.find((x) => x.propio);
      if (mio) abrir(mio.id); else { P.bloques = inicial(); if (visible()) pintar(); }
    } else if (visible()) pintar();
  }

  function abrir(cual) {
    const p = (P.paneles || []).find((x) => String(x.id) === String(cual));
    P.form = null; P.aviso = null; P.editando = false; P.sucio = false;
    if (p) Object.assign(P, { sel: p.id, nombre: p.nombre, bloques: copia(p.config.bloques || []), compartido: !!p.compartido, propio: p.propio });
    else Object.assign(P, { sel: null, nombre: 'Panel inicial', bloques: inicial(), compartido: false, propio: true });
    if (visible()) pintar();
  }
  const puedoSalir = () => !P.sucio || confirm('Este panel tiene cambios sin guardar. ¿Descartarlos?');
  const cambiado = () => { P.sucio = true; pintar(); };

  async function guardar() {
    try {
      const res = await fetch(RECURSO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: P.sel || undefined, nombre: P.nombre, compartido: P.compartido, config: { bloques: P.bloques } }) });
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      P.sel = d.panel.id; P.sucio = false; P.editando = false; P.aviso = { texto: 'Panel guardado.' };
      await cargar();
    } catch (err) { P.aviso = { error: true, texto: 'No se pudo guardar: ' + err.message }; pintar(); }
  }
  async function borrar() {
    if (!P.sel || !confirm(`¿Borrar el panel «${P.nombre}»?`)) return;
    await fetch(RECURSO + '&id=' + P.sel, { method: 'DELETE' });
    P.bloques = null; P.sel = null; P.sucio = false;
    await cargar();
  }

  // ── Datos de un bloque ──────────────────────────────────────────────────
  // Productos filtrados arriba que además cumplen la condición del bloque (los que quedan «sin dato» no entran).
  function productosDe(b) {
    const l = ctx.filtrados();
    const texto = String(b.filtro || '').trim();
    if (!texto) return { l };
    const c = FORM.compilar({ expresion: texto }, { formulas: ctx.publicadas() });
    if (!c.ok) return { l: [], error: 'Condición: ' + c.error };
    if (c.tipo !== 'bool') return { l: [], error: 'La condición debe responder sí o no (por ejemplo: stock = 0)' };
    const e = ctx.entorno();
    return { l: l.filter((p) => c.evaluar(p, e).valor === true) };
  }

  function agregar(valores, operacion) {
    if (operacion === 'contar') return valores.length;
    if (!valores.length) return null;
    if (operacion === 'suma') return valores.reduce((s, v) => s + v, 0);
    if (operacion === 'promedio') return valores.reduce((s, v) => s + v, 0) / valores.length;
    if (operacion === 'max') return Math.max(...valores);
    if (operacion === 'min') return Math.min(...valores);
    const o = [...valores].sort((a, b) => a - b), m = o.length >> 1;
    return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
  }
  const numeros = (l, col) => l.map((p) => col.valor(p)).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const formato = (v, col, operacion) => (v == null ? '—' : operacion === 'contar' ? ctx.fmt(v) : col && col.id === 'neto52' ? ctx.fmtPesos(v) : ctx.fmt(v, col && col.decimales != null ? col.decimales : operacion === 'suma' ? 0 : 1) + (col && col.unidad && operacion !== 'contar' ? ' ' + esc(col.unidad) : ''));

  const barras = (filas, col, operacion) => {
    const max = Math.max(1e-9, ...filas.map((f) => Math.abs(f.valor)));
    return `<div class="pan-barras">${filas.map((f) => `<div class="pan-barra"${f.sku ? ` data-ir="${esc(f.sku)}"` : ''} title="${esc(f.titulo)}"><span class="etq">${esc(f.etiqueta)}</span><span class="riel"><i style="width:${Math.max(1, (Math.abs(f.valor) / max) * 100).toFixed(1)}%"></i></span><b>${formato(f.valor, col, operacion)}</b></div>`).join('')}</div>`;
  };

  function cuerpo(b) {
    const { l, error } = productosDe(b);
    if (error) return `<div class="error">${esc(error)}</div>`;
    const col = b.medida ? ctx.columna(b.medida) : null;
    if (b.medida && !col && !(b.tipo === 'indicador' && b.operacion === 'contar')) return '<div class="sin-dato">La columna de este bloque ya no existe (¿fórmula archivada?).</div>';
    if (b.tipo === 'indicador') {
      const v = b.operacion === 'contar' ? l.length : numeros(l, col);
      const sin = b.operacion === 'contar' ? 0 : l.length - v.length;
      return `<div class="pan-indicador">${formato(b.operacion === 'contar' ? v : agregar(v, b.operacion), col, b.operacion)}</div><div class="nota" style="margin:0;">${esc(b.operacion === 'contar' ? 'productos' : OPERACIONES[b.operacion] + ' de ' + col.titulo)}${sin ? ` · ${ctx.fmt(sin)} sin dato` : ''}</div>`;
    }
    if (!l.length) return '<div class="vacio">Ningún producto cumple.</div>';
    if (b.tipo === 'ranking') {
      const filas = l.map((p) => ({ p, v: col.valor(p) })).filter((x) => typeof x.v === 'number').sort((x, y) => y.v - x.v).slice(0, b.filas || 10)
        .map(({ p, v }) => ({ sku: p.sku, etiqueta: p.nombre, titulo: p.sku + ' · ' + p.nombre, valor: v }));
      return filas.length ? barras(filas, col) : '<div class="vacio">Sin datos en esa columna.</div>';
    }
    if (b.tipo === 'grupos') {
      const g = new Map();
      for (const p of l) { const k = ctx.grupoDe(p, b.grupo) || 'Sin dato'; if (!g.has(k)) g.set(k, []); g.get(k).push(p); }
      const todas = [...g].map(([k, ps]) => ({ etiqueta: k, titulo: `${k}: ${ps.length} productos`, valor: b.operacion === 'contar' ? ps.length : agregar(numeros(ps, col), b.operacion) })).filter((x) => x.valor != null).sort((x, y) => y.valor - x.valor);
      const filas = todas.slice(0, b.filas || 10);
      return barras(filas, col, b.operacion) + (todas.length > filas.length ? `<div class="nota">… y ${ctx.fmt(todas.length - filas.length)} grupos más.</div>` : '');
    }
    if (b.tipo === 'tendencia') return `<div class="graf" data-tendencia="${b.id}"></div>`;
    // tabla
    const cols = (b.columnas || []).map((c) => ctx.columna(c)).filter(Boolean);
    if (!cols.length) return '<div class="vacio">Elige columnas para esta tabla.</div>';
    const orden = b.orden && ctx.columna(b.orden.col);
    const filas = (orden ? TABLA.ordenarVarias(l, [b.orden], new Map([[orden.id, orden]])) : l).slice(0, b.filas || 10);
    return `<div class="pan-tabla"><table class="tabla-mini"><thead><tr>${cols.map((c) => `<th class="${c.tipo === 'num' ? 'num' : ''}">${esc(c.titulo)}</th>`).join('')}</tr></thead><tbody>` +
      filas.map((p) => `<tr data-ir="${esc(p.sku)}" style="cursor:pointer;">${cols.map((c) => { const v = c.valor(p); return `<td class="${c.tipo === 'num' ? 'num' : ''}" data-valor="${esc(v ?? '')}">${c.html(p)}</td>`; }).join('')}</tr>`).join('') +
      `</tbody></table></div><div class="nota">${ctx.fmt(filas.length)} de ${ctx.fmt(l.length)} productos${orden ? ` · los primeros según ${esc(orden.titulo)}` : ''}.</div>`;
  }

  function dibujarTendencias() {
    for (const b of P.bloques) {
      if (b.tipo !== 'tendencia') continue;
      const n = caja.querySelector(`[data-tendencia="${b.id}"]`);
      if (!n) continue;
      const { l } = productosDe(b), periodos = ctx.periodos();
      const t = LAB.totalizar(l, periodos.length), k = SERIES[b.serie] ? b.serie : 'v';
      const et = (i) => periodos[i].ini.slice(8, 10) + '-' + periodos[i].ini.slice(5, 7);
      GRAF.dibujar(n, { largo: periodos.length, alto: 170, etiqueta: et, titulo: (i) => 'Semana del ' + et(i) + (periodos[i].enCurso ? ' (en curso)' : ''),
        series: [{ nombre: SERIES[k], tipo: k === 'st' ? 'linea' : 'barra', color: k === 'q' ? '#DC2626' : '#2563EB', valores: t[k], tenue: (i) => periodos[i].enCurso }] });
    }
  }

  // ── Editor de un bloque (en el cajón lateral) ───────────────────────────
  const opciones = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
  const medidas = () => Object.fromEntries(ctx.columnas().filter((c) => c.tipo === 'num').map((c) => [c.id, c.titulo]));

  function formulario() {
    const b = P.form, campo = (t, contenido) => `<label class="pan-campo">${t}${contenido}</label>`;
    let h = campo('Tipo', `<select data-b="tipo">${opciones(TIPOS, b.tipo)}</select>`) + campo('Título', `<input type="text" data-b="titulo" value="${esc(b.titulo)}" maxlength="60">`);
    if (b.tipo === 'indicador' || b.tipo === 'grupos') h += campo('Operación', `<select data-b="operacion">${opciones(OPERACIONES, b.operacion || 'suma')}</select>`);
    if (['indicador', 'ranking', 'grupos'].includes(b.tipo) && b.operacion !== 'contar') h += campo('Dato', `<select data-b="medida">${opciones(medidas(), b.medida || 'v52')}</select>`);
    if (b.tipo === 'grupos') h += campo('Agrupar por', `<select data-b="grupo">${opciones(GRUPOS, b.grupo || 'categoria')}</select>`);
    if (b.tipo === 'tendencia') h += campo('Qué mostrar', `<select data-b="serie">${opciones(SERIES, b.serie || 'v')}</select>`);
    if (['ranking', 'grupos', 'tabla'].includes(b.tipo)) h += campo('Cuántas filas', `<select data-b="filas">${[5, 10, 15, 20, 50, 100].map((n) => `<option${n === (b.filas || 10) ? ' selected' : ''}>${n}</option>`).join('')}</select>`);
    if (b.tipo === 'tabla') {
      const puestas = b.columnas || [], todas = ctx.columnas();
      const orden = [...puestas.map((c) => todas.find((x) => x.id === c)).filter(Boolean), ...todas.filter((c) => !puestas.includes(c.id))];
      h += campo('Ordenar por', `<select data-b="ordenCol">${opciones(Object.fromEntries(todas.map((c) => [c.id, c.titulo])), b.orden ? b.orden.col : 'v52')}</select>`) +
        campo('Sentido', `<select data-b="ordenDir">${opciones({ '-1': 'De mayor a menor', 1: 'De menor a mayor' }, String(b.orden ? b.orden.dir : -1))}</select>`) +
        `<div class="pan-campo">Columnas<div class="lista-col pan-columnas">${orden.map((c) => `<div class="item"><label><input type="checkbox" data-col-bloque="${esc(c.id)}"${puestas.includes(c.id) ? ' checked' : ''}> ${esc(c.titulo)}</label></div>`).join('')}</div></div>`;
    }
    h += campo('Solo los productos que cumplan (opcional)', `<textarea data-b="filtro" rows="2" spellcheck="false" placeholder="Ej.: Y(stock = 0; ventas_13 > 2)">${esc(b.filtro || '')}</textarea>`) +
      '<div class="nota">Se escribe como una fórmula (sección «Fórmulas»). Además se aplican los filtros de arriba.</div><div id="panFormError"></div>' +
      '<div class="form-acciones"><button class="btn primario" data-pb="aceptar">Listo</button><button class="btn" data-pb="cancelar">Cancelar</button></div>';
    return h;
  }
  function abrirForm(bloque) {
    P.form = copia(bloque);
    ctx.cajon('Bloque del panel', formulario(), eventosForm);
  }
  function eventosForm(cont) {
    const b = P.form;
    cont.onchange = (ev) => {
      const t = ev.target;
      if (t.dataset.b === 'filas') b.filas = Number(t.value);
      else if (t.dataset.b === 'ordenCol' || t.dataset.b === 'ordenDir') {
        b.orden = b.orden || { col: 'v52', dir: -1 };
        if (t.dataset.b === 'ordenCol') b.orden.col = t.value; else b.orden.dir = Number(t.value);
      } else if (t.dataset.b) b[t.dataset.b] = t.value;
      else if (t.dataset.colBloque) { b.columnas = (b.columnas || []).filter((c) => c !== t.dataset.colBloque); if (t.checked) b.columnas.push(t.dataset.colBloque); }
      if (t.dataset.b === 'tipo' || t.dataset.b === 'operacion') {
        if (b.tipo === 'tabla' && !b.columnas) { b.columnas = ['sku', 'nombre', 'stock', 'demSem', 'sugerida']; b.orden = { col: 'sugerida', dir: -1 }; }
        cont.innerHTML = formulario();
      }
    };
    cont.oninput = (ev) => { if (ev.target.dataset.b === 'titulo' || ev.target.dataset.b === 'filtro') b[ev.target.dataset.b] = ev.target.value; };
    cont.onclick = (ev) => {
      const t = ev.target.closest('[data-pb]');
      if (!t) return;
      if (t.dataset.pb === 'aceptar') {
        if (String(b.filtro || '').trim()) {
          const r = productosDe(b);
          if (r.error) { cont.querySelector('#panFormError').innerHTML = `<div class="error">${esc(r.error)}</div>`; return; }
        }
        if ((b.tipo === 'ranking' || b.tipo === 'grupos' || b.tipo === 'indicador') && !b.medida) b.medida = 'v52';
        if ((b.tipo === 'grupos' || b.tipo === 'indicador') && !b.operacion) b.operacion = 'suma';
        if (b.tipo === 'grupos' && !b.grupo) b.grupo = 'categoria';
        if (!b.titulo.trim()) b.titulo = TIPOS[b.tipo];
        const i = P.bloques.findIndex((x) => x.id === b.id);
        if (i >= 0) P.bloques[i] = b; else P.bloques.push(b);
        P.form = null; ctx.cerrarCajon(); cambiado();
      } else { P.form = null; ctx.cerrarCajon(); }
    };
  }

  // ── Pantalla ────────────────────────────────────────────────────────────
  function pintar() {
    if (!caja) return;
    if (!P.bloques) { caja.innerHTML = '<div class="pan-lab"><div class="vacio">Cargando paneles…</div></div>'; return; }
    const mios = (P.paneles || []).filter((x) => x.propio), ajenos = (P.paneles || []).filter((x) => !x.propio);
    const op = (x) => `<option value="${x.id}"${x.id === P.sel ? ' selected' : ''}>${esc(x.nombre)}${x.propio ? '' : ' · de ' + esc(x.autor || 'otra persona')}</option>`;
    const E = P.editando && P.propio;
    let h = '<div class="pan-lab"><div class="pan-barra-sup">' +
      `<label class="campo">Panel <select data-pan="elegir"><option value="">Panel inicial (sugerido)</option>${mios.length ? `<optgroup label="Mis paneles">${mios.map(op).join('')}</optgroup>` : ''}${ajenos.length ? `<optgroup label="Compartidos conmigo">${ajenos.map(op).join('')}</optgroup>` : ''}</select></label>` +
      (E ? `<input type="text" data-pan="nombre" value="${esc(P.nombre)}" maxlength="60" aria-label="Nombre del panel"><label class="pan-check"><input type="checkbox" data-pan="compartido"${P.compartido ? ' checked' : ''}> Compartir con quienes usan el laboratorio</label>` : '') +
      '<span class="der">' +
      (P.sucio ? '<span class="nd">Cambios sin guardar</span>' : '') +
      (E ? '<button class="btn" data-pan="agregar">Agregar bloque</button>' : '') +
      (P.propio ? `<button class="btn${E ? ' activo' : ''}" data-pan="editar">${E ? 'Terminar edición' : 'Editar panel'}</button>` : '') +
      (P.propio && (P.sucio || E) ? '<button class="btn primario" data-pan="guardar">Guardar</button>' : '') +
      '<button class="btn" data-pan="duplicar">Duplicar</button>' + (P.sel && P.propio ? '<button class="btn" data-pan="borrar">Borrar</button>' : '') +
      '</span></div>' +
      (P.aviso ? `<div class="${P.aviso.error ? 'error' : 'aviso'}">${esc(P.aviso.texto)}</div>` : '') +
      '<div class="pan-grilla">' +
      P.bloques.map((b, i) => `<article class="pan-bloque w${b.ancho || 1}${E ? ' editando' : ''}" data-bloque="${esc(b.id)}"${E ? ' draggable="true"' : ''}><div class="pan-cab"><b title="${esc(b.filtro || '')}">${esc(b.titulo)}</b>${b.filtro ? '<span class="chip gris" title="' + esc(b.filtro) + '">con condición</span>' : ''}` +
        (E ? `<span class="pan-ctl"><button class="btn mini" data-mover="-1" title="Antes"${i ? '' : ' disabled'}>←</button><button class="btn mini" data-mover="1" title="Después"${i < P.bloques.length - 1 ? '' : ' disabled'}>→</button><button class="btn mini" data-ancho title="Cambiar el ancho">Ancho ${b.ancho || 1}/4</button><button class="btn mini" data-editar>Editar</button><button class="btn mini" data-copiar>Duplicar</button><button class="btn mini" data-quitar>Quitar</button></span>` : '') +
        `</div><div class="pan-cuerpo">${cuerpo(b)}</div></article>`).join('') +
      (P.bloques.length ? '' : '<div class="sin-dato">Este panel está vacío. Usa «Editar panel» y «Agregar bloque».</div>') +
      '</div></div>';
    caja.innerHTML = h;
    dibujarTendencias();
  }

  function mover(desde, hasta) {
    if (desde < 0 || hasta < 0 || hasta >= P.bloques.length || desde === hasta) return;
    P.bloques.splice(hasta, 0, P.bloques.splice(desde, 1)[0]);
    cambiado();
  }

  function preparar() {
    preparado = true;
    const indice = (el) => P.bloques.findIndex((b) => b.id === el.closest('[data-bloque]').dataset.bloque);
    caja.addEventListener('change', (ev) => {
      if (!ev.target.closest('.pan-lab')) return;
      const k = ev.target.dataset.pan;
      if (k === 'elegir') { if (puedoSalir()) abrir(ev.target.value); else pintar(); }
      else if (k === 'compartido') { P.compartido = ev.target.checked; cambiado(); }
      else if (k === 'nombre') { P.nombre = ev.target.value; P.sucio = true; }
    });
    caja.addEventListener('input', (ev) => { if (ev.target.dataset.pan === 'nombre') { P.nombre = ev.target.value; P.sucio = true; } });
    caja.addEventListener('click', (ev) => {
      if (!ev.target.closest('.pan-lab')) return;
      const t = ev.target.closest('button');
      if (!t) return;
      const k = t.dataset.pan;
      if (k === 'editar') { P.editando = !P.editando; P.aviso = null; pintar(); }
      else if (k === 'guardar') guardar();
      else if (k === 'borrar') borrar();
      else if (k === 'duplicar') { Object.assign(P, { sel: null, nombre: (P.nombre + ' (copia)').slice(0, 60), bloques: copia(P.bloques), compartido: false, propio: true, editando: true, sucio: true, aviso: null }); pintar(); }
      else if (k === 'agregar') abrirForm({ id: id(), tipo: 'indicador', titulo: '', ancho: 1, medida: 'v52', operacion: 'suma', filtro: '' });
      else if (t.dataset.mover) { const i = indice(t); mover(i, i + Number(t.dataset.mover)); }
      else if (t.dataset.ancho != null) { const b = P.bloques[indice(t)]; b.ancho = ((b.ancho || 1) % 4) + 1; cambiado(); }
      else if (t.dataset.editar != null) abrirForm(P.bloques[indice(t)]);
      else if (t.dataset.copiar != null) { const i = indice(t); P.bloques.splice(i + 1, 0, { ...copia(P.bloques[i]), id: id() }); cambiado(); }
      else if (t.dataset.quitar != null) { P.bloques.splice(indice(t), 1); cambiado(); }
    });
    caja.addEventListener('dragstart', (ev) => { const a = ev.target.closest && ev.target.closest('.pan-bloque.editando'); if (!a) return; arrastrado = a.dataset.bloque; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', arrastrado); });
    caja.addEventListener('dragover', (ev) => { if (arrastrado && ev.target.closest('.pan-bloque')) ev.preventDefault(); });
    caja.addEventListener('drop', (ev) => {
      const a = ev.target.closest('.pan-bloque');
      if (!arrastrado || !a) return;
      ev.preventDefault();
      mover(P.bloques.findIndex((b) => b.id === arrastrado), P.bloques.findIndex((b) => b.id === a.dataset.bloque));
      arrastrado = null;
    });
    caja.addEventListener('dragend', () => { arrastrado = null; });
  }

  window.UIPAN = {
    render(donde, contexto) {
      caja = donde; ctx = contexto;
      if (!preparado) preparar();
      pintar();
      if (P.paneles === null) { P.paneles = []; cargar(); }
    },
    sucio: () => P.sucio,
  };
})();
