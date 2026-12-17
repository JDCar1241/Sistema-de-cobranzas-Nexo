// Simulador de la landing pública (sin sesión no se puede llamar a simular_prestamo()).
// Replica cronograma() de supabase/13_tasa_mensual_sin_parciales.sql: la base de datos es la que manda.
//   * TCEA de 30 % anual (49_tcea_30_anual.sql): tasa efectiva de 30 días i = 1,30^(1/12) − 1 ≈ 2,21 %
//   * Cuota fija (sistema francés); la última cuota absorbe el redondeo.

export const TCEA_PCT = 30;          // debe coincidir con configuracion.tcea_pct
export const TASA_MENSUAL_PCT = (Math.pow(1 + TCEA_PCT / 100, 1 / 12) - 1) * 100;   // ≈ 2,2104 % (configuracion.tasa_interes_pct)
export const MORA_DIARIA_PCT = 1;    // debe coincidir con configuracion.mora_diaria_pct (20_mora_y_extrajudicial.sql)
export const PLAZO_MIN = 1;          // 1 mes
export const PLAZO_MAX = 60;         // 5 años
export const MONTO_MIN = 100;        // solo el inicio de la barra del simulador: el sistema no tiene monto mínimo
export const TOPE_CLIENTE = 10000;   // debe coincidir con configuracion.tope_capital_cliente

const redondear = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

export function calcular(monto, plazo, tasaMensualPct) {
  const i = tasaMensualPct / 100;
  const r = i === 0 ? monto / plazo : (monto * i * Math.pow(1 + i, plazo)) / (Math.pow(1 + i, plazo) - 1);
  const cuota = redondear(r);
  const total = redondear(r * plazo);
  return { cuota, total, interes: redondear(total - monto) };
}

export const textoPlazo = (n) => {
  if (n % 12 === 0) return `${n / 12} ${n === 12 ? 'año' : 'años'}`;
  return `${n} ${n === 1 ? 'mes' : 'meses'}`;
};
