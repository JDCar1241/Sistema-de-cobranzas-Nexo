// ÚNICO archivo que conoce a Nubefact (facturación electrónica: firma el comprobante,
// lo envía a SUNAT y devuelve PDF, XML, CDR, hash y QR). Para cambiar de proveedor
// solo se cambia este archivo. Manual: "MANUAL para Facturas, Boletas de Venta y Notas
// para archivo JSON" (nubefact.com/integracion).
//
// El resultado se guarda en comprobantes_sunat (41_comprobantes_sunat.sql).
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';

export const nubefactActivo = () => !!(env.nubefactRuta && env.nubefactToken);

const TIPO = { factura: 1, boleta: 2 };               // tipo_de_comprobante
const DOC = { RUC: '6', DNI: '1' };                    // cliente_tipo_de_documento (catálogo 06)
const serieDe = (tipo) => (tipo === 'factura' ? env.nubefactSerieFactura : env.nubefactSerieBoleta);
const n2 = (x) => Math.round(Number(x) * 100) / 100;
const corto = (s, max) => String(s ?? '').trim().slice(0, max);
// AAAA-MM-DD → DD-MM-AAAA
const fechaNubefact = (f) => String(f).slice(0, 10).split('-').reverse().join('-');

// POST a la RUTA con el TOKEN. Devuelve { ok, data } o { ok: false, codigo, mensaje }.
async function llamar(cuerpo) {
  let resp;
  try {
    resp = await fetch(env.nubefactRuta, {
      method: 'POST',
      headers: { Authorization: env.nubefactToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return { ok: false, codigo: 'red', mensaje: 'No se pudo conectar con Nubefact. Se reintentará.' };
  }
  const data = await resp.json().catch(() => null);
  if (!data) return { ok: false, codigo: 'red', mensaje: `Nubefact respondió ${resp.status} sin datos. Se reintentará.` };
  if (data.errors) return { ok: false, codigo: data.codigo, mensaje: String(data.errors) };
  return { ok: true, data };
}

// Comprobante de Nexo → JSON de Nubefact.
// Línea 1: la cuota cobrada (interés + capital), gravada, ya incluye el IGV (39_igv_toda_la_cuota.sql).
// Línea 2: la mora, inafecta.
export function armarComprobante(c) {
  const pagos = (c.comprobante_pagos || []).map((x) => x.pagos).filter(Boolean);
  const cuota = pagos[0]?.cuotas?.numero;
  const cobradoCuota = n2(Number(c.interes) + Number(c.capital || 0));
  const items = [];
  if (cobradoCuota > 0) {
    items.push({
      unidad_de_medida: 'ZZ',
      codigo: 'CUOTA',
      descripcion: corto(`Cuota N.° ${cuota ?? '-'} del préstamo ${c.prestamos?.codigo ?? ''}: interés S/ ${n2(c.interes).toFixed(2)}`
        + ` + amortización de capital S/ ${n2(c.capital || 0).toFixed(2)}`, 250),
      cantidad: 1,
      valor_unitario: n2(c.gravado),
      precio_unitario: cobradoCuota,
      descuento: '',
      subtotal: n2(c.gravado),
      tipo_de_igv: 1,                 // Gravado - Operación Onerosa
      igv: n2(c.igv),
      total: cobradoCuota,
      anticipo_regularizacion: false,
      anticipo_documento_serie: '',
      anticipo_documento_numero: '',
    });
  }
  if (Number(c.inafecto) > 0) {
    items.push({
      unidad_de_medida: 'ZZ',
      codigo: 'MORA',
      descripcion: `Mora por pago atrasado de la cuota N.° ${cuota ?? '-'}`,
      cantidad: 1,
      valor_unitario: n2(c.inafecto),
      precio_unitario: n2(c.inafecto),
      descuento: '',
      subtotal: n2(c.inafecto),
      tipo_de_igv: 9,                 // Inafecto - Operación Onerosa
      igv: 0,
      total: n2(c.inafecto),
      anticipo_regularizacion: false,
      anticipo_documento_serie: '',
      anticipo_documento_numero: '',
    });
  }

  return {
    operacion: 'generar_comprobante',
    tipo_de_comprobante: TIPO[c.tipo],
    serie: serieDe(c.tipo),
    numero: c.numero,
    sunat_transaction: 1,             // venta interna
    cliente_tipo_de_documento: DOC[c.doc_tipo],
    cliente_numero_de_documento: c.doc_numero,
    cliente_denominacion: corto(c.cliente_nombre, 100),
    cliente_direccion: corto(c.cliente_direccion || '-', 100),
    cliente_email: '',
    fecha_de_emision: fechaNubefact(c.fecha_emision),
    moneda: 1,                        // soles
    porcentaje_de_igv: 18.0,
    total_gravada: n2(c.gravado) || '',
    total_inafecta: n2(c.inafecto) || '',
    total_exonerada: '',
    total_igv: n2(c.igv),
    total: n2(c.total),
    observaciones: corto(`Pago${pagos.length > 1 ? 's' : ''} ${pagos.map((g) => g.codigo).join(', ')} · Préstamo ${c.prestamos?.codigo ?? ''}`, 1000),
    enviar_automaticamente_a_la_sunat: true,
    enviar_automaticamente_al_cliente: false,
    formato_de_pdf: '',
    items,
  };
}

// Respuesta de Nubefact (generar o consultar) → fila de comprobantes_sunat
function resultado(data) {
  const codigoSunat = String(data.sunat_responsecode ?? '');
  const rechazado = !data.aceptada_por_sunat
    && ((codigoSunat && codigoSunat !== '0') || !!data.sunat_soap_error);
  return {
    estado: data.aceptada_por_sunat ? 'aceptado' : rechazado ? 'rechazado' : 'enviado',
    serie: data.serie ?? null,
    numero: data.numero != null ? Number(data.numero) : null,
    enlace: data.enlace || null,
    enlace_pdf: data.enlace_del_pdf || (data.enlace ? `${data.enlace}.pdf` : null),
    enlace_xml: data.enlace_del_xml || null,
    enlace_cdr: data.enlace_del_cdr || null,
    codigo_hash: data.codigo_hash || null,
    cadena_qr: data.cadena_para_codigo_qr || null,
    mensaje: data.sunat_soap_error || data.sunat_description || data.sunat_note || null,
  };
}

const consultar = (c) => llamar({
  operacion: 'consultar_comprobante', tipo_de_comprobante: TIPO[c.tipo], serie: serieDe(c.tipo), numero: c.numero,
});

// Envía (o vuelve a consultar) un comprobante. No lanza errores: deja el resultado en
// comprobantes_sunat y lo devuelve. Si ya fue aceptado, no hace nada.
export async function enviarComprobante(id) {
  if (!nubefactActivo()) return { estado: 'pendiente', mensaje: 'La facturación electrónica no está configurada.' };

  const { data: c, error } = await supabase.from('comprobantes')
    .select('*, prestamos(codigo), comprobante_pagos(pagos(codigo, cuotas(numero)))')
    .eq('id', id).maybeSingle();
  if (error || !c) return null;

  const { data: previo } = await supabase.from('comprobantes_sunat').select('*').eq('comprobante_id', id).maybeSingle();
  if (previo?.estado === 'aceptado') return previo;

  // Ya está en Nubefact: solo se consulta su estado. Si no, se genera.
  let r = previo?.estado === 'enviado' || previo?.estado === 'rechazado' ? await consultar(c) : await llamar(armarComprobante(c));
  if (!r.ok && Number(r.codigo) === 23) r = await consultar(c);   // "Este documento ya existe en NubeFacT"

  const fila = {
    comprobante_id: id,
    modo: env.nubefactModo,
    intentos: (previo?.intentos ?? 0) + 1,
    actualizado_at: new Date().toISOString(),
    ...(r.ok
      ? resultado(r.data)
      : { estado: r.codigo === 'red' ? 'pendiente' : 'error', mensaje: `${r.mensaje}${r.codigo && r.codigo !== 'red' ? ` (código ${r.codigo})` : ''}` }),
  };
  const { data: guardado, error: eG } = await supabase.from('comprobantes_sunat')
    .upsert(fila, { onConflict: 'comprobante_id' }).select('*').single();
  if (eG) {
    console.error('[nubefact] No se pudo guardar el resultado', id, eG.message);
    return fila;
  }
  return guardado;
}

// Para no frenar un cobro: envía en segundo plano y solo registra si falla
export function enviarEnSegundoPlano(id) {
  if (!id || !nubefactActivo()) return;
  enviarComprobante(id).catch((e) => console.error('[nubefact]', id, e.message));
}
