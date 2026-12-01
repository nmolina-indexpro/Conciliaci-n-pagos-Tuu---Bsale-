// /lib/mailing/zoho-referencia.js
// Lo que había en Zoho Campaigns (organización INDEXSTORE) al 1-dic-2026, para consultarlo dentro del ERP (Mailing > Referencia Zoho).
// Son datos fijos extraídos a mano del informe «Campañas enviadas» y de las campañas de noviembre de 2026; no se actualizan solos.
// No incluye correos de personas: la exportación de contactos se guarda aparte, fuera del repositorio.

export const REFERENCIA_ZOHO = {
  extraido: '2026-12-01',
  resumen: {
    campanas_enviadas: 770, campanas_total: 798, enviadas_ultimos_2_anios: 267, contactos_marketing: 18117,
    por_envio: 11600, envios_por_mes: 10, usuario_que_envia: 'lcelis (Lesly)',
    nota: 'El listado de Zoho viene filtrado por «Propietario: Yo» y oculta las campañas de otros usuarios: hay que elegir todos los usuarios activos e inactivos.',
  },
  audiencia: {
    vista: 'Activos 90 días',
    explicacion: 'Los envíos de 2026 no salen a una lista sino a la vista de contactos «Activos 90 días» (contactos de marketing con actividad en los últimos 90 días). Por eso casi todas las listas están vacías.',
  },
  listas: [
    { nombre: 'Shopify ok 11-2024', contactos: 0, creada: '2024-11-15' },
    { nombre: 'Shipify 11-2024', contactos: 0, creada: '2024-11-15' },
    { nombre: 'IndexStore.cl - Sales IQ', contactos: 0, creada: '2022-02-21' },
    { nombre: 'LISTA FACEBOOK', contactos: 0, creada: '2020-02-24' },
    { nombre: 'BASE DE DATOS U', contactos: 32, creada: '2019-09-13' },
    { nombre: 'CONTACTOS NICO', contactos: 0, creada: '2019-07-23' },
    { nombre: 'PRUEBA', contactos: 1090, creada: '2019-01-24' },
    { nombre: 'SOS', contactos: 0, creada: '2018-10-24' },
  ],
  por_anio: [
    { anio: 2019, enviadas: 6, apertura: 19, clic: 0.6 }, { anio: 2020, enviadas: 37, apertura: 21, clic: 1.02 }, { anio: 2021, enviadas: 83, apertura: 24, clic: 1.76 },
    { anio: 2022, enviadas: 133, apertura: 32, clic: 1.11 }, { anio: 2023, enviadas: 140, apertura: 25, clic: 0.2 }, { anio: 2024, enviadas: 116, apertura: 28, clic: 0.17 },
    { anio: 2025, enviadas: 128, apertura: 29, clic: 0.07 }, { anio: 2026, enviadas: 127, apertura: 25, clic: 0.1 },
  ],
  series: [
    { serie: 'Envío express (ofertas por comuna)', envios: 19, apertura: 28, nota: 'Mejor clic de los últimos 2 años (0,6 a 0,8 %)' },
    { serie: 'Limpieza interna (con imágenes)', envios: 10, apertura: 26 }, { serie: 'Reparación de bisagras', envios: 18, apertura: 28, nota: 'Incluye la versión «IA-CONV_text»' },
    { serie: 'Rack: venta y oferta (prueba de asunto)', envios: 17, apertura: 24 }, { serie: 'Cambio de pantalla de notebook', envios: 9, apertura: 27 },
    { serie: 'Filtro de privacidad (venta)', envios: 8, apertura: 25 }, { serie: 'Cont Edu: cuidados del notebook, pasta térmica, servicio técnico', envios: 8, apertura: 26 },
    { serie: 'Respaldo y formateo', envios: 8, apertura: 27 }, { serie: 'Kit de cámaras', envios: 8, apertura: 27 },
    { serie: 'Algunos anuncios importantes (RM y Express, Puntos)', envios: 7, apertura: 20 }, { serie: 'Horario especial (miércoles y jueves, Fiestas Patrias)', envios: 7, apertura: 25 },
    { serie: 'Anuncios para la RM (envío gratis el domingo)', envios: 8, apertura: 15, nota: 'La de menor apertura (12 a 15 %)' },
  ],
  calendario: {
    dias: { lunes: 84, martes: 28, miercoles: 72, jueves: 27, viernes: 55, sabado: 1 },
    horas_punta: '16:00 a 18:00 (Chile)',
    nota: 'Aproximadamente 10 campañas al mes, casi todas lunes, miércoles o viernes.',
  },
  ejemplos_noviembre_2026: [
    { fecha: '2026-11-23', nombre: 'Reparaciones notebook', ab: true, ganador: 'Asunto B', asuntos: ['¿Bisagra suelta o teclado que no ma…', 'Reparación de bisagras con 12 meses…'], enviados: 11617, entregados: 11590, abiertos: 4949, clics: 37, bajas: 19, spam: 2, respuestas: 12, plantilla: 'IndexStore · Servicio técnico: reparación de bisagras' },
    { fecha: '2026-11-20', nombre: 'Pantalla instalación gratis', ab: true, ganador: 'Asunto B', asuntos: ['Tu pantalla nueva, instalada gratis…'], apertura: 41.8, plantilla: 'IndexStore · Promoción: pantalla con instalación gratis' },
    { fecha: '2026-11-16', nombre: 'Baterías notebook', ab: true, ganador: 'Asunto A', asuntos: ['Baterías originales Dell y HP desde…'], apertura: 43.6, plantilla: 'IndexStore · Producto: baterías originales' },
    { fecha: '2026-11-06', nombre: 'Anuncios para la RM', ab: false, asuntos: ['(correo clásico, sin prueba A/B)'], apertura: 12.3, plantilla: 'IndexStore · Anuncio: envío gratis este domingo (RM)' },
  ],
  configuracion_envio: {
    remitente: 'IndexStore <tienda@indexstore.cl>', responder_a: 'tienda@indexstore.cl', tema: 'Productos y Servicios IndexStore - Promociones',
    seguimiento: 'Aperturas y clics con seguimiento completo; respuestas deshabilitado; Google Analytics sin configurar',
    ab: 'Prueba A/B de asunto: 10 % recibe A, 10 % recibe B, gana el mayor índice de apertura tras 2 horas y el resto (80 %) recibe el ganador.',
    crm: 'Sincroniza con Zoho CRM (crea la campaña y actualiza el estado de los miembros).',
  },
  estructura_correo: [
    'Logo IndexStore centrado (180 px) con el lema «Expertos en repuestos y servicio técnico»',
    'Título corto y directo («Tu notebook tiene arreglo», «La batería de tu notebook está muriendo»)',
    '«Hola,» y uno o dos párrafos que parten del problema del cliente, no del producto',
    'Bloque «DESTACADO» en verde claro con la oferta principal, condiciones y un botón',
    'Tarjetas de producto o servicio: nombre, detalle técnico, precio y botón «Ver …»',
    '«¿Quieres…?» con botón de WhatsApp para consultar con el modelo o una foto',
    '«Saludos, Equipo IndexStore» y pie legal con dirección de la casa matriz y enlace para cancelar la suscripción',
  ],
  tono: [
    'Tutea al cliente y habla de su problema concreto (pantalla con líneas, batería hinchada, bisagra suelta).',
    'Siempre da una salida simple: buscar el modelo en indexstore.cl o escribir por WhatsApp con el modelo o una foto de la etiqueta.',
    'Precios visibles y condiciones claras (garantía de 6 o 12 meses, plazos de 15 a 20 minutos o de 1 a 3 días, mano de obra por separado).',
    'Cuando hay un riesgo (batería hinchada), lo dice con claridad y pide dejar de usar el equipo.',
  ],
  diseno: {
    contenedor: '600 px, fuente Arial', verde: '#0B6B47', texto: '#111827 / #1F2933 / #4B5563', boton: 'verde #0B6B47, radio 6 px, texto blanco', imagenes: 'logo 180x41; miniaturas de producto 120x120',
    anuncio_rm: 'Los anuncios para la RM usan una cabecera roja con ícono de camión y viñetas con emojis (✅ 📍 ⚡).',
  },
};
