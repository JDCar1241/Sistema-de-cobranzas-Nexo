-- =====================================================================
-- 51 · EFECTIVO: EL REDONDEO SIEMPRE HACIA ABAJO (A FAVOR DEL CLIENTE)
-- Ejecutar DESPUÉS de 01..50. Se puede ejecutar más de una vez.
--
-- Código de Protección y Defensa del Consumidor: en efectivo no se cobra
-- de más. Ej.: cuota de S/ 2.16 → se cobra S/ 2.10, no S/ 2.20.
-- Los S/ 0.06 que faltan pasan a la cuota siguiente (como en 47); si es la
-- última cuota, no hay a dónde pasarlos y los asume la empresa.
-- (Reemplaza a 48: ya no se puede pagar hasta los 10 céntimos de arriba.)
--
--  1. trasladar_redondeo_efectivo(): igual que en 47 (traslado o asumido).
--  2. registrar_pago_dividido(): en efectivo, un solo decimal y nunca más de
--     lo que se debe.
-- Los redondeos ya registrados no cambian.
-- =====================================================================

-- ---------- 1. Los céntimos que faltan pasan a la cuota siguiente ----------
create or replace function trasladar_redondeo_efectivo(p_cuota_id uuid, p_pago_id uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_sig cuotas%rowtype; v_r numeric; v_cap numeric;
begin
  select * into v_c from cuotas where id = p_cuota_id for update;
  v_r := v_c.saldo;
  if v_r is null or v_r <= 0 or v_r >= 0.10 then return 0; end if;

  -- la cuota baja a lo cobrado (primero capital)
  v_cap := least(coalesce(v_c.capital, 0), v_r);
  update cuotas
     set monto = monto - v_r, capital = capital - v_cap, interes = interes - (v_r - v_cap)
   where id = v_c.id;

  select * into v_sig from cuotas
   where prestamo_id = v_c.prestamo_id and numero > v_c.numero
   order by numero limit 1 for update;

  if found then
    -- pasan a la cuota siguiente: lo que debe el préstamo no cambia
    update cuotas set monto = monto + v_r, capital = capital + v_r where id = v_sig.id;
  else
    -- última cuota: la empresa asume los céntimos
    update prestamos
       set saldo_pendiente = saldo_pendiente - v_r,
           estado = case when saldo_pendiente - v_r <= 0 then 'cancelado'::estado_prestamo else estado end
     where id = v_c.prestamo_id;
  end if;

  insert into redondeos_efectivo (prestamo_id, cuota_origen, cuota_destino, monto, pago_id, tipo)
  values (v_c.prestamo_id, v_c.id, v_sig.id, v_r, p_pago_id, case when v_sig.id is null then 'asumido' else 'traslado' end);
  return v_r;
end $$;

revoke all on function trasladar_redondeo_efectivo(uuid, uuid) from public, anon, authenticated;

-- ---------- 2. Cobro en caja ----------
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; r jsonb; v_imp numeric; v_efectivo boolean := false;
  v_suma numeric := 0; v_debe numeric; v_c cuotas%rowtype;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) not between 1 and 5 then
    raise exception 'Indica entre uno y cinco medios de pago';
  end if;

  -- En efectivo, un solo decimal: no hay monedas de 1 céntimo
  for r in select * from jsonb_array_elements(p_pagos) loop
    v_imp := (r->>'importe')::numeric;
    v_suma := v_suma + coalesce(v_imp, 0);
    if r->>'metodo' = 'efectivo' then
      v_efectivo := true;
      if v_imp is not null and v_imp <> round(v_imp, 1) then
        raise exception 'En efectivo el importe va con un solo decimal (por ejemplo S/ %): ya no circulan monedas de 1 céntimo',
          to_char(trunc(v_imp, 1), 'FM999999990.00');
      end if;
    end if;
  end loop;

  -- El redondeo es a favor del cliente: nunca se cobra más de lo que debe
  if v_efectivo then
    select * into v_c from cuotas where id = p_cuota_id;
    if found then
      v_debe := v_c.saldo + mora_pendiente(v_c.id, p_fecha);
      if v_suma > v_debe then
        raise exception 'Se cobra como máximo S/ % en efectivo: no se cobra de más (los céntimos que faltan pasan a la cuota siguiente)',
          to_char(trunc(v_debe, 1), 'FM999999990.00');
      end if;
    end if;
  end if;

  -- Cada parte pasa por registrar_pago: la primera cubre la mora y ninguna
  -- puede pasarse de lo que falta de la cuota
  for r in select * from jsonb_array_elements(p_pagos) loop
    v_ids := v_ids || registrar_pago(p_cuota_id, (r->>'importe')::numeric, p_fecha,
                                     (r->>'metodo')::metodo_pago, r->>'referencia');
  end loop;

  -- faltan menos de S/ 0.10: pasan a la cuota siguiente (o, en la última, los asume la empresa)
  if v_efectivo then
    perform trasladar_redondeo_efectivo(p_cuota_id, v_ids[cardinality(v_ids)]);
  end if;
  return v_ids;
end $$;

revoke all on function registrar_pago_dividido(uuid, date, jsonb) from public, anon;
grant execute on function registrar_pago_dividido(uuid, date, jsonb) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select tipo, count(*) from redondeos_efectivo group by 1;
--   -- cuota de S/ 2.16: se cobra 2.10 en efectivo → 0.06 'traslado' a la siguiente; 2.20 da error
-- =====================================================================
