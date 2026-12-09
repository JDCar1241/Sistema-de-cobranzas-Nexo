-- =====================================================================
-- 16 · COHERENCIA
--   1. El contrato guarda las condiciones firmadas (un adelanto cambia el
--      cronograma, pero no lo que se firmó).
--   2. Un pago no puede tener fecha anterior al préstamo ni al último pago.
--   3. El teléfono del cliente es obligatorio (7 a 15 dígitos).
--   4. Se retira el cargo Recepcionista.
--   5. Monto mínimo del préstamo: S/ 500 (configurable).
-- Requiere 01–15. Se puede ejecutar varias veces.
-- =====================================================================

-- ---------- 1. Condiciones firmadas ----------
alter table prestamos add column if not exists contrato jsonb;

-- Préstamos ya creados sin adelantos: su cronograma actual es el firmado.
-- Con adelantos no se puede reconstruir con certeza: quedan en null y la
-- pantalla del contrato lo indica.
update prestamos p
   set contrato = jsonb_build_object(
         'plazo_meses',   p.plazo_meses,
         'monto_interes', p.monto_interes,
         'total_a_pagar', p.total_a_pagar,
         'cuotas', (select jsonb_agg(jsonb_build_object(
                             'numero', c.numero,
                             'fecha_vencimiento', c.fecha_vencimiento,
                             'monto', c.monto) order by c.numero)
                      from cuotas c where c.prestamo_id = p.id))
 where p.contrato is null
   and not exists (select 1 from adelantos a where a.prestamo_id = p.id);

-- Una vez guardado, no cambia
create or replace function proteger_contrato() returns trigger
language plpgsql as $$
begin
  if old.contrato is not null then
    new.contrato := old.contrato;
  end if;
  return new;
end $$;

drop trigger if exists prestamos_proteger_contrato on prestamos;
create trigger prestamos_proteger_contrato
  before update of contrato on prestamos
  for each row execute function proteger_contrato();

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

-- ---------- 2. Fecha del pago ----------
create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid; v_ultimo date;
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

revoke all on function registrar_pago(uuid, numeric, date, metodo_pago) from public, anon;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago) to authenticated;

-- ---------- 3. Teléfono obligatorio ----------
-- NOT VALID: no revisa los clientes antiguos, sí todo alta o edición nueva.
alter table clientes drop constraint if exists clientes_telefono_obligatorio;
alter table clientes add constraint clientes_telefono_obligatorio
  check (length(regexp_replace(coalesce(telefono, ''), '\D', '', 'g')) between 7 and 15) not valid;

-- ---------- 4. Sin cargo Recepcionista ----------
-- El valor sigue en el tipo (Postgres no permite quitarlo), pero ningún
-- usuario puede tenerlo.
alter table perfiles drop constraint if exists perfiles_sin_recepcionista;
alter table perfiles add constraint perfiles_sin_recepcionista
  check (rol::text <> 'recepcionista');
delete from configuracion where clave = 'limite_diario_recepcionista';

-- ---------- 5. Monto mínimo ----------
insert into configuracion (clave, valor, descripcion) values
  ('monto_minimo', 500, 'Monto mínimo (S/) de un préstamo')
on conflict (clave) do update set valor = excluded.valor;

create or replace function validar_condiciones(p_monto numeric, p_plazo int) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_min numeric;
begin
  select valor into v_min from configuracion where clave = 'monto_minimo';
  v_min := coalesce(v_min, 0);
  if p_monto is null or p_monto <= 0 then
    raise exception 'El monto debe ser mayor que cero';
  end if;
  if p_monto < v_min then
    raise exception 'El monto mínimo es S/ %', v_min;
  end if;
  if p_monto <> round(p_monto, 2) then
    raise exception 'El monto admite hasta 2 decimales';
  end if;
  if p_plazo is null or p_plazo < 1 or p_plazo > 60 then
    raise exception 'El número de cuotas debe estar entre 1 y 60';
  end if;
end $$;
