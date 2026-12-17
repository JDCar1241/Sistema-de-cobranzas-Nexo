import { supabase } from '../config/supabase.js';
import { env } from '../config/env.js';
import { asyncH, HttpError } from '../utils/HttpError.js';
import {
  pasarelaActiva, yapeActivo, tokenYape, crearPagoYape, motivoRechazoYape, limitesYape, MotivoMercadoPago, crearPreferencia, cerrarPreferencia, obtenerPago, buscarPagosAprobados, firmaValida,
} from '../services/mercadoPago.js';
import { createHash, randomUUID } from 'node:crypto';
import { leerVoucher, compararVoucher, voucherIAActivo, MODELO_VOUCHER } from '../services/voucherIA.js';
import { enviarEnSegundoPlano } from '../services/facturacion.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIAS_VIGENCIA = 7;
const soles = (n) => `S/ ${Number(n).toFixed(2)}`;
// Fecha de hoy en Lima (UTC−5, sin horario de verano), AAAA-MM-DD
const hoyLima = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

// Se cobra en cualquier sede: el cliente puede pagar su cuota donde le quede más cerca
// (32_cobro_en_otras_sedes.sql). Las rutas ya limitan quién cobra.

// Cierra en Mercado Pago los links que el sistema anuló (cuota pagada por otro medio o
// cronograma cambiado), para que el cliente ya no pueda pagarlos. Si falla, se
// reintenta la próxima vez: un pago que llegue igual queda en 'revisar'.
export async function cerrarAnulados(prestamoId) {
  if (!pasarelaActiva()) return 0;
  let q = supabase.from('enlaces_pago').select('id, mp_preference_id')
    .eq('estado', 'anulado').eq('mp_cerrado', false).not('mp_preference_id', 'is', null);
  if (prestamoId) q = q.eq('prestamo_id', prestamoId);
  const { data, error } = await q.limit(50);
  if (error) {
    // sin 15_anular_links.sql aún no existen las columnas: no hay nada que cerrar
    if (!/mp_cerrado|anulado/.test(error.message ?? '')) console.error('[mercadopago] No se pudo leer links anulados', error.message);
    return 0;
  }
  let cerrados = 0;
  for (const e of data ?? []) {
    try {
      await cerrarPreferencia(e.mp_preference_id);
      await supabase.from('enlaces_pago').update({ mp_cerrado: true }).eq('id', e.id);
      cerrados += 1;
    } catch (err) {
      console.error('[mercadopago] No se pudo cerrar el link', e.id, err.message);
    }
  }
  return cerrados;
}

// Aplica en el sistema un pago de Mercado Pago (idempotente: el mismo id se aplica una vez)
async function aplicarPago(pago) {
  if (!pago) return 'no_existe';
  if (pago.status !== 'approved') return pago.status ?? 'desconocido';
  if (pago.currency_id !== 'PEN') {
    console.error(`[mercadopago] Pago ${pago.id} en ${pago.currency_id}: no se aplica`);
    return 'moneda_invalida';
  }
  const enlace = pago.external_reference;
  if (!UUID.test(enlace ?? '')) return 'sin_enlace';   // no lo generó el sistema

  const { data, error } = await supabase.rpc('registrar_pago_en_linea', {
    p_enlace_id: enlace,
    p_mp_payment_id: String(pago.id),
    p_importe: pago.transaction_amount,
  });
  if (error) {
    if (/no existe/.test(error.message ?? '')) return 'sin_enlace';
    console.error('[mercadopago] No se pudo registrar el pago', pago.id, error.message);
    throw new HttpError(500, 'No se pudo registrar el pago');
  }
  return data;   // 'registrado' | 'ya_registrado' | 'revisar'
}

const formatoEnlace = (e, p) => ({
  id: e.id,
  url: e.url,
  importe: Number(e.importe),
  mora: Number(e.mora ?? 0),
  estado: e.estado,
  vence_at: e.vence_at,
  cuota_numero: p.cuota_numero,
  prestamo_codigo: p.codigo,
  cliente: p.cliente?.nombre_mostrar ?? '',
  telefono: p.cliente?.telefono ?? null,
});

