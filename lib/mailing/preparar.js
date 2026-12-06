// /lib/mailing/preparar.js
// Del HTML guardado de una plantilla al HTML con la marca VIGENTE (configuración general de Mailing > Configuración):
//   - Plantilla armada con bloques (Diseño con IA y plantillas de IndexStore sin editar a mano): se dibuja de nuevo completa (colores, botones, tipografía, cabecera y pie).
//   - Plantilla con HTML propio: solo se reemplazan las zonas marcadas de cabecera y pie (si no las trae, queda tal cual).
// Se usa al previsualizar, enviar pruebas y lanzar (antes de congelarHtml), así cambiar el logo o el pie en la configuración alcanza a todos los envíos futuros.

import { aplicarMarca, cargarMarca, basePublica } from './marca.js';
import { armarCorreoIndexstore } from './plantillas-indexstore.js';
import { aplicarCupon } from './cupon-datos.js';

// { marca, logos, base }: lo que necesitan armarCorreoIndexstore / renderizar para dibujar con la configuración vigente.
export async function contextoMarca(sql, env = process.env) {
  const { marca, logos } = await cargarMarca(sql);
  return { marca, logos, base: basePublica(env) };
}

// cupon = el cupón de la campaña (mk_campaigns.cupon): el bloque «cupon» y los marcadores {{cupon_codigo}} / {{cupon_descuento}} / {{cupon_vence}} salen con su código.
export async function htmlConMarca(sql, plantilla, env = process.env, cupon = null) {
  const { marca, logos, base } = await contextoMarca(sql, env);
  if (Array.isArray(plantilla.bloques) && plantilla.bloques.length) {
    try { return aplicarCupon(armarCorreoIndexstore({ preheader: plantilla.preheader || '', bloques: plantilla.bloques, marca, logos, base, cupon }), cupon); } catch { /* bloques que ya no se pueden dibujar: se usa el HTML guardado */ }
  }
  return aplicarCupon(aplicarMarca(plantilla.html, marca, { logos, base }), cupon);
}
