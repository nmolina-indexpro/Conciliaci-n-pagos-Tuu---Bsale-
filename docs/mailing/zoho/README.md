# Datos extraídos de Zoho Campaigns (1-dic-2026)

- `zoho-campanas-metricas.json`: las 770 campañas enviadas desde 2019 (organización INDEXSTORE, todos los usuarios), tal como las muestra el informe «Campañas enviadas».
  Campos: `nombre`, `entregado`, `apertura` y `clic` (porcentajes del informe; `clic` es «Seleccionado»), `fecha` (AAAA-MM-DD), `hora` (Chile) y `usuario` (quien la envió).
  Son 267 desde diciembre de 2024, todas de `lcelis`. No contiene correos ni datos de personas.
- El resumen interpretado (series, rendimiento por año, audiencia «Activos 90 días», estructura y tono de los correos) está en la pestaña «Referencia Zoho» del ERP y en `lib/mailing/zoho-referencia.js`.
- Los contactos exportados de Zoho **no** se guardan en este repositorio (datos personales): van en una carpeta aparte y se cargan con Mailing > Contactos y listas > Importar.
