# Formularios del ERP (Soporte > Formularios, reemplazo básico de Zoho Forms)

Código: `lib/formularios.js` (todo el módulo), `public/formularios.html` (administración), `public/erp-formularios.js` (script que se carga en la tienda),
`public/formulario.html` (página pública de un formulario), recursos `?recurso=formularios` (con sesión) y `?recurso=formularios-publico` (sin sesión) en `api/negocio.js`.
Pruebas: `tests/formularios/formularios.test.js` (PGlite). Sin funciones nuevas de Vercel.

## Qué hace
Una sola lista con tres tipos de formulario, todos con la misma medición:

| Tipo | Qué es | Respuestas |
|---|---|---|
| `erp` | Se arma en el ERP (campos, textos, color) y se dibuja en la tienda con `<div data-erp-form="clave">`. | Se guardan en `fm_respuestas`; opcional: crea un ticket de venta (origen `formulario_web`) y avisa por correo. |
| `tickets` | Los formularios HTML de las landings (`data-erp-ticket`, `tickets-formulario.js`): pantallas, cargadores, baterias, bisagras, nas, postventa. Se siembran solos. | Llegan como tickets (como siempre). |
| `externo` | Zoho Forms incrustado (iframe), formulario de contacto y newsletter del tema de Shopify, o cualquier `<form data-erp-medir="Nombre">`. Se **detectan solos** (claves `zoho-*`, `shopify-*`, `web-*`, máx. 60). | Están en su sistema; aquí solo se mide. |

## Medición (`fm_eventos`)
`vista` (el formulario apareció en pantalla, ≥40 %), `inicio` (tocó un campo), `envio`, `abandono` (cerró la página a medias; guarda el último campo tocado).
El **envío** de los formularios del ERP y de las landings lo anota el servidor (no el navegador); en los externos se cuenta el clic en Enviar. Atribución: `utm_source/medium/campaign`
(o `gclid` → `google-ads`), recordada en `sessionStorage` durante la visita; visitante anónimo en `localStorage` (`erp_vid`). Conversión = envíos ÷ vistas.
Analítica por formulario: embudo, serie diaria, páginas donde está ("Dónde está"), fuente, campaña, dispositivo, abandono por campo y tiempo mediano de llenado.
Avisos de error (solo formularios del ERP): el script registra el evento `error` con `campo = "<id>:<motivo>"` (`requerido`, `invalido`, y `_:limite` / `_:rechazado` / `_:servidor` / `_:red` al enviar), una vez por campo y motivo en cada carga de la página; la pestaña Analítica los muestra con veces y personas distintas.

## Cómo se instala en Shopify
1. Una vez, en `layout/theme.liquid` del tema publicado, antes de `</body>`: `<script src="https://URL-DEL-ERP/erp-formularios.js" defer></script>` (mide además landings, Zoho y contacto del tema).
2. Donde se quiera el formulario: bloque "Liquid personalizado" con `<div data-erp-form="clave"></div>`.
3. Enlace para compartir (WhatsApp, anuncios, QR): `https://URL-DEL-ERP/formulario.html?f=clave`.
Los cambios de diseño se ven en la tienda en ~30 s (caché corta). Al enviar: evento `erp_formulario_enviado` en dataLayer y `erp-formulario-enviado` en el elemento.

