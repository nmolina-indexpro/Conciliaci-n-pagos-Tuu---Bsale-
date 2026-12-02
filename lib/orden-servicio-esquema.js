// /lib/orden-servicio-esquema.js
// Definición de la "Ficha de ingreso" de una orden de servicio técnico (el formulario paso a paso que antes vivía en Zoho Forms:
// indexstore.cl/pages/orden-de-servicio). Es la ÚNICA fuente: la página pública la dibuja, el servidor la valida y el ticket la muestra.
// Archivo puro (sin imports) para poder usarlo desde lib/tickets.js sin dependencias circulares.
//
// Tipos de bloque:
//   texto      { id, etiqueta, requerido?, multilinea?, subtipo?: 'telefono'|'email'|'rut', ayuda? }
//   servicio   { id, etiqueta, requerido? }                       (lista de servicios activos del catálogo)
//   casillas   { id, etiqueta, opciones[], requerido?, ayuda? }   (varias opciones; el valor es la lista marcada)
//   seleccion  { id, etiqueta, opciones[], requerido?, otro? }    (una opción; "otro" suma un texto libre)
//   matriz     { id, etiqueta, filas[], columnas[] }              (una caja de texto por fila y columna)
//   fecha      { id, etiqueta, requerido?, hora? }
//   aviso      { texto }                                          (solo texto informativo)
//   aceptacion { id, etiqueta, requerido? }                       (casilla de aceptar)
//   firma      { id, etiqueta, requerido? }                       (el cliente firma con el dedo o el mouse)
//   fotos      { id, etiqueta, max }                              (fotos del equipo)

export const ESQUEMA_FICHA_VERSION = 1;

