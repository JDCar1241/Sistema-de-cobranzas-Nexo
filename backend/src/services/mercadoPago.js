// ÚNICO archivo que conoce la API de Mercado Pago.
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';

export const pasarelaActiva = () => Boolean(env.mpAccessToken);

// Error 4xx de Mercado Pago con su motivo (mensaje y causas)
export class MotivoMercadoPago extends HttpError {
  constructor(json) {
    const causas = (json?.cause ?? []).map((c) => c?.description || c?.code).filter(Boolean);
    const motivo = [json?.message, ...causas].filter(Boolean).filter((m, i, a) => a.indexOf(m) === i).join(' · ');
    super(400, `Mercado Pago rechazó el cobro: ${motivo || 'sin detalle'}`);
    this.motivo = motivo;
  }
}
export const yapeActivo = () => Boolean(env.mpAccessToken && env.mpPublicKey);

// conMotivo: un 4xx se devuelve como error 400 con el motivo de Mercado Pago (para mostrarlo en pantalla)
async function llamar(metodo, ruta, cuerpo, extra = {}, { conMotivo = false } = {}) {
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
    if (conMotivo && resp.status >= 400 && resp.status < 500) throw new MotivoMercadoPago(json);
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
    statement_descriptor: 'PRESTAMOS CASTILLO',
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

// ---------- Yape con celular y código de aprobación (Checkout API) ----------

// Motivos de rechazo de Yape en palabras para la caja
const RECHAZOS_YAPE = {
  cc_rejected_bad_filled_security_code: 'El código de aprobación no es válido o ya venció. Pide al cliente uno nuevo en su app Yape.',
  cc_rejected_call_for_authorize: 'Yape no autorizó el pago. Pide al cliente que revise su app Yape.',
  cc_amount_rate_limit_exceeded: 'El monto supera el límite diario de Yape del cliente.',
  cc_rejected_insufficient_amount: 'El cliente no tiene saldo suficiente en Yape.',
  cc_rejected_max_attempts: 'Demasiados intentos con este Yape. Espera unos minutos y pide un código nuevo.',
  cc_rejected_card_type_not_allowed: 'Ese Yape no puede pagar por Mercado Pago.',
  cc_unsupported_unsupported: 'Ese Yape no puede pagar por Mercado Pago.',
  cc_rejected_form_error: 'Revisa el celular y el código de aprobación.',
};
export const motivoRechazoYape = (detalle) => RECHAZOS_YAPE[detalle] ?? `Yape rechazó el pago (${detalle || 'sin detalle'}).`;

// Paso 1: el celular y el código de aprobación se cambian por un token de un solo uso
export async function tokenYape({ celular, otp }) {
  if (!yapeActivo()) throw new HttpError(503, 'Falta configurar la Public Key de Mercado Pago (MP_PUBLIC_KEY)');
  let resp;
  try {
    resp = await fetch(`${env.mpApiUrl}/platforms/pci/yape/v1/payment?public_key=${encodeURIComponent(env.mpPublicKey)}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: celular, otp, requestId: crypto.randomUUID() }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(502, 'No se pudo contactar a Mercado Pago. Intenta de nuevo.');
  }
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json?.id) {
    console.error(`[mercadopago] token Yape -> ${resp.status}`, json?.message ?? json);
    if (resp.status >= 400 && resp.status < 500) {
      throw new HttpError(400, `Mercado Pago no aceptó el celular o el código de aprobación${json?.message ? ` (${json.message})` : ''}. Pide al cliente un código nuevo.`);
    }
    throw new HttpError(502, 'Mercado Pago no pudo validar el Yape. Intenta de nuevo.');
  }
  return json.id;
}

// Paso 2: el pago, ligado al link del sistema por external_reference (así lo registra registrar_pago_en_linea)
export function crearPagoYape({ token, importe, enlaceId, descripcion, correo }) {
  const cuerpo = {
    token,
    transaction_amount: Number(importe),
    description: descripcion,
    installments: 1,
    payment_method_id: 'yape',
    payer: { email: correo },
    external_reference: enlaceId,
    statement_descriptor: 'PRESTAMOS CASTILLO',
  };
  if (env.publicApiUrl) cuerpo.notification_url = `${env.publicApiUrl}/api/pagos-en-linea/webhook`;
  return llamar('POST', '/v1/payments', cuerpo, { 'X-Idempotency-Key': enlaceId }, { conMotivo: true });
}

// Montos que Mercado Pago acepta para Yape en esta cuenta ({ min, max } o null si no se sabe)
export async function limitesYape() {
  try {
    const metodos = await llamar('GET', '/v1/payment_methods');
    const y = (metodos ?? []).find((m) => m.id === 'yape');
    if (!y) return null;
    return { min: Number(y.min_allowed_amount ?? 0) || null, max: Number(y.max_allowed_amount ?? 0) || null };
  } catch {
    return null;
  }
}
