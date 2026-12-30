// /lib/db.js
// Import dinámico de @vercel/postgres (evita que la función se caiga con un
// error crudo si POSTGRES_URL todavía no está configurada — mismo patrón que
// ya usamos para BCI).

import { CORRECCIONES_CORREO } from './correos-corregidos.js';
import { unaVez } from './una-vez.js';

export async function getSql() {
  if (!process.env.POSTGRES_URL) {
    throw new Error('POSTGRES_URL no está configurada en el servidor (falta conectar la base de datos en Vercel)');
  }
  const { sql } = await import('@vercel/postgres');
  return sql;
}

// Rate limiting del login (fuerza bruta / credential stuffing) -> se
// necesita una tabla porque las funciones de Vercel son sin estado entre
// invocaciones (nada de contadores en memoria sirve). Bloqueo corto y
// acotado (ver api/auth-login.js) a propósito, no permanente -> un
// bloqueo "para siempre" por intentos fallidos se puede usar como
// denegación de servicio contra la cuenta real de otra persona.
export async function asegurarTablaIntentosLogin(sql) { return unaVez('asegurarTablaIntentosLogin', () => _asegurarTablaIntentosLogin(sql)); }
async function _asegurarTablaIntentosLogin(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS intentos_login (
      email TEXT PRIMARY KEY,
      intentos INTEGER NOT NULL DEFAULT 0,
      ultimo_intento TIMESTAMPTZ,
      bloqueado_hasta TIMESTAMPTZ
    );
  `;
}

export async function asegurarTablaUsuarios(sql) { return unaVez('asegurarTablaUsuarios', () => _asegurarTablaUsuarios(sql)); }
async function _asegurarTablaUsuarios(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS usuarios (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      nombre TEXT,
      rol TEXT NOT NULL DEFAULT 'usuario',
      activo BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Cuentas temporales (ej. un admin de acceso puntual por unas horas).
  // Dos columnas separadas a propósito:
  //   - expira_minutos: la duración pendiente que se definió al crear la
  //     cuenta (ej. 180 = 3 horas), pero que TODAVÍA no empezó a correr.
  //   - expira_en: la fecha límite real. Queda NULL hasta el primer login
  //     exitoso — ahí (api/auth-login.js) se calcula como
  //     now() + expira_minutos y se guarda. A partir de ese momento la
  //     cuenta (y cualquier sesión abierta con ella) deja de funcionar
  //     exactamente en esa fecha, sin depender de que nadie cierre sesión
  //     a mano (ver firmarSesion en lib/auth-node.js).
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS expira_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS expira_minutos INTEGER;`;
  // Última vez que este usuario inició sesión con éxito (api/auth-login.js
  // la actualiza en cada login) -> se muestra en el mantenedor de usuarios.
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS ultimo_login TIMESTAMPTZ;`;
  // Perfil de acceso a páginas (ver asegurarTablaPerfiles) -> NULL significa
  // "sin restricción" (comportamiento de siempre, todas las páginas), para
  // no romper cuentas existentes. Se usa ON DELETE SET NULL para que borrar
  // un perfil no borre usuarios, solo les quite la restricción.
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS perfil_id INTEGER REFERENCES perfiles(id) ON DELETE SET NULL;`;
  // Recuperación de contraseña por correo (ver api/negocio.js ->
  // manejarAuthRecuperarPassword / manejarAuthResetearPassword). Se guarda
  // el HASH del token (sha256), no el token crudo -- el mismo criterio que
  // password_hash: si la base se filtra, no queda un token usable directo.
  // reset_token_expira: vence a los 30 min, después de eso el link ya no
  // sirve. reset_token_creado_en: separado de la expiración para poder
  // limitar reenvíos en ráfaga (no generar/mandar uno nuevo si ya se pidió
  // hace menos de unos minutos) sin depender de si el anterior ya venció.
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS reset_token_hash TEXT;`;
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS reset_token_expira TIMESTAMPTZ;`;
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS reset_token_creado_en TIMESTAMPTZ;`;
  // Sesiones iniciadas antes de este momento dejan de valer (se marca al cambiar o restablecer la contraseña).
  await sql`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS sesiones_desde TIMESTAMPTZ;`;
}

// Perfiles de acceso: un nombre + la lista de páginas (archivos .html) que
// puede ver un usuario con ese perfil asignado. Se guarda como JSONB (array
// de strings, ej. ["home.html","compras.html"]) en vez de una tabla aparte
// de relación -> son pocas páginas y nunca se consultan por separado, así
// que no vale la pena la complejidad de una tabla intermedia.
//
// Se hace cumplir en dos lugares:
//  - middleware.ts (Edge): bloquea la navegación directa a una página que
//    no esté en la lista del perfil del usuario. Lee la lista desde el
//    propio token de sesión (ver api/auth-login.js), no consulta la base
//    en cada request.
//  - restriccion-usuario.js (cliente): oculta del menú los links a páginas
//    no permitidas, para no mostrar accesos que de todos modos van a
//    rebotar.
//
// OJO: se llama ANTES que asegurarTablaUsuarios en cualquier lugar donde se
// use perfil_id, porque esa columna tiene una FK hacia esta tabla.
export async function asegurarTablaPerfiles(sql) { return unaVez('asegurarTablaPerfiles', () => _asegurarTablaPerfiles(sql)); }
async function _asegurarTablaPerfiles(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS perfiles (
      id SERIAL PRIMARY KEY,
      nombre TEXT UNIQUE NOT NULL,
      paginas JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Reportes de error que mandan los usuarios desde la página
// "Reportar un error". Cada uno tiene un estado editable (por un admin) para
// hacerle seguimiento a si ya se resolvió o no.
export async function asegurarTablaReportesError(sql) { return unaVez('asegurarTablaReportesError', () => _asegurarTablaReportesError(sql)); }
async function _asegurarTablaReportesError(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS reportes_error (
      id SERIAL PRIMARY KEY,
      usuario_email TEXT NOT NULL,
      usuario_nombre TEXT,
      descripcion TEXT NOT NULL,
      pagina TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      created_at TIMESTAMPTZ DEFAULT now(),
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // 'error' (reporte de falla) o 'objecion' (desacuerdo con un resultado
  // puntual, ej. una sugerencia de compra o un cálculo de quiebre). Cuando
  // es una objeción, sku_code y contexto guardan el producto y los números
  // exactos que se estaban mostrando en ese momento, para poder revisarlo
  // con el mismo dato que vio la persona.
  await sql`ALTER TABLE reportes_error ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'error';`;
  await sql`ALTER TABLE reportes_error ADD COLUMN IF NOT EXISTS sku_code TEXT;`;
  await sql`ALTER TABLE reportes_error ADD COLUMN IF NOT EXISTS contexto JSONB;`;
  // Captura de pantalla opcional adjunta por el usuario, guardada como data
  // URL (ya comprimida/redimensionada en el navegador antes de subirla, ver
  // reportar-error.html) -> se muestra en el modal de detalle y se incrusta
  // en el correo de aviso.
  await sql`ALTER TABLE reportes_error ADD COLUMN IF NOT EXISTS imagen TEXT;`;
}

// Productos marcados a mano como "críticos" (nunca deberían faltar), desde
// la página Alertas de Stock. Esto se combina con la sugerencia automática
// (SKU "Estrella" = top 20% más vendido, que ya calcula bsale-sku-report.js)
// -> un producto puede ser crítico por ser Estrella, por estar marcado a
// mano acá, o ambas cosas.
export async function asegurarTablaProductosCriticos(sql) { return unaVez('asegurarTablaProductosCriticos', () => _asegurarTablaProductosCriticos(sql)); }
async function _asegurarTablaProductosCriticos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS productos_criticos (
      code TEXT PRIMARY KEY,
      nombre TEXT,
      agregado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Resultado cacheado de "Alertas Sitio web" (stock disponible no visible +
// diferencias de precio Bsale/Shopify) -> ese cálculo escanea el catálogo
// completo de Shopify más stock y precios de Bsale, pesado para recalcular
// en cada carga de la página (ver conversación con el usuario). Se guarda
// una sola fila (mismo patrón que saldo_bci) con el resultado completo en
// JSONB; la página lee esto en vez de recalcular, y el cron diario (ver
// manejarAlertasSitioWebNotificar en api/negocio.js) la mantiene al día
// automáticamente. Un botón "Actualizar ahora" en la página fuerza un
// recálculo puntual cuando hace falta ver el estado real de inmediato.
export async function asegurarTablaAlertasSitioWebCache(sql) { return unaVez('asegurarTablaAlertasSitioWebCache', () => _asegurarTablaAlertasSitioWebCache(sql)); }
async function _asegurarTablaAlertasSitioWebCache(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS alertas_sitio_web_cache (
      id INTEGER PRIMARY KEY DEFAULT 1,
      datos JSONB,
      calculado_en TIMESTAMPTZ
    );
  `;
  await sql`INSERT INTO alertas_sitio_web_cache (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Resultado cacheado del escaneo de las 3 colecciones de Shopify usadas
// para "descubrir" modelos de notebook (pantalla/batería/cargador, ver
// COLECCIONES_MODELOS_NOTEBOOK en api/negocio.js) -- paginar ~5.000
// productos entre las 3 colecciones en cada carga de la página era lento.
// Mismo patrón que alertas_sitio_web_cache: una fila con el resultado
// crudo en JSONB: la página agrupa/extrae marca+modelo del lado del
// cliente sobre estos datos ya cacheados (rápido, es solo JS en memoria),
// y el cron diario + el botón "Actualizar ahora" son los que de verdad
// vuelven a golpear Shopify.
export async function asegurarTablaModelosNotebookCache(sql) { return unaVez('asegurarTablaModelosNotebookCache', () => _asegurarTablaModelosNotebookCache(sql)); }
async function _asegurarTablaModelosNotebookCache(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS modelos_notebook_cache (
      id INTEGER PRIMARY KEY DEFAULT 1,
      datos JSONB,
      calculado_en TIMESTAMPTZ
    );
  `;
  await sql`INSERT INTO modelos_notebook_cache (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Identificación de modelos para pantallas (Servicio Técnico): por cada
// marca+modelo de notebook, el nivel de complejidad (1 a 4) para cambiarle
// la pantalla -- pedido del usuario para que los técnicos no tengan que
// re-diagnosticar el mismo modelo cada vez que se repite, y puedan cargarlo
// escribiendo a mano o sacándole una foto al equipo desde el celular (ver
// manejarIdentificacionModeloFoto en api/negocio.js: la IA -- Gemini, Claude
// de respaldo -- solo lee marca+modelo de la foto, el nivel de complejidad
// siempre lo decide el técnico a mano). UNIQUE (marca, modelo) exacto (sin
// normalizar mayúsculas/minúsculas) -- mismo criterio que
// notebook_compatibilidad más arriba: cada fila nueva con la misma marca y
// modelo hace ON CONFLICT ... DO UPDATE en vez de duplicar.
export async function asegurarTablaIdentificacionModelosPantalla(sql) { return unaVez('asegurarTablaIdentificacionModelosPantalla', () => _asegurarTablaIdentificacionModelosPantalla(sql)); }
async function _asegurarTablaIdentificacionModelosPantalla(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS identificacion_modelos_pantalla (
      id SERIAL PRIMARY KEY,
      marca TEXT NOT NULL,
      modelo TEXT NOT NULL,
      complejidad SMALLINT NOT NULL CHECK (complejidad BETWEEN 1 AND 4),
      notas TEXT,
      imagen_base64 TEXT,
      creado_por TEXT,
      actualizado_por TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (marca, modelo)
    );
  `;
  // Producto nuestro (SKU + nombre) que el técnico define como compatible con este modelo.
  await sql`ALTER TABLE identificacion_modelos_pantalla ADD COLUMN IF NOT EXISTS sku_compatible TEXT;`;
  await sql`ALTER TABLE identificacion_modelos_pantalla ADD COLUMN IF NOT EXISTS producto_compatible TEXT;`;
}

// Registro de productos nuevos para evaluar sumar al catálogo (cargadores,
// baterías, pantallas u otros) -- reemplaza una planilla de Google Sheets
// que el equipo llevaba a mano (fecha + artículo + modelo + cantidad, con
// un gráfico de torta de qué modelo se repite más). Se separa en dos
// tablas a propósito:
//  - productos_nuevos_registro: el log crudo, UN registro por cada vez que
//    un técnico se topa con un modelo que falta -- se espera que se repita
//    (eso es justo lo que se quiere medir), así que nunca se pisa ni se
//    junta con uno anterior.
//  - productos_nuevos_estado: la decisión de seguimiento (pendiente /
//    evaluando / integrado / descartado), que es UNA por marca+modelo, no
//    una por cada fila del registro -- vive aparte y se cruza por
//    marca_norm/modelo_norm (ver manejarProductosNuevosResumen en
//    api/negocio.js).
// marca_norm/modelo_norm (MAYÚSCULA + TRIM) son la clave real de
// agrupación -- la planilla original mezclaba "BATERIA ASUS" / "bateria
// asus" / "Bateria Asus" como si fueran cosas distintas.
export async function asegurarTablaProductosNuevos(sql) { return unaVez('asegurarTablaProductosNuevos', () => _asegurarTablaProductosNuevos(sql)); }
async function _asegurarTablaProductosNuevos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS productos_nuevos_registro (
      id SERIAL PRIMARY KEY,
      fecha DATE NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('cargador','bateria','pantalla','otro')),
      marca TEXT NOT NULL,
      modelo TEXT NOT NULL,
      cantidad INTEGER NOT NULL DEFAULT 1 CHECK (cantidad > 0),
      notas TEXT,
      creado_por TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS productos_nuevos_estado (
      id SERIAL PRIMARY KEY,
      tipo TEXT NOT NULL,
      marca_norm TEXT NOT NULL,
      modelo_norm TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','evaluando','integrado','descartado')),
      sku_integrado TEXT,
      notas_estado TEXT,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (tipo, marca_norm, modelo_norm)
    );
  `;
}

// Señalética TV (página "Señalética TV", dentro de Sitio Web): imágenes/gráficas que se muestran en bucle en la pantalla TCL del local
// (canal Roku propio, ver /api/negocio?recurso=senaletica-tv-publico). "orden" define la secuencia de reproducción; "segundos" es un
// override por imagen (si es NULL se usa el valor por defecto de senaletica_tv_config).
export async function asegurarTablaSenaleticaTv(sql) { return unaVez('asegurarTablaSenaleticaTv', () => _asegurarTablaSenaleticaTv(sql)); }
async function _asegurarTablaSenaleticaTv(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS senaletica_tv_items (
      id SERIAL PRIMARY KEY,
      titulo TEXT NOT NULL,
      url TEXT NOT NULL,
      antes_url TEXT,
      segundos INTEGER,
      orden INTEGER NOT NULL DEFAULT 0,
      activo BOOLEAN NOT NULL DEFAULT true,
      creado_por TEXT,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  // "antes_url": imagen opcional que convierte la lámina en una animación de cortina "antes/después" (ej: pantalla rota -> reparada).
  // Se agrega con ALTER porque la tabla ya existía antes de este campo (ver docs del repo sobre el patrón de migración).
  await sql`ALTER TABLE senaletica_tv_items ADD COLUMN IF NOT EXISTS antes_url TEXT;`;
  await sql`
    CREATE TABLE IF NOT EXISTS senaletica_tv_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      segundos_defecto INTEGER NOT NULL DEFAULT 8,
      CHECK (id = 1)
    );
  `;
  await sql`INSERT INTO senaletica_tv_config (id, segundos_defecto) VALUES (1, 8) ON CONFLICT (id) DO NOTHING;`;
}

// Envíos express (Sitio Web > Envíos express): pedidos de la tienda con envío el mismo día, pedidos a un courier (hoy Uber Direct) y seguidos desde el ERP.
// "estado": por_pedir, courier_pedido, en_camino, entregado, cancelado, fallido. La fila única de envios_express_config guarda cobertura, hora de corte y el punto de retiro.
export async function asegurarTablaEnviosExpress(sql) { return unaVez('asegurarTablaEnviosExpress', () => _asegurarTablaEnviosExpress(sql)); }
async function _asegurarTablaEnviosExpress(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS envios_express (
      id SERIAL PRIMARY KEY,
      origen TEXT NOT NULL DEFAULT 'manual',
      shopify_order_id TEXT UNIQUE,
      pedido_ref TEXT,
      cliente_nombre TEXT,
      telefono TEXT,
      email TEXT,
      direccion TEXT,
      comuna TEXT,
      region TEXT,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION,
      indicaciones TEXT,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      estado TEXT NOT NULL DEFAULT 'por_pedir',
      cotizacion_id TEXT,
      courier_ref TEXT,
      tracking_url TEXT,
      uber_estado TEXT,
      live_mode BOOLEAN,
      costo_courier INTEGER,
      moneda TEXT,
      precio_cobrado INTEGER,
      notas TEXT,
      pedido_courier_en TIMESTAMPTZ,
      pedido_courier_por TEXT,
      entregado_en TIMESTAMPTZ,
      creado_por TEXT,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS envios_express_estado_idx ON envios_express (estado, creado_en DESC);`;
  await sql`
    CREATE TABLE IF NOT EXISTS envios_express_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      activo BOOLEAN NOT NULL DEFAULT false,
      comunas JSONB NOT NULL DEFAULT '[]'::jsonb,
      hora_corte TEXT NOT NULL DEFAULT '15:00',
      pickup_nombre TEXT NOT NULL DEFAULT 'IndexStore',
      pickup_direccion TEXT,
      pickup_comuna TEXT,
      pickup_region TEXT NOT NULL DEFAULT 'Región Metropolitana',
      pickup_telefono TEXT,
      pickup_lat DOUBLE PRECISION,
      pickup_lng DOUBLE PRECISION,
      pickup_notas TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (id = 1)
    );
  `;
  // Franjas en que el Envío Express está disponible: [{ dia: 0-6 (0 = domingo), desde: 'HH:MM', hasta: 'HH:MM' }]. Vacío = sin restricción horaria (solo manda el interruptor "activo").
  await sql`ALTER TABLE envios_express_config ADD COLUMN IF NOT EXISTS franjas JSONB NOT NULL DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE envios_express_config ADD COLUMN IF NOT EXISTS tienda_estado TEXT;`; // lo último que se escribió en la función de Shopify (JSON), para no repetir
  await sql`ALTER TABLE envios_express_config ADD COLUMN IF NOT EXISTS tienda_sincronizada_en TIMESTAMPTZ;`;
  await sql`INSERT INTO envios_express_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Propuestas de compatibilidad (página "Modelos compatibles"): un vendedor encuentra que un modelo de notebook SÍ es compatible con un producto que vendemos
// y lo propone (modelo + SKU/link). Un administrador la aprueba y recién ahí entra a notebook_compatibilidad (la base que usan el buscador y la
// categorización). Es distinto de Productos Nuevos (modelos que NO trabajamos, que se analizan mes a mes para decidir si entran al catálogo).
// Una fila por tipo + modelo + SKU; si otro vendedor propone lo mismo, solo suma una repetición.
export async function asegurarTablaCompatPropuestas(sql) { return unaVez('asegurarTablaCompatPropuestas', () => _asegurarTablaCompatPropuestas(sql)); }
async function _asegurarTablaCompatPropuestas(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS compat_propuestas (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      tipo TEXT NOT NULL CHECK (tipo IN ('bateria','pantalla','cargador')),
      marca TEXT NOT NULL,
      modelo TEXT NOT NULL,
      marca_norm TEXT NOT NULL,
      modelo_norm TEXT NOT NULL,
      sku TEXT NOT NULL,
      link TEXT,
      titulo TEXT,
      nota TEXT,
      creado_por TEXT,
      veces INTEGER NOT NULL DEFAULT 1,
      ultimo_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aprobada','rechazada')),
      revisado_por TEXT,
      revisado_en TIMESTAMPTZ,
      UNIQUE (tipo, marca_norm, modelo_norm, sku)
    );
  `;
}