// Préstamo, cuota pendiente más antigua, mora del día e importe a cobrar (toda la cuota o un abono)
async function prepararCobro(user, prestamoId, pedido) {
  if (!UUID.test(prestamoId ?? '')) throw new HttpError(400, 'Préstamo inválido');
  if (pedido != null && !(typeof pedido === 'number' && Number.isFinite(pedido) && pedido > 0
    && Math.abs(pedido * 100 - Math.round(pedido * 100)) < 1e-6)) {
    throw new HttpError(400, 'Importe inválido: usa un monto mayor a cero con hasta 2 decimales');
  }

  const { data: p, error } = await supabase
    .from('prestamos')
    .select('id, codigo, estado, saldo_pendiente, cliente:clientes(nombre_mostrar, telefono, correo)')
    .eq('id', prestamoId).maybeSingle();
  if (error) throw new HttpError(500, 'No se pudo leer el préstamo');
  if (!p) throw new HttpError(404, 'El préstamo no existe');
  if (p.estado === 'cancelado') throw new HttpError(400, 'El préstamo ya está cancelado');
  await cerrarAnulados(p.id);

  const { data: cuota, error: e2 } = await supabase
    .from('cuotas').select('id, numero, saldo, fecha_vencimiento')
    .eq('prestamo_id', p.id).gt('saldo', 0).order('numero').limit(1).maybeSingle();
  if (e2) throw new HttpError(500, 'No se pudo leer el cronograma');
  if (!cuota) throw new HttpError(400, 'El préstamo no tiene cuotas pendientes');
  const datos = { ...p, cuota_numero: cuota.numero };

  // Préstamo extrajudicial (1 año sin pagos): ya no se cobra
  const { data: extrajudicial, error: eExt } = await supabase.rpc('es_extrajudicial', { p_prestamo_id: p.id });
  if (eExt && !/es_extrajudicial/.test(eExt.message ?? '')) throw new HttpError(500, 'No se pudo verificar el préstamo');
  if (extrajudicial) throw new HttpError(400, 'El préstamo está en cobranza judicial: ya no se pueden registrar pagos');

  // Si la cuota está vencida, el link cobra también la mora del día (sin 20_mora_y_extrajudicial.sql, sin mora)
  const { data: cobro } = await supabase.rpc('mora_de_cuota', { p_cuota_id: cuota.id });
  const mora = Number(cobro?.mora ?? 0);
  const total = Math.round((Number(cuota.saldo) + mora) * 100) / 100;
  let importe = total;
  if (pedido != null) {
    importe = Math.round(pedido * 100) / 100;
    if (importe > total) throw new HttpError(400, `El importe pasa lo que falta de la cuota ${cuota.numero} (${soles(total)})`);
    if (importe <= mora) throw new HttpError(400, `El importe debe ser mayor a la mora del día (${soles(mora)})`);
  }
  const aCuota = Math.round((importe - mora) * 100) / 100;
  const parcial = importe < total;
  return { p, cuota, datos, mora, importe, aCuota, parcial };
}

