import { Router } from 'express';
import { autenticar } from '../middlewares/auth.js';
import { permitir } from '../middlewares/roles.js';
import {
  crearEnlace, cobrarYape, verificarEnlace, cerrarEnlacesAnulados, webhook, estadoPago, config,
} from '../controllers/pagosEnLinea.controller.js';

const r = Router();

// Públicas: Mercado Pago avisa los pagos y el cliente consulta el resultado
r.post('/webhook', webhook);
r.get('/estado/:paymentId', estadoPago);

// Personal
r.get('/config', autenticar, config);
r.post('/enlaces', autenticar, permitir('administrador', 'cobranzas'), crearEnlace);
r.post('/yape', autenticar, permitir('administrador', 'cobranzas'), cobrarYape);
r.post('/enlaces/cerrar-anulados', autenticar, permitir('administrador', 'cobranzas'), cerrarEnlacesAnulados);
r.post('/enlaces/:id/verificar', autenticar, permitir('administrador', 'gerente', 'cobranzas'), verificarEnlace);

export default r;
