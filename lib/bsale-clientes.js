// /lib/bsale-clientes.js
// Buscar al cliente de un documento en Bsale. El RUT no es único: estos dos (extranjeros y boleta sin RUT) los comparten muchos clientes, y un RUT
// cualquiera puede estar repetido. Por eso nunca se toma «el primero»: el elegido se pide por su id y, si por RUT salen varios, elige la persona.
import { rutConGuion, rutValido } from './bsale-emision.js';
import { formatearRut } from './tickets-cotizacion-pdf.js';

const GENERICOS = new Set(['555555555', '666666666']);
const soloRut = (r) => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase();
export const esRutGenerico = (rut) => GENERICOS.has(soloRut(rut));
export const idCliente = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2000000000 ? n : null; };

async function leer(bsale, ruta) {
  const r = await bsale(ruta);
  if (!r.ok) throw new Error('Bsale respondió ' + r.status + ' al buscar el cliente');
  return r.json();
}

// Los clientes con ese RUT (Bsale puede tenerlo guardado con o sin puntos). Los dados de baja solo si no hay otros.
export async function clientesPorRut(bsale, rut) {
  const hallados = new Map();
  for (const codigo of [rutConGuion(rut), formatearRut(rut)]) {
    for (const c of (await leer(bsale, '/clients.json?code=' + encodeURIComponent(codigo) + '&limit=25')).items || []) hallados.set(c.id, c);
  }
  const todos = [...hallados.values()], activos = todos.filter((c) => Number(c.state || 0) === 0);
  return activos.length ? activos : todos;
}

export async function clienteDeId(bsale, id) {
  const c = await leer(bsale, `/clients/${idCliente(id)}.json`);
  return c?.id ? c : null;
}

// El cliente elegido en una lista, comprobando que su RUT siga siendo el del formulario. null si ya no calza.
export async function clientePorId(bsale, id, rut) {
  const c = await clienteDeId(bsale, id);
  return c && !(rutValido(c.code) && soloRut(c.code) !== soloRut(rut)) ? c : null;
}