// POST /api/pagos-en-linea/enlaces  { prestamo_id, importe? }
// Sin importe, el link cobra la cuota entera más la mora. Con importe, cobra solo ese
// abono: primero la mora del día y el resto a la cuota (sin pasar su saldo).
export const crearEnlace = asyncH(async (req, res) => {
  if (!pasarelaActiva()) throw new HttpError(503, 'La pasarela de pagos aún no está configurada');
  const prestamoId = req.body?.prestamo_id;
  const { p, cuota, datos, mora, importe, aCuota, parcial } = await prepararCobro(req.user, prestamoId, req.body?.importe);

  // La mora sube cada día: un link con mora vence hoy a medianoche (hora de Lima).
  // Sin mora, vence a los 7 días o al terminar el día de vencimiento de la cuota, lo que llegue antes.
  const hoy = hoyLima();
  const finDelDia = (dia) => new Date(`${dia}T23:59:59-05:00`);
  const venceAt = mora > 0
    ? finDelDia(hoy)
    : new Date(Math.min(Date.now() + DIAS_VIGENCIA * 24 * 3600 * 1000,
      finDelDia(cuota.fecha_vencimiento > hoy ? cuota.fecha_vencimiento : hoy).getTime()));

  // Si ya hay un link vigente para esa misma cuota e importe, se reutiliza
  const minimo = new Date(Date.now() + (mora > 0 ? 15 * 60 * 1000 : 24 * 3600 * 1000)).toISOString();
  const { data: previo } = await supabase
    .from('enlaces_pago').select('*')
    .eq('cuota_id', cuota.id).eq('estado', 'pendiente').eq('importe', importe)
    .not('url', 'is', null).gt('vence_at', minimo)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (previo) return res.json({ ...formatoEnlace(previo, datos), reutilizado: true });

  const fila = {
    prestamo_id: p.id, cuota_id: cuota.id, importe,
    vence_at: venceAt.toISOString(), creado_por: req.user.id,
  };
  if (mora > 0) fila.mora = mora;
  const { data: enlace, error: e3 } = await supabase
    .from('enlaces_pago')
    .insert(fila)
    .select('*').single();
  if (e3) throw new HttpError(500, 'No se pudo crear el link de pago');

  let pref;
  try {
    pref = await crearPreferencia({
      enlaceId: enlace.id,
      importe,
      titulo: `${parcial ? 'Abono a la cuota' : 'Cuota'} ${cuota.numero} · Préstamo ${p.codigo}`,
      descripcion: mora > 0
        ? `Pago de ${soles(aCuota)} + ${soles(mora)} de mora de ${p.cliente?.nombre_mostrar ?? 'cliente'}`
        : `Pago de ${soles(aCuota)} de ${p.cliente?.nombre_mostrar ?? 'cliente'}`,
      correo: p.cliente?.correo,
      venceAt,
    });
  } catch (err) {
    await supabase.from('enlaces_pago').delete().eq('id', enlace.id);
    throw err;
  }

  const { data: listo, error: e4 } = await supabase
    .from('enlaces_pago').update({ url: pref.url, mp_preference_id: pref.id })
    .eq('id', enlace.id).select('*').single();
  if (e4) throw new HttpError(500, 'No se pudo guardar el link de pago');

  res.status(201).json(formatoEnlace(listo, datos));
});

// POST /api/pagos-en-linea/yape  { prestamo_id, importe, celular, codigo }
// Cobra en el momento con el Yape del cliente: su celular y el código de aprobación
// de su app Yape. Si Mercado Pago lo aprueba, el pago queda registrado con su comprobante.
export const cobrarYape = asyncH(async (req, res) => {
  if (!yapeActivo()) throw new HttpError(503, 'El cobro con Yape aún no está configurado (falta MP_PUBLIC_KEY)');
  const celular = String(req.body?.celular ?? '').replace(/\D/g, '');
  const codigo = String(req.body?.codigo ?? '').trim();
  if (!/^9\d{8}$/.test(celular)) throw new HttpError(400, 'El celular debe tener 9 dígitos y empezar con 9');
  if (!/^\d{6}$/.test(codigo)) throw new HttpError(400, 'El código de aprobación tiene 6 dígitos (está en la app Yape del cliente)');
  if (req.body?.importe == null) throw new HttpError(400, 'Falta el importe');

  const { p, cuota, mora, importe, aCuota, parcial } = await prepararCobro(req.user, req.body?.prestamo_id, req.body?.importe);

  // El token se pide antes de crear nada en el sistema: si el código está mal, no queda rastro
  const token = await tokenYape({ celular, otp: codigo });

  // Se cobra con un "link" interno (sin URL): así lo registra registrar_pago_en_linea
  const fila = {
    prestamo_id: p.id, cuota_id: cuota.id, importe,
    vence_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(), creado_por: req.user.id,
  };
  if (mora > 0) fila.mora = mora;
  const { data: enlace, error: e1 } = await supabase.from('enlaces_pago').insert(fila).select('id').single();
  if (e1) throw new HttpError(500, 'No se pudo preparar el cobro');

  const cliente = p.cliente?.nombre_mostrar ?? 'cliente';
  let pago;
  try {
    pago = await crearPagoYape({
      token,
      importe,
      enlaceId: enlace.id,
      descripcion: `${parcial ? 'Abono a la cuota' : 'Cuota'} ${cuota.numero} · Préstamo ${p.codigo}`
        + (mora > 0 ? ` (${soles(aCuota)} + ${soles(mora)} de mora)` : ''),
      correo: p.cliente?.correo || `cliente-${p.codigo.toLowerCase()}@nexocobranzas.onrender.com`,
    });
  } catch (err) {
    await supabase.from('enlaces_pago').delete().eq('id', enlace.id).eq('estado', 'pendiente');
    // "transaction_amount" inválido: si el monto está fuera del rango de Yape, se dice cuánto acepta.
    // Si está dentro, Mercado Pago da ese mismo error cuando quien paga es el dueño de la cuenta que cobra.
    if (err instanceof MotivoMercadoPago && /transaction_amount/i.test(err.motivo)) {
      const lim = await limitesYape();
      const fuera = lim && ((lim.min && importe < lim.min) || (lim.max && importe > lim.max));
      if (fuera) {
        const rango = lim.min && lim.max ? `de ${soles(lim.min)} a ${soles(lim.max)}` : lim.min ? `desde ${soles(lim.min)}` : `hasta ${soles(lim.max)}`;
        throw new HttpError(400, `Mercado Pago no acepta cobrar ${soles(importe)} con Yape: acepta ${rango}.`);
      }
      throw new HttpError(400, 'Mercado Pago no permite este cobro: suele pasar cuando el Yape (o el correo del cliente) '
        + 'es de la misma persona dueña de la cuenta de Mercado Pago que cobra. Prueba con el Yape del cliente, '
        + `no con el de la empresa. (${err.motivo})`);
    }
    throw err;
  }

  if (pago?.status === 'rejected') {
    await supabase.from('enlaces_pago').delete().eq('id', enlace.id).eq('estado', 'pendiente');
    throw new HttpError(402, motivoRechazoYape(pago.status_detail));
  }
  if (pago?.status !== 'approved') {
    // En proceso: el aviso de Mercado Pago lo registrará cuando se apruebe
    return res.status(202).json({ estado: 'en_proceso', enlace_id: enlace.id, mensaje: 'Mercado Pago está procesando el Yape. Se registrará solo al aprobarse.' });
  }

  const resultado = await aplicarPago(pago);
  const { data: mp } = await supabase.from('pagos_mercado_pago')
    .select('pago_id, estado, nota, pagos(codigo)').eq('mp_payment_id', String(pago.id)).maybeSingle();
  res.status(201).json({
    estado: resultado === 'revisar' || mp?.estado === 'revisar' ? 'revisar' : 'pagado',
    importe, mora, cliente,
    pago_id: mp?.pago_id ?? null,
    codigo: mp?.pagos?.codigo ?? '',
    nota: mp?.nota ?? null,
  });
});

