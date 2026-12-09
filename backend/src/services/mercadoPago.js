// ÚNICO archivo que conoce la API de Mercado Pago.
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';

export const pasarelaActiva = () => Boolean(env.mpAccessToken);

async function llamar(metodo, ruta, cuerpo, extra = {}) {
  if (!pasarelaActiva()) throw new HttpError(503, 'La pasarela de pagos no está configurada');

  let resp;
  try {
    resp = await fetch(`${env.mpApiUrl}${ruta}`, {
      method: metodo,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.mpAccessToken}`,
        ...extra,
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(502, 'No se pudo contactar a Mercado Pago. Intenta de nuevo.');
  }

  const json = await resp.json().catch(() => null);
  if (resp.status === 401 || resp.status === 403) {
    console.error('[mercadopago] Credencial rechazada (revisa MP_ACCESS_TOKEN)', json?.message ?? '');
    throw new HttpError(502, 'Mercado Pago rechazó la credencial de la empresa');
  }
  if (resp.status === 404) return null;
  if (!resp.ok) {
    console.error(`[mercadopago] ${metodo} ${ruta} -> ${resp.status}`, json?.message ?? json);
    throw new HttpError(502, 'Mercado Pago no pudo procesar la solicitud. Intenta de nuevo.');
  }
  return json;
}

// Cuerpo de la preferencia de Checkout Pro (se separa para poder probarlo)
export function cuerpoPreferencia({ enlaceId, importe, titulo, descripcion, correo, venceAt }) {
  // Mercado Pago solo acepta volver a una dirección pública (https): si FRONTEND_URL
  // lista varias (p. ej. localhost y Render), se usa la primera https
  const front = env.frontendUrls.find((u) => u.startsWith('https://')) ?? env.frontendUrls[0];
  const volver = `${front}/pago/resultado`;
  const cuerpo = {
    items: [{
      id: enlaceId,
      title: titulo,
      description: descripcion,
      quantity: 1,
      currency_id: 'PEN',
      unit_price: Number(importe),
    }],
    external_reference: enlaceId,
    back_urls: { success: volver, pending: volver, failure: volver },
    expires: true,
    expiration_date_from: new Date().toISOString(),
    expiration_date_to: venceAt.toISOString(),
    payment_methods: { installments: 1 },
    statement_descriptor: 'NEXO COBRANZAS',
  };
  // Volver solo a la página de resultado tras pagar; MP lo rechaza si la dirección no es https
  if (front.startsWith('https://')) cuerpo.auto_return = 'approved';
  if (correo) cuerpo.payer = { email: correo };
  // Mercado Pago solo puede avisar a una dirección pública
  if (env.publicApiUrl) cuerpo.notification_url = `${env.publicApiUrl}/api/pagos-en-linea/webhook`;
  return cuerpo;
}

// Cierra un link: Mercado Pago deja de aceptar pagos por esa preferencia
export async function cerrarPreferencia(preferenciaId) {
  await llamar('PUT', `/checkout/preferences/${encodeURIComponent(preferenciaId)}`, {
    expires: true,
    expiration_date_to: new Date().toISOString(),
  });
}

export async function crearPreferencia(datos) {
  const pref = await llamar('POST', '/checkout/preferences', cuerpoPreferencia(datos), {
    'X-Idempotency-Key': datos.enlaceId,
  });
  if (!pref?.id || !pref?.init_point) throw new HttpError(502, 'Mercado Pago no devolvió el link de pago');
  return { id: pref.id, url: pref.init_point };
}

export const obtenerPago = (id) => llamar('GET', `/v1/payments/${encodeURIComponent(id)}`);

export async function buscarPagosAprobados(enlaceId) {
  const q = new URLSearchParams({ external_reference: enlaceId, status: 'approved', limit: '50' });
  const r = await llamar('GET', `/v1/payments/search?${q}`);
  return r?.results ?? [];
}

// Verifica la firma x-signature de un aviso de Mercado Pago.
// Devuelve null si no se puede verificar (sin clave o sin firma), true/false si sí.
export function firmaValida({ firma, requestId, dataId }) {
  if (!env.mpWebhookSecret || !firma) return null;
  const partes = Object.fromEntries(
    String(firma).split(',').map((p) => p.split('=').map((s) => s.trim())).filter((p) => p.length === 2),
  );
  if (!partes.ts || !partes.v1) return false;

  const id = /^[a-z0-9]+$/i.test(dataId ?? '') ? String(dataId).toLowerCase() : dataId;
  let manifiesto = '';
  if (id) manifiesto += `id:${id};`;
  if (requestId) manifiesto += `request-id:${requestId};`;
  manifiesto += `ts:${partes.ts};`;

  const esperado = crypto.createHmac('sha256', env.mpWebhookSecret).update(manifiesto).digest('hex');
  const a = Buffer.from(esperado);
  const b = Buffer.from(String(partes.v1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
