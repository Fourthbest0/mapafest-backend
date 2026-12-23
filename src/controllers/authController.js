import crypto from "crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../config/db.js";

const SALT_ROUNDS = 10; // qué tan "costoso" es calcular el hash, 10 es el estándar recomendado

// -------------------------------------------------------
// Trae los roles y permisos de un usuario, ya "aplanados"
// en un solo arreglo de nombres, para meterlos al token.
// -------------------------------------------------------
async function obtenerRolesYPermisos(usuarioId) {
  const rolesResult = await pool.query(
    `SELECT r.nombre
     FROM roles r
     JOIN usuario_rol ur ON ur.rol_id = r.id
     WHERE ur.usuario_id = $1`,
    [usuarioId]
  );

  const permisosResult = await pool.query(
    `SELECT DISTINCT p.nombre
     FROM permisos p
     JOIN rol_permiso rp ON rp.permiso_id = p.id
     JOIN usuario_rol ur ON ur.rol_id = rp.rol_id
     WHERE ur.usuario_id = $1`,
    [usuarioId]
  );

  return {
    roles: rolesResult.rows.map((r) => r.nombre),
    permisos: permisosResult.rows.map((p) => p.nombre),
  };
}

// -------------------------------------------------------
// POST /api/auth/registro
// -------------------------------------------------------
export async function registro(req, res) {
  const { nombre, email, password } = req.body;

  // Validación de credenciales básica
  if (!nombre || !email || !password) {
    return res.status(400).json({ error: "Nombre, email y password son obligatorios." });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: "El password debe tener al menos 6 caracteres." });
  }

  try {
    const existente = await pool.query("SELECT id FROM usuarios WHERE email = $1", [email]);
    if (existente.rows.length > 0) {
      // No decimos "el email ya existe" con detalle para no dar pistas a un atacante
      // sobre qué correos están registrados, pero aquí sí es razonable avisar
      // porque es un registro, no un login.
      return res.status(409).json({ error: "Ese correo ya está registrado." });
    }

    // --- Hash de la contraseña ---
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    const nuevoUsuario = await pool.query(
      `INSERT INTO usuarios (nombre, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, nombre, email, creado_en`,
      [nombre, email, passwordHash]
    );

    const usuarioId = nuevoUsuario.rows[0].id;

    // El primer usuario que se registra en todo el sistema entra como
    // Administrador (bootstrap inicial, para no quedarte sin forma de
    // aprobar eventos ni gestionar roles). Todos los que siguen entran
    // con el rol "Usuario" por defecto.
    const totalUsuarios = await pool.query("SELECT COUNT(*) FROM usuarios");
    const esPrimerUsuario = Number(totalUsuarios.rows[0].count) === 1; // ya se insertó el nuevo arriba

    const rolAsignado = esPrimerUsuario ? "Administrador" : "Usuario";

    await pool.query(
      `INSERT INTO usuario_rol (usuario_id, rol_id)
       SELECT $1, id FROM roles WHERE nombre = $2`,
      [usuarioId, rolAsignado]
    );

    return res.status(201).json({
      mensaje: "Usuario registrado correctamente.",
      usuario: nuevoUsuario.rows[0],
      rol: rolAsignado,
    });
  } catch (error) {
    console.error("Error en registro:", error);
    return res.status(500).json({ error: "Error interno al registrar el usuario." });
  }
}

// -------------------------------------------------------
// POST /api/auth/login
// -------------------------------------------------------
export async function login(req, res) {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: "Email y password son obligatorios." });
  }

  try {
    const resultado = await pool.query(
      "SELECT id, nombre, email, password_hash, activo FROM usuarios WHERE email = $1",
      [email]
    );

    // Mensaje genérico a propósito: no decimos si falló porque el correo
    // no existe o porque el password está mal. Así un atacante no puede
    // usar el mensaje de error para adivinar qué correos existen.
    const credencialesInvalidas = () =>
      res.status(401).json({ error: "Correo o contraseña incorrectos." });

    if (resultado.rows.length === 0) {
      return credencialesInvalidas();
    }

    const usuario = resultado.rows[0];

    if (!usuario.activo) {
      return res.status(403).json({ error: "Esta cuenta está deshabilitada." });
    }

    const passwordValido = await bcrypt.compare(password, usuario.password_hash);
    if (!passwordValido) {
      return credencialesInvalidas();
    }

    const { roles, permisos } = await obtenerRolesYPermisos(usuario.id);

    const token = jwt.sign(
      {
        id: usuario.id,
        nombre: usuario.nombre,
        email: usuario.email,
        roles,
        permisos,
      },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || "1h" }
    );

    return res.json({
      mensaje: "Login exitoso.",
      token,
      usuario: { id: usuario.id, nombre: usuario.nombre, email: usuario.email, roles, permisos },
    });
  } catch (error) {
    console.error("Error en login:", error);
    return res.status(500).json({ error: "Error interno al iniciar sesión." });
  }
}

