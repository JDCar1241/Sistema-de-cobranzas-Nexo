// Cabeceras de seguridad y límite de peticiones, sin dependencias externas.
import { HttpError } from '../utils/HttpError.js';

// Es una API JSON: no sirve HTML, así que la política puede ser la más estricta.
export function cabeceras(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-site',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Cache-Control': 'no-store',
  });
  res.removeHeader('X-Powered-By');
  next();
}

// Ventana fija en memoria por IP. Suficiente para una sola instancia (Render free/starter).
export function limitar({ max, ventanaMs = 60_000, mensaje = 'Demasiadas solicitudes. Espera un momento e intenta de nuevo.' }) {
  const golpes = new Map();

  setInterval(() => {
    const ahora = Date.now();
    for (const [ip, v] of golpes) if (v.reinicio <= ahora) golpes.delete(ip);
  }, ventanaMs).unref();

  return (req, res, next) => {
    const ahora = Date.now();
    const ip = req.ip || 'desconocida';
    let v = golpes.get(ip);
    if (!v || v.reinicio <= ahora) {
      v = { n: 0, reinicio: ahora + ventanaMs };
      golpes.set(ip, v);
    }
    v.n += 1;
    res.set('RateLimit-Remaining', String(Math.max(max - v.n, 0)));
    if (v.n > max) {
      res.set('Retry-After', String(Math.ceil((v.reinicio - ahora) / 1000)));
      return next(new HttpError(429, mensaje));
    }
    next();
  };
}
