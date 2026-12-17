-- =====================================================================
-- 48 · EFECTIVO: TAMBIÉN SE PUEDE PAGAR HASTA LOS 10 CÉNTIMOS DE ARRIBA
-- Ejecutar DESPUÉS de 01..47. Se puede ejecutar más de una vez.
--
-- En efectivo (un solo decimal, 47), si lo que falta tiene céntimos sueltos,
-- el cliente elige entre dos montos. Ej.: cuota de S/ 2.16:
--   * S/ 2.10 → faltan S/ 0.06: pasan a la cuota siguiente (47);
--   * S/ 2.20 → sobran S/ 0.04: se descuentan de la cuota siguiente (nuevo).
-- Solo hasta el monto redondeado hacia arriba a un decimal (2.20, no 2.30).
-- En la última cuota no hay cuota siguiente: solo se puede pagar hacia abajo
-- (la empresa asume los céntimos, 47).
-- El pago de la cuota queda por lo que se debía (2.16); el sobrante baja el
-- monto de la cuota siguiente y lo que debe el préstamo.
--
--  1. redondeos_efectivo.tipo: traslado (faltaba, pasa a la siguiente),
--     asumido (faltaba en la última, lo asume la empresa) o descuento (sobró).
--  2. trasladar_redondeo_efectivo(): anota el tipo (igual que en 47).
--  3. registrar_pago_dividido(): acepta el sobrante y lo descuenta.
-- =====================================================================

-- ---------- 1. Tipo de redondeo ----------
alter table redondeos_efectivo add column if not exists tipo text not null default 'traslado';
update redondeos_efectivo set tipo = 'asumido' where cuota_destino is null and tipo = 'traslado';
alter table redondeos_efectivo drop constraint if exists redondeos_efectivo_tipo_ok;
alter table redondeos_efectivo add constraint redondeos_efectivo_tipo_ok
  check (tipo in ('traslado', 'asumido', 'descuento') and (tipo = 'asumido') = (cuota_destino is null));

-- ---------- 2. Faltan céntimos: pasan a la siguiente o los asume la empresa (igual que en 47) ----------
create or replace function trasladar_redondeo_efectivo(p_cuota_id uuid, p_pago_id uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_sig cuotas%rowtype; v_r numeric; v_cap numeric;
begin
  select * into v_c from cuotas where id = p_cuota_id for update;
  v_r := v_c.saldo;
  if v_r is null or v_r <= 0 or v_r >= 0.10 then return 0; end if;

  v_cap := least(coalesce(v_c.capital, 0), v_r);
  update cuotas
     set monto = monto - v_r, capital = capital - v_cap, interes = interes - (v_r - v_cap)
   where id = v_c.id;

  select * into v_sig from cuotas
   where prestamo_id = v_c.prestamo_id and numero > v_c.numero
   order by numero limit 1 for update;

  if found then
    update cuotas set monto = monto + v_r, capital = capital + v_r where id = v_sig.id;
  else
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

-- ---------- 3. Cobro en caja (igual que en 47, más el sobrante) ----------
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; r jsonb; v_imp numeric; v_efectivo boolean := false;
  v_partes jsonb := p_pagos; v_suma numeric := 0; v_debe numeric; v_sobra numeric := 0;
  v_ult int; v_c cuotas%rowtype; v_sig cuotas%rowtype; v_cap numeric;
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
        raise exception 'En efectivo el importe va con un solo decimal (por ejemplo S/ % o S/ %): ya no circulan monedas de 1 céntimo',
          to_char(trunc(v_imp, 1), 'FM999999990.00'), to_char(ceil(v_imp * 10) / 10, 'FM999999990.00');
      end if;
    end if;
  end loop;

  -- Sobrante en efectivo: hasta lo que se debe redondeado hacia arriba a un decimal
  if v_efectivo then
    select * into v_c from cuotas where id = p_cuota_id;
    if found then
      v_debe := v_c.saldo + mora_pendiente(v_c.id, p_fecha);
      if v_suma > v_debe and v_suma <= ceil(v_debe * 10) / 10 then
        select * into v_sig from cuotas
         where prestamo_id = v_c.prestamo_id and numero > v_c.numero order by numero limit 1;
        if not found then
          raise exception 'Es la última cuota: en efectivo se paga hasta S/ % (la empresa asume los céntimos que faltan)',
            to_char(trunc(v_debe, 1), 'FM999999990.00');
        end if;
        v_sobra := v_suma - v_debe;
        -- el último medio en efectivo registra solo lo que se debía; el resto es el sobrante
        select max(o) - 1 into v_ult from jsonb_array_elements(p_pagos) with ordinality as e(x, o)
         where x->>'metodo' = 'efectivo';
        v_partes := jsonb_set(p_pagos, array[v_ult::text, 'importe'],
                              to_jsonb(((p_pagos -> v_ult ->> 'importe')::numeric - v_sobra)));
      end if;
    end if;
  end if;

  -- Cada parte pasa por registrar_pago: la primera cubre la mora y ninguna
  -- puede pasarse de lo que falta de la cuota
  for r in select * from jsonb_array_elements(v_partes) loop
    v_ids := v_ids || registrar_pago(p_cuota_id, (r->>'importe')::numeric, p_fecha,
                                     (r->>'metodo')::metodo_pago, r->>'referencia');
  end loop;

  if v_sobra > 0 then
    -- el sobrante se descuenta de la cuota siguiente (de su capital) y de lo que debe el préstamo
    select * into v_sig from cuotas where id = v_sig.id for update;
    v_cap := least(coalesce(v_sig.capital, 0), v_sobra);
    update cuotas set monto = monto - v_sobra, capital = capital - v_cap, interes = interes - (v_sobra - v_cap)
     where id = v_sig.id;
    update prestamos set saldo_pendiente = saldo_pendiente - v_sobra where id = v_c.prestamo_id;
    insert into redondeos_efectivo (prestamo_id, cuota_origen, cuota_destino, monto, pago_id, tipo)
    values (v_c.prestamo_id, v_c.id, v_sig.id, v_sobra, v_ids[cardinality(v_ids)], 'descuento');
  elsif v_efectivo then
    -- faltan menos de S/ 0.10: pasan a la cuota siguiente (o los asume la empresa)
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
--   -- cuota de S/ 2.16 (no la última): pagar 2.20 en efectivo → 0.04 de descuento en la siguiente
-- =====================================================================
