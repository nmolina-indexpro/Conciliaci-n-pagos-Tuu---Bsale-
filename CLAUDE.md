# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Internal back-office panel for IndexStore (Chilean retailer) built as **Vercel serverless
functions + static HTML pages, no framework, no build step, no bundler**. It reconciles
POS sales (TUU/Haulmer) against invoicing (Bsale), pulls Shopify orders and BCI bank
transfers, and adds purchasing/stock and cash-flow tooling on top of the same Bsale data.

All UI text and code comments are in Spanish (Chile) — match that when editing.

## Commands

There is no linter or build step. The only tests are for the Mailing module (`npm test` → `node --test "tests/**/*.test.js"`, Node ≥ 20): they run against an
in-memory Postgres (PGlite, a devDependency) with the real `asegurarTablasMailing` migration. Mailing lives in `lib/mailing/` and is exposed as `?recurso=mk-*`
inside `api/negocio.js` (see `docs/mailing/IMPLEMENTACION.md` for the endpoints, env vars and what is still pending).

```bash
npm i -g vercel
cp .env.example .env.local   # fill in tokens (see Environment variables below)
vercel dev                   # local dev server, serves /public and /api together
```

Deployment is via Vercel on git push (no manual deploy command in this repo).

## Architecture

### Two runtimes, one auth secret

- **`middleware.ts`** runs on Vercel's **Edge runtime** for every request and is what
  actually enforces login. It verifies the `session` cookie using Web Crypto (Edge has no
  Node `crypto` module). Public paths are hardcoded in `RUTAS_PUBLICAS` — everything else
  requires a valid session (401 JSON for `/api/*`, redirect to `/login.html` otherwise).
- **`lib/auth-node.js`** is the Node-runtime equivalent used *inside* individual `/api`
  functions (`usuarioDesdeRequest(req)`), for role checks (`sesion.rol === 'admin'`) etc.
- Both sides sign/verify the same HMAC-SHA256 token and **must share the `AUTH_SECRET`
  env var** — if you change one verification scheme, check the other.
- Passwords: Node `scrypt`, no external deps.

### Seguridad del acceso (mantener al tocar rutas, recursos o el login)

- **Permiso por página también en la API:** `middleware.ts` solo restringe páginas `.html`. Los recursos sensibles de `api/negocio.js` están en `PAGINAS_POR_RECURSO`
  (`lib/seguridad.js`) y las demás funciones de `/api` usan `exigirPagina()`. Si una página nueva usa uno de esos recursos, agregarla a la lista; un recurso nuevo con
  datos de dinero, clientes o envíos debe quedar ahí (o exigir admin). `?debug=` con datos crudos: solo admin.
- **Login** (`api/auth-login.js`): topes por IP, cuenta+IP y cuenta, contados en la base antes de comprobar la clave. Casilla «No soy un robot» (`lib/captcha.js`,
  `public/captcha-acceso.js`) activa solo si existen `RECAPTCHA_SITE_KEY` y `RECAPTCHA_SECRET_KEY`; también en recuperar contraseña.
- **Sesiones:** cambiar o restablecer una contraseña marca `usuarios.sesiones_desde` y deja sin efecto las sesiones anteriores (token con `iat`).
- **Origen:** el middleware rechaza POST/PUT/DELETE a `/api` que vengan de otro origen. Un recurso que deba recibir llamadas externas va como público, con su propia clave o firma.
- **Webhooks y crons:** sin su variable de entorno deben rechazar, nunca aceptar. `api/auth-bootstrap.js` está apagado salvo que exista `BOOTSTRAP_KEY`.
- El repositorio es público: no escribir aquí ni en el código detalles de fallas abiertas, cifras ni datos personales. Pruebas: `tests/seguridad/`.

### `/api` — serverless functions

Every file in `/api` is a standalone Vercel function (`export default function handler(req, res)`).
Common conventions to follow when adding/editing one:

- External API calls use a local `fetchWithTimeout()` helper (AbortController) — copy this
  pattern rather than calling `fetch` bare, since Vercel functions have hard duration caps
  (see `vercel.json`, per-function `maxDuration`).
- Pagination against external APIs is done by fetching page 1 first to read the total
  count, then firing the remaining pages with `Promise.all` — not sequentially — to stay
  under the timeout.
- Endpoints accept `?date=` or `?startDate=&endDate=` (YYYY-MM-DD) and return normalized
  JSON shaped for the frontend to reconcile directly (e.g. `{ credito, debito,
  transferencia, efectivo, ... }`).
- Many report endpoints support `?debug=...` modes that dump raw/intermediate data
  (transaction classification counts, raw documents, etc.) — this is the primary tool for
  diagnosing "why did this transaction get classified wrong" issues. Check for an existing
  `debug` branch before adding new debug logging.
- Provider tokens (`BSALE_ACCESS_TOKEN`, `TUU_API_KEY`, Shopify credentials) are read from
  `process.env` inside the handler and **never** sent to the browser.
- **Vercel Hobby plan caps serverless functions at 12 per deployment.** `api/negocio.js`
  intentionally multiplexes two logical resources (`?recurso=criticos|reportes`) into one
  file to stay under that limit — prefer adding a `?recurso=` branch to an existing
  multiplexed endpoint over adding a brand-new top-level file, unless the function count
  has headroom.
- `lib/db.js` imports `@vercel/postgres` dynamically (inside the function, not at module
  scope) so a missing `POSTGRES_URL` produces a controlled JSON error instead of crashing
  the whole function at import time. Follow the same pattern for any new DB-backed endpoint
  (see `api/bci-transferencias-report.js` for another example).
- `lib/db.js` also holds `asegurar*` functions (`asegurarTablaUsuarios`, etc.) that run
  `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ADD COLUMN IF NOT EXISTS` on every request —
  this is the migration mechanism; there's no separate migration tool/step.

### Data sources and their quirks (worth knowing before touching classification logic)

