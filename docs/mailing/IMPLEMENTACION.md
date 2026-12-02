# Módulo de Mailing – estado de la implementación

Complementa `MAILING_MODULE.md` (especificación) y `schema.sql` (esquema de referencia). Última actualización: 16-nov-2026.

## Qué está hecho (primera tarea)

| Pieza | Dónde |
| --- | --- |
| Migración `mk_*` (9 tablas, idempotente) | `asegurarTablasMailing` en `lib/db.js` |
| Importar contactos y supresiones (CSV Zoho) | `lib/mailing/importar.js`, `csv.js`, `email.js` |
| Webhook de eventos de SES (firma SNS) | `lib/mailing/firma-sns.js`, `eventos-ses.js` |
| Lanzar campaña (congela HTML, arma `mk_sends`, encola en QStash) | `lib/mailing/lanzar.js`, `plantilla.js`, `firma-qstash.js` |
| Worker de lotes (envío por SES, SigV4 sin SDK) | `lib/mailing/worker.js`, `ses.js`, `sigv4.js` |
| Baja `/u/:token` (GET confirma, POST suprime / one-click) | `lib/mailing/baja.js`, `token-baja.js` |
| Pantalla del ERP (solo administradores): resumen y estado de la configuración, campañas, contactos y listas, plantillas | `public/mailing.html` (enlace «✉️ Mailing» en el menú ⚙️ de todas las páginas) |
| Operaciones de la pantalla: listas, plantillas con vista previa, campañas (guardar, programar, pausar, cancelar, duplicar), estimación de audiencia, envío de prueba, reporte, búsqueda de contactos | `lib/mailing/admin.js` |
| Plantillas con el diseño y los mensajes reales de IndexStore (4 correos de noviembre de 2026) y botón «Cargar plantillas» | `lib/mailing/plantillas-indexstore.js`, acción `sembrar` de `mk-plantillas` |
| Pestaña «Referencia Zoho»: lo que había en Zoho Campaigns (campañas por año, series, listas, audiencia, estructura y tono de los correos, diseño) | `lib/mailing/zoho-referencia.js` (datos fijos al 1-dic-2026) |
| Lista de campañas e informe al estilo de Zoho (Entregado / Abierto / Seleccionado, Sin abrir, Cancelaciones, No deseado) | `public/mailing.html` |
| **Panel «Diseño con IA»** (Gemini): replica un correo anterior o parte en blanco, genera 3 asuntos + preheader + bloques, vista previa, editor de bloques, guardado como plantilla y creación de una campaña por lista | `lib/mailing/ia.js`, `bloques.js`, recurso `mk-diseno` (acciones cargar, generar, vista, guardar), pestaña «Diseño con IA» |
| Campañas programadas (cron cada hora, 11–23 UTC) | `mk-programadas-cron` en `lib/mailing/manejar.js` + `vercel.json` |
| Pruebas | `tests/mailing/*.test.js` (`npm test`, 50 pruebas) |

## Decisiones que se apartan de la especificación

- **Base de datos:** el ERP usa **Vercel Postgres (Neon)** vía `@vercel/postgres`. Se mantuvo Postgres, pero la migración sigue la convención del ERP (`asegurar*` + `unaVez`), no un archivo SQL aparte. `schema.sql` queda como referencia. Cambios respecto a él: enums con bloque `DO` (idempotente), índices con nombre, sin `pgcrypto` (`gen_random_uuid` es nativo), `mk_events.event_key` único (SNS puede reentregar), `mk_campaigns.pause_reason`, índice `mk_sends(campaign_id, status, queued_at)`.
- **Sin funciones nuevas:** el plan Hobby permite 12 funciones y `api/` ya tiene 12. Todo entra como `?recurso=mk-*` en `api/negocio.js`; `/u/:token` se reescribe en `vercel.json`. Los nombres de endpoint de la especificación quedaron así:

| Especificación | Recurso real | Autenticación |
| --- | --- | --- |
| `POST /api/mk/contacts/import` | `POST /api/negocio?recurso=mk-contactos-importar` | sesión, solo admin |
| `POST /api/mk/campaigns/:id/launch` | `POST /api/negocio?recurso=mk-campana-lanzar&id=<uuid>` | sesión, solo admin |
| `POST /api/mk/webhooks/ses` | `POST /api/negocio?recurso=mk-webhook-ses` | firma SNS |
| `POST /api/mk/worker/send-batch` | `POST /api/negocio?recurso=mk-worker-enviar-lote` | firma QStash |
| `GET/POST /u/:token` | `/u/:token` → `?recurso=mk-baja&token=` | token HMAC |
| `POST /campaigns/:id/test` | `POST ?recurso=mk-campana-probar` `{id, para}` | sesión, solo admin |
| `GET /campaigns/:id/report` | `GET ?recurso=mk-campana-reporte&id=` | sesión, solo admin |
| (nuevo) | `mk-panel`, `mk-listas`, `mk-plantillas`, `mk-campanas`, `mk-campana-estimar`, `mk-contactos` | sesión, solo admin |
| (nuevo) cron de programadas | `GET ?recurso=mk-programadas-cron` | `CRON_SECRET` |

