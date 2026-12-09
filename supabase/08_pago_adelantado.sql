-- =====================================================================
-- 08 · PAGO ADELANTADO (TOTAL O PARCIAL)
-- Ejecutar en Supabase > SQL Editor DESPUÉS de 04, 05 y 06.
-- Se puede ejecutar más de una vez.
--
-- Por qué: el contrato (Contrato.jsx) y el Código de Protección y Defensa del
-- Consumidor dan al cliente el derecho a pagar por adelantado, total o
-- parcialmente, con reducción de los intereses del tiempo no transcurrido.
--
-- Cómo se calcula (préstamo de cuota fija a la TCEA del préstamo):
--   * Tasa de 30 días:  i = (1 + TCEA)^(30/360) − 1   (igual que cronograma())
--   * Monto para cancelar en la fecha F = valor presente de las cuotas por
--     vencer, descontadas a i:   Σ saldo_j · (1 + i)^(−(vence_j − F) / 30)
--     → el cliente no paga intereses de los días que aún no pasan.
--   * Lo primero que cubre el dinero son las cuotas ya vencidas (completas).
--   * Adelanto parcial: el resto reduce el capital y se rehace el cronograma
--     con las mismas fechas de vencimiento:
--       - reducir_cuota: mismas cuotas, cuota más baja
--       - reducir_plazo: misma cuota, menos cuotas (la última puede ser menor)
--   * Los pagos ya hechos NO se tocan (son inmutables). Solo cambian las
--     cuotas pendientes; cada adelanto queda registrado en la tabla adelantos.
-- =====================================================================

-- ---------- 1. Marcar los pagos que son adelantos ----------
alter table pagos add column if not exists es_adelanto boolean not null default false;

-- ---------- 2. Registro de adelantos ----------
create sequence if not exists adelantos_seq;
create table if not exists adelantos (
  id                 uuid primary key default gen_random_uuid(),
  codigo             text not null unique
                       default ('AD-' || lpad(nextval('adelantos_seq')::text, 6, '0')),
  prestamo_id        uuid not null references prestamos(id),
  pago_id            uuid references pagos(id),            -- pago del adelanto
  fecha              date not null,
  modalidad          text not null check (modalidad in ('total', 'reducir_cuota', 'reducir_plazo')),
  importe            numeric(12,2) not null check (importe > 0),   -- todo lo recibido
  aplicado_vencidas  numeric(12,2) not null default 0,             -- parte para cuotas vencidas
  aplicado_capital   numeric(12,2) not null,                       -- parte adelantada
  monto_cancelacion  numeric(12,2) not null,   -- costo de cancelar ese día (sin las vencidas)
  saldo_antes        numeric(12,2) not null,
  saldo_despues      numeric(12,2) not null,
  cuotas_antes       int not null,             -- cuotas pendientes antes / después
  cuotas_despues     int not null,
  cuota_antes        numeric(12,2),
  cuota_despues      numeric(12,2),
  ahorro_intereses   numeric(12,2) not null,
  registrado_por     uuid references perfiles(id) default auth.uid(),
  created_at         timestamptz not null default now()
);
create index if not exists adelantos_prestamo_idx on adelantos (prestamo_id);

create or replace function bloquear_cambio_adelanto() returns trigger
language plpgsql as $$
begin
  raise exception 'Los adelantos no se pueden modificar ni eliminar';
end $$;
drop trigger if exists adelantos_inmutables on adelantos;
create trigger adelantos_inmutables before update or delete on adelantos
  for each row execute function bloquear_cambio_adelanto();

alter table adelantos enable row level security;
drop policy if exists adelantos_select on adelantos;
create policy adelantos_select on adelantos for select to authenticated
  using (ve_sede(sede_de_prestamo(prestamo_id)));
revoke insert, update, delete on adelantos from anon, authenticated;

-- ---------- 3. Cálculo (no guarda nada) ----------
-- Devuelve el plan completo en JSON. Lo usan simular_adelanto() y registrar_adelanto().
create or replace function plan_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_modalidad text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_p prestamos%rowtype;
  v_i numeric;
  r record;
  -- cuotas por vencer (fecha >= F)
  v_ids uuid[] := '{}'; v_num int[] := '{}'; v_fec date[] := '{}';
  v_sal numeric[] := '{}'; v_desc numeric[] := '{}';
  v_n int; v_sum_desc numeric := 0; v_x numeric;
  -- cuotas vencidas (fecha < F)
  v_vencidas jsonb := '[]'; v_vencido numeric := 0;
  v_payoff numeric := 0; v_saldo_antes numeric; v_ultimo_pago date;
  v_total boolean; v_adel numeric; v_K numeric; v_R numeric; v_cuota_antes numeric;
  v_nuevas numeric[] := '{}'; v_m int; k int;
  v_crono jsonb := '[]'; v_saldo_despues numeric := 0;