// -------------------------------------------------------
// POST /api/auth/logout
// -------------------------------------------------------
// Con JWT no hay "sesión" guardada en el servidor que borrar:
// el logout real ocurre en el frontend, borrando el token guardado
// (por ejemplo de memoria/estado de React, nunca en localStorage
// si se puede evitar, por temas de seguridad ante ataques XSS).
// Este endpoint existe para que el flujo sea explícito y quede
// documentado como parte de la práctica.
export async function logout(req, res) {
  return res.json({ mensaje: "Sesión cerrada. Elimina el token del lado del cliente." });
}

// -------------------------------------------------------
// Vincular reloj
// -------------------------------------------------------
// Permisos que se copian al token del reloj (si el usuario los tiene).
// Nada de administración: solo favoritos y reseñas.
const PERMISOS_RELOJ = ["gestionar_favoritos", "crear_resena"];

// POST /api/auth/reloj/codigo (requiere sesión)
// Genera un código de 6 dígitos que vence en 5 minutos.
export async function generarCodigoReloj(req, res) {
  try {
    // Un solo código activo por usuario; de paso borramos los vencidos.
    await pool.query(
      "DELETE FROM codigos_reloj WHERE usuario_id = $1 OR expira_en < NOW()",
      [req.usuario.id]
    );

    // crypto.randomInt es aleatorio seguro (Math.random no lo es).
    // Si el código ya lo tiene otra persona (muy raro), probamos otro.
    for (let intento = 0; intento < 5; intento++) {
      const codigo = crypto.randomInt(0, 1000000).toString().padStart(6, "0");
      const resultado = await pool.query(
        `INSERT INTO codigos_reloj (codigo, usuario_id, expira_en)
         VALUES ($1, $2, NOW() + INTERVAL '5 minutes')
         ON CONFLICT (codigo) DO NOTHING
         RETURNING codigo, expira_en`,
        [codigo, req.usuario.id]
      );
      if (resultado.rows.length > 0) {
        return res.status(201).json(resultado.rows[0]);
      }
    }

    return res.status(503).json({ error: "No se pudo generar el código, intenta de nuevo." });
  } catch (error) {
    console.error("Error al generar código del reloj:", error);
    return res.status(500).json({ error: "Error al generar el código." });
  }
}

// POST /api/auth/reloj/canjear (público, con rate limit)
// El reloj manda el código y recibe un token de 30 días.
export async function canjearCodigoReloj(req, res) {
  try {
    // Borrar y leer en una sola consulta hace que el código sirva una
    // sola vez: si llegan dos canjes iguales a la vez, solo uno lo obtiene.
    const resultado = await pool.query(
      "DELETE FROM codigos_reloj WHERE codigo = $1 AND expira_en > NOW() RETURNING usuario_id",
      [req.body.codigo]
    );
    if (resultado.rows.length === 0) {
      return res.status(400).json({ error: "Código inválido o expirado." });
    }

    const usuarioResult = await pool.query(
      "SELECT id, nombre, email, activo FROM usuarios WHERE id = $1",
      [resultado.rows[0].usuario_id]
    );
    const usuario = usuarioResult.rows[0];
    if (!usuario || !usuario.activo) {
      return res.status(403).json({ error: "Esta cuenta está deshabilitada." });
    }

    const { permisos } = await obtenerRolesYPermisos(usuario.id);

    // tipo: "reloj" hace que verificarToken solo lo acepte en
    // /api/favoritos y /api/resenas.
    const token = jwt.sign(
      {
        id: usuario.id,
        nombre: usuario.nombre,
        email: usuario.email,
        roles: [],
        permisos: permisos.filter((p) => PERMISOS_RELOJ.includes(p)),
        tipo: "reloj",
      },
      process.env.JWT_SECRET,
      { expiresIn: "30d" }
    );

    return res.json({ token, usuario: { nombre: usuario.nombre } });
  } catch (error) {
    console.error("Error al canjear código del reloj:", error);
    return res.status(500).json({ error: "Error al vincular el reloj." });
  }
}
