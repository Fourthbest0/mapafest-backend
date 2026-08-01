import { Router } from "express";
import { body, param, query } from "express-validator";
import pool from "../config/db.js";
import { verificarToken } from "../middleware/verificarToken.js";
import { requierePermiso } from "../middleware/requierePermiso.js";
import { validar } from "../middleware/validar.js";

const router = Router();

// Todas las rutas de este archivo son de administración: requieren login
// y el permiso "gestionar_usuarios" (hoy solo lo tiene Administrador).
router.use(verificarToken, requierePermiso("gestionar_usuarios"));

// ============================================
// GET /usuarios/roles - Catálogo de roles disponibles
// Va antes de las rutas /:id para que "roles" no se intente
// interpretar como un id.
// ============================================
router.get("/roles", async (req, res) => {
  try {
    const resultado = await pool.query(
      "SELECT id, nombre FROM roles ORDER BY nombre ASC"
    );
    res.json(resultado.rows);
  } catch (error) {
    console.error("[usuariosRoutes] Error al obtener roles:", error);
    res.status(500).json({ mensaje: "Error al obtener los roles" });
  }
});

// ============================================
// GET /usuarios - Lista de usuarios con su rol actual
// Query param opcional: ?buscar=texto (nombre o correo, ILIKE)
// ============================================
router.get(
  "/",
  query("buscar").optional().isString().trim().isLength({ max: 150 }),
  validar,
  async (req, res) => {
    try {
      const buscar = req.query.buscar || null;

      // DISTINCT ON (u.id) por si algún día un usuario llega a tener más
      // de una fila en usuario_rol; nos quedamos con la primera y así el
      // front siempre recibe un solo rol por usuario, sin duplicar filas.
      const resultado = await pool.query(
        `SELECT * FROM (
           SELECT DISTINCT ON (u.id)
             u.id, u.nombre, u.email, u.activo, u.creado_en,
             r.id AS rol_id, r.nombre AS rol_nombre
           FROM usuarios u
           LEFT JOIN usuario_rol ur ON ur.usuario_id = u.id
           LEFT JOIN roles r ON r.id = ur.rol_id
           ORDER BY u.id, ur.id
         ) sub
         WHERE $1::text IS NULL
            OR sub.nombre ILIKE '%' || $1 || '%'
            OR sub.email ILIKE '%' || $1 || '%'
         ORDER BY sub.nombre ASC`,
        [buscar]
      );

      res.json(resultado.rows);
    } catch (error) {
      console.error("[usuariosRoutes] Error al listar usuarios:", error);
      res.status(500).json({ mensaje: "Error al obtener los usuarios" });
    }
  }
);

// ============================================
// PATCH /usuarios/:id/rol - Cambiar el rol de un usuario
// ============================================
router.patch(
  "/:id/rol",
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  body("rol_id").isInt({ min: 1 }).withMessage("rol_id inválido"),
  validar,
  async (req, res) => {
    const { id } = req.params;
    const { rol_id } = req.body;

    // Nadie puede cambiarse el rol a sí mismo: evita que un Admin se
    // baje de rango por error y se quede sin acceso al panel.
    if (Number(id) === req.usuario.id) {
      return res.status(400).json({ mensaje: "No podés cambiar tu propio rol." });
    }

    const cliente = await pool.connect();
    try {
      await cliente.query("BEGIN");

      const usuarioExiste = await cliente.query(
        "SELECT id FROM usuarios WHERE id = $1",
        [id]
      );
      if (usuarioExiste.rows.length === 0) {
        await cliente.query("ROLLBACK");
        return res.status(404).json({ mensaje: "Usuario no encontrado" });
      }

      // Asumimos un solo rol por usuario: se borra el anterior y se
      // inserta el nuevo dentro de la misma transacción.
      await cliente.query("DELETE FROM usuario_rol WHERE usuario_id = $1", [id]);
      await cliente.query(
        "INSERT INTO usuario_rol (usuario_id, rol_id) VALUES ($1, $2)",
        [id, rol_id]
      );

      await cliente.query("COMMIT");

      const actualizado = await pool.query(
        `SELECT u.id, u.nombre, u.email, u.activo, r.id AS rol_id, r.nombre AS rol_nombre
         FROM usuarios u
         LEFT JOIN usuario_rol ur ON ur.usuario_id = u.id
         LEFT JOIN roles r ON r.id = ur.rol_id
         WHERE u.id = $1`,
        [id]
      );

      res.json(actualizado.rows[0]);
    } catch (error) {
      await cliente.query("ROLLBACK");
      // rol_id que no existe en la tabla roles → violación de FK
      if (error.code === "23503") {
        return res.status(400).json({ mensaje: "El rol indicado no existe." });
      }
      console.error("[usuariosRoutes] Error al cambiar rol:", error);
      res.status(500).json({ mensaje: "Error al cambiar el rol del usuario" });
    } finally {
      cliente.release();
    }
  }
);

// ============================================
// PATCH /usuarios/:id/activo - Activar o desactivar un usuario
// ============================================
router.patch(
  "/:id/activo",
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  body("activo").isBoolean().withMessage("activo debe ser true o false"),
  validar,
  async (req, res) => {
    const { id } = req.params;
    const { activo } = req.body;

    // Nadie puede desactivarse a sí mismo: evita quedarse afuera del
    // sistema sin otro Admin activo que lo reactive.
    if (Number(id) === req.usuario.id) {
      return res.status(400).json({ mensaje: "No podés desactivar tu propia cuenta." });
    }

    try {
      const resultado = await pool.query(
        "UPDATE usuarios SET activo = $1 WHERE id = $2 RETURNING id, nombre, email, activo",
        [activo, id]
      );

      if (resultado.rows.length === 0) {
        return res.status(404).json({ mensaje: "Usuario no encontrado" });
      }

      res.json(resultado.rows[0]);
    } catch (error) {
      console.error("[usuariosRoutes] Error al cambiar estado activo:", error);
      res.status(500).json({ mensaje: "Error al actualizar el usuario" });
    }
  }
);

export default router;
