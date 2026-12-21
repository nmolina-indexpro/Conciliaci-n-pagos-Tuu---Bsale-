# Comercial > Redes sociales

Calendario de publicaciones de Instagram y Facebook de IndexStore dentro del ERP (`public/redes-sociales.html`, `lib/redes-sociales.js`, `?recurso=redes-sociales`).
Mismo flujo del portal de Magua: cada fecha lleva una gráfica y un texto; nace «Por aprobar»; SOLO si un administrador la aprueba queda «Programada» y el cron la publica sola a su hora.
Si se edita después de aprobar, vuelve a «Por aprobar». Las historias van solo a Instagram.

## Cómo funciona

- Estados: `propuesta` (Por aprobar) → `programada` → `publicada`, o `error` tras 3 intentos (un admin puede «Reintentar»).
- El cron `redes-sociales-cron` corre cada 10 minutos de 8:00 a 23:59 (Chile aprox., ver `vercel.json`) y publica hasta 2 publicaciones vencidas por pasada.
  Lo que lleva más de 36 horas vencido no se publica solo (pasa a `error` pidiendo revisión).
- **Modo sombra** (por defecto): a la hora de cada publicación aprobada NO publica; comprueba que Meta responda, que la página tenga Instagram vinculado y que las imágenes se abran
  desde internet, y lo anota en la publicación. Un administrador cambia a **modo real** en Configuración.
- Instagram no permite programar ni dejar borradores por API: por eso la hora la cumple el cron del ERP, no Meta.
- Las imágenes se guardan en `rs_imagenes` (JPEG, reducidas a 2000 px en el navegador, máx. 3 MB) y Meta las descarga por `?recurso=redes-media&id=…&t=<token aleatorio>` (público, protegido por el token).
- Reels: el video se **sube al ERP** (botón «Subir el video», MP4 o MOV, hasta 100 MB, con porcentaje de avance) o se pega un enlace público `https://`. La imagen del reel es su portada.
  Vercel no deja pasar más de ~4,5 MB por llamada, así que el navegador lo corta en trozos de 2 MB (`video-iniciar` → `video-parte` × N → `video-terminar`) y se guarda en
  `rs_videos` / `rs_video_partes` (base64 en texto, como las imágenes). Meta lo descarga por `?recurso=redes-media&v=<id>&t=<token>` (público, con token, soporta `Range`, se entrega
  por trozos con `res.write`). Tope: 12 videos guardados. Se borra al eliminar la publicación o reemplazarlo, y 14 días después de publicarse (`limpiarVideos`, también en el cron);
  las subidas abandonadas se borran al día siguiente. En modo sombra la simulación descarga el video completo por la dirección pública y avisa si llega cortado
  (así se comprueba en producción que Vercel entrega archivos de más de 4,5 MB).
- Tablas: `rs_publicaciones`, `rs_imagenes`, `rs_config` (modo, reglas de la IA, datos permitidos). Se crean solas (`asegurarTablasRedes`).
- IA: Gemini (`GEMINI_API_KEY`; modelo `GEMINI_MODEL_REDES`, por defecto `gemini-3.1-flash-lite`). Solo sugiere el texto; las reglas (ayuda técnica, sin ventas) se editan en Configuración.

## Variables de entorno (Vercel)

| Variable | Para qué |
|---|---|
| `REDES_META_TOKEN` | Token de un usuario del sistema de Meta Business con `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` y `pages_manage_posts`, con la página y la cuenta de Instagram asignadas. Si falta, se usa `INSTAGRAM_ACCESS_TOKEN` (el de Análisis > Instagram), que normalmente no puede publicar. |
| `FACEBOOK_PAGE_ID` | (opcional) página de Facebook; si falta se elige la que tenga la cuenta de Instagram (`INSTAGRAM_USER_ID` / `INSTAGRAM_USERNAME`). |
| `RS_PUBLIC_BASE_URL` | (opcional) dirección pública desde donde Meta descarga las imágenes. Por defecto `https://erp.indexstore.cl`. |
| `META_API_VERSION` | (opcional) por defecto la misma de Análisis > Instagram. |
| `CRON_SECRET`, `GEMINI_API_KEY` | ya existen. |

## Puesta en marcha

1. Cargar `REDES_META_TOKEN` en Vercel y hacer redeploy.
2. En la página: Configuración > «Probar la conexión con Meta» (muestra la página, la cuenta de Instagram y los permisos que faltan).
3. Configuración > «Cargar plan de diciembre» (las publicaciones preparadas en `public/redes-plan-dic/` que aún no pasan; no duplica).
4. Aprobar una publicación de prueba y dejar el modo sombra unos días; revisar que el resultado diga «Todo en orden».
5. Cambiar a modo real.

Los nombres de los permisos y de los parámetros de la API de Meta (`cover_url`, `share_to_feed`, `attached_media`, etc.) están escritos según su documentación pública pero no se han probado
contra Meta real: ajustar con el mensaje de error que aparezca en la publicación al primer uso.

Pruebas: `node --test tests/redes-sociales/redes.test.js` (Postgres en memoria; Meta y Gemini simulados).
