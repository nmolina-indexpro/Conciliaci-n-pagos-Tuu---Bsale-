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

  return { CATEGORIAS, NOMBRE_CATEGORIA, NOMBRE_CALIDAD, ORDEN_CALIDAD, POR_QUE, palabras, claveModelo, palabrasDeBusqueda, coincideModelo, nombreModelo, esVarios, marcaDe, calidadDe, reglasCatalogo, sugerencias, conStock, precioDesde, pesos };
});
