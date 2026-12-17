-- =====================================================================
-- 49 · TASA DE 30 % ANUAL (TCEA) PARA LOS PRÉSTAMOS NUEVOS
-- Ejecutar DESPUÉS de 01..48. Se puede ejecutar más de una vez.
--
-- Decisión del equipo: la tasa pasa de 30 % efectiva MENSUAL (13) a una
-- TCEA de 30 % ANUAL (año de 360 días = 12 periodos de 30 días, sin
-- comisiones). La tasa efectiva de cada 30 días es su equivalente:
--   (1 + 30 %)^(1/12) − 1 = 2,2104 % mensual.
-- Solo para los préstamos NUEVOS: los ya otorgados conservan su tasa y sus
-- cuotas (su contrato ya está firmado).
--
--  1. configuracion 'tasa_interes_pct': la tasa mensual EXACTA (con todos sus
--     decimales); 'tcea_pct' = 30 para mostrarla.
--  2. insertar_prestamo(): guarda en el contrato la tasa exacta con la que se
--     armó el cronograma (la columna tasa_interes_pct solo tiene 2 decimales:
--     2,21 %, que daría una TCEA de 29,98 %).
--  3. desglosar_cuotas(): reparte interés y capital con esa tasa exacta.
-- =====================================================================

-- ---------- 1. Tasa de los préstamos nuevos ----------
insert into configuracion (clave, valor, descripcion)
values ('tcea_pct', 30, 'TCEA (%) de los préstamos nuevos: año de 360 días, sin comisiones')
on conflict (clave) do update set valor = 30;

update configuracion
   set valor = (power(1.30::numeric, 1.0 / 12) - 1) * 100,
       descripcion = 'Tasa efectiva mensual (%) de los préstamos nuevos: equivalente a una TCEA de 30 % (49)'
 where clave = 'tasa_interes_pct';

-- ---------- 2. Préstamo nuevo: guarda la tasa exacta en el contrato (igual que en 16) ----------
create or replace function insertar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int, p_creador uuid,
  p_validar_tope boolean
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tasa numeric; v_tope numeric; v_activo numeric; v_total numeric; v_id uuid;
begin
  perform validar_condiciones(p_monto, p_plazo);
  if p_fecha is null then
    raise exception 'La fecha de otorgamiento es obligatoria';
  end if;

  select valor into v_tasa from configuracion where clave = 'tasa_interes_pct';
  select valor into v_tope from configuracion where clave = 'tope_capital_cliente';

  -- bloquea al cliente para evitar dos préstamos simultáneos que superen el tope
  perform 1 from clientes where id = p_cliente_id for update;
  if not found then raise exception 'El cliente no existe'; end if;

  if p_validar_tope then
    select coalesce(sum(monto_capital), 0) into v_activo
      from prestamos where cliente_id = p_cliente_id and estado = 'activo';
    if v_activo + p_monto > v_tope then
      raise exception 'Supera el tope de S/ % por cliente. Capital activo: S/ %. Disponible: S/ %. Puedes enviar una solicitud de aprobación al gerente.',
        v_tope, v_activo, greatest(v_tope - v_activo, 0)
        using hint = 'TOPE_CLIENTE';
    end if;
  end if;

  select sum(c.monto) into v_total from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  insert into prestamos (cliente_id, monto_capital, tasa_interes_pct, monto_interes,
                         total_a_pagar, plazo_meses, fecha_otorgamiento, saldo_pendiente, created_by,
                         contrato)
  select p_cliente_id, p_monto, v_tasa, v_total - p_monto, v_total, p_plazo, p_fecha, v_total, p_creador,
         jsonb_build_object(
           'tasa_mensual',  v_tasa,                     -- tasa exacta con la que se armó el cronograma (49)
           'plazo_meses',   p_plazo,
           'monto_interes', v_total - p_monto,
           'total_a_pagar', v_total,
           'cuotas', jsonb_agg(jsonb_build_object(
                       'numero', c.numero,
                       'fecha_vencimiento', c.fecha_vencimiento,
                       'monto', c.monto) order by c.numero))
    from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c
  returning id into v_id;

  insert into cuotas (prestamo_id, numero, fecha_vencimiento, monto)
  select v_id, c.numero, c.fecha_vencimiento, c.monto
    from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  return v_id;
end $$;

revoke all on function insertar_prestamo(uuid, numeric, date, int, uuid, boolean) from public, anon, authenticated;

-- ---------- 3. Interés y capital de cada cuota con la tasa exacta (igual que en 31) ----------
create or replace function desglosar_cuotas(p_prestamo_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_p prestamos%rowtype; v_saldo numeric; v_i numeric; v_ultima int; v_int numeric; c record;
begin
  select * into v_p from prestamos where id = p_prestamo_id;
  if not found then return; end if;
  v_saldo := v_p.monto_capital;
  -- la tasa exacta del contrato (49); los préstamos anteriores, la de la columna
  v_i := coalesce((v_p.contrato ->> 'tasa_mensual')::numeric, v_p.tasa_interes_pct) / 100;
  select max(numero) into v_ultima from cuotas where prestamo_id = p_prestamo_id;
  for c in select id, numero, monto from cuotas where prestamo_id = p_prestamo_id order by numero loop
    if c.numero = v_ultima then
      v_int := c.monto - least(c.monto, greatest(v_saldo, 0));
    else
      v_int := least(c.monto, greatest(round(v_saldo * v_i, 2), 0));
    end if;
    update cuotas set interes = v_int, capital = c.monto - v_int where id = c.id;
    v_saldo := v_saldo - (c.monto - v_int);
  end loop;
end $$;

revoke all on function desglosar_cuotas(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select clave, valor from configuracion where clave in ('tasa_interes_pct', 'tcea_pct');
--   -- tasa_interes_pct ≈ 2.2104, tcea_pct = 30
--   select monto from simular_prestamo(1000, 12, hoy()) where numero = 1;   -- 95.79
-- =====================================================================