// Índice de los productos de Shopify que tienen el metacampo "Descripción - modelos_compatibles" (lista de modelos de notebook a los que sirve cada batería,
// pantalla o cargador). Se arma por tandas desde la Admin API (hay miles de productos y no cabe en una sola llamada): items = el último índice completo,
// items_nuevos/cursor = el que se está armando. Lo usa "Buscar en Shopify" de Compatibilidad y el análisis de WhatsApp (ver lib/modelos-metacampo.js).
export async function asegurarTablaIndiceModelosMeta(sql) { return unaVez('asegurarTablaIndiceModelosMeta', () => _asegurarTablaIndiceModelosMeta(sql)); }
async function _asegurarTablaIndiceModelosMeta(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS shopify_modelos_meta_indice (
      id INTEGER PRIMARY KEY,
      definicion JSONB,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      actualizado_en TIMESTAMPTZ,
      items_nuevos JSONB NOT NULL DEFAULT '[]'::jsonb,
      cursor_pagina TEXT,
      paginas INTEGER NOT NULL DEFAULT 0,
      total_productos INTEGER,
      iniciado_en TIMESTAMPTZ,
      error TEXT,
      error_en TIMESTAMPTZ
    );
  `;
}

// Compatibilidad manual notebook -> repuestos (Sitio Web): por cada
// marca+modelo de notebook, el SKU de la batería/pantalla/cargador que le
// corresponde -- carga a mano por un admin (Bsale/Shopify no tienen esta
// relación modelada en ningún lado), para poder responder rápido "¿esta
// pieza sirve para mi notebook X?" sin adivinar por texto.
export async function asegurarTablaCompatibilidadNotebook(sql) { return unaVez('asegurarTablaCompatibilidadNotebook', () => _asegurarTablaCompatibilidadNotebook(sql)); }
async function _asegurarTablaCompatibilidadNotebook(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS notebook_compatibilidad (
      id SERIAL PRIMARY KEY,
      marca TEXT NOT NULL,
      modelo TEXT NOT NULL,
      sku_bateria TEXT,
      sku_pantalla TEXT,
      sku_cargador TEXT,
      actualizado_por TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (marca, modelo)
    );
  `;
}

