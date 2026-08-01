import { Router } from "express";
import { body, param } from "express-validator";
import pool from "../config/db.js";
import { verificarToken } from "../middleware/verificarToken.js";
import { requierePermiso } from "../middleware/requierePermiso.js";
import { validar } from "../middleware/validar.js";

const router = Router();

// Todas las rutas de favoritos requieren estar logueado
router.use(verificarToken);

// ============================================
// GET /favoritos - Mis eventos favoritos (con datos del evento incluidos)
// ============================================
router.get("/", async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT f.id AS id_favorito, f.creado_en AS guardado_en, e.*
       FROM favoritos f
       JOIN eventos e ON e.id = f.evento_id
       WHERE f.usuario_id = $1
       ORDER BY f.creado_en DESC`,
      [req.usuario.id]
    );
    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener favoritos:", error);
    res.status(500).json({ mensaje: "Error al obtener tus favoritos" });
  }
});

// ============================================
// POST /favoritos - Agregar un evento a favoritos
// ============================================
router.post(
  "/",
  requierePermiso("gestionar_favoritos"),
  body("evento_id")
    .notEmpty().withMessage("Falta evento_id")
    .isInt({ min: 1 }).withMessage("evento_id debe ser un número entero válido"),
  validar,
  async (req, res) => {
  try {
    const { evento_id } = req.body;

    // Verificar que el evento exista
    const evento = await pool.query("SELECT id FROM eventos WHERE id = $1", [
      evento_id,
    ]);
    if (evento.rows.length === 0) {
      return res.status(404).json({ mensaje: "El evento no existe" });
    }

    const resultado = await pool.query(
      `INSERT INTO favoritos (usuario_id, evento_id)
       VALUES ($1, $2)
       ON CONFLICT (usuario_id, evento_id) DO NOTHING
       RETURNING *`,
      [req.usuario.id, evento_id]
    );

    if (resultado.rows.length === 0) {
      return res.status(409).json({ mensaje: "Ya tienes este evento en favoritos" });
    }

    res.status(201).json(resultado.rows[0]);
  } catch (error) {
    console.error("Error al agregar favorito:", error);
    res.status(500).json({ mensaje: "Error al agregar a favoritos" });
  }
});

// ============================================
// DELETE /favoritos/:evento_id - Quitar un evento de favoritos
// ============================================
router.delete(
  "/:evento_id",
  requierePermiso("gestionar_favoritos"),
  param("evento_id").isInt({ min: 1 }).withMessage("evento_id debe ser un número entero válido"),
  validar,
  async (req, res) => {
    try {
      const { evento_id } = req.params;

      const resultado = await pool.query(
        "DELETE FROM favoritos WHERE usuario_id = $1 AND evento_id = $2 RETURNING id",
        [req.usuario.id, evento_id]
      );

      if (resultado.rows.length === 0) {
        return res
          .status(404)
          .json({ mensaje: "No tenías este evento en favoritos" });
      }

      res.json({ mensaje: "Evento eliminado de favoritos" });
    } catch (error) {
      console.error("Error al eliminar favorito:", error);
      res.status(500).json({ mensaje: "Error al eliminar de favoritos" });
    }
  }
);

export default router;