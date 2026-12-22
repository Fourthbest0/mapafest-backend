import { Router } from "express";
import { body, param, query } from "express-validator";
import pool from "../config/db.js";
import { verificarToken } from "../middleware/verificarToken.js";
import { requierePermiso } from "../middleware/requierePermiso.js";
import { limiterTicketmaster } from "../limiters.js";
import { validar } from "../middleware/validar.js";
import { sanitizarXSS } from "../middleware/sanitizar.js";

const router = Router();

// Middleware factory: deja pasar si el usuario logueado es el organizador
// dueño de ESTE evento en particular, o si tiene el permiso global (ej.
// editar_evento/eliminar_evento) que aplican Editor/Administrador sobre
// cualquier evento. Así un organizador común puede tocar lo suyo sin
// necesitar un permiso a nivel de rol que hoy solo tienen Editor/Admin.
function permitirDuenoOPermiso(permiso) {
  return async (req, res, next) => {
    try {
      const { id } = req.params;
      const resultado = await pool.query(
        "SELECT organizador_id, estado FROM eventos WHERE id = $1",
        [id]
      );

      if (resultado.rows.length === 0) {
        return res.status(404).json({ mensaje: "Evento no encontrado" });
      }

      req.eventoObjetivo = resultado.rows[0];

      const esDueno = req.eventoObjetivo.organizador_id === req.usuario.id;
      if (esDueno) return next();

      // No es el dueño: cae al chequeo normal del permiso global
      return requierePermiso(permiso)(req, res, next);
    } catch (error) {
      console.error("Error al verificar dueño del evento:", error);
      res.status(500).json({ mensaje: "Error al verificar permisos" });
    }
  };
}

// ============================================
// GET /eventos - Listado público (con filtro opcional de categoría)
// ============================================
router.get(
  "/",
  query("categoria")
    .optional()
    .isIn(["pagado", "gratuito"]).withMessage("categoria debe ser 'pagado' o 'gratuito'"),
  validar,
  async (req, res) => {
  try {
    const { categoria } = req.query; // 'pagado' | 'gratuito'

    let query = `SELECT * FROM eventos WHERE estado = 'aprobado'`;
    const params = [];

    if (categoria && ["pagado", "gratuito"].includes(categoria)) {
      params.push(categoria);
      query += ` AND categoria = $${params.length}`;
    }

    query += ` ORDER BY fecha_inicio ASC`;

    const resultado = await pool.query(query, params);
    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener eventos:", error);
    res.status(500).json({ mensaje: "Error al obtener eventos" });
  }
});

// Mapa de géneros -> clasificaciones relacionadas en Ticketmaster.
// Cuando alguien filtra por "punk", por ejemplo, también buscamos en
// géneros vecinos para no quedarnos cortos de resultados.
const GENEROS_RELACIONADOS = {
  punk: ["Punk", "Alternative Rock", "Rock"],
  rock: ["Rock", "Alternative Rock", "Metal", "Punk"],
  pop: ["Pop", "Latin Pop", "K-Pop"],
  electronica: ["Dance/Electronic", "House", "Techno"],
  urbano: ["Hip-Hop/Rap", "Reggae", "Reggaeton"],
  regional_mexicano: ["Latin", "Ranchera / Grupera", "Regional Mexican"],
  metal: ["Metal", "Rock", "Alternative Rock"],
  jazz: ["Jazz", "Blues", "R&B"],
};

// ============================================
// GET /eventos/ticketmaster/generos - Lista real de géneros musicales
// que maneja Ticketmaster, para alimentar el autocompletado del frontend.
// Se cachea en memoria porque este catálogo casi no cambia.
// ============================================
let generosCache = null;
let generosCacheTimestamp = 0;
const GENEROS_CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 horas

