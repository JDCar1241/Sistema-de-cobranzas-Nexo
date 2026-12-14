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
