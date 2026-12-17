-- =====================================================================
-- 61 · ABONOS MENORES A LA MORA
-- Ejecutar DESPUÉS de 01..60. Se puede ejecutar más de una vez.
--
-- Antes, un pago tenía que cubrir toda la mora y algo de la cuota. Ahora el
-- cliente puede pagar menos que la mora (o justo la mora): se descuenta de
-- la mora pendiente y la cuota queda igual.
--   Ej.: cuota S/ 100 con S/ 5 de mora; paga S/ 3 → mora pendiente S/ 2,
--        la cuota sigue en S/ 100.
--  1. pagos: importe (lo que va a la cuota) puede ser 0 si el pago es solo de mora.
--  2. registrar_pago(): sin la regla "debe cubrir la mora y parte de la cuota".
--  3. Un pago solo de mora también detiene la mora hasta el siguiente
--     vencimiento (como un abono a la cuota), pero NO reinicia el conteo de
--     los 360 días para cobranza judicial: eso solo lo hace un abono a la cuota.
--  4. Caja: un cobro en efectivo suma todo lo recibido, mora incluida
--     (antes solo sumaba lo que iba a la cuota).
-- =====================================================================

-- ---------- 1. Pago solo de mora ----------
alter table pagos drop constraint if exists pagos_importe_check;
alter table pagos drop constraint if exists pagos_importe_ok;
alter table pagos add constraint pagos_importe_ok check (importe >= 0 and (importe > 0 or mora > 0));

-- ---------- 2. Registrar un pago (igual que en 33, sin el mínimo sobre la mora) ----------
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

  select * into v_p from prestamos where id = v_c.prestamo_id for update;

  -- Una transferencia solo se registra con su voucher aprobado (33). Si el N.º ya
  -- se usó en otro pago, sigue de largo: el trigger de 23 da el mensaje de repetido.
  if p_metodo::text = 'transferencia'
     and not exists (select 1 from pagos where metodo = 'transferencia'
                      and upper(trim(referencia)) = upper(v_ref))
     and not exists (select 1 from vouchers_transferencia
                      where resultado = 'aprobado' and prestamo_id = v_c.prestamo_id
                        and upper(trim(referencia)) = upper(v_ref)) then
    raise exception 'La transferencia se cobra con la foto del voucher: valídala en el recuadro de Transferencia'
      using errcode = '42501';
  end if;
  if v_p.estado = 'cancelado' then raise exception 'El préstamo ya está cancelado'; end if;
  if es_extrajudicial(v_p.id) then
    raise exception 'El préstamo está en cobranza judicial (360 días sin pagos): ya no se pueden registrar pagos';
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
  -- 61: un importe menor o igual a la mora se acepta: todo va a la mora
  -- (la cuota no baja, la mora pendiente sí)
  v_mora_pagada := least(p_importe, v_mora);
  v_a_cuota := p_importe - v_mora_pagada;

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

-- ---------- 3. Un pago solo de mora también detiene la mora ----------
create or replace function abonos_de_cuota(p_cuota_id uuid)
returns table (fecha_pago date, abono numeric, completa boolean, valido boolean)
language sql stable set search_path = public as $$
  select g.fecha_pago, sum(g.importe), bool_or(g.saldo_cuota = 0),
         bool_or(g.saldo_cuota = 0)
           or (sum(g.importe) = 0 and sum(g.mora) > 0)                      -- 61: pago solo de mora
           or sum(g.importe) >= c.monto * coalesce((select valor from configuracion
                                                     where clave = 'abono_minimo_pct'), 0) / 100
    from pagos g join cuotas c on c.id = g.cuota_id
   where g.cuota_id = p_cuota_id and not g.es_adelanto
   group by g.fecha_pago, c.monto
$$;
revoke all on function abonos_de_cuota(uuid) from public, anon;
grant execute on function abonos_de_cuota(uuid) to authenticated, service_role;

-- Los 360 días para cobranza judicial cuentan desde el último abono A LA CUOTA
-- (igual que en 46): un pago solo de mora no los reinicia
create or replace function fecha_extrajudicial(p_prestamo_id uuid) returns date
language sql stable set search_path = public as $$
  select greatest(
           (select max(a.fecha_pago) from cuotas q cross join lateral abonos_de_cuota(q.id) a
             where q.prestamo_id = p.id and a.valido and a.abono > 0),
           (select max(g.fecha_pago) from pagos g where g.prestamo_id = p.id and g.es_adelanto),
           (select min(q.fecha_vencimiento) from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
         ) + 360
    from prestamos p
   where p.id = p_prestamo_id and p.estado = 'activo'
     and exists (select 1 from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
$$;

-- ---------- 4. Caja: entra todo lo cobrado en efectivo (cuota + mora) ----------
create or replace function caja_cobro() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if new.metodo::text <> 'efectivo' or current_setting('nexo.demo', true) = 'on' then return new; end if;
  if coalesce(new.importe, 0) + coalesce(new.mora, 0) = 0 then return new; end if;
  v_sede := coalesce((select sede from perfiles where id = new.registrado_por),
                     sede_de_prestamo(new.prestamo_id));
  if v_sede is not null then
    insert into caja_movimientos (sede, tipo, monto, prestamo_id, pago_id, detalle, registrado_por)
    values (v_sede, 'cobro', new.importe + coalesce(new.mora, 0), null, new.id, 'Cobro ' || new.codigo, new.registrado_por);
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select conname from pg_constraint where conname = 'pagos_importe_ok';   -- 1 fila
-- =====================================================================