export const ESQUEMA_FICHA = {
  pasos: [
    { id: 'motivo', titulo: '0. Motivo de consulta', bloques: [
      { tipo: 'texto', id: 'equipo', etiqueta: 'Modelo completo del equipo / N° de serie', requerido: true },
      { tipo: 'servicio', id: 'servicio', etiqueta: 'Servicio a realizar' },
      { tipo: 'texto', id: 'motivo_diagnostico', etiqueta: 'Motivo de diagnóstico (detallado)', multilinea: true },
      { tipo: 'texto', id: 'tipo_servicio', etiqueta: 'Tipo de servicio' },
      { tipo: 'texto', id: 'descripcion', etiqueta: 'Descripción de servicio', multilinea: true, requerido: true, ayuda: '¿Por qué viene? / ¿Qué hay que hacerle?' },
      { tipo: 'fotos', id: 'fotos', etiqueta: 'Equipo del cliente', max: 4 },
      { tipo: 'casillas', id: 'estado_equipo', etiqueta: 'Estado del equipo', requerido: true,
        opciones: ['Equipo enciende', 'Desgaste por uso', 'Deja cargador ORG', 'Deja cargador ALT', 'Equipo con todos los tornillos', 'Daño físico', 'Teclado funcional', 'Cámara funcional', 'Touchpad funcional', 'Equipo no enciende(*)'],
        ayuda: '(*) Equipo NO enciende: no se logra verificar funcionalidad de teclado, cámara, touchpad, etc.' },
      { tipo: 'fecha', id: 'fecha_diagnostico', etiqueta: 'Fecha estimada del diagnóstico', requerido: true },
      { tipo: 'firma', id: 'firma', etiqueta: 'Firma del cliente', requerido: true },
    ] },
    { id: 'aviso', titulo: '1. Aviso de ingreso crítico', bloques: [
      { tipo: 'casillas', id: 'alertas', etiqueta: 'Alertas de manipulación previa', opciones: ['Olor a quemado', 'Olor a tabaco', 'Rastros de líquido/sulfatación.'] },
      { tipo: 'casillas', id: 'clausulas', etiqueta: 'Cláusulas especiales',
        opciones: [
          'EQUIPO NO ENCIENDE / NO DA IMAGEN: El cliente acepta que es imposible validar el estado de la pantalla, teclado, RAM, disco y periféricos. Cualquier falla detectada tras el encendido se considera preexistente.',
          'Exclusión de Batería: Cláusula específica sobre la imposibilidad de verificar ciclos/estado en la revisión preliminar.',
          'Exclusión por Lentitud/HDD: Cláusula que establece que toda falla detectada posreparación en equipos cuyo rendimiento (lentitud) impida una revisión preliminar exhaustiva, se considerará como una condición preexistente.',
        ] },
      { tipo: 'aceptacion', id: 'acepta_terminos', etiqueta: 'Acepto los términos y condiciones de IndexStore', requerido: true, terminos: true },
      { tipo: 'casillas', id: 'pendiente_aprobacion', etiqueta: 'Pendiente de aprobación por correo', opciones: ['Pendiente de aprobación por correo'],
        ayuda: 'Es responsabilidad del cliente responder por correo si acepta los términos y condiciones del servicio para comenzar con la reparación.' },
    ] },
    { id: 'auditoria', titulo: '2. Auditoría técnica de componentes', bloques: [
      { tipo: 'matriz', id: 'discos', etiqueta: 'Disco (capacidad)', filas: ['Disco SSD', 'Disco HDD'], columnas: ['Capacidad 1', 'Capacidad 2', 'No se puede verificar'] },
      { tipo: 'casillas', id: 'procesador', etiqueta: 'Procesador', opciones: ['Intel', 'AMD', 'M1/M2/M3'] },
      { tipo: 'casillas', id: 'ram_slots', etiqueta: 'RAM (slots usados)', opciones: ['1 Slot', '2 Slots'] },
      { tipo: 'texto', id: 'ram_capacidad', etiqueta: 'Capacidad completa RAM' },
      { tipo: 'casillas', id: 'grafica', etiqueta: 'Tarjeta gráfica', opciones: ['Integrada', 'Dedicada'] },
      { tipo: 'texto', id: 'grafica_modelo', etiqueta: 'Modelo tarjeta gráfica (de video)' },
      { tipo: 'casillas', id: 'bateria', etiqueta: 'Estado batería', opciones: ['Hinchada', 'No Carga', 'Sin batería', 'Detalles de uso (Ok)'] },
      { tipo: 'texto', id: 'bateria_fabrica', etiqueta: 'Capacidad de fábrica' },
      { tipo: 'texto', id: 'bateria_actual', etiqueta: 'Capacidad actual' },
      { tipo: 'aviso', texto: 'Capacidad de batería: la capacidad de fábrica (o de diseño) es la energía total que una batería puede almacenar teóricamente cuando es nueva, medida en milivatios-hora (mWh). La capacidad actual (o de carga completa) es la energía máxima que la batería puede retener y suministrar realmente en el presente; este valor disminuye con el uso y el tiempo.' },
      { tipo: 'casillas', id: 'seguridad', etiqueta: 'Seguridad y acceso', opciones: ['Clave BIOS', 'BitLocker ON', 'Find My ON (Mac)', 'Sin clave'] },
      { tipo: 'texto', id: 'clave_usuario', etiqueta: 'Clave usuario' },
    ] },
    { id: 'inspeccion', titulo: '3. Inspección mecánica y estética', bloques: [
      { tipo: 'matriz', id: 'externo', etiqueta: 'Estado externo', filas: ['Rayas en tapa', 'Golpes esquinas', 'Bisagras sueltas', 'Crujido al abrir', 'Antideslizante base', 'Cubre Flex (bisel)', 'Detalles Adicionales'], columnas: ['Detalles'] },
      { tipo: 'casillas', id: 'pantalla', etiqueta: 'Estado pantalla', opciones: ['Píxeles Visibles', 'Manchas blancas', 'Rayas por presión', 'Intermitencia', 'Detalles de uso (ok)'] },
      { tipo: 'casillas', id: 'teclado', etiqueta: 'Estado teclado / touchpad', opciones: ['Teclado OK', 'Touchpad OK', 'Teclas sueltas/Faltantes', 'Pegajoso', 'Touchpad rígido (Alerta batería)'] },
      { tipo: 'casillas', id: 'tornilleria', etiqueta: 'Estado tornillería y sellos', opciones: ['Completa', 'Faltan tornillos', 'Tornillos rodados', 'Sellos 3eros rotos'] },
    ] },
    { id: 'conectividad', titulo: '4. Test de conectividad y accesorios', bloques: [
      { tipo: 'casillas', id: 'puertos', etiqueta: 'Revisión de puertos', opciones: ['USB-A', 'USB-C', 'HDMI', 'SD Card', 'Cliente prefiere no revisar'] },
      { tipo: 'casillas', id: 'jack', etiqueta: 'Estado pin de carga (Jack Power)', opciones: ['Firme', 'Suelto', 'NO se puede comprobar'] },
      { tipo: 'casillas', id: 'perifericos', etiqueta: 'Revisión de periféricos', opciones: ['Parlantes/Audio', 'Webcam', 'Wi-Fi', 'Bluetooth', 'Cliente prefiere no revisar'] },
      { tipo: 'casillas', id: 'accesorios', etiqueta: 'Accesorios que deja', opciones: ['Cargador Original', 'Cargador Alternativo', 'Mochila', 'Funda', 'Sin cargador', 'Sin Accesorios'] },
    ] },
    { id: 'cliente', titulo: '5. Datos del cliente', bloques: [
      { tipo: 'seleccion', id: 'como_nos_conocio', etiqueta: '¿Cómo nos conoció?', requerido: true, otro: true,
        opciones: ['Anuncio de Google', 'Recomendación', 'Redes sociales (instagram, facebook, tik tok, etc)', 'Correo Electrónico'] },
      { tipo: 'texto', id: 'nombre', etiqueta: 'Nombre', requerido: true },
      { tipo: 'texto', id: 'apellido', etiqueta: 'Apellido', requerido: true },
      { tipo: 'texto', id: 'rut', etiqueta: 'RUT', subtipo: 'rut' },
      { tipo: 'texto', id: 'telefono', etiqueta: 'Teléfono (+56)', subtipo: 'telefono' },
      { tipo: 'texto', id: 'email', etiqueta: 'Correo electrónico', subtipo: 'email' },
      { tipo: 'fecha', id: 'fecha_ingreso', etiqueta: 'Fecha de ingreso', requerido: true, hora: true },
      { tipo: 'fecha', id: 'fecha_entrega', etiqueta: 'Fecha estimada de entrega', requerido: true },
    ] },
  ],
};

// Recorre todos los bloques de la ficha (utilidad para validar y para dibujar).
export function bloquesFicha() {
  const r = [];
  for (const p of ESQUEMA_FICHA.pasos) for (const b of p.bloques) r.push({ ...b, paso: p.id });
  return r;
}