router.get("/ticketmaster/generos", limiterTicketmaster, async (req, res) => {
  try {
    const ahora = Date.now();
    if (generosCache && ahora - generosCacheTimestamp < GENEROS_CACHE_TTL_MS) {
      return res.json({ generos: generosCache });
    }

    const params = new URLSearchParams({
      apikey: process.env.TICKETMASTER_API_KEY,
      size: "100",
    });

    const respuesta = await fetch(
      `https://app.ticketmaster.com/discovery/v2/classifications.json?${params.toString()}`
    );

    if (!respuesta.ok) {
      return res.status(502).json({ mensaje: "Error al consultar géneros de Ticketmaster" });
    }

    const data = await respuesta.json();
    const clasificaciones = data._embedded?.classifications || [];

    // Solo nos interesa el segmento "Music", ahí vive el árbol
    // género -> subgénero que queremos ofrecer como filtro.
    const generos = new Set();
    for (const clasificacion of clasificaciones) {
      if (clasificacion.segment?.name !== "Music") continue;

      const listaGeneros = clasificacion._embedded?.genres || [];
      for (const genero of listaGeneros) {
        if (genero.name && genero.name !== "Undefined") generos.add(genero.name);

        const subgeneros = genero._embedded?.subgenres || [];
        for (const subgenero of subgeneros) {
          if (subgenero.name && subgenero.name !== "Undefined") generos.add(subgenero.name);
        }
      }
    }

    generosCache = Array.from(generos).sort((a, b) => a.localeCompare(b));
    generosCacheTimestamp = ahora;

    res.json({ generos: generosCache });
  } catch (error) {
    console.error("Error al obtener géneros de Ticketmaster:", error);
    res.status(500).json({ mensaje: "Error al obtener géneros" });
  }
});


// Normaliza texto para comparar géneros sin importar mayúsculas o acentos
// (ej. "Región Mexicana" vs "region_mexicana" deben matchear igual).
function normalizarClave(texto) {
  return texto
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "_");
}

