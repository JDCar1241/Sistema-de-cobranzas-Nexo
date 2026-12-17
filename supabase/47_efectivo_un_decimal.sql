-- =====================================================================
-- 47 · EFECTIVO CON UN SOLO DECIMAL Y REDONDEO A LA CUOTA SIGUIENTE
-- Ejecutar DESPUÉS de 01..46. Se puede ejecutar más de una vez.
--
-- Ya no circulan monedas de 1 céntimo: en efectivo se cobra con un solo
-- decimal (S/ 313.40, no S/ 313.45).
-- Si al terminar un cobro en efectivo a la cuota le faltan menos de
-- S/ 0.10 (p. ej. S/ 0.05), la cuota se da por pagada y:
--   * esos céntimos pasan a la cuota siguiente (su monto sube en S/ 0.05);
--     lo que debe el cliente en total no cambia;
--   * si es la última cuota, no hay a dónde pasarlos: la empresa asume esa
--     diferencia y el préstamo queda cancelado.
-- Cada traslado o pérdida queda anotado en redondeos_efectivo.
--
--  1. redondeos_efectivo: registro de cada redondeo.
--  2. trasladar_redondeo_efectivo(): mueve (o asume) los céntimos que faltan.
--  3. registrar_pago_dividido() (el cobro en caja, igual que en 21): exige un
--     decimal en efectivo y, al terminar, aplica el redondeo.
-- =====================================================================

-- ---------- 1. Registro de redondeos ----------
create table if not exists redondeos_efectivo (
  id             uuid primary key default gen_random_uuid(),
  prestamo_id    uuid not null references prestamos(id),
  cuota_origen   uuid not null references cuotas(id),
  cuota_destino  uuid references cuotas(id),          -- null: lo asume la empresa (última cuota)
  monto          numeric(12,2) not null check (monto > 0 and monto < 0.10),
  pago_id        uuid references pagos(id),
  registrado_por uuid references perfiles(id) default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists redondeos_efectivo_prestamo_idx on redondeos_efectivo (prestamo_id);

alter table redondeos_efectivo enable row level security;
drop policy if exists redondeos_select on redondeos_efectivo;
create policy redondeos_select on redondeos_efectivo for select to authenticated
  using (ve_prestamo(prestamo_id));
revoke insert, update, delete on redondeos_efectivo from anon, authenticated;
grant select on redondeos_efectivo to authenticated;
grant select on redondeos_efectivo to service_role;

-- ---------- 2. Mover (o asumir) los céntimos que faltan ----------
create or replace function trasladar_redondeo_efectivo(p_cuota_id uuid, p_pago_id uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_sig cuotas%rowtype; v_r numeric; v_cap numeric;
begin
  select * into v_c from cuotas where id = p_cuota_id for update;
  v_r := v_c.saldo;
  if v_r is null or v_r <= 0 or v_r >= 0.10 then return 0; end if;

  -- la cuota queda pagada: su monto baja en lo que faltaba (primero del capital)
  v_cap := least(coalesce(v_c.capital, 0), v_r);
  update cuotas
     set monto = monto - v_r,
         capital = capital - v_cap,
         interes = interes - (v_r - v_cap)
   where id = v_c.id;

  select * into v_sig from cuotas
   where prestamo_id = v_c.prestamo_id and numero > v_c.numero
   order by numero limit 1 for update;

  if found then
    -- pasa a la cuota siguiente como capital: la deuda total no cambia
    update cuotas set monto = monto + v_r, capital = capital + v_r where id = v_sig.id;
  else
    -- última cuota: la empresa asume la diferencia
    update prestamos
       set saldo_pendiente = saldo_pendiente - v_r,
           estado = case when saldo_pendiente - v_r <= 0 then 'cancelado'::estado_prestamo else estado end
     where id = v_c.prestamo_id;
  end if;

  insert into redondeos_efectivo (prestamo_id, cuota_origen, cuota_destino, monto, pago_id)
  values (v_c.prestamo_id, v_c.id, v_sig.id, v_r, p_pago_id);
  return v_r;
end $$;

revoke all on function trasladar_redondeo_efectivo(uuid, uuid) from public, anon, authenticated;

-- ---------- 3. Cobro en caja (igual que en 21, más el efectivo con un decimal) ----------
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; r jsonb; v_imp numeric; v_efectivo boolean := false;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) not between 1 and 5 then
    raise exception 'Indica entre uno y cinco medios de pago';
  end if;

  -- En efectivo, un solo decimal: no hay monedas de 1 céntimo
  for r in select * from jsonb_array_elements(p_pagos) loop
    if r->>'metodo' = 'efectivo' then
      v_efectivo := true;
      v_imp := (r->>'importe')::numeric;
      if v_imp is not null and v_imp <> round(v_imp, 1) then
        raise exception 'En efectivo el importe va con un solo decimal (por ejemplo S/ %): ya no circulan monedas de 1 céntimo',
          to_char(trunc(v_imp, 1), 'FM999999990.00');
      end if;
    end if;
  end loop;

  -- Cada parte pasa por registrar_pago: la primera cubre la mora y ninguna
  -- puede pasarse de lo que falta de la cuota
  for r in select * from jsonb_array_elements(p_pagos) loop
    v_ids := v_ids || registrar_pago(p_cuota_id, (r->>'importe')::numeric, p_fecha,
                                     (r->>'metodo')::metodo_pago, r->>'referencia');
  end loop;

  -- Si con efectivo faltan menos de S/ 0.10, pasan a la cuota siguiente (o los asume la empresa)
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
--   select count(*) from redondeos_efectivo;
--   select registrar_pago_dividido('<cuota>', hoy(), '[{"metodo":"efectivo","importe":10.05}]');  -- error: un solo decimal
-- =====================================================================