- **Bsale** (`api/bsale-report.js`, `api/bsale-sku-report.js`, `api/bsale-facturas-por-pagar.js`):
  `emissionDate` is stored as UTC midnight regardless of Chile's real timezone — date
  filtering compares in raw UTC, not Chile local time. Payment-method matching is by exact
  normalized name (`TARJETA CREDITO`, `TARJETA DEBITO`, ...), not substring, to avoid
  confusing similarly-named methods. Document `state !== 0` (voided) and Notas de
  Crédito/Cotizaciones are excluded from sales sums. **A client's RUT is not unique** (`55555555-5` and `66666666-6` are shared by many): never take the first match when
  creating a document; use the chosen client's id or make the person pick (`lib/bsale-clientes.js`).
- **TUU** (`api/tuu-report.js`): only `status: completed` transactions count. Debit/credit
  classification is inferred (`transactionType`, or >1 installment ⇒ credit) because TUU's
  API doesn't reliably report the type; unresolved cases land in `otras` rather than being
  guessed. `EXCEPCIONES_SALE_ID` is a manually-curated override table for specific
  `saleId`s that were verified by hand against TUU's own dashboard — add to it (with a
  comment explaining how it was verified) rather than loosening the general inference rules.
- **Shopify** (`api/shopify-report.js`): uses OAuth Client Credentials Grant (fetches a
  fresh ~24h token per request from `SHOPIFY_CLIENT_ID`/`SECRET`), not a static Admin API
  token. Bsale document numbers are recovered from order tags (`NV-####`, `FA-####`).
- **BCI transfers** (`api/bci-transferencias-report.js`): reads from a `bci_notificaciones`
  Postgres table that a webhook handler populates — that webhook file is not currently
  present in this repo; treat its absence as expected, not a bug to fix.
- Bsale supplier/provider identification (`identificarProveedor`) is duplicated between
  `api/bsale-sku-report.js` and `api/bsale-facturas-por-pagar.js` (provider regex list +
  payment-term days) — keep both in sync if you change supplier terms.

### `/public` — frontend

