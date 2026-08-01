import xss from "xss";

// Config estricta: cero tags permitidos. Cualquier <script>, <img onerror=...>,
// etc. se elimina por completo, dejando solo el texto plano.
// Perfecto para campos como descripcion/comentario que NO son rich text.
const opciones = {
  whiteList: {},
  stripIgnoreTag: true,
  stripIgnoreTagBody: ["script"],
};

export function sanitizarXSS(valor) {
  if (valor === null || valor === undefined) return valor;
  return xss(valor, opciones);
}