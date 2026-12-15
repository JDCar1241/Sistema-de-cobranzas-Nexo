import { Router } from 'express';
import { autenticar } from '../middlewares/auth.js';
import { asyncH, HttpError } from '../utils/HttpError.js';
import { enviarComprobante, facturacionActiva } from '../services/facturacion.js';

// Envío de boletas y facturas a SUNAT, directo o por Nubefact (services/facturacion.js).
// Cualquier usuario del sistema puede pedir el envío; el resultado completo (enlaces,
// QR) se lee desde la base, donde cada uno ve solo los comprobantes de su sede.
const r = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

r.use(autenticar);

r.post('/:id/sunat', asyncH(async (req, res) => {
  if (!UUID.test(req.params.id)) throw new HttpError(404, 'Comprobante no encontrado');
  if (!facturacionActiva()) return res.json({ estado: 'apagado' });
  const fila = await enviarComprobante(req.params.id);
  if (!fila) throw new HttpError(404, 'Comprobante no encontrado');
  res.json({ estado: fila.estado, mensaje: fila.mensaje ?? null });
}));

export default r;