// POST /api/pagos-en-linea/enlaces/:id/verificar
// Por si el aviso de Mercado Pago no llegó (p. ej. el servidor estaba dormido)
export const verificarEnlace = asyncH(async (req, res) => {
  if (!pasarelaActiva()) throw new HttpError(503, 'La pasarela de pagos aún no está configurada');
  const { id } = req.params;
  if (!UUID.test(id)) throw new HttpError(400, 'Link inválido');

  const { data: e, error } = await supabase
    .from('enlaces_pago').select('id')
    .eq('id', id).maybeSingle();
  if (error) throw new HttpError(500, 'No se pudo leer el link de pago');
  if (!e) throw new HttpError(404, 'El link de pago no existe');

  const pagos = await buscarPagosAprobados(id);
  const resultados = [];
  for (const pago of pagos) resultados.push(await aplicarPago(pago));

  const { data: fin } = await supabase.from('enlaces_pago').select('estado').eq('id', id).single();
  res.json({
    estado: fin?.estado ?? 'pendiente',
    pagos_encontrados: pagos.length,
    nuevos: resultados.filter((r) => r === 'registrado').length,
  });
});

// POST /api/pagos-en-linea/webhook   (lo llama Mercado Pago, sin sesión)
export const webhook = asyncH(async (req, res) => {
  const q = req.query ?? {};
  const tipo = q.type ?? req.body?.type ?? q.topic;
  const dataId = q['data.id'] ?? req.body?.data?.id ?? (q.topic === 'payment' ? q.id : undefined);

  if (tipo !== 'payment' || !dataId) return res.json({ ok: true, ignorado: true });
  if (!/^\d+$/.test(String(dataId))) return res.json({ ok: true, ignorado: true });

  const firma = firmaValida({
    firma: req.get('x-signature'),
    requestId: req.get('x-request-id'),
    dataId: q['data.id'] ?? String(dataId),
  });
  if (firma === false) throw new HttpError(401, 'Firma inválida');
  if (!pasarelaActiva()) return res.json({ ok: true, ignorado: true });

  // No se confía en el aviso: se consulta el pago directamente a Mercado Pago
  const resultado = await aplicarPago(await obtenerPago(dataId));
  res.json({ ok: true, resultado });
  cerrarAnulados().catch(() => {});   // otros links de esa cuota quedaron anulados
});

