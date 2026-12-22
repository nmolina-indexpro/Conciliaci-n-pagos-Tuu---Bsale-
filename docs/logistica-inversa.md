# Logística inversa (devoluciones de postventa)

Fase 1 (22-dic-2026): orden interno, sin cambios para el cliente. Código: `lib/postventa-logistica.js`.

- **Ficha del ticket de postventa, panel «Devolución»:** etapa (Solicitada → Aprobada → En camino → Recibida → En revisión → Resuelta), SKU, revisión en tienda (sello, estado, embalaje, notas; queda quién y cuándo), causa y solución. Los estados del ticket no cambian.
- **Causa obligatoria al cerrar** (estado Cerrado; «Abandonado» no la pide). Las causas son las categorías de «Resumen Resolución» de Zoho, así un ticket copiado de Zoho con ese texto ya cuenta como clasificado.
- **Informe:** Tickets > Métricas, con la tiquetera «Todas» o «Postventa»: por causa, por tipo de producto y por SKU (`?recurso=tickets-postventa&informe=1&desde=&hasta=`).
- El SKU se completa solo cuando el pedido de Shopify tiene un único producto.

## Fase 2: página «Mi devolución»

`public/mi-devolucion.html` (pública) y `lib/devolucion-publica.js` (`?recurso=devolucion-publico`). Cuatro pasos: identificar la compra, motivo, opción y envío con fotos. Crea un ticket de postventa en etapa «Solicitada»; nada se aprueba solo. Los datos del pedido solo se muestran si el correo o teléfono coincide con Shopify. Quienes no terminan salen en Tickets > Métricas > «Solicitudes sin terminar».

Pendiente de fase 2: quién paga el envío de vuelta, avisos al cliente por etapa y el enlace desde indexstore.cl. Después: fase 3 (guías de retorno; falta confirmar qué permite Sendu o el courier) y fase 4 (compatibilidad antes de comprar).
