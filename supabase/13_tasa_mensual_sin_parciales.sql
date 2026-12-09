-- =====================================================================
-- 13 · TASA MENSUAL DE 30 % Y SIN PAGOS PARCIALES
-- Confirmado por el profesor:
--   * La tasa del préstamo es 30 % EFECTIVA MENSUAL (cada 30 días).
--     Antes el sistema usaba 30 % anual. La TCEA equivalente es
--     (1,30)^12 − 1 = 2 229,81 % (año de 360 días, sin comisiones).
--   * Las cuotas se pagan completas: no se aceptan pagos parciales.
--
-- Desde este script, prestamos.tasa_interes_pct y configuracion
-- 'tasa_interes_pct' guardan la TASA MENSUAL (%), no la TCEA.
-- Los préstamos ya creados conservan sus cuotas: su tasa anual se
-- convierte una sola vez a su equivalente mensual (30 % anual = 2,21 %
-- mensual), redondeada a 2 decimales.
--
-- Requiere 04 y 08. Se puede ejecutar varias veces.
-- =====================================================================

-- ---------- 1. Configuración y préstamos existentes (una sola vez) ----------
do $$
begin
  if not exists (select 1 from configuracion where clave = 'tasa_es_mensual') then
    update prestamos
       set tasa_interes_pct = round((power(1 + tasa_interes_pct / 100, 30.0 / 360) - 1) * 100, 2);
    insert into configuracion (clave, valor, descripcion)
    values ('tasa_es_mensual', 1, 'Marca: tasa_interes_pct guarda la tasa mensual (13_tasa_mensual.sql)');
  end if;
end $$;

update configuracion
   set valor = 30,
       descripcion = 'Tasa efectiva mensual (%) de los préstamos nuevos. Cuota fija cada 30 días.'
 where clave = 'tasa_interes_pct';

-- ---------- 2. Cronograma con tasa mensual ----------
drop function if exists cronograma(numeric, int, date, numeric);
create function cronograma(p_monto numeric, p_plazo int, p_fecha date, p_tasa_mensual numeric)
returns table (numero int, fecha_vencimiento date, monto numeric)
language plpgsql immutable as $$
declare
  v_i numeric; v_f numeric; v_r numeric; v_cuota numeric; v_total numeric; k int;
begin
  v_i := p_tasa_mensual / 100;                              -- tasa efectiva de 30 días
  if v_i = 0 then
    v_r := p_monto / p_plazo;
  else
    v_f := power(1 + v_i, p_plazo);
    v_r := p_monto * v_i * v_f / (v_f - 1);                  -- cuota fija (sistema francés)
  end if;
  v_cuota := round(v_r, 2);
  v_total := round(v_r * p_plazo, 2);
  for k in 1..p_plazo loop
    numero := k;
    fecha_vencimiento := p_fecha + (30 * k - 1);             -- cuenta el día del préstamo
    monto := case when k = p_plazo then v_total - v_cuota * (p_plazo - 1) else v_cuota end;
    return next;
  end loop;
end $$;

-- ---------- 3. Pago adelantado con tasa mensual ----------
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

  v_i := v_p.tasa_interes_pct / 100;                       -- tasa efectiva mensual (cada 30 días)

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

-- ---------- 4. Pago de cuota: solo completa ----------
create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid;
  v_saldo_cuota numeric; v_saldo_prestamo numeric; v_pago_id uuid;
begin
  perform exigir_rol('administrador', 'cobranzas');

  if p_importe is null or p_importe <= 0 then
    raise exception 'El importe debe ser mayor que cero';
  end if;
  if p_fecha is null or p_metodo is null then
    raise exception 'La fecha y el método de pago son obligatorios';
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

  select id into v_antigua from cuotas
   where prestamo_id = v_c.prestamo_id and saldo > 0
   order by numero limit 1;
  if v_antigua <> v_c.id then
    raise exception 'Debe pagarse primero la cuota más antigua pendiente';
  end if;

  -- La cuota se paga completa: no se aceptan pagos parciales
  if p_importe <> v_c.saldo then
    raise exception 'La cuota se paga completa: el importe debe ser S/ %', v_c.saldo;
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
                     saldo_cuota, saldo_prestamo)
  values (v_c.id, v_p.id, p_importe, p_fecha, p_metodo, v_saldo_cuota, v_saldo_prestamo)
  returning id into v_pago_id;

  return v_pago_id;
end $$;

revoke all on function cronograma(numeric, int, date, numeric) from public, anon;
grant execute on function cronograma(numeric, int, date, numeric) to authenticated;
revoke all on function plan_adelanto(uuid, numeric, date, text) from public, anon, authenticated;
revoke all on function registrar_pago(uuid, numeric, date, metodo_pago) from public, anon;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago) to authenticated;

-- Verifica: S/ 1 000 a 12 cuotas → cuota de S/ 313.45
select numero, monto from cronograma(1000, 12, current_date, 30) where numero in (1, 12);
