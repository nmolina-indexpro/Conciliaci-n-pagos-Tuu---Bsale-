# Soporte TI: correos a soporteti@indexpro.cl -> tickets

La tiquetera **Soporte TI** es el departamento INDEXPRO de Zoho Desk. Desde ahora, cada correo que llega a `soporteti@indexpro.cl` crea un ticket en ella (o se suma al ticket de su conversación).

## Cómo funciona

```
Correo -> soporteti@indexpro.cl (Gmail) -> Google Apps Script (cada minuto) -> ERP (?recurso=tickets-correo) -> ticket
```

- Un script de Google Apps Script instalado en la cuenta que recibe ese correo revisa los mensajes nuevos cada minuto y los envía al ERP. Así el ticket aparece en 1 a 2 minutos, sin servicios de pago ni cambios de DNS.
- **Correo nuevo → ticket nuevo** en Soporte TI (origen "Correo"): el asunto es el del correo (sin "Re:" / "Fwd:"), la descripción es el texto sin la cita de mensajes anteriores y el cliente se crea por su correo.
- **Respuesta del cliente → se suma al mismo ticket** como mensaje (se reconoce por el hilo de Gmail, o porque el asunto cita el ticket, por ejemplo `[#27010]`). Si el ticket estaba cerrado, **se reabre** y queda anotado.
- **Adjuntos:** se guardan en el ticket los de hasta 2 MB (máximo ~2,8 MB por correo). Los más grandes no se copian y en el ticket queda anotado su nombre.
- **No crean tickets:** rebotes (mailer-daemon), respuestas automáticas ("fuera de oficina"), correos con cabecera de envío automático y los que envía el propio buzón soporteti@.
- Un mismo correo nunca se procesa dos veces (se recuerda por su id), aunque el script lo reenvíe.

## Acuse de recibo

Cuando un correo a soporteti@ **abre un ticket nuevo**, el ERP responde solo: asunto `Recibimos tu solicitud [#N]: …`, firmado "Soporte TI · IndexPro". Sale por la misma cola que las respuestas del equipo (no requiere cambiar el script) y queda en la actividad del ticket; no cuenta como primera respuesta al cliente.
No se envía en respuestas a un ticket existente, ni a remitentes automáticos (noreply, avisos, rebotes, zohodesk) o buzones propios, ni por correos de más de un día, y cada dirección recibe como máximo 3 en 24 horas.

## Aviso al cliente cuando cambia el estado

Cada cambio de estado de un ticket de **Soporte TI, Servicio técnico o Postventa** le envía un correo al cliente (no al responsable): al cambiar, al cerrar (dice que respondiendo el correo se vuelve a abrir) y al reabrir, también cuando lo reabre su propia respuesta. Soporte TI sale por la cola desde soporteti@; las otras dos, al instante desde soporteapp@. El asunto lleva `[#N]`, así la respuesta vuelve al ticket. Texto en `lib/tickets-aviso-estado.js`.
No se avisa en leads de venta, a clientes sin correo, a buzones propios o remitentes automáticos, ni por cambios copiados desde Zoho. Una orden de servicio «Entregado» no se reabre sola con la respuesta (se agrega al ticket). No cuenta como primera respuesta del equipo; si un envío falla, queda anotado en la actividad del ticket y el estado cambia igual.

## Zoho y el buzón a la vez (no se duplican)

> Desde el 23-12-2026 Zoho Desk **ya no recibe** `soporteti@indexpro.cl`: se apagó el reenvío en Gmail y los avisos al contacto y a las copias del departamento INDEXPRO. Lo que sigue describe cómo funcionaba con ambos y aplica si se reactiva el reenvío.

`soporteti@indexpro.cl` entraba también a Zoho Desk (departamento INDEXPRO). Mientras Zoho lo reciba, cada correo llega por **dos caminos**: el buzón (script) y la copia de Zoho (sincronización en paralelo).
El ERP los reconoce como el mismo correo (mismo remitente, mismo asunto y mismo día) y los une en **un solo ticket**, sin importar cuál llegue primero. De ahí en adelante:

- Los mensajes **entrantes** del cliente se toman del buzón (llegan en 1 a 2 minutos).
- De Zoho solo se copian las **respuestas que envió un técnico desde Zoho** y sus notas internas.
- El ticket guarda el N° de Zoho (enlace "Zoho #N ↗") y el hilo de Gmail.

Los correos de Zoho traen la **descripción vacía** (el texto está en el primer mensaje): al copiar las conversaciones, ese primer mensaje pasa a ser la descripción completa del ticket, con sus saltos de línea y listas, sin el mensaje citado.

## Aviso al equipo (en español, desde el ERP)

Cada vez que llega un correo, el ERP avisa al equipo por correo, en español y con el diseño estándar de las notificaciones:

- Ticket nuevo: asunto `Nicolás Molina ha creado un nuevo ticket · #26753 PRUEBA DE ERP`, con el mensaje del cliente.
- Respuesta de un cliente: asunto `Nicolás Molina respondió el ticket · #26753 …` (si el ticket estaba cerrado, avisa que **se reabrió**).
- El botón **"Ver ticket"** abre el ticket **en el ERP** (`https://erp.indexstore.cl/tickets.html#t=…`), no en Zoho.

Es la notificación **"Soporte TI: un cliente creó un ticket o respondió uno…"** de **Usuarios > Notificaciones**: ahí se elige quién la recibe, se apaga, se ve el último correo y se manda una prueba.
Parte solo con una persona; agrega al resto del equipo en ese panel. Si el correo llega por dos caminos (buzón y Zoho), se avisa una sola vez.

**Zoho sigue mandando su propio aviso en inglés** ("… has submitted a new ticket") mientras el departamento INDEXPRO esté activo allá. Es un correo de Zoho y el ERP no puede cambiarlo:
para que no lleguen dos avisos, desactiva las notificaciones de ese departamento en Zoho (Configuración > Automatización > Notificaciones, o el cambio equivalente) o espera al corte.

## Instalación (una sola vez)

1. **Clave:** inventa una clave larga (por ejemplo, 40 caracteres al azar) y guárdala en Vercel como variable `TICKETS_CORREO_KEY`. Después de guardarla hay que volver a desplegar.
2. **Cuenta:** entra a Google con la cuenta que **recibe** `soporteti@indexpro.cl` (si es un alias, la cuenta dueña del alias; si es un Grupo de Google, un miembro que reciba los correos en su bandeja).
3. Abre <https://script.google.com> > **Nuevo proyecto**, borra lo que traiga y pega el contenido de `docs/apps-script-soporteti.gs`.
4. **Configuración del proyecto > Propiedades del script**, agrega:
   - `ERP_URL` = `https://DOMINIO-DEL-ERP/api/negocio?recurso=tickets-correo`
   - `ERP_KEY` = la misma clave del paso 1.
5. Elige la función `procesarSoporteTI` y pulsa **Ejecutar**: Google pedirá permiso para leer Gmail y conectarse a un servicio externo. Acepta.
6. Elige `instalarDisparador` y pulsa **Ejecutar** (crea la revisión cada minuto).
7. **Prueba:** envía un correo a soporteti@indexpro.cl desde otra dirección. En 1 a 2 minutos aparece en Tickets > tiquetera Soporte TI. Si no aparece, mira **Ejecuciones** en el editor de Apps Script (muestra el error).

La primera vez el script revisa las últimas 24 horas. Para empezar desde otra fecha, crea la propiedad `ULTIMO` con la fecha en milisegundos.

## Responder por correo desde el ERP

En un ticket de **Soporte TI**, el botón **✉ Responder por correo** abre el redactor con *Para* y *Asunto* (el correo del cliente y `Re: <asunto> [#N]`; se pueden cambiar). Al enviar:

- El mensaje queda en la conversación como **"Correo enviado a …"** con el estado del envío: *Enviando…* → *Enviado* (o *No se pudo enviar*, con el motivo).
- El ERP **no envía el correo él mismo**: lo deja en una cola y el script de Apps Script (el mismo que recibe) lo envía **desde soporteti@indexpro.cl** en hasta 1 minuto, con `[#N]` en el asunto. Va con la firma "<tu nombre> · Soporte TI · IndexPro".
- **Con copia** (todas las tiqueteras, botón «Con copia» al responder): varios correos separados por coma, máximo 10. Viene propuesto con quienes iban en copia en los correos del cliente (desde esta versión) o en la última respuesta; se puede editar o borrar.
- Sale **siempre** desde soporteti@, sea quien sea la persona que responde: si la cuenta del script no puede enviar como esa dirección (no es su dirección ni la tiene en "Enviar como"), no envía desde otra, deja el error en el ticket.
- El `[#N]` del asunto hace que, cuando el cliente conteste, su respuesta se sume al mismo ticket (y lo reabra si estaba cerrado).
- Si el envío falla se reintenta 3 veces; después queda en error y deja una nota en el ticket. Lo que quede "enviando" más de 10 minutos vuelve a la cola.
- La nota **"Contacto con cliente"** del redactor normal **solo deja un registro** (para anotar una llamada o un WhatsApp): no envía nada.

**Para activarlo:** pega de nuevo el contenido actualizado de `docs/apps-script-soporteti.gs` en el proyecto de Apps Script, guarda y ejecuta `procesarSoporteTI` una vez (Google pedirá el permiso adicional para **enviar correo**; acepta).

## Dos buzones: soporteti@ solo para Soporte TI, soporteapp@ para todo lo demás

| Tiquetera | Correo desde el que se le escribe al cliente | A dónde responde el cliente | Cómo sale |
|---|---|---|---|
| **Soporte TI** | soporteti@indexpro.cl | soporteti@indexpro.cl | Cola + Apps Script del buzón (hasta 1 min) |
| Servicio técnico, Postventa, Lead | **soporteapp@indexstore.cl** | soporteapp@indexstore.cl (Reply-To) | **Inmediato**, por el servidor de correo del ERP (Brevo) |

