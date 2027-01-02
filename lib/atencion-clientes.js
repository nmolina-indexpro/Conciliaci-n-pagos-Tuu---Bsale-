// /lib/atencion-clientes.js
// Buscador «Cliente: nombre, RUT o correo» de "Atención en mesón" (acción `clientes`). Usa la copia de los clientes de Bsale que ya guarda el ERP
// (bsale_clientes_puntos); los datos completos del elegido se leen en vivo de Bsale (atencion-emision.js, `emision-cliente`).

const MAXIMO = 7;
const SIN_TILDES = "translate(lower(coalesce(nombre,'') || ' ' || coalesce(empresa,'') || ' ' || coalesce(email,'')), 'áéíóúüñ', 'aeiouun')";

export async function buscarClientes(sql, texto) {
  const escrito = String(texto || '').trim().slice(0, 60);
  const digitos = escrito.replace(/[^0-9kK]/g, '').toLowerCase();
  const esRut = /^\d[\d.\s-]*[kK]?$/.test(escrito) && digitos.length >= 5;
  const palabras = escrito.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean).slice(0, 5);
  if (!esRut && escrito.length < 3) return { clientes: [] };
  const condicion = esRut ? "regexp_replace(lower(rut), '[^0-9k]', '', 'g') LIKE $1" : palabras.map((_, i) => `${SIN_TILDES} LIKE $${i + 1}`).join(' AND ');
  const valores = esRut ? [digitos + '%'] : palabras.map((p) => `%${p.replace(/[\\%_]/g, '\\$&')}%`);
  try {
    const { rows } = await sql.query(
      `SELECT id, rut, nombre, empresa, email FROM bsale_clientes_puntos WHERE coalesce(rut,'') <> '' AND ${condicion} ORDER BY id DESC LIMIT ${MAXIMO}`, valores);
    return { clientes: rows.map((c) => ({ id: c.id, rut: c.rut, nombre: c.empresa || c.nombre || '', email: c.email || '' })) };
  } catch (e) { // base nueva sin la copia de clientes: queda la búsqueda exacta por RUT
    console.warn('[atencion-clientes]', e.message);
    return { clientes: [] };
  }
}

// Tras corregir un cliente, la copia del buscador queda igual sin esperar la sincronización.
export async function actualizarCopiaCliente(sql, id, f) {
  try {
    await sql.query('UPDATE bsale_clientes_puntos SET nombre = $2, empresa = $3, email = $4, telefono = $5, ciudad = $6, giro = $7, comuna = $8 WHERE id = $1',
      [id, f.nombre, f.razonSocial, f.email, f.telefono, f.ciudad, f.giro, f.comuna]);
  } catch (e) { console.warn('[atencion-clientes] copia sin actualizar', e.message); }
}
