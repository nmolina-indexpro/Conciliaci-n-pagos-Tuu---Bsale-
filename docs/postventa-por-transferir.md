# Postventa: estado "Por transferir" (devolución en 10 días)

Cuando un ejecutivo deja un ticket de **Postventa** en **Por transferir**, IndexStore tiene como máximo **10 días corridos** para devolverle el dinero al cliente. Código: `lib/postventa-transferencias.js`.

## Avisos (Usuarios > Notificaciones > categoría Postventa)

| Notificación | Cuándo sale | Qué dice |
|---|---|---|
| `postventa-por-transferir-aviso` | Al instante, cuando un ticket pasa a Por transferir (cambio hecho en el ERP o copiado desde Zoho en las últimas 36 h) | Cliente, pedido, motivo, fecha en que pasó y **fecha límite** de pago |
| `postventa-por-transferir-recordatorio` | Cada día (cron `?recurso=postventa-por-transferir`, 12:20 UTC) **desde el día 7** y hasta que el ticket cambie de estado; solo si hay | Tabla de "Por vencer" (día 7 a 10) y "Vencidas" (más de 10 días), con los días que quedan o llevan vencidas |

Ambas parten con el correo fijo del administrador (`correosFijos` en `lib/notificaciones.js`); el resto de destinatarios se agrega en el panel. Sin montos.

## De dónde sale el día en que pasó a Por transferir

- Cambios hechos en el ERP: el evento de cambio de estado del ticket.
- Tickets copiados de Zoho: el **historial de Zoho** (cambio de estado a "Por Transferir"), que se guarda como evento "Zoho Desk (historial)" con su fecha real. Si Zoho no lo informa, se usa la fecha del último movimiento del ticket.
- Para corregir las fechas de los tickets que ya estaban copiados: acción `fechas_por_transferir` (POST a `?recurso=tickets-migracion`, solo administradores).

## Postventa de Zoho en el ERP

El departamento **Post-Venta IndexStore** se importó el 14-dic-2026 desde el 1-oct-2026 (Tickets > Migración desde Zoho Desk). Mientras Zoho siga recibiendo tickets (por ejemplo los creados por teléfono), hay que mantener encendida la **operación en paralelo** para que lleguen al ERP.
El ticket del ERP recibe su propio número; el de Zoho queda como "Zoho #N" y se puede buscar por cualquiera de los dos.

## Respuestas de clientes que Zoho deja en Soporte TI

Soporte TI es solo para lo que un cliente escribe a soporteti@. Cuando un cliente responde un correo del ERP (orden de servicio, postventa, lead), Zoho también lo recibe y lo deja como ticket de Soporte TI con el N° citado en el asunto (`Re: Orden de Servicio N°3180 [#26800]`). Al copiar desde Zoho, esas respuestas se suman como "Correo recibido" al ticket citado (con el aviso de "el cliente respondió") y se anotan en `tk_zoho_fusionados` para no copiarlas de nuevo. Los ya copiados se reparan con la acción `respuestas_soporte_ti` (POST a `?recurso=tickets-migracion`, `simular: true` para solo ver).
