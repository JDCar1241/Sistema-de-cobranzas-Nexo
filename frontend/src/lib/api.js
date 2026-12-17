import { supabase } from './supabase';

const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';

// ---------- servidor dormido ----------
// El backend está en el plan gratuito de Render: tras 15 min sin uso se duerme y tarda
// hasta ~1 min en despertar. Mientras tanto Render responde sin CORS y fetch falla.
const ESPERA_MAX_MS = 90000;
// En desarrollo el backend corre en la propia máquina: no se duerme, así que no se espera
const ES_LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE);
const INTERVALO_MS = 3000;

const oyentes = new Set();
// Suscripción al estado "despertando" (para mostrar el aviso). Devuelve la función para desuscribirse.
export function alDespertarServidor(fn) {
  oyentes.add(fn);
  return () => oyentes.delete(fn);
}
const avisar = (despertando) => oyentes.forEach((fn) => fn(despertando));

async function saludOk() {
  try {
    const r = await fetch(`${BASE}/api/salud`, { cache: 'no-store' });
    return r.ok;
  } catch {
    return false;
  }
}

// Pide /api/salud sin esperar respuesta, para que el servidor vaya despertando
export function despertarServidor() {
  saludOk();
}

// Espera a que el backend responda. Devuelve true si estaba caído (tuvo que esperar),
// false si ya respondía. Si no despierta a tiempo, lanza un error.
let esperaEnCurso = null;
function esperarServidor() {
  esperaEnCurso ??= (async () => {
    if (await saludOk()) return false;
    avisar(true);
    try {
      const fin = Date.now() + ESPERA_MAX_MS;
      while (Date.now() < fin) {
        await new Promise((r) => setTimeout(r, INTERVALO_MS));
        if (await saludOk()) return true;
      }
      throw new Error('El servidor no respondió. Revisa tu conexión a internet e intenta de nuevo en un momento.');
    } finally {
      avisar(false);
    }
  })().finally(() => { esperaEnCurso = null; });
  return esperaEnCurso;
}

// Respuesta de la página de espera de Render (no es JSON de nuestro backend)
const esPaginaDeEspera = (r) =>
  [502, 503, 504].includes(r.status) && !(r.headers.get('content-type') || '').includes('application/json');

// Llama al backend Node enviando la sesión del usuario
export async function api(ruta, { method = 'GET', body } = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;

  const enviar = () => fetch(`${BASE}/api${ruta}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);

  let resp = await enviar();
  if (!resp && ES_LOCAL) {
    throw new Error(
      `No se pudo conectar con el backend local (${BASE}). Revisa que esté corriendo (npm run dev en backend) ` +
      `y que FRONTEND_URL en backend/.env incluya ${window.location.origin}.`,
    );
  }
  if (!resp || esPaginaDeEspera(resp)) {
    const estabaDormido = await esperarServidor();
    // Una consulta se puede repetir siempre. Lo que guarda datos solo se repite si el
    // servidor estaba dormido: así sabemos que el primer intento no llegó y no se duplica.
    if (method === 'GET' || estabaDormido) resp = await enviar();
    if (!resp || esPaginaDeEspera(resp)) {
      throw new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
    }
  }

  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(json.error || 'Ocurrió un error inesperado');
  return json;
}

// Autocompletado por documento (el backend guarda el token del proveedor)
export const consultarDni = (dni) => api(`/documentos/dni/${dni}`);

// Normaliza la respuesta del proveedor de DNI a { nombres, apellidos }
export function leerDni(resp) {
  const d = resp?.data ?? resp ?? {};
  const paterno = d.apellido_paterno ?? d.apellidoPaterno ?? '';
  const materno = d.apellido_materno ?? d.apellidoMaterno ?? '';
  const apellidos = d.apellidos ?? [paterno, materno].filter(Boolean).join(' ');
  const nombres = d.nombres ?? '';
  if (!nombres && !apellidos) throw new Error('Sin resultados');
  return { nombres, apellidos };
}
export const consultarRuc = (ruc) => api(`/documentos/ruc/${ruc}`);
// ¿La persona tiene ese RUC 10 en SUNAT? Devuelve { nombre, estado, condicion, activo }.
// Lanza un error con el motivo si SUNAT no lo tiene o no se pudo consultar.
export async function verificarRuc10(ruc) {
  let d;
  try {
    d = await consultarRuc(ruc);
  } catch (e) {
    throw new Error(/no se encontraron/i.test(e.message)
      ? `SUNAT no tiene registrado el RUC ${ruc}: la persona no tiene RUC y solo puede pedir boleta`
      : e.message);
  }
  const nombre = d?.razonSocial || '';
  if (!nombre) throw new Error(`SUNAT no tiene registrado el RUC ${ruc}: la persona no tiene RUC y solo puede pedir boleta`);
  const estado = String(d.estado || '').toUpperCase();
  const condicion = String(d.condicion || '').toUpperCase();
  return { nombre, estado, condicion, activo: estado === 'ACTIVO' };
}
// Envía una boleta o factura a SUNAT por medio de Nubefact (41_comprobantes_sunat.sql).
// Devuelve { estado, mensaje }; 'apagado' si el backend no tiene Nubefact configurado.
export const enviarASunat = (comprobanteId) => api(`/comprobantes/${comprobanteId}/sunat`, { method: 'POST' });
