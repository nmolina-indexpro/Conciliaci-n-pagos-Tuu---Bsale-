// /public/proyeccion-calculo.js
// Cálculo de la página "Proyección 2027" (solo para el dueño, ver lib/acceso-privado.js): base del año, metas de crecimiento, presupuesto de compras
// y comparativa de costo nacional vs importado. Funciones puras (sin DOM ni red): en el navegador quedan en window.PROY y en Node se cargan con import (así se prueban).
//
// Cómo se piensa el plan (todo en NETO, sin IVA):
//  1. BASE = ventas del año base (por SKU y mes). El mes en curso viene incompleto: se completa con un factor de cierre (estacionalidad del año anterior, o lineal).
//  2. META = unidades base x (1 + crecimiento). El crecimiento puede ser global o distinto por categoría. Precio y costo pueden variar.
//  3. COMPRAS = lo que hay que comprar para vender la meta y terminar el año con la cobertura de stock pedida (en meses de venta), descontando el stock de hoy
//     y lo que viene en camino. Se simula mes a mes por SKU, con la estacionalidad de su categoría. INVERSIÓN = compras x costo unitario.
//  4. ORIGEN: cada SKU es nacional o importado (por el proveedor de su última compra en Bsale, por estar en Productos en tránsito, por ser "Daxis", o a mano).
//     La comparativa muestra costo, precio y margen de cada origen y permite simular cuánto cambia el costo si se importa más o menos.
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(); else raiz.PROY = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const COBERTURA_MAX = 6;
  const SIN_CATEGORIA = 'Sin categoría';
  const MIN_UNIDADES_ESTACIONALIDAD = 24; // una categoría con menos unidades en el año usa la estacionalidad de toda la empresa (la propia sería puro ruido)

  const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
  const redondear = (n, d = 0) => { const k = 10 ** d; return Math.round(num(n) * k) / k; };
  const suma = (arr) => arr.reduce((s, x) => s + num(x), 0);
  const cero12 = () => new Array(12).fill(0);
  const acotar = (n, a, b) => Math.min(b, Math.max(a, n));
  const mesDe = (periodo) => Number(String(periodo).slice(5, 7)) - 1; // 'AAAA-MM' -> 0..11
  const anioDe = (periodo) => Number(String(periodo).slice(0, 4));

  // ------------------------------------------------------------------ supuestos
  const CONFIG_DEFECTO = {
    crecimiento: 10,           // % de unidades sobre la base (global)
    precioVar: 0,              // % de cambio del precio de venta
    costoNacionalVar: 0,       // % de cambio esperado del costo de lo comprado en Chile (inflación, proveedores)
    costoImportadoVar: 0,      // % de cambio esperado del costo de lo importado (dólar, flete)
    recargoImportacion: 0,     // % que se suma al costo importado que informa Bsale (flete, aduana y gastos que Bsale no trae)
    coberturaMeses: 2,         // meses de venta que debe cubrir el stock al terminar cada mes
    completarMesActual: true,  // completar el mes en curso con el factor de cierre
    proveedoresImportados: ['Daxis'], // proveedores de la última compra cuyo producto se considera importado
    categorias: {},            // nombre -> { crecimiento, precioVar, cobertura, mixImportado, costoNac, costoImp, origen, excluida }
    skus: {},                  // sku -> { excluido, origen }
  };
  const LIMITES = { crecimiento: [-90, 500], precioVar: [-50, 200], costoNacionalVar: [-50, 200], costoImportadoVar: [-50, 200], recargoImportacion: [0, 300], coberturaMeses: [0, COBERTURA_MAX], mixImportado: [0, 100] };

  function limpiarNumero(valor, [min, max], defecto) {
    if (valor === '' || valor == null) return defecto;
    const n = Number(valor);
    return Number.isFinite(n) ? acotar(n, min, max) : defecto;
  }
  // Deja la configuración completa y dentro de límites (lo que llega de la base o de la pantalla puede venir a medias).
  function normalizarConfig(c) {
    const e = c && typeof c === 'object' ? c : {};
    const out = {
      crecimiento: limpiarNumero(e.crecimiento, LIMITES.crecimiento, CONFIG_DEFECTO.crecimiento),
      precioVar: limpiarNumero(e.precioVar, LIMITES.precioVar, 0),
      costoNacionalVar: limpiarNumero(e.costoNacionalVar, LIMITES.costoNacionalVar, 0),
      costoImportadoVar: limpiarNumero(e.costoImportadoVar, LIMITES.costoImportadoVar, 0),
      recargoImportacion: limpiarNumero(e.recargoImportacion, LIMITES.recargoImportacion, 0),
      coberturaMeses: limpiarNumero(e.coberturaMeses, LIMITES.coberturaMeses, CONFIG_DEFECTO.coberturaMeses),
      completarMesActual: e.completarMesActual !== false,
      proveedoresImportados: Array.isArray(e.proveedoresImportados) ? e.proveedoresImportados.map((s) => String(s).trim()).filter(Boolean).slice(0, 20) : CONFIG_DEFECTO.proveedoresImportados.slice(),
      categorias: {}, skus: {},
    };
    for (const [nombre, v] of Object.entries(e.categorias && typeof e.categorias === 'object' ? e.categorias : {})) {
      if (!v || typeof v !== 'object') continue;
      const f = {};
      if (v.crecimiento != null && v.crecimiento !== '') f.crecimiento = limpiarNumero(v.crecimiento, LIMITES.crecimiento, undefined);
      if (v.precioVar != null && v.precioVar !== '') f.precioVar = limpiarNumero(v.precioVar, LIMITES.precioVar, undefined);
      if (v.cobertura != null && v.cobertura !== '') f.cobertura = limpiarNumero(v.cobertura, LIMITES.coberturaMeses, undefined);
      if (v.mixImportado != null && v.mixImportado !== '') f.mixImportado = limpiarNumero(v.mixImportado, LIMITES.mixImportado, undefined);
      if (num(v.costoNac) > 0) f.costoNac = num(v.costoNac);
      if (num(v.costoImp) > 0) f.costoImp = num(v.costoImp);
      if (v.origen === 'importado' || v.origen === 'nacional') f.origen = v.origen;
      if (v.excluida) f.excluida = true;
      for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
      if (Object.keys(f).length) out.categorias[String(nombre).slice(0, 120)] = f;
    }
    for (const [sku, v] of Object.entries(e.skus && typeof e.skus === 'object' ? e.skus : {})) {
      if (!v || typeof v !== 'object') continue;
      const f = {};
      if (v.excluido) f.excluido = true;
      if (v.origen === 'importado' || v.origen === 'nacional') f.origen = v.origen;
      if (Object.keys(f).length) out.skus[String(sku).slice(0, 80)] = f;
    }
    return out;
  }

  // ------------------------------------------------------------------ origen (nacional / importado)
  const RE_DAXIS = /daxis/i;
  // Compra internacional directa: la recepción de Bsale llega SIN número de referencia («Sin Documento Nº 11997», solo el correlativo) o con una guía MTJ (código del proveedor, ej. «Guía Nº MTJZH3175»).
  // lib/proyeccion.js (extraerCompras) guarda esas recepciones con este nombre de proveedor. Siempre cuenta como importado, pero SOLO para los productos donde se importa (aplicaImportacionDirecta).
  const PROV_DIRECTA = 'Importación directa';
  const RE_PROV_DIRECTA = /importaci[oó]n directa/i;
  function esProveedorImportado(nombre, lista) {
    const t = String(nombre || '').toLowerCase();
    if (!t) return false;
    if (RE_PROV_DIRECTA.test(t)) return true;
    return (lista || []).some((p) => p && t.includes(String(p).toLowerCase()));
  }
  // Dónde se importa de verdad: pantallas de notebook y de all-in-one, cargadores originales (menos Asus, que no se puede importar) y baterías originales solo HP y Dell.
  // Fuera de eso una recepción sin referencia o con MTJ no prueba importación (se ignora como pista de origen). Se mira categoría + nombre + marca del producto.
  // Las 6 líneas que se comparan nacional vs importado (todo lo demás no se trae importado y queda fuera de la comparativa).
  const GRUPOS_COMPARABLES = ['Pantallas notebook', 'Pantallas all-in-one', 'Cargadores originales', 'Baterías originales', 'Cargadores Daxis', 'Baterías Daxis'];
  // Línea comparable de un producto (por categoría + nombre + marca) o null si no es una de las 6.
  function grupoProducto(s) {
    const cat = String((s && s.cat) || ''), nombre = String((s && s.nombre) || ''), marca = String((s && s.marca) || '');
    if (!cat || /^sin (tipo|categor[ií]a)$/i.test(cat.trim())) return null; // los productos sin tipo en Bsale no entran a la comparativa
    const t = `${cat} ${nombre} ${marca}`, cn = `${cat} ${nombre}`;
    if (/pantall/i.test(cat) || /^\s*pantall/i.test(nombre)) {
      if (/celular|tablet|monitor/i.test(t)) return null;
      if (/all[\s-]*in[\s-]*one|\baio\b/i.test(t)) return 'Pantallas all-in-one';
      return /note|port[aá]til|laptop/i.test(t) ? 'Pantallas notebook' : null;
    }
    const carg = /cargador/i.test(cat) || /^\s*cargador/i.test(nombre), bat = /bater/i.test(cat) || /^\s*bater/i.test(nombre);
    if (!carg && !bat) return null;
    const tipo = carg ? 'Cargadores' : 'Baterías';
    if (RE_DAXIS.test(t)) return `${tipo} Daxis`;
    return /original/i.test(cn) && !/gen[eé]ric|compatible|alternativ/i.test(cn) ? `${tipo} originales` : null;
  }
  function aplicaImportacionDirecta(s) {
    const g = grupoProducto(s);
    if (!g) return false;
    const t = `${(s && s.nombre) || ''} ${(s && s.marca) || ''}`;
    if (g === 'Cargadores originales') return !/\basus\b/i.test(t);
    if (g === 'Baterías originales') return /\b(hp|dell)\b/i.test(t);
    return true;
  }
  // Quita las compras «Importación directa» de los productos donde no se importa (así no cambian su origen ni la comparación del mismo producto).
  function depurarCompras(s) {
    const compras = Array.isArray(s.compras) ? s.compras : [];
    if (aplicaImportacionDirecta(s) || !compras.some((c) => RE_PROV_DIRECTA.test(String(c[0] || ''))) && !(Array.isArray(s.prov) && RE_PROV_DIRECTA.test(String(s.prov[0] || '')))) return { prov: s.prov || null, compras };
    const limpias = compras.filter((c) => !RE_PROV_DIRECTA.test(String(c[0] || '')));
    return { prov: limpias[0] || null, compras: limpias };
  }
  // sku: { sku, cat, marca, nombre, prov: [proveedor, fecha, costo] | null, transito: bool }. Devuelve { origen: 'importado'|'nacional', fuente }.
  // Orden: lo marcado a mano en el SKU, a mano en la categoría, el proveedor de la última compra, estar en Productos en tránsito, "Daxis" en su nombre; si nada, se supone nacional.
  function clasificarOrigen(sku, config) {
    const c = config || CONFIG_DEFECTO;
    const delSku = c.skus && c.skus[sku.sku];
    if (delSku && delSku.origen) return { origen: delSku.origen, fuente: 'manual' };
    const delCat = c.categorias && c.categorias[sku.cat];
    if (delCat && delCat.origen) return { origen: delCat.origen, fuente: 'manual' };
    const prov = depurarCompras(sku).prov;
    if (Array.isArray(prov) && prov[0]) return { origen: esProveedorImportado(prov[0], c.proveedoresImportados) ? 'importado' : 'nacional', fuente: 'recepcion' };
    if (sku.transito) return { origen: 'importado', fuente: 'transito' };
    if (RE_DAXIS.test(`${sku.cat || ''} ${sku.marca || ''} ${sku.nombre || ''}`)) return { origen: 'importado', fuente: 'nombre' };
    return { origen: 'nacional', fuente: 'supuesto' };
  }

  // ------------------------------------------------------------------ base del año
  // datos: { anioBase, parcial: { periodo, factor } | null, skus: [{ sku, nombre, cat, marca, costo, stock, camino, ult, prov, compras, transito }], ventas: [[indiceSku, 'AAAA-MM', unidades, neto]] }
  function construirBase(datos, config) {
    const cfg = normalizarConfig(config);
    const anio = datos.anioBase, previo = anio - 1;
    const parcial = datos.parcial && datos.parcial.periodo && anioDe(datos.parcial.periodo) === anio && cfg.completarMesActual ? datos.parcial : null;
    const factor = parcial ? Math.max(1, num(parcial.factor) || 1) : 1;
    const mesParcial = parcial ? mesDe(parcial.periodo) : -1;
    const lista = (datos.skus || []).map((s) => {
      const origen = clasificarOrigen(s, cfg);
      const dep = depurarCompras(s);
      // última compra de cada origen (dentro de la ventana de compras que lee el servidor): el costo de un producto es el de la compra de SU origen, no el último costo de cualquier origen
      const ultima = (arr) => arr.filter((c) => num(c[2]) > 0).sort((a, b) => String(b[1]).localeCompare(String(a[1])))[0] || null;
      const ultImp = ultima(dep.compras.filter((c) => esProveedorImportado(c[0], cfg.proveedoresImportados)));
      const ultNac = ultima(dep.compras.filter((c) => !esProveedorImportado(c[0], cfg.proveedoresImportados)));
      // Reparto de las unidades vendidas entre origen nacional e importado: si el producto se compró en los dos orígenes (24 meses), según las unidades compradas en cada uno
      // (c[6]); si no, todo en su origen. Un origen marcado a mano o por tránsito/nombre manda sobre las compras.
      const unidades = (arr) => arr.reduce((a, c) => a + (num(c[6]) > 0 ? num(c[6]) : 0), 0);
      const uI = unidades(dep.compras.filter((c) => esProveedorImportado(c[0], cfg.proveedoresImportados)));
      const uN = unidades(dep.compras.filter((c) => !esProveedorImportado(c[0], cfg.proveedoresImportados)));
      const dividido = origen.fuente === 'recepcion' && !!ultImp && !!ultNac && uI > 0 && uN > 0;
      const shareImp = dividido ? uI / (uI + uN) : (origen.origen === 'importado' ? 1 : 0);
      return { ...s, prov: dep.prov, compras: dep.compras, ultImp, ultNac, dividido, shareImp, grupo: grupoProducto(s), cat: s.cat || SIN_CATEGORIA, origen: origen.origen, origenFuente: origen.fuente,
        u0: cero12(), v0: cero12(), uBruto0: cero12(), uP: cero12(), vP: cero12() };
    });
    for (const [i, periodo, u, v] of datos.ventas || []) {
      const s = lista[i]; if (!s) continue;
      const a = anioDe(periodo), m = mesDe(periodo);
      if (a === anio) { s.uBruto0[m] += num(u); const f = m === mesParcial ? factor : 1; s.u0[m] += num(u) * f; s.v0[m] += num(v) * f; }
      else if (a === previo) { s.uP[m] += num(u); s.vP[m] += num(v); }
    }
    for (const s of lista) {
      s.U0 = suma(s.u0); s.V0 = suma(s.v0); s.UP = suma(s.uP); s.VP = suma(s.vP);
      s.restoMes = mesParcial >= 0 ? s.u0[mesParcial] - s.uBruto0[mesParcial] : 0; // lo que falta por vender del mes en curso (estimado)
    }
    // costo de reposición de cada SKU: el último costo conocido; si no hay, el promedio ponderado de su categoría (marcado como estimado)
    // Orden: la última compra del MISMO origen del producto; si no hay, el último costo que informa Bsale; si no, el promedio de su categoría y origen (marcado como estimado).
    const sumas = new Map(), sumasCat = new Map();
    for (const s of lista) {
      const delOrigen = s.origen === 'importado' ? s.ultImp : s.ultNac;
      if (delOrigen) { s.costoBase = num(delOrigen[2]); s.costoEstimado = false; s.costoFuente = 'compra'; }
      else if (num(s.costo) > 0) { s.costoBase = num(s.costo); s.costoEstimado = false; s.costoFuente = 'bsale'; }
      else s.costoBase = 0;
      if (s.costoBase > 0 && s.U0 > 0) {
        for (const [m, k] of [[sumas, `${s.cat}|${s.origen}`], [sumasCat, s.cat]]) { const x = m.get(k) || { c: 0, u: 0 }; x.c += s.costoBase * s.U0; x.u += s.U0; m.set(k, x); }
      }
    }
    for (const s of lista) {
      if (s.costoBase > 0) continue;
      const x = sumas.get(`${s.cat}|${s.origen}`) || sumasCat.get(s.cat);
      s.costoBase = x && x.u > 0 ? x.c / x.u : 0; s.costoEstimado = s.costoBase > 0; s.costoFuente = s.costoEstimado ? 'promedio' : 'sin';
    }
    // estacionalidad: participación de cada mes en el año, de la categoría y de toda la empresa
    const porCat = new Map(); const empresa = cero12();
    for (const s of lista) { if (!porCat.has(s.cat)) porCat.set(s.cat, cero12()); const a = porCat.get(s.cat); for (let m = 0; m < 12; m++) { a[m] += s.u0[m]; empresa[m] += s.u0[m]; } }
    const compartir = (arr) => { const t = suma(arr); return t > 0 ? arr.map((x) => x / t) : new Array(12).fill(1 / 12); };
    const shEmpresa = compartir(empresa);
    const estacionalidad = {};
    for (const [cat, arr] of porCat) estacionalidad[cat] = suma(arr) >= MIN_UNIDADES_ESTACIONALIDAD ? compartir(arr) : shEmpresa;
    return { anio, previo, factorCierre: factor, mesParcial, skus: lista, estacionalidad, shEmpresa, config: cfg };
  }

  // ------------------------------------------------------------------ compras (simulación mes a mes)
  // T: unidades a vender en el año; sh: participación mensual; stock0: stock al 1 de enero (incluye lo que viene en camino); cob: meses de cobertura al cierre de cada mes.
  function simularCompras(T, sh, stock0, cob) {
    const dem = sh.map((s) => T * s), dem2 = dem.concat(dem); // después de diciembre se repite el mismo patrón (solo para mirar hacia adelante)
    const enteros = Math.floor(cob), frac = cob - enteros;
    const compras = cero12(); let stock = Math.max(0, stock0);
    for (let m = 0; m < 12; m++) {
      let objetivo = 0;
      for (let k = 1; k <= enteros; k++) objetivo += dem2[m + k];
      if (frac > 0) objetivo += frac * dem2[m + enteros + 1];
      const falta = dem[m] + objetivo - stock;
      const compra = falta > 0 ? falta : 0;
      compras[m] = compra; stock = stock + compra - dem[m];
    }
    return { compras, stockFinal: stock, total: suma(compras) };
  }

  function mezclaDeCategoria(skusCat, cfgCat, recargoPct = 0) {
    // costo medio de cada origen en la categoría (ponderado por unidades base) y qué parte de las unidades es importada
    let uImp = 0, uNac = 0, cImp = 0, cNac = 0, uCImp = 0, uCNac = 0;
    for (const s of skusCat) {
      if (s.U0 <= 0) continue;
      // las unidades se reparten entre los dos orígenes según lo comprado en cada uno (shareImp); el costo de cada origen es el de su última compra ahí
      const si = s.shareImp != null ? s.shareImp : (s.origen === 'importado' ? 1 : 0);
      const wI = s.U0 * si, wN = s.U0 * (1 - si);
      const cI = s.ultImp && num(s.ultImp[2]) > 0 ? num(s.ultImp[2]) * (1 + recargoPct / 100) : (s.origen === 'importado' ? num(s.costoEfectivo0) : 0);
      const cN = s.ultNac && num(s.ultNac[2]) > 0 ? num(s.ultNac[2]) : (s.origen !== 'importado' ? num(s.costoEfectivo0) : 0);
      uImp += wI; uNac += wN;
      if (wI > 0 && cI > 0) { cImp += cI * wI; uCImp += wI; }
      if (wN > 0 && cN > 0) { cNac += cN * wN; uCNac += wN; }
    }
    const total = uImp + uNac;
    // si ningún producto de la categoría se compra hoy en un origen, el costo de ese origen sale de los que tuvieron una compra ahí (24 meses): p. ej. cargadores que hoy se compran en Chile pero también se importaron
    const deOtro = (origen) => {
      let c = 0, u = 0;
      for (const s of skusCat) {
        const x = origen === 'importado' ? s.ultImp : s.ultNac;
        if (s.U0 > 0 && s.origen !== origen && x && num(x[2]) > 0) { c += num(x[2]) * (origen === 'importado' ? 1 + recargoPct / 100 : 1) * s.U0; u += s.U0; }
      }
      return u > 0 ? c / u : null;
    };
    const costoImp = cfgCat && cfgCat.costoImp > 0 ? cfgCat.costoImp : (uCImp > 0 ? cImp / uCImp : deOtro('importado'));
    const costoNac = cfgCat && cfgCat.costoNac > 0 ? cfgCat.costoNac : (uCNac > 0 ? cNac / uCNac : deOtro('nacional'));
    return { s0: total > 0 ? (uImp / total) * 100 : 0, costoImp, costoNac, uImp, uNac };
  }

  // Plan completo para una configuración. opciones.crecimientoGlobal: fuerza un % igual para todas las categorías (así se arman los escenarios).
  function planificar(base, opciones) {
    const cfg = base.config;
    const op = opciones || {};
    const forzado = op.crecimientoGlobal != null;
    const gGlobal = forzado ? num(op.crecimientoGlobal) : cfg.crecimiento;
    const porCat = new Map();
    for (const s of base.skus) { if (!porCat.has(s.cat)) porCat.set(s.cat, []); porCat.get(s.cat).push(s); }
    const recargo = 1 + cfg.recargoImportacion / 100;
    // costo de reposición: el de su origen; si se compra en los dos, el promedio de las dos últimas compras según el reparto de unidades (la importada con el recargo)
    for (const s of base.skus) s.costoEfectivo0 = s.dividido ? num(s.ultNac[2]) * (1 - s.shareImp) + num(s.ultImp[2]) * recargo * s.shareImp : s.costoBase * (s.origen === 'importado' ? recargo : 1);

    const cats = [], skusOut = [];
    const totalMes = { v0: cero12(), v1: cero12(), u0: cero12(), u1: cero12(), compraUnid: cero12(), inversion: cero12() };
    for (const [nombre, lista] of porCat) {
      const cc = cfg.categorias[nombre] || {};
      const excluidaCat = !!(cfg.categorias[nombre] && cfg.categorias[nombre].excluida);
      const g = forzado ? gGlobal : (cc.crecimiento != null ? cc.crecimiento : gGlobal);
      const pv = cc.precioVar != null ? cc.precioVar : cfg.precioVar;
      const cob = cc.cobertura != null ? cc.cobertura : cfg.coberturaMeses;
      const sh = base.estacionalidad[nombre] || base.shEmpresa;
      const mezcla = mezclaDeCategoria(lista, cfg.categorias[nombre], cfg.recargoImportacion);
      let factorMezcla = 1, mezclaAplicada = false;
      const mixObjetivo = cfg.categorias[nombre] && cfg.categorias[nombre].mixImportado != null ? cfg.categorias[nombre].mixImportado : null;
      if (mixObjetivo != null && mezcla.costoImp > 0 && mezcla.costoNac > 0) {
        const s0 = mezcla.s0 / 100, s1 = mixObjetivo / 100;
        const c0 = mezcla.costoNac * (1 - s0) + mezcla.costoImp * s0, c1 = mezcla.costoNac * (1 - s1) + mezcla.costoImp * s1;
        if (c0 > 0) { factorMezcla = c1 / c0; mezclaAplicada = true; }
      }
      const cat = { nombre, excluida: excluidaCat, g, pv, cob, nSkus: 0, U0: 0, V0: 0, UP: 0, VP: 0, M0: 0, conCosto0: 0, U1: 0, V1: 0, M1: 0, stock: 0, camino: 0, comprasU: 0, inversion: 0, stockFinal: 0,
        origenUImp: 0, costoTot0: 0, uConCosto0: 0, mezcla, mezclaAplicada, factorMezcla, costoUnit1: 0, sinCostoV0: 0, meses: { u0: cero12(), u1: cero12(), v0: cero12(), v1: cero12(), inversion: cero12(), compraUnid: cero12() } };
      for (const s of lista) {
        const excluido = excluidaCat || !!(cfg.skus[s.sku] && cfg.skus[s.sku].excluido);
        const shI = s.shareImp != null ? s.shareImp : (s.origen === 'importado' ? 1 : 0);
        const variacion = 1 + (shI * cfg.costoImportadoVar + (1 - shI) * cfg.costoNacionalVar) / 100;
        const c1 = s.costoEfectivo0 * variacion * factorMezcla;
        const U1 = excluido ? 0 : s.U0 * (1 + g / 100);
        const P0 = s.U0 > 0 ? s.V0 / s.U0 : 0, P1 = P0 * (1 + pv / 100);
        const V1 = U1 * P1;
        const tieneCosto = s.costoEfectivo0 > 0;
        const M0 = tieneCosto ? s.V0 - s.U0 * s.costoEfectivo0 : 0;
        const M1 = tieneCosto ? V1 - U1 * c1 : 0;
        const stock0 = Math.max(0, num(s.stock) + num(s.camino) - Math.max(0, s.restoMes)); // stock al 1 de enero: lo de hoy y lo que viene, menos lo que se venderá del mes en curso
        const sim = U1 > 0 ? simularCompras(U1, sh, stock0, cob) : { compras: cero12(), stockFinal: stock0, total: 0 };
        const inversion = sim.total * c1;
        skusOut.push({ sku: s.sku, nombre: s.nombre, cat: nombre, marca: s.marca, origen: s.origen, origenFuente: s.origenFuente, dividido: !!s.dividido, shareImp: shI, grupo: s.grupo || null, ultNac: s.ultNac || null, ultImp: s.ultImp || null, costoFuente: s.costoFuente, proveedor: Array.isArray(s.prov) ? s.prov[0] : null, ult: s.ult || null,
          U0: s.U0, UP: s.UP, V0: s.V0, P0, P1, c0: s.costoEfectivo0, c1, costoEstimado: s.costoEstimado, sinCosto: !tieneCosto, M0, U1, V1, M1, stock: num(s.stock), camino: num(s.camino),
          cobertura: s.U0 > 0 ? (num(s.stock) + num(s.camino)) / (s.U0 / 12) : null, comprasU: sim.total, inversion, stockFinal: sim.stockFinal, excluido });
        cat.nSkus++; cat.U0 += s.U0; cat.V0 += s.V0; cat.UP += s.UP; cat.VP += s.VP;
        if (tieneCosto) { cat.M0 += M0; cat.conCosto0 += s.V0; cat.M1 += M1; cat.costoTot0 += s.U0 * s.costoEfectivo0; cat.uConCosto0 += s.U0; } else cat.sinCostoV0 += s.V0;
        cat.U1 += U1; cat.V1 += V1; cat.stock += num(s.stock); cat.camino += num(s.camino); cat.comprasU += sim.total; cat.inversion += inversion; cat.stockFinal += sim.stockFinal;
        cat.origenUImp += s.U0 * shI;
        for (let m = 0; m < 12; m++) {
          const dem = U1 * sh[m];
          cat.meses.u0[m] += s.u0[m]; cat.meses.v0[m] += s.v0[m]; cat.meses.u1[m] += dem; cat.meses.v1[m] += dem * P1;
          cat.meses.compraUnid[m] += sim.compras[m]; cat.meses.inversion[m] += sim.compras[m] * c1;
        }
      }
      cat.precio0 = cat.U0 > 0 ? cat.V0 / cat.U0 : null;
      cat.costo0 = cat.uConCosto0 > 0 ? cat.costoTot0 / cat.uConCosto0 : null; // costo medio de lo que sí tiene costo
      cat.margenPct0 = cat.conCosto0 > 0 ? (cat.M0 / cat.conCosto0) * 100 : null;
      cat.pctImportado = cat.U0 > 0 ? (cat.origenUImp / cat.U0) * 100 : 0;
      cat.var = cat.UP > 0 ? ((cat.U0 - cat.UP) / cat.UP) * 100 : null;
      cat.varVenta = cat.VP > 0 ? ((cat.V0 - cat.VP) / cat.VP) * 100 : null;
      cat.cobertura = cat.U0 > 0 ? (cat.stock + cat.camino) / (cat.U0 / 12) : null;
      cats.push(cat);
      for (let m = 0; m < 12; m++) { totalMes.u0[m] += cat.meses.u0[m]; totalMes.u1[m] += cat.meses.u1[m]; totalMes.v0[m] += cat.meses.v0[m]; totalMes.v1[m] += cat.meses.v1[m]; totalMes.compraUnid[m] += cat.meses.compraUnid[m]; totalMes.inversion[m] += cat.meses.inversion[m]; }
    }
    cats.sort((a, b) => b.V0 - a.V0);
    const t = { U0: 0, V0: 0, UP: 0, VP: 0, M0: 0, conCosto0: 0, sinCostoV0: 0, U1: 0, V1: 0, M1: 0, comprasU: 0, inversion: 0, stock: 0, camino: 0 };
    for (const c of cats) for (const k of Object.keys(t)) t[k] += c[k] || 0;
    t.margenPct0 = t.conCosto0 > 0 ? (t.M0 / t.conCosto0) * 100 : null;
    // el margen de la meta se calcula sobre la venta de la meta con costo conocido
    const v1ConCosto = skusOut.reduce((s, x) => s + (x.sinCosto ? 0 : x.V1), 0);
    t.margenPct1 = v1ConCosto > 0 ? (t.M1 / v1ConCosto) * 100 : null;
    t.coberturaCosto = t.V0 > 0 ? (t.conCosto0 / t.V0) * 100 : null;
    t.var = t.UP > 0 ? ((t.U0 - t.UP) / t.UP) * 100 : null;
    t.varVenta = t.VP > 0 ? ((t.V0 - t.VP) / t.VP) * 100 : null;
    t.crecimientoU = t.U0 > 0 ? ((t.U1 - t.U0) / t.U0) * 100 : null;
    t.crecimientoV = t.V0 > 0 ? ((t.V1 - t.V0) / t.V0) * 100 : null;
    return { categorias: cats, skus: skusOut, total: t, meses: totalMes, crecimientoGlobal: gGlobal };
  }

  // Escenarios con el mismo % para todas las categorías, y cuánto cuesta crecer respecto de solo mantener el nivel (0 %).
  function escenarios(base, porcentajes) {
    const lista = (porcentajes && porcentajes.length ? porcentajes : [0, 5, 10, 15]).map(Number);
    const mantener = planificar(base, { crecimientoGlobal: 0 }).total;
    return lista.map((g) => {
      const p = planificar(base, { crecimientoGlobal: g }).total;
      const inversionExtra = p.inversion - mantener.inversion, margenExtra = p.M1 - mantener.M1;
      return { g, unidades: p.U1, venta: p.V1, margen: p.M1, margenPct: p.margenPct1, compras: p.comprasU, inversion: p.inversion, inversionExtra, ventaExtra: p.V1 - mantener.V1, margenExtra,
        retornoExtra: inversionExtra > 0 ? margenExtra / inversionExtra : null };
    });
  }

  // ------------------------------------------------------------------ nacional vs importado
  // Por categoría: costo, precio y margen de lo nacional y de lo importado (ponderado por las unidades base de cada SKU).
  function comparativaOrigen(base) {
    const grupos = new Map();
    const nuevo = () => ({ nSkus: 0, U0: 0, V0: 0, costoU: 0, costoV: 0, costoDe: 0, conCostoV: 0 });
    // Unidades, venta y % importado: según el origen de cada SKU (el de su última compra). Costo y margen de cada origen: de TODOS los SKU de la línea que tengan una compra en ese origen
    // (24 meses), aunque hoy se compren en el otro: un cargador que hoy se compra en Chile pero que también se importó aporta al costo importado.
    const recargo = 1 + base.config.recargoImportacion / 100;
    for (const s of base.skus) {
      if (s.U0 <= 0 || !s.grupo) continue; // solo las 6 líneas que se importan
      if (!grupos.has(s.cat)) grupos.set(s.cat, { nacional: nuevo(), importado: nuevo() });
      const fila = grupos.get(s.cat);
      // unidades y venta repartidas entre los dos orígenes según lo comprado en cada uno (24 meses); un producto que se compra en un solo origen va entero a ese
      const si = s.shareImp != null ? s.shareImp : (s.origen === 'importado' ? 1 : 0);
      const parte = { nacional: 1 - si, importado: si };
      for (const origen of ['nacional', 'importado']) {
        if (parte[origen] <= 0) continue;
        const g = fila[origen];
        g.nSkus++; g.U0 += s.U0 * parte[origen]; g.V0 += s.V0 * parte[origen];
      }
      const costoDe = (origen) => {
        if (s.origen === origen) return s.costoBase > 0 ? (origen === 'importado' ? s.costoBase * recargo : s.costoBase) : 0; // su propio origen: costo de reposición (compra, Bsale o promedio)
        const u = origen === 'importado' ? s.ultImp : s.ultNac;
        return u && num(u[2]) > 0 ? (origen === 'importado' ? num(u[2]) * recargo : num(u[2])) : 0; // el otro origen: solo si de verdad hubo una compra ahí
      };
      for (const origen of ['nacional', 'importado']) {
        const c = costoDe(origen), x = fila[origen];
        // peso del SKU en el costo de ese origen: sus unidades en ese origen; si el reparto no lo incluye pero sí hubo una compra ahí (sin unidades guardadas), todas sus unidades
        const w = parte[origen] > 0 ? s.U0 * parte[origen] : s.U0;
        if (c > 0 && w > 0) { x.costoU += w; x.costoDe += c * w; x.conCostoV += s.V0 * (w / s.U0); x.nSkusCosto = (x.nSkusCosto || 0) + 1; }
      }
    }
    const fin = (g) => {
      const precio = g.U0 > 0 ? g.V0 / g.U0 : null;
      const costo = g.costoU > 0 ? g.costoDe / g.costoU : null;
      const precioConCosto = g.costoU > 0 ? g.conCostoV / g.costoU : null;
      const margenUnit = costo != null && precioConCosto != null ? precioConCosto - costo : null;
      return { nSkus: g.nSkus, nSkusCosto: g.nSkusCosto || 0, U0: g.U0, V0: g.V0, precio, costo, margenUnit, margenPct: margenUnit != null && precioConCosto > 0 ? (margenUnit / precioConCosto) * 100 : null };
    };
    const filas = [];
    for (const [cat, g] of grupos) {
      const nac = fin(g.nacional), imp = fin(g.importado);
      const ambos = nac.costo > 0 && imp.costo > 0;
      filas.push({ cat, nacional: nac, importado: imp, ambos,
        difCostoPct: ambos && nac.costo > 0 && imp.costo > 0 ? ((imp.costo - nac.costo) / nac.costo) * 100 : null,
        difMargenPts: ambos && nac.margenPct != null && imp.margenPct != null ? imp.margenPct - nac.margenPct : null,
        V0: nac.V0 + imp.V0, pctImportado: g.importado.U0 + g.nacional.U0 > 0 ? (g.importado.U0 / (g.importado.U0 + g.nacional.U0)) * 100 : 0 });
    }
    filas.sort((a, b) => b.V0 - a.V0);
    const tot = { nacional: nuevo(), importado: nuevo() };
    for (const g of grupos.values()) for (const o of ['nacional', 'importado']) for (const k of Object.keys(tot[o])) tot[o][k] += g[o][k] || 0;
    return { filas, total: { nacional: fin(tot.nacional), importado: fin(tot.importado) } };
  }

  // SKU que se han comprado en Chile Y importados (según las últimas compras guardadas): el costo de cada origen para el MISMO producto.
  // compras de cada SKU: [[proveedor, fecha, costo], ...] (la última compra de cada proveedor).
  function mismoProducto(base) {
    const lista = base.config.proveedoresImportados;
    const filas = [];
    for (const s of base.skus) {
      if (!s.grupo) continue;
      const compras = Array.isArray(s.compras) ? s.compras : [];
      const imp = compras.filter((c) => esProveedorImportado(c[0], lista) && num(c[2]) > 0).sort((a, b) => String(b[1]).localeCompare(String(a[1])))[0];
      const nac = compras.filter((c) => !esProveedorImportado(c[0], lista) && num(c[2]) > 0).sort((a, b) => String(b[1]).localeCompare(String(a[1])))[0];
      if (!imp || !nac) continue;
      const cImp = num(imp[2]) * (1 + base.config.recargoImportacion / 100), cNac = num(nac[2]);
      const precio = s.U0 > 0 ? s.V0 / s.U0 : null;
      filas.push({ sku: s.sku, nombre: s.nombre, cat: s.cat, U0: s.U0, precio, costoNac: cNac, provNac: nac[0], fechaNac: nac[1], costoImp: cImp, provImp: imp[0], fechaImp: imp[1],
        difPct: cNac > 0 ? ((cImp - cNac) / cNac) * 100 : null, margenNacPct: precio > 0 ? ((precio - cNac) / precio) * 100 : null, margenImpPct: precio > 0 ? ((precio - cImp) / precio) * 100 : null });
    }
    return filas.sort((a, b) => b.U0 - a.U0);
  }

  // Qué parte de la venta tiene el origen sacado de datos reales (compra o tránsito o marcado a mano) y cuál es solo un supuesto.
  function confianzaOrigen(base) {
    const por = { manual: 0, recepcion: 0, transito: 0, nombre: 0, supuesto: 0 };
    let total = 0;
    for (const s of base.skus) { por[s.origenFuente] = (por[s.origenFuente] || 0) + s.V0; total += s.V0; }
    const pct = (k) => (total > 0 ? (por[k] / total) * 100 : 0);
    return { total, porFuente: Object.fromEntries(Object.keys(por).map((k) => [k, pct(k)])), pctSupuesto: pct('supuesto'), pctDato: pct('manual') + pct('recepcion') + pct('transito') };
  }

  // Meses (de la base y del año anterior) que no están completos en Bsale: el plan los trata como cero y quedaría subestimado.
  function mesesFaltantes(cobertura, anio, hoyMes) {
    const lista = [];
    for (let a = anio - 1; a <= anio; a++) for (let m = 1; m <= 12; m++) {
      const p = `${a}-${String(m).padStart(2, '0')}`;
      if (p > hoyMes) continue;
      const c = cobertura && cobertura[p];
      if (!c || !c.completo) lista.push(p);
    }
    return lista;
  }

  return { MESES_CORTOS, CONFIG_DEFECTO, COBERTURA_MAX, normalizarConfig, clasificarOrigen, esProveedorImportado, aplicaImportacionDirecta, grupoProducto, GRUPOS_COMPARABLES, PROV_DIRECTA, construirBase, simularCompras, planificar, escenarios, comparativaOrigen, mismoProducto, confianzaOrigen, mesesFaltantes, redondear };
});
