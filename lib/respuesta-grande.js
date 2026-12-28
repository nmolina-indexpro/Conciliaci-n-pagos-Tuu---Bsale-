// Vercel corta las respuestas de una función sobre 4,5 MB (error 500), salvo que salgan por partes (en flujo). Aquí se envía así cuando el JSON es grande.
const UMBRAL = 3 * 1024 * 1024;
const TROZO = 256 * 1024;

export function responderJson(res, cuerpo) {
  if (typeof res.write !== 'function') return res.status(200).json(cuerpo);
  const b = Buffer.from(JSON.stringify(cuerpo));
  if (b.length < UMBRAL) return res.status(200).json(cuerpo);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (let i = 0; i < b.length; i += TROZO) res.write(b.subarray(i, i + TROZO));
  return res.end();
}
