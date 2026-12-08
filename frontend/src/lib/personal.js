// Datos de apoyo para las pantallas de personal (usuarios por sede).
import { VEN_TODAS } from './sedes';

// Orden en que se muestran los cargos y qué puede hacer cada uno
export const CARGOS = [
  { rol: 'asesor', icono: 'userPlus', texto: 'Registra clientes y préstamos de su sede. Tiene un límite diario de préstamos.' },
  { rol: 'recepcionista', icono: 'users', texto: 'Atiende en la sede: registra clientes y préstamos, con el mismo límite diario.' },
  { rol: 'cobranzas', icono: 'card', texto: 'Registra pagos y contacta a los clientes con cuotas vencidas de su sede.' },
  { rol: 'gerente', icono: 'bars', texto: 'Ve indicadores y reportes y aprueba solicitudes. Puede ver todas las sedes.' },
  { rol: 'administrador', icono: 'shield', texto: 'Acceso completo, incluida la gestión de usuarios. Ve todas las sedes.' },
];

// Clave de grupo para el personal: su sede, o "direccion" si ve todas las sedes sin tener una
export const DIRECCION = '__direccion';
export const SIN_SEDE = '__sin_sede';
export const grupoDe = (u) => u.sede || (VEN_TODAS.includes(u.rol) ? DIRECCION : SIN_SEDE);

export const iniciales = (nombre = '') =>
  nombre.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || '?';

const TONOS = ['av-salvia', 'av-durazno', 'av-rosa', 'av-crema'];
export const tonoAvatar = (texto = '') =>
  TONOS[[...texto].reduce((s, c) => s + c.charCodeAt(0), 0) % TONOS.length];

// Contraseña inicial legible (sin 0/O ni 1/l para dictarla sin errores)
export function generarClave(largo = 10) {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(largo));
  return [...r].map((n) => abc[n % abc.length]).join('');
}
