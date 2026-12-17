import { asyncH, HttpError } from '../utils/HttpError.js';
import { consultarDni, consultarRuc, consultarRepresentantes } from '../services/consultaDocumento.js';

export const porDni = asyncH(async (req, res) => {
  const { dni } = req.params;
  if (!/^\d{8}$/.test(dni)) throw new HttpError(400, 'El DNI debe tener 8 dígitos');
  res.json(await consultarDni(dni));
});

export const porRuc = asyncH(async (req, res) => {
  const { ruc } = req.params;
  if (!/^(10|20)\d{9}$/.test(ruc)) throw new HttpError(400, 'El RUC debe tener 11 dígitos y empezar con 10 o 20');
  // RUC 10 (persona natural): solo si existe y su estado. RUC 20: también los representantes
  // legales, a la vez; si esa consulta falla, el RUC igual responde
  const [empresa, representantes] = await Promise.all([
    consultarRuc(ruc),
    ruc.startsWith('20') ? consultarRepresentantes(ruc).catch(() => null) : null,
  ]);
  res.json({ ...empresa, representantes });
});