Each page is a **single self-contained HTML file** (inline `<style>` and `<script>`, no
imports/bundler) that calls the `/api/*` endpoints directly with `fetch`. Pages share a
top `page-nav` bar (see `public/home.html`) linking: `home.html`, `index.html` ("Flujo de
Caja" — note this is a different/older page than `flujo-caja.html`), `conciliacion.html`,
`compras.html`, `alertas-stock.html`, `guia-uso.html`, `usuarios.html` (hidden unless
admin), plus standalone `login.html` and `reportar-error.html`.

- `public/restriccion-usuario.js` is included by pages to disable export/copy for the
  `usuario` role (vs `admin`) after reading the session — mark any new
  download/export button with class `btn-exportar` so it gets disabled automatically for
  non-admins.
- **Versión celular (≤900px):** la barra azul y el submenú de escritorio tienen su versión táctil, toda en `public/responsive.css` + `public/menu-herramientas.js` (no en cada página):
  barra fija de 54px con botón ☰ que abre un cajón lateral con el mismo menú (se arma al abrirlo leyendo el `.page-nav`, así respeta los permisos por perfil) y la tuerca ⚙ a la derecha con su menú (no ocultarla en celular), submenú con pestañas
  deslizables, campos a 16px (evita el zoom de iOS), objetivos de toque de 44px y ventanas emergentes como hoja inferior. Una página nueva con `<header>` + `.page-nav` y
  `responsive.css` lo recibe sola; no volver a ocultar el nav ni poner `position:sticky` con `top:0` en contenido (queda bajo la barra: usar `top:54px`).
- **Any resumable sync / long-running action triggered by a button (Sincronizar, Analizar
  en lote, etc.) must show progress as a percentage**, not just a raw "X de Y" count —
  compute `Math.round(actual / total * 100)` wherever a real total is known (or a good
  approximation, e.g. `procesados + pendientes` when the backend only reports what's
  left) and show it alongside the existing counts, e.g. `"42% — 1.234 de 2.938 documentos
  revisados"`. If no meaningful total exists yet (first page of a paginated sync before
  Bsale reports its count), keep the plain count instead of showing a fake/misleading %.
- **Arrastrar y soltar archivos** funciona en todo el panel con `public/arrastrar-archivos.js` (lo carga `menu-herramientas.js`; `clientes-whatsapp.html` lo incluye directo). Un `<input type="file">`
  nuevo lo recibe solo; una zona sin campo (chat, detalle de un ticket) se registra en `window.zonasArchivos`; `data-sin-arrastre` deja un campo fuera (p. ej. el que envía al elegir).
- Session state is fetched client-side via `/api/auth-session`; role-gated UI (like the
  "Usuarios" nav link) is toggled in JS after that call, not server-rendered.

## Environment variables

Set in Vercel → Settings → Environment Variables (and mirrored in local `.env.local` for
`vercel dev`):

- `AUTH_SECRET` — HMAC signing secret, must match between `middleware.ts` and
  `lib/auth-node.js` (same runtime env, so just needs to be set once).
- `BSALE_ACCESS_TOKEN`, `BSALE_OFFICE_ID` (optional, filters by office)
- `TUU_API_KEY`
- `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`
- `POSTGRES_URL` — Vercel Postgres, used for users, error reports, critical products, and
  BCI transfer notifications
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (optional) — welcome
  emails and error/objection alerts via `lib/mailer.js`; failures degrade gracefully
  (`{ enviado: false }`) rather than blocking the underlying action.

- Mailing (Amazon SES + QStash): `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `SES_CONFIGURATION_SET`, `MK_SNS_TOPIC_ARN`, `QSTASH_TOKEN`,
  `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`, `MK_UNSUB_SECRET`, `MK_PUBLIC_BASE_URL` — details in `docs/mailing/IMPLEMENTACION.md`.

Every endpoint that depends on a missing env var should return a controlled JSON error
(often `200` with an `error` field, so the frontend can render a message instead of
crashing) rather than throwing — follow this pattern for new integrations.

## Asistente IA de WhatsApp = un ejecutivo más
El bot (mensajes con `origen = 'bot'` en `whatsapp_mensajes`) cuenta como un ejecutivo más, con clave `bot` y nombre "Asistente IA" (`lib/whatsapp-asistente-ia.js`):
sus mensajes nunca se atribuyen a una persona (ni por usuario ni por firma) ni quedan en "Autor no verificado". Tiene su fila en el Control de ejecutivos, en el correo
semanal de WhatsApp (viernes) y en la analítica, más indicadores propios (`consultarIndicadoresAsistente`: conversaciones, tiempo de respuesta, solo con el asistente / pasaron a
ejecutivo, enlaces, ventas, noche, borradores). Clientes reales y pruebas internas (números de la lista de prueba) se cuentan por separado. Todo cambio de cálculo de
ejecutivos de WhatsApp debe tratar `origen = 'bot'` como del asistente.

## Presupuesto de Gemini (aviso de saldo bajo)
`lib/gemini-presupuesto.js`: todas las llamadas a Gemini se miden en un solo punto (se envuelve `fetch` desde `api/negocio.js`), así que una función nueva con IA queda medida sola.
Google no informa el saldo por API: un admin lo anota en Usuarios > Notificaciones > «Gemini…» > Configurar presupuesto (`?recurso=gemini-presupuesto`) y el ERP estima el gasto con
`PRECIOS` (actualizar esa tabla si cambian los precios o el modelo). Avisa (notificación `gemini-saldo-bajo`, sin montos) al bajar del umbral, al quedar casi en cero y al recibir HTTP 402 / tope de gasto.

## Asistente del ERP (chat tipo ChatGPT con Gemini)
`public/asistente.html` + `?recurso=asistente` (`lib/asistente.js`): asistente INTERNO (no habla con clientes: eso es el bot de WhatsApp, otra cosa). Conversación con Gemini que CONSULTA con herramientas de solo
lectura (`ventas_resumen`, `stock_buscar`, `stock_historico` = stock en una fecha/evolución/total de la tienda reconstruido desde Bsale como Compras > Stock histórico, `bsale_stock_vivo` = stock de ahora por
sucursal consultado en vivo a Bsale (`stockBsaleVivoPorSucursal` en `api/negocio.js`, inyectada por `deps`), `producto_buscar` = catálogo Shopify, `tickets_*`), analiza y dibuja GRÁFICOS: el modelo escribe un
bloque ```grafico con JSON (linea/barras/barras_horizontales/torta) y `asistente.html` lo pinta en SVG (`dibujarGrafico`) con «Ver datos». `paginas: null` = herramienta usable por cualquiera con sesión.
Herramientas del SITIO WEB (`lib/asistente-sitio.js`, todas `sitio_*`, datos agregados sin clientes ni costos): pedidos de la tienda en Shopify en vivo (`deps.shopifyGql` = `descuentosWebGql`), filtros por marca, buscador IA, botón de WhatsApp, formularios, chat en vivo, alertas del sitio, Search Console (`deps.searchConsole`), descuentos por volumen (`deps.descuentosResultados`), cotizaciones web y orden de colecciones. Análisis de inventario (`lib/asistente-inventario.js`, `inventario_analisis`: resumen, quiebres, reposición, cobertura, rotación, sin movimiento, sobrestock, ABC). TEMAS de la pantalla de inicio: `TEMAS` en ese mismo archivo (hoy «Stock e inventario», 10 preguntas; cada pregunta declara la herramienta que necesita y se oculta si la persona no la tiene); para agregar Ventas o Marketing basta otro objeto en `TEMAS`. Si la app de Shopify no tiene `read_orders`, `sitio_pedidos_shopify` lo avisa.
Se puede preguntar por voz: botón de micrófono en `asistente.html` con el dictado del navegador (`SpeechRecognition`, es-CL; solo llega texto al servidor; el botón siempre se ve; en navegadores sin dictado explica la alternativa). La respuesta llega en tiempo real (NDJSON). Reglas: cada herramienta declara las páginas de perfil que exige (`HERRAMIENTAS[].paginas`) y
al modelo solo se le ofrecen las de esa persona (y se vuelve a validar al ejecutarlas); nunca costos ni márgenes; sin correos ni teléfonos de clientes; todo queda en `asistente_mensajes`
(borrar una conversación solo la oculta; auditoría para admins en `?recurso=asistente&accion=auditoria`); tope por usuario (`RECURSOS_COSTOSOS`) y diario. Para agregar una herramienta: función en
`lib/asistente.js` + entrada en `HERRAMIENTAS` (declaración Gemini, `paginas`, `etiqueta`, `ejemplo`) + prueba en `tests/asistente/`. Modelo: `ASISTENTE_MODEL` (por defecto `gemini-3.1-flash-lite`).
`cotizaciones_vinculo` (`lib/asistente-cotizaciones.js`, página `cotizaciones-clientes.html`): cotizaciones de Bsale facturadas o no, con el vínculo EXACTO de Bsale: `references.json` solo trae referencias electrónicas (XML), el vínculo cotización→factura/boleta está en las líneas (`details[].relatedDetailId` del documento nuevo = id de la línea de la cotización); se cruzan los ids (la sincronización de Cotizaciones del ERP, en cambio, vincula por cliente+monto+fecha, que es aproximado). Cubre hasta ~26 meses en una llamada porque guarda una copia compacta por ventanas de 10 días (tablas `asistente_cot_cotizaciones|origen|ventas|ventanas`): lo cerrado se lee de Bsale una sola vez, lo reciente se relee cada 2 h; si falta cargar, responde `incompleto` y se continúa en la siguiente llamada. Carga/actualización manual (admin): `?recurso=asistente&accion=cot-historial&meses=24`, repetir hasta `pendientes: 0`.
Proyectos (`lib/asistente-proyectos.js`, acciones `proyecto-crear|proyecto-renombrar|proyecto-borrar|conversacion-mover`): carpetas privadas de conversaciones; borrar una no borra sus conversaciones. Memoria (`lib/asistente-memoria.js`, `memoria_buscar`/`memoria_leer`): cada conversación tiene su contexto y, cuando se pide, busca SOLO en las conversaciones y proyectos de la misma persona (nunca las quitadas); en un proyecto el modelo recibe los títulos de las demás. Estas dos herramientas van aparte de `HERRAMIENTAS` (no dependen del perfil) y la pantalla avisa que busca y deja enlaces. `?accion=inventario-excel` + `public/inventario-excel.js`: inventario completo a Excel con fórmulas (no para el rol «usuario»).
Única excepción que escribe: CAMBIOS DE PRECIO (`lib/asistente-precios.js`, herramienta `precios_proponer`, `soloAdmin`: solo administradores la ven y la pueden usar). El modelo solo PROPONE (guarda una fila en `asistente_precios_propuestas`
y la respuesta lleva la marca `[[propuesta-precios:ID]]` que `asistente.html` dibuja como tabla con «Aplicar cambios»); lo aplica la persona con el botón (`?recurso=asistente&accion=aplicar-precios|deshacer-precios|descartar-precios`, POST `{id}`, solo admin). Cambia el valor
con IVA en la «LISTA DE PRECIOS BASE» de Bsale (`deps.bsale`, PUT del neto) y el mismo valor en Shopify: variantes con ese SKU (producto madre) y los productos «de referencia» por modelo, que guardan el SKU en un metacampo (`custom.sku_base` cargadores, `sku_base_baterias`, `sku_base_pantallas`) y se buscan EN VIVO en Shopify por esos metacampos (el caché de Modelos detectados se corta en 3.000 productos y solo se usa de respaldo); cada uno se confirma con su `producto_real_bsale`. Reglas: máx. 10 SKU y 150 variantes,
vigencia 30 min, si el precio cambió desde la propuesta no se toca ese SKU, el precio tachado (compare-at) nunca se modifica, archivados se omiten, todo queda registrado y se puede deshacer. Pendiente a propósito: crear tickets o enviar mensajes — solo con confirmación explícita de la persona.

## Reuniones presenciales
`public/reuniones.html` + `?recurso=reuniones` (`lib/reuniones.js`): graba (o sube) el audio de una reunión y Gemini (`REUNIONES_MODEL`, por defecto `gemini-3.8-flash`) lo transcribe separando voces y arma resumen
por persona, tareas mías y de los demás, acuerdos y borradores, con notas por tema y la hora de cada punto. El informe (`lib/reuniones-correo.js`) llega primero al correo
de quien grabó; a los participantes solo sale con aprobación explícita (accion `enviar`), y sin avances ni borradores. El audio viaja en tramos de 3 min (archivos completos) partidos en trozos < 4,5 MB, se guarda en Postgres y se borra a los 7 días.
Página PRIVADA del dueño (`lib/acceso-privado.js`, como Proyección 2027): no se reparte por perfil; el enlace está en el menú de la tuerca. Pruebas: `tests/reuniones/`.

## Correo propio de boletas y facturas (etapa 1: solo registra)
`lib/documentos-correo.js` + `?recurso=documentos-correo` (solo admin) + tarjeta en Actualizaciones ERP > Bsale. El webhook de Bsale (topic `document`) y el botón «Revisar documentos recientes» anotan en `doc_correo_registro`
cada boleta o factura y si trae un correo utilizable. NO envía nada y no guarda correos, clientes ni montos. Pendiente: prueba de envío a un correo propio y luego a clientes (apagando el correo de Bsale). Pruebas: `tests/documentos-correo/`.

## Logística inversa (devoluciones)
Panel «Devolución» del ticket de postventa, causa obligatoria al cerrar e informe en Tickets > Métricas (`lib/postventa-logistica.js`, detalle y fases pendientes en `docs/logistica-inversa.md`).

## Documentos de cobro de las órdenes de servicio
`lib/tickets-os-documentos.js` + acciones `os_documento_agregar|os_documento_quitar` de `?recurso=tickets`: cada orden guarda sus boletas y facturas (`tk_ordenes_servicio.documentos`, varias por orden),
verificadas en Bsale al agregarlas (si Bsale no responde quedan «Sin verificar»). Son un registro OPCIONAL: entregar o cerrar una orden no los exige (el usuario pidió
quitar esa pregunta, dic-2026). Pendiente: informe de órdenes contra ventas. Pruebas: `tests/ordenes-servicio/documentos-orden.test.js`.

## Resumen semanal de tickets de Servicio Técnico
`lib/tickets-st-semanal.js` + `?recurso=tickets-st-semanal` (cron de los viernes, notificación `tickets-st-semanal`): cifras de la semana, un resumen de IA de cada ticket con movimiento en 7 días y la lista de abiertos
sin movimiento. Quien recibe ese correo (y el dueño del ERP) NO recibe el aviso al instante por cada respuesta de cliente en órdenes de servicio (`notificarTicketTI` en `lib/tickets-aviso.js`); Soporte TI y
Postventa no cambian, y si el semanal se apaga los avisos vuelven. Pruebas: `tests/tickets/st-semanal.test.js`.

## Laboratorio de inventario
`public/laboratorio-inventario.html` y `?recurso=laboratorio-inventario&periodo=semana|mes` (`lib/laboratorio-inventario.js`), en Compras (perfil propio). Ventas y quiebres por
producto en 52 semanas o 12 meses completos, más el período en curso (no entra en totales). La venta es `ventas_detalle` (boletas y facturas menos notas de crédito); días sin stock, stock al
cierre y entradas salen del mismo cálculo del Stock histórico. Solo lectura de Bsale, sin costos ni márgenes, sin llamadas a Bsale (lo que falte se trae con `ventas-detalle-sync` y `stock-historico-sync`).
La respuesta va comprimida (Vercel corta sobre 4,5 MB). Pantalla densa de planificación: tabla maestra virtualizada + ficha del producto (dos paneles redimensionables), filtros comunes, secciones, excepciones y vistas
guardadas por persona (`lib/laboratorio-vistas.js`, `?recurso=laboratorio-vistas`, tabla `lab_vistas`). Todo se calcula en el navegador con módulos UMD: `laboratorio-calculo.js` (series), `laboratorio-planificacion.js`
(demanda, cobertura, compra sugerida, ABC/XYZ, excepciones; los parámetros se guardan en la vista), `laboratorio-tabla.js` (filtros, orden y Excel con fórmulas), `laboratorio-graficos.js` (SVG) y `laboratorio-app.js` (pantalla).
La «proyección» de los gráficos de Demanda e Inventario es la demanda promedio sostenida; el pronóstico está aparte. Un dato faltante se muestra como faltante, nunca como cero. Pruebas: `tests/laboratorio/`.
**Fórmulas** (`laboratorio-formulas.js` = analizador propio, `laboratorio-ui-formulas.js` = editor, `lib/laboratorio-formulas.js`, `?recurso=laboratorio-formulas`, tablas `lab_formulas*`): solo admin crea y publica; borrador,
versiones y restaurar. Nunca `eval`/`Function` ni SQL del usuario (la CSP tampoco lo permite). Una publicada es la columna `f:<codigo>` y sirve en paneles, Excel y CSV. Para sumar una variable: `VARIABLES` y `entorno` en el mismo módulo.
**Pronóstico** (`laboratorio-pronostico.js`): media móvil, suavizamiento, tendencia amortiguada y Croston (SBA) con el error medido semana a semana sobre las últimas 13 con dato; gana el menor RMSE (con MAE un cero «ganaría» en demanda
salteada). Sin estacionalidad anual (solo hay 52 semanas). La planificación usa el promedio salvo que la vista tenga `demandaPlan: 'pronostico'`.
**Mis paneles** (`laboratorio-paneles.js`, `lib/laboratorio-paneles.js`, `?recurso=laboratorio-paneles`, tabla `lab_paneles`): bloques por persona, compartibles (los ajenos son de solo lectura); la condición de un bloque es una fórmula sí/no.
**Cruce con Productos en tránsito:** la compra sugerida descuenta lo que viene (`armarEnCamino`, `lib/plazos-compra.js`, también usado por Plazos de compra). Un envío sin marcar como entregado se da por llegado solo si las entradas a bodega calzan cerca de su fecha estimada (o entró la cantidad completa en un día) **y** pasa lo mismo con al menos la mitad de sus unidades (`enviosLlegados`): las entradas de Bsale mezclan compras chicas, devoluciones y traslados, y sumarlas desde la salida descartaba envíos que no habían llegado. La sección Compra sugerida muestra el cruce línea por línea (lo que no calza con un SKU queda a la vista).
**Chat flotante «Preguntar»** (`public/laboratorio-chat.js` + `lib/laboratorio-chat.js`): es el Asistente (`?recurso=asistente` con `laboratorio: { pantalla }`), así que comparte historial, topes y auditoría. La pantalla manda un resumen (producto elegido y mencionados por SKU, totales, excepciones, envíos, mayores compras) porque las cifras se calculan en el navegador; el servidor agrega `GUIA_LABORATORIO` y deja solo las herramientas de inventario (ninguna que escriba); exige la página del laboratorio. **Si cambia un cálculo del laboratorio, actualizar `GUIA_LABORATORIO`.**

## Notificaciones por correo (diseño estándar)

Todo correo de Usuarios > Notificaciones se arma con `lib/correo-base.js` (encabezado azul `IndexStore · Área`, tarjetas de cifras, avisos "Requiere atención" /
"Lo que destaca", tablas cortas con "… y N más en el ERP", botón al ERP, leyenda "Cómo leerlo" y pie "Notificación del sistema ERP · IndexStore"). Cada correo es
una función pura que devuelve `{ asunto, html }` (ver `lib/correos-notificaciones.js`, `lib/servicio-tecnico-correo.js`, `lib/cotizaciones-seguimiento.js`).
Sin montos, ventas ni costos de la empresa (única excepción, pedida por el usuario: el consolidado semanal de devoluciones «Por transferir»,
`lib/postventa-transferencias.js`, muestra el monto a devolver). Todo tipo nuevo se registra en `lib/notificaciones.js` (con categoría), debe aceptar `?probar=1&para=...` para el botón
"Enviar prueba" y guardar el último correo con `marcarNotificacionEnviada(sql, tipo, { asunto, html })`.
**Programación:** la frecuencia/día que se elige en Usuarios > Notificaciones solo funciona si el cron de `vercel.json` corre todos los días. Si una notificación corre solo
ciertos días (o es instantánea), debe figurar en `PROGRAMACION_NOTIFICACION` (`lib/notificaciones.js`): la página y la API entonces solo ofrecen lo que se puede cumplir y
avisan si la configuración guardada no se cumpliría. Al agregar o cambiar un cron de una notificación, actualizar esa lista. Nunca asumir en un handler que corre un día fijo
(calcular las fechas a partir de hoy en Chile).

## Reseñas y puntos después de la compra
`lib/resenas.js` + `public/resenas-clientes.html` (Comercial > Reseñas y puntos, `?recurso=resenas-clientes`) + página pública `public/resena.html` (`?recurso=resenas-publico`) + cron `resenas-cron`.
Compra de Bsale → espera → correo con estrellas (SES) → reseña → puntos en Bsale (`PUT clients/points.json`, type 0 suma) → correo de premio. El envío arranca APAGADO. La reseña se publica en Judge.me solo a
mano (la API no permite borrarla ni marcarla verificada; requiere `JUDGEME_PRIVATE_TOKEN`). Premio igual con cualquier nota. Un GET del enlace nunca cambia nada (escáneres de correo). Los correos automáticos de reseña de Judge.me
deben apagarse al activar este envío para no escribir dos veces. Pruebas: `tests/resenas/` (Bsale, SES y Judge.me simulados).

## Atención en mesón (ficha del equipo del cliente)
`public/atencion-meson.html` (Comercial > Atención en mesón) + `?recurso=atencion-meson` (`lib/atencion-meson.js`). **Mientras se prueba es privada del dueño** (`lib/acceso-privado.js`:
middleware, API y enlace del menú; fuera de `PAGINAS_DISPONIBLES`/`GRUPOS_PAGINAS`). Para abrirla a los vendedores hay que sacarla de ahí, sumarla a los perfiles, dejar «Configurar» y la tabla por
persona solo para admin y que cada uno vea lo suyo. El vendedor escribe el modelo y ve cargador, batería, pantalla y mantención
compatibles, con precio, stock (Bsale en vivo; si no responde, el de la tienda, avisado) y qué ofrecer. La compatibilidad sale de las fichas «por modelo» de la tienda (título + `producto_real_bsale` o
`sku_base*`); si hay varios modelos parecidos obliga a elegir antes de mostrar repuestos. El año no está en el catálogo: Gemini lo estima una vez por modelo (tabla `equipo_anio`) y el vendedor lo corrige.
Sugerencias y reconocimiento del modelo, puros y probados, en `public/atencion-calculo.js` (incluye lo que ya no se trabaja; el mismo criterio está en `lib/whatsapp-bot.js`).
Los enlaces de menú se agregan en `menu-herramientas.js`. Pruebas: `tests/atencion-meson/`.
La ficha suma además lo aprobado en «Modelos compatibles» (`notebook_compatibilidad`).
**Metas por agregados** (`lib/atencion-metas.js`, `public/atencion-metas.js`; tablas `meson_atenciones` y `meson_config`): porcentaje sobre lo cobrado por cada agregado según lo que es (`TARIFAS` y `porcentajeDe` en `atencion-calculo.js`: Daxis, pantallas, cargadores, limpieza básica/avanzada, otros servicios y lo demás; pedido del dueño) + bono mensual por nivel (no se
acumulan) + bono por modelos nuevos. Todo monto, porcentaje y meta se edita en la pestaña Configurar y vive en `meson_config`; los valores de arranque están en `CONFIG_METAS`. Lo que el cliente vino a
buscar no cuenta; un agregado solo paga si aparece en la boleta o factura de Bsale (fecha de la atención o 7 días siguientes, un documento por atención) y la nota de crédito lo descuenta. Un modelo cuenta
cuando la misma persona propuso cargador, batería y pantalla en `compat_propuestas` y las tres están aprobadas. Falta: exigir que el vendedor del documento sea quien registra.
**Dos caminos:** por modelo del equipo, o **por características** (`public/atencion-catalogo.js` + `public/atencion-filtros.js`, cálculo puro; `lib/atencion-catalogo.js`, `accion=catalogo`): los filtros de las
colecciones de cargadores, baterías y pantallas de la tienda, con las fotos de las puntas (mismos archivos que la tienda; si allá cambian, cambiar `FOTO_PLANA`). Stock y precio de las tarjetas son los de la tienda web.
Ambos caminos comparten la caja «Esta atención». Si cambia cómo filtra una colección en el tema, revisar `atencion-filtros.js`.
La app de la tienda del ERP no está leyendo los metaobjetos (permiso `read_metaobjects`): marca, voltaje, amperaje, potencia y punta salen entonces del título, así que los títulos deben seguir su formato
(«Cargador HP 19.5V 2.31A 45W Plug 4.5X3.0mm - Original»).
**Emisión** (`lib/atencion-emision.js`, `public/atencion-emision.js`, tabla `meson_emisiones`): boleta, factura o cotización en Bsale desde la atención. Boleta y factura quedan declaradas al SII, rebajan stock
(`dispatch`) y solo salen con el interruptor de Configurar encendido (arranca APAGADO, `meson_config` clave `emision`); la cotización funciona siempre y no cuenta como venta. Cada documento viaja con `salesId`
(la clave del formulario), así Bsale no lo duplica al reintentar; un corte queda «incierto» y se reenvía idéntico. Un cliente que ya existe en Bsale solo se modifica cuando el vendedor toca «Editar datos» y «Guardar en Bsale»
(`editarCliente`: `PUT clients/{id}.json` reenviando lo que ya tenía, y relee la ficha; el RUT no se cambia). **Las pruebas usan un Bsale simulado: nunca emitir
documentos reales para probar.**
Formas de pago: solo las de `FORMAS_PAGO` (pedido del dueño); la que no calce por nombre con Bsale se avisa en el formulario.
**Cualquier producto** (`lib/atencion-productos.js`, `accion=producto`; buscador al lado del de modelo): nombre o SKU en Shopify (la búsqueda por título distingue tildes: `conTildes` las prueba) y, si el código exacto no está,
en Bsale («solo en Bsale», sin foto). Lo agregado entra a «Esta atención» con su miniatura y sigue hasta el documento; cargadores y baterías llevan su calidad (Original, Daxis o Alternativo).
**Vender desde la tienda web** (`public/atencion-tienda.js` en el ERP, `public/tienda-meson.js` en indexstore.cl, `accion=de-tienda`): «Buscar en la tienda web» abre la
tienda con `?meson=1`; un cargador de pocas líneas en `layout/theme.liquid` trae el script del ERP solo en esa pestaña. La burbuja «Venta», el «+» de cada tarjeta y «Agregar a la venta» en la ficha (bajo «Añadir al carrito») aparecen
recién cuando el ERP contesta (`postMessage` entre las dos pestañas, con el origen verificado en ambos lados): un cliente no ve nada. En esa pestaña se esconde lo que es solo para el cliente (avisos de arriba, redes, mapa, guías, «foto por WhatsApp»; lista `SOBRAN`). La tienda solo manda qué ficha se tocó;
nombre, precio y stock los resuelve el ERP (`productoDeTienda`, con las fichas por modelo apuntando a su repuesto real). La lista vive en la atención abierta, no en la tienda.
**Cliente del documento** (`lib/atencion-clientes.js`, `accion=clientes`): como en Bsale, se busca por nombre, RUT o correo (sobre la copia `bsale_clientes_puntos`) o se crea como persona o empresa. Boleta: RUT, nombres y
apellidos, salvo «No entrega sus datos»; factura: RUT, razón social, giro, dirección, comuna y ciudad.
**Lo nuevo en la pantalla del cliente:** «Estamos buscando para ti» (lo que el vendedor escribe en el buscador) y «Revisa tus datos» mientras se emite; los datos de un cliente ya guardado van medio tapados.
**Hoja para el cliente** (`public/atencion-hoja.js`): los repuestos en stock del modelo con su calidad, precio, por qué convienen (`POR_QUE`) y la mantención. Se abre desde «Esta atención» (ahí se puede agregar) y se
imprime sola (`#hojaImpresion` + `@media print`), también después de emitir. Necesita la ficha del equipo (se escribe el modelo, en cualquiera de los dos caminos). Los datos de contacto del pie están en `CONTACTO`.
**Fundas** (`lib/atencion-fundas.js`): la pulgada sale de los títulos de las pantallas compatibles y la ficha trae como máximo dos fundas con stock de esa medida o apenas mayor (una económica y una mejor; stock de
Bsale si responde). Sin saber la medida (sin modelo o sin pantalla compatible) se ofrece la más económica de 14" y la de 15,6" (`MEDIDAS_COMUNES`, pedido del dueño). La foto de la mantención son los recortes sin texto del menú de la tienda (`SERVICIOS[].foto`).
**Franja de la pantalla del cliente** (`ofertas` en `atencion-pantalla.js`): lo que además se le ofrece (batería, o cargador si vino por la batería; mantención; fundas), en los dos caminos y sin repetir lo que vino a buscar; sin el equipo se pide el modelo y quedan la mantención y las fundas de la medida de la pantalla elegida (`accion=fundas`). Con algo en el carrito nunca vuelve la bienvenida, y por características se ve lo que el vendedor esté mirando aunque no haya filtrado. 
Nunca descuentos ni urgencias inventadas, y la edad del equipo solo se dice si el vendedor confirmó el año.
**Correo al cliente** (`accion=correo-equipo`, `lib/atencion-correo.js`): botón «Enviar al correo» o la hoja. El servidor vuelve a armar la ficha y la hoja; del navegador solo llegan modelo, dirección y los ids elegidos.
Un destinatario por envío; la dirección no se guarda ni se suma a listas de mailing. **Las pruebas usan un envío simulado: nunca enviar correos reales para probar.**
**Ofrecer en los dos caminos:** la misma lógica, solo cambia cómo se busca. Por características, el bloque «Ofrécele también» (entre filtros y productos) sale apenas se filtra o se agrega algo y muestra las mismas sugerencias, repuestos y mantención; sin el equipo no se ofrecen repuestos: se sugiere qué preguntar (`sugerenciasSinEquipo`) y se pide el modelo
(proponiendo los que usan el SKU visto o elegido) y si lo elegido no está entre sus compatibles se avisa. Al seguir filtrando se pliegan solo las tarjetas de repuestos; las sugerencias quedan a la vista.
**Previsualización** (`public/atencion-buscador.js`, `puntaje` puro y probado; `accion=modelos`): las 5 opciones más parecidas bajo cada buscador. La lista de modelos sale de `modelos_notebook_cache` (se renueva a diario) y de `notebook_compatibilidad`.
**Leer etiqueta** (`public/atencion-etiqueta.js` + `lib/atencion-etiqueta.js`, `accion=etiqueta`): foto de la etiqueta del notebook o del cargador con la cámara de la tablet (`<input capture>`, reducida a 1600 px), leída con
Gemini (`leerImagenConGemini` en `api/negocio.js`). El vendedor confirma antes de buscar: por modelo, o los cargadores de ese voltaje («Por características», `FILTROS.porEtiqueta`: el voltaje se respeta siempre; marca y
amperaje se sueltan si no hay stock, avisando). La punta no sale en la etiqueta. La foto no se guarda ni se registra y el prompt pide no transcribir números de serie: mantenerlo así.
En el computador del mesón muestra en vivo la cámara web (se elige cuál y queda guardada); en tablet o celular abre la cámara del equipo. La cámara solo está permitida en `atencion-meson.html`: en `vercel.json` esa página
tiene su propio bloque de cabeceras (copia de la regla general salvo `camera=(self)`); si cambia la regla general, cambiar las dos.
**Pantalla del cliente** (`public/atencion-cliente.html`, botón en la página del vendedor): segundo monitor en modo «extender». No llama a la API: la página del vendedor le manda por `BroadcastChannel` solo lo que el cliente puede
ver (`public/atencion-pantalla.js`, `vista`, probada): equipo con repuestos en stock, o lo que se está filtrando con las puntas, y «Tu selección». Nunca agregar ahí metas, comisiones, códigos ni frases para el vendedor.
**La vista del cliente se ve como las colecciones de indexstore.cl** (pedido del usuario): menú, columna de filtros, logos de marca, etiquetas de calidad, tarjetas y aviso de existencias como en la tienda (`public/atencion-pantalla.css`,
tomado de `coleccion-cargadores-v2.css` del tema; si la colección cambia, revisar). La misma vista sale en el segundo monitor y con el botón «Vista cliente». Todo va en `div`: `header` y `nav` heredan el estilo del panel.

## Mis notas (página privada del dueño)
`public/notas.html` (+ `public/notas-calculo.js`) y `?recurso=notas` (`lib/notas.js`, tablas `notas` y `notas_config`): notas y pendientes personales con checklist, categorías, prioridad,
fecha límite, papelera e importación de texto pegado. Solo el dueño (`esDuenoProyeccion`), en `middleware.ts`, en la API y en el enlace del menú (`menu-herramientas.js`); fuera de perfiles y de
Usuarios > Notificaciones a propósito. El cron `notas-aviso-cron` envía cada mañana lo atrasado y por vencer (sin el texto de las notas salvo que se active). No exponer las notas al Asistente ni a
otros usuarios. Pruebas: `tests/notas/`.

## Proyección 2027 (página privada del dueño)
`public/proyeccion-2027.html` (Análisis > Proyección 2027): plan del año siguiente con 2026 como base. SOLO la ve el dueño: la lista de correos está en `lib/acceso-privado.js`
(`DUENOS_PROYECCION`, `PAGINAS_PRIVADAS`) y se exige en 3 lugares: `middleware.ts` (antes del perfil; el resto va a `home.html`), los handlers de la API (403) y el enlace del menú,
que `public/menu-herramientas.js` agrega solo si `/api/auth-session` responde `proyeccion: true` (así el correo no se reparte a otros usuarios). A propósito NO está en
`PAGINAS_DISPONIBLES`/`GRUPOS_PAGINAS`: no se puede dar acceso desde Usuarios; para sumar a otra persona hay que editar `DUENOS_PROYECCION`.
Datos (`lib/proyeccion.js`, `?recurso=proyeccion`; GET datos + supuestos, POST `?accion=guardar`): `ventas_detalle` (neto por SKU y mes; faltan meses → botón «Traer los meses faltantes» que usa `ventas-detalle-sync`),
`comparativo_*` (catálogo, costos), `stock_hist_actual`, `productos_transito_envios` y las compras por proveedor (`proy_compras_sku`, llenada por `?recurso=proyeccion-compras-sync` desde las recepciones de Bsale,
reanudable, clave `proy-recep`). Supuestos en `proyeccion_config` (clave `plan-2027`). Todo NETO (sin IVA).
Cálculo puro y probado en `public/proyeccion-calculo.js` (UMD: navegador `window.PROY` y Node), mismo patrón que `detalle-ventas-calculo.js`: meta = unidades 2026 × (1 + crecimiento) global o por categoría, mes en curso completado con factor de cierre
(estacional del año anterior, si no lineal), compras por SKU mes a mes con la curva de la categoría, stock + en camino y cobertura al cierre, inversión = compras × último costo, escenarios 0/5/10/15/20 %.
Origen nacional vs importado por SKU: manual por SKU → manual por categoría → proveedor de la última compra (`proveedoresImportados`, por defecto Daxis) → en tránsito → «daxis» en nombre/categoría → nacional (supuesto).
Compra internacional directa: una recepción de Bsale SIN referencia («Sin Documento Nº <solo correlativo>», sin nota) o con guía MTJ se guarda con el proveedor «Importación directa» (`esImportacionDirecta` en `lib/proyeccion.js`) y cuenta como importada, pero SOLO donde se importa (`PROY.aplicaImportacionDirecta`): pantallas de notebook y all-in-one, cargadores originales (NO Asus) y baterías originales solo HP y Dell; en otros productos se ignora. Si se cambia esa regla, hay que «Releer compras de Bsale» (refrescar) para regrabar `proy_compras_sku`.
Compras: solo los últimos 24 meses (`MESES_COMPRAS`/`desdeCompras` en `lib/proyeccion.js`; se filtra al leer de Bsale y al leer `proy_compras_sku`). El costo de cada SKU es el de su última compra en SU origen (`ultImp`/`ultNac` en `construirBase`); si no hay, el último costo de Bsale; si no, el promedio de su categoría y origen. No son compra (y se saltan en `extraerCompras`): garantías, devoluciones y recepciones manuales («Recepcion / NOMBRE») — `esIngresoNoCompra`. El costo de la recepción de Bsale lo escribe o arrastra quien ingresa (puede ser el del último ingreso importado) y la FACTURA manda: si la recepción trae número de factura se contrasta con `contabilidad_dte` (mismo número y proveedor; `contrastarConFactura`, `cargarFacturas`): neto calza (±3 %) = «factura»; no calza = se corrige el costo proporcionalmente al neto de la factura = «ajustado» (guarda `costo_bsale`); fuera de 0,2x–5x = «revisar» (no se corrige); sin factura leída = «sin factura». Columnas `documento/verificado/costo_bsale` de `proy_compras_sku`; las filas desplegadas muestran proveedor · fecha · documento y el estado. Requiere haber leído los meses en Contabilidad; la respuesta de `proyeccion-compras-sync` trae `verificacion` (conteo por estado). La comparativa Nacional vs importado (y «mismo producto») incluye SOLO 6 líneas, definidas por `PROY.grupoProducto`: pantallas notebook, pantallas all-in-one, cargadores originales, baterías originales, cargadores Daxis y baterías Daxis; el resto queda fuera, y los productos «Sin tipo» (categoría vacía) nunca entran. Unidades y % importado de la comparativa siguen el origen de la última compra de cada SKU, pero el COSTO de cada origen sale de todos los SKU de la línea con una compra en ese origen (así un cargador que hoy se compra en Chile y también se importó aporta al costo importado); la simulación de mezcla usa el mismo respaldo. REPARTO DE UNIDADES: un SKU comprado en los dos orígenes en los 24 meses (origen por compras, no manual/tránsito/nombre) reparte sus ventas según las unidades compradas en cada origen (`proy_compras_sku.unidades`, índice 6 de cada compra; `shareImp`/`dividido` en `construirBase`): sus unidades, % importado, costo de reposición (promedio de sus dos últimas compras con ese reparto, la importada con recargo) y variación de costos se calculan con ese reparto; en pantalla el chip dice «Mixto · N % imp.». Requiere «Releer compras de Bsale» para guardar las unidades. Las categorías (Presupuesto y Nacional vs importado) se despliegan con ▸ para ver sus SKU: filas `data-padre`/`data-id`, que `tablas-ordenables.js` mantiene pegadas a su fila madre al ordenar.
Pruebas: `tests/proyeccion/` (cálculo puro + integración con PGlite). Pendiente (fase 2, pedida por el dueño): el FORECAST (tendencia/estacionalidad/escenarios) sobre esta base.

## Agenda de Servicio Técnico (visitas avisadas desde la web)
`public/agendar-servicio.html` (pública; `?servicio=clave`, `?producto=nombre`, `?c=token` para cambiar o anular) + `?recurso=agenda-servicio-publico`, y `public/agenda-servicio.html` (Servicio Técnico > Agenda de visitas) +
`?recurso=agenda-servicio` (`lib/agenda-servicio.js`, tabla `agenda_servicio_visitas`). El cliente avisa día y rango de 2 horas (6 días abiertos; horario y feriados de `HORARIO_TIENDA`/`DIAS_ESPECIALES` en `lib/whatsapp-bot.js`);
no reserva hora ni limita cupos. Correo al cliente con Google Calendar e .ics; aviso a los técnicos por la notificación `agenda-servicio-nueva` (destinatarios en Usuarios > Notificaciones) y número rojo en el menú
(`menu-herramientas.js`). «Llegó: crear orden» genera el ticket `servicio_tecnico` (sin firma del cliente). Una orden creada directo en la ticketera se vincula sola (`vincularTickets`: correo, teléfono o nombre completo, hasta 14 días después del día avisado) y la visita queda «Ya vino»; el vínculo automático se puede quitar desde la ficha. Pruebas: `tests/agenda-servicio/` (con poca memoria: `node --liftoff-only <archivo>`).
Pendiente: que los productos de servicio de la tienda enlacen a la página en vez de «Agregar al carrito».
