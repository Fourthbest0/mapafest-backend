import { Router } from "express";
import { body } from "express-validator";
import {
  registro,
  login,
  logout,
  generarCodigoReloj,
  canjearCodigoReloj,
} from "../controllers/authController.js";
import { verificarToken } from "../middleware/verificarToken.js";
import { limiterLogin, limiterCanjeReloj } from "../limiters.js";
import { validar } from "../middleware/validar.js";

const router = Router();

router.post(
  "/registro",
  body("nombre")
    .notEmpty().withMessage("Falta el nombre")
    .isString().trim().isLength({ min: 2, max: 100 }).withMessage("El nombre debe tener entre 2 y 100 caracteres"),
  body("email")
    .notEmpty().withMessage("Falta el email")
    .isEmail().withMessage("Email inválido")
    .trim(),
  body("password")
    .notEmpty().withMessage("Falta la contraseña")
    .isLength({ min: 8 }).withMessage("La contraseña debe tener al menos 8 caracteres")
    .matches(/[a-z]/).withMessage("La contraseña debe incluir al menos una minúscula")
    .matches(/[A-Z]/).withMessage("La contraseña debe incluir al menos una mayúscula")
    .matches(/[0-9]/).withMessage("La contraseña debe incluir al menos un número"),
  validar,
  registro
);

router.post(
  "/login",
  limiterLogin,
  body("email").notEmpty().withMessage("Falta el email").isEmail().withMessage("Email inválido").trim(),
  body("password").notEmpty().withMessage("Falta la contraseña"),
  validar,
  login
);

router.post("/logout", verificarToken, logout);

// Vincular reloj: la web genera el código y el reloj lo canjea por un token.
router.post("/reloj/codigo", verificarToken, generarCodigoReloj);

router.post(
  "/reloj/canjear",
  limiterCanjeReloj,
  body("codigo").matches(/^\d{6}$/).withMessage("El código debe tener 6 dígitos"),
  validar,
  canjearCodigoReloj
);

// Ruta de ejemplo para probar que el token funciona y ver qué trae adentro
router.get("/perfil", verificarToken, (req, res) => {
  res.json({ usuario: req.usuario });
});

export default router;