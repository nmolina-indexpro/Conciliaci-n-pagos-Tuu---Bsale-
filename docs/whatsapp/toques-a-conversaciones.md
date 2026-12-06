# De toque a conversación: medición y mejoras (6-dic-2026)

Un toque al botón de WhatsApp no es una conversación: el cliente puede no haber abierto la app, haber dudado o haber borrado el código `(ref …)` antes de enviar. Este documento resume lo que el ERP mide hoy, lo que se probó y lo que queda por hacer fuera del ERP.

## Qué mide el ERP

**Sitio Web > Google Ads → WhatsApp** (toques de anuncios, tabla `wa_clics_ads`, `lib/wa-toques-diagnostico.js`): bloque «Por qué un toque no termina en mensaje».
- Personas distintas (mismo clic de anuncio) en vez de toques: un reintento ya no cuenta como «sin mensaje» aparte.
- Personas que tocaron más de una vez, y cuántas escribieron después. Dos toques seguidos suelen ser WhatsApp que no abrió.
- Toques de hace menos de 60 minutos (todavía pueden escribir).
- Conversaciones nuevas cuyo primer mensaje llegó **sin código**, y cuántas traen el texto que precarga el sitio: son clientes que tocaron y borraron el `(ref …)`. La tasa real de mensajes es mayor que la vinculada.
- Por hora del toque y por página de destino, contando personas.
- La campaña, la palabra clave y la red ya se consultan a Google Ads con el `gclid`; los toques del día salen «sin atribuir todavía» hasta la ejecución diaria.

**Análisis > Widget WhatsApp** (widget propio, `wa_widget_toques`): bloque 7 «Dónde se pierden los toques».
- Prueba de textos A/B (configuración > «Probar otro texto»): la mitad de los visitantes ve el texto B; cada toque guarda su variante y se compara toque → mensaje.
- Cómo abrió WhatsApp en Android: «abrió la app» o «cayó a la página web de wa.me» (`apertura`).
- Visitas con más de un toque y cuántas escribieron.
- Celulares antes y después del 5-dic-2026 (día en que el botón pasó a abrir la app directo).

Limitación: el widget propio está en modo piloto (solo con `?wa=erp`). Hasta que se muestre a todos o a un porcentaje (`data-porcentaje`), la prueba A/B y la apertura en Android tienen pocos toques.

## Landings: el mensaje ya sale escrito en TODOS los botones

`D:\Claude\landings-conversion\build.py` (JS compartido): al elegir marca, serie o escribir el modelo en el buscador, ahora se actualizan también el botón de la barra superior, el botón fijo de abajo y el flotante. Antes solo cambiaba el botón del buscador y los demás mandaban el texto genérico. El cambio queda en el código fuente; **llega a las páginas cuando se regeneren y se publiquen** en Shopify (pendiente).

## Remarketing de quienes tocaron y no escribieron (se hace en GTM y Google Ads, no en el ERP)

El ERP no tiene los datos de contacto de quien toca, así que no se puede armar una lista con correos o teléfonos. Lo que sí se puede es una **audiencia de Google Ads** (visitantes que tocaron WhatsApp en los últimos 7 a 14 días):

1. En GTM (contenedor `GTM-WZF7VHC`) ya existe el disparador del clic en enlaces `wa.me` (etiqueta 150) y el widget propio publica el evento `erp_wa_widget_clic` en `dataLayer`. Usar cualquiera de los dos como disparador de un evento de Google tag / GA4 (por ejemplo `whatsapp_toque`).
2. En Google Ads > Administrador de audiencias, crear el segmento «Tocaron WhatsApp (7 días)» a partir de ese evento.
3. Campaña de Búsqueda (RLSA) o Display/Demand Gen dirigida solo a esa audiencia, con un mensaje corto («¿Aún buscas tu repuesto? Escríbenos con el modelo») y tope de frecuencia.

Límite: la audiencia incluye también a quienes sí escribieron. Google no permite excluirlos sin una lista con sus datos; por eso conviene una ventana corta y un tope de frecuencia. Confirmar que la política de privacidad del sitio menciona el remarketing. No se publicó nada en GTM ni en Google Ads: queda pendiente de tu visto bueno.
