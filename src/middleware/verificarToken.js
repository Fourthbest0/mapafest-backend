import jwt from "jsonwebtoken";
import pool from "../config/db.js";

const RUTAS_PERMITIDAS_RELOJ = ["/api/favoritos", "/api/resenas"];

// Se coloca antes de cualquier ruta protegida.
// Revisa el header "Authorization: Bearer <token>".
export async function verificarToken(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "No se proporcionó un token de acceso." });
  }

  const token = authHeader.split(" ")[1];

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);

    // El token del reloj (ver canjearCodigoReloj) solo sirve para
    // favoritos y reseñas. req.baseUrl es donde está montado el router,
    // ej. "/api/favoritos".
    if (payload.tipo === "reloj" && !RUTAS_PERMITIDAS_RELOJ.includes(req.baseUrl)) {
      return res.status(403).json({ error: "El token del reloj solo sirve para favoritos y reseñas." });
    }

    // El JWT solo prueba que el token es válido y no expiró, pero su
    // contenido se armó una sola vez, al momento del login. Si a este
    // usuario lo desactivaron después (o si ya no existe), el token
    // seguiría "siendo válido" para siempre hasta expirar. Por eso acá
    // consultamos su estado actual en cada request, para que
    // desactivar a alguien lo saque de la app al instante, no solo le
    // bloquee el próximo login.
    const resultado = await pool.query(
      "SELECT activo FROM usuarios WHERE id = $1",
      [payload.id]
    );

    if (resultado.rows.length === 0 || !resultado.rows[0].activo) {
      return res.status(401).json({ error: "Tu cuenta ha sido desactivada." });
    }

    // Adjuntamos los datos del usuario (incluye roles y permisos)
    // al objeto req, para que las siguientes funciones los usen.
    req.usuario = payload;
    next();
  } catch (error) {
    // jwt.verify lanza error tanto si el token expiró como si fue alterado/es inválido.
    if (error.name === "TokenExpiredError") {
      return res.status(401).json({ error: "Tu sesión ha expirado, vuelve a iniciar sesión." });
    }
    if (error.name === "JsonWebTokenError") {
      return res.status(401).json({ error: "Token inválido." });
    }
    console.error("[verificarToken] Error inesperado:", error);
    return res.status(500).json({ error: "Error al verificar tu sesión." });
  }
}