// Facturas de compra a proveedores, ingresadas a mano desde Flujo de Caja
// -> complementa el "Facturas por pagar" automático (que solo lee
// recepciones de Bsale) con las que se pagan por cheque o transferencia y
// se quieren seguir aparte. Si la forma de pago es "cheque", numero_cheque
// y fecha_cobro_cheque quedan disponibles; si es "transferencia", quedan
// NULL.
export async function asegurarTablaFacturasCompra(sql) { return unaVez('asegurarTablaFacturasCompra', () => _asegurarTablaFacturasCompra(sql)); }
async function _asegurarTablaFacturasCompra(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS facturas_compra (
      id SERIAL PRIMARY KEY,
      proveedor TEXT NOT NULL,
      numero_factura TEXT,
      monto NUMERIC NOT NULL,
      fecha_compra DATE NOT NULL,
      fecha_vencimiento DATE,
      forma_pago TEXT NOT NULL DEFAULT 'transferencia',
      numero_cheque TEXT,
      fecha_cobro_cheque DATE,
      agregado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Clientes de Bsale con puntos del club de fidelización, y el progreso de la
// sincronización que los trae. Bsale limita su API a ~8 solicitudes/segundo
// (ver changelog oficial) y clients.json no tiene filtro por puntos, así que
// con decenas de miles de clientes (ej. 47.295 habilitados) traerlos TODOS
// no cabe en una sola invocación de función (tope de 60s en plan Hobby de
// Vercel) -> se sincroniza en tandas resumibles (ver
// manejarSyncClientesPuntos en api/negocio.js), guardando en Postgres el
// offset donde quedó cada tanda para retomar justo ahí en la siguiente.
export async function asegurarTablaBsalePuntos(sql) { return unaVez('asegurarTablaBsalePuntos', () => _asegurarTablaBsalePuntos(sql)); }
async function _asegurarTablaBsalePuntos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_clientes_puntos (
      id INTEGER PRIMARY KEY,
      nombre TEXT,
      rut TEXT,
      telefono TEXT,
      empresa TEXT,
      ciudad TEXT,
      puntos INTEGER NOT NULL DEFAULT 0,
      acumula_puntos BOOLEAN NOT NULL DEFAULT false,
      puntos_actualizado DATE,
      sincronizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Agregada después de la tabla original -> clientes ya sincronizados
  // quedan con email NULL hasta que corra la sincronización de nuevo.
  await sql`ALTER TABLE bsale_clientes_puntos ADD COLUMN IF NOT EXISTS email TEXT;`;
  // Giro (activity) y comuna (municipality) que el cliente tiene en Bsale: sirven para no ofrecerle IndexScale a empresas de informática y para ubicar a los de Santiago / Región Metropolitana.
  // Quedan vacíos hasta la próxima sincronización de clientes.
  await sql`ALTER TABLE bsale_clientes_puntos ADD COLUMN IF NOT EXISTS giro TEXT;`;
  await sql`ALTER TABLE bsale_clientes_puntos ADD COLUMN IF NOT EXISTS comuna TEXT;`;
  for (const [malo, bueno] of Object.entries(CORRECCIONES_CORREO)) {
    await sql`UPDATE bsale_clientes_puntos SET email = ${bueno} WHERE lower(email) = ${malo};`;
  }
  // Vinculación automática con Clientes WhatsApp (por teléfono, con sus
  // límites -- ver comentario en api/negocio.js junto a
  // vincularClienteBsalePorTelefono): columna calculada con solo los
  // últimos 9 dígitos del teléfono (el largo de un celular chileno sin
  // código de país), para poder cruzar contra el wa_id de WhatsApp sin
  // depender de que ambos lados usen el mismo formato (+56, espacios,
  // guiones, con o sin código de país). Columna GENERATED -> Postgres la
  // recalcula solo, con índice para que el cruce sea rápido incluso con
  // decenas de miles de clientes.
  await sql`ALTER TABLE bsale_clientes_puntos ADD COLUMN IF NOT EXISTS telefono_normalizado TEXT GENERATED ALWAYS AS (right(regexp_replace(coalesce(telefono, ''), '[^0-9]', '', 'g'), 9)) STORED;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_bsale_clientes_puntos_telefono_normalizado ON bsale_clientes_puntos (telefono_normalizado) WHERE telefono_normalizado <> '';`;
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_puntos_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      offset_actual INTEGER NOT NULL DEFAULT 0,
      total_clientes INTEGER,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO bsale_puntos_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Cotizaciones de Bsale (documentos tipo "Cotización") por cliente, para
// hacerles seguimiento comercial -> mismo patrón resumible que los puntos
// (ver asegurarTablaBsalePuntos): Fase 1 trae los documentos de cotización
// del período, Fase 2 completa "cliente_ha_comprado" consultando el
// historial de cada cliente (ver manejarSyncCotizaciones en
// api/negocio.js). El campo "estado" es el único que edita una persona
// (no Bsale) -> la sincronización nunca lo pisa.
export async function asegurarTablaCotizaciones(sql) { return unaVez('asegurarTablaCotizaciones', () => _asegurarTablaCotizaciones(sql)); }
async function _asegurarTablaCotizaciones(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_cotizaciones (
      id INTEGER PRIMARY KEY,
      numero TEXT,
      cliente_id INTEGER,
      cliente_nombre TEXT,
      monto NUMERIC NOT NULL DEFAULT 0,
      fecha DATE,
      cliente_ha_comprado BOOLEAN,
      estado TEXT NOT NULL DEFAULT 'sin_contactar',
      actualizado_por TEXT,
      sincronizado_en TIMESTAMPTZ DEFAULT now(),
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Agregadas después de la tabla original: link para ver la cotización en
  // Bsale, y el documento (boleta/factura) al que quedó vinculada cuando se
  // factura -> ahí el "estado" pasa a 'facturada' automáticamente (ver
  // Fase 3 de manejarSyncCotizaciones). documento_asociado_id NULL significa
  // "todavía no se ha revisado o no está vinculada", no lo mismo que "false".
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS url_cotizacion TEXT;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS documento_asociado_id INTEGER;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS documento_asociado_tipo TEXT;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS documento_asociado_numero TEXT;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS documento_asociado_url TEXT;`;
  // Fecha de emisión de la factura/boleta asociada -- para poder calcular
  // "cuánto tardó de cotización a factura" (ver manejarSyncCotizaciones,
  // Fase 2, y la tabla de Vendedores en oportunidades-comerciales.html).
  // Las cotizaciones vinculadas ANTES de este cambio quedan sin esta
  // fecha hasta que se vuelvan a tocar (no afecta su vínculo, solo este
  // cálculo puntual).
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS documento_asociado_fecha DATE;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS cliente_telefono TEXT;`;
  // Vendedor (usuario de Bsale) que emitió la cotización -> para el
  // resumen de desempeño por vendedor en la página.
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS vendedor_id INTEGER;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS vendedor_nombre TEXT;`;
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_cotizaciones_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      offset_actual INTEGER NOT NULL DEFAULT 0,
      total_documentos INTEGER,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Cursor de la Fase 2 (por cliente_id, ver manejarSyncCotizaciones): sin
  // esto, la query de clientes pendientes se re-consultaba completa en cada
  // llamada sin ORDER BY, y como Postgres devuelve el mismo orden mientras
  // los datos no cambian, los clientes que quedaban después del corte por
  // presupuesto nunca llegaban a procesarse (starvation) -- confirmado en
  // vivo el 2026-09-08: dos sincronizaciones seguidas procesaron los mismos
  // 54 clientes y encontraron 0 vínculos nuevos ambas veces.
  await sql`ALTER TABLE bsale_cotizaciones_sync_estado ADD COLUMN IF NOT EXISTS cliente_cursor INTEGER NOT NULL DEFAULT 0;`;
  await sql`INSERT INTO bsale_cotizaciones_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
  // Correo del cliente (viene de client.email en Bsale, igual que
  // cliente_telefono ya viene de client.phone) -- es la clave para cruzar
  // la cotización contra la correspondencia real de correo (ver
  // asegurarTablaCotizacionesCorreos más abajo).
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS cliente_email TEXT;`;
  // Correos mal escritos en la ficha del cliente de Bsale (ej. vnta@ en vez de venta@): se reparan acá y, al sincronizar, se
  // corrigen antes de guardar (ver lib/correos-corregidos.js). Idempotente: sin filas malas no cambia nada.
  for (const [malo, bueno] of Object.entries(CORRECCIONES_CORREO)) {
    await sql`UPDATE bsale_cotizaciones SET cliente_email = ${bueno} WHERE lower(cliente_email) = ${malo};`;
  }

  // ---- Rediseño "Cotizaciones y ventas" ----
  // Responsable de GESTIÓN/seguimiento, editable a mano -- distinto de
  // vendedor_id (que viene fijo de Bsale, quien emitió la cotización). Por
  // defecto se sigue mostrando el vendedor de Bsale en la UI mientras esta
  // columna esté vacía (mismo patrón "override editable sobre un valor
  // sincronizado" que responsable_id/vendedor_detectado en WhatsApp).
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS responsable_gestion_id INTEGER REFERENCES usuarios(id);`;
  // Próxima acción: texto libre + fecha, para la ficha lateral y la alerta
  // "seguimiento vencido" (derivada de esta fecha, no del estado). Antes no
  // existía ningún campo de seguimiento programado -- se infería todo de
  // actualizado_en, que solo dice CUÁNDO se tocó el estado, no QUÉ falta
  // hacer después.
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS proxima_accion_texto TEXT;`;
  await sql`ALTER TABLE bsale_cotizaciones ADD COLUMN IF NOT EXISTS proxima_accion_fecha TIMESTAMPTZ;`;
  // Clientes cuyos atributos de contacto de Bsale (correo/teléfono adicionales) ya se consultaron -- evita repetir la
  // consulta a Bsale en cada carga o corrida cuando el cliente simplemente no tiene esos datos.
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_clientes_contacto_revisado (
      cliente_id INTEGER PRIMARY KEY,
      revisado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      encontro_email BOOLEAN NOT NULL DEFAULT false,
      encontro_telefono BOOLEAN NOT NULL DEFAULT false
    );
  `;
}

// Registro de contactos reales (rediseño "Cotizaciones y ventas"): un
// evento por cada vez que alguien marca "Registrar contacto" (llamada,
// WhatsApp, correo manual, otro) -- a propósito NO es lo mismo que cambiar
// el "estado" de la cotización (pedido explícito del usuario: "cambiar el
// estado no equivale a registrar contacto"). Append-only, mismo patrón que
// bsale_cotizaciones_historial_estado. El "último contacto" real que se
// muestra en la ficha es el más reciente entre esta tabla Y los correos
// salientes ya detectados en cotizaciones_correos (ver
// manejarCotizacionesClientes) -- ambas son evidencia real verificable,
// nunca se infiere de la fecha de creación.
export async function asegurarTablaCotizacionesContactos(sql) { return unaVez('asegurarTablaCotizacionesContactos', () => _asegurarTablaCotizacionesContactos(sql)); }
async function _asegurarTablaCotizacionesContactos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_cotizaciones_contactos (
      id SERIAL PRIMARY KEY,
      cotizacion_id INTEGER NOT NULL REFERENCES bsale_cotizaciones(id) ON DELETE CASCADE,
      canal TEXT NOT NULL,
      fecha TIMESTAMPTZ NOT NULL DEFAULT now(),
      registrado_por TEXT,
      nota TEXT
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotizaciones_contactos_cotizacion ON bsale_cotizaciones_contactos (cotizacion_id);`;
}

// Registro de llamadas de la central telefónica Fono IP (no tiene API: el
// registro se exporta desde su panel y se importa a mano en la página
// "Llamadas"). Una fila por llamada. "anexo" es la extensión interna del
// vendedor y "numero" el teléfono de la otra persona (el cliente), sin
// importar la dirección. numero_normalizado = últimos 9 dígitos, la misma
// clave con que se cruza contra Bsale/WhatsApp (ver telefono_normalizado en
// bsale_clientes_puntos). El UNIQUE permite re-importar el mismo archivo (o
// uno que se traslape) sin duplicar llamadas.
export async function asegurarTablaLlamadasFonoip(sql) { return unaVez('asegurarTablaLlamadasFonoip', () => _asegurarTablaLlamadasFonoip(sql)); }
async function _asegurarTablaLlamadasFonoip(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS llamadas_fonoip (
      id SERIAL PRIMARY KEY,
      fecha TIMESTAMPTZ NOT NULL,
      anexo TEXT NOT NULL,
      numero TEXT NOT NULL,
      numero_normalizado TEXT GENERATED ALWAYS AS (right(numero, 9)) STORED,
      duracion_seg INTEGER NOT NULL DEFAULT 0,
      direccion TEXT NOT NULL,
      grabacion TEXT,
      importado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      importado_por TEXT,
      UNIQUE (fecha, anexo, numero, direccion)
    );
  `;
  // Para qué fue la llamada (lo marca el equipo en la página).
  await sql`ALTER TABLE llamadas_fonoip ADD COLUMN IF NOT EXISTS motivo TEXT;`;
  // Lo que propone Gemini al escuchar la grabación (lib/llamadas-ia.js), aparte de lo que marca la persona.
  await sql`ALTER TABLE llamadas_fonoip ADD COLUMN IF NOT EXISTS motivo_ia TEXT;`;
  await sql`ALTER TABLE llamadas_fonoip ADD COLUMN IF NOT EXISTS resumen_ia TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_llamadas_fonoip_fecha ON llamadas_fonoip (fecha);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_llamadas_fonoip_numero ON llamadas_fonoip (numero_normalizado);`;
  // Anexo -> persona del equipo (editable desde la página).
  await sql`
    CREATE TABLE IF NOT EXISTS llamadas_fonoip_anexos (
      anexo TEXT PRIMARY KEY,
      usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
}

// Soporte > IndexPro: eventos de backup de los NAS QNAP de los clientes (Hybrid Backup Sync). Fase 1: salen de los correos
// de Notification Center del NAS (fuente 'gmail'); fase 2: los empuja un agente instalado en el NAS (fuente 'agente').
// evento_id es único por cliente (id del correo, o el que genere el agente) para poder reimportar sin duplicar.
export async function asegurarTablaNasBackup(sql) { return unaVez('asegurarTablaNasBackup', () => _asegurarTablaNasBackup(sql)); }
async function _asegurarTablaNasBackup(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS nas_backup_eventos (
      id SERIAL PRIMARY KEY,
      cliente TEXT NOT NULL,
      nas TEXT,
      evento_id TEXT NOT NULL,
      fecha TIMESTAMPTZ NOT NULL,
      job TEXT,
      tipo TEXT NOT NULL,
      severidad TEXT,
      categoria TEXT,
      mensaje TEXT,
      carpetas INTEGER,
      archivos_total BIGINT,
      sin_cambios BIGINT,
      omitidos BIGINT,
      respaldados BIGINT,
      tamano_gb NUMERIC,
      velocidad TEXT,
      fuente TEXT NOT NULL DEFAULT 'gmail',
      importado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (cliente, evento_id)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_nas_backup_cliente_fecha ON nas_backup_eventos (cliente, fecha);`;
  // Historial de trabajos de HBS 3 (panel del NAS): número de ejecución y GB transferidos en esa corrida (distinto de tamano_gb, que es el total respaldado).
  await sql`ALTER TABLE nas_backup_eventos ADD COLUMN IF NOT EXISTS ejecucion INTEGER;`;
  await sql`ALTER TABLE nas_backup_eventos ADD COLUMN IF NOT EXISTS transferido_gb NUMERIC;`;
  // Alertas de salud y seguridad del NAS (hardware, discos, firmware, firewall...): todo aviso que no es de un job de backup. Van aparte para que
  // un error de hardware no cuente como falla de backup.
  await sql`
    CREATE TABLE IF NOT EXISTS nas_alertas (
      id SERIAL PRIMARY KEY,
      cliente TEXT NOT NULL,
      nas TEXT,
      alerta_id TEXT NOT NULL,
      fecha TIMESTAMPTZ NOT NULL,
      app TEXT,
      categoria TEXT,
      severidad TEXT,
      mensaje TEXT,
      fuente TEXT NOT NULL DEFAULT 'correo',
      importado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (cliente, alerta_id)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_nas_alertas_cliente_fecha ON nas_alertas (cliente, fecha);`;
  // Correos del buzón que no son avisos del NAS (pruebas, mensajes de cPanel): se anotan para no volver a descargarlos (~8 s cada uno) en cada pasada.
  await sql`CREATE TABLE IF NOT EXISTS nas_correos_vistos (msg_id TEXT PRIMARY KEY, visto_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  // Informe semanal que se le envía al cliente (lib/nas-backup-correo.js): se genera el lunes, el equipo lo revisa y un admin lo aprueba para enviarlo.
  await sql`
    CREATE TABLE IF NOT EXISTS nas_informes (
      id SERIAL PRIMARY KEY,
      cliente TEXT NOT NULL,
      semana_inicio DATE NOT NULL,
      semana_fin DATE NOT NULL,
      asunto TEXT NOT NULL,
      html TEXT NOT NULL,
      veredicto TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      para TEXT,
      generado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      revision_enviada_en TIMESTAMPTZ,
      enviado_en TIMESTAMPTZ,
      enviado_por TEXT,
      UNIQUE (cliente, semana_inicio)
    );
  `;
}

// Búsquedas hechas en el Buscador con IA del home de indexstore.cl (las
// registra el Worker de Cloudflare en ?recurso=buscador-ia-registrar). Una
// fila por consulta. "consulta" ya llega sin teléfonos ni correos (el Worker
// y el ERP los tachan) y sin IP: no se guarda nada que identifique a la
// persona. "sin_resultado" = el catálogo no tenía nada que recomendar (demanda
// no cubierta o agotada). Se borra lo anterior a BUSCADOR_IA_RETENCION_DIAS.
export const BUSCADOR_IA_RETENCION_DIAS = 180;

export async function asegurarTablaBuscadorIa(sql) { return unaVez('asegurarTablaBuscadorIa', () => _asegurarTablaBuscadorIa(sql)); }
async function _asegurarTablaBuscadorIa(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS buscador_ia_consultas (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      consulta TEXT NOT NULL,
      consulta_norm TEXT NOT NULL,
      respuesta TEXT,
      productos JSONB NOT NULL DEFAULT '[]'::jsonb,
      n_productos INTEGER NOT NULL DEFAULT 0,
      sin_resultado BOOLEAN NOT NULL DEFAULT false,
      error TEXT,
      ms INTEGER,
      desde_cache BOOLEAN NOT NULL DEFAULT false
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_creado ON buscador_ia_consultas (creado_en);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_norm ON buscador_ia_consultas (consulta_norm);`;
  // sid = identificador que genera el Worker por búsqueda (une la búsqueda con
  // los clics posteriores); tipo = 'texto' o 'foto' (la foto NO se guarda).
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS sid TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'texto';`;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_sid ON buscador_ia_consultas (sid);`;
  // Origen de la búsqueda (¿persona o bot?). vid = huella irreversible del visitante que cambia cada día (la IP NO se guarda ni
  // llega al ERP); pais/asn/asn_org = país y proveedor de internet; ua_tipo/ua_resumen = tipo de navegador (el User-Agent se descarta).
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS vid TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS pais TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS asn INTEGER;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS asn_org TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS ua_tipo TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS ua_resumen TEXT;`;
  await sql`ALTER TABLE buscador_ia_consultas ADD COLUMN IF NOT EXISTS centro_datos BOOLEAN;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_vid ON buscador_ia_consultas (vid);`;
  // Clics del cliente sobre el resultado: tarjeta de producto, WhatsApp,
  // ejemplo o pregunta guiada. handle = producto tocado (solo en 'tarjeta').
  await sql`
    CREATE TABLE IF NOT EXISTS buscador_ia_eventos (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      sid TEXT NOT NULL,
      tipo TEXT NOT NULL,
      handle TEXT
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_eventos_sid ON buscador_ia_eventos (sid);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_buscador_ia_eventos_creado ON buscador_ia_eventos (creado_en);`;
}

// Cálculos del cotizador de envío de la ficha de producto (los registra el
// Worker de Cloudflare en ?recurso=buscador-ia-envio). Una fila por cálculo:
// qué comuna eligió el cliente y cuánto costaba la opción más barata. No se
// guarda la dirección ni el carrito; "vid" es la huella anónima del visitante
// (cambia cada día) y "ua_tipo"/"centro_datos" sirven para separar personas de
// bots, igual que en buscador_ia_consultas. Se borra con la misma retención
// (BUSCADOR_IA_RETENCION_DIAS).
export async function asegurarTablaEnvioConsultas(sql) { return unaVez('asegurarTablaEnvioConsultas', () => _asegurarTablaEnvioConsultas(sql)); }
async function _asegurarTablaEnvioConsultas(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS envio_consultas (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      region TEXT NOT NULL,
      comuna TEXT NOT NULL,
      variante BIGINT NOT NULL,
      cantidad INTEGER NOT NULL DEFAULT 1,
      desde INTEGER,
      n_opciones INTEGER NOT NULL DEFAULT 0,
      desde_cache BOOLEAN NOT NULL DEFAULT false,
      vid TEXT,
      pais TEXT,
      ua_tipo TEXT,
      centro_datos BOOLEAN
    );
  `;
  // Cómo se llegó al cálculo (ver MODOS_ENVIO en lib/buscador-ia.js). Los registros anteriores quedan en NULL.
  await sql`ALTER TABLE envio_consultas ADD COLUMN IF NOT EXISTS modo TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_envio_consultas_creado ON envio_consultas (creado_en);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_envio_consultas_comuna ON envio_consultas (region, comuna);`;
}

// Embudo del cotizador de envío: eventos "carro" (agregó al carro) y "compra" (terminó la compra) que manda el píxel de
// Shopify al Worker, con la misma huella diaria (vid) del cotizador. Solo se guardan si esa huella cotizó recién (ver
// manejarBuscadorIaEmbudo); "valor" es el total pagado en pesos y solo viene en "compra". Misma retención que envio_consultas.
export async function asegurarTablaEnvioEmbudo(sql) { return unaVez('asegurarTablaEnvioEmbudo', () => _asegurarTablaEnvioEmbudo(sql)); }
async function _asegurarTablaEnvioEmbudo(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS envio_embudo (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      vid TEXT NOT NULL,
      tipo TEXT NOT NULL,
      valor INTEGER
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_envio_embudo_vid ON envio_embudo (vid);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_envio_embudo_creado ON envio_embudo (creado_en);`;
}

// Descuentos por volumen (página "Descuentos web"): una fila de configuración (tramos, reserva, margen mínimo, costos a mano)
// y una bitácora de cada vez que el ERP cambió etiquetas de productos en Shopify.
export async function asegurarTablaDescuentosWeb(sql) { return unaVez('asegurarTablaDescuentosWeb', () => _asegurarTablaDescuentosWeb(sql)); }
async function _asegurarTablaDescuentosWeb(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS descuentos_web_config (
      id INTEGER PRIMARY KEY,
      config JSONB NOT NULL,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS descuentos_web_log (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      usuario TEXT,
      motivo TEXT,
      productos INTEGER NOT NULL DEFAULT 0,
      cambios INTEGER NOT NULL DEFAULT 0,
      errores INTEGER NOT NULL DEFAULT 0,
      detalle JSONB
    );
  `;
  // Lo que pasa en la ficha con el bloque de tramos: visto / clic en un tramo / agregó al carro, con la huella anónima del visitante.
  await sql`
    CREATE TABLE IF NOT EXISTS descuentos_web_eventos (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      tipo TEXT NOT NULL,
      tramo INTEGER,
      cantidad INTEGER,
      variante BIGINT,
      vid TEXT NOT NULL,
      pais TEXT,
      ua_tipo TEXT,
      centro_datos BOOLEAN
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_descuentos_web_eventos_creado ON descuentos_web_eventos (creado_en);`;
}

// Correspondencia real de correo con clientes de Cotizaciones -- pedido
// del usuario: las cotizaciones se mandan por correo (cada vendedor desde
// su propia casilla en indexstore.cl), y hasta ahora el seguimiento era
// solo manual, sin visibilidad de si el cliente había respondido. Un cron
// diario (ver manejarCotizacionesCorreosSync en api/negocio.js) revisa por
// IMAP las casillas de los vendedores y guarda acá cualquier correo
// cruzado con el email de un cliente conocido (cliente_email en
// bsale_cotizaciones) -- entrante (el cliente escribió) o saliente
// (le mandamos algo). No se guarda el cuerpo del correo, solo metadata
// (asunto/fecha/dirección) -- alcanza para el seguimiento, sin duplicar
// contenido sensible del cliente en esta base de datos.
export async function asegurarTablaCotizacionesCorreos(sql) { return unaVez('asegurarTablaCotizacionesCorreos', () => _asegurarTablaCotizacionesCorreos(sql)); }
async function _asegurarTablaCotizacionesCorreos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS cotizaciones_correos (
      id SERIAL PRIMARY KEY,
      casilla TEXT NOT NULL,
      message_id TEXT NOT NULL,
      direccion TEXT NOT NULL CHECK (direccion IN ('entrante','saliente')),
      cliente_email TEXT,
      asunto TEXT,
      fecha TIMESTAMPTZ,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (casilla, message_id)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotizaciones_correos_cliente_email ON cotizaciones_correos (cliente_email);`;
  // "CREATE TABLE IF NOT EXISTS" de arriba no toca una tabla que ya existía
  // de antes (creada con cliente_email NOT NULL, en el primer deploy de
  // esta función) -- hay que relajar la columna a mano en las que ya
  // estaban creadas. Error real visto en producción: un correo detectado
  // por número de cotización (ver manejarCotizacionesCorreosSync) sin
  // ninguna contraparte real determinable llegaba con cliente_email NULL y
  // el INSERT reventaba contra la restricción vieja.
  await sql`ALTER TABLE cotizaciones_correos ALTER COLUMN cliente_email DROP NOT NULL;`;
  // Caso real reportado: Bsale no siempre tiene guardado el email del
  // cliente en su ficha (cliente_email queda vacío), aunque la cotización
  // sí se mande de verdad a un correo real -- el asunto trae el número de
  // folio ("COTIZACION 9756"), que es un cruce mucho más confiable que
  // depender de que Bsale tenga el contacto guardado. cotizacion_id deja
  // el vínculo directo cuando el cruce fue por número (ver
  // manejarCotizacionesCorreosSync); nullable porque el cruce por
  // cliente_email (respuestas de seguimiento que no repiten el número en
  // el asunto) sigue sin poder apuntar a una cotización puntual.
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS cotizacion_id INTEGER REFERENCES bsale_cotizaciones(id) ON DELETE SET NULL;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotizaciones_correos_cotizacion_id ON cotizaciones_correos (cotizacion_id);`;
  // Pedido del usuario: poder previsualizar el contenido de cada correo al
  // hacer clic, no solo ver que existió. Se guarda el texto plano (nunca
  // el HTML crudo -- evita tener que sanitizar HTML ajeno al mostrarlo, y
  // ocupa mucho menos espacio), recortado a un tamaño razonable (ver
  // TOPE_CONTENIDO_CORREO en api/negocio.js) -- alcanza para leer de qué
  // se trató el correo sin guardar cadenas de citas/firmas gigantes.
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS contenido_texto TEXT;`;
  // CASO REAL REPORTADO -- leer el cuerpo de cada correo DURANTE la sync
  // diaria tumbaba la función (ver resumen.progreso en
  // manejarCotizacionesCorreosSync, api/negocio.js): en este servidor de
  // correo compartido, pedir el cuerpo de un solo mensaje toma 8+ segundos
  // de forma consistente, y con varios correos por casilla eso no cabe en
  // el tiempo máximo de la función. Se guarda la carpeta y el UID de IMAP
  // (gratis, ya se tienen al momento de sincronizar) para poder leer el
  // cuerpo DESPUÉS, bajo demanda, cuando el usuario hace clic en el correo
  // en el modal -- un solo mensaje por request sí tolera esos 8+ segundos.
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS carpeta_imap TEXT;`;
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS uid_imap INTEGER;`;
  // Pedido del usuario: saber si un correo ya fue abierto dentro del ERP
  // (no si el cliente lo abrió a él -- eso no se puede saber sin un pixel
  // de rastreo en el envío real, que no pasa por este sistema). Se marca
  // en manejarCotizacionCorreoContenido, la primera vez que alguien hace
  // clic para ver su contenido.
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS visto BOOLEAN NOT NULL DEFAULT false;`;
  // Pedido del usuario: cuando el CLIENTE responde un correo, que la IA lea
  // la respuesta, deje un resumen corto y mueva el estado de la cotización
  // sola (ver analizarRespuestaCorreo en api/negocio.js). analizado_ia
  // evita volver a gastar una llamada a la IA en el mismo correo -- se
  // corre una sola vez por correo entrante, ya sea al hacer clic para
  // verlo (manejarCotizacionCorreoContenido) o por el cron de respaldo
  // (manejarCotizacionesCorreosAnalizarRespuestas) para los que nadie abrió.
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS analizado_ia BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE cotizaciones_correos ADD COLUMN IF NOT EXISTS resumen_ia TEXT;`;
}

// Historial de los cambios de estado de una cotización (Sin contactar ->
// Contactado -> Facturada, etc.) -- antes el UPDATE de bsale_cotizaciones.
// estado simplemente pisaba el valor anterior, sin dejar rastro de por
// dónde pasó ni cuándo. Pedido del usuario para el panel de detalle de
// cliente en Oportunidades Comerciales ("verificar los cambios de estado
// que ha tenido"). Solo se agrega (nunca se edita/borra), igual que
// comentarios_log.
export async function asegurarTablaCotizacionesHistorialEstado(sql) { return unaVez('asegurarTablaCotizacionesHistorialEstado', () => _asegurarTablaCotizacionesHistorialEstado(sql)); }
async function _asegurarTablaCotizacionesHistorialEstado(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_cotizaciones_historial_estado (
      id SERIAL PRIMARY KEY,
      cotizacion_id INTEGER NOT NULL,
      estado TEXT NOT NULL,
      autor TEXT,
      creado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS bsale_cotizaciones_historial_estado_idx ON bsale_cotizaciones_historial_estado (cotizacion_id, creado_en);`;
}

// Página "Análisis" — clasificación de clientes por N° de compras reales
// (boletas/facturas, sin cotizaciones ni notas de crédito) en los últimos
// 12 meses. Cada fila es UN documento de venta -> se cuenta con
// COUNT(*) GROUP BY cliente_id al leer (ver manejarAnalisisClientes en
// api/negocio.js), no se guarda un contador aparte, para no arrastrar un
// número desincronizado si la sincronización se corta a mitad de camino
// (mismo patrón resumible que bsale_cotizaciones, ver
// manejarSyncAnalisis).
export async function asegurarTablaAnalisis(sql) { return unaVez('asegurarTablaAnalisis', () => _asegurarTablaAnalisis(sql)); }
async function _asegurarTablaAnalisis(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS analisis_compras (
      documento_id INTEGER PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      cliente_nombre TEXT,
      fecha DATE,
      sincronizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Monto del documento -> se agregó después de la tabla original, para
  // poder mostrar "monto total comprado" replicando las columnas de
  // Oportunidades Indexpro.
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS monto NUMERIC NOT NULL DEFAULT 0;`;
  // Desglose del monto del documento por categoría (una venta puede tener
  // líneas de más de una categoría a la vez, ej. cargador + servicio de
  // instalación) -> ver categoriaLinea() en manejarSyncAnalisis, misma
  // idea que pareceServicioPorNombre en bsale-sku-report.js pero por
  // texto del detalle en vez de por catálogo, para no tener que traer
  // products.json/product_types.json solo para esto.
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS monto_servicios NUMERIC NOT NULL DEFAULT 0;`;
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS monto_pantallas NUMERIC NOT NULL DEFAULT 0;`;
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS monto_cargadores NUMERIC NOT NULL DEFAULT 0;`;
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS monto_baterias NUMERIC NOT NULL DEFAULT 0;`;
  // Folio, tipo y link público del documento -- se agregó para poder
  // vincular directo una orden de Compra Ágil con la factura/boleta real
  // que la facturó (ver vincularOrdenesCompraAgil en api/negocio.js), sin
  // tener que pasar por una cotización de Bsale que puede no existir (las
  // compras de Mercado Público casi siempre se facturan directo, sin
  // pasar por el flujo de cotización interno). Las filas sincronizadas
  // ANTES de este cambio quedan con estos campos en NULL hasta la próxima
  // sincronización de Análisis (no rompe nada, solo esas filas viejas no
  // sirven para este cruce hasta que se reprocesen).
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS numero TEXT;`;
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS tipo_documento TEXT;`;
  await sql`ALTER TABLE analisis_compras ADD COLUMN IF NOT EXISTS url TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_analisis_compras_cliente ON analisis_compras (cliente_id);`;
  await sql`
    CREATE TABLE IF NOT EXISTS analisis_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      offset_actual INTEGER NOT NULL DEFAULT 0,
      total_documentos INTEGER,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO analisis_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;

  // Seguimiento manual (contactado/fidelizado) por cliente -> igual que
  // "estado" en Indexpro, esto lo edita una persona, la sincronización
  // nunca lo toca.
  await sql`
    CREATE TABLE IF NOT EXISTS analisis_clientes_estado (
      cliente_id INTEGER PRIMARY KEY,
      estado TEXT NOT NULL DEFAULT 'sin_contactar',
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Nota libre por cliente (ícono 💬 de la tabla) -> igual que "estado",
  // la sincronización nunca la toca.
  await sql`ALTER TABLE analisis_clientes_estado ADD COLUMN IF NOT EXISTS comentario TEXT;`;
  // Rubro elegido a mano en Clientes recurrentes (reemplaza al que se deduce del giro y del nombre).
  await sql`ALTER TABLE analisis_clientes_estado ADD COLUMN IF NOT EXISTS rubro TEXT;`;

  // Notas de crédito por cliente: se RESTAN de lo comprado. Van aparte de analisis_compras para no contarlas como una compra en las otras páginas que la leen.
  await sql`
    CREATE TABLE IF NOT EXISTS analisis_notas_credito (
      documento_id INTEGER PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      fecha DATE,
      monto NUMERIC NOT NULL DEFAULT 0,
      monto_servicios NUMERIC NOT NULL DEFAULT 0,
      monto_pantallas NUMERIC NOT NULL DEFAULT 0,
      monto_cargadores NUMERIC NOT NULL DEFAULT 0,
      monto_baterias NUMERIC NOT NULL DEFAULT 0,
      sincronizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;

  // Exclusión permanente (mismo patrón que indexpro_excluidos): un cliente
  // borrado acá NO debe reaparecer en la próxima sincronización. Se filtra
  // por cliente_id (lo normal, vía el botón 🗑️ de la página) o por
  // cliente_nombre (para poder excluir de una vez clientes puntuales que
  // se pidieron sacar del análisis sin conocer su cliente_id de Bsale).
  await sql`
    CREATE TABLE IF NOT EXISTS analisis_excluidos (
      id SERIAL PRIMARY KEY,
      cliente_id INTEGER,
      cliente_nombre TEXT,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`
    INSERT INTO analisis_excluidos (cliente_nombre, excluido_por)
    SELECT nombre, 'sistema' FROM UNNEST(ARRAY[
      'Cristian Guerrero', 'Jova Leiva', 'Felipe Negrete', 'Nathalia Tebre Armas', 'Lesly Prueba'
    ]) AS nombre
    WHERE NOT EXISTS (SELECT 1 FROM analisis_excluidos e WHERE e.cliente_nombre = nombre);
  `;
}

// Ventas por SKU y mes de PRODUCTOS reales (excluye servicios, ver
// api/negocio.js SKUS con prefijo "SER") -- para detectar productos con
// ventas a la baja en los últimos 12 meses (página Análisis, sección
// "Productos con ventas a la baja"). Se llena en la MISMA sincronización
// que ya usa "Clientes recurrentes" (manejarSyncAnalisis) -- ya trae
// documents.json con expand=details, así que agregar esto no suma ni un
// solo llamado extra a Bsale. Mismo criterio de idempotencia que
// analisis_compras/bsale_servicios_ventas: una fila por (documento, sku)
// real, no un contador acumulado -> reprocesar el mismo documento en una
// sincronización posterior pisa la fila en vez de sumar de más. El
// desglose por mes se arma al LEER (GROUP BY date_trunc('month', fecha)),
// no al guardar.
export async function asegurarTablaVentasSku(sql) { return unaVez('asegurarTablaVentasSku', () => _asegurarTablaVentasSku(sql)); }
async function _asegurarTablaVentasSku(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_ventas_sku (
      documento_id INTEGER NOT NULL,
      sku TEXT NOT NULL,
      nombre TEXT,
      fecha DATE NOT NULL,
      cantidad NUMERIC NOT NULL DEFAULT 0,
      monto NUMERIC NOT NULL DEFAULT 0,
      sincronizado_en TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (documento_id, sku)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_bsale_ventas_sku_fecha ON bsale_ventas_sku (fecha);`;
  // Quién emitió el documento ("Venta web" si no tiene vendedor) y con qué medios de pago se pagó (nombres separados por " | "). Los usa la
  // columna "¿Funcionó?" de Productos estancados para medir las ventas de Mercado Libre (Venta web + Abono Mercado Libre).
  // NULL = el documento se guardó antes de leer esto: se completa en la siguiente pasada completa de la sincronización.
  await sql`ALTER TABLE bsale_ventas_sku ADD COLUMN IF NOT EXISTS vendedor TEXT;`;
  await sql`ALTER TABLE bsale_ventas_sku ADD COLUMN IF NOT EXISTS medios_pago TEXT;`;
}

// Estado manual por SKU en "Productos con ventas a la baja" -- igual que
// analisis_excluidos/indexpro_excluidos (exclusión permanente, no
// reaparece aunque siga cayendo) y analisis_clientes_estado (comentario
// libre, no lo toca la sincronización). Dos tablas separadas por el mismo
// motivo que esos ejemplos: son dos cosas distintas (sacar del análisis
// vs. dejar una nota), no dependen una de la otra.
export async function asegurarTablaVentasSkuEstado(sql) { return unaVez('asegurarTablaVentasSkuEstado', () => _asegurarTablaVentasSkuEstado(sql)); }
async function _asegurarTablaVentasSkuEstado(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS ventas_sku_excluidos (
      sku TEXT PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Snapshot de "Productos estancados" al momento de sacar el SKU con el
  // botón 🗑️ (ver manejarVentasSkuTendencia DELETE) -- sacar un SKU de acá
  // es la forma en la que el usuario marca un producto como merma
  // (se da de baja del stock parado). Se guarda nombre/categoría/stock/costo
  // de ESE momento porque una vez excluido el SKU deja de aparecer en
  // ventas-sku-tendencia, así que no habría de dónde volver a sacar esos
  // datos después para el resumen de mermas.
  await sql`ALTER TABLE ventas_sku_excluidos ADD COLUMN IF NOT EXISTS nombre TEXT;`;
  await sql`ALTER TABLE ventas_sku_excluidos ADD COLUMN IF NOT EXISTS categoria TEXT;`;
  await sql`ALTER TABLE ventas_sku_excluidos ADD COLUMN IF NOT EXISTS stock_al_marcar NUMERIC;`;
  await sql`ALTER TABLE ventas_sku_excluidos ADD COLUMN IF NOT EXISTS costo_total_al_marcar NUMERIC;`;
  await sql`
    CREATE TABLE IF NOT EXISTS ventas_sku_comentarios (
      sku TEXT PRIMARY KEY,
      comentario TEXT,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Checkboxes de seguimiento manual por SKU (no se detectan solos, los
  // marca una persona): publicado en Mercado Libre, envío gratis activado,
  // variación de precio hecha -- pedido del usuario para dejar registro de
  // qué acción ya se tomó con cada producto estancado.
  await sql`ALTER TABLE ventas_sku_comentarios ADD COLUMN IF NOT EXISTS mercado_libre BOOLEAN DEFAULT false;`;
  await sql`ALTER TABLE ventas_sku_comentarios ADD COLUMN IF NOT EXISTS envio_gratis BOOLEAN DEFAULT false;`;
  await sql`ALTER TABLE ventas_sku_comentarios ADD COLUMN IF NOT EXISTS variacion_precio BOOLEAN DEFAULT false;`;
  // Historial de cada vez que alguien prende/apaga uno de los 3 checkboxes
  // de arriba -- ventas_sku_comentarios solo guarda el estado ACTUAL (se
  // pisa en cada UPSERT), así que sin esto no habría cómo saber qué cambió
  // hoy para el correo diario (ver manejarProductosEstancadosFlagsNotificar
  // en api/negocio.js). Una fila por cambio, no por SKU -- el mismo SKU
  // puede prenderse y apagarse varias veces.
  await sql`
    CREATE TABLE IF NOT EXISTS ventas_sku_flags_historial (
      id SERIAL PRIMARY KEY,
      sku TEXT NOT NULL,
      campo TEXT NOT NULL,
      valor_nuevo BOOLEAN NOT NULL,
      cambiado_por TEXT,
      cambiado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ventas_sku_flags_historial_fecha ON ventas_sku_flags_historial (cambiado_en);`;
}

// Historial de comentarios, compartido por todas las páginas que tengan
// esta funcionalidad (hoy: "Productos estancados" y "Clientes recurrentes"
// en Análisis) -- pedido del usuario: un comentario nuevo YA NO reemplaza
// al anterior, se agrega a una lista, y cada uno queda con quién lo
// escribió y cuándo. "contexto" separa las distintas páginas/funciones
// que usan esta misma tabla ('ventas_sku', 'clientes_recurrentes', y las
// que se agreguen después) y "entidad_id" es el identificador de esa
// página (el SKU, el id de cliente, etc.), siempre como texto.
export async function asegurarTablaComentariosLog(sql) { return unaVez('asegurarTablaComentariosLog', () => _asegurarTablaComentariosLog(sql)); }
async function _asegurarTablaComentariosLog(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS comentarios_log (
      id SERIAL PRIMARY KEY,
      contexto TEXT NOT NULL,
      entidad_id TEXT NOT NULL,
      comentario TEXT NOT NULL,
      autor TEXT,
      creado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS comentarios_log_entidad_idx ON comentarios_log (contexto, entidad_id, creado_en DESC);`;
  // Editar un comentario propio (pedido del usuario: solo quien lo
  // escribió puede corregirlo) actualiza el texto en el mismo lugar en
  // vez de agregar una entrada nueva -- "editado_en" queda como marca de
  // que ese comentario cambió después de creado, sin guardar un historial
  // de versiones (no se pidió eso, solo poder corregir un error de tipeo
  // o actualizar el dato).
  await sql`ALTER TABLE comentarios_log ADD COLUMN IF NOT EXISTS editado_en TIMESTAMPTZ;`;
}

// Traspaso único del comentario suelto que ya existía en
// ventas_sku_comentarios (de antes de tener historial) al log -- así no se
// pierde lo que ya se había escrito. Se puede llamar en cada request sin
// problema: el NOT EXISTS hace que después de la primera vez no inserte
// nada más (no hay una forma de "correr una migración una sola vez" en
// este proyecto, ver nota de asegurar* en CLAUDE.md).
export async function migrarComentariosVentasSkuLegacy(sql) { return unaVez('migrarComentariosVentasSkuLegacy', () => _migrarComentariosVentasSkuLegacy(sql)); }
async function _migrarComentariosVentasSkuLegacy(sql) {
  await sql`
    INSERT INTO comentarios_log (contexto, entidad_id, comentario, autor, creado_en)
    SELECT 'ventas_sku', sku, comentario, actualizado_por, actualizado_en
    FROM ventas_sku_comentarios
    WHERE comentario IS NOT NULL AND comentario <> ''
      AND NOT EXISTS (
        SELECT 1 FROM comentarios_log cl WHERE cl.contexto = 'ventas_sku' AND cl.entidad_id = ventas_sku_comentarios.sku
      );
  `;
}

// Mismo traspaso, para el comentario suelto de analisis_clientes_estado.
export async function migrarComentariosClientesLegacy(sql) { return unaVez('migrarComentariosClientesLegacy', () => _migrarComentariosClientesLegacy(sql)); }
async function _migrarComentariosClientesLegacy(sql) {
  await sql`
    INSERT INTO comentarios_log (contexto, entidad_id, comentario, autor, creado_en)
    SELECT 'clientes_recurrentes', cliente_id::text, comentario, actualizado_por, actualizado_en
    FROM analisis_clientes_estado
    WHERE comentario IS NOT NULL AND comentario <> ''
      AND NOT EXISTS (
        SELECT 1 FROM comentarios_log cl WHERE cl.contexto = 'clientes_recurrentes' AND cl.entidad_id = analisis_clientes_estado.cliente_id::text
      );
  `;
}

// Página "Servicio Técnico" — servicios de Bsale (SKU que empieza con
// "SER", ver categoriaLinea en api/negocio.js) vendidos, para verlos por
// mes con variación % mes a mes. Igual que analisis_compras: una fila por
// (documento, sku) real, no un contador acumulado -> reprocesar el mismo
// documento en una sincronización posterior sencillamente pisa la misma
// fila (ON CONFLICT DO UPDATE) en vez de sumar de más. El desglose por
// mes se arma al leer (GROUP BY date_trunc('month', fecha)), no al
// guardar -- ver manejarServiciosPorMes en api/negocio.js.
export async function asegurarTablaServiciosMensual(sql) { return unaVez('asegurarTablaServiciosMensual', () => _asegurarTablaServiciosMensual(sql)); }
async function _asegurarTablaServiciosMensual(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_servicios_ventas (
      documento_id INTEGER NOT NULL,
      sku TEXT NOT NULL,
      nombre TEXT,
      fecha DATE NOT NULL,
      cantidad NUMERIC NOT NULL DEFAULT 0,
      monto NUMERIC NOT NULL DEFAULT 0,
      sincronizado_en TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (documento_id, sku)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_bsale_servicios_ventas_fecha ON bsale_servicios_ventas (fecha);`;
  // Ranking por técnico y clientes recurrentes de Servicio Técnico (pedido
  // del usuario) -- el documento ya trae user/client, solo faltaba pedirlo
  // con expand y guardarlo. Como es un ALTER TABLE sobre una tabla que ya
  // tenía filas, las ventas sincronizadas ANTES de este cambio quedan con
  // estas columnas en NULL hasta la próxima sincronización completa (el
  // botón "Sincronizar" ya recorre los 365 días completos de nuevo cada
  // vez que corre una pasada completa, así que se autocompletan solas).
  await sql`ALTER TABLE bsale_servicios_ventas ADD COLUMN IF NOT EXISTS vendedor_id INTEGER;`;
  await sql`ALTER TABLE bsale_servicios_ventas ADD COLUMN IF NOT EXISTS vendedor_nombre TEXT;`;
  await sql`ALTER TABLE bsale_servicios_ventas ADD COLUMN IF NOT EXISTS cliente_id INTEGER;`;
  await sql`ALTER TABLE bsale_servicios_ventas ADD COLUMN IF NOT EXISTS cliente_nombre TEXT;`;
  await sql`
    CREATE TABLE IF NOT EXISTS bsale_servicios_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      offset_actual INTEGER NOT NULL DEFAULT 0,
      total_documentos INTEGER,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO bsale_servicios_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Calendario de pagos futuros (Flujo de Caja) — reemplaza la planilla
// Google Sheets que llevaban a mano: una fila por movimiento con fecha,
// categoría (mismas que la planilla: Ingreso, Remuneraciones, Impuestos y
// Previred, Proveedores, Cheques y Cargos, Arriendos, Préstamos, Otros
// egresos) y monto. La categoría "Ingreso" se resta al revés (suma) al
// proyectar el saldo BCI.
export async function asegurarTablaCalendarioPagos(sql) { return unaVez('asegurarTablaCalendarioPagos', () => _asegurarTablaCalendarioPagos(sql)); }
async function _asegurarTablaCalendarioPagos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS calendario_pagos (
      id SERIAL PRIMARY KEY,
      fecha DATE NOT NULL,
      categoria TEXT NOT NULL,
      monto NUMERIC NOT NULL,
      nota TEXT,
      agregado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Saldo BCI ingresado a mano (no hay integración con el banco) -> junto con
// calendario_pagos permite proyectar el saldo hacia adelante, como la fila
// "SALDO ACUMULADO" de la planilla.
export async function asegurarTablaSaldoBci(sql) { return unaVez('asegurarTablaSaldoBci', () => _asegurarTablaSaldoBci(sql)); }
async function _asegurarTablaSaldoBci(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS saldo_bci (
      id INTEGER PRIMARY KEY DEFAULT 1,
      saldo NUMERIC NOT NULL DEFAULT 0,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO saldo_bci (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// ELIMINADO (17-nov-2026): "stock adicional" manual por SKU que se sumaba al de Bsale (sembrado con el lote Daxis del 12-ago-2026 y nunca ajustado). El stock es
// solo el de Bsale. Esto borra la tabla stock_extra que quedó en la base de datos (una vez por instancia); ya no se lee ni se escribe en ningún lado.
export async function eliminarStockExtraManual(sql) { return unaVez('eliminarStockExtraManual', () => _eliminarStockExtraManual(sql)); }
async function _eliminarStockExtraManual(sql) {
  await sql`DROP TABLE IF EXISTS stock_extra;`;
}

// Oportunidades comerciales "Indexpro" (servicios a empresas: NAS QNAP,
// soporte TI, etc.) que administra Patricio. La lista base son 100
// clientes de IndexStore preseleccionados a mano por rubro (RM) desde el
// historial de ventas en Bsale -> se siembra UNA vez (ON CONFLICT DO
// NOTHING, no pisa el estado ni el progreso de sincronización si ya
// corrió antes) y después se cruza cada RUT contra Bsale para traer
// nombre real, giro, historial de compras y monto -> ver
// manejarSyncIndexpro en api/negocio.js.
const SEED_INDEXPRO_LEADS = [
  ['77898298-6','Arquitectura','ARQUITECTURA Y DISEÑO LIMITADA','Felipe Negrete'],
  ['76624430-0','Arquitectura','Arquitectura H2 Ltda','venta web'],
  ['77742099-2','Arquitectura','ARQUITECTURA FERIALES MOLINA CARLOS SPA','Nathalia Tebre'],
  ['77535213-2','Arquitectura','SEARLE PUGA ARQUITECTOS LIMITADA','Felipe Negrete'],
  ['76809108-0','Arquitectura','MOCARQUER VIDAL ARQUITECTURA Y CONSTRUCCIÓN LIMITADA','Cristian Painevilo'],
  ['76081365-6','Arquitectura','CARVAJAL CASARIEGO RIESCO RIVERA ARQUITECTOS LIMITADA','Felipe Negrete'],
  ['76047332-4','Construcción','DANIEL ORLANDO VALENZUELA VERGARA INGENIERIA Y OBRAS CIVILES E.I.R.L.','Nathalia Tebre'],
  ['77629144-7','Construcción','Inmobiliaria y Constructora Isometrika Ltda','Felipe Negrete'],
  ['96528140-1','Construcción','CONSTRUCTORA LYD S.A.','Felipe Negrete'],
  ['96691680-K','Construcción','EMPRESA CONSTRUCTORA MENA Y OVALLE S.A.','Nathalia Tebre'],
  ['76605784-5','Construcción','M&P SERVICE ASEO INDUSTRIAL Y OBRAS MENORES EN CONSTRUCCION LIMITADA','Cristian Painevilo'],
  ['76117617-K','Construcción','CONSTRUCTORA BEFCO S.A','Nathalia Tebre'],
  ['76880000-6','Construcción','Constructora Terrafirme Ltda','Fernanda Arias'],
  ['99535300-8','Construcción','INGENIERIA Y CONSTRUCCION COLTAUCO SPA','Luiggi hernandez'],
  ['77303370-6','Construcción','INMOBILIARIA Y CONSTRUCTORA LA PATAGUA LIMITADA','Luiggi hernandez'],
  ['81220300-2','Construcción','CONSTRUCTORA FV S.A.','Cristian Painevilo'],
  ['77700409-3','Construcción','PAZ INGENIERIA Y CONSTRUCCION SPA','Felipe Negrete'],
  ['96649660-6','Construcción','CONSTRUCTORA GPR S A','Felipe Negrete'],
  ['76964335-4','Construcción','CONSTRUCCIONES RODRIGO CARREÑO FERNANDEZ E.I.R.L.','Felipe Negrete'],
  ['79657030-K','Construcción','LAMBDA CONSTRUCCIONES COMPANIA LIMITADA','Nathalia Tebre'],
  ['78041757-9','Construcción','CONSTRUCTORA ISLA PICTON SPA','Nathalia Tebre'],
  ['96550520-2','Construcción','INGENIERIA Y CONSTRUCCIONES C Y T S.A.','Nathalia Tebre'],
  ['76458535-6','Construcción','MONTAJE Y CONSTRUCCION SPA','Nathalia Tebre'],
  ['76023415-K','Construcción','INMOBILIARIA Y CONSTRUCTORA LO RECABARREN LIMITADA','Nathalia Tebre'],
  ['76862776-2','Construcción','Constructora Pepbor SPA','Fernanda Arias'],
  ['76839230-7','Construcción','CONSTRUCTORA C Y C SERVICIOS LTDA','Felipe Negrete'],
  ['76463216-8','Construcción','RUBEN ANDRES ORELLANA MORENO LOREMAR CONSTRUCCIONES E.I.R.L.','Stephanie Nuñez'],
  ['76299890-4','Construcción','E. Molina Morel Constructora S.A','venta web'],
  ['77371716-8','Construcción','CONSTRUCTORA TERRACON SPA','venta web'],
  ['76054280-6','Construcción','constructora vesta spa','Felipe Negrete'],
  ['93343000-6','Construcción','CONSTRUCTORA BIO BIO S.A.','Felipe Negrete'],
  ['77736371-9','Construcción','CONSTRUCTORA UBS LIMITADA','Felipe Negrete'],
  ['78440650-4','Construcción','EMPRESA CONSTRUCTORA ALZERRECA Y DIAZ LIMITADA','Felipe Negrete'],
  ['76092272-2','Construcción','Montajes del Pacifico SPA','Nathalia Tebre'],
  ['79822780-7','Construcción','Inmobiliaria y Constructora Hogares S. A.','Nathalia Tebre'],
  ['76730092-1','Construcción','CONSTRUCTORA STP LIMITADA','Felipe Negrete'],
  ['76099915-6','Construcción','Fabricacion Montajes y Servicios D.J.Ltda.','venta web'],
  ['76706251-6','Construcción','SILGA INGENERIA Y CONSTRUCCION SPA','Nathalia Tebre'],
  ['76733328-5','Construcción','DAMIOS CONSTRUCCIONES SPA','Nathalia Tebre'],
  ['76419148-K','Construcción','C & P DISEÑO, INGENIERIA Y CONSTRUCCION LIMITADA','Felipe Negrete'],
  ['77848090-5','Contabilidad / Auditoría','AMR AUDITORES CONSULTORES SPA','Cristian Painevilo'],
  ['79755470-7','Contabilidad / Auditoría','PKF CHILE AUDITORES CONSULTORES LTDA.','Nathalia Tebre'],
  ['77793172-5','Contabilidad / Auditoría','ASESORIAS CONTABLES Y TRIBUTARIAS CODELMA LIMITADA','Luiggi hernandez'],
  ['79793050-4','Contabilidad / Auditoría','AYC CEPEDA PESCE AUDITORES CONSULTORES LIMITADA','Nathalia Tebre'],
  ['78987530-8','Contabilidad / Auditoría','MONTERRIOS AUDITORES CONSULTORES LIMITADA','Nathalia Tebre'],
  ['76412576-2','Contabilidad / Auditoría','CCL AC AUDITORES CONSULTORES LTDA','venta web'],
  ['78122332-8','Contabilidad / Auditoría','TELECONTADOR SPA','NICOLAS MOLINA'],
  ['77554291-8','Contabilidad / Auditoría','Asesorias Contables y Tributarias JOI Ltda','Nathalia Tebre'],
  ['76024344-2','Diseño / Proyectos','URBANO PROYECTOS S.A','venta web'],
  ['76550397-3','Diseño / Proyectos','SERVICIOS DE MONTAJE Y PROYECTOS TERMICOS LIMITADA','Nathalia Tebre'],
  ['76210058-4','Diseño / Proyectos','ASESORIAS Y PROYECTOS EMPIRICA CONSULTORES SPA','Felipe Negrete'],
  ['76548496-0','Diseño / Proyectos','ACE Proyectos Spa','Nathalia Tebre'],
  ['77958270-1','Estudio Jurídico','Ossandon Abogados Ltda','Felipe Negrete'],
  ['76481651-K','Estudio Jurídico','DUARTE ABOGADOS LIMITADA','Fernanda Arias'],
  ['77667017-0','Estudio Jurídico','FONTAINE ABOGADOS LIMITADA','Felipe Negrete'],
  ['77517295-9','Estudio Jurídico','ASESORIAS JURIDICAS DONOSO LIMITADA','Stephanie Nuñez'],
  ['77361930-1','Ingeniería','INGENIERIA GESTION Y SOFTWARE LIMITADA','venta web'],
  ['79882360-4','Ingeniería','INGENIERIA E INFORMATICA ASOCIADA LIMITADA','Nathalia Tebre'],
  ['77748270-K','Ingeniería','Agea consultoria e ingenieria spa','venta web'],
  ['77760300-0','Ingeniería','FIGUEROA Y DIAZ INGENIEROS ASOCIADOS S.A','Stephanie Nuñez'],
  ['76300404-K','Ingeniería','F UNO INGENIERIA Y TELECOMUNICACIONES LTDA','Felipe Negrete'],
  ['77656970-4','Ingeniería','INGENIERIA E INVERSIONES SANTA CAMILA LIMITADA','venta web'],
  ['76248758-6','Ingeniería','BCTEC INGENIERIA Y TECNOLOGIA SPA','Luis Lizana'],
  ['76265366-4','Ingeniería','NUEVAS VIAS, INGENIERIA Y SERVICIOS LIMITADA','Felipe Negrete'],
  ['96885630-8','Ingeniería','MAURICIO HOCHSCHILD INGENIERIA Y SERVICIOS S. A.','Felipe Negrete'],
  ['76289754-7','Ingeniería','Safetk Ingenieria y Servicios Ltda.','venta web'],
  ['76269723-8','Ingeniería','SERVICIOS E INGENIERIA THERMOTECNIA LIMITADA.','Felipe Negrete'],
  ['76343803-1','Ingeniería','I-SEP INGENIEROS SPA','Felipe Negrete'],
  ['78815840-8','Ingeniería','SOCIEDAD DE INGENIERIA Y CERTIFICACION DE CALIDAD S.A','Felipe Negrete'],
  ['76010315-2','Ingeniería','INGENIERIA Y TELECOMUNICACIONES BOXWORK CHILE LIMITADA','Stephanie Nuñez'],
  ['89233400-5','Ingeniería','METACONTROL INGENIEROS S.A.','Nathalia Tebre'],
  ['76231308-1','Ingeniería','INGENIERIA ALTO SUR SPA','Stephanie Nuñez'],
  ['78164780-2','Ingeniería','INGENIERIA Y PROYECTOS MINEROS SPA','Felipe Negrete'],
  ['76139389-8','Ingeniería','Ingenieria EyT Limitada','venta web'],
  ['79971430-2','Ingeniería','INGENIERIA Y MOVIMIENTO DE TIERRAS TRANEX LIMITADA','Felipe Negrete'],
  ['77631790-K','Ingeniería','TELECTRONIC INGENIERIA Y SERVICIOS LIMITADA','Nathalia Tebre'],
  ['76866307-6','Ingeniería','MADASH INGENIERIA Y CONSTRUCCIÓN SPA','Nathalia Tebre'],
  ['76212187-5','Ingeniería','ATES INGENIERIA Y SERVICIOS SPA','Felipe Negrete'],
  ['77799200-7','Ingeniería','TERMOGAS INGENIERIA TERMICA Y GAS LIMITADA','Nathalia Tebre'],
  ['76922409-2','Ingeniería','INGENIERIA TERMICA LAGOS SPA','Stephanie Nuñez'],
  ['78720140-7','Ingeniería','SERVICIO DE INGENIERIA DIGITALIZACION Y PLOTEO LIMITADA','Fernanda Arias'],
  ['79555420-3','Ingeniería','SOCIEDAD DE INGENIERIA Y SERVICIOS HOGG Y SERRANO LTDA.','Nathalia Tebre'],
  ['96915420-K','Ingeniería','pry ingenieria','venta web'],
  ['76355924-6','Ingeniería','MARCELA ESPINOZA INGENIERIA ELECTRICA Y SERVICIOS E.I.R.L','Nathalia Tebre'],
  ['88542600-K','Ingeniería','Bogado Ingenieros Consultores SpA','venta web'],
  ['76306210-4','Ingeniería','MM INGENIERIA LTDA','Nathalia Tebre'],
  ['76266331-7','Ingeniería','JCA INGENIERIA ELECTRICA','Nathalia Tebre'],
  ['77509791-4','Ingeniería','DELPORTE INGENIEROS SPA','Cristian Painevilo'],
  ['76240780-9','Inmobiliaria','INMOBILIARIA MAGUA LIMITADA','NICOLAS MOLINA'],
  ['76294818-4','Inmobiliaria','IBS ADMINITRACION GESTION INMOBILIARIA LTDA','Fernanda Arias'],
  ['78179641-7','Inmobiliaria','INMOBILIARIA E INVERSIONES HERRE TRES SPA','David Torres'],
  ['76175182-4','Inmobiliaria','INMOBILIARIA DON ROMAN LIMITADA','Felipe Negrete'],
  ['76571734-5','Inmobiliaria','ENTIDAD DE GESTION INMOBILIARIA SOCIAL GIRASOL LIMITADA','Cristian Painevilo'],
  ['78499940-8','Inmobiliaria','SOC UROLOGICA INMOBILIARIA E INVERSIONES MANUEL MONTT LIMITADA','Felipe Negrete'],
  ['96599270-7','Inmobiliaria','INMOBILIARIA MACUL S.A.','Nathalia Tebre'],
  ['77880428-K','Inmobiliaria','PB GESTION INMOBILIARIA LIMITADA','Luiggi hernandez'],
  ['96673250-4','Inmobiliaria','PATAGONICA INMOBILIARIA SPA','Felipe Negrete'],
  ['99507600-4','Inmobiliaria','SOC DE INVERSIONES FACTORING E INMOBILIARIA CHANGRILA SOC ANONIMA','Felipe Negrete'],
  ['76543752-0','Inmobiliaria','PMV DIREXXION INMOBILIARIA LIMITADA','Luiggi hernandez'],
  ['77032471-8','Inmobiliaria','MARIA INES MORA MORA, INMOBILIARIA MORITA EIRL','Felipe Negrete'],
];

export async function asegurarTablaIndexpro(sql) { return unaVez('asegurarTablaIndexpro', () => _asegurarTablaIndexpro(sql)); }
async function _asegurarTablaIndexpro(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS indexpro_oportunidades (
      id SERIAL PRIMARY KEY,
      rut TEXT UNIQUE NOT NULL,
      empresa_original TEXT,
      rubro_original TEXT,
      vendedor_original TEXT,
      bsale_cliente_id INTEGER,
      cliente_nombre TEXT,
      giro TEXT,
      telefono TEXT,
      email TEXT,
      num_compras INTEGER,
      monto_total NUMERIC,
      ultima_compra DATE,
      activo_12m BOOLEAN,
      estado TEXT NOT NULL DEFAULT 'sin_contactar',
      actualizado_por TEXT,
      sincronizado_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Agregada después de la tabla original: cuándo se mandó el correo de
  // presentación comercial automático (botón "primer contacto") -> para
  // avisar si ya se envió antes y no duplicar sin querer.
  await sql`ALTER TABLE indexpro_oportunidades ADD COLUMN IF NOT EXISTS presentacion_enviada_en TIMESTAMPTZ;`;
  // RUT que alguien eliminó a mano de la lista (ej. el cliente de Bsale
  // quedó registrado a nombre de una persona, no de la empresa) -> se
  // recuerda para siempre, así la re-siembra de abajo (que corre en CADA
  // request) no lo vuelve a insertar apenas se borra.
  await sql`
    CREATE TABLE IF NOT EXISTS indexpro_excluidos (
      rut TEXT PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql.query(
    `INSERT INTO indexpro_oportunidades (rut, rubro_original, empresa_original, vendedor_original, giro)
     SELECT t.rut, t.rubro, t.empresa, t.vendedor, t.rubro
     FROM UNNEST ($1::text[], $2::text[], $3::text[], $4::text[]) AS t(rut, rubro, empresa, vendedor)
     WHERE t.rut NOT IN (SELECT rut FROM indexpro_excluidos)
     ON CONFLICT (rut) DO NOTHING;`,
    [
      SEED_INDEXPRO_LEADS.map(x => x[0]),
      SEED_INDEXPRO_LEADS.map(x => x[1]),
      SEED_INDEXPRO_LEADS.map(x => x[2]),
      SEED_INDEXPRO_LEADS.map(x => x[3]),
    ]
  );
  // Cliente de prueba para probar el botón de correo de presentación sin
  // mandarle nada a un cliente real. estado='cotizado' lo deja en el grupo
  // de mayor prioridad del orden por defecto (ver oportunidades-
  // comerciales.html) para que aparezca cerca del principio de la lista.
  await sql`
    INSERT INTO indexpro_oportunidades (rut, empresa_original, rubro_original, vendedor_original, giro, cliente_nombre, email, estado)
    SELECT '00000000-0', '🧪 Cliente de prueba', 'Prueba', 'Sistema', 'Prueba', 'Nicolás Molina', 'nmolina@indexpro.cl', 'cotizado'
    WHERE '00000000-0' NOT IN (SELECT rut FROM indexpro_excluidos)
    ON CONFLICT (rut) DO NOTHING;
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS indexpro_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO indexpro_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Panel "IndexScale" en Oportunidades Comerciales -- pedido del usuario:
// leads para cold email ofreciendo diseño web / optimización de e-commerce
// (indexscale.cl), tomados de empresas que YA son clientes de Bsale (tienen
// razón social + correo) -- no de un archivo externo como Indexpro, así que
// no hace falta una fase de "buscar RUT en Bsale" ni de historial de
// compras: el vínculo con bsale_clientes_puntos ya existe desde el día uno
// (bsale_cliente_id). Ver manejarIndexscaleOportunidades en api/negocio.js
// para la re-siembra (hasta 1000 filas, en cada request, igual criterio
// que indexpro_oportunidades).
export async function asegurarTablaIndexscale(sql) { return unaVez('asegurarTablaIndexscale', () => _asegurarTablaIndexscale(sql)); }
async function _asegurarTablaIndexscale(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_oportunidades (
      id SERIAL PRIMARY KEY,
      bsale_cliente_id INTEGER UNIQUE NOT NULL,
      segmento TEXT NOT NULL DEFAULT 'sin_sitio',
      empresa TEXT,
      cliente_nombre TEXT,
      rut TEXT,
      telefono TEXT,
      email TEXT,
      ciudad TEXT,
      puntos INTEGER,
      estado TEXT NOT NULL DEFAULT 'sin_contactar',
      presentacion_enviada_en TIMESTAMPTZ,
      sitio_verificado_en TIMESTAMPTZ,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ DEFAULT now(),
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  // 'sin_sitio' (correo personal -> candidato a crear un e-commerce nuevo) vs
  // 'potenciar' (correo con dominio propio -> candidato a optimizar el que
  // ya tiene). Columna agregada después de la primera versión de esta tabla.
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS segmento TEXT NOT NULL DEFAULT 'sin_sitio';`;
  // NULL = todavía no se comprobó si el dominio realmente tiene un sitio con
  // contenido (ver manejarIndexscaleVerificarSitios en api/negocio.js) -- un
  // correo con dominio propio no garantiza que haya un e-commerce de verdad
  // detrás, puede estar caído, parkeado o ser solo una landing con un logo.
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS sitio_verificado_en TIMESTAMPTZ;`;
  // La verificación de sitios (manejarIndexscaleVerificarSitios) filtra por
  // estas dos columnas en cada tanda -- con miles de filas, sin índice esa
  // consulta se vuelve más lenta a medida que crece la tabla, comiéndose
  // presupuesto de tiempo que se necesita para las peticiones HTTP en sí.
  await sql`CREATE INDEX IF NOT EXISTS idx_indexscale_segmento_verificado ON indexscale_oportunidades (segmento, sitio_verificado_en);`;
  // Marca la fila fija de prueba (empresa "Daxis", ver
  // manejarIndexscaleOportunidades) para poder excluirla de la
  // reclasificación automática por dominio de correo y de la limpieza de
  // RUT/municipalidades -- es una fila ficticia para testear el sistema,
  // no debe moverse ni desaparecer sola.
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS es_prueba BOOLEAN NOT NULL DEFAULT false;`;
  // Seguimiento de apertura del primer correo (píxel de 1x1, ver
  // manejarIndexscalePixel en api/negocio.js) y del segundo correo de
  // recontactación, que solo se habilita si se detectó la apertura del
  // primero. pixel_token es un valor aleatorio por fila para que el
  // píxel no se pueda spoofear pidiendo ids consecutivos a mano.
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS presentacion_abierta_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS pixel_token TEXT;`;
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS segundo_correo_enviado_en TIMESTAMPTZ;`;
  // Revisión automática del sitio web (lib/indexscale-sitio.js): sin_dominio | no_carga | estacionado | basico | con_sitio | tienda, con las señales que la sustentan.
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS sitio_estado TEXT;`;
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS sitio_senales JSONB;`;
  await sql`ALTER TABLE indexscale_oportunidades ADD COLUMN IF NOT EXISTS sitio_revisado_en TIMESTAMPTZ;`;
  // Mismo patrón que indexpro_excluidos: un lead borrado a mano no debe
  // volver a aparecer la próxima vez que se re-siembre la lista.
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_excluidos (
      bsale_cliente_id INTEGER PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Lista de contacto guiada de IndexScale (ver lib/indexscale-plan.js y manejarIndexscalePlan en api/negocio.js): cada vez que un vendedor pide
// "su lista", la IA elige 10-15 clientes (Santiago / Región Metropolitana) y queda guardada con la guía de conversación; el vendedor anota
// el resultado de cada contacto y esa información decide a quién NO volver a ofrecer y a quién hacerle seguimiento.
export async function asegurarTablaIndexscalePlan(sql) { return unaVez('asegurarTablaIndexscalePlan', () => _asegurarTablaIndexscalePlan(sql)); }
async function _asegurarTablaIndexscalePlan(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_planes (
      id SERIAL PRIMARY KEY,
      generado_por TEXT,
      generado_en TIMESTAMPTZ DEFAULT now(),
      origen TEXT NOT NULL DEFAULT 'ia',
      resumen TEXT,
      pool_total INTEGER,
      fuera_rm INTEGER,
      sin_comuna INTEGER
    );
  `;
  await sql`ALTER TABLE indexscale_planes ADD COLUMN IF NOT EXISTS excl_rubro INTEGER;`;
  await sql`ALTER TABLE indexscale_planes ADD COLUMN IF NOT EXISTS aviso TEXT;`;
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_plan_items (
      id SERIAL PRIMARY KEY,
      plan_id INTEGER NOT NULL REFERENCES indexscale_planes(id) ON DELETE CASCADE,
      oportunidad_id INTEGER NOT NULL,
      orden INTEGER NOT NULL DEFAULT 0,
      puntaje INTEGER,
      comuna TEXT,
      prioridad TEXT,
      oferta TEXT,
      motivo TEXT,
      datos JSONB,
      guia JSONB,
      origen TEXT NOT NULL DEFAULT 'ia',
      resultado TEXT NOT NULL DEFAULT 'pendiente',
      nota TEXT,
      canal TEXT,
      proximo_contacto DATE,
      resultado_por TEXT,
      resultado_en TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_indexscale_plan_items_plan ON indexscale_plan_items (plan_id);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_indexscale_plan_items_opp ON indexscale_plan_items (oportunidad_id, created_at);`;
  // Marcas del resumen de la lista: por canal, cuándo el vendedor dejó marcado que ya lo hizo (NULL = pendiente).
  await sql`ALTER TABLE indexscale_plan_items ADD COLUMN IF NOT EXISTS wa_enviado_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE indexscale_plan_items ADD COLUMN IF NOT EXISTS llamado_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE indexscale_plan_items ADD COLUMN IF NOT EXISTS correo_enviado_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE indexscale_plan_items ADD COLUMN IF NOT EXISTS marcas_por TEXT;`;
  // Historial de cada intento (llamada, WhatsApp, correo) -> nunca se pisa, a diferencia de plan_items.resultado que guarda el último.
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_contactos (
      id SERIAL PRIMARY KEY,
      oportunidad_id INTEGER NOT NULL,
      item_id INTEGER,
      canal TEXT,
      resultado TEXT NOT NULL,
      nota TEXT,
      por TEXT,
      en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_indexscale_contactos_opp ON indexscale_contactos (oportunidad_id, en);`;
  // Empresas que nunca deben salir en la lista (rubro informático/tecnológico u otro que no corresponde), detectadas por la IA o marcadas por el vendedor.
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_descartes (
      oportunidad_id INTEGER PRIMARY KEY,
      motivo TEXT,
      origen TEXT NOT NULL DEFAULT 'ia',
      por TEXT,
      en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// ==================== Clientes WhatsApp ====================
// Módulo de conversaciones de WhatsApp Business / Cloud API. Se crea en
// orden de dependencia (contactos -> conversaciones -> mensajes/análisis/
// ventas/etiquetas/auditoría) porque hay FOREIGN KEY entre ellas.
//
// "conversación" NO es "cada mensaje" -> es una sesión de mensajes de un
// mismo contacto, cortada cuando pasan más de X horas sin actividad (ver
// whatsapp_config.horas_nueva_conversacion, configurable, 24h por
// defecto). Esa lógica de corte vive en manejarWhatsappWebhook
// (api/negocio.js), no acá.
//
// El webhook real de Meta todavía no está conectado (sin credenciales) ->
// mientras tanto, estas tablas se pueblan con datos demo (ver
// manejarWhatsappDemoSeed) para poder construir y probar toda la interfaz.
// Los datos demo se identifican con es_demo=true en whatsapp_contactos,
// para poder borrarlos de un solo golpe sin afectar datos reales que
// lleguen después por el webhook.
let refMetaRellenada = false;
export async function asegurarTablaWhatsapp(sql) { return unaVez('asegurarTablaWhatsapp', () => _asegurarTablaWhatsapp(sql)); }
async function _asegurarTablaWhatsapp(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_contactos (
      id SERIAL PRIMARY KEY,
      whatsapp_id TEXT UNIQUE NOT NULL,
      telefono TEXT NOT NULL,
      nombre TEXT,
      primera_conversacion_en TIMESTAMPTZ,
      ultima_conversacion_en TIMESTAMPTZ,
      total_conversaciones INTEGER NOT NULL DEFAULT 0,
      es_demo BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_conversaciones (
      id SERIAL PRIMARY KEY,
      contacto_id INTEGER NOT NULL REFERENCES whatsapp_contactos(id) ON DELETE CASCADE,
      iniciada_en TIMESTAMPTZ NOT NULL,
      cerrada_en TIMESTAMPTZ,
      primer_mensaje_cliente_en TIMESTAMPTZ,
      primera_respuesta_empresa_en TIMESTAMPTZ,
      primera_respuesta_segundos INTEGER,
      estado TEXT NOT NULL DEFAULT 'nueva',
      responsable_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      intencion TEXT,
      categoria TEXT,
      producto TEXT,
      marca TEXT,
      modelo TEXT,
      resultado TEXT,
      motivo_perdida TEXT,
      requiere_seguimiento BOOLEAN NOT NULL DEFAULT false,
      seguimiento_en TIMESTAMPTZ,
      seguimiento_estado TEXT,
      seguimiento_observaciones TEXT,
      venta_detectada BOOLEAN NOT NULL DEFAULT false,
      venta_monto NUMERIC,
      pedido_asociado TEXT,
      cantidad_mensajes INTEGER NOT NULL DEFAULT 0,
      ultimo_mensaje_resumen TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_conv_contacto ON whatsapp_conversaciones (contacto_id);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_conv_iniciada ON whatsapp_conversaciones (iniciada_en);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_conv_estado ON whatsapp_conversaciones (estado);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_conv_seguimiento ON whatsapp_conversaciones (requiere_seguimiento) WHERE requiere_seguimiento = true;`;
  // Etapa comercial y ficha de la solicitud que va reuniendo el bot de WhatsApp (ver lib/whatsapp-bot.js, ETAPAS_COMERCIALES). Es la última propuesta por el bot;
  // no reemplaza al "estado", "intención" ni "resultado" del análisis IA.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS etapa_comercial TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS etapa_comercial_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS solicitud_bot JSONB;`;
  // Nombre del vendedor que el Análisis IA detecta firmando/mencionado en
  // los mensajes salientes (WhatsApp no dice qué persona del equipo
  // respondió desde la app). Se guarda el nombre crudo SIEMPRE que se
  // detecta, independiente de si ya existe una cuenta de usuario con ese
  // nombre -- responsable_id (el campo real, editable a mano) recién se
  // autocompleta cuando el nombre matchea contra un usuario activo, ver
  // manejarWhatsappAnalizar en api/negocio.js.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS vendedor_detectado TEXT;`;
  // Link al producto de la tienda Shopify que mejor calza con marca+modelo
  // detectados por el Análisis IA (ver manejarWhatsappAnalizar en
  // api/negocio.js) -- búsqueda "mejor esfuerzo", queda cacheado acá para
  // no golpear la API de Shopify en cada carga del listado.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_producto_url TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_producto_titulo TEXT;`;
  // % de confianza del match (0-100), heurístico según qué tan específica
  // fue la búsqueda que sí encontró resultado -- ver buscarProductoShopify.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_producto_confianza INTEGER;`;
  // Documento de venta real en Bsale del cliente vinculado por teléfono
  // (ver buscarClienteBsalePorTelefono) -- puramente informativo/sugerido,
  // detectado automáticamente; no reemplaza el botón manual "Asociar
  // venta" (venta_detectada/venta_monto/pedido_asociado), que sigue
  // siendo la confirmación humana. Ver buscarVentaBsalePorTelefono.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS bsale_documento_numero TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS bsale_documento_tipo TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS bsale_documento_monto NUMERIC;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS bsale_documento_fecha DATE;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS bsale_documento_url TEXT;`;
  // Origen de la conversación (el "UTM" de WhatsApp): cuando alguien
  // escribe desde un anuncio de "Click to WhatsApp" de Meta (Facebook/
  // Instagram), el primer mensaje trae un objeto "referral" con estos
  // datos -- ver manejarWhatsappWebhook. Contactos que escriben directo
  // (buscaron el número, un link wa.me sin anuncio, etc.) no traen nada
  // de esto, lo cual es información también (fuente_tipo queda NULL).
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_tipo TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_titulo TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_url TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_id TEXT;`;
  // Número de referencia de las conversaciones que llegan desde Meta ("M-XXXXXX", ver lib/whatsapp-referencia.js) y el identificador de clic (ctwa_clid) que
  // Meta entrega con el primer mensaje (sirve para medir el anuncio y, más adelante, informar conversiones a Meta).
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_clid TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_ref TEXT;`;
  // Las conversaciones de Meta que ya existían reciben su número una sola vez (por instancia): derivado del id de la conversación y de su origen.
  if (!refMetaRellenada) {
    refMetaRellenada = true;
    await sql`UPDATE whatsapp_conversaciones SET fuente_ref = 'M-' || upper(substr(md5(coalesce(fuente_id, '') || '-' || id::text), 1, 6)) WHERE fuente_ref IS NULL AND fuente_tipo IN ('ad', 'post');`;
  }
  // utm_source/medium/campaign SUELTOS (no solo la etiqueta combinada de
  // fuente_titulo) -- para poder agrupar por plataforma real (Google Ads,
  // etc.) más adelante sin tener que parsear el string combinado. Quedan
  // NULL en fuente_tipo='boton_sitio' (el botón de WhatsApp del sitio hoy
  // manda el título de la página, no parámetros de campaña de verdad -- ver
  // extraerUtmDeTexto) y en fuente_tipo='ad' (Meta ya tiene su propio
  // ctwa_clid en fuente_id, no usa estas columnas).
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_utm_source TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_utm_medium TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS fuente_utm_campaign TEXT;`;
  // Origen REAL según el tracking propio de Shopify (customerJourneySummary
  // del pedido) -- distinto de todo lo de arriba, que es sobre el CLIC en
  // WhatsApp. Esto es sobre cómo el cliente llegó al sitio ANTES de
  // comprar, según Shopify (confirmado con datos reales: Google Shopping,
  // campaña "SHOPPING-CARG-NOTE-V2"). Solo se llena cuando la venta se
  // vinculó a un pedido de Shopify (ver buscarVentaShopifyPorTelefono,
  // tipo='Pedido Shopify') -- las ventas que se conciliaron directo en
  // Bsale (venta en tienda física, o ya sincronizada) no tienen esto,
  // Bsale no lo registra.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_journey_fuente TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_journey_medio TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_journey_campana TEXT;`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS shopify_journey_landing_page TEXT;`;
  // Qué campos "de trabajo" (intencion/categoria/producto/marca/modelo/
  // resultado/motivo_perdida) ha tocado una persona a mano -- sin esto,
  // el Análisis IA no tenía forma de distinguir "nunca se tocó" de "ya se
  // llenó una vez" y usaba COALESCE(campo, nuevo) para todos: eso protegía
  // ediciones manuales, pero también dejaba un valor de la IA mal leído
  // (ej. un modelo mal leído de una etiqueta) pegado para siempre, porque
  // "Volver a analizar" nunca lo encontraba NULL. Con esta lista, la IA
  // puede corregirse a sí misma en cada reanálisis (incluido el
  // automático que corre en cada mensaje nuevo) sin arriesgarse a pisar
  // algo que una persona ya editó. Ver manejarWhatsappConversaciones (PUT)
  // y ejecutarAnalisisIA.
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS campos_editados_manualmente TEXT[] NOT NULL DEFAULT '{}';`;

  // Estado de lectura, como en WhatsApp: hasta cuándo se dio por vista la conversación (se actualiza al abrirla). Un mensaje del cliente posterior a esa
  // fecha es "no leído" (punto verde en la lista). Es compartido por todo el equipo. Al crear la columna, lo que ya existía se da por visto (si no, las
  // miles de conversaciones antiguas aparecerían como no leídas).
  const { rows: colLeida } = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'whatsapp_conversaciones' AND column_name = 'leida_hasta';`;
  await sql`ALTER TABLE whatsapp_conversaciones ADD COLUMN IF NOT EXISTS leida_hasta TIMESTAMPTZ;`;
  if (!colLeida.length) await sql`UPDATE whatsapp_conversaciones SET leida_hasta = now() WHERE leida_hasta IS NULL;`;

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_mensajes (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      whatsapp_message_id TEXT UNIQUE,
      marca_tiempo TIMESTAMPTZ NOT NULL,
      direccion TEXT NOT NULL,
      origen TEXT,
      tipo TEXT NOT NULL DEFAULT 'texto',
      contenido_texto TEXT,
      media_url TEXT,
      estado TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_msg_conversacion ON whatsapp_mensajes (conversacion_id, marca_tiempo);`;
  // Rango por fecha (módulo "Ejecutivos WhatsApp": línea de tiempo de mensajes del período).
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_msg_tiempo ON whatsapp_mensajes (marca_tiempo);`;
  // Autor VERIFICADO de un mensaje saliente: el usuario autenticado que lo envió
  // desde el ERP (ver manejarWhatsappEnviarMensaje). Los mensajes que salen desde
  // la app del teléfono (origen 'app') no traen autor y quedan en NULL: NO se
  // reemplaza por el responsable de la conversación ni por firmas detectadas por IA.
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS autor_usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL;`;
  // Menú de cada mensaje del chat: a qué mensaje responde (id de WhatsApp del mensaje citado) y la reacción con emoji que puso el equipo o el cliente.
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS respuesta_a_wa_id TEXT;`;
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS reaccion_equipo TEXT;`;
  // "Eliminar" un mensaje enviado: la API de WhatsApp no permite borrarlo en el teléfono del cliente, así que solo se oculta en el chat del ERP (borrado lógico).
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS eliminado_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS eliminado_por TEXT;`;
  await sql`ALTER TABLE whatsapp_mensajes ADD COLUMN IF NOT EXISTS reaccion_cliente TEXT;`;
  // Motivo ESTRUCTURADO de un intento de recontacto (se elige a mano en el detalle de
  // "Ejecutivos WhatsApp"). La clave es el primer mensaje saliente del intento. Sin fila
  // = "Sin clasificar": no se infiere con IA.
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_recontacto_motivos (
      mensaje_id INTEGER PRIMARY KEY REFERENCES whatsapp_mensajes(id) ON DELETE CASCADE,
      motivo TEXT NOT NULL,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  // Origen del motivo: 'manual' (lo eligió una persona = confirmado) o 'ia' (sugerido por IA, no
  // confirmado). Una elección manual nunca se pisa con la IA.
  await sql`ALTER TABLE whatsapp_recontacto_motivos ADD COLUMN IF NOT EXISTS origen TEXT NOT NULL DEFAULT 'manual';`;
  await sql`ALTER TABLE whatsapp_recontacto_motivos ADD COLUMN IF NOT EXISTS confianza INTEGER;`;
  await sql`ALTER TABLE whatsapp_recontacto_motivos ADD COLUMN IF NOT EXISTS justificacion TEXT;`;

  // 1:1 con la conversación -> lo llena una futura integración de IA
  // (segunda fase, ver conversación con el usuario). Por ahora se puebla
  // con datos demo para poder mostrar la interfaz completa.
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_analisis_ia (
      conversacion_id INTEGER PRIMARY KEY REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      resumen TEXT,
      intencion TEXT,
      categoria TEXT,
      producto TEXT,
      marca TEXT,
      modelo TEXT,
      problema_cliente TEXT,
      especificaciones TEXT,
      probabilidad_compra INTEGER,
      resultado TEXT,
      motivo_perdida TEXT,
      sentimiento TEXT,
      calidad_atencion_score INTEGER,
      requiere_seguimiento BOOLEAN,
      observaciones TEXT,
      metadata JSONB,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Agregada después de la tabla original -> detalles técnicos sueltos que
  // el cliente menciona (ej. "65W USB-C", "20V 3.25A") y que el modelo del
  // notebook por sí solo no captura, sobre todo para cargadores (un mismo
  // cargador cubre muchos modelos; lo que distingue es conector/potencia,
  // no el modelo). Se usa para afinar la búsqueda en Shopify, ver
  // buscarProductoShopify en api/negocio.js.
  await sql`ALTER TABLE whatsapp_analisis_ia ADD COLUMN IF NOT EXISTS especificaciones TEXT;`;

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_ventas (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      contacto_id INTEGER NOT NULL REFERENCES whatsapp_contactos(id) ON DELETE CASCADE,
      pedido_externo TEXT,
      fecha_venta DATE,
      monto NUMERIC,
      margen NUMERIC,
      creado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_etiquetas (
      id SERIAL PRIMARY KEY,
      nombre TEXT UNIQUE NOT NULL
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_conversacion_etiquetas (
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      etiqueta_id INTEGER NOT NULL REFERENCES whatsapp_etiquetas(id) ON DELETE CASCADE,
      PRIMARY KEY (conversacion_id, etiqueta_id)
    );
  `;

  // Notas internas (rediseño bandeja de atención): texto visible solo para
  // el equipo, intercalado en el hilo por fecha pero NUNCA enviado al
  // cliente por WhatsApp -- a diferencia de whatsapp_mensajes, que son
  // siempre mensajes reales del protocolo (entrantes o salientes de
  // verdad). Tabla separada en vez de una columna/tipo dentro de
  // whatsapp_mensajes porque una nota no tiene whatsapp_message_id, no
  // tiene dirección in/out real, y sí necesita saber qué usuario del ERP
  // la escribió (algo que un mensaje real no registra hoy).
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_notas_internas (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      usuario_id INTEGER REFERENCES usuarios(id),
      texto TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_notas_conversacion ON whatsapp_notas_internas (conversacion_id);`;

  // Auditoría de cambios manuales (responsable, estado, etiquetas, venta,
  // seguimiento) -> ver punto 36 del pedido.
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_auditoria (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      usuario_email TEXT,
      accion TEXT,
      detalle TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_audit_conversacion ON whatsapp_auditoria (conversacion_id);`;

  // Parámetro configurable de "qué es una conversación nueva" (punto 22 del
  // pedido) -> una sola fila, igual que el resto de las tablas *_estado de
  // este proyecto.
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      horas_nueva_conversacion INTEGER NOT NULL DEFAULT 24
    );
  `;
  await sql`INSERT INTO whatsapp_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;

  // Idempotencia del webhook (punto 20 del pedido): Meta puede reenviar el
  // mismo evento -> se registra cada whatsapp_message_id ya procesado
  // ANTES de intentar insertarlo como mensaje (más simple que depender
  // solo del UNIQUE de whatsapp_mensajes, porque también hay que decidir
  // si abrir/reusar conversación antes de llegar a esa tabla).
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_webhook_eventos_procesados (
      whatsapp_message_id TEXT PRIMARY KEY,
      procesado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Órdenes de compra de Mercado Público / Compra Ágil (RUT 76.200.548-4,
// CodigoEmpresa 1295270 -- ver api/negocio.js) recibidas por IndexPro,
// cacheadas en Postgres -- la API pública de Mercado Público solo permite
// consultar "órdenes de compra por día" (no hay filtro por rango de fechas
// ni por proveedor+período), y tiene un rate limit agresivo (~1 solicitud
// cada 1.3s antes de responder 429), así que recorrer ~12-13 meses en vivo
// en cada carga de la página no es viable -> se sincroniza en tandas
// resumibles (mismo patrón que bsale_cotizaciones/analisis_compras, ver
// manejarSyncCompraAgil en api/negocio.js) y la página lee este cache.
// Una fila por orden de compra (código de OC único en todo Mercado
// Público) -- reprocesar el mismo día en una pasada posterior pisa la fila
// (ON CONFLICT DO UPDATE) en vez de duplicar, y de paso refresca el estado
// si una OC pasó de "Enviada" a "Aceptada"/"Recepción Conforme"/"Cancelada"
// entre una pasada y la siguiente.
export async function asegurarTablaCompraAgil(sql) { return unaVez('asegurarTablaCompraAgil', () => _asegurarTablaCompraAgil(sql)); }
async function _asegurarTablaCompraAgil(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS compra_agil_ordenes (
      codigo TEXT PRIMARY KEY,
      codigo_estado INTEGER,
      estado TEXT,
      nombre TEXT,
      organismo TEXT,
      total NUMERIC NOT NULL DEFAULT 0,
      fecha_envio TIMESTAMPTZ,
      fecha_aceptacion TIMESTAMPTZ,
      sincronizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_compra_agil_ordenes_fecha ON compra_agil_ordenes (fecha_envio);`;

  // Estado de la sincronización resumible: offset_actual recorre hacia
  // atrás un total de dias_totales días (hoy - offset), fecha por fecha.
  // Al llegar al final se marca ultima_pasada_completa_en y offset vuelve
  // a 0 -> el botón "Sincronizar ahora" (o el cron) simplemente se puede
  // volver a apretar más adelante para refrescar estados recientes y
  // extender la ventana un día más; no hace falta una fase separada de
  // "solo lo nuevo".
  await sql`
    CREATE TABLE IF NOT EXISTS compra_agil_sync_estado (
      id INTEGER PRIMARY KEY DEFAULT 1,
      offset_actual INTEGER NOT NULL DEFAULT 0,
      dias_totales INTEGER NOT NULL DEFAULT 400,
      ultima_pasada_completa_en TIMESTAMPTZ,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO compra_agil_sync_estado (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
  // Vínculo con la cotización de Bsale que corresponde a esta OC (si se
  // encontró una) -- ver vincularOrdenesCompraAgil en api/negocio.js. La
  // factura/boleta asociada NO se duplica acá: se lee encadenada desde
  // bsale_cotizaciones.documento_asociado_* (esa tabla ya la tiene, si la
  // cotización llegó a facturarse).
  await sql`ALTER TABLE compra_agil_ordenes ADD COLUMN IF NOT EXISTS cotizacion_vinculada_id INTEGER;`;
  // Vínculo DIRECTO con la factura/boleta real (analisis_compras) --
  // aparte del de arriba, porque la mayoría de las compras de Mercado
  // Público se facturan directo sin pasar nunca por una cotización de
  // Bsale (la "cotización" ya ocurrió en el portal de Mercado Público).
  // Si algún día se encuentran los dos vínculos para la misma OC, se
  // prefiere el encadenado por cotización al mostrar (más específico:
  // significa que SÍ hubo una cotización de por medio).
  await sql`ALTER TABLE compra_agil_ordenes ADD COLUMN IF NOT EXISTS factura_vinculada_id INTEGER;`;
  // Nombre de la persona de contacto del organismo comprador (Comprador.
  // NombreContacto en la API de Mercado Público) -- resultó ser la clave
  // real para vincular: al facturar en Bsale, IndexPro registra como
  // "cliente" al CONTACTO que hizo el pedido (ej. "Cinthia Brante
  // Tobar"), no al organismo ("I MUNICIPALIDAD DE OLMUE"), así que
  // comparar solo contra el nombre del organismo nunca encontraba nada
  // para casi ninguna OC real. Ver vincularOrdenesCompraAgil en
  // api/negocio.js.
  await sql`ALTER TABLE compra_agil_ordenes ADD COLUMN IF NOT EXISTS contacto_nombre TEXT;`;
}

// Exclusión permanente de un SKU de la lista "Comercial Dos Mundos (DM)"
// en Compras -- pedido del usuario: un producto que se detecta ahí por
// error (ej. una recepción vieja mal identificada) no debe volver a
// aparecer aunque se presione "Analizar" de nuevo. Tabla propia (no
// ventas_sku_excluidos) porque es un concepto distinto: esa otra tabla es
// sobre tendencia de ventas (Análisis), esta es sobre "esto no es
// realmente un producto de DM" (Compras) -- mismo criterio de una tabla
// dedicada por lista que ya usan analisis_excluidos/indexpro_excluidos.
export async function asegurarTablaComprasDMExcluidos(sql) { return unaVez('asegurarTablaComprasDMExcluidos', () => _asegurarTablaComprasDMExcluidos(sql)); }
async function _asegurarTablaComprasDMExcluidos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS compras_dm_excluidos (
      sku TEXT PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Mismo criterio que compras_dm_excluidos, pero para la tabla "Recomendación
// de compra con presupuesto" -- pedido del usuario: un producto eliminado
// ahí no debe volver a aparecer aunque se recalcule la recomendación de
// nuevo. Tabla propia porque es otra lista distinta (esta compite por
// presupuesto contra el catálogo completo, no solo DM).
export async function asegurarTablaRecomendacionCompraExcluidos(sql) { return unaVez('asegurarTablaRecomendacionCompraExcluidos', () => _asegurarTablaRecomendacionCompraExcluidos(sql)); }
async function _asegurarTablaRecomendacionCompraExcluidos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS recomendacion_compra_excluidos (
      sku TEXT PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Mismo criterio que compras_dm_excluidos, pero para el módulo "Compras
// Intcomex" -- pedido del usuario. A diferencia de DM, el proveedor
// "Intcomex" ya se identifica en bsale-sku-report.js (texto de recepción
// que calza /intcomex/i), así que este módulo no necesita su propio
// regex/whitelist de categorías: solo filtra por s.proveedor === 'Intcomex'.
export async function asegurarTablaComprasIntcomexExcluidos(sql) { return unaVez('asegurarTablaComprasIntcomexExcluidos', () => _asegurarTablaComprasIntcomexExcluidos(sql)); }
async function _asegurarTablaComprasIntcomexExcluidos(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS compras_intcomex_excluidos (
      sku TEXT PRIMARY KEY,
      excluido_por TEXT,
      excluido_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Proveedor asignado a mano a un SKU en el Catálogo completo de Compras ('DM' o 'Intcomex'): el producto entra a esa lista de compras aunque la
// detección automática (texto de la última recepción en Bsale) no lo haya identificado, y manda sobre la detección y sobre las exclusiones.
export async function asegurarTablaComprasProveedorAsignado(sql) { return unaVez('asegurarTablaComprasProveedorAsignado', () => _asegurarTablaComprasProveedorAsignado(sql)); }
async function _asegurarTablaComprasProveedorAsignado(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS compras_proveedor_asignado (
      sku TEXT PRIMARY KEY,
      proveedor TEXT NOT NULL,
      asignado_por TEXT,
      asignado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Módulo "Comparativa de proveedores" en Compras (Coimco vs Laptop Center,
// pensado desde el diseño para N proveedores) -- pedido del usuario: hoy
// manda el mismo pedido a ambos proveedores a mano y decide a quién
// comprarle cada línea según precio neto + stock. Ver comparadorProveedores
// en lib/comparadorProveedores.js para la lógica de comparación/equivalencia;
// acá solo el esquema.
//
// No hay tabla PRODUCTS propia: el catálogo interno ya vive en Bsale
// (datosSkus en compras.html, vía bsale-sku-report) -- comparador_solicitud_items
// referencia el SKU cuando existe, pero además guarda nombre/especificaciones
// en texto porque un pedido puede incluir specs (voltaje, conector, modelo de
// panel) que Bsale no registra.
//
// Tampoco hay tabla de historial de precios aparte: comparador_cotizacion_items
// ya queda con fecha (vía comparador_cotizaciones.fecha) por cada vez que se
// carga una cotización, así que el historial por SKU es una consulta sobre
// esa misma tabla, no una tabla nueva.
export async function asegurarTablaComparadorCompras(sql) { return unaVez('asegurarTablaComparadorCompras', () => _asegurarTablaComparadorCompras(sql)); }
async function _asegurarTablaComparadorCompras(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_proveedores (
      id SERIAL PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE,
      contacto TEXT,
      email TEXT,
      telefono TEXT,
      dias_entrega INTEGER,
      notas TEXT,
      activo BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Semilla inicial -- el diseño soporta N proveedores (ver 15 en el pedido
  // del usuario), pero hoy solo se usan estos dos.
  await sql`INSERT INTO comparador_proveedores (nombre) VALUES ('Coimco'), ('Laptop Center') ON CONFLICT (nombre) DO NOTHING;`;

  await sql`
    CREATE TABLE IF NOT EXISTS comparador_solicitudes (
      id SERIAL PRIMARY KEY,
      nombre TEXT,
      estado TEXT NOT NULL DEFAULT 'abierta',
      creado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS comparador_solicitud_items (
      id SERIAL PRIMARY KEY,
      solicitud_id INTEGER NOT NULL REFERENCES comparador_solicitudes(id) ON DELETE CASCADE,
      sku TEXT,
      nombre TEXT NOT NULL,
      cantidad NUMERIC NOT NULL DEFAULT 1,
      especificaciones JSONB,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;

  // origen: 'manual' | 'imagen' | 'excel'. imagen_origen guarda la foto tal
  // cual se subió (data URL, mismo patrón que reportes_error.imagen) -- solo
  // para poder auditar de dónde salió un precio si algo se leyó mal.
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_cotizaciones (
      id SERIAL PRIMARY KEY,
      solicitud_id INTEGER NOT NULL REFERENCES comparador_solicitudes(id) ON DELETE CASCADE,
      proveedor_id INTEGER NOT NULL REFERENCES comparador_proveedores(id),
      origen TEXT NOT NULL DEFAULT 'manual',
      imagen_origen TEXT,
      fecha TIMESTAMPTZ DEFAULT now(),
      creado_por TEXT
    );
  `;

  // estado_stock: 'disponible' | 'sin_stock' | 'parcial' | 'por_confirmar'.
  // confianza_equivalencia se calcula al comparar (ver comparadorProveedores)
  // y se guarda acá para no tener que recalcularla cada vez que se lista.
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_cotizacion_items (
      id SERIAL PRIMARY KEY,
      cotizacion_id INTEGER NOT NULL REFERENCES comparador_cotizaciones(id) ON DELETE CASCADE,
      solicitud_item_id INTEGER REFERENCES comparador_solicitud_items(id),
      codigo_proveedor TEXT,
      descripcion TEXT,
      cantidad_disponible NUMERIC,
      estado_stock TEXT NOT NULL DEFAULT 'por_confirmar',
      precio_neto NUMERIC,
      dias_entrega INTEGER,
      observaciones TEXT,
      confianza_equivalencia TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;

  // Solo existe una fila acá cuando una persona CAMBIÓ manualmente el
  // proveedor recomendado por el sistema (punto 17 del pedido) -- si no hay
  // fila, se usa la recomendación automática calculada en vivo. Así el
  // override queda explícito y separado del cálculo, y nunca queda
  // "perdido" dentro de un total recalculado.
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_decisiones (
      id SERIAL PRIMARY KEY,
      solicitud_item_id INTEGER NOT NULL UNIQUE REFERENCES comparador_solicitud_items(id) ON DELETE CASCADE,
      proveedor_seleccionado_id INTEGER NOT NULL REFERENCES comparador_proveedores(id),
      motivo_ajuste TEXT NOT NULL,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;

  // Memoria permanente de equivalencias confirmadas a mano ("el código X de
  // Laptop Center ES este producto") -- una vez confirmada, no hace falta
  // volver a adivinar la equivalencia la próxima vez que llegue una
  // cotización con el mismo código de ese proveedor.
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_sku_mapa (
      id SERIAL PRIMARY KEY,
      proveedor_id INTEGER NOT NULL REFERENCES comparador_proveedores(id),
      codigo_proveedor TEXT NOT NULL,
      solicitud_item_nombre TEXT NOT NULL,
      confirmado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE(proveedor_id, codigo_proveedor, solicitud_item_nombre)
    );
  `;

  // Fila única (mismo patrón que saldo_bci) -- "umbral de ahorro mínimo"
  // (punto 7 del pedido): si el ahorro del proveedor más barato es menor a
  // esto, se marca "revisar conveniencia" en vez de recomendarlo directo.
  await sql`
    CREATE TABLE IF NOT EXISTS comparador_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      umbral_ahorro_minimo NUMERIC NOT NULL DEFAULT 1000,
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  await sql`INSERT INTO comparador_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// ---------- Productos en tránsito (envíos desde proveedores, ej. China) ----------
// Carga 100% manual (pedido del usuario) -- no hay integración con
// CargoWise ni ningún otro sistema de tracking; alguien revisa el estado
// del envío ahí y lo transcribe acá. "productos" queda como JSONB (no una
// tabla aparte) porque es el detalle de la carga (SKU/nombre/cantidad),
// prácticamente fijo una vez creado el envío -- no se edita línea por
// línea como sí ocurre con comparador_solicitud_items. "eventos" SÍ es
// tabla aparte porque se van agregando de a uno a medida que avanza el
// envío (mismo patrón que el historial de seguimiento de una naviera).
export async function asegurarTablaProductosTransito(sql) { return unaVez('asegurarTablaProductosTransito', () => _asegurarTablaProductosTransito(sql)); }
async function _asegurarTablaProductosTransito(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS productos_transito_envios (
      id SERIAL PRIMARY KEY,
      referencia TEXT NOT NULL,
      contenedor TEXT,
      house_bill TEXT,
      total_bultos INTEGER,
      peso_kg NUMERIC,
      service_level TEXT,
      puerto_origen TEXT,
      puerto_destino TEXT,
      modo_contenedor TEXT,
      buque TEXT,
      voyage TEXT,
      estado TEXT NOT NULL DEFAULT 'en_transito',
      fecha_salida DATE,
      fecha_eta DATE,
      productos JSONB NOT NULL DEFAULT '[]',
      creado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      actualizado_en TIMESTAMPTZ DEFAULT now()
    );
  `;
  // Tipo de transporte del envío: 'maritimo' o 'aereo'. Reemplaza al "service level" en el formulario nuevo; ese campo, el N° de contenedor, el house bill,
  // el modo de contenedor y el buque ya no se piden, pero los envíos anteriores conservan lo que tenían guardado.
  await sql`ALTER TABLE productos_transito_envios ADD COLUMN IF NOT EXISTS tipo_transporte TEXT;`;
  // Cuándo se avisó por correo que la carga viene en camino o se está preparando (una sola vez por envío).
  await sql`ALTER TABLE productos_transito_envios ADD COLUMN IF NOT EXISTS notificado_en TIMESTAMPTZ;`;
  await sql`
    CREATE TABLE IF NOT EXISTS productos_transito_eventos (
      id SERIAL PRIMARY KEY,
      envio_id INTEGER NOT NULL REFERENCES productos_transito_envios(id) ON DELETE CASCADE,
      titulo TEXT NOT NULL,
      fecha TIMESTAMPTZ NOT NULL DEFAULT now(),
      creado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `;
}

// Preferencias de vista por usuario (filtros por defecto, columnas
// visibles, búsquedas guardadas, etc.), pensadas para que cada página las
// use como quiera: "pagina" identifica el HTML (ej. "compras") y "clave"
// identifica QUÉ parte de esa página es (ej. "catalogo-completo"), para
// poder guardar varias preferencias independientes dentro de una misma
// página sin que se pisen entre sí. "valor" es JSONB de forma libre --
// cada página define su propia forma (ej. {categoria, busqueda, urgencia})
// y la lee con un default, así un cambio de forma futuro no rompe lo ya
// guardado (los campos que no vengan simplemente quedan en su default).
export async function asegurarTablaPreferenciasUsuario(sql) { return unaVez('asegurarTablaPreferenciasUsuario', () => _asegurarTablaPreferenciasUsuario(sql)); }
async function _asegurarTablaPreferenciasUsuario(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS preferencias_usuario (
      usuario_email TEXT NOT NULL,
      pagina TEXT NOT NULL,
      clave TEXT NOT NULL,
      valor JSONB NOT NULL,
      actualizado_en TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (usuario_email, pagina, clave)
    );
  `;
}

// Pedido del usuario: un solo lugar (página Usuarios) para administrar quién
// recibe CADA notificación por correo del sistema (antes cada cron tenía su
// propia lista de emails fija en el código -- ver TIPOS_NOTIFICACION en
// api/negocio.js para el registro de tipos conocidos) y con qué frecuencia
// se manda. "tipo" es el id de texto del tipo de notificación (ej.
// "alertas-sitio-web"), no una tabla aparte -- la lista de tipos vive en el
// código, no en la base, porque agregar un tipo nuevo siempre implica
// escribir el código que arma ese reporte.
export async function asegurarTablaNotificaciones(sql) { return unaVez('asegurarTablaNotificaciones', () => _asegurarTablaNotificaciones(sql)); }
async function _asegurarTablaNotificaciones(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS notificaciones_config (
      tipo TEXT PRIMARY KEY,
      frecuencia TEXT NOT NULL DEFAULT 'diaria' CHECK (frecuencia IN ('diaria','semanal')),
      dia_semana INTEGER CHECK (dia_semana BETWEEN 0 AND 6), -- 0=domingo..6=sábado, solo aplica si frecuencia='semanal'
      activa BOOLEAN NOT NULL DEFAULT true,
      ultimo_envio_en TIMESTAMPTZ
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS notificaciones_suscriptores (
      id SERIAL PRIMARY KEY,
      tipo TEXT NOT NULL,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (tipo, usuario_id)
    );
  `;
  // Último correo enviado de cada notificación (asunto y HTML), para la miniatura de Usuarios > Notificaciones. Se guarda al marcar el envío
  // (marcarNotificacionEnviada); los envíos de prueba no lo reemplazan.
  await sql`ALTER TABLE notificaciones_config ADD COLUMN IF NOT EXISTS ultimo_asunto TEXT;`;
  await sql`ALTER TABLE notificaciones_config ADD COLUMN IF NOT EXISTS ultimo_html TEXT;`;
  // Texto del resumen diario de cambios (una fila por día) -- ver lib/resumen-cambios.js.
  await sql`
    CREATE TABLE IF NOT EXISTS resumen_cambios (
      fecha DATE PRIMARY KEY,
      contenido TEXT NOT NULL,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      enviado_en TIMESTAMPTZ
    );
  `;
  // Ids de los cambios (cambios_registro) que se incluyeron al generar el resumen: al enviarlo quedan marcados como enviados y no vuelven a salir.
  await sql`ALTER TABLE resumen_cambios ADD COLUMN IF NOT EXISTS cambios_ids INTEGER[];`;
}

// Presupuesto de Gemini (lib/gemini-presupuesto.js): consumo por día/modelo/área y el saldo o presupuesto que anota el administrador.
export async function asegurarTablasGemini(sql) { return unaVez('asegurarTablasGemini', () => _asegurarTablasGemini(sql)); }
async function _asegurarTablasGemini(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS gemini_uso_diario (
      dia DATE NOT NULL,
      modelo TEXT NOT NULL,
      area TEXT NOT NULL,
      llamadas INTEGER NOT NULL DEFAULT 0,
      tokens_entrada BIGINT NOT NULL DEFAULT 0,
      tokens_salida BIGINT NOT NULL DEFAULT 0,
      costo_usd NUMERIC(14,6) NOT NULL DEFAULT 0,
      PRIMARY KEY (dia, modelo, area)
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS gemini_presupuesto (
      id INTEGER PRIMARY KEY,
      tipo TEXT NOT NULL DEFAULT 'prepago',
      monto_usd NUMERIC(14,2),
      umbral_pct INTEGER NOT NULL DEFAULT 20,
      gastado_usd NUMERIC(14,6) NOT NULL DEFAULT 0,
      periodo TEXT,
      desde TIMESTAMPTZ,
      nivel_avisado INTEGER NOT NULL DEFAULT 0,
      sin_saldo_en TIMESTAMPTZ,
      sin_saldo_detalle TEXT,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ
    );
  `;
  await sql`INSERT INTO gemini_presupuesto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
}

// Bot de WhatsApp fuera de horario (fase 1, modo sombra). Una sola fila de configuración + los borradores que redacta la IA, con
// lo necesario para medir cuánto sirven (cuántos se usan tal cual, cuántos se editan, cuántos se descartan) y qué costaron en tokens.
export async function asegurarTablaWhatsappBot(sql) { return unaVez('asegurarTablaWhatsappBot', () => _asegurarTablaWhatsappBot(sql)); }
async function _asegurarTablaWhatsappBot(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_bot_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      modo TEXT NOT NULL DEFAULT 'sombra',
      horario JSONB,
      conocimiento TEXT,
      actualizado_por TEXT,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`INSERT INTO whatsapp_bot_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`;
  // Panel de entrenamiento: tono y reglas propias del negocio, y el saludo de bienvenida (primera respuesta) con su regla de cuándo aplica.
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS tono TEXT;`;
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS reglas_extra TEXT;`;
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS saludo_activo BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS saludo_cuando TEXT NOT NULL DEFAULT 'fuera_horario';`;
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS saludo_texto TEXT;`;
  // Modo prueba (envío automático solo a estos números) y tope diario de respuestas automáticas.
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS numeros_prueba JSONB;`;
  await sql`ALTER TABLE whatsapp_bot_config ADD COLUMN IF NOT EXISTS tope_diario INTEGER NOT NULL DEFAULT 30;`;
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_bot_borradores (
      id SERIAL PRIMARY KEY,
      conversacion_id INTEGER NOT NULL REFERENCES whatsapp_conversaciones(id) ON DELETE CASCADE,
      mensaje_cliente_id INTEGER,
      mensaje_cliente_en TIMESTAMPTZ,
      texto TEXT NOT NULL,
      confianza TEXT,
      escalar BOOLEAN NOT NULL DEFAULT false,
      motivo_escalamiento TEXT,
      resumen TEXT,
      alertas JSONB,
      productos JSONB,
      modelo_ia TEXT,
      tokens_entrada INTEGER,
      tokens_salida INTEGER,
      origen TEXT NOT NULL DEFAULT 'manual',
      estado TEXT NOT NULL DEFAULT 'pendiente',
      texto_final TEXT,
      resuelto_por TEXT,
      resuelto_en TIMESTAMPTZ,
      creado_por TEXT,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_bot_borradores_conv ON whatsapp_bot_borradores (conversacion_id, creado_en DESC);`;
  // Etapa comercial y datos de la solicitud que el bot dedujo en cada borrador (paso 3).
  await sql`ALTER TABLE whatsapp_bot_borradores ADD COLUMN IF NOT EXISTS etapa TEXT;`;
  await sql`ALTER TABLE whatsapp_bot_borradores ADD COLUMN IF NOT EXISTS solicitud JSONB;`;
  // Pedidos que el bot consultó en Shopify para armar el borrador (solo número, si se verificó y si tenía seguimiento: nunca datos personales). Sirve de auditoría.
  await sql`ALTER TABLE whatsapp_bot_borradores ADD COLUMN IF NOT EXISTS consultas_pedido JSONB;`;
  // Qué pasó con un borrador del envío automático: «enviado» o el motivo por el que se dejó pendiente (para depurar y auditar).
  await sql`ALTER TABLE whatsapp_bot_borradores ADD COLUMN IF NOT EXISTS auto_resultado TEXT;`;
}

// Leads que llegan por los formularios de indexscale.cl (WordPress los reenvía
// a ?recurso=indexscale-lead-web-registrar con la clave INDEXSCALE_LEADS_KEY).
// wp_id = id del lead en WordPress: hace idempotente el reenvío (un reintento
// no duplica). Guarda la atribución (utm_* y gclid) para saber qué leads
// vienen de Google Ads.
export async function asegurarTablaIndexscaleLeadsWeb(sql) { return unaVez('asegurarTablaIndexscaleLeadsWeb', () => _asegurarTablaIndexscaleLeadsWeb(sql)); }
async function _asegurarTablaIndexscaleLeadsWeb(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS indexscale_leads_web (
      id SERIAL PRIMARY KEY,
      wp_id INTEGER UNIQUE,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      tipo TEXT,
      nombre TEXT,
      empresa TEXT,
      email TEXT,
      telefono TEXT,
      preferencia_contacto TEXT,
      pagina_origen TEXT,
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      utm_term TEXT,
      gclid TEXT,
      referrer TEXT,
      mensaje TEXT,
      datos JSONB,
      estado TEXT NOT NULL DEFAULT 'nuevo',
      notas TEXT,
      atendido_por TEXT,
      atendido_en TIMESTAMPTZ
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_indexscale_leads_web_creado ON indexscale_leads_web (creado_en DESC);`;
  // Lápida de los leads borrados a mano: un reintento de WordPress (o un reenvío) no debe resucitar un lead que alguien eliminó.
  await sql`CREATE TABLE IF NOT EXISTS indexscale_leads_web_eliminados (wp_id INTEGER PRIMARY KEY, eliminado_en TIMESTAMPTZ NOT NULL DEFAULT now(), eliminado_por TEXT);`;
}

// Comparativo de ventas entre dos meses (ej. octubre 2025 vs octubre 2026). bsale_ventas_sku solo guarda 12 meses y se limpia en cada pasada,
// así que el mes del año anterior se pierde: estas tablas guardan aparte las líneas de venta de los meses que se comparan, más el catálogo de Bsale
// (categoría de cada SKU = tipo de producto). Todo es idempotente: una fila por (documento, sku), reprocesar un documento la pisa.
export async function asegurarTablaComparativoVentas(sql) { return unaVez('asegurarTablaComparativoVentas', () => _asegurarTablaComparativoVentas(sql)); }
async function _asegurarTablaComparativoVentas(sql) {
  await sql`CREATE TABLE IF NOT EXISTS comparativo_estado (
    clave TEXT PRIMARY KEY, offset_a INTEGER NOT NULL DEFAULT 0, offset_b INTEGER NOT NULL DEFAULT 0,
    total_a INTEGER, total_b INTEGER, completo BOOLEAN NOT NULL DEFAULT false, actualizado_en TIMESTAMPTZ DEFAULT now()
  );`;
  await sql`CREATE TABLE IF NOT EXISTS comparativo_tipos (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL);`;
  await sql`CREATE TABLE IF NOT EXISTS comparativo_productos (id INTEGER PRIMARY KEY, nombre TEXT, tipo_id INTEGER, es_servicio BOOLEAN NOT NULL DEFAULT false);`;
  await sql`CREATE TABLE IF NOT EXISTS comparativo_catalogo (sku TEXT PRIMARY KEY, producto_id INTEGER);`;
  await sql`ALTER TABLE comparativo_catalogo ADD COLUMN IF NOT EXISTS variante_id INTEGER;`;
  // Costo de cada SKU según Bsale (variants/{id}/costs): costo promedio y el costo de cada recepción de mercadería (historial: [{ f: fecha, c: costo }]), para estimar el margen de cada mes.
  await sql`CREATE TABLE IF NOT EXISTS comparativo_costos (sku TEXT PRIMARY KEY, variante_id INTEGER, promedio NUMERIC, historial JSONB NOT NULL DEFAULT '[]'::jsonb, sin_costo BOOLEAN NOT NULL DEFAULT false, leido_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  // Marca asignada a mano a un SKU desde el Comparativo de ventas (Bsale no tiene campo de marca); manda sobre la detectada por el nombre.
  await sql`CREATE TABLE IF NOT EXISTS comparativo_marcas_sku (sku TEXT PRIMARY KEY, marca TEXT NOT NULL, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS comparativo_lineas (
    documento_id INTEGER NOT NULL, sku TEXT NOT NULL, periodo TEXT NOT NULL, fecha DATE NOT NULL, nombre TEXT,
    cantidad NUMERIC NOT NULL DEFAULT 0, monto NUMERIC NOT NULL DEFAULT 0, PRIMARY KEY (documento_id, sku)
  );`;
  await sql`CREATE INDEX IF NOT EXISTS idx_comparativo_lineas_periodo ON comparativo_lineas (periodo, fecha);`;
}

// Stock histórico (Compras): cuánto stock hubo cada día de los últimos 24 meses. Bsale solo informa el stock de HOY, así que el pasado se reconstruye hacia atrás:
// stock del día anterior = stock del día + ventas + consumos − recepciones (las ventas salen de comparativo_lineas, ver asegurarTablaComparativoVentas).
// Estas tablas guardan lo que falta: las recepciones y consumos de mercadería de Bsale, el stock actual por bodega y, desde que corre la página, una foto REAL de cada día.
export async function asegurarTablaStockHistorico(sql) { return unaVez('asegurarTablaStockHistorico', () => _asegurarTablaStockHistorico(sql)); }
async function _asegurarTablaStockHistorico(sql) {
  // Una fila por (movimiento, variante): una recepción o consumo puede traer la misma variante en dos líneas, se suman. tipo = 'recepcion' | 'consumo'.
  // Las notas de crédito también llegan como recepción (devuelven stock), por eso entran todas.
  await sql`CREATE TABLE IF NOT EXISTS stock_hist_mov (
    tipo TEXT NOT NULL, mov_id INTEGER NOT NULL, variante_id INTEGER NOT NULL, fecha DATE NOT NULL, cantidad NUMERIC NOT NULL DEFAULT 0,
    PRIMARY KEY (tipo, mov_id, variante_id)
  );`;
  await sql`CREATE INDEX IF NOT EXISTS idx_stock_hist_mov_fecha ON stock_hist_mov (fecha);`;
  // Stock actual tal como lo informa Bsale: un registro por variante y bodega (stock_id de Bsale). Se suma por SKU al leer. leido_en distingue la pasada vigente.
  await sql`CREATE TABLE IF NOT EXISTS stock_hist_actual (
    stock_id INTEGER PRIMARY KEY, sku TEXT NOT NULL, variante_id INTEGER, cantidad NUMERIC NOT NULL DEFAULT 0, leido_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE INDEX IF NOT EXISTS idx_stock_hist_actual_sku ON stock_hist_actual (sku);`;
  // Foto real del stock de cada día (solo SKU con stock distinto de 0; si el día está en stock_hist_snapshot_dias, un SKU que no aparece tenía 0).
  await sql`CREATE TABLE IF NOT EXISTS stock_hist_snapshot (fecha DATE NOT NULL, sku TEXT NOT NULL, stock NUMERIC NOT NULL, PRIMARY KEY (fecha, sku));`;
  await sql`CREATE TABLE IF NOT EXISTS stock_hist_snapshot_dias (fecha DATE PRIMARY KEY, skus INTEGER NOT NULL DEFAULT 0, unidades NUMERIC NOT NULL DEFAULT 0, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS stock_hist_config (clave TEXT PRIMARY KEY, valor TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
}

// Contabilidad (Finanzas), primera versión: facturas de compra (DTE recibidos) que Bsale guarda como "documentos de terceros", y la categoría que se le da a cada proveedor.
// periodo = año-mes del libro de compras (los campos year/month de Bsale), no la fecha de emisión. clave = RUT del proveedor (o su nombre si el documento no trae RUT).
export async function asegurarTablaContabilidad(sql) { return unaVez('asegurarTablaContabilidad', () => _asegurarTablaContabilidad(sql)); }
async function _asegurarTablaContabilidad(sql) {
  await sql`CREATE TABLE IF NOT EXISTS contabilidad_dte (
    id INTEGER PRIMARY KEY, clave TEXT NOT NULL, rut TEXT, proveedor TEXT NOT NULL, numero TEXT, codigo_sii TEXT, fecha DATE, periodo TEXT NOT NULL,
    neto NUMERIC NOT NULL DEFAULT 0, exento NUMERIC NOT NULL DEFAULT 0, iva NUMERIC NOT NULL DEFAULT 0, total NUMERIC NOT NULL DEFAULT 0,
    anulado BOOLEAN NOT NULL DEFAULT false, incluir BOOLEAN NOT NULL DEFAULT true, url_pdf TEXT, sincronizado_en TIMESTAMPTZ DEFAULT now()
  );`;
  await sql`CREATE INDEX IF NOT EXISTS idx_contabilidad_dte_periodo ON contabilidad_dte (periodo, fecha);`;
  await sql`CREATE TABLE IF NOT EXISTS contabilidad_proveedores (
    clave TEXT PRIMARY KEY, nombre TEXT, categoria TEXT NOT NULL, detalle TEXT, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
}

// Insumos de Servicio Técnico: relevancia (uso diario / uso ocasional / no se utiliza), comentario y "eliminado". Los insumos mismos viven en Bsale (categoría "Insumos");
// "eliminado" los saca para siempre de la lista del ERP (no borra nada de Bsale) y se guarda quién y cuándo, como registro.
export async function asegurarTablaInsumosSt(sql) { return unaVez('asegurarTablaInsumosSt', () => _asegurarTablaInsumosSt(sql)); }
async function _asegurarTablaInsumosSt(sql) {
  await sql`CREATE TABLE IF NOT EXISTS insumos_st_config (
    sku TEXT PRIMARY KEY, relevancia TEXT, comentario TEXT, eliminado BOOLEAN NOT NULL DEFAULT false, eliminado_por TEXT, eliminado_en TIMESTAMPTZ,
    actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  // Stock crítico: lo marca quien usa el insumo (Servicio Técnico), con las unidades que sugiere comprar; al marcarlo sale un aviso por correo (notificación 'insumos-stock-critico').
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS stock_critico BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS sugerencia_compra INTEGER;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS critico_por TEXT;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS critico_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS critico_avisado_en TIMESTAMPTZ;`;
  // Aviso agrupado: cada cambio queda "pendiente" y sale UN solo correo con todos los pendientes cuando pasan 15 min sin cambios nuevos.
  // aviso_actualizacion = el insumo ya se había avisado y solo cambió la sugerencia; aviso_contexto = datos del insumo que manda la página (nombre, stock, proveedor…).
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS aviso_pendiente BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS aviso_pendiente_primero_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS aviso_pendiente_en TIMESTAMPTZ;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS aviso_actualizacion BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS aviso_contexto JSONB;`;
  // Compra: quien compra marca "comprado" y la fecha estimada de llegada; el técnico ve que viene en camino.
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS comprado BOOLEAN NOT NULL DEFAULT false;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS llegada_estimada DATE;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS comprado_por TEXT;`;
  await sql`ALTER TABLE insumos_st_config ADD COLUMN IF NOT EXISTS comprado_en TIMESTAMPTZ;`;
}

// Electrónica > Herramientas: avance de compra de cada herramienta del catálogo (lib/electronica-herramientas-datos.js). Una fila por herramienta (n = su número en el catálogo);
// sin fila = «estado inicial» del catálogo. estado: pendiente | cotizando | comprada | la_tiene. El precio solo lo ve y lo registra un administrador.
export async function asegurarTablaElectronicaHerramientas(sql) { return unaVez('asegurarTablaElectronicaHerramientas', () => _asegurarTablaElectronicaHerramientas(sql)); }
async function _asegurarTablaElectronicaHerramientas(sql) {
  await sql`CREATE TABLE IF NOT EXISTS electronica_herramientas (
    n INTEGER PRIMARY KEY, estado TEXT NOT NULL, precio_clp NUMERIC, nota TEXT, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
}

// Reclutamiento (Electrónica > Postulantes): postulantes de Indeed, configuración de la agenda, bloqueos de espacios y reservas de entrevista. Datos personales: solo admin
// (ver api/negocio.js ?recurso=reclutamiento); la agenda pública usa el token de cada postulante (?recurso=agenda-publica). Lógica pura: lib/reclutamiento.js.
export async function asegurarTablaReclutamiento(sql) { return unaVez('asegurarTablaReclutamiento', () => _asegurarTablaReclutamiento(sql)); }
async function _asegurarTablaReclutamiento(sql) {
  await sql`CREATE TABLE IF NOT EXISTS reclutamiento_postulantes (
    id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, nombre TEXT NOT NULL, email TEXT, telefono TEXT, ubicacion TEXT, cargo TEXT, origen TEXT NOT NULL DEFAULT 'Indeed',
    indeed_id TEXT UNIQUE, url_perfil TEXT, fecha_postulacion DATE, estado_indeed TEXT, respuestas JSONB, resumen TEXT, notas TEXT,
    estado TEXT NOT NULL DEFAULT 'nuevo', creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE TABLE IF NOT EXISTS reclutamiento_config (id INTEGER PRIMARY KEY, config JSONB NOT NULL, actualizado_por TEXT, actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS reclutamiento_bloqueos (inicio TIMESTAMPTZ PRIMARY KEY, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS reclutamiento_reservas (
    id SERIAL PRIMARY KEY, postulante_id INTEGER NOT NULL REFERENCES reclutamiento_postulantes(id) ON DELETE CASCADE, inicio TIMESTAMPTZ NOT NULL, fin TIMESTAMPTZ NOT NULL,
    estado TEXT NOT NULL DEFAULT 'confirmada', creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), cancelado_en TIMESTAMPTZ, cancelado_por TEXT
  );`;
  // Un espacio solo puede tener una reserva confirmada, y cada postulante una sola: el servidor lo hace valer aunque dos personas reserven a la vez.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_reclutamiento_reserva_inicio ON reclutamiento_reservas (inicio) WHERE estado = 'confirmada';`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_reclutamiento_reserva_postulante ON reclutamiento_reservas (postulante_id) WHERE estado = 'confirmada';`;
  // Enlace de la videollamada de ESA entrevista (cada Meet es distinto); si falta, se usa el enlace general de la configuración.
  await sql`ALTER TABLE reclutamiento_reservas ADD COLUMN IF NOT EXISTS enlace_video TEXT;`;
  // Guion de entrevista propuesto para cada postulante (ver normalizarEntrevista en lib/reclutamiento.js).
  await sql`ALTER TABLE reclutamiento_postulantes ADD COLUMN IF NOT EXISTS entrevista JSONB;`;
  // Espacios que el administrador ofrece aunque estén dentro del plazo de anticipación (por ejemplo, el día siguiente).
  await sql`CREATE TABLE IF NOT EXISTS reclutamiento_habilitados (inicio TIMESTAMPTZ PRIMARY KEY, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());`;
}

// Módulo de Mailing (reemplazo de Zoho Campaigns, envío por Amazon SES). Especificación: docs/mailing/MAILING_MODULE.md; esquema de referencia: docs/mailing/schema.sql.
// Prefijo mk_ para no chocar con las tablas del ERP. Todo idempotente (IF NOT EXISTS / bloques DO) porque corre desde unaVez en cada instancia.
// Diferencias con docs/mailing/schema.sql: enums creados con bloque DO (CREATE TYPE no admite IF NOT EXISTS), índices con nombre,
// sin pgcrypto (gen_random_uuid es nativo desde Postgres 13), mk_events.event_key (único, evita contar dos veces un evento que SNS reentrega)
// e índice de reclamo de lotes en mk_sends (campaign_id, status, queued_at). queued_at hace de «arriendo» del reclamo (ver lib/mailing/worker.js).
export async function asegurarTablasMailing(sql) { return unaVez('asegurarTablasMailing', () => _asegurarTablasMailing(sql)); }
async function _asegurarTablasMailing(sql) {
  await sql`CREATE EXTENSION IF NOT EXISTS citext;`;
  await sql`DO $$ BEGIN CREATE TYPE mk_contact_status AS ENUM ('subscribed','unsubscribed','bounced','complained','pending'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;
  await sql`DO $$ BEGIN CREATE TYPE mk_campaign_status AS ENUM ('draft','scheduled','sending','paused','sent','cancelled','failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;
  await sql`DO $$ BEGIN CREATE TYPE mk_send_status AS ENUM ('queued','sent','delivered','bounced','complained','failed','suppressed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;
  await sql`DO $$ BEGIN CREATE TYPE mk_event_type AS ENUM ('send','delivery','bounce','complaint','open','click','reject','rendering_failure','delivery_delay'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;

  await sql`CREATE TABLE IF NOT EXISTS mk_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email CITEXT NOT NULL UNIQUE,
    first_name TEXT, last_name TEXT, company_name TEXT, company_rut TEXT,
    business_line TEXT CHECK (business_line IN ('indexstore','indexpro','fonoip')),
    source TEXT NOT NULL DEFAULT 'manual',
    bsale_client_id BIGINT, shopify_customer_id BIGINT,
    tags TEXT[] NOT NULL DEFAULT '{}',
    attributes JSONB NOT NULL DEFAULT '{}',
    status mk_contact_status NOT NULL DEFAULT 'subscribed',
    consent_source TEXT, consent_at TIMESTAMPTZ, unsubscribed_at TIMESTAMPTZ,
    last_sent_at TIMESTAMPTZ, last_open_at TIMESTAMPTZ, last_click_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE INDEX IF NOT EXISTS mk_contacts_status_idx ON mk_contacts (status);`;
  await sql`CREATE INDEX IF NOT EXISTS mk_contacts_tags_idx ON mk_contacts USING gin (tags);`;
  await sql`CREATE INDEX IF NOT EXISTS mk_contacts_attributes_idx ON mk_contacts USING gin (attributes jsonb_path_ops);`;
  await sql`CREATE INDEX IF NOT EXISTS mk_contacts_bsale_idx ON mk_contacts (bsale_client_id);`;
  await sql`CREATE INDEX IF NOT EXISTS mk_contacts_shopify_idx ON mk_contacts (shopify_customer_id);`;

  await sql`CREATE TABLE IF NOT EXISTS mk_lists (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL UNIQUE, description TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE TABLE IF NOT EXISTS mk_list_members (
    list_id UUID REFERENCES mk_lists(id) ON DELETE CASCADE,
    contact_id UUID REFERENCES mk_contacts(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (list_id, contact_id)
  );`;
  await sql`CREATE INDEX IF NOT EXISTS mk_list_members_contact_idx ON mk_list_members (contact_id);`;
  await sql`CREATE TABLE IF NOT EXISTS mk_segments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL UNIQUE, rules JSONB NOT NULL,
    cached_count INT, counted_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE TABLE IF NOT EXISTS mk_suppressions (
    email CITEXT PRIMARY KEY,
    reason TEXT NOT NULL CHECK (reason IN ('unsubscribe','hard_bounce','complaint','manual','zoho_import')),
    detail TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE TABLE IF NOT EXISTS mk_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, subject TEXT NOT NULL, preheader TEXT,
    mjml TEXT, html TEXT NOT NULL, text_body TEXT, variables TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  // bloques: el correo como lista de bloques de diseño (panel de diseño con IA, lib/mailing/bloques.js); null en plantillas escritas a mano como HTML.
  await sql`ALTER TABLE mk_templates ADD COLUMN IF NOT EXISTS bloques JSONB;`;
  await sql`CREATE TABLE IF NOT EXISTS mk_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL, template_id UUID REFERENCES mk_templates(id),
    subject TEXT NOT NULL, html_snapshot TEXT,
    from_name TEXT NOT NULL DEFAULT 'IndexStore', from_email TEXT NOT NULL, reply_to TEXT,
    audience JSONB NOT NULL,
    status mk_campaign_status NOT NULL DEFAULT 'draft',
    scheduled_at TIMESTAMPTZ, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
    rate_per_sec INT NOT NULL DEFAULT 14,
    total_recipients INT DEFAULT 0, total_sent INT DEFAULT 0, total_delivered INT DEFAULT 0, total_bounced INT DEFAULT 0,
    total_complaints INT DEFAULT 0, unique_opens INT DEFAULT 0, unique_clicks INT DEFAULT 0, total_unsubscribes INT DEFAULT 0,
    pause_reason TEXT,
    created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`ALTER TABLE mk_campaigns ADD COLUMN IF NOT EXISTS pause_reason TEXT;`;
  await sql`ALTER TABLE mk_campaigns ADD COLUMN IF NOT EXISTS cupon JSONB;`; // cupón de descuento de la campaña (ver lib/mailing/cupon-datos.js)
  await sql`CREATE INDEX IF NOT EXISTS mk_campaigns_status_idx ON mk_campaigns (status, scheduled_at);`;
  await sql`CREATE TABLE IF NOT EXISTS mk_sends (
    id BIGSERIAL PRIMARY KEY,
    campaign_id UUID NOT NULL REFERENCES mk_campaigns(id) ON DELETE CASCADE,
    contact_id UUID NOT NULL REFERENCES mk_contacts(id),
    email CITEXT NOT NULL,
    status mk_send_status NOT NULL DEFAULT 'queued',
    ses_message_id TEXT UNIQUE,
    attempts SMALLINT NOT NULL DEFAULT 0, error TEXT,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, first_open_at TIMESTAMPTZ, first_click_at TIMESTAMPTZ,
    UNIQUE (campaign_id, contact_id)
  );`;
  await sql`CREATE INDEX IF NOT EXISTS mk_sends_campaign_status_idx ON mk_sends (campaign_id, status, queued_at);`;
  await sql`CREATE TABLE IF NOT EXISTS mk_events (
    id BIGSERIAL PRIMARY KEY,
    send_id BIGINT REFERENCES mk_sends(id) ON DELETE SET NULL,
    ses_message_id TEXT NOT NULL,
    type mk_event_type NOT NULL,
    url TEXT, bounce_type TEXT, user_agent TEXT,
    payload JSONB NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    event_key TEXT UNIQUE
  );`;
  await sql`ALTER TABLE mk_events ADD COLUMN IF NOT EXISTS event_key TEXT UNIQUE;`;
  await sql`CREATE INDEX IF NOT EXISTS mk_events_message_idx ON mk_events (ses_message_id);`;
  await sql`CREATE INDEX IF NOT EXISTS mk_events_send_type_idx ON mk_events (send_id, type);`;
  // Flujos (pestaña Flow): un correo de seguimiento para un grupo de personas de una campaña (clic, abrió sin clic, no abrió) o de una lista, a los N días. Ver lib/mailing/flujos.js.
  await sql`CREATE TABLE IF NOT EXISTS mk_flows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('clic','abrio_sin_clic','no_abrio','lista')),
    campaign_id UUID REFERENCES mk_campaigns(id) ON DELETE SET NULL,
    list_id UUID REFERENCES mk_lists(id) ON DELETE SET NULL,
    enlace TEXT,
    exclude_lists JSONB NOT NULL DEFAULT '[]',
    espera_dias INT NOT NULL DEFAULT 3,
    enviar_en TIMESTAMPTZ,
    template_id UUID REFERENCES mk_templates(id) ON DELETE SET NULL,
    subject TEXT,
    modo TEXT NOT NULL DEFAULT 'revisar' CHECK (modo IN ('revisar','automatico')),
    estado TEXT NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador','activo','pausado','ejecutado')),
    propuesta JSONB, resultado JSONB,
    created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
  await sql`CREATE INDEX IF NOT EXISTS mk_flows_estado_idx ON mk_flows (estado);`;
  // Configuración general de la marca de los correos (cabecera, pie, colores, remitente) y biblioteca de logos (la imagen va en la base y se sirve en /logos/<id>.png|jpg). Ver lib/mailing/marca.js.
  await sql`CREATE TABLE IF NOT EXISTS mk_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());`;
  await sql`CREATE TABLE IF NOT EXISTS mk_logos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, tag TEXT, mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
    data BYTEA NOT NULL, width INT, height INT, bytes INT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;
}
