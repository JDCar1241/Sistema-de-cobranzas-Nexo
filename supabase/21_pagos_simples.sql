-- =====================================================================
-- 21 · PAGOS SIMPLES Y YAPE CON QR
-- Ejecutar DESPUÉS de 01..20. Se puede ejecutar más de una vez.
--
-- Pedido del profesor:
--  * Se elimina el pago adelantado de varias cuotas: se paga cuota por
--    cuota, siempre la más antigua pendiente. Los adelantos ya registrados
--    se conservan en el historial (tabla adelantos).
--  * Una cuota admite cualquier cantidad de pagos (antes, máximo 2).
--  * Yape se cobra en caja con el QR de la empresa que muestra la pantalla
--    de Pagos, con su número de operación (como la transferencia). El link
--    de Mercado Pago sigue disponible para pagar a distancia.
-- =====================================================================

-- ---------- 1. Medios aceptados en pagos nuevos (mismo trigger de 10 y 19) ----------
create or replace function bloquear_yape() returns trigger
language plpgsql as $$
begin
  if new.metodo::text = 'tarjeta' then
    raise exception 'Tarjeta ya no se acepta. Usa efectivo, transferencia o Yape';
  end if;
  return new;
end $$;

-- ---------- 2. Sin pago adelantado ----------
-- Se mantienen las firmas para que una pantalla antigua reciba un mensaje claro
create or replace function simular_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_modalidad text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  raise exception 'El pago adelantado ya no está disponible: se paga cuota por cuota desde "Pagos"';
end $$;

create or replace function registrar_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago, p_modalidad text
) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'El pago adelantado ya no está disponible: se paga cuota por cuota desde "Pagos"';
end $$;

-- ---------- 3. Registrar un pago en caja (el importe incluye la mora) ----------
-- Igual que en 20, salvo: acepta Yape (con N.º de operación) y no limita los pagos por cuota.
create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago,
  p_referencia text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid; v_ultimo date;
  v_saldo_cuota numeric; v_saldo_prestamo numeric; v_pago_id uuid;
  v_ref text := nullif(trim(p_referencia), '');
  v_mora numeric; v_mora_pagada numeric; v_a_cuota numeric;
begin
  perform exigir_rol('administrador', 'cobranzas');

  if p_importe is null or p_importe <= 0 then
    raise exception 'El importe debe ser mayor que cero';
  end if;
  if p_importe <> round(p_importe, 2) then
    raise exception 'El importe admite hasta 2 decimales';
  end if;
  if p_fecha is null or p_metodo is null then
    raise exception 'La fecha y el medio de pago son obligatorios';
  end if;
  if p_metodo::text = 'mercado_pago' then
    raise exception 'Los pagos de Mercado Pago se registran solos al pagar el link';
  end if;
  if p_metodo::text not in ('efectivo', 'transferencia', 'yape') then
    raise exception 'Medio de pago no aceptado. Usa efectivo, transferencia o Yape';
  end if;
  if p_metodo::text in ('transferencia', 'yape') and (v_ref is null or length(v_ref) < 3) then
    raise exception 'Indica el número de operación del %', case when p_metodo::text = 'yape' then 'Yape' else 'la transferencia' end;
  end if;
  if p_fecha > hoy() then
    raise exception 'La fecha de pago no puede ser futura';
  end if;

  select * into v_c from cuotas where id = p_cuota_id for update;
  if not found then raise exception 'La cuota no existe'; end if;

  if not ve_sede(sede_de_prestamo(v_c.prestamo_id)) then
    raise exception 'El préstamo no pertenece a tu sede' using errcode = '42501';
  end if;

  select * into v_p from prestamos where id = v_c.prestamo_id for update;
  if v_p.estado = 'cancelado' then raise exception 'El préstamo ya está cancelado'; end if;
  if es_extrajudicial(v_p.id) then
    raise exception 'El préstamo está en cobranza extrajudicial (1 año sin pagos): ya no se pueden registrar pagos';
  end if;
  if v_c.saldo <= 0 then raise exception 'La cuota ya está pagada'; end if;

  if p_fecha < v_p.fecha_otorgamiento then
    raise exception 'La fecha de pago no puede ser anterior al préstamo (%)',
      to_char(v_p.fecha_otorgamiento, 'DD/MM/YYYY');
  end if;
  select max(fecha_pago) into v_ultimo from pagos where prestamo_id = v_p.id;
  if v_ultimo is not null and p_fecha < v_ultimo then
    raise exception 'La fecha de pago no puede ser anterior al último pago (%)',
      to_char(v_ultimo, 'DD/MM/YYYY');
  end if;

  select id into v_antigua from cuotas
   where prestamo_id = v_c.prestamo_id and saldo > 0
   order by numero limit 1;
  if v_antigua <> v_c.id then
    raise exception 'Debe pagarse primero la cuota más antigua pendiente';
  end if;

  -- Lo recibido cubre primero la mora a la fecha del pago; el resto va a la cuota
  v_mora := mora_pendiente(v_c.id, p_fecha);
  if p_importe > v_c.saldo + v_mora then
    if v_mora > 0 then
      raise exception 'El importe supera el saldo de la cuota más la mora (S/ % + S/ % de mora = S/ %)',
        v_c.saldo, v_mora, v_c.saldo + v_mora;
    end if;
    raise exception 'El importe supera el saldo de la cuota (S/ %)', v_c.saldo;
  end if;
  v_mora_pagada := least(p_importe, v_mora);
  v_a_cuota := p_importe - v_mora_pagada;
  if v_a_cuota <= 0 then
    raise exception 'El importe solo cubre la mora (S/ %): debe cubrir la mora y al menos parte de la cuota', v_mora;
  end if;

  -- Una cuota admite cualquier cantidad de pagos parciales hasta completarse

  v_saldo_cuota    := v_c.saldo - v_a_cuota;
  v_saldo_prestamo := v_p.saldo_pendiente - v_a_cuota;

  update cuotas set monto_pagado = monto_pagado + v_a_cuota where id = v_c.id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0
                       then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos (cuota_id, prestamo_id, importe, mora, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, referencia)
  values (v_c.id, v_p.id, v_a_cuota, v_mora_pagada, p_fecha, p_metodo,
          v_saldo_cuota, v_saldo_prestamo, v_ref)
  returning id into v_pago_id;

  return v_pago_id;
end $$;

revoke all on function registrar_pago(uuid, numeric, date, metodo_pago, text) from public, anon;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago, text) to authenticated;

-- ---------- 4. Pagar una cuota con varios medios a la vez ----------
-- p_pagos: [{"metodo": "efectivo", "importe": 100}, {"metodo": "yape", "importe": 50, "referencia": "123456"}]
-- Todo o nada. No hace falta completar la cuota: el resto se paga después.
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; r jsonb;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) not between 1 and 5 then
    raise exception 'Indica entre uno y cinco medios de pago';
  end if;
  -- Cada parte pasa por registrar_pago: la primera cubre la mora y ninguna
  -- puede pasarse de lo que falta de la cuota
  for r in select * from jsonb_array_elements(p_pagos) loop
    v_ids := v_ids || registrar_pago(p_cuota_id, (r->>'importe')::numeric, p_fecha,
                                     (r->>'metodo')::metodo_pago, r->>'referencia');
  end loop;
  return v_ids;
end $$;

revoke all on function registrar_pago_dividido(uuid, date, jsonb) from public, anon;
grant execute on function registrar_pago_dividido(uuid, date, jsonb) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select simular_adelanto(gen_random_uuid(), 1, hoy(), 'total');   -- error: ya no está disponible
-- =====================================================================