// POST /api/pagos-en-linea/enlaces/cerrar-anulados  { prestamo_id }
// Lo llama la pantalla tras registrar un pago en caja o un adelanto
export const cerrarEnlacesAnulados = asyncH(async (req, res) => {
  const prestamoId = req.body?.prestamo_id;
  if (!UUID.test(prestamoId ?? '')) throw new HttpError(400, 'Préstamo inválido');
  const { data: p, error } = await supabase
    .from('prestamos').select('id').eq('id', prestamoId).maybeSingle();
  if (error) throw new HttpError(500, 'No se pudo leer el préstamo');
  if (!p) throw new HttpError(404, 'El préstamo no existe');
  res.json({ cerrados: await cerrarAnulados(p.id) });
});

const ESTADOS = {
  approved: 'aprobado', authorized: 'pendiente', pending: 'pendiente', in_process: 'pendiente',
  in_mediation: 'pendiente', rejected: 'rechazado', cancelled: 'rechazado',
  refunded: 'devuelto', charged_back: 'devuelto',
};

// GET /api/pagos-en-linea/estado/:paymentId  (página pública que ve el cliente al volver)
export const estadoPago = asyncH(async (req, res) => {
  const { paymentId } = req.params;
  if (!/^\d{1,20}$/.test(paymentId)) throw new HttpError(400, 'Pago inválido');
  if (!pasarelaActiva()) throw new HttpError(503, 'La pasarela de pagos aún no está configurada');

  const pago = await obtenerPago(paymentId);
  if (!pago) throw new HttpError(404, 'No encontramos ese pago');
  const resultado = await aplicarPago(pago);   // por si el aviso aún no llegó

  res.json({
    estado: ESTADOS[pago.status] ?? 'pendiente',
    importe: pago.transaction_amount ?? null,
    fecha: pago.date_approved ?? pago.date_created ?? null,
    revisar: resultado === 'revisar',
  });
});

// Bancos por los 3 primeros dígitos del CCI
const BANCOS_CCI = {
  '002': 'BCP', '003': 'Interbank', '009': 'Scotiabank', '011': 'BBVA',
  '018': 'Banco de la Nación', '023': 'BanBif', '035': 'Pichincha', '038': 'BanBif',
};

// Cuenta de la empresa para transferencias, armada con EMPRESA_CUENTAS (el CCI tiene 20 dígitos)
function cuentaEmpresa() {
  const numeros = env.empresaCuentas.map((c) => c.replace(/\D/g, '')).filter(Boolean);
  if (!numeros.length) return null;
  const cci = numeros.find((n) => n.length === 20) ?? null;
  const cuenta = numeros.find((n) => n.length !== 20) ?? null;
  return {
    titular: env.empresaTitular || env.empresaBeneficiario.join(' '),
    banco: env.empresaBanco || (cci && BANCOS_CCI[cci.slice(0, 3)]) || null,
    cuenta,
    cci,
  };
}

// GET /api/pagos-en-linea/config  ¿Está activa la pasarela? + cuenta de la empresa para transferencias
export const config = (_req, res) => res.json({
  activa: pasarelaActiva(), yape: yapeActivo(), voucher: voucherIAActivo(), cuenta_empresa: cuentaEmpresa(),
});

// ---------- Transferencia con foto del voucher (33_transferencias_con_voucher.sql) ----------
const TIPOS_IMAGEN = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGEN = 4 * 1024 * 1024;   // 4 MB (el frontend ya la achica)

// Guarda la foto en el bucket privado "vouchers" (lo crea la primera vez). Si falla, el cobro sigue.
async function guardarFoto(prestamoId, bytes, mediaType) {
  const ruta = `${prestamoId}/${randomUUID()}.${mediaType.split('/')[1]}`;
  let { error } = await supabase.storage.from('vouchers').upload(ruta, bytes, { contentType: mediaType });
  if (error && /not found/i.test(error.message ?? '')) {
    await supabase.storage.createBucket('vouchers', { public: false });
    ({ error } = await supabase.storage.from('vouchers').upload(ruta, bytes, { contentType: mediaType }));
  }
  if (error) { console.error('No se pudo guardar la foto del voucher:', error.message); return null; }
  return ruta;
}

