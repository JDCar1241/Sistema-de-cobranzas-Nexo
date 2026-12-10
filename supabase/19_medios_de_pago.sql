-- =====================================================================
-- 19 · MEDIOS DE PAGO Y SIN MONTO MÍNIMO (punto 4 del profesor)
-- Ejecutar DESPUÉS de 01..18. Se puede ejecutar más de una vez.
--
--  * Sin monto mínimo de préstamo (antes S/ 500).
--  * Medios de pago: efectivo y transferencia (se registran en caja) y
--    Yape, que se paga con el link de Mercado Pago (pasarela).
--    Tarjeta ya no se acepta en pagos nuevos; los antiguos se conservan.
--  * Una transferencia lleva su número de operación.
--  * Una cuota se puede pagar con hasta 2 pagos, con el mismo medio o con
--    medios distintos. Si el primero es parcial, el segundo la completa.
-- =====================================================================

-- ---------- 1. Sin monto mínimo ----------
-- validar_condiciones toma 0 cuando no existe la clave: solo exige monto > 0
delete from configuracion where clave = 'monto_minimo';

-- ---------- 2. Transferencia y número de operación ----------
alter type metodo_pago add value if not exists 'transferencia';

alter table pagos add column if not exists referencia text;
alter table pagos drop constraint if exists pagos_referencia_ok;
alter table pagos add constraint pagos_referencia_ok
  check (referencia is null or length(trim(referencia)) between 3 and 40);

-- ---------- 3. Qué medios se aceptan en pagos nuevos ----------
-- Reemplaza el bloqueo de Yape de 10_sin_yape.sql (mismo trigger)
create or replace function bloquear_yape() returns trigger
language plpgsql as $$
begin
  if new.metodo::text = 'yape' then
    raise exception 'Yape se paga con el link de Mercado Pago';
  end if;
  if new.metodo::text = 'tarjeta' then
    raise exception 'Tarjeta ya no se acepta. Usa efectivo, transferencia o Yape (link de Mercado Pago)';
  end if;
  return new;
end $$;

-- ---------- 4. Registrar un pago en caja ----------
drop function if exists registrar_pago(uuid, numeric, date, metodo_pago);

create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago,
  p_referencia text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid; v_ultimo date;
  v_previos int; v_saldo_cuota numeric; v_saldo_prestamo numeric; v_pago_id uuid;
  v_ref text := nullif(trim(p_referencia), '');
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
  if p_metodo::text in ('yape', 'mercado_pago') then
    raise exception 'Yape se paga con el link de Mercado Pago: genera el link desde el préstamo';
  end if;
  if p_metodo::text not in ('efectivo', 'transferencia') then
    raise exception 'Medio de pago no aceptado. Usa efectivo, transferencia o Yape (link de Mercado Pago)';
  end if;
  if p_metodo::text = 'transferencia' and (v_ref is null or length(v_ref) < 3) then
    raise exception 'Indica el número de operación de la transferencia';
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

  -- Hasta 2 pagos por cuota: si ya tiene uno, este debe completarla
  if p_importe > v_c.saldo then
    raise exception 'El importe supera el saldo de la cuota (S/ %)', v_c.saldo;
  end if;
  select count(*) into v_previos from pagos where cuota_id = v_c.id and not es_adelanto;
  if v_previos >= 2 then
    raise exception 'La cuota ya tiene 2 pagos (máximo por cuota)';
  end if;
  if v_previos = 1 and p_importe <> v_c.saldo then
    raise exception 'Es el segundo pago de esta cuota: debe completarla con S/ % (máximo 2 pagos por cuota)', v_c.saldo;
  end if;

  v_saldo_cuota    := v_c.saldo - p_importe;
  v_saldo_prestamo := v_p.saldo_pendiente - p_importe;

  update cuotas set monto_pagado = monto_pagado + p_importe where id = v_c.id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0
                       then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, referencia)
  values (v_c.id, v_p.id, p_importe, p_fecha, p_metodo, v_saldo_cuota, v_saldo_prestamo, v_ref)
  returning id into v_pago_id;

  return v_pago_id;
end $$;

revoke all on function registrar_pago(uuid, numeric, date, metodo_pago, text) from public, anon;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago, text) to authenticated;

-- ---------- 5. Pagar una cuota con 2 medios a la vez ----------
-- p_pagos: [{"metodo": "efectivo", "importe": 100}, {"metodo": "transferencia", "importe": 213.45, "referencia": "123456"}]
-- Todo o nada: si el segundo falla, tampoco queda el primero.
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; v_saldo numeric; v_suma numeric; r jsonb;
begin
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) not between 1 and 2 then
    raise exception 'Indica uno o dos medios de pago';
  end if;
  select saldo into v_saldo from cuotas where id = p_cuota_id;
  select sum((x->>'importe')::numeric) into v_suma from jsonb_array_elements(p_pagos) x;
  if jsonb_array_length(p_pagos) = 2 and v_suma <> v_saldo then
    raise exception 'Con dos medios de pago, entre los dos deben completar la cuota (S/ %)', v_saldo;
  end if;

  for r in select * from jsonb_array_elements(p_pagos) loop
    v_ids := v_ids || registrar_pago(p_cuota_id, (r->>'importe')::numeric, p_fecha,
                                     (r->>'metodo')::metodo_pago, r->>'referencia');
  end loop;
  return v_ids;
end $$;

revoke all on function registrar_pago_dividido(uuid, date, jsonb) from public, anon;
grant execute on function registrar_pago_dividido(uuid, date, jsonb) to authenticated;

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from configuracion where clave = 'monto_minimo';     -- 0
--   select 'transferencia' = any(enum_range(null::metodo_pago)::text[]); -- true
-- =====================================================================
