// Colores de vencimiento (punto 2 del profesor):
//   rojo     → moroso (tiene una cuota vencida sin pagar)
//   amarillo → vence hoy
//   verde    → vence en la semana actual (lunes a domingo)
//   negro    → pagado, o vence más adelante
import { hoyLima } from './fmt.js';

// Domingo de la semana de `hoy` (semana de lunes a domingo), en formato AAAA-MM-DD
export function finDeSemana(hoy) {
  const d = new Date(`${hoy}T12:00:00Z`);
  const dia = d.getUTCDay();                       // 0 = domingo
  d.setUTCDate(d.getUTCDate() + (dia === 0 ? 0 : 7 - dia));
  return d.toISOString().slice(0, 10);
}

// Último día del mes de `hoy`, en formato AAAA-MM-DD
export function finDeMes(hoy) {
  const [a, m] = hoy.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}

// Color de algo que vence en `fechaVence`; si ya está pagado, siempre negro
export function colorVencimiento(fechaVence, pendiente, hoy = hoyLima()) {
  if (!pendiente || !fechaVence) return 'negro';
  const f = String(fechaVence).slice(0, 10);
  if (f < hoy) return 'rojo';
  if (f === hoy) return 'amarillo';
  if (f <= finDeSemana(hoy)) return 'verde';
  return 'negro';
}

export const TEXTO_COLOR = {
  rojo: 'Moroso',
  amarillo: 'Vence hoy',
  verde: 'Vence esta semana',
  negro: '',
};
