import { Router } from "express";
import { verificarToken } from "../middleware/verificarToken.js";
import { requierePermiso } from "../middleware/requierePermiso.js";
import { obtenerFirestore } from "../firebaseAdmin.js";

const router = Router();

router.use(verificarToken);

// GET /api/reportes — reportes que la app móvil escribe directo en Firestore.
// Solo admin de eventos (mismo permiso que aprueba eventos).
router.get("/", requierePermiso("aprobar_eventos"), async (req, res) => {
  const db = obtenerFirestore();
  if (!db) {
    return res.status(503).json({ error: "Reportes no configurados en el servidor." });
  }
  try {
    const snap = await db
      .collection("reportes")
      .orderBy("creado_en", "desc")
      .limit(200)
      .get();
    const reportes = snap.docs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        evento_id: d.evento_id ?? null,
        evento_nombre: d.evento_nombre ?? "",
        motivo: d.motivo ?? "",
        comentario: d.comentario ?? "",
        creado_en: d.creado_en?.toDate?.().toISOString() ?? null,
      };
    });
    res.json({ reportes });
  } catch (err) {
    console.error("Error leyendo reportes de Firestore:", err);
    res.status(502).json({ error: "No se pudieron leer los reportes." });
  }
});

export default router;
