import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool } = pg;

// El "pool" mantiene varias conexiones abiertas y las reutiliza,
// en vez de abrir/cerrar una conexión nueva en cada consulta.
//
// Si existe DATABASE_URL (Render/Neon en producción), se usa esa.
// Si no, cae a las variables sueltas (para desarrollo local).
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }, // Neon requiere SSL
    })
  : new Pool({
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: process.env.DB_NAME,
    });

pool.on("connect", () => {
  console.log("Conectado a PostgreSQL (mapafest_db)");
});

pool.on("error", (err) => {
  console.error("Error inesperado en el pool de PostgreSQL:", err);
});

export default pool;