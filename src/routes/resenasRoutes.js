import { Router } from "express";
import { body, param } from "express-validator";
import pool from "../config/db.js";
import { verificarToken } from "../middleware/verificarToken.js";
import { requierePermiso } from "../middleware/requierePermiso.js";
import { validar } from "../middleware/validar.js";
import { sanitizarXSS } from "../middleware/sanitizar.js";

const router = Router();

// ============================================
// GET /resenas/evento/:evento_id - Reseñas de un evento (público)
// ============================================
router.get(
  "/evento/:evento_id",
  param("evento_id").isInt({ min: 1 }).withMessage("evento_id inválido"),
  validar,
  async (req, res) => {
  try {
    const { evento_id } = req.params;

    const resultado = await pool.query(
      `SELECT r.id, r.calificacion, r.comentario, r.creado_en, u.nombre AS usuario
       FROM resenas r
       JOIN usuarios u ON u.id = r.usuario_id
       WHERE r.evento_id = $1
       ORDER BY r.creado_en DESC`,
      [evento_id]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener reseñas:", error);
    res.status(500).json({ mensaje: "Error al obtener las reseñas" });
  }
});

// ============================================
// GET /resenas/mias - Mis reseñas (usuario logueado)
// ============================================
router.get("/mias", verificarToken, async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT r.id, r.calificacion, r.comentario, r.creado_en,
              e.id AS evento_id, e.nombre AS evento_nombre
       FROM resenas r
       JOIN eventos e ON e.id = r.evento_id
       WHERE r.usuario_id = $1
       ORDER BY r.creado_en DESC`,
      [req.usuario.id]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener mis reseñas:", error);
    res.status(500).json({ mensaje: "Error al obtener tus reseñas" });
  }
});

// ============================================
// POST /resenas - Crear reseña (usuario logueado)
// ============================================
router.post(
  "/",
  verificarToken,
  requierePermiso("crear_resena"),
  body("evento_id")
    .notEmpty().withMessage("Falta evento_id")
    .isInt({ min: 1 }).withMessage("evento_id debe ser un número entero válido"),
  body("calificacion")
    .notEmpty().withMessage("Falta calificacion")
    .isInt({ min: 1, max: 5 }).withMessage("La calificación debe ser un entero entre 1 y 5"),
  body("comentario")
    .optional({ nullable: true })
    .isString().withMessage("El comentario debe ser texto")
    .trim()
    .isLength({ max: 1000 }).withMessage("El comentario no puede pasar de 1000 caracteres")
    .customSanitizer(sanitizarXSS),
  validar,
  async (req, res) => {
    try {
      const { evento_id, calificacion, comentario } = req.body;

      // Solo se puede calificar un evento que ya terminó (fecha_fin si
      // existe, si no fecha_inicio). Así nadie puede precalificar.
      const evento = await pool.query(
        `SELECT id, COALESCE(fecha_fin, fecha_inicio) AS termino
         FROM eventos WHERE id = $1`,
        [evento_id]
      );
      if (evento.rows.length === 0) {
        return res.status(404).json({ mensaje: "El evento no existe" });
      }
      if (new Date(evento.rows[0].termino) > new Date()) {
        return res
          .status(400)
          .json({ mensaje: "Solo se puede calificar un evento que ya terminó" });
      }

      // comentario: null/ausente = conservar el que ya existe (el reloj
      // recalifica sin mandar comentario); "" = borrar el comentario;
      // texto = actualizarlo. NULLIF convierte "" en NULL real.
      const resultado = await pool.query(
        `INSERT INTO resenas (usuario_id, evento_id, calificacion, comentario)
         VALUES ($1, $2, $3, NULLIF($4::text, ''))
         ON CONFLICT (usuario_id, evento_id)
         DO UPDATE SET calificacion = $3,
           comentario = CASE WHEN $4 IS NULL THEN resenas.comentario
                             ELSE NULLIF($4::text, '') END
         RETURNING *`,
        [req.usuario.id, evento_id, calificacion, comentario ?? null]
      );

      res.status(201).json(resultado.rows[0]);
    } catch (error) {
      console.error("Error al crear reseña:", error);
      res.status(500).json({ mensaje: "Error al crear la reseña" });
    }
  }
);

// ============================================
// DELETE /resenas/:id - Eliminar reseña propia
// ============================================
router.delete(
  "/:id",
  verificarToken,
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  validar,
  async (req, res) => {
  try {
    const { id } = req.params;

    const resultado = await pool.query(
      "DELETE FROM resenas WHERE id = $1 AND usuario_id = $2 RETURNING id",
      [id, req.usuario.id]
    );

    if (resultado.rows.length === 0) {
      return res
        .status(404)
        .json({ mensaje: "Reseña no encontrada o no te pertenece" });
    }

    res.json({ mensaje: "Reseña eliminada" });
  } catch (error) {
    console.error("Error al eliminar reseña:", error);
    res.status(500).json({ mensaje: "Error al eliminar la reseña" });
  }
});

export default router;
