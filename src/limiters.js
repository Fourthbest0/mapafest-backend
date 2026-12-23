import rateLimit from "express-rate-limit";

// Limite global: aplica a toda la API, protege contra abuso general/DoS básico.
export const limiterGlobal = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 300, // 300 requests por IP en esa ventana
  standardHeaders: true, // manda info del límite en headers RateLimit-*
  legacyHeaders: false,
  message: { mensaje: "Demasiadas solicitudes, intenta de nuevo más tarde." },
});

// Limite estricto para login: previene fuerza bruta de contraseñas.
export const limiterLogin = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 5, // solo 5 intentos por IP en esa ventana
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // los logins exitosos no cuentan para el límite
  message: { mensaje: "Demasiados intentos de inicio de sesión. Espera 15 minutos." },
});

// Limite para canjear el código del reloj: evita adivinar códigos de 6
// dígitos probando muchos seguidos.
export const limiterCanjeReloj = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 10, // 10 intentos por IP en esa ventana
  standardHeaders: true,
  legacyHeaders: false,
  message: { mensaje: "Demasiados intentos. Espera 15 minutos." },
});

// Limite medio para búsquedas de Ticketmaster: cada llamada puede disparar
// hasta 5 requests a la API externa, hay que cuidar la cuota gratuita.
// En dev es más permisivo porque el hot-reload de Vite + StrictMode
// (que monta los useEffect dos veces) consume el límite muy rápido
// nomás probando la app normal, sin que sea abuso real.
const esProduccion = process.env.NODE_ENV === "production";

export const limiterTicketmaster = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutos
  max: esProduccion ? 20 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { mensaje: "Demasiadas búsquedas de eventos. Espera unos minutos." },
});