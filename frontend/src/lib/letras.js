// Montos en letras para contratos: 1250.5 → "mil doscientos cincuenta con 50/100 soles"

const UNIDADES = [
  '', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis',
  'veintisiete', 'veintiocho', 'veintinueve',
];
const DECENAS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos',
  'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function hasta999(n) {
  if (n === 100) return 'cien';
  const c = Math.floor(n / 100);
  const r = n % 100;
  const dec = r < 30
    ? UNIDADES[r]
    : DECENAS[Math.floor(r / 10)] + (r % 10 ? ` y ${UNIDADES[r % 10]}` : '');
  return [CENTENAS[c], dec].filter(Boolean).join(' ');
}

// Delante de "mil" y "millones": "veintiuno" → "veintiún", "uno" → "un"
const apocope = (t) => t.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');

export function enteroEnLetras(n) {
  if (n === 0) return 'cero';
  const millones = Math.floor(n / 1e6);
  const miles = Math.floor((n % 1e6) / 1000);
  const resto = n % 1000;
  const partes = [];
  if (millones) partes.push(millones === 1 ? 'un millón' : `${apocope(hasta999(millones))} millones`);
  if (miles) partes.push(miles === 1 ? 'mil' : `${apocope(hasta999(miles))} mil`);
  if (resto) partes.push(hasta999(resto));
  return partes.join(' ');
}

export function montoEnLetras(monto) {
  const centimos = Math.round(Number(monto) * 100);
  const entero = Math.floor(centimos / 100);
  const dec = String(centimos % 100).padStart(2, '0');
  return `${enteroEnLetras(entero)} con ${dec}/100 soles`;
}
