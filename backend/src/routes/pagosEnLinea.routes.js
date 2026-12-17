import { Router } from 'express';
import { autenticar } from '../middlewares/auth.js';
import { permitir } from '../middlewares/roles.js';
import { limitar } from '../middlewares/seguridad.js';
import {
  crearEnlace, cobrarYape, cobrarTransferencia, verificarEnlace, cerrarEnlacesAnulados, webhook, estadoPago, config,
} from '../controllers/pagosEnLinea.controller.js';

const r = Router();

// Públicas: Mercado Pago avisa los pagos y el cliente consulta el resultado
r.post('/webhook', webhook);
r.get('/estado/:paymentId', estadoPago);

// Personal
r.get('/config', autenticar, config);
r.post('/enlaces', autenticar, permitir('administrador', 'asesor'), crearEnlace);
r.post('/yape', autenticar, permitir('administrador', 'asesor'), cobrarYape);
// Cada foto se lee con IA (cuesta): como máximo 15 por minuto
r.post('/transferencia', limitar({ max: 15, mensaje: 'Demasiados vouchers seguidos. Espera un minuto.' }),
  autenticar, permitir('administrador', 'asesor'), cobrarTransferencia);
r.post('/enlaces/cerrar-anulados', autenticar, permitir('administrador', 'asesor'), cerrarEnlacesAnulados);
r.post('/enlaces/:id/verificar', autenticar, permitir('administrador', 'gerente', 'asesor'), verificarEnlace);

export default r;