begin
  if p_modalidad is null or p_modalidad not in ('total', 'reducir_cuota', 'reducir_plazo') then
    raise exception 'Modalidad inválida: usa total, reducir_cuota o reducir_plazo';
  end if;
  if p_fecha is null then raise exception 'La fecha es obligatoria'; end if;
  if p_fecha > hoy() then raise exception 'La fecha no puede ser futura'; end if;

  select * into v_p from prestamos where id = p_prestamo_id;
  if not found then raise exception 'El préstamo no existe'; end if;
  if v_p.estado = 'cancelado' then raise exception 'El préstamo ya está cancelado'; end if;
  if p_fecha < v_p.fecha_otorgamiento then
    raise exception 'La fecha no puede ser anterior al otorgamiento (%)', v_p.fecha_otorgamiento;
  end if;
  select max(fecha_pago) into v_ultimo_pago from pagos where prestamo_id = p_prestamo_id;
  if v_ultimo_pago is not null and p_fecha < v_ultimo_pago then
    raise exception 'La fecha no puede ser anterior al último pago registrado (%)', v_ultimo_pago;
  end if;

  v_i := power(1 + v_p.tasa_interes_pct / 100, 30.0 / 360) - 1;

  select coalesce(sum(saldo), 0) into v_saldo_antes
    from cuotas where prestamo_id = p_prestamo_id and saldo > 0;

  for r in select id, numero, fecha_vencimiento, saldo from cuotas
            where prestamo_id = p_prestamo_id and saldo > 0 order by numero
  loop
    if r.fecha_vencimiento < p_fecha then
      v_vencido := v_vencido + r.saldo;
      v_vencidas := v_vencidas || jsonb_build_object('id', r.id, 'numero', r.numero, 'aplicar', r.saldo);
    else
      v_x := power(1 + v_i, -((r.fecha_vencimiento - p_fecha)::numeric / 30));
      v_ids := v_ids || r.id;  v_num := v_num || r.numero;  v_fec := v_fec || r.fecha_vencimiento;
      v_sal := v_sal || r.saldo;  v_desc := v_desc || v_x;
      v_sum_desc := v_sum_desc + v_x;
      v_payoff := v_payoff + r.saldo * v_x;
    end if;
  end loop;

  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n = 0 then
    raise exception 'No hay cuotas por vencer que adelantar. Las vencidas se pagan desde "Registrar pago".';
  end if;
  v_payoff := round(v_payoff, 2);
  -- cuota regular actual: la mayor pendiente sin contar la última (que absorbe redondeos)
  select max(s) into v_cuota_antes from unnest(v_sal[1:greatest(v_n - 1, 1)]) s;

  if p_modalidad = 'total' then
    v_total := true;
    v_adel := v_payoff;
    if p_importe is not null and round(p_importe, 2) <> v_vencido + v_payoff then
      raise exception 'Para cancelar todo el préstamo el importe debe ser S/ %', v_vencido + v_payoff;
    end if;
  else
    v_total := false;
    if p_importe is null or p_importe <= 0 then raise exception 'El importe debe ser mayor que cero'; end if;
    if p_importe <> round(p_importe, 2) then raise exception 'El importe admite hasta 2 decimales'; end if;
    v_adel := p_importe - v_vencido;
    if v_adel <= 0 then
      raise exception 'El importe solo cubre cuotas vencidas (S/ % vencido). Regístralo como pago normal.', v_vencido;
    end if;
    if v_adel >= v_payoff then
      raise exception 'Con ese importe se cancela todo el préstamo: elige "Cancelar todo" (S/ %).', v_vencido + v_payoff;
    end if;

    v_K := v_payoff - v_adel;   -- capital que queda (a valor de la fecha F)

    if p_modalidad = 'reducir_cuota' or v_n = 1 then
      v_R := v_K / v_sum_desc;
      for k in 1..v_n loop
        if k < v_n then
          v_nuevas := v_nuevas || round(v_R, 2);
          v_K := v_K - round(v_R, 2) * v_desc[k];
        else
          v_nuevas := v_nuevas || round(v_K / v_desc[k], 2);   -- la última absorbe el redondeo
        end if;
      end loop;
    else
      v_R := v_cuota_antes;
      for k in 1..v_n loop
        exit when v_K <= 0.005;
        if k = v_n or v_R * v_desc[k] >= v_K then
          v_nuevas := v_nuevas || round(v_K / v_desc[k], 2);   -- cuota final (menor o igual)
          v_K := 0;
        else
          v_nuevas := v_nuevas || v_R;
          v_K := v_K - v_R * v_desc[k];
        end if;
      end loop;
    end if;

    v_m := coalesce(array_length(v_nuevas, 1), 0);
    -- una última cuota de céntimos no tiene sentido: se suma a la anterior
    if v_m > 1 and v_nuevas[v_m] < 1 then
      v_nuevas[v_m - 1] := v_nuevas[v_m - 1] + v_nuevas[v_m];
      v_nuevas := v_nuevas[1:v_m - 1];
      v_m := v_m - 1;
    end if;
    if v_m = 0 or v_nuevas[1] <= 0 then
      raise exception 'El saldo que quedaría es demasiado pequeño: elige "Cancelar todo".';
    end if;

    for k in 1..v_m loop
      v_crono := v_crono || jsonb_build_object(
        'id', v_ids[k], 'numero', v_num[k], 'fecha_vencimiento', v_fec[k], 'monto', v_nuevas[k]);
      v_saldo_despues := v_saldo_despues + v_nuevas[k];
    end loop;
  end if;

  return jsonb_build_object(
    'es_total',           v_total,
    'modalidad',          p_modalidad,
    'fecha',              p_fecha,
    'vencido',            v_vencido,
    'vencidas',           v_vencidas,
    'monto_cancelacion',  v_payoff,
    'importe',            v_vencido + v_adel,
    'aplicado_capital',   v_adel,
    'saldo_antes',        v_saldo_antes,
    'saldo_despues',      v_saldo_despues,
    'ahorro_intereses',   v_saldo_antes - (v_vencido + v_adel) - v_saldo_despues,
    'cuotas_antes',       v_n + jsonb_array_length(v_vencidas),
    'cuotas_despues',     jsonb_array_length(v_crono),
    'cuota_antes',        v_cuota_antes,
    'cuota_despues',      case when v_total then null else (v_crono -> 0 ->> 'monto')::numeric end,
    'futuras',            to_jsonb(v_ids),
    'cronograma',         v_crono
  );
