import 'dotenv/config';

const requeridas = ['APIPERU_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'FRONTEND_URL'];
const faltantes = requeridas.filter((k) => !process.env[k]);
if (faltantes.length) {
  console.error(`Faltan variables en backend/.env: ${faltantes.join(', ')}`);
  process.exit(1);
}

const sinBarra = (s) => s?.trim().replace(/\/+$/, '') || null;
const lista = (s) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export const env = {
  port: Number(process.env.PORT) || 3000,
  apiperuToken: process.env.APIPERU_TOKEN,
  supabaseUrl: sinBarra(process.env.SUPABASE_URL),
  supabaseServiceKey: process.env.SUPABASE_SERVICE_KEY,
  frontendUrls: process.env.FRONTEND_URL.split(',').map(sinBarra),

  // Pagos en línea (opcionales: sin MP_ACCESS_TOKEN la pasarela queda apagada)
  mpAccessToken: process.env.MP_ACCESS_TOKEN?.trim() || null,
  mpWebhookSecret: process.env.MP_WEBHOOK_SECRET?.trim() || null,
  // Public Key de la misma cuenta: para cobrar Yape con celular y código de aprobación
  mpPublicKey: process.env.MP_PUBLIC_KEY?.trim() || null,
  mpApiUrl: sinBarra(process.env.MP_API_URL) || 'https://api.mercadopago.com',
  // Dirección pública de este backend para recibir los avisos de Mercado Pago.
  // Render la define sola en RENDER_EXTERNAL_URL.
  publicApiUrl: sinBarra(process.env.PUBLIC_API_URL) || sinBarra(process.env.RENDER_EXTERNAL_URL),

  // Transferencias con foto del voucher leída por IA (opcional: sin clave, apagado)
  anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
  // A quién deben ir las transferencias: palabras del nombre y números de cuenta de Nexo
  nexoBeneficiario: lista(process.env.NEXO_BENEFICIARIO),
  nexoCuentas: lista(process.env.NEXO_CUENTAS),
  // Cómo se muestra la cuenta al cobrar (opcionales): titular y banco
  nexoTitular: process.env.NEXO_TITULAR?.trim() || null,
  nexoBanco: process.env.NEXO_BANCO?.trim() || null,

  // Facturación electrónica con Nubefact (opcional: sin RUTA y TOKEN no se envía nada a SUNAT)
  nubefactRuta: process.env.NUBEFACT_RUTA?.trim() || null,
  nubefactToken: process.env.NUBEFACT_TOKEN?.trim() || null,
  // Series de la cuenta de Nubefact (4 caracteres: F... facturas, B... boletas)
  nubefactSerieFactura: process.env.NUBEFACT_SERIE_FACTURA?.trim() || 'FFF1',
  nubefactSerieBoleta: process.env.NUBEFACT_SERIE_BOLETA?.trim() || 'BBB1',
  // 'demo' (cuenta de pruebas, sin efecto tributario) o 'produccion'
  nubefactModo: process.env.NUBEFACT_MODO?.trim() === 'produccion' ? 'produccion' : 'demo',
};
