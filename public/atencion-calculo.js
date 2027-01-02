// /public/atencion-calculo.js
// Cálculo de la página "Atención en mesón" (ficha del equipo del cliente): reconocer el modelo en los títulos de la tienda, separar Original / Daxis /
// Alternativo y decidir qué sugerirle al vendedor. Funciones puras (sin DOM ni red): en el navegador quedan en window.ATENCION y en Node se cargan con import.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(); else raiz.ATENCION = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const CATEGORIAS = ['cargador', 'bateria', 'pantalla'];
  const NOMBRE_CATEGORIA = { cargador: 'Cargador', bateria: 'Batería', pantalla: 'Pantalla' };

  // Lo que ya no se trabaja, por tipo de producto y marca. El mismo criterio está escrito para el bot en lib/whatsapp-bot.js («LO QUE YA NO TRABAJAMOS»):
  // si cambia allá, cambiar aquí.
  const MARCAS_NO_TRABAJADAS = { cargador: ['toshiba', 'sony', 'vaio', 'samsung', 'packard'], bateria: ['toshiba', 'lenovo', 'acer', 'sony', 'vaio'] };

  const MARCAS = [['hp', 'HP'], ['dell', 'Dell'], ['asus', 'Asus'], ['acer', 'Acer'], ['lenovo', 'Lenovo'], ['macbook', 'Apple'], ['apple', 'Apple'],
    ['samsung', 'Samsung'], ['toshiba', 'Toshiba'], ['sony', 'Sony'], ['vaio', 'Sony'], ['msi', 'MSI'], ['huawei', 'Huawei'], ['packard', 'Packard Bell'],
    ['thinkpad', 'Lenovo'], ['ideapad', 'Lenovo'], ['inspiron', 'Dell'], ['latitude', 'Dell'], ['vivobook', 'Asus'], ['pavilion', 'HP']];

  const sinTildes = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const palabras = (s) => sinTildes(s).split(/[^a-z0-9]+/).filter(Boolean);
  const claveModelo = (s) => palabras(s).join(' ');

  // Lo escrito por el vendedor sirve para buscar si trae al menos una palabra con número (240, G6, X515...): solo la marca es demasiado amplio.
  function palabrasDeBusqueda(texto) {
    const p = palabras(texto).slice(0, 6);
    return p.join('').length >= 3 && p.some((x) => /\d/.test(x)) ? p : [];
  }

  // ¿El título nombra ese equipo? Cada palabra buscada tiene que estar en el título. «x515» encuentra «X515EA»; «240» NO encuentra «240W».
  function coincideModelo(titulo, buscadas) {
    const t = palabras(titulo).filter((x) => !/^\d+(w|v|a|mah|wh)$/.test(x));
    return buscadas.length > 0 && buscadas.every((q) => t.some((x) => {
      if (x === q) return true;
      if (!x.startsWith(q)) return false;
      return /\d/.test(q) ? q.length >= 3 && /^[a-z]{1,3}$/.test(x.slice(q.length)) : q.length >= 4;
    }));
  }

  // «Cargador Notebook HP 240 G6 (45W) - Original» -> «HP 240 G6».
  function nombreModelo(titulo) {
    let n = String(titulo || '').trim().replace(/^(cargador|bater[ií]a|pantalla)(\s+(para\s+)?(notebook|port[aá]til))?(\s+para)?\s+/i, '');
    const esPantalla = /^pantalla/i.test(String(titulo || '').trim());
    n = n.split('|')[0].split(/\s+[-–]\s+/)[0];
    const sinParentesis = n.replace(/\([^)]*\)/g, ' ');
    n = /\d/.test(sinParentesis) ? sinParentesis : n.replace(/[()]/g, ' '); // «MacBook Air (A1466)»: ahí el número del modelo va entre paréntesis
    n = n.replace(/\s+(original|daxis|alternativ[oa](\s+premium)?|premium)\s*$/i, '');
    if (esPantalla) n = n.replace(/\s+(full\s*hd|fhd|hd\+?|ips|con soportes|sin soportes|slim|\d{2}\s*pines)\b.*$/i, '');
    return n.replace(/\s+/g, ' ').trim();
  }
  // Un título que nombra varios equipos («240 G4, G5, G6») no sirve como nombre de un modelo.
  const esVarios = (nombre) => /[,/]/.test(nombre);

  function marcaDe(modelo) {
    const p = palabras(modelo);
    const m = MARCAS.find(([k]) => p.includes(k));
    return m ? m[1] : null;
  }

  // Original, Daxis (alternativo premium) o Alternativo, según el código y, si no, el título.
  function calidadDe(sku, titulo) {
    const s = String(sku || '').toUpperCase(), t = sinTildes(titulo);
    if (/^(CARDX|BATDX)/.test(s) || /daxis|alternativ[oa] premium/.test(t)) return 'daxis';
    if (/^(CARAL|BATAL)/.test(s) || /alternativ/.test(t)) return 'alternativo';
    return 'original';
  }
  const ORDEN_CALIDAD = { original: 0, daxis: 1, alternativo: 2 };
  const NOMBRE_CALIDAD = { original: 'Original', daxis: 'Daxis · alternativo premium', alternativo: 'Alternativo' };

  // Avisos de catálogo para ese equipo y qué categorías no se ofrecen (pantallas de MacBook, tablet, táctil o 360).
  function reglasCatalogo(modelo) {
    const p = palabras(modelo), t = p.join(' ');
    const sinPantalla = p.includes('macbook') || p.includes('ipad') || p.includes('tablet') || /\b(x360|360|touch|tactil)\b/.test(t);
    const noTrabajada = (cat) => p.some((x) => MARCAS_NO_TRABAJADAS[cat].includes(x));
    const avisos = [];
    if (sinPantalla) avisos.push(p.includes('macbook') ? 'No trabajamos pantallas de MacBook.' : 'No trabajamos pantallas táctiles, 360 ni de tablet.');
    for (const cat of ['cargador', 'bateria']) {
      if (noTrabajada(cat)) avisos.push(`${NOMBRE_CATEGORIA[cat]} ${marcaDe(modelo) || ''}: ya no se trabaja. No ofrecer encargo; abajo solo aparece lo que quede en stock.`.replace('  ', ' '));
    }
    return { sinPantalla, sinEncargo: { cargador: noTrabajada('cargador'), bateria: noTrabajada('bateria') }, avisos };
  }

  const conStock = (items) => (items || []).filter((i) => Number(i.stock) > 0);
  const desde = (items) => Math.min(...items.map((i) => i.precio).filter((x) => x > 0));
  const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CL');
  const precioDesde = (items) => { const d = desde(items); return Number.isFinite(d) ? pesos(d) : null; };

  // Por qué le conviene al cliente (se muestra en la vista del cliente; sirve después para la hoja que se imprime).
  const POR_QUE = {
    cargador: 'Un cargador compatible y en buen estado cuida la batería y la placa de tu equipo.',
    bateria: 'Con los años la batería pierde autonomía: cambiarla te devuelve tiempo sin estar enchufado.',
    pantalla: 'Es la pantalla que calza con tu modelo; la instalación es gratis al comprarla.',
    mantencion: 'La limpieza interna baja la temperatura y ayuda a que el equipo dure más.',
  };

  // Qué decirle al vendedor. edad = años del equipo (null si no se sabe); vino = 'cargador' | 'bateria' | 'pantalla' | 'servicio' | ''.
  // Devuelve como máximo dos sugerencias; las notas (nota: true) avisan lo que NO hay que ofrecer y no cuentan para el tope.
  function sugerencias({ modelo, edad, umbral = 6, vino = '', ficha, servicios = [] }) {
    const reglas = reglasCatalogo(modelo), marca = marcaDe(modelo), salida = [], notas = [];
    const bat = (ficha && ficha.bateria) || [], car = (ficha && ficha.cargador) || [];
    const limpieza = servicios.find((s) => s.clave === 'limpieza'), instalar = servicios.find((s) => s.clave === 'instalacion');
    const conocida = Number.isFinite(edad);
    if (vino !== 'bateria' && conocida && edad >= umbral) {
      const disponibles = conStock(bat);
      if (disponibles.length && !reglas.sinEncargo.bateria) {
        const p = precioDesde(disponibles);
        salida.push({ id: 'bateria', titulo: 'Ofrece la batería', frase: `Tu ${modelo} ya tiene cerca de ${edad} años. Tenemos la batería compatible${p ? ' desde ' + p : ''}. ¿Cuánto te está durando la tuya?`, porque: `${edad} años · hay stock` });
      } else if (bat.length && !reglas.sinEncargo.bateria) {
        salida.push({ id: 'bateria-encargo', titulo: 'Ofrece encargar la batería', frase: 'La batería de tu modelo llega dentro de la semana. ¿Te avisamos?', porque: 'Publicada, sin stock' });
      } else {
        notas.push({ id: 'bateria-no', nota: true, titulo: 'Batería: no la ofrezcas', frase: bat.length ? 'Esta marca de batería ya no se trabaja.' : 'No hay batería publicada para este modelo. Si la pide, anótalo y confirma con el número de parte.' });
      }
    }
    if (vino === 'bateria' && conStock(car).length && !reglas.sinEncargo.cargador) {
      const p = precioDesde(conStock(car));
      salida.push({ id: 'cargador', titulo: 'Pregunta por el cargador', frase: '¿Tu cargador carga bien? ¿Tiene el cable dañado?', porque: `Hay compatible en stock${p ? ' desde ' + p : ''}` });
    }
    if (vino === 'pantalla' && !reglas.sinPantalla) salida.push({ id: 'bisagra', titulo: 'Revisa las bisagras', frase: 'Antes de instalar miremos las bisagras, para que no se vuelva a quebrar.', porque: 'La pantalla suele romperse con bisagras duras' });
    if (vino === 'servicio' && conocida && edad >= 5) {
      const partes = [limpieza && `limpieza ${pesos(limpieza.precio)}`, instalar && `instalación ${pesos(instalar.precio)}`, 'el disco'].filter(Boolean);
      salida.push({ id: 'renueva', titulo: `Propón «Renueva tu ${marca || 'equipo'}»`, frase: `Con limpieza y un disco SSD tu ${modelo} vuelve a andar rápido.`, porque: partes.join(' + ') });
    } else if (vino !== 'servicio' && (!conocida || edad >= 3)) {
      salida.push({ id: 'mantencion', titulo: `Ofrece mantención para su ${marca || 'equipo'}`, frase: `También hacemos la mantención del ${modelo}${limpieza ? ': limpieza interna por ' + pesos(limpieza.precio) : ''}.`, porque: conocida ? 'Equipo de 3 años o más' : 'Sin año confirmado' });
    }
    if (!conocida) notas.push({ id: 'sin-anio', nota: true, titulo: 'Falta el año del equipo', frase: 'Pregunta «¿Hace cuánto lo tienes?» y anótalo arriba.' });
    return salida.slice(0, 2).concat(notas);
  }

  // Sin saber el equipo (camino «Por características») no se puede afirmar qué es compatible ni que haya stock: se sugiere qué preguntar según lo que
  // vino a buscar. tipo = 'cargador' | 'bateria' | 'pantalla' | 'servicio'; marca = la del repuesto, si se sabe.
  function sugerenciasSinEquipo({ tipo, marca = null, servicios = [] }) {
    const reglas = reglasCatalogo(marca || ''), salida = [];
    const limpieza = servicios.find((s) => s.clave === 'limpieza');
    if (tipo === 'cargador' && !reglas.sinEncargo.bateria) salida.push({ id: 'bateria', titulo: 'Pregunta por la batería', frase: '¿Cuánto te está durando la batería? ¿Hace cuánto tienes el equipo?', porque: 'Con el modelo te decimos si tenemos la compatible' });
    if (tipo === 'bateria' && !reglas.sinEncargo.cargador) salida.push({ id: 'cargador', titulo: 'Pregunta por el cargador', frase: '¿Tu cargador carga bien? ¿Tiene el cable dañado?', porque: 'Una batería nueva necesita un cargador en buen estado' });
    if (tipo === 'pantalla') salida.push({ id: 'bisagra', titulo: 'Revisa las bisagras', frase: 'Antes de instalar miremos las bisagras, para que no se vuelva a quebrar.', porque: 'La pantalla suele romperse con bisagras duras' });
    salida.push({ id: 'mantencion', titulo: `Ofrece mantención para su ${marca || 'equipo'}`, frase: `También hacemos la mantención de tu ${marca || 'equipo'}${limpieza ? ': limpieza interna por ' + pesos(limpieza.precio) : ''}.`, porque: POR_QUE.mantencion });
    return salida.slice(0, 2);
  }

  // ── Metas por agregados (modelo B) ──────────────────────────────
  // Cada agregado confirmado en una boleta o factura paga un porcentaje de lo que se cobró por él, según lo que es; además hay un bono según cuántos se junten en
  // el mes (no se acumulan: se paga el del nivel alcanzado). Los porcentajes los definió el dueño; todo se cambia en la pestaña Configurar.
  // Un producto Daxis paga como Daxis aunque sea cargador. `porcentaje` es el de lo que no está en TARIFAS (baterías originales y alternativas, fundas y demás).
  const TARIFAS = [
    { clave: 'daxis', nombre: 'Productos Daxis', porcentaje: 2 },
    { clave: 'pantalla', nombre: 'Pantallas', porcentaje: 1 },
    { clave: 'cargador', nombre: 'Cargadores', porcentaje: 1 },
    { clave: 'limpieza', nombre: 'Limpieza básica', porcentaje: 3 },
    { clave: 'limpiezaAvanzada', nombre: 'Limpieza avanzada', porcentaje: 5 },
    { clave: 'servicio', nombre: 'Otros servicios', porcentaje: 2 },
  ];
  const NOMBRE_OTROS = 'Lo demás (otras baterías, fundas y otros productos)';
  const CODIGOS_LIMPIEZA = { SER009: 'limpieza', SER020: 'limpiezaAvanzada', SER010: 'limpiezaAvanzada' }; // SER010: avanzada de MacBook
  const CONFIG_METAS = {
    porcentaje: 3, porcentajes: Object.fromEntries(TARIFAS.map((t) => [t.clave, t.porcentaje])), metaDia: 3,
    niveles: [{ n: 'Bronce', min: 10, bono: 10000, ben: 'Salir 1 hora antes un viernes' }, { n: 'Plata', min: 25, bono: 25000, ben: 'Medio día libre' }, { n: 'Oro', min: 40, bono: 50000, ben: 'Un día libre' }],
    modelos: { meta: 30, bono: 20000 }, // modelos nuevos con cargador, batería y pantalla enlazados y aprobados en el mes
  };

  const mesChile = (fecha) => new Date(fecha).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' }).slice(0, 7);

  // Modelos que cada persona enlazó en el mes, a partir de sus propuestas de «Modelos compatibles». Uno está completo cuando ESA persona enlazó las tres
  // categorías y las tres están aprobadas; cuenta en el mes en que propuso la última. Las rechazadas no cuentan.
  function modelosDelMes(propuestas, mes) {
    const grupos = new Map();
    for (const p of propuestas || []) {
      if (p.estado === 'rechazada' || !CATEGORIAS.includes(p.tipo)) continue;
      const clave = JSON.stringify([p.creado_por, p.marca_norm, p.modelo_norm]);
      const g = grupos.get(clave) || { quien: p.creado_por, modelo: `${p.marca} ${p.modelo}`, tipos: new Map() };
      const t = g.tipos.get(p.tipo);
      const nuevo = { aprobada: p.estado === 'aprobada', creado: new Date(p.creado_en).getTime() };
      // De una categoría con varias propuestas vale la aprobada más antigua.
      if (!t || (nuevo.aprobada && !t.aprobada) || (nuevo.aprobada === t.aprobada && nuevo.creado < t.creado)) g.tipos.set(p.tipo, nuevo);
      grupos.set(clave, g);
    }
    const salida = new Map();
    for (const g of grupos.values()) {
      const tipos = [...g.tipos.values()];
      if (mesChile(Math.max(...tipos.map((t) => t.creado))) !== mes) continue;
      const m = salida.get(g.quien) || { completos: [], porAprobar: [], aMedias: [] };
      const faltan = CATEGORIAS.filter((c) => !g.tipos.has(c));
      if (faltan.length) m.aMedias.push({ modelo: g.modelo, faltan });
      else if (tipos.every((t) => t.aprobada)) m.completos.push({ modelo: g.modelo });
      else m.porAprobar.push({ modelo: g.modelo });
      salida.set(g.quien, m);
    }
    return salida;
  }
  const bonoModelos = (completos, config) => { const m = (config || CONFIG_METAS).modelos || CONFIG_METAS.modelos; return completos >= m.meta ? m.bono : 0; };

  // Lo que el cliente vino a buscar no cuenta: es el primer producto de ese tipo (o, si no lo llevó, el primero de la venta).
  function marcarPedido(items, pidio) {
    const base = items.findIndex((i) => i.tipo === pidio);
    return items.map((i, n) => ({ ...i, base: n === (base >= 0 ? base : 0) }));
  }
  const comision = (monto, porcentaje) => Math.round((Number(monto) || 0) * (Number(porcentaje) || 0) / 100);
  // En qué tarifa cae un agregado ({ tipo, sku, nombre }); 'otros' si en ninguna.
  function tarifaDe(item) {
    const sku = String(item?.sku || '').toUpperCase();
    if (item?.tipo === 'servicio' || /^SER\d/.test(sku)) return CODIGOS_LIMPIEZA[sku] || 'servicio';
    if (calidadDe(sku, item?.nombre) === 'daxis') return 'daxis';
    return item?.tipo === 'pantalla' || item?.tipo === 'cargador' ? item.tipo : 'otros';
  }
  function porcentajeDe(item, config) {
    const cfg = config || CONFIG_METAS, clave = tarifaDe(item);
    return Number(clave === 'otros' ? cfg.porcentaje : cfg.porcentajes?.[clave] ?? CONFIG_METAS.porcentajes[clave]) || 0;
  }
  // Para mostrar la tabla vigente: [{ clave, nombre, porcentaje }].
  const tarifas = (config) => TARIFAS.map((t) => ({ ...t, porcentaje: config?.porcentajes?.[t.clave] ?? t.porcentaje }))
    .concat({ clave: 'otros', nombre: NOMBRE_OTROS, porcentaje: config?.porcentaje ?? CONFIG_METAS.porcentaje });
  const ordenados = (niveles) => [...(niveles || [])].sort((a, b) => a.min - b.min);
  const nivelDe = (niveles, cantidad) => ordenados(niveles).filter((n) => cantidad >= n.min).pop() || null;
  const siguienteNivel = (niveles, cantidad) => ordenados(niveles).find((n) => cantidad < n.min) || null;

  // Unidades y monto (con IVA) que trae el documento por código.
  function porCodigo(lineas) {
    const m = new Map();
    for (const l of lineas || []) {
      const sku = String(l.sku || '').toUpperCase(), cantidad = Number(l.cantidad) || 0;
      if (!sku || cantidad <= 0) continue;
      const a = m.get(sku) || { cantidad: 0, monto: 0 };
      m.set(sku, { cantidad: a.cantidad + cantidad, monto: a.monto + (Number(l.monto) || 0) });
    }
    return m;
  }

  // Cruza lo agregado en la atención con las líneas de la boleta o factura. Lo pedido por el cliente consume su unidad primero.
  function cruzarBoleta(items, lineas) {
    const hay = porCodigo(lineas), usadas = new Map();
    const orden = [...items.keys()].sort((a, b) => Number(!!items[b].base) - Number(!!items[a].base) || a - b);
    const salida = items.map((i) => ({ ...i }));
    for (const n of orden) {
      const it = salida[n], sku = String(it.sku || '').toUpperCase();
      const l = hay.get(sku), u = usadas.get(sku) || 0;
      if (l && u < l.cantidad) { usadas.set(sku, u + 1); it.estado = 'confirmado'; it.monto = Math.round(l.monto / l.cantidad); }
      else { it.estado = 'no_esta'; it.monto = 0; }
    }
    return salida;
  }

  // Devoluciones (líneas de las notas de crédito del documento): cada unidad devuelta anula un confirmado de ese código, primero los agregados.
  function aplicarDevoluciones(items, lineasNC) {
    const hay = porCodigo(lineasNC);
    const salida = items.map((i) => ({ ...i }));
    for (const [sku, l] of hay) {
      let quedan = l.cantidad;
      const candidatos = salida.filter((i) => String(i.sku).toUpperCase() === sku && i.estado === 'devuelto');
      quedan -= candidatos.length; // ya marcados en una revisión anterior
      for (const i of [...salida].sort((a, b) => Number(!!a.base) - Number(!!b.base))) {
        if (quedan <= 0) break;
        if (String(i.sku).toUpperCase() === sku && i.estado === 'confirmado') { i.estado = 'devuelto'; quedan--; }
      }
    }
    return salida;
  }

  // Cifras del mes de UNA persona a partir de sus atenciones (cada una: { estado, items: [{ base, estado, monto }] }).
  function resumenMetas(atenciones, config) {
    const cfg = config || CONFIG_METAS;
    let confirmados = 0, porConfirmar = 0, porAgregado = 0, conAgregado = 0, venta = 0;
    for (const a of atenciones || []) {
      const extras = (a.items || []).filter((i) => !i.base);
      let cuenta = false;
      for (const i of extras) {
        if (i.estado === 'confirmado') { confirmados++; venta += i.monto || 0; porAgregado += comision(i.monto, porcentajeDe(i, cfg)); cuenta = true; }
        else if (i.estado === 'por_confirmar') porConfirmar++;
      }
      if (cuenta) conAgregado++;
    }
    const nivel = nivelDe(cfg.niveles, confirmados), siguiente = siguienteNivel(cfg.niveles, confirmados);
    const bono = nivel ? nivel.bono : 0;
    return { atenciones: (atenciones || []).length, conAgregado, confirmados, porConfirmar, venta, porAgregado, bono, total: porAgregado + bono, nivel, siguiente };
  }

  return { CONFIG_METAS, TARIFAS, tarifaDe, porcentajeDe, tarifas, modelosDelMes, bonoModelos, marcarPedido,comision, nivelDe, siguienteNivel, cruzarBoleta, aplicarDevoluciones, resumenMetas, CATEGORIAS,NOMBRE_CATEGORIA, NOMBRE_CALIDAD, ORDEN_CALIDAD, POR_QUE, palabras, claveModelo, palabrasDeBusqueda, coincideModelo, nombreModelo, esVarios, marcaDe, calidadDe, reglasCatalogo, sugerencias, sugerenciasSinEquipo, conStock, precioDesde, pesos };
});
