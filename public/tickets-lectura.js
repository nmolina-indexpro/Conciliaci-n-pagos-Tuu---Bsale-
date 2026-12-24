// /public/tickets-lectura.js
// Lectura más limpia de un ticket: del ingreso de servicio técnico se muestran los datos (sin el párrafo repetido ni los términos y condiciones, que ya van en la
// orden firmada y en el correo al cliente) y en los correos la firma y los avisos quedan plegados. Solo cambia lo que se ve: el texto guardado no se toca.
// Funciones puras: en el navegador quedan en window.LECTURA y en Node se cargan con import (así se prueban).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.LECTURA = fabrica();
})(this, function () {
  const limpiar = (t) => String(t || '').replace(/\r/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  // Cada cláusula de las condiciones va en su línea y parte con su título en mayúsculas.
  const CLAUSULA = /^[ \t]*(T[ÉE]RMINOS Y CONDICIONES\b|(INVENTARIO ADJUNTO|RESPALDO Y PRIVACIDAD|INTERVENCIONES PREVIAS|RIESGOS|GARANT[ÍI]A|ABANDONO):).*$/gm;
  const REPETIDO = /^[ \t]*(Este ticket contiene una ficha adjunta|Ficha de ingreso completada por el cliente).*$/gm;
  const sinTerminos = (texto) => limpiar(String(texto || '').replace(/\r/g, '').replace(CLAUSULA, ''));

  // Ingreso creado desde el formulario: { datos: { 'RUT': …, 'Teléfono': … }, resto } o null si el texto no tiene esa forma.
  function leerIngreso(texto) {
    const lineas = String(texto || '').replace(/\r/g, '').split('\n');
    const inicio = lineas.findIndex((l) => /^\s*Datos del cliente\s*:/i.test(l));
    if (inicio < 0) return null;
    const datos = {};
    let fin = inicio + 1;
    for (; fin < lineas.length; fin++) {
      const m = /^\s*-\s*([^:]+):\s*(.*)$/.exec(lineas[fin]);
      if (m) datos[m[1].trim()] = m[2].trim();
      else if (lineas[fin].trim() || Object.keys(datos).length) break;
    }
    if (!Object.keys(datos).length) return null;
    const otro = [...lineas.slice(0, inicio), ...lineas.slice(fin)].join('\n').replace(REPETIDO, '');
    return { datos, resto: sinTerminos(otro) };
  }

  // Dónde empieza la firma o el aviso fijo de un correo.
  const CIERRE = /^\s*(atte|atentamente|cordialmente|slds|saludos( cordiales)?)\s*[,.:!]*\s*$/i;
  const AVISO = /^\s*(--\s*$|nuestra (tienda|empresa)\b|informaci[óo]n importante a considerar|aviso de confidencialidad|enviado desde )/i;
  const SALUDO = /^\s*(hola|estimad[oa@](\/a)?s?|buen[oa]s? (d[íi]as?|tardes|noches))\b.{0,40}$/i;

  // Correo del hilo: { cabecera: 'Correo enviado a …', visible, oculto }. Solo pliega si antes queda mensaje y lo escondido vale la pena.
  function partirCorreo(texto) {
    let cuerpo = limpiar(texto), cabecera = '';
    const m = /^(Correo (recibido de|enviado a) [^\n]*)(\n|$)/.exec(cuerpo);
    if (m) { cabecera = m[1]; cuerpo = cuerpo.slice(m[0].length).trim(); }
    const lineas = cuerpo.split('\n');
    let hayMensaje = false;
    for (let i = 0; i < lineas.length; i++) {
      const l = lineas[i];
      if (hayMensaje && (CIERRE.test(l) || AVISO.test(l))) {
        const oculto = lineas.slice(i).join('\n').trim();
        if (oculto.split('\n').filter((x) => x.trim()).length >= 3 || oculto.length > 120) return { cabecera, visible: lineas.slice(0, i).join('\n').trim(), oculto };
        break;
      }
      if (l.trim() && !SALUDO.test(l)) hayMensaje = true;
    }
    return { cabecera, visible: cuerpo, oculto: '' };
  }

  return { leerIngreso, partirCorreo, sinTerminos };
});