## Contactos de formularios en el Mailing
Mailing › Contactos y listas › «Contactos de formularios» (`lib/mailing/formularios-contactos.js`, recurso `mk-formularios`, tabla `mk_form_listas`): arma listas del Mailing con quienes respondieron un formulario **del ERP** y dejaron correo.
Criterio (todas las condiciones se suman): período (desde/hasta), condiciones sobre lo que contestaron (es / contiene / fue respondido / no fue respondido; en casillas «es» acepta cualquiera de las marcadas), página donde lo llenaron (contiene) y fuente (`utm_source`).
«Ver cuántos entran» cuenta sin guardar. Al crear: un contacto por correo (se conserva la respuesta más reciente) con `source = form`, etiquetas `formulario` y `formulario-<clave>`, `consent_source = formulario:<clave>` (relación comercial, sin fecha de consentimiento de marketing), nombre/empresa/teléfono desde los campos mapeados y las respuestas en `attributes.form_<clave>`.
Reglas como en las demás importaciones: un contacto existente no se reactiva ni se le pisan datos; las bajas, rebotes y quejas mandan (quedan en la lista pero no reciben campañas); se omiten correos de indexstore.cl / indexpro.cl. **Actualizar** vuelve a leer las respuestas y solo suma; **Editar criterio** reemplaza las reglas y suma; **Desvincular** conserva la lista y sus contactos.
Sirven los formularios del ERP y los de las **landings que crean tickets de venta** (pantallas, cargadores, baterías, bisagras, NAS, limpieza, servicio): de esos las «respuestas» son los leads de Tickets (`tickets` + `tk_leads` + `tk_clientes`, por `origen`), con campos virtuales nombre, correo, teléfono, empresa, producto / modelo, marca, cantidad y mensaje (los cuatro últimos salen de las líneas «Etiqueta: valor» de la solicitud original, así que los tickets antiguos solo traen producto) y la página y campaña con que llegaron. No sirven el de postventa (son reclamos) ni los de Zoho (sus respuestas no están en el ERP).

## Seguridad
Público (sin sesión, ver `middleware.ts`): origen permitido (mismos sitios que Tickets + `TICKETS_ORIGENES_EXTRA` + el propio ERP), campo trampa `web`, tiempo mínimo 1,5 s,
tope por IP (15 envíos/10 min, 400 eventos/hora), respuesta repetida en 2 min no se guarda dos veces, solo se aceptan claves de detección con prefijo conocido. El widget dibuja con
`textContent` dentro de Shadow DOM. Administración: lectura para quien tenga la página; **escribir (crear, editar, activar, archivar, eliminar) solo admin** (`ESCRITURA_SOLO_ADMIN`).
La página está en `PAGINAS_DISPONIBLES` (`api/usuarios.js`) y `GRUPOS_PAGINAS` (`usuarios.html`, grupo Soporte).

## Pendiente / supuestos
- Nunca se probó con la tienda real: falta pegar el script en el tema y verificar un formulario de punta a punta (el comportamiento se probó con un sitio simulado con CSS agresivo).
- Zoho Forms: no hay forma de saber cuántos envíos tuvo desde el iframe (solo vistas e inicios).
- Destinos de la respuesta: solo ERP, ticket de venta (origen elegible) o ticket de postventa (N° de pedido + motivo, verifica el pedido en Shopify).
- Postventa: al crear el ticket, el cliente recibe un correo con lo que envió y el N° de ticket (`armarCorreoAcusePostventa`, desde soporteapp@; si responde, se suma al ticket por el `[#N]`). Texto sin enlaces y máximo 3 al día por dirección; queda anotado en el historial. Vista previa: `docs/previa-correo-postventa.html`.
- Orden express (`destino: orden_express`): ingreso al taller con retiro en el día. Crea un ticket de Servicio técnico con N° de orden y `retiro_inmediato`; si la persona dejó correo, le llega lo que envió, lo que marcó y los términos (`armarCorreoOrdenExpress`). La respuesta guarda copia de los términos mostrados (`fm_respuestas.terminos`).
- Campos para términos: `info` (texto que solo se lee, hasta 4.000) y `casilla` (una sola, opcional u obligatoria, frase de hasta 600).
- Fotos: campo "Foto o imagen" (máx. 2 por formulario). El navegador reduce la foto a ≤1,5 MB (JPEG, 1600 px); el servidor acepta ≤2 MB y solo imágenes reales (JPG, PNG, WebP, GIF, por bytes). Se guardan en `fm_adjuntos`, se ven en Respuestas y se adjuntan al ticket. Otros archivos (PDF, etc.) no.
- Sin lógica condicional ni varias páginas; sin importar los formularios actuales de Zoho.
- La medición de las landings parte cuando carguen el `tickets-formulario.js` nuevo (se carga desde el ERP, no hay que tocar las landings).