// ============================================
// GET /eventos/ticketmaster/buscar - Buscar eventos en la API de Ticketmaster
// Query params opcionales: keyword, ciudad, genero
// Internamente pagina la búsqueda nacional completa (hasta 5 páginas x 200),
// para cubrir todo México parejo, sin favorecer ciudades a mano.
// ============================================
router.get(
  "/ticketmaster/buscar",
  limiterTicketmaster,
  query("keyword").optional().isString().trim().isLength({ max: 200 }),
  query("ciudad").optional().isString().trim().isLength({ max: 100 }),
  query("genero").optional().isString().trim().isLength({ max: 100 }),
  validar,
  async (req, res) => {
  try {
    const { keyword, ciudad, genero } = req.query;

    // Si mandan un género que reconocemos, buscamos en todas sus
    // clasificaciones relacionadas y juntamos resultados. Si no lo
    // reconocemos (ej. viene tal cual del catálogo de Ticketmaster),
    // lo mandamos directo - su fuzzy match ya lo resuelve bien.
    const clasificaciones = genero
      ? GENEROS_RELACIONADOS[normalizarClave(genero)] || [genero]
      : [null];

    function construirUrl(classificationName, numeroPagina) {
      const params = new URLSearchParams({
        apikey: process.env.TICKETMASTER_API_KEY,
        countryCode: "MX",
        segmentName: "Music", // sin esto se cuela deportes, teatro, cine, etc.
        size: "200", // máximo que permite Ticketmaster por página
        page: String(numeroPagina),
      });

      if (keyword) params.append("keyword", keyword);
      if (ciudad) params.append("city", ciudad);
      if (classificationName) params.append("classificationName", classificationName);

      return `https://app.ticketmaster.com/discovery/v2/events.json?${params.toString()}`;
    }

    // Tope de páginas por clasificación, para no pegarle a Ticketmaster
    // sin límite ni tardarnos una eternidad. 5 páginas x 200 = hasta
    // 1000 eventos por clasificación, cubriendo el país parejo en vez
    // de decidir nosotros qué ciudades "sí cuentan".
    const MAX_PAGINAS = 5;

    async function traerTodasLasPaginas(classificationName) {
      const primeraRespuesta = await fetch(construirUrl(classificationName, 0)).then((r) =>
        r.ok ? r.json() : null
      );
      if (!primeraRespuesta) return [];

      const eventos = primeraRespuesta._embedded?.events || [];
      const totalPaginas = Math.min(primeraRespuesta.page?.totalPages || 1, MAX_PAGINAS);

      if (totalPaginas > 1) {
        const numerosRestantes = Array.from({ length: totalPaginas - 1 }, (_, i) => i + 1);
        const resto = await Promise.allSettled(
          numerosRestantes.map((numeroPagina) =>
            fetch(construirUrl(classificationName, numeroPagina)).then((r) =>
              r.ok ? r.json() : null
            )
          )
        );
        for (const resultado of resto) {
          if (resultado.status === "fulfilled" && resultado.value) {
            eventos.push(...(resultado.value._embedded?.events || []));
          }
        }
      }

      return eventos;
    }

    // Una "traída completa" por cada clasificación relacionada, en paralelo.
    const resultadosPorClasificacion = await Promise.all(
      clasificaciones.map((clasificacion) => traerTodasLasPaginas(clasificacion))
    );

    const eventosCrudosSinFiltrar = resultadosPorClasificacion.flat();

    // classificationName en la API de Ticketmaster hace fuzzy match contra
    // segment+genre+subGenre+type revueltos, no un match exacto. Eso cuela
    // eventos que comparten una palabra suelta con lo que buscamos (ej.
    // pedir "Latin Pop" trae eventos cuyo genre real es solo "Latin", que
    // es un género aparte). Aquí re-validamos contra el genre/subGenre real
    // que trae cada evento, para que el filtro sea preciso de verdad.
    const clasificacionesNormalizadas = genero
      ? new Set(clasificaciones.map((c) => c.toLowerCase()))
      : null;

    const eventosCrudos = clasificacionesNormalizadas
      ? eventosCrudosSinFiltrar.filter((ev) => {
          const clasificacion = ev.classifications?.[0];
          const generoReal = clasificacion?.genre?.name?.toLowerCase();
          const subGeneroReal = clasificacion?.subGenre?.name?.toLowerCase();
          return (
            (generoReal && clasificacionesNormalizadas.has(generoReal)) ||
            (subGeneroReal && clasificacionesNormalizadas.has(subGeneroReal))
          );
        })
      : eventosCrudosSinFiltrar;

    // Transformamos al mismo "shape" que usan nuestros eventos locales,
    // para que el frontend no tenga que distinguir entre ambas fuentes.
    const eventosTransformados = eventosCrudos.map((ev) => {
      const venue = ev._embedded?.venues?.[0];
      const imagen = ev.images?.find((img) => img.width >= 640) || ev.images?.[0];

      return {
        ticketmaster_id: ev.id,
        nombre: ev.name,
        descripcion: ev.info || ev.pleaseNote || null,
        fecha_inicio: ev.dates?.start?.dateTime || null,
        fecha_fin: null,
        latitud: venue?.location?.latitude ? Number(venue.location.latitude) : null,
        longitud: venue?.location?.longitude ? Number(venue.location.longitude) : null,
        categoria: "pagado", // los eventos de Ticketmaster son comerciales/boletaje
        imagen_url: imagen?.url || null,
        estado: "aprobado",
        fuente: "ticketmaster",
        venue_nombre: venue?.name || null,
        ciudad: venue?.city?.name || null,
        paisVenue: venue?.country?.countryCode || null,
        url_ticketmaster: ev.url || null,
      };
    });

    // Quitamos duplicados (un mismo evento puede salir en 2 clasificaciones
    // relacionadas a la vez, ej. un show que es "Rock" y "Punk" a la vez).
    const vistos = new Set();
    const eventos = eventosTransformados.filter((e) => {
      if (vistos.has(e.ticketmaster_id)) return false;
      vistos.add(e.ticketmaster_id);
      return true;
    });

    // countryCode=MX en la búsqueda es por "mercado", no por país físico
    // del venue - a veces se cuela un venue fronterizo del lado gringo.
    // Aquí lo filtramos de verdad por el país real del venue.
    const eventosSoloMexico = eventos.filter(
      (e) => !e.paisVenue || e.paisVenue === "MX"
    );

    // Filtramos eventos sin coordenadas, porque el mapa los necesita para pintarlos
    const eventosConUbicacion = eventosSoloMexico.filter(
      (e) => e.latitud !== null && e.longitud !== null
    );

    res.json({
      eventos: eventosConUbicacion,
    });
  } catch (error) {
    console.error("Error al buscar eventos de Ticketmaster:", error);
    res.status(500).json({ mensaje: "Error al buscar eventos externos" });
  }
});

