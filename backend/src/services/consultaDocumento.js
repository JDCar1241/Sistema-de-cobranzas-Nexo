// ÚNICO archivo que conoce al proveedor (apiperu.dev).
// Acepta varios tokens y guarda lo consultado para gastar menos del plan.
// Para cambiar de proveedor solo se modifica este archivo.
import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';

const BASE = 'https://apiperu.dev/api';

// Varios tokens separados por coma (APIPERU_TOKEN=tok1,tok2): cuando uno agota
// su plan (100 consultas en el plan gratis) se pasa al siguiente.
const TOKENS = String(env.apiperuToken || '').split(',').map((t) => t.trim()).filter(Boolean);
const agotadoHasta = new Map();   // token -> momento en que se vuelve a probar
const PAUSA_AGOTADO = 6 * 60 * 60 * 1000;   // 6 h

// Lo ya consultado no se vuelve a pedir (cada consulta gasta del plan).
// El DNI no cambia; el estado del RUC sí, por eso dura menos.
const cache = new Map();
const DURACION = { dni: 30 * 24 * 3600e3, ruc: 6 * 3600e3, 'ruc-representantes': 24 * 3600e3 };
const MAX_CACHE = 3000;

function desdeCache(clave) {
  const c = cache.get(clave);
  if (!c) return null;
  if (c.vence < Date.now()) { cache.delete(clave); return null; }
  return c.data;
}

function guardarCache(clave, ruta, data) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);   // el más antiguo
  cache.set(clave, { data, vence: Date.now() + (DURACION[ruta] ?? 3600e3) });
}

async function pedir(ruta, cuerpo, token) {
  try {
    return await fetch(`${BASE}/${ruta}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new HttpError(502, 'No se pudo contactar al servicio de consulta. Ingresa los datos manualmente.');
  }
}

async function llamar(ruta, cuerpo) {
  const clave = `${ruta}:${JSON.stringify(cuerpo)}`;
  const guardado = desdeCache(clave);
  if (guardado) return guardado;

  const ahora = Date.now();
  const disponibles = TOKENS.filter((t) => !(agotadoHasta.get(t) > ahora));
  if (!disponibles.length) {
    throw new HttpError(429, 'Se acabaron las consultas a RENIEC/SUNAT del plan. Avisa al administrador para que agregue un token nuevo.');
  }

  const motivos = [];
  for (const token of disponibles) {
    const resp = await pedir(ruta, cuerpo, token);
    if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
      const cuerpoError = await resp.json().catch(() => null);
      const invalido = resp.status !== 429;
      const agotado = invalido || cuerpoError?.code === 'PLAN_LIMIT_REACHED';
      console.error(`[apiperu] token …${token.slice(-4)} ${resp.status} ${cuerpoError?.code || ''} ${cuerpoError?.message || ''}`);
      motivos.push(`…${token.slice(-4)}: ${invalido ? 'token no válido' : cuerpoError?.code === 'PLAN_LIMIT_REACHED' ? 'plan agotado' : 'demasiadas consultas seguidas'}`);
      // un token no válido no se pausa: puede ser que recién lo cambiaron en Render
      if (agotado && !invalido) agotadoHasta.set(token, ahora + PAUSA_AGOTADO);
      continue;
    }
    const json = await resp.json().catch(() => null);
    if (!json?.success || !json?.data) {
      throw new HttpError(404, 'No se encontraron datos. Puedes ingresarlos manualmente.');
    }
    guardarCache(clave, ruta, json.data);
    return json.data;
  }
  throw new HttpError(429, `No hay consultas a RENIEC/SUNAT disponibles (${motivos.join('; ')}). Avisa al administrador para que revise el token de apiperu.`);
}

export async function consultarDni(dni) {
  const d = await llamar('dni', { dni });
  return {
    dni,
    nombres: d.nombres ?? '',
    apellidos: [d.apellido_paterno, d.apellido_materno].filter(Boolean).join(' '),
  };
}

// OJO: el endpoint /api/ruc y sus campos hay que confirmarlos con docs.apiperu.dev
// (se ve en la prueba: npm run probar:ruc 20XXXXXXXXX)
export async function consultarRuc(ruc) {
  const d = await llamar('ruc', { ruc });
  return {
    ruc,
    razonSocial: d.nombre_o_razon_social ?? d.razon_social ?? '',
    estado: d.estado ?? null,
    condicion: d.condicion ?? null,
    direccion: d.direccion_completa ?? d.direccion ?? null,
  };
}

// Representantes legales registrados en SUNAT (POST /ruc-representantes).
// El nombre viene como "APELLIDO_P APELLIDO_M NOMBRES".
export async function consultarRepresentantes(ruc) {
  const lista = await llamar('ruc-representantes', { ruc });
  return (Array.isArray(lista) ? lista : []).map((r) => ({
    tipoDocumento: String(r.tipo_de_documento ?? '').trim().toUpperCase(),
    documento: String(r.numero_de_documento ?? '').trim(),
    nombre: String(r.nombre ?? '').trim(),
    cargo: String(r.cargo ?? '').trim(),
    desde: r.fecha_desde ?? null,
  }));
}