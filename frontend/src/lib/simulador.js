// Simulador de la landing pública (sin sesión no se puede llamar a simular_prestamo()).
// Replica cronograma() de supabase/04_sedes_tcea_limite.sql: la base de datos es la que manda.
//   * Tasa efectiva de 30 días: i = (1 + TCEA)^(30/360) − 1
//   * Cuota fija (sistema francés); la última cuota absorbe el redondeo.

export const TCEA_PCT = 30;          // debe coincidir con configuracion.tasa_interes_pct
export const PLAZO_MIN = 1;          // 1 mes
export const PLAZO_MAX = 60;         // 5 años
export const TOPE_CLIENTE = 10000;   // debe coincidir con configuracion.tope_capital_cliente

const redondear = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

export function calcular(monto, plazo, tceaPct) {
  const i = Math.pow(1 + tceaPct / 100, 30 / 360) - 1;
  const r = i === 0 ? monto / plazo : (monto * i * Math.pow(1 + i, plazo)) / (Math.pow(1 + i, plazo) - 1);
  const cuota = redondear(r);
  const total = redondear(r * plazo);
  return { cuota, total, interes: redondear(total - monto) };
}

export const textoPlazo = (n) => {
  if (n % 12 === 0) return `${n / 12} ${n === 12 ? 'año' : 'años'}`;
  return `${n} ${n === 1 ? 'mes' : 'meses'}`;
};