// ============================================
// GET /eventos/reloj - Público, para la app de Wear OS
// Los próximos 5 eventos aprobados (de hoy en adelante), solo con los
// campos que muestra el reloj. Va ANTES de /:id por la misma razón que /mias.
// ============================================
router.get("/reloj", async (req, res) => {
  try {
    const resultado = await pool.query(
      `SELECT id, nombre, fecha_inicio, categoria
       FROM eventos
       WHERE estado = 'aprobado' AND fecha_inicio >= CURRENT_DATE
       ORDER BY fecha_inicio ASC
       LIMIT 5`
    );
    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener eventos para el reloj:", error);
    res.status(500).json({ mensaje: "Error al obtener eventos" });
  }
});

// ============================================
// GET /eventos/mias - Eventos del usuario logueado, sin importar estado
// Va ANTES de /:id: como "mias" es un solo segmento igual que :id,
// si quedara después, Express probaría matchear "mias" como :id,
// fallaría la validación isInt y nunca llegaría hasta acá.
// ============================================
router.get(
  "/mias",
  verificarToken,
  async (req, res) => {
    try {
      const resultado = await pool.query(
        "SELECT * FROM eventos WHERE organizador_id = $1 ORDER BY creado_en DESC",
        [req.usuario.id]
      );
      res.json(resultado.rows);
    } catch (error) {
      console.error("Error al obtener mis eventos:", error);
      res.status(500).json({ mensaje: "Error al obtener tus eventos" });
    }
  }
);

// ============================================
// GET /eventos/:id - Detalle de un evento
// Los aprobados son públicos. Los pendientes/rechazados solo los ve su
// dueño o quien tenga aprobar_eventos; a los demás les respondemos 404,
// como si no existiera.
// ============================================
router.get(
  "/:id",
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  validar,
  async (req, res) => {
  try {
    const { id } = req.params;
    const resultado = await pool.query(
      "SELECT * FROM eventos WHERE id = $1",
      [id]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({ mensaje: "Evento no encontrado" });
    }

    const evento = resultado.rows[0];
    if (evento.estado === "aprobado") {
      return res.json(evento);
    }

    // No aprobado: pedimos token (verificarToken responde 401 si falta o
    // es inválido) y luego revisamos si es el dueño o tiene el permiso.
    return verificarToken(req, res, () => {
      const esDueno = evento.organizador_id === req.usuario.id;
      const puedeAprobar = (req.usuario.permisos || []).includes("aprobar_eventos");
      if (!esDueno && !puedeAprobar) {
        return res.status(404).json({ mensaje: "Evento no encontrado" });
      }
      res.json(evento);
    });
  } catch (error) {
    console.error("Error al obtener evento:", error);
    res.status(500).json({ mensaje: "Error al obtener el evento" });
  }
});

// ============================================
// GET /eventos/admin/eventos - Solo admin/editor: eventos por estado
// Query param opcional ?estado=pendiente|aprobado|rechazado (default: pendiente)
// Reemplaza a la antigua /admin/pendientes, que solo mostraba pendientes.
// ============================================
router.get(
  "/admin/eventos",
  verificarToken,
  requierePermiso("aprobar_eventos"),
  query("estado")
    .optional()
    .isIn(["pendiente", "aprobado", "rechazado"])
    .withMessage("estado debe ser 'pendiente', 'aprobado' o 'rechazado'"),
  validar,
  async (req, res) => {
    try {
      const estado = req.query.estado || "pendiente";
      // Pendientes: los más viejos primero (cola FIFO, hay que atenderlos).
      // Aprobados/rechazados: los más recientes primero (historial).
      const orden = estado === "pendiente" ? "ASC" : "DESC";
      // JOIN con usuarios: para revisar y decidir si aprobar/rechazar,
      // el admin necesita saber QUIÉN mandó el evento (nombre y correo),
      // no solo el organizador_id crudo.
      const resultado = await pool.query(
        `SELECT
           eventos.*,
           usuarios.nombre AS organizador_nombre,
           usuarios.email AS organizador_email
         FROM eventos
         LEFT JOIN usuarios ON usuarios.id = eventos.organizador_id
         WHERE eventos.estado = $1
         ORDER BY eventos.creado_en ${orden}`,
        [estado]
      );
      res.json(resultado.rows);
    } catch (error) {
      console.error("Error al obtener eventos por estado:", error);
      res.status(500).json({ mensaje: "Error al obtener eventos" });
    }
  }
);