Todo `mk-*` con sesión exige rol admin en el servidor (el envío masivo no está en los perfiles de acceso: la página es exclusiva de administradores, como Usuarios y Mercado Libre).

- **Sin SDK de AWS ni de Upstash:** SigV4, verificación SNS y JWT de QStash se hacen con `node:crypto`. SigV4 se validó contra el vector oficial `get-vanilla` de AWS.
- **Reclamo de lotes con «arriendo»:** `mk_sends.queued_at` hace de arriendo (se reclaman 50 filas con `FOR UPDATE SKIP LOCKED` y `queued_at = ahora + 5 min`). Lotes simultáneos o reintentos de QStash no toman al mismo destinatario. Un lote caído a medias se recupera solo: al vencer el arriendo, el lote de seguimiento lo retoma.
- **Pausa automática** (rebotes > 5 % o quejas > 0,1 %): se evalúa solo con **≥ 200 envíos**, para que un rebote en una campaña chica no la pause. Es un supuesto mío; ajustar en `UMBRALES_PAUSA` (`eventos-ses.js`).
- **Pie de baja automático:** si la plantilla no trae `{{unsubscribe_url}}`, se agrega un pie con remitente, aviso de publicidad y enlace de baja (Ley 19.496).
- **Segmentos dinámicos:** no están (fase 4). Una campaña con `audience.segments` no vacío se rechaza con un mensaje claro; hoy la audiencia son listas (`lists` − `exclude_lists`).

## Panel de diseño con IA

- **La IA no escribe HTML:** Gemini devuelve *bloques* (título, párrafo, destacado, tarjetas, WhatsApp, aviso, lista, botón, cierre). El servidor los valida (tipos conocidos, largos máximos, máximo 20 bloques) y los dibuja con el diseño de IndexStore, con todo el texto escapado. Los enlaces solo pueden ser `https` hacia indexstore.cl, indexpro.cl o WhatsApp; cualquier otro vuelve a `https://indexstore.cl/`.
- **Sin precios inventados:** la IA recibe una regla de usar solo los datos entregados y, después, el servidor marca como alerta toda cifra (precio con `$`, monto con separador de miles, porcentaje) que no esté en el objetivo, los datos, la instrucción o el correo base. No marca plazos ni garantías sin signo de precio (por ejemplo «12 meses»): esos hay que revisarlos a mano.
- **Fotos y precios reales desde la tienda:** los enlaces de productos o servicios de indexstore.cl (`indexstore.cl/products/…`) que se peguen en «Datos reales», en el objetivo o en un botón se leen de `/products/<handle>.json` de la tienda (título, precio, precio anterior, descripción y foto del CDN de Shopify). Las fichas se le entregan a la IA como datos reales y, después, el servidor FIJA en cada tarjeta o destacado el precio, el precio anterior tachado, la foto (cuadrada, 120 px) y el nombre de la tienda, aunque la IA haya escrito otra cosa. Solo se leen enlaces de indexstore.cl (hasta 8 por correo); un enlace que no existe se informa y no rompe el resto. El botón «Completar fotos y precios desde el sitio» hace lo mismo sin IA sobre un correo ya armado. Se prefirió `/products/<handle>.json` público a la API de administración de Shopify porque no necesita credenciales; no trae disponibilidad de stock.
- **«Editar» en Plantillas abre el panel de diseño:** si la plantilla ya tiene bloques se carga tal cual y «Actualizar plantilla guardada» modifica la misma. Si está escrita como HTML, la IA la reestructura en bloques (acción `reestructurar`: conserva textos, precios, plazos, enlaces y fotos; temperatura baja; avisa de cualquier cifra que no esté en el HTML original) y se guarda como una **copia nueva** llamada «<nombre> (visual)»: la original no se toca. El botón «HTML» abre el editor de código; guardar ahí desvincula los bloques (la plantilla deja de abrirse en el editor visual). Límite: HTML de hasta 60.000 caracteres ya limpio de estilos.
- **Replicar correos anteriores:** las 4 plantillas de IndexStore y toda plantilla guardada desde el panel guardan sus bloques (`mk_templates.bloques`) y sirven de base: la IA conserva estructura y estilo y lo adapta al nuevo objetivo. Las plantillas escritas como HTML no sirven de base.
- **Enviar a cada lista:** «Crear campaña(s)» deja borradores, una por lista elegida (o una sola con todas). El envío sigue el flujo de siempre: prueba, estimación de audiencia y lanzamiento manual. La IA nunca envía.
- **Configuración:** `GEMINI_API_KEY` (ya usada por el resto del ERP). Modelo: `GEMINI_MODEL_MAILING` (por defecto `gemini-3.1-flash-lite`) y, si hay cupo agotado o el modelo no existe, `GEMINI_MODEL_RESPALDO`. Tope de uso: 40 llamadas cada 5 minutos por usuario.
- **Pendiente:** traer productos y precios reales desde Shopify en vez de escribirlos a mano; pruebas A/B de asunto (los 3 asuntos hoy son para elegir uno); probar con el Gemini real (las pruebas usan uno simulado).

## Qué se descubrió en Zoho Campaigns (1-dic-2026)

- El listado de campañas de Zoho trae por defecto el filtro «Propietario: Yo» y oculta lo que envían otros usuarios. Con todos los usuarios hay **798 campañas, 770 enviadas desde 2019 y 267 en los últimos 2 años**, todas de Lesly, unas 10 al mes y ~11.600 personas por envío (coincide con el volumen de esta especificación).
- **La audiencia no es una lista sino la vista de contactos «Activos 90 días»** (de 18.117 contactos de marketing). Las 8 listas de Zoho casi no tienen contactos (PRUEBA 1.090, BASE DE DATOS U 32). Por eso en el ERP las campañas se arman con listas: para reproducir «Activos 90 días» hace falta un segmento por actividad reciente (fase 4: segmentos) o una lista que se refresque con la última apertura o clic.
- La mayoría de los envíos de 2026 son pruebas A/B de asunto: 10 % recibe A, 10 % recibe B, gana el mayor índice de apertura tras 2 horas y el 80 % restante recibe el ganador. **El módulo aún no tiene pruebas A/B**: es la función de Zoho más usada que falta.
- El detalle (series, rendimiento por año, estructura y tono de los correos, diseño) está en la pestaña «Referencia Zoho» y en `lib/mailing/zoho-referencia.js`.
- Pendiente: exportar los 18.117 contactos y las bajas/rebotes/quejas de Zoho (ver «Importar desde Zoho»). Zoho exigirá dominios autenticados desde el 14-dic-2026.

## Importar desde Zoho

**Lo aprendido con el archivo real (2-dic-2026, `contactos-zoho-todos.csv`, vista «All Contacts», 44 columnas):**
- Trae **25.193 filas (25.020 correos distintos)**, más que los 18.117 «Contactos de marketing», porque la vista «All Contacts» incluye también los dados de baja, rebotados, bloqueados y no de marketing. **El archivo no trae el estado de suscripción** (las columnas `Opt_in`, `Opt-in type` y `Agreed to Privacy Policy…` casi siempre dicen `false`/`None` y no sirven para decidirlo). Por eso hay que cargar **primero** los archivos de bajas, rebotes y quejas, y recién después los contactos; la pantalla advierte si se intenta importar contactos sin ninguna exclusión cargada. Alternativa más segura: exportar solo la vista «Contactos de marketing».
- **Error corregido:** el lector de CSV (servidor) y el divisor del navegador trataban cualquier comilla suelta (por ejemplo `Pantalla 15" HD`) como apertura de comillas y juntaban miles de filas: el archivo se leía como 7.664 filas en vez de 25.193. Ahora una comilla solo abre un campo si está al comienzo y tiene cierre válido (`lib/mailing/csv.js` y `public/csv-lineas.js`, con pruebas que comparan ambos con el archivo real).
- **Columnas:** `Contact Email`, `First Name`, `Last Name`, `Company Name`, `Rut Empresa` y `Added Time` (fecha de alta, 5.481 de ellos del 11-ago-2026, día de una carga masiva: no es la fecha real de consentimiento) pasan a los campos del contacto. `Región`, `Comuna`, `Phone`/`Mobile`, `RUT`, `Giro` y `Contact Score` quedan en `attributes` como `region`, `comuna`, `telefono`, `movil`, `rut`, `giro`, `puntuacion_zoho`; el resto de las columnas con datos también. La columna `Title` de Zoho se usó como etiqueta de grupo («kit act y serv tec», «Persona», «Empresa»…) y queda en `attributes.titulo_zoho`.
- **Ensayo en base en memoria:** 6 tandas de 5.000 filas, 6 segundos; 8.361 con comuna, 4.399 con empresa, 4.753 con teléfono; reimportar el mismo archivo no duplica nada.

Dos pasadas, **supresiones primero**:

