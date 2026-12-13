// Prueba el token sin necesidad de login:  npm run probar:dni 12345678 · npm run probar:rep 20XXXXXXXXX
import { consultarDni, consultarRuc, consultarRepresentantes } from '../services/consultaDocumento.js';

const [tipo, numero] = process.argv.slice(2);
try {
  const r = tipo === 'ruc' ? await consultarRuc(numero)
    : tipo === 'rep' ? await consultarRepresentantes(numero)
    : await consultarDni(numero);
  console.log('OK:', r);
} catch (e) {
  console.error('ERROR:', e.status, e.message);
  process.exit(1);
}