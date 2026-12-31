// /lib/acceso-privado.js
// Páginas del ERP que NO se reparten por perfil: solo las ve una persona concreta (por correo), aunque otra sea administradora.
// Sin imports a propósito: lo usan el middleware Edge (middleware.ts), las funciones /api (Node) y las pruebas.
//
// Proyección 2027 (plan de ventas, presupuesto de compras y comparativa nacional vs importado) muestra costos, márgenes e inversión de toda la empresa:
// por eso es de una sola persona y NO está en Usuarios > Perfiles (a propósito: no se puede dar acceso desde ahí).
export const DUENOS_PROYECCION = ['nmolina@indexpro.cl'];

// ruta de la página -> correos que pueden verla
export const PAGINAS_PRIVADAS = {
  '/proyeccion-2027.html': DUENOS_PROYECCION,
  '/reuniones.html': DUENOS_PROYECCION, // reuniones presenciales: conversaciones privadas, del dueño (lib/reuniones.js)
  '/llamadas.html': DUENOS_PROYECCION, // llamadas de la central telefónica: solo el dueño
  '/atencion-meson.html': DUENOS_PROYECCION, // atención en mesón y sus metas: en prueba, solo el dueño (lib/atencion-meson.js)
  '/atencion-cliente.html': DUENOS_PROYECCION, // su segundo monitor, para el cliente (no llama a la API: recibe de la ventana del vendedor)
};

export const normalizarCorreo = (correo) => String(correo || '').trim().toLowerCase();

export function esDuenoProyeccion(correo) {
  return DUENOS_PROYECCION.includes(normalizarCorreo(correo));
}

// Correos permitidos para una página privada (o null si la página no es privada).
export function duenosDePagina(pathname) {
  return Object.prototype.hasOwnProperty.call(PAGINAS_PRIVADAS, pathname) ? PAGINAS_PRIVADAS[pathname] : null;
}