end $$;

-- ---------- 4. Simular (para la pantalla, sin guardar) ----------
create or replace function simular_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_modalidad text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform exigir_rol('administrador', 'cobranzas', 'gerente');
  if not ve_sede(sede_de_prestamo(p_prestamo_id)) then
    raise exception 'El préstamo no pertenece a tu sede' using errcode = '42501';
  end if;
  return plan_adelanto(p_prestamo_id, p_importe, p_fecha, p_modalidad) - 'futuras';
end $$;

-- ---------- 5. Registrar ----------
create or replace function registrar_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago, p_modalidad text
) returns uuid             -- id del adelanto
language plpgsql security definer set search_path = public as $$
declare
  v_plan jsonb; r record;
  v_fut uuid[]; v_n int; v_m int; k int; v_primera uuid;
  v_adel numeric; v_a1 numeric; v_saldo numeric; v_pago_id uuid; v_ad_id uuid;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if p_metodo is null then raise exception 'El método de pago es obligatorio'; end if;
  if p_metodo::text = 'mercado_pago' then
    raise exception 'Los pagos de Mercado Pago se registran solos; usa otro método';
  end if;
  if not ve_sede(sede_de_prestamo(p_prestamo_id)) then
    raise exception 'El préstamo no pertenece a tu sede' using errcode = '42501';
  end if;

  -- bloqueo: nadie más paga este préstamo mientras se rehace el cronograma
  perform 1 from prestamos where id = p_prestamo_id for update;
  if not found then raise exception 'El préstamo no existe'; end if;
  perform 1 from cuotas where prestamo_id = p_prestamo_id for update;

  v_plan := plan_adelanto(p_prestamo_id, p_importe, p_fecha, p_modalidad);
  v_saldo := (v_plan ->> 'saldo_antes')::numeric;

  -- 1. Cuotas vencidas: se pagan completas, como un pago normal
  for r in select * from jsonb_to_recordset(v_plan -> 'vencidas') as x(id uuid, aplicar numeric) loop
    update cuotas set monto_pagado = monto_pagado + r.aplicar where id = r.id;
    v_saldo := v_saldo - r.aplicar;
    insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo,
                       saldo_cuota, saldo_prestamo, registrado_por)
    values (r.id, p_prestamo_id, r.aplicar, p_fecha, p_metodo, 0, v_saldo, auth.uid());
  end loop;

  -- 2. Cuotas por vencer: se rehace el cronograma
  select array_agg(x::uuid order by o) into v_fut
    from jsonb_array_elements_text(v_plan -> 'futuras') with ordinality as t(x, o);
  v_n := array_length(v_fut, 1);
  v_m := jsonb_array_length(v_plan -> 'cronograma');
  v_primera := v_fut[1];
  v_adel := (v_plan ->> 'aplicado_capital')::numeric;
  v_a1 := coalesce((v_plan -> 'cronograma' -> 0 ->> 'monto')::numeric, 0);

  -- cuotas que sobran (cancelación total o reducir_plazo): se eliminan.
  -- Nunca tienen pagos (se paga siempre la más antigua); los links de pago que
  -- apuntaban a ellas pasan a la primera cuota pendiente.
  for k in greatest(v_m, 1) + 1 .. v_n loop
    if exists (select 1 from cuotas where id = v_fut[k] and monto_pagado > 0) then
      raise exception 'Hay una cuota futura con pagos parciales: revisa el préstamo a mano';
    end if;
    update enlaces_pago set cuota_id = v_primera where cuota_id = v_fut[k];
    delete from cuotas where id = v_fut[k];
  end loop;

  -- cuotas que siguen: nuevo monto (las fechas no cambian)
  for k in 2 .. v_m loop
    update cuotas set monto = (v_plan -> 'cronograma' -> (k - 1) ->> 'monto')::numeric
     where id = v_fut[k];
  end loop;

  -- primera cuota por vencer: recibe el adelanto y queda con su nuevo saldo
  -- (total: saldo 0; parcial: saldo = nueva primera cuota)
  update cuotas
     set monto        = monto_pagado + v_adel + v_a1,
         monto_pagado = monto_pagado + v_adel
   where id = v_primera;

  -- 3. Totales del préstamo según el cronograma nuevo
  update prestamos p
     set saldo_pendiente = s.saldo,
         total_a_pagar   = s.total,
         monto_interes   = s.total - p.monto_capital,
         plazo_meses     = s.cuotas,
         estado          = case when s.saldo <= 0 then 'cancelado'::estado_prestamo else p.estado end
    from (select coalesce(sum(saldo), 0) as saldo, coalesce(sum(monto), 0) as total, count(*)::int as cuotas
            from cuotas where prestamo_id = p_prestamo_id) s
   where p.id = p_prestamo_id
  returning p.saldo_pendiente into v_saldo;

  insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, registrado_por, es_adelanto)
  values (v_primera, p_prestamo_id, v_adel, p_fecha, p_metodo, v_a1, v_saldo, auth.uid(), true)
  returning id into v_pago_id;

  insert into adelantos (prestamo_id, pago_id, fecha, modalidad, importe, aplicado_vencidas,
                         aplicado_capital, monto_cancelacion, saldo_antes, saldo_despues,
                         cuotas_antes, cuotas_despues, cuota_antes, cuota_despues,
                         ahorro_intereses, registrado_por)
  values (p_prestamo_id, v_pago_id, p_fecha, p_modalidad,
          (v_plan ->> 'importe')::numeric, (v_plan ->> 'vencido')::numeric, v_adel,
          (v_plan ->> 'monto_cancelacion')::numeric, (v_plan ->> 'saldo_antes')::numeric, v_saldo,
          (v_plan ->> 'cuotas_antes')::int, (v_plan ->> 'cuotas_despues')::int,
          (v_plan ->> 'cuota_antes')::numeric, (v_plan ->> 'cuota_despues')::numeric,
          (v_plan ->> 'ahorro_intereses')::numeric, auth.uid())
  returning id into v_ad_id;

  return v_ad_id;
end $$;

-- ---------- 6. Permisos ----------
revoke all on function plan_adelanto(uuid, numeric, date, text) from public, anon, authenticated;
revoke all on function simular_adelanto(uuid, numeric, date, text) from public, anon;
revoke all on function registrar_adelanto(uuid, numeric, date, metodo_pago, text) from public, anon;
grant execute on function simular_adelanto(uuid, numeric, date, text) to authenticated;
grant execute on function registrar_adelanto(uuid, numeric, date, metodo_pago, text) to authenticated;