// ============================================
// POST /eventos - Crear evento (organizador logueado)
// ============================================
router.post(
  "/",
  verificarToken,
  requierePermiso("crear_evento"),
  body("nombre").notEmpty().withMessage("Falta el nombre").isString().trim().isLength({ max: 255 })
    .customSanitizer(sanitizarXSS),
  body("descripcion").optional({ nullable: true }).isString().trim().isLength({ max: 2000 })
    .customSanitizer(sanitizarXSS),
  body("fecha_inicio").notEmpty().withMessage("Falta fecha_inicio").isISO8601().withMessage("fecha_inicio debe ser una fecha válida"),
  body("fecha_fin").optional({ nullable: true }).isISO8601().withMessage("fecha_fin debe ser una fecha válida"),
  body("latitud").notEmpty().withMessage("Falta latitud").isFloat({ min: -90, max: 90 }).withMessage("latitud fuera de rango"),
  body("longitud").notEmpty().withMessage("Falta longitud").isFloat({ min: -180, max: 180 }).withMessage("longitud fuera de rango"),
  body("categoria").notEmpty().withMessage("Falta categoria").isIn(["pagado", "gratuito"]).withMessage("categoria debe ser 'pagado' o 'gratuito'"),
  body("imagen_url").optional({ nullable: true }).isURL().withMessage("imagen_url debe ser una URL válida"),
  body("link_compra")
    .if(body("categoria").equals("pagado"))
    .notEmpty().withMessage("Los eventos de paga necesitan link_compra")
    .bail()
    .isURL().withMessage("link_compra debe ser una URL válida"),
  body("link_compra").optional({ nullable: true }).isURL().withMessage("link_compra debe ser una URL válida"),
  validar,
  async (req, res) => {
    try {
      const {
        nombre,
        descripcion,
        fecha_inicio,
        fecha_fin,
        latitud,
        longitud,
        categoria,
        imagen_url,
        link_compra,
      } = req.body;

      const resultado = await pool.query(
        `INSERT INTO eventos
          (nombre, descripcion, fecha_inicio, fecha_fin, latitud, longitud, categoria, imagen_url, link_compra, organizador_id, estado, fuente)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pendiente', 'local')
         RETURNING *`,
        [
          nombre,
          descripcion || null,
          fecha_inicio,
          fecha_fin || null,
          latitud,
          longitud,
          categoria,
          imagen_url || null,
          categoria === "pagado" ? link_compra : null,
          req.usuario.id,
        ]
      );

      res.status(201).json(resultado.rows[0]);
    } catch (error) {
      console.error("Error al crear evento:", error);
      res.status(500).json({ mensaje: "Error al crear el evento" });
    }
  }
);

// ============================================
// PUT /eventos/:id - Editar evento (dueño o quien tenga editar_evento)
// ============================================
router.put(
  "/:id",
  verificarToken,
  permitirDuenoOPermiso("editar_evento"),
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  body("nombre").optional().isString().trim().isLength({ max: 255 })
    .customSanitizer(sanitizarXSS),
  body("descripcion").optional({ nullable: true }).isString().trim().isLength({ max: 2000 })
    .customSanitizer(sanitizarXSS),
  body("fecha_inicio").optional().isISO8601().withMessage("fecha_inicio debe ser una fecha válida"),
  body("fecha_fin").optional({ nullable: true }).isISO8601().withMessage("fecha_fin debe ser una fecha válida"),
  body("latitud").optional().isFloat({ min: -90, max: 90 }).withMessage("latitud fuera de rango"),
  body("longitud").optional().isFloat({ min: -180, max: 180 }).withMessage("longitud fuera de rango"),
  body("categoria").optional().isIn(["pagado", "gratuito"]).withMessage("categoria debe ser 'pagado' o 'gratuito'"),
  body("imagen_url").optional({ nullable: true }).isURL().withMessage("imagen_url debe ser una URL válida"),
  body("link_compra").optional({ nullable: true }).isURL().withMessage("link_compra debe ser una URL válida"),
  validar,
  async (req, res) => {
    try {
      const { id } = req.params;
      const {
        nombre,
        descripcion,
        fecha_inicio,
        fecha_fin,
        latitud,
        longitud,
        categoria,
        imagen_url,
        link_compra,
      } = req.body;

      // Si el dueño edita su propio evento y ese evento ya estaba
      // aprobado, lo regresamos a "pendiente" para que se revise de
      // nuevo (podría estar cambiando fecha, link de compra, etc.).
      // Si quien edita es Editor/Admin (permiso global, no dueño), o si
      // el evento ya estaba pendiente/rechazado, el estado no cambia.
      const esDueno = req.eventoObjetivo.organizador_id === req.usuario.id;
      const estadoResultante =
        esDueno && req.eventoObjetivo.estado === "aprobado"
          ? "pendiente"
          : req.eventoObjetivo.estado;

      const resultado = await pool.query(
        `UPDATE eventos SET
          nombre = COALESCE($1, nombre),
          descripcion = COALESCE($2, descripcion),
          fecha_inicio = COALESCE($3, fecha_inicio),
          fecha_fin = COALESCE($4, fecha_fin),
          latitud = COALESCE($5, latitud),
          longitud = COALESCE($6, longitud),
          categoria = COALESCE($7, categoria),
          imagen_url = COALESCE($8, imagen_url),
          link_compra = COALESCE($9, link_compra),
          estado = $10::varchar,
          motivo_rechazo = CASE WHEN $10::varchar = 'pendiente' THEN NULL ELSE motivo_rechazo END
         WHERE id = $11
         RETURNING *`,
        [
          nombre,
          descripcion,
          fecha_inicio,
          fecha_fin,
          latitud,
          longitud,
          categoria,
          imagen_url,
          link_compra,
          estadoResultante,
          id,
        ]
      );

      if (resultado.rows.length === 0) {
        return res.status(404).json({ mensaje: "Evento no encontrado" });
      }

      res.json(resultado.rows[0]);
    } catch (error) {
      console.error("Error al editar evento:", error);
      res.status(500).json({ mensaje: "Error al editar el evento" });
    }
  }
);

