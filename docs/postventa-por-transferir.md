# Postventa: estado "Por transferir" (devolución en 10 días)

Cuando un ejecutivo deja un ticket de **Postventa** en **Por transferir**, IndexStore tiene como máximo **10 días corridos** para devolverle el dinero al cliente. Código: `lib/postventa-transferencias.js`.

## Correo (Usuarios > Notificaciones > categoría Postventa)

Un solo correo, **semanal**: `postventa-por-transferir-recordatorio`, los **lunes** (cron `?recurso=postventa-por-transferir`, 12:20 UTC), solo si hay tickets en ese estado. No hay aviso al instante ni recordatorio diario (cambio del 28-dic-2026).

- Lista **todos** los tickets en Por transferir, separados en "Vencidas" y "En plazo", con cliente, pedido, **monto**, fecha límite y los días que quedan.
- Monto: nota de crédito; si no está, boleta o factura; si no, total del pedido (solo datos confirmados como del cliente del ticket). La boleta o el pedido son el total de la compra: si la devolución es parcial, registrar la nota de crédito en el ticket. Sin datos dice "Sin dato".
- Lleva montos a propósito (excepción a la regla de notificaciones sin montos). Parte con el correo fijo del administrador; el resto se agrega en el panel.

## De dónde sale el día en que pasó a Por transferir

- Cambios hechos en el ERP: el evento de cambio de estado del ticket.
- Tickets copiados de Zoho: el **historial de Zoho** (cambio de estado a "Por Transferir"), que se guarda como evento "Zoho Desk (historial)" con su fecha real. Si Zoho no lo informa, se usa la fecha del último movimiento del ticket.
- Para corregir las fechas de los tickets que ya estaban copiados: acción `fechas_por_transferir` (POST a `?recurso=tickets-migracion`, solo administradores).

## Postventa de Zoho en el ERP

El departamento **Post-Venta IndexStore** se importó el 14-dic-2026 desde el 1-oct-2026 (Tickets > Migración desde Zoho Desk). Mientras Zoho siga recibiendo tickets (por ejemplo los creados por teléfono), hay que mantener encendida la **operación en paralelo** para que lleguen al ERP.
El ticket del ERP recibe su propio número; el de Zoho queda como "Zoho #N" y se puede buscar por cualquiera de los dos.

## Respuestas de clientes que Zoho deja en Soporte TI

Soporte TI es solo para lo que un cliente escribe a soporteti@. Cuando un cliente responde un correo del ERP (orden de servicio, postventa, lead), Zoho también lo recibe y lo deja como ticket de Soporte TI con el N° citado en el asunto (`Re: Orden de Servicio N°3180 [#26800]`). Al copiar desde Zoho, esas respuestas se suman como "Correo recibido" al ticket citado (con el aviso de "el cliente respondió") y se anotan en `tk_zoho_fusionados` para no copiarlas de nuevo. Los ya copiados se reparan con la acción `respuestas_soporte_ti` (POST a `?recurso=tickets-migracion`, `simular: true` para solo ver).
