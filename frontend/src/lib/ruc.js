// RUC 10 de una persona natural: SUNAT lo forma con su DNI.
// 10 + DNI + dígito verificador (módulo 11). Igual que ruc_de_dni() en 37_factura_persona_con_ruc.sql.
export function rucDeDni(dni) {
  if (!/^\d{8}$/.test(dni || '')) return '';
  const base = `10${dni}`;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = [...base].reduce((s, d, i) => s + Number(d) * pesos[i], 0);
  let dig = 11 - (suma % 11);
  if (dig === 10) dig = 0; else if (dig === 11) dig = 1;
  return base + dig;
}

// Qué le falta a un RUC para ser válido ('' si es válido): 11 dígitos, empieza en 10 o 20
// y su dígito verificador cuadra. Igual que ruc_valido() en 40_validar_ruc_factura.sql.
export function problemaRuc(ruc) {
  const r = String(ruc || '').trim();
  if (!/^\d{11}$/.test(r)) return 'El RUC debe tener 11 dígitos';
  if (!/^(10|20)/.test(r)) return 'El RUC debe empezar en 10 (persona natural) o 20 (empresa)';
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = [...r.slice(0, 10)].reduce((s, d, i) => s + Number(d) * pesos[i], 0);
  let dig = 11 - (suma % 11);
  if (dig === 10) dig = 0; else if (dig === 11) dig = 1;
  if (Number(r[10]) !== dig) return 'RUC no válido: el dígito verificador no coincide';
  return '';
}
