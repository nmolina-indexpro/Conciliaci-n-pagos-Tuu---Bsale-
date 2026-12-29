// Laboratorio de inventario: la sección «Fórmulas» (biblioteca, editor, prueba por SKU, comparación y versiones).
// window.UIFORM.render(caja, ctx). El cálculo es de laboratorio-formulas.js (FORM); guardar y publicar pasa por la API.
(function () {
  const RECURSO = '/api/negocio?recurso=laboratorio-formulas';
  const EJEMPLOS = [
    { titulo: 'Cobertura en semanas', expresion: 'stock / demanda_semana', parametros: [], decimales: 1, unidad: 'sem', descripcion: 'Semanas que alcanza el stock disponible.' },
    { titulo: 'Rotación anual', expresion: 'ventas_52 / MAX(stock; 1)', parametros: [], decimales: 1, unidad: 'veces', descripcion: 'Ventas de 52 semanas sobre el stock de hoy (mínimo 1 para no dividir por cero).' },
    { titulo: 'Stock de seguridad propio', expresion: 'REDONDEAR_ARRIBA(Z_SERVICIO(servicio) * sigma * RAIZ((plazo + revision) / 7); 0)', parametros: [{ nombre: 'servicio', valor: 95 }], decimales: 0, unidad: 'u.', descripcion: 'z del nivel de servicio × variación semanal × raíz de las semanas a cubrir.' },
    { titulo: 'Compra para N semanas', expresion: 'MAX(0; REDONDEAR_ARRIBA(demanda_semana * semanas - MAX(0; stock) - transito; 0))', parametros: [{ nombre: 'semanas', valor: 8 }], decimales: 0, unidad: 'u.', descripcion: 'Lo que falta para cubrir esas semanas con lo que hay y lo que viene.' },
    { titulo: 'Se quiebra antes de reponer', expresion: 'Y(demanda_semana > 0; SI_FALTA(cobertura; 0) < plazo)', parametros: [], decimales: 0, unidad: '', descripcion: 'Verdadero si el stock alcanza menos que el plazo.' },
  ];
  const vacio = () => ({ titulo: '', codigo: '', descripcion: '', expresion: '', parametros: [], decimales: 1, unidad: '' });

  const F = { sel: null, b: null, original: '', sku: null, busca: '', buscaVar: '', versiones: null, aviso: null, ocupado: false };
  let ctx = null, caja = null, preparado = false, espera = null;

  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const actual = () => (F.sel && F.sel !== 'nueva' ? ctx.formulas().find((f) => f.id === F.sel) : null);
  const copia = (d) => JSON.parse(JSON.stringify(d));
  const huella = (b) => JSON.stringify([b.titulo, b.codigo, b.descripcion, b.expresion, b.parametros.map((p) => [p.nombre, String(p.valor)]), Number(b.decimales), b.unidad]);
  const sucio = () => !!F.b && huella(F.b) !== F.original;
  const cuando = (v) => (v ? new Date(v).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

  function valorTexto(v, def) {
    if (v == null) return '<span class="nd">sin dato</span>';
    if (typeof v === 'boolean') return v ? 'Sí' : 'No';
    if (typeof v === 'string') return esc(v);
    return new Intl.NumberFormat('es-CL', { maximumFractionDigits: def ? def.decimales : 2 }).format(v) + (def && def.unidad ? ' ' + esc(def.unidad) : '');
  }

  // Las demás fórmulas a las que puede referirse la que se está editando (el borrador de cada una para quien edita).
  const otras = (cual) => new Map(ctx.formulas().filter((f) => f.codigo !== F.b.codigo).map((f) => [f.codigo, cual === 'publicada' ? f.publicada : f.borrador || f.publicada]).filter(([, d]) => d));
  const revisar = () => FORM.validarDefinicion(F.b, { codigo: F.b.codigo, formulas: otras() });

  function abrir(id, borrador) {
    F.sel = id; F.versiones = null; F.aviso = null;
    const f = actual();
    F.b = borrador ? borrador : f ? { ...vacio(), ...copia(ctx.editor ? f.borrador : f.publicada), codigo: f.codigo } : vacio();
    F.original = borrador && borrador.expresion ? '' : huella(F.b);
    pintar();
    if (f && ctx.editor) leerVersiones(f.id);
  }
  const puedoSalir = () => !sucio() || confirm('Hay cambios sin guardar en esta fórmula. ¿Descartarlos?');

  async function leerVersiones(id) {
    try {
      const d = await (await fetch(`${RECURSO}&versiones=1&id=${id}`)).json();
      if (F.sel === id) { F.versiones = d.versiones || []; pintarVersiones(); }
    } catch { /* sin versiones */ }
  }

  async function enviar(cuerpo) {
    const res = await fetch(RECURSO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    const d = await res.json();
    if (d.error) throw new Error(d.error);
    return d;
  }
  const definicion = () => ({ titulo: F.b.titulo, descripcion: F.b.descripcion, expresion: F.b.expresion, parametros: F.b.parametros, decimales: Number(F.b.decimales), unidad: F.b.unidad });

  async function accion(que, extra) {
    if (F.ocupado) return;
    const f = actual();
    if (que === 'publicar' && !confirm(`Publicar «${F.b.titulo}»: quienes usan el laboratorio verán esta versión como columna. ¿Seguir?`)) return;
    if (que === 'archivar' && !confirm(`Archivar «${f.borrador.titulo}»: desaparece de las tablas y paneles (queda guardada en la base). ¿Seguir?`)) return;
    F.ocupado = true; F.aviso = null;
    try {
      let id = f ? f.id : null, texto;
      if (que === 'guardar' || (que === 'publicar' && (sucio() || !f))) {
        const r = await enviar({ accion: 'guardar', id: id || undefined, codigo: F.b.codigo, definicion: definicion() });
        id = r.formula.id; F.sel = id; F.original = huella(F.b); texto = 'Borrador guardado.';
      }
      if (que === 'publicar') { const r = await enviar({ accion: 'publicar', id }); texto = `Publicada como versión ${r.version}.`; }
      if (que === 'restaurar') { await enviar({ accion: 'restaurar', id, version: extra }); texto = `La versión ${extra} quedó en el borrador: revísala y publícala si corresponde.`; }
      if (que === 'archivar') { await enviar({ accion: 'archivar', id }); texto = 'Fórmula archivada.'; }
      await ctx.recargarFormulas();
      if (que === 'archivar') { F.sel = null; F.b = null; F.aviso = { texto }; pintar(); }
      else { abrir(id); F.aviso = { texto }; pintarAviso(); }
    } catch (err) {
      try { await ctx.recargarFormulas(); } catch { /* se deja lo que había */ }
      F.aviso = { error: true, texto: err.message }; pintar();
    } finally { F.ocupado = false; }
  }

  // ── Dibujo ──────────────────────────────────────────────────────────────
  function lista() {
    const l = ctx.formulas();
    return (ctx.editor ? '<button class="btn primario" data-f="nueva" style="width:100%;justify-content:center;">Nueva fórmula</button>' : '') +
      (l.length ? l.map((f) => {
        const d = f.borrador || f.publicada;
        const estado = !f.publicada ? '<span class="chip gris">Borrador</span>' : f.conCambios ? `<span class="chip ambar">v${f.version} + cambios</span>` : `<span class="chip verde">v${f.version}</span>`;
        return `<button type="button" class="form-item${F.sel === f.id ? ' elegida' : ''}" data-f="${f.id}"><b>${esc(d.titulo)}</b><code>${esc(f.codigo)}</code>${ctx.editor ? estado : ''}</button>`;
      }).join('') : `<div class="vacio">${ctx.editor ? 'Todavía no hay fórmulas. Crea la primera o parte de un ejemplo.' : 'Todavía no hay fórmulas publicadas.'}</div>`);
  }

  function editor() {
    const b = F.b, f = actual(), solo = !ctx.editor;
    const at = (k) => `data-campo="${k}"${solo ? ' readonly' : ''}`;
    return `<div id="formAviso"></div>` +
      (F.sel === 'nueva' && !b.expresion ? `<label class="campo" style="margin-bottom:6px;">Partir de un ejemplo <select data-ejemplo><option value="">Elegir…</option>${EJEMPLOS.map((e, i) => `<option value="${i}">${esc(e.titulo)}</option>`).join('')}</select></label>` : '') +
      `<div class="form-campos"><label>Nombre<input type="text" ${at('titulo')} value="${esc(b.titulo)}" maxlength="60" placeholder="Ej.: Cobertura en semanas"></label>` +
      `<label title="Con este nombre se usa dentro de otras fórmulas. No cambia después de guardar.">Código<input type="text" data-campo="codigo"${solo || f ? ' readonly' : ''} value="${esc(b.codigo)}" maxlength="40" placeholder="cobertura_semanas"></label></div>` +
      `<label class="form-etq">Descripción<input type="text" ${at('descripcion')} value="${esc(b.descripcion)}" maxlength="300" placeholder="Qué calcula y para qué sirve"></label>` +
      `<label class="form-etq">Fórmula<textarea ${at('expresion')} rows="4" spellcheck="false" placeholder="Ej.: stock / demanda_semana">${esc(b.expresion)}</textarea></label>` +
      '<div id="formEstado"></div>' +
      `<div class="form-params"><span class="campo">Parámetros</span>${b.parametros.map((p, i) => `<span class="form-param"><input type="text" data-par="${i}" data-k="nombre" value="${esc(p.nombre)}" placeholder="nombre" aria-label="Nombre del parámetro"${solo ? ' readonly' : ''}> = <input type="text" inputmode="decimal" data-par="${i}" data-k="valor" value="${esc(String(p.valor).replace('.', ','))}" aria-label="Valor del parámetro"${solo ? ' readonly' : ''}>${solo ? '' : `<button class="btn mini" data-quitar-par="${i}" title="Quitar">×</button>`}</span>`).join('')}` +
      (solo ? (b.parametros.length ? '' : ' <span class="nd">ninguno</span>') : '<button class="btn mini" data-f="par">Agregar parámetro</button>') + '</div>' +
      `<div class="form-params"><label class="campo">Decimales <select data-campo="decimales"${solo ? ' disabled' : ''}>${[0, 1, 2, 3, 4].map((n) => `<option${n === Number(b.decimales) ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` +
      `<label class="campo">Unidad <input type="text" ${at('unidad')} value="${esc(b.unidad)}" maxlength="12" style="width:80px;" placeholder="días, u.…"></label></div>` +
      (solo ? '' : `<div class="form-acciones"><button class="btn primario" data-f="publicar">Publicar</button><button class="btn" data-f="guardar">Guardar borrador</button>` +
        (f ? '<button class="btn" data-f="descartar">Descartar cambios</button><button class="btn" data-f="archivar">Archivar</button>' : '') + '<span id="formSucio" class="nd"></span></div>') +
      (f && f.publicada_en ? `<div class="nota">Versión publicada ${f.version} · ${esc(cuando(f.publicada_en))}${f.publicada_por ? ' · ' + esc(f.publicada_por) : ''}</div>` : '');
  }

  function ayuda() {
    const q = sinTildes(F.buscaVar), calza = (t) => !q || sinTildes(t).includes(q);
    const vars = FORM.VARIABLES.filter((v) => !['verdadero', 'falso'].includes(v.nombre) && calza(v.nombre + ' ' + v.ayuda));
    const funcs = FORM.FUNCIONES.filter((x) => calza(x.firma + ' ' + x.ayuda));
    const propias = ctx.formulas().filter((f) => (!F.b || f.codigo !== F.b.codigo) && calza(f.codigo + ' ' + (f.borrador || f.publicada).titulo));
    const item = (inserta, nombre, texto) => `<button type="button" class="form-var" data-insertar="${esc(inserta)}" title="Insertar en la fórmula"><code>${esc(nombre)}</code><span>${esc(texto)}</span></button>`;
    return (vars.length ? '<h4>Variables</h4>' + vars.map((v) => item(v.nombre, v.nombre, v.ayuda)).join('') : '') +
      (funcs.length ? '<h4>Funciones</h4>' + funcs.map((x) => item(x.firma.slice(0, x.firma.indexOf('(') + 1), x.firma, x.ayuda)).join('') : '') +
      (propias.length ? '<h4>Tus fórmulas</h4>' + propias.map((f) => item(f.codigo, f.codigo, (f.borrador || f.publicada).titulo)).join('') : '') +
      '<h4>Cómo escribir</h4><div class="nota">Decimales con coma (1,5). Valores separados con «;». Comparaciones: = &lt;&gt; &lt; &lt;= &gt; &gt;=. Textos entre comillas: abc = "A". Un dato que falta no vale cero: la fórmula queda «sin dato».</div>';
  }

  function pintar() {
    if (!caja) return;
    caja.innerHTML = `<div class="form-lab"><aside class="form-lista">${lista()}</aside>` +
      (F.b ? `<section class="form-editor">${editor()}<div id="formVersiones"></div></section>` +
        `<aside class="form-ayuda"><input type="search" data-busca-var placeholder="Buscar variable o función…" value="${esc(F.buscaVar)}"><div id="formAyuda">${ayuda()}</div></aside>` +
        '<section class="form-prueba"><div id="formPrueba"></div><div id="formComparar"></div></section>'
        : `<section class="form-editor"><div id="formAviso"></div><div class="sin-dato">Elige una fórmula de la lista${ctx.editor ? ' o crea una nueva' : ''}.<br>Las publicadas aparecen como columnas en las tablas (botón «Columnas»), en la pestaña «Fórmulas» de cada producto y en Mis paneles.</div></section>`) +
      '</div>';
    pintarAviso();
    if (F.b) { pintarEstado(); pintarVersiones(); }
  }

  function pintarAviso() {
    const n = document.getElementById('formAviso');
    if (n) n.innerHTML = F.aviso ? `<div class="${F.aviso.error ? 'error' : 'aviso'}">${esc(F.aviso.texto)}</div>` : '';
  }

  function pintarVersiones() {
    const n = document.getElementById('formVersiones'), f = actual();
    if (!n) return;
    n.innerHTML = ctx.editor && F.versiones && F.versiones.length ? '<div class="titulo-graf">Versiones publicadas</div><table class="tabla-mini"><thead><tr><th>Versión</th><th>Fecha</th><th>Quién</th><th>Fórmula</th><th data-sin-orden></th></tr></thead><tbody>' +
      F.versiones.map((v) => `<tr><td data-valor="${v.version}">v${v.version}${f && v.version === f.version ? ' (actual)' : ''}</td><td data-valor="${esc(v.publicada_en)}">${esc(cuando(v.publicada_en))}</td><td>${esc(v.publicada_por || '—')}</td><td><code>${esc(v.definicion.expresion)}</code></td><td><button class="btn mini" data-restaurar="${v.version}">Copiar al borrador</button></td></tr>`).join('') + '</tbody></table>' : '';
  }

  // Lo que cambia mientras se escribe: si la fórmula está bien, la prueba por SKU y la comparación.
  function pintarEstado() {
    const n = document.getElementById('formEstado');
    if (!n) return;
    const s = document.getElementById('formSucio');
    if (s) s.textContent = sucio() ? 'Cambios sin guardar' : '';
    if (!F.b.expresion.trim()) { n.innerHTML = ''; document.getElementById('formPrueba').innerHTML = ''; document.getElementById('formComparar').innerHTML = ''; return; }
    const v = revisarConCodigo();
    if (v.error) {
      n.innerHTML = `<div class="error">${esc(v.error)}${v.pos != null ? ` <span class="nd">(posición ${v.pos + 1})</span>` : ''}</div>`;
      document.getElementById('formPrueba').innerHTML = ''; document.getElementById('formComparar').innerHTML = '';
      return;
    }
    const pendientes = v.referencias.filter((c) => { const f = ctx.formulas().find((x) => x.codigo === c); return f && (!f.publicada || f.conCambios); });
    n.innerHTML = `<div class="form-ok">Fórmula válida · resultado: ${{ num: 'número', texto: 'texto', bool: 'sí / no' }[v.tipo]}${pendientes.length ? ` · usa borradores sin publicar: <b>${pendientes.map(esc).join(', ')}</b>` : ''}</div>`;
    const c = FORM.compilar(v.definicion, { codigo: F.b.codigo || undefined, formulas: otras() });
    pintarPrueba(c, v.definicion);
    pintarComparacion(c, v.definicion);
  }
  // Mientras no se ha escrito el nombre ni el código, igual se revisa la fórmula.
  function revisarConCodigo() {
    const v = FORM.validarDefinicion({ ...definicion(), titulo: F.b.titulo || 'sin nombre' }, { codigo: F.b.codigo || 'sin_codigo', formulas: otras() });
    return v.error && !F.b.codigo && /código/.test(v.error) ? revisar() : v;
  }

  function productoPrueba() {
    const l = ctx.productos();
    return l.find((p) => p.sku === F.sku) || l.find((p) => p.sku === ctx.elegido()) || ctx.filtrados().find((p) => p.a.v52 > 0) || l[0];
  }

  function pintarPrueba(c, def) {
    const n = document.getElementById('formPrueba');
    if (!document.getElementById('formBusca')) {
      n.innerHTML = '<div class="titulo-graf">Probar en un producto</div><input type="search" id="formBusca" data-busca-sku placeholder="SKU o nombre…" autocomplete="off"><div id="formSugeridos" class="form-sugeridos"></div><div id="formResultado"></div>';
    }
    const p = productoPrueba();
    if (!p) return;
    const e = ctx.entorno(), r = c.evaluar(p, e);
    document.getElementById('formResultado').innerHTML =
      `<div class="form-resultado"><div><b>${esc(p.sku)}</b> <span class="nd">${esc(p.nombre)}</span></div><div class="grande">${valorTexto(r.valor, def)}</div>${r.motivo ? `<div class="nd">${esc(r.motivo)}</div>` : ''}</div>` +
      `<table class="tabla-mini" data-sin-orden><thead><tr><th>Dato usado</th><th class="num">Valor</th></tr></thead><tbody>${c.entradas(p, e).map((x) => `<tr><td><code>${esc(x.nombre)}</code> <span class="nd">${x.tipo === 'variable' ? '' : x.tipo}</span></td><td class="num">${valorTexto(x.valor)}</td></tr>`).join('') || '<tr><td colspan="2" class="nd">No usa datos del producto.</td></tr>'}</tbody></table>`;
  }

  function pintarComparacion(c, def) {
    const n = document.getElementById('formComparar');
    const l = ctx.filtrados(), e = ctx.entorno();
    const valores = l.map((p) => ({ p, ...c.evaluar(p, e) }));
    const con = valores.filter((x) => x.valor != null);
    const dato = (t, v) => `<div class="dato"><span>${t}</span><b>${v}</b></div>`;
    let h = `<div class="titulo-graf">En los ${ctx.fmt(l.length)} productos filtrados</div><div class="datos">` + dato('Con resultado', ctx.fmt(con.length)) + dato('Sin dato', ctx.fmt(l.length - con.length));
    if (c.tipo === 'num' && con.length) {
      const o = con.map((x) => x.valor).sort((a, b) => a - b), suma = o.reduce((s, v) => s + v, 0);
      h += dato('Mínimo', valorTexto(o[0], def)) + dato('Mediana', valorTexto(o[Math.floor((o.length - 1) / 2)], def)) + dato('Promedio', valorTexto(suma / o.length, def)) + dato('Máximo', valorTexto(o[o.length - 1], def)) + dato('Suma', valorTexto(suma, def));
    } else if (c.tipo === 'bool') h += dato('Sí', ctx.fmt(con.filter((x) => x.valor === true).length)) + dato('No', ctx.fmt(con.filter((x) => x.valor === false).length));
    h += '</div>';
    const motivos = new Map();
    for (const x of valores) if (x.valor == null) motivos.set(x.motivo, (motivos.get(x.motivo) || 0) + 1);
    if (motivos.size) h += `<div class="nota">Sin dato por: ${[...motivos].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([m, k]) => `${esc(m)} (${ctx.fmt(k)})`).join(' · ')}</div>`;

    // Borrador contra lo publicado, para saber qué cambia antes de publicar.
    const f = actual();
    if (ctx.editor && f && f.publicada) {
      const antes = FORM.compilar(f.publicada, { codigo: f.codigo, formulas: otras('publicada') });
      if (antes.ok && antes.tipo === c.tipo) {
        const cambios = [];
        for (const x of valores) {
          const a = antes.evaluar(x.p, e).valor, b = x.valor;
          const igual = a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);
          if (!igual) cambios.push({ p: x.p, a, b, d: typeof a === 'number' && typeof b === 'number' ? b - a : null });
        }
        cambios.sort((x, y) => Math.abs(y.d ?? Infinity) - Math.abs(x.d ?? Infinity));
        h += `<div class="titulo-graf">Comparado con la versión publicada (v${f.version})</div>` + (cambios.length
          ? `<div class="nota" style="margin:0 0 4px;">Cambia en ${ctx.fmt(cambios.length)} productos. Los 10 con más diferencia:</div><table class="tabla-mini"><thead><tr><th>SKU</th><th>Producto</th><th class="num">Publicada</th><th class="num">Borrador</th><th class="num">Diferencia</th></tr></thead><tbody>` +
            cambios.slice(0, 10).map((x) => `<tr data-ir="${esc(x.p.sku)}" style="cursor:pointer;"><td>${esc(x.p.sku)}</td><td>${esc(x.p.nombre)}</td><td class="num">${valorTexto(x.a, f.publicada)}</td><td class="num">${valorTexto(x.b, def)}</td><td class="num">${x.d == null ? '—' : valorTexto(x.d, def)}</td></tr>`).join('') + '</tbody></table>'
          : '<div class="nota" style="margin:0;">Da los mismos resultados que la publicada.</div>');
      }
    }
    n.innerHTML = h;
  }

  function luego() { clearTimeout(espera); espera = setTimeout(pintarEstado, 250); const s = document.getElementById('formSucio'); if (s) s.textContent = sucio() ? 'Cambios sin guardar' : ''; }

  function preparar() {
    preparado = true;
    caja.addEventListener('input', (ev) => {
      if (!ev.target.closest('.form-lab')) return;
      const t = ev.target;
      if (t.dataset.campo) {
        const k = t.dataset.campo;
        // Al escribir el nombre de una fórmula nueva, el código se va proponiendo solo.
        if (k === 'titulo' && F.sel === 'nueva' && (!F.b.codigo || F.b.codigo === FORM.codigoDe(F.b.titulo))) {
          F.b.codigo = FORM.codigoDe(t.value);
          const c = caja.querySelector('[data-campo="codigo"]'); if (c) c.value = F.b.codigo;
        }
        F.b[k] = t.value; luego();
      } else if (t.dataset.par != null) { F.b.parametros[Number(t.dataset.par)][t.dataset.k] = t.value; luego(); }
      else if (t.matches('[data-busca-var]')) { F.buscaVar = t.value; document.getElementById('formAyuda').innerHTML = ayuda(); }
      else if (t.matches('[data-busca-sku]')) {
        const palabras = sinTildes(t.value).split(/\s+/).filter(Boolean);
        const l = palabras.length ? ctx.productos().filter((p) => { const x = sinTildes(p.sku + ' ' + p.nombre); return palabras.every((w) => x.includes(w)); }).slice(0, 8) : [];
        document.getElementById('formSugeridos').innerHTML = l.map((p) => `<button type="button" data-sku-prueba="${esc(p.sku)}"><code>${esc(p.sku)}</code> ${esc(p.nombre)}</button>`).join('');
      }
    });
    caja.addEventListener('change', (ev) => {
      if (!ev.target.closest('.form-lab')) return;
      const i = ev.target.dataset.ejemplo != null ? ev.target.value : '';
      if (i !== '') {
        const e = copia(EJEMPLOS[Number(i)]);
        let codigo = FORM.codigoDe(e.titulo), n = 2;
        while (ctx.formulas().some((f) => f.codigo === codigo)) codigo = FORM.codigoDe(e.titulo) + '_' + n++;
        abrir('nueva', { ...vacio(), ...e, codigo });
      } else if (ev.target.dataset.campo === 'decimales') { F.b.decimales = Number(ev.target.value); luego(); }
    });
    caja.addEventListener('click', (ev) => {
      if (!ev.target.closest('.form-lab')) return;
      const t = ev.target.closest('button');
      if (!t) return;
      if (t.dataset.f === 'nueva') { if (puedoSalir()) abrir('nueva', vacio()); }
      else if (t.classList.contains('form-item')) { if (puedoSalir()) abrir(Number(t.dataset.f)); }
      else if (t.dataset.f === 'par') { if (F.b.parametros.length < FORM.MAX_PARAMETROS) { F.b.parametros.push({ nombre: '', valor: '' }); pintar(); } }
      else if (t.dataset.quitarPar != null) { F.b.parametros.splice(Number(t.dataset.quitarPar), 1); pintar(); }
      else if (t.dataset.f === 'descartar') { if (puedoSalir()) abrir(F.sel); }
      else if (['guardar', 'publicar', 'archivar'].includes(t.dataset.f)) accion(t.dataset.f);
      else if (t.dataset.restaurar) { if (puedoSalir()) accion('restaurar', Number(t.dataset.restaurar)); }
      else if (t.dataset.skuPrueba) { F.sku = t.dataset.skuPrueba; document.getElementById('formSugeridos').innerHTML = ''; pintarEstado(); }
      else if (t.dataset.insertar) {
        const a = caja.querySelector('textarea[data-campo="expresion"]');
        if (!a || a.readOnly) return;
        const antes = a.value.slice(0, a.selectionStart), despues = a.value.slice(a.selectionEnd);
        const texto = (antes && !/[\s(;]$/.test(antes) ? ' ' : '') + t.dataset.insertar;
        a.value = antes + texto + despues; F.b.expresion = a.value;
        a.focus(); a.selectionStart = a.selectionEnd = antes.length + texto.length;
        luego();
      }
    });
  }

  window.UIFORM = {
    render(donde, contexto) {
      caja = donde; ctx = contexto;
      if (!preparado) preparar();
      if (F.sel && F.sel !== 'nueva' && !actual()) { F.sel = null; F.b = null; }
      pintar();
    },
    sucio,
  };
})();
