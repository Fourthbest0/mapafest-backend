import { validationResult } from "express-validator";

// Middleware genérico: va SIEMPRE al final de la cadena de validaciones.
// Si express-validator encontró algo raro en la request, corta aquí
// con 400 antes de que el controller o la query a la BD se ejecuten.
export function validar(req, res, next) {
  const errores = validationResult(req);
  if (!errores.isEmpty()) {
    return res.status(400).json({
      mensaje: "Datos inválidos",
      errores: errores.array().map((e) => ({ campo: e.path, mensaje: e.msg })),
    });
  }
  next();
}