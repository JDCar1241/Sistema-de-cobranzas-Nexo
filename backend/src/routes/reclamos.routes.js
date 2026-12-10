import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { asyncH, HttpError } from '../utils/HttpError.js';
import { limitar } from '../middlewares/seguridad.js';

// Libro de Reclamaciones: rutas PÚBLICAS (sin sesión). El insert lo hace el backend con la
// service key, porque en la base el público no tiene permiso de escritura (09_libro_reclamaciones.sql).
const r = Router();

const DOCUMENTO = {
  DNI: /^\d{8}$/,
  RUC: /^\d{11}$/,
  CE: /^[A-Za-z0-9]{9,12}$/,
  PASAPORTE: /^[A-Za-z0-9]{6,12}$/,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TELEFONO = /^[0-9+\s()-]{6,20}$/;

const texto = (v) => (typeof v === 'string' ? v.trim() : '');
const largo = (v, min, max, campo) => {
  if (v.length < min || v.length > max) {
    throw new HttpError(400, `${campo}: debe tener entre ${min} y ${max} caracteres`);
  }
  return v;
};

// Lista de sedes para el formulario (la tabla sedes solo se lee con sesión; esto es solo código y nombre)
r.get('/sedes', asyncH(async (_req, res) => {
  const { data, error } = await supabase.from('sedes').select('codigo, nombre').order('nombre');
  if (error) throw new HttpError(500, 'No se pudieron cargar las sedes');
  res.json(data);
}));

const crear = asyncH(async (req, res) => {
  const b = req.body ?? {};

  const sede = texto(b.sede);
  const tipo = texto(b.tipo);
  const tipoDoc = texto(b.cliente_tipo_doc).toUpperCase();
  const documento = texto(b.cliente_documento);
  const email = texto(b.cliente_email).toLowerCase();
  const telefono = texto(b.cliente_telefono);

  if (!sede) throw new HttpError(400, 'Elige la sede');
  if (!['reclamo', 'queja'].includes(tipo)) throw new HttpError(400, 'Elige si es un reclamo o una queja');
  if (!DOCUMENTO[tipoDoc]) throw new HttpError(400, 'Tipo de documento inválido');
  if (!DOCUMENTO[tipoDoc].test(documento)) throw new HttpError(400, `El número de ${tipoDoc} no es válido`);
  if (!EMAIL.test(email)) throw new HttpError(400, 'Correo inválido');
  if (!TELEFONO.test(telefono)) throw new HttpError(400, 'Teléfono inválido');

  const fila = {
    sede,
    tipo,
    cliente_nombre: largo(texto(b.cliente_nombre), 3, 120, 'Nombre'),
    cliente_tipo_doc: tipoDoc,
    cliente_documento: documento,
    cliente_telefono: telefono,
    cliente_email: email,
    cliente_domicilio: largo(texto(b.cliente_domicilio), 5, 200, 'Domicilio'),
    detalle: largo(texto(b.detalle), 10, 2000, 'Detalle'),
    pedido: largo(texto(b.pedido), 5, 1000, 'Pedido'),
    servicio: texto(b.servicio) ? largo(texto(b.servicio), 1, 200, 'Servicio') : null,
    monto_reclamado: null,
  };

  if (b.monto_reclamado !== undefined && b.monto_reclamado !== null && b.monto_reclamado !== '') {
    const monto = Number(b.monto_reclamado);
    if (!Number.isFinite(monto) || monto < 0 || monto > 999999999) throw new HttpError(400, 'Monto reclamado inválido');
    fila.monto_reclamado = Math.round(monto * 100) / 100;
  }

  const { data, error } = await supabase.from('reclamos').insert(fila).select('codigo').single();
  if (error) {
    if (error.code === '23503') throw new HttpError(400, 'La sede elegida no existe');
    if (error.code === '23514') throw new HttpError(400, 'Revisa los datos del formulario');
    console.error('reclamos insert', error);
    throw new HttpError(500, 'No se pudo registrar el reclamo. Intenta de nuevo.');
  }
  res.status(201).json({ codigo: data.codigo });
});

// 5 envíos por hora por IP para evitar spam
r.post('/', limitar({
  max: 5,
  ventanaMs: 3_600_000,
  mensaje: 'Has enviado demasiados reclamos desde esta conexión. Intenta de nuevo en una hora.',
}), crear);

export default r;