// ============================================
// PATCH /eventos/:id/estado - Aprobar/rechazar evento (solo admin/editor)
// ============================================
router.patch(
  "/:id/estado",
  verificarToken,
  requierePermiso("aprobar_eventos"),
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  body("estado").isIn(["aprobado", "rechazado"]).withMessage("estado debe ser 'aprobado' o 'rechazado'"),
  body("motivo_rechazo")
    .if(body("estado").equals("rechazado"))
    .notEmpty().withMessage("Los rechazos necesitan un motivo")
    .bail()
    .isString().trim().isLength({ max: 500 }).withMessage("motivo_rechazo muy largo (máx. 500)")
    .customSanitizer(sanitizarXSS),
  body("motivo_rechazo").optional({ nullable: true }).isString().trim().isLength({ max: 500 })
    .customSanitizer(sanitizarXSS),
  validar,
  async (req, res) => {
    try {
      const { id } = req.params;
      const { estado, motivo_rechazo } = req.body; // 'aprobado' | 'rechazado'

      // Si se aprueba, limpiamos cualquier motivo_rechazo previo (ej. si
      // el organizador corrigió el evento y se vuelve a mandar a revisión).
      const motivoFinal = estado === "rechazado" ? motivo_rechazo : null;

      const resultado = await pool.query(
        "UPDATE eventos SET estado = $1, motivo_rechazo = $2 WHERE id = $3 RETURNING *",
        [estado, motivoFinal, id]
      );

      if (resultado.rows.length === 0) {
        return res.status(404).json({ mensaje: "Evento no encontrado" });
      }

      res.json(resultado.rows[0]);
    } catch (error) {
      console.error("Error al actualizar estado del evento:", error);
      res.status(500).json({ mensaje: "Error al actualizar el estado" });
    }
  }
);

// ============================================
// DELETE /eventos/:id - Eliminar evento
// ============================================
router.delete(
  "/:id",
  verificarToken,
  permitirDuenoOPermiso("eliminar_evento"),
  param("id").isInt({ min: 1 }).withMessage("id inválido"),
  validar,
  async (req, res) => {
    try {
      const { id } = req.params;
      const resultado = await pool.query(
        "DELETE FROM eventos WHERE id = $1 RETURNING id",
        [id]
      );

      if (resultado.rows.length === 0) {
        return res.status(404).json({ mensaje: "Evento no encontrado" });
      }

      res.json({ mensaje: "Evento eliminado correctamente" });
    } catch (error) {
      console.error("Error al eliminar evento:", error);
      res.status(500).json({ mensaje: "Error al eliminar el evento" });
    }
  }
);

export default router;