1. `tipo=supresiones`: exportar desuscritos, rebotes duros y quejas. Si el archivo trae una columna de motivo (`Reason`, `Motivo`, `Type`…) se clasifica solo; si no, indicar `categoria` (`unsubscribe`, `hard_bounce` o `complaint`). Las filas sin motivo reconocible se informan como inválidas en vez de suprimirse a ciegas.
2. `tipo=contactos`: el resto. Un contacto ya suprimido queda como `unsubscribed/bounced/complained`; un contacto existente **no se reactiva ni se pisa** (solo se completan vacíos y se suman etiquetas).

Cuerpo JSON `{ "csv": "...", "tipo": "contactos|supresiones", "categoria": "...", "origen": "zoho_import" }` o el CSV directo con `Content-Type: text/csv` (`?tipo=`, `?categoria=`). Máximo 20.000 filas por llamada; **Vercel limita la petición a 4,5 MB, así que partir el archivo en tandas de ~5.000 filas** (es idempotente). La pantalla del ERP que haga esto está pendiente.

## Variables de entorno (Vercel)

```
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=            # usuario IAM solo con ses:SendEmail
AWS_SECRET_ACCESS_KEY=
SES_CONFIGURATION_SET=mk-marketing
MK_SNS_TOPIC_ARN=             # ARN del tópico SNS; si se define, el webhook rechaza mensajes de otro tópico
QSTASH_TOKEN=
QSTASH_CURRENT_SIGNING_KEY=
QSTASH_NEXT_SIGNING_KEY=
MK_UNSUB_SECRET=              # largo y aleatorio; si se cambia, los enlaces de baja ya enviados dejan de funcionar
MK_PUBLIC_BASE_URL=https://erp.indexstore.cl
MK_FROM_DOMAINS=news.indexstore.cl,news.indexpro.cl   # opcional pero recomendado: solo se puede enviar desde estos dominios
CRON_SECRET=                  # ya existe en el ERP; lo usa también el cron de campañas programadas
```

`POSTGRES_URL` ya existe. `MK_PUBLIC_BASE_URL` debe ser exactamente el origen que QStash llama: la firma de QStash incluye la URL del worker y se compara contra `MK_PUBLIC_BASE_URL + /api/negocio?recurso=mk-worker-enviar-lote`.

## Configuración externa pendiente (no se puede hacer desde el código)

1. SES: verificar `news.indexstore.cl` y `news.indexpro.cl` (Easy DKIM), SPF, DMARC `p=none`, Custom MAIL FROM `bounce.news.…`, dominio de tracking con HTTPS, lista de supresión de la cuenta activada, salida del sandbox.
2. SES → configuration set `mk-marketing` con destino de eventos **SNS** (Send, Delivery, Bounce, Complaint, Open, Click, Reject, Rendering Failure, Delivery Delay).
3. SNS: suscripción HTTPS a `https://erp.indexstore.cl/api/negocio?recurso=mk-webhook-ses`. La confirmación de suscripción la maneja el propio webhook (verifica la firma y que `SubscribeURL` sea de `sns.*.amazonaws.com`).
4. QStash: crear cuenta/token y copiar las claves de firma.
5. Cargar las variables de arriba en Vercel y volver a desplegar.

## Qué falta para operar

- Segmentos dinámicos y `segments/:id/count`, sync nocturno Bsale/Shopify y automatizaciones (fases 2–4 de la especificación).
- Si se quiere que Mailing lo usen personas que no son administradoras, hay que sumarlo a `PAGINAS_DISPONIBLES` + `GRUPOS_PAGINAS` y relajar el rol en `manejarMailingAdmin`; hoy es solo admin a propósito.
- **Campañas programadas:** Vercel Cron (plan Hobby) ejecuta cada entrada «dentro de la hora indicada», no al minuto. Una campaña programada a las 09:00 sale en la primera revisión después de esa hora (puede demorar hasta ~1 hora). Si se necesita puntualidad exacta, programar con QStash (`Upstash-Not-Before`) en vez de cron.
- Calentamiento de volumen: lo define la operación (empezar con ~1.000 por envío); el código no lo limita.
- Plantillas: la pregunta abierta «¿editor visual o HTML/MJML?» sigue abierta; hoy la plantilla es HTML.

## Cómo se probó y qué no

`npm test` ejecuta 50 pruebas. La pantalla se recorrió en el navegador contra un servidor local con la API real sobre PGlite y SES/QStash simulados (importación con progreso, lista, plantilla con vista previa, campaña, prueba, lanzamiento y reporte); en celular no hay desborde horizontal. Las de integración corren la migración y todas las consultas contra **Postgres real en memoria (PGlite)**, no contra Neon: cubren exclusión de supresiones, no duplicado en reintentos y lotes concurrentes, eventos de SES, pausa automática y baja. Las firmas SNS y QStash se prueban con claves generadas en la prueba. **No se probó contra SES, SNS ni QStash reales** (no hay cuentas todavía): el primer envío real debe hacerse con una lista interna.
