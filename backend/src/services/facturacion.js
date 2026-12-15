// Envío de boletas y facturas a SUNAT y registro del resultado en comprobantes_sunat
// (41_comprobantes_sunat.sql y 43_sunat_directo.sql). Dos formas:
//   * directa a SUNAT, gratis (services/sunatDirecto.js), si SUNAT_MODO está puesto;
//   * por medio de Nubefact (services/nubefact.js), si NUBEFACT_RUTA y NUBEFACT_TOKEN están puestos.
import { supabase } from '../config/supabase.js';
import { env } from '../config/env.js';
import { emitirDirecto, sunatDirectoActivo } from './sunatDirecto.js';
import { emitirNubefact, nubefactActivo } from './nubefact.js';

export const facturacionActiva = () => sunatDirectoActivo() || nubefactActivo();

// Envía (o vuelve a consultar) un comprobante. No lanza errores: deja el resultado en
// comprobantes_sunat y lo devuelve. Si ya fue aceptado, no hace nada.
export async function enviarComprobante(id) {
  if (!facturacionActiva()) return { estado: 'pendiente', mensaje: 'La facturación electrónica no está configurada.' };

  const { data: c, error } = await supabase.from('comprobantes')
    .select('*, prestamos(codigo), comprobante_pagos(pagos(codigo, cuotas(numero)))')
    .eq('id', id).maybeSingle();
  if (error || !c) return null;

  const { data: previo } = await supabase.from('comprobantes_sunat').select('*').eq('comprobante_id', id).maybeSingle();
  if (previo?.estado === 'aceptado') return previo;

  let resultado;
  try {
    resultado = sunatDirectoActivo()
      ? { modo: env.sunat.modo === 'produccion' ? 'produccion' : 'demo', ...(await emitirDirecto(c)) }
      : await emitirNubefact(c, previo);
  } catch (e) {
    resultado = { estado: 'error', mensaje: `No se pudo preparar el comprobante: ${e.message}` };
  }

  const fila = {
    comprobante_id: id,
    intentos: (previo?.intentos ?? 0) + 1,
    actualizado_at: new Date().toISOString(),
    ...resultado,
  };
  let { data: guardado, error: eG } = await supabase.from('comprobantes_sunat')
    .upsert(fila, { onConflict: 'comprobante_id' }).select('*').single();
  // Sin 43_sunat_directo.sql no existen las columnas nuevas: se guarda lo demás
  if (eG && /proveedor|xml_firmado|cdr_base64/.test(eG.message ?? '')) {
    const { proveedor, xml_firmado, cdr_base64, ...resto } = fila;   // eslint-disable-line no-unused-vars
    ({ data: guardado, error: eG } = await supabase.from('comprobantes_sunat')
      .upsert(resto, { onConflict: 'comprobante_id' }).select('*').single());
  }
  if (eG) {
    console.error('[facturacion] No se pudo guardar el resultado', id, eG.message);
    return fila;
  }
  return guardado;
}

// Para no frenar un cobro: envía en segundo plano y solo registra si falla
export function enviarEnSegundoPlano(id) {
  if (!id || !facturacionActiva()) return;
  enviarComprobante(id).catch((e) => console.error('[facturacion]', id, e.message));
}