- El botón **Responder por correo** existe en todas las tiqueteras; el redactor dice desde qué dirección sale. En las que no son Soporte TI, si el envío falla no queda nada registrado y se muestra el error.
- El **correo de confirmación de la orden** (formulario web) también sale de soporteapp@indexstore.cl, con el **PDF de la orden adjunto**, `[#N]` en el asunto y Reply-To a esa dirección. Si falla, la Historia deja el motivo.
- **Adjuntos en la respuesta:** cada correo lleva solo lo que se adjunta para esa respuesta (botón Adjuntar, pegar o arrastrar en la conversación); se ve como una etiqueta con ✕ para quitarlo, sin casillas. Los archivos anteriores del ticket no se repiten (para reenviar uno hay que volver a adjuntarlo). No van con el correo los que se suben desde la pestaña Adjuntos ni mientras se escribe una nota privada. En Servicio técnico el PDF de la orden va en la primera respuesta. Hasta 5 archivos y 2,5 MB en total.
- **Respuestas de los clientes:** se suman al ticket de **cualquier tiquetera**. El ERP reconoce, en este orden: `[#N]` (N° del ERP) → `[## N ##]` (N° de **Zoho**, de correos enviados desde Zoho antes del corte) → `#N` suelto (ERP o Zoho) → hilo de Gmail → `Orden de Servicio N°N`.
  Antes solo se buscaba en Soporte TI y por el N° del ERP: una respuesta a `[## 26995 ##]` no encontraba su ticket (#26714) y creaba uno nuevo (#26768).
- **Buzón soporteapp@:** un correo que no es respuesta a ningún ticket **no crea nada** (queda "ignorado" en `tk_correos`, resultado `sin_ticket`). Solo en soporteti@ un correo nuevo crea un ticket de Soporte TI.
- El aviso al equipo ("respondió el ticket") indica la tiquetera real del ticket.

### Aviso "el cliente respondió" y registro de correos

- Cuando una respuesta del cliente se suma a un ticket, la bandeja lo marca con la etiqueta **Respondió**, aparece el botón **Respuestas de clientes: N** arriba (con la vista "Respuestas sin leer"), un aviso emergente (y del navegador si se permitió) y el N° en el título de la pestaña. La bandeja se revisa sola cada minuto. El aviso se apaga cuando alguien abre el ticket.
- **Configuración > Correos recibidos** (solo administradores) lista los últimos 40 correos que llegaron desde los buzones: remitente, asunto, buzón y resultado (sumado a un ticket, ticket nuevo, sin ticket, ignorado). Si una respuesta no figura ahí, nunca llegó al ERP (el script del buzón no la envió).
- En el script del buzón **soporteapp@**, una respuesta escrita desde la misma cuenta de Google que ejecuta el script ya no se descarta como "propia" (solo se descarta lo que sale desde soporteapp@). Hay que volver a pegar `docs/apps-script-soporteti.gs` en ese proyecto de Apps Script.

### Instalar el buzón soporteapp@indexstore.cl (una sola vez)

Es el **mismo script** (`docs/apps-script-soporteti.gs`) en un proyecto aparte, dentro de la cuenta de Google que recibe soporteapp@indexstore.cl:
1. Nuevo proyecto en <https://script.google.com> y pegar el contenido del archivo.
2. Propiedades del script: `ERP_URL` y `ERP_KEY` (iguales a las del buzón de Soporte TI) y **`BUZON` = `soporteapp`**.
3. Ejecutar `procesarSoporteTI` una vez (aceptar permisos de Gmail y servicio externo) y luego `instalarDisparador`.
Este buzón solo recibe: no envía nada desde el script (las respuestas del equipo salen directo del servidor).

## Lo que no hace (todavía)

- Soporte TI: los adjuntos de la respuesta requieren el script actualizado en soporteti@ (sin él el correo sale sin archivos). No envía archivos que no estén en el ticket (hay que subirlos antes con "Adjuntar").- Los tickets que lleguen a Zoho por otro correo (por ejemplo soporte@) siguen entrando a Zoho; durante el paralelo se copian al ERP con la sincronización de Zoho.

## Actualización automática de la bandeja (liviana)

- Cada 30 s (solo con la pestaña a la vista y con alguien usando la página) Tickets hace **una consulta pequeña** (`?recurso=tickets&cambios=1&id=N`) que devuelve una "huella" de la bandeja y del ticket abierto. Solo si cambió se recarga lo que cambió; la bandeja completa se recarga cada 5 minutos como red de seguridad.
- La recarga de la bandeja ya no vuelve a pedir la configuración (`?liviano=1`), y se quitó un segundo sondeo que duplicaba las consultas.
- Si alguien está escribiendo una respuesta, el ticket se actualiza igual y el texto y el cursor se conservan. Si tiene abierto otro selector o campo, se espera a la próxima revisión.
- Al abrir un ticket siempre se lee de nuevo desde el servidor.
