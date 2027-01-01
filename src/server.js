import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";

import authRoutes from "./routes/authRoutes.js";
import eventosRoutes from "./routes/eventosRoutes.js";
import favoritosRoutes from "./routes/favoritosRoutes.js";
import resenasRoutes from "./routes/resenasRoutes.js";
import usuariosRoutes from "./routes/usuariosRoutes.js";
import reportesRoutes from "./routes/reportesRoutes.js";
import { limiterGlobal } from "./limiters.js";

dotenv.config();

const app = express();

// Render pone un proxy delante de la app: sin esto, Express ve la IP del
// proxy en vez de la del cliente y el rate limit trata a todos como uno solo.
app.set("trust proxy", 1);

// Helmet agrega headers de seguridad (evita clickjacking, MIME sniffing, etc.)
app.use(helmet());

// Rate limit global: protege toda la API contra abuso/DoS básico.
app.use(limiterGlobal);

// CORS: solo el frontend registrado en .env puede pegarle a esta API.
// En dev, si no hay CORS_ORIGIN en .env, cae al puerto default de Vite.
const origenesPermitidos = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((origen) => origen.trim());

app.use(
  cors({
    origin: origenesPermitidos,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/eventos", eventosRoutes);
app.use("/api/favoritos", favoritosRoutes);
app.use("/api/resenas", resenasRoutes);
app.use("/api/usuarios", usuariosRoutes);
app.use("/api/reportes", reportesRoutes);

// Manejo genérico de rutas no encontradas
app.use((req, res) => {
  res.status(404).json({ error: "Ruta no encontrada." });
});

// Manejo genérico de errores no capturados, para no exponer detalles internos
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: "Ocurrió un error inesperado en el servidor." });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Backend de MapaFest corriendo en http://localhost:${PORT}`);
});