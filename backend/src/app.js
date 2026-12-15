import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { cabeceras, limitar } from './middlewares/seguridad.js';
import documentos from './routes/documentos.routes.js';
import usuarios from './routes/usuarios.routes.js';
import pagosEnLinea from './routes/pagosEnLinea.routes.js';
import reclamos from './routes/reclamos.routes.js';
import comprobantes from './routes/comprobantes.routes.js';


const app = express();

// Render pone un proxy delante: así req.ip es la IP real del cliente
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(cabeceras);
app.use(cors({
  origin: (origin, cb) => (!origin || env.frontendUrls.includes(origin)
    ? cb(null, true)
    : cb(Object.assign(new Error('Origen no permitido'), { status: 403 }))),
  methods: ['GET', 'POST', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 600,
}));
// La foto del voucher viaja en el cuerpo: esa ruta acepta hasta 6 MB, el resto 100 KB
const jsonChico = express.json({ limit: '100kb' });
const jsonConFoto = express.json({ limit: '6mb' });
app.use((req, res, next) => (req.path === '/api/pagos-en-linea/transferencia' ? jsonConFoto : jsonChico)(req, res, next));

app.get('/api/salud', (_req, res) => res.json({ ok: true }));
// Los avisos de Mercado Pago no pasan por el límite (vienen de pocas IPs y no deben perderse)
const limiteGeneral = limitar({ max: 120 });
app.use('/api', (req, res, next) => (req.path.startsWith('/pagos-en-linea/webhook') ? next() : limiteGeneral(req, res, next)));
// Cada consulta de DNI/RUC consume el plan del proveedor
app.use('/api/documentos', limitar({ max: 20, mensaje: 'Demasiadas consultas de documentos. Espera un minuto.' }), documentos);
app.use('/api/usuarios', usuarios);
app.use('/api/pagos-en-linea', pagosEnLinea);
app.use('/api/reclamos', reclamos);
app.use('/api/comprobantes', comprobantes);

app.use((_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Solicitud demasiado grande' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 && !err.status ? 'Error interno del servidor' : err.message });
});

export default app;