// POST /api/pagos-en-linea/transferencia  { prestamo_id, importe, referencia, imagen, media_type, comprobante? }
// La IA lee la foto; si el N.º de operación, el monto, la fecha y el beneficiario coinciden,
// el pago se registra al instante. Si no, se devuelve el motivo para decírselo al cliente.
export const cobrarTransferencia = asyncH(async (req, res) => {
  if (!voucherIAActivo()) throw new HttpError(503, 'La validación de vouchers aún no está configurada (faltan ANTHROPIC_API_KEY o EMPRESA_BENEFICIARIO)');
  const referencia = String(req.body?.referencia ?? '').trim();
  const mediaType = String(req.body?.media_type ?? '');
  const base64 = String(req.body?.imagen ?? '').replace(/^data:[^,]*,/, '');
  const comprobante = ['factura', 'boleta'].includes(req.body?.comprobante) ? req.body.comprobante : null;
  if (referencia.length < 3 || referencia.length > 40) throw new HttpError(400, 'Escribe el N.º de operación del voucher (de 3 a 40 caracteres)');
  if (!TIPOS_IMAGEN.includes(mediaType)) throw new HttpError(400, 'La foto debe ser JPG, PNG o WEBP');
  if (!base64) throw new HttpError(400, 'Falta la foto del voucher');
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGEN) throw new HttpError(400, 'La foto debe pesar menos de 4 MB');
  if (req.body?.importe == null) throw new HttpError(400, 'Falta el importe');

  const { p, cuota, mora, importe } = await prepararCobro(req.user, req.body?.prestamo_id, req.body?.importe);

  // Antes de gastar en la IA: ¿la foto o el N.º de operación ya se usaron?
  const fotoHash = createHash('sha256').update(bytes).digest('hex');
  const { data: usada } = await supabase.from('vouchers_transferencia')
    .select('id').eq('foto_hash', fotoHash).eq('resultado', 'aprobado').limit(1).maybeSingle();
  if (usada) throw new HttpError(409, 'Esta foto de voucher ya se usó en otro pago');
  const { data: refUsada } = await supabase.from('pagos').select('codigo, fecha_pago')
    .eq('metodo', 'transferencia').ilike('referencia', referencia.replace(/[%_\\]/g, '\\$&')).limit(1).maybeSingle();
  if (refUsada) throw new HttpError(409, `El N.º de operación ${referencia} ya está registrado (pago ${refUsada.codigo}). Verifícalo con el cliente.`);

  const leido = await leerVoucher({ base64, mediaType });
  const motivos = compararVoucher(leido, { referencia, importe, hoy: hoyLima() });
  const fotoPath = await guardarFoto(p.id, bytes, mediaType);

  const { data: voucher, error: eIns } = await supabase.from('vouchers_transferencia').insert({
    prestamo_id: p.id, cuota_id: cuota.id, importe, referencia, foto_hash: fotoHash, foto_path: fotoPath,
    leido, resultado: motivos.length ? 'rechazado' : 'aprobado', motivos, modelo: MODELO_VOUCHER,
    registrado_por: req.user.id,
  }).select('id').single();
  if (eIns) {
    // índice único: otro cajero aprobó a la vez la misma foto o el mismo N.º
    if (eIns.code === '23505') throw new HttpError(409, 'Esta foto o este N.º de operación ya se aprobó en otro pago');
    throw new HttpError(500, 'No se pudo guardar la revisión del voucher');
  }
  if (motivos.length) return res.json({ estado: 'rechazado', motivos, leido });

  const { data: r, error: ePago } = await supabase.rpc('pagar_transferencia_validada', {
    p_voucher_id: voucher.id, p_comprobante: comprobante,
  });
  if (ePago) throw new HttpError(500, 'El voucher se aprobó, pero no se pudo registrar el pago');
  if (!r?.ok) return res.json({ estado: 'rechazado', motivos: [r?.mensaje ?? 'No se pudo registrar el pago'], leido });

  const pagoId = r.pagos?.[0] ?? null;
  enviarEnSegundoPlano(r.comprobante);   // boleta o factura a SUNAT
  const { data: g } = pagoId
    ? await supabase.from('pagos').select('codigo').eq('id', pagoId).maybeSingle()
    : { data: null };
  res.status(201).json({
    estado: 'pagado', importe, mora: Math.min(importe, mora),
    pago_id: pagoId, codigo: g?.codigo ?? '', comprobante_id: r.comprobante ?? null,
  });
});
