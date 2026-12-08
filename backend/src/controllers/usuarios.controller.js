import { supabase } from '../config/supabase.js';
import { asyncH, HttpError } from '../utils/HttpError.js';

const ROLES = ['administrador', 'asesor', 'recepcionista', 'cobranzas', 'gerente'];
// Gerente y administrador pueden no tener sede (ven todas); el resto necesita una.
const SIN_SEDE = ['administrador', 'gerente'];

// Traduce los errores de la base al guardar un perfil
function errorPerfil(e, accion) {
  if (e.code === '23503') return new HttpError(400, 'La sede elegida no existe');
  if (e.code === '23514') return new HttpError(400, 'Asesores, recepción y cobranzas deben tener una sede');
  return new HttpError(500, `No se pudo ${accion} el usuario`);
}

const leerSede = (sede) => (sede === '' || sede === undefined ? null : sede);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const listar = asyncH(async (_req, res) => {
  const { data: perfiles, error } = await supabase
    .from('perfiles').select('id, nombre, rol, sede, activo, created_at').order('created_at');
  if (error) throw new HttpError(500, 'No se pudo listar usuarios');

  const { data: auth, error: e2 } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (e2) throw new HttpError(500, 'No se pudo listar usuarios');
  const emails = new Map(auth.users.map((u) => [u.id, u.email]));

  res.json(perfiles.map((p) => ({ ...p, email: emails.get(p.id) ?? null })));
});

export const crear = asyncH(async (req, res) => {
  const { email, password, nombre, rol } = req.body ?? {};
  const sede = leerSede(req.body?.sede);
  if (!EMAIL.test(email ?? '')) throw new HttpError(400, 'Correo inválido');
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres');
  if (!nombre?.trim()) throw new HttpError(400, 'El nombre es obligatorio');
  if (!ROLES.includes(rol)) throw new HttpError(400, `Rol inválido. Opciones: ${ROLES.join(', ')}`);
  if (sede !== null && typeof sede !== 'string') throw new HttpError(400, 'Sede inválida');
  if (!sede && !SIN_SEDE.includes(rol)) throw new HttpError(400, 'Elige la sede del usuario');

  const { data, error } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) {
    const existe = error.code === 'email_exists' || /already/i.test(error.message);
    throw new HttpError(existe ? 409 : 400, existe ? 'Ya existe un usuario con ese correo' : error.message);
  }

  const { error: e2 } = await supabase.from('perfiles').insert({ id: data.user.id, nombre: nombre.trim(), rol, sede });
  if (e2) {
    await supabase.auth.admin.deleteUser(data.user.id); // no dejar usuario sin perfil
    throw errorPerfil(e2, 'crear');
  }
  res.status(201).json({ id: data.user.id, email, nombre: nombre.trim(), rol, sede, activo: true });
});

export const actualizar = asyncH(async (req, res) => {
  const { id } = req.params;
  if (!UUID.test(id)) throw new HttpError(404, 'Usuario no encontrado');
  const { nombre, rol, activo, sede } = req.body ?? {};
  const cambios = {};

  if (nombre !== undefined) {
    if (typeof nombre !== 'string' || !nombre.trim()) throw new HttpError(400, 'El nombre no puede estar vacío');
    cambios.nombre = nombre.trim();
  }
  if (rol !== undefined) {
    if (!ROLES.includes(rol)) throw new HttpError(400, 'Rol inválido');
    cambios.rol = rol;
  }
  if (sede !== undefined) {
    if (sede !== null && sede !== '' && typeof sede !== 'string') throw new HttpError(400, 'Sede inválida');
    cambios.sede = leerSede(sede);
  }
  if (activo !== undefined) {
    if (typeof activo !== 'boolean') throw new HttpError(400, 'activo debe ser true o false');
    cambios.activo = activo;
  }
  if (!Object.keys(cambios).length) throw new HttpError(400, 'No hay cambios que aplicar');

  if (id === req.user.id && (cambios.activo === false || (cambios.rol && cambios.rol !== 'administrador'))) {
    throw new HttpError(400, 'No puedes desactivarte ni quitarte tu propio rol de administrador');
  }

  const { data, error } = await supabase.from('perfiles').update(cambios).eq('id', id).select().maybeSingle();
  if (error) throw errorPerfil(error, 'actualizar');
  if (!data) throw new HttpError(404, 'Usuario no encontrado');
  res.json(data);
});

export const cambiarPassword = asyncH(async (req, res) => {
  if (!UUID.test(req.params.id)) throw new HttpError(404, 'Usuario no encontrado');
  const { password } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres');
  const { error } = await supabase.auth.admin.updateUserById(req.params.id, { password });
  if (error) throw new HttpError(400, 'No se pudo cambiar la contraseña');
  res.json({ ok: true });
});