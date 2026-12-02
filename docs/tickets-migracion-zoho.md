# Tickets: migración desde Zoho Desk y operación en paralelo

Código: `lib/tickets-zoho.js` (recurso `tickets-migracion`, solo administradores) y la sección **Migración desde Zoho Desk** de Tickets > Configuración.

## Qué se migra

Los 5 departamentos de la fase 1, con los IDs que entrega la API de Zoho Desk:

| Departamento de Zoho | ID | Tipo en el ERP |
|---|---|---|
| Solicitudes Venta | 299066000010931332 | lead |
| NAS - Leads ventas y serv. TI | 299066000065007029 | lead (origen `nas`) |
| Post-Venta IndexStore | 299066000005641045 | postventa |
| S.Técnico - Casa Matriz | 299066000010202045 | servicio técnico |
| ST - Ingreso con retiro inmediato | 299066000041314035 | servicio técnico (retiro inmediato) |

Soporte TI (INDEXPRO) sigue en Zoho hasta la fase 2.

Se traen los tickets creados desde la fecha que elijas (por defecto, 12 meses), del más nuevo al más antiguo, de a 100. **No se migran los hilos de conversación**: el ticket del ERP
lleva un enlace "Zoho #N ↗" al original, donde queda la conversación completa mientras se mantenga la licencia.

## Respaldo del historial de Servicio Técnico (27-nov-2026)

Para guardar TODO lo de la tiquetera de Servicio Técnico en el ERP (Casa Matriz, que es la de Providencia, y "ST retiro inmediato"):

1. Tickets > Configuración > **Migración desde Zoho Desk** > botón **"Respaldar Servicio Técnico (todo el historial)"**. Deja marcados los dos departamentos de servicio técnico, la fecha en 2021 y "Incluir las conversaciones".
2. **Simular** y luego **Importar**. Primero trae los tickets (con su N° de orden, cliente, RUT, servicio y estado) y después, de 10 en 10 y con porcentaje, **copia las conversaciones**:
   cada correo se guarda como "contacto con cliente" (quién lo escribió, a quién, fecha y texto, sin la cita del mensaje anterior) y cada comentario de Zoho como nota interna. Se puede repetir sin duplicar.
3. Cuadre por departamento y estado, en la misma pantalla.
4. **Descargar un respaldo** (archivo en tu computador): *Archivo completo (JSON)* con cada ticket, su cliente, su orden de servicio y todos los mensajes y movimientos; o *Resumen (CSV para Excel)*, una fila por ticket.
   Sirve para cualquier tiquetera y se puede hacer cuando quieras, también después del corte.

## Adjuntos de Zoho (2-dic-2026)

Cada orden de servicio traía en Zoho su **ficha de ingreso en PDF** (y los tickets de postventa o soporte, fotos y documentos del cliente). Para copiarlos al ticket del ERP:

1. Tickets > Configuración > Migración desde Zoho Desk. Deja marcados los departamentos y la fecha "Migrar desde" (los adjuntos se copian de los tickets creados desde esa fecha).
2. **Contar adjuntos**: recorre los tickets y suma cuántos archivos hay y cuánto pesan, sin descargar ni guardar nada. **Úsalo antes de copiar**: los archivos se guardan en la propia base de datos
   (una ficha pesa ~140 KB; miles de órdenes son cientos de MB y pueden pasar el límite del plan de Postgres).
3. **Copiar adjuntos**: de 5 en 5 tickets y con porcentaje. Cada archivo queda en la pestaña Adjuntos y en Actividad con su **fecha original** y sin mover la "última actividad" del ticket.
   Se puede detener y repetir sin duplicar (se reconoce el id del archivo en Zoho). Un error pasajero (límite de consultas de Zoho) deja ese ticket pendiente para el siguiente intento.

Qué no se copia: los archivos de más de 3 MB (el tope de los adjuntos del ERP) y los que Zoho no deja descargar; ambos quedan anotados en la Historia del ticket ("Adjunto de Zoho no copiado: …").
La operación en paralelo también copia los adjuntos de lo que entró a Zoho en los últimos 10 días. Código: `listarAdjuntosZoho`, `copiarAdjuntos` y `procesarAdjuntos` en `lib/tickets-zoho.js`.
Se usa el listado de adjuntos del ticket de Zoho Desk y, si viene vacío, los adjuntos de cada hilo. Si la descarga falla con 401/403, el token de Zoho necesita el permiso de lectura de tickets/adjuntos.

Límites: Zoho entrega como máximo ~10.000 tickets por departamento al listar.
Un ticket migrado antes de esta versión no tiene anotado cuántos hilos tenía: al repetir la importación se actualiza y recién ahí se copian sus conversaciones.

## Lo que se comprobó con datos reales (15-nov-2026)

Se leyeron tickets reales de cada departamento (solo lectura, desde el conector de Zoho Desk) y se ajustó el mapeo a lo que mostraron:

- Los estados de leads vienen como **"Contactado WSP (cerrado)"** (con el "(cerrado)") y el departamento NAS usa **"Open" / "Closed"** en inglés: ya se reconocen.
- En los **leads el ticket y el contacto de Zoho suelen venir sin correo ni teléfono**: el nombre, el correo y el WhatsApp están en la *descripción* ("Correo: …", "WhatsApp: …"). El origen se infiere de la
  *clasificación* ("LEAD Pantalla", "Carrito Abandonado"), del asunto ("Contactar: Landing cargadores") y de la línea "De donde viene:". En los carritos se rescatan producto y monto.
- Los avisos de **postventa** y de **servicio técnico** traen al final textos legales idénticos (políticas de retracto, términos y condiciones): no se copian a cada ticket.
- En servicio técnico el servicio llega como **"(SER008) - Diagnóstico para Notebook y PC"**: la migración crea en el catálogo los servicios que falten con su nombre real y corrige el nombre de los que aún no tienen precio.
  También se leen el RUT y la fecha de entrega estimada ("F.E. de Entrega: 12-ago-2026").
- El campo de Zoho **"Número Pedido, Boleta o Factura" trae casi siempre el N° de la boleta o factura** (p. ej. 42938), no el del pedido de Shopify (#10269). Muchas son ventas en tienda que no existen en Shopify.
  Por eso la ficha de postventa busca el pedido por nombre y, si no, por las etiquetas `BO-/FA-/NV-`; y el documento de Bsale con ese número solo se da por bueno si el correo o RUT del cliente del documento coincide
  con el del ticket (si no, "Sin confirmar" y no se enlaza).
- Las **condiciones impresas** de la orden de servicio ahora son, por defecto, los *Términos y condiciones* reales que IndexStore ya envía en Zoho (inventario, respaldo, intervenciones previas, riesgos, garantía de 6 meses y abandono).
- Contra la tienda real también se validaron las consultas de pedidos, de carritos abandonados y de pedidos por etiqueta. El ERP usa su propia app de Shopify: sus permisos pueden ser menores que los del conector.

## Cómo se mapea

- **N° de ticket:** se conserva el de Zoho si es anterior a 26633 y no está tomado. Si no, recibe el siguiente del ERP y el de Zoho queda en `zoho_numero` (se puede buscar por cualquiera de los dos).
- **Estados:** Abierto, Designado, Extensión, Por Retirar, Por Transferir, Abandonado y Cerrado pasan 1 a 1. `Contactado WSP` / `Contactado Correo` pasan a "Contactado" con su canal;
  `Sin datos de contacto` a "Sin datos". En servicio técnico el "Cerrado" de Zoho se toma como **Entregado** (supuesto: confírmalo). Un estado que no se reconoce se informa en la simulación y se
  cierra según el tipo de estado de Zoho (cerrado → el cierre normal del tipo; abierto → Abierto).
- **Postventa:** el motivo sale del **asunto** (en Zoho los motivos son el asunto del ticket); el tipo de producto se normaliza a la lista cerrada ("Caragdor" → cargador); el N° de pedido, de boleta o factura,
  la nota de crédito y el resumen de resolución salen de los campos personalizados (por su nombre visible o por su nombre de API).
- **Servicio técnico:** el N° de orden sale del asunto ("Orden de Servico N°3150"); un N° menor a 3162 se conserva, uno mayor recibe el siguiente. El código SER0xx se busca en el motivo de ingreso,
  la descripción y el asunto. El nombre, teléfono y correo del cliente se leen de la descripción si el contacto no los trae.
- **Leads:** el origen se **infiere del texto** (carrito, ZohoBot, chat, landing de pantallas o de cargadores; NAS por departamento) y si no se reconoce queda como "Migración Zoho".
  La simulación muestra la distribución para que se pueda revisar antes de importar.
- **Propietario:** se une al usuario del ERP por correo (o por nombre). Los agentes sin usuario equivalente se listan; sus tickets quedan sin propietario con una nota interna.
- **Clientes:** se deduplican por RUT, correo o teléfono.

## Pasos

1. **Simular** (no guarda nada): revisa estados, orígenes inferidos, agentes sin usuario y ejemplos.
2. **Importar**: avanza con porcentaje (de hoy hacia la fecha de corte) y se puede detener y repetir sin duplicar.
3. **Cuadre**: lo recorrido en Zoho contra lo que hay en el ERP, por departamento y estado.
4. **Operación en paralelo** (1 a 2 semanas): se enciende en Configuración. Una tarea (3 veces al día, ver `vercel.json`) o el botón "Copiar de Zoho ahora" copian lo nuevo que entre a Zoho en los últimos 3 días
   y refrescan el estado de hasta 40 tickets abiertos que vienen de Zoho. **Si alguien tocó el ticket en el ERP después de la última copia, no se pisa** (se cuenta como conflicto).
5. **Corte:** apagar la operación en paralelo, desactivar los 5 departamentos en Zoho y redirigir los formularios antiguos a los nuevos (ver `tickets-formularios.md`).

## Requisitos

Variables en Vercel: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ORG_ID` (y `ZOHO_DC` si no es `com`), las mismas que ya usa el ERP.
El token necesita permiso para leer el **detalle** de los tickets (donde vienen los campos personalizados) y la lista de **agentes**; hasta ahora el ERP solo había usado el listado.
Si falta alguno, la importación informa el error HTTP de esa parte y se puede repetir después.
