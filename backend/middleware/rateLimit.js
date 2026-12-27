import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

// Limitadores de las rutas públicas de /api/auth. La IP sale de req.ip (trust
// proxy = 1 en index.js, por el proxy de Fly). El tráfico que pasa por el
// proxy del frontend comparte la IP del edge: por eso el login solo cuenta
// intentos fallidos y el tope va por usuario, no por IP.

/**
 * Clave del login: usuario + IP, para que los errores de una empleada no
 * bloqueen a las demás (todas comparten la IP del edge).
 */
export function claveLogin(req) {
  const usuario = Number(req.body?.usuario_id) || 'sin-usuario';
  return `${usuario}|${ipKeyGenerator(req.ip ?? '')}`;
}

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: claveLogin,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.' },
});

/**
 * Techo por IP contra quien prueba contraseñas de muchos usuarios. Alto a
 * propósito: lo comparten todas las sucursales.
 */
export const loginLimiterIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.' },
});

export const busquedaLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Demasiadas búsquedas. Espera un momento.' },
});

/**
 * Techo por hora contra quien enumera despacio. Alto a propósito: lo comparten
 * todos los empleados (misma IP del edge) y cada tecla del login es una
 * búsqueda; barrer la plantilla requiere miles.
 */
export const busquedaLimiterHora = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Demasiadas búsquedas. Espera un momento.' },
});

/**
 * Entrada a la demo: cuenta todas las peticiones. No usa loginLimiter porque
 * unos cuantos errores (la base despertando) cerrarían la demo a todos los que
 * comparten la IP del edge.
 */
export const demoLoginLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'La demo está recibiendo muchas visitas. Espera un momento.' },
});
