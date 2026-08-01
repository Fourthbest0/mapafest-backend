// Fábrica de middlewares: le pasas el permiso que requiere la ruta,
// y te regresa un middleware ya armado para ese permiso.
// Uso: router.post("/eventos", verificarToken, requierePermiso("crear_evento"), crearEvento)
export function requierePermiso(permisoRequerido) {
  return (req, res, next) => {
    // Este middleware SIEMPRE debe ir después de verificarToken,
    // así que req.usuario ya debe existir aquí.
    const permisosDelUsuario = req.usuario?.permisos || [];

    if (!permisosDelUsuario.includes(permisoRequerido)) {
      return res.status(403).json({
        error: `No tienes permiso para realizar esta acción (se requiere: ${permisoRequerido}).`,
      });
    }

    next();
  };
}
