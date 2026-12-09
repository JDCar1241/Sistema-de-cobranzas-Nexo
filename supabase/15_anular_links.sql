-- =====================================================================
-- 15 · ANULAR LINKS DE PAGO QUE YA NO CORRESPONDEN
-- Problema: si una cuota se pagaba en caja (o con un adelanto), su link de
-- Mercado Pago seguía "Esperando pago" y el cliente podía pagarlo otra vez.
-- Ahora:
--   * Cuando una cuota se paga o cambia de monto, sus links abiertos pasan
--     a 'anulado'. Un pago adelantado anula todos los links del préstamo.
--   * El backend cierra esos links en Mercado Pago (columna mp_cerrado).
--   * Si aun así llega un pago por un link anulado, o por un importe que no
--     coincide con la cuota, queda en 'revisar' para aplicarlo o devolverlo
--     a mano: nunca se aplica solo a otra cuota ni deja un pago parcial.
-- Requiere 06 y 08. Se puede ejecutar varias veces.
-- =====================================================================

-- ---------- 1. Estado 'anulado' ----------
do $$
declare v_nombre text;
begin
  select conname into v_nombre from pg_constraint
   where conrelid = 'enlaces_pago'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%estado%';
  if v_nombre is not null then
    execute format('alter table enlaces_pago drop constraint %I', v_nombre);
  end if;
end $$;
alter table enlaces_pago add constraint enlaces_pago_estado_check
  check (estado in ('pendiente', 'pagado', 'revisar', 'anulado'));

alter table enlaces_pago
  add column if not exists anulado_at timestamptz,
  add column if not exists nota       text,
  add column if not exists mp_cerrado boolean not null default false;

-- ---------- 2. Anular al pagar o cambiar una cuota ----------
create or replace function anular_enlaces_de_cuota() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update enlaces_pago
     set estado = 'anulado', anulado_at = now(),
         nota = case when new.saldo <= 0 then 'La cuota ya se pagó'
                     else 'El monto de la cuota cambió' end
   where cuota_id = new.id and estado = 'pendiente' and importe <> new.saldo;
  return null;
end $$;

drop trigger if exists cuotas_anulan_enlaces on cuotas;
create trigger cuotas_anulan_enlaces after update of monto, monto_pagado on cuotas
  for each row execute function anular_enlaces_de_cuota();

-- Un adelanto rehace el cronograma: todos los links abiertos del préstamo dejan de servir
create or replace function anular_enlaces_por_adelanto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update enlaces_pago
     set estado = 'anulado', anulado_at = now(),
         nota = 'El cronograma cambió por un pago adelantado'
   where prestamo_id = new.prestamo_id and estado = 'pendiente';
  return null;
end $$;

drop trigger if exists adelantos_anulan_enlaces on adelantos;
create trigger adelantos_anulan_enlaces after insert on adelantos
  for each row execute function anular_enlaces_por_adelanto();

-- Links que ya estaban desfasados (como el de una cuota pagada en caja)
update enlaces_pago e
   set estado = 'anulado', anulado_at = now(),
       nota = case when c.saldo <= 0 then 'La cuota ya se pagó' else 'El monto de la cuota cambió' end
  from cuotas c
 where c.id = e.cuota_id and e.estado = 'pendiente' and e.importe <> c.saldo;

-- ---------- 3. Pago confirmado por Mercado Pago ----------
-- Solo se aplica si el link sigue vigente y el importe es exactamente el
-- saldo de la cuota pendiente más antigua (la cuota se paga completa).
create or replace function registrar_pago_en_linea(
  p_enlace_id uuid, p_mp_payment_id text, p_importe numeric
) returns text            -- 'registrado' | 'ya_registrado' | 'revisar'
language plpgsql security definer set search_path = public as $$
declare
  v_e enlaces_pago%rowtype; v_p prestamos%rowtype; v_c cuotas%rowtype;
  v_saldo_prestamo numeric; v_pago_id uuid; v_nota text;
begin
  if p_mp_payment_id is null or p_importe is null or p_importe <= 0 then
    raise exception 'Datos de pago inválidos';
  end if;

  -- El bloqueo ordena los avisos simultáneos del mismo link
  select * into v_e from enlaces_pago where id = p_enlace_id for update;
  if not found then raise exception 'El link de pago no existe'; end if;

  -- El mismo aviso puede llegar varias veces: se aplica una sola
  if exists (select 1 from pagos_mercado_pago where mp_payment_id = p_mp_payment_id) then
    return 'ya_registrado';
  end if;

  select * into v_p from prestamos where id = v_e.prestamo_id for update;
  select * into v_c from cuotas
   where prestamo_id = v_p.id and saldo > 0
   order by numero limit 1 for update;

  if v_e.estado = 'anulado' then
    v_nota := format('Pago de S/ %s por un link anulado (%s). Revisar y devolver o aplicar a mano.',
                     p_importe, coalesce(v_e.nota, 'sin motivo'));
  elsif v_p.estado = 'cancelado' or v_c.id is null then
    v_nota := format('Pago de S/ %s cuando el préstamo ya no tenía saldo. Revisar y devolver.', p_importe);
  elsif v_c.id <> v_e.cuota_id or p_importe <> v_c.saldo then
    v_nota := format('Pago de S/ %s que no coincide con la cuota pendiente (N.º %s, S/ %s). Revisar y aplicar a mano.',
                     p_importe, v_c.numero, v_c.saldo);
  end if;

  if v_nota is not null then
    insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, nota)
    values (p_mp_payment_id, v_e.id, p_importe, 'revisar', v_nota);
    update enlaces_pago set estado = 'revisar', pagado_at = coalesce(pagado_at, now()) where id = v_e.id;
    return 'revisar';
  end if;

  v_saldo_prestamo := v_p.saldo_pendiente - p_importe;
  update cuotas set monto_pagado = monto_pagado + p_importe where id = v_c.id;

  insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, registrado_por)
  values (v_c.id, v_p.id, p_importe, hoy(), 'mercado_pago', 0, v_saldo_prestamo, v_e.creado_por)
  returning id into v_pago_id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0 then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, pago_id)
  values (p_mp_payment_id, v_e.id, p_importe, 'registrado', v_pago_id);

  -- el trigger de cuotas lo dejó 'anulado' al pagarse la cuota: este link es el que pagó
  update enlaces_pago
     set estado = 'pagado', anulado_at = null, nota = null, pagado_at = coalesce(pagado_at, now())
   where id = v_e.id;

  return 'registrado';
end $$;

revoke all on function registrar_pago_en_linea(uuid, text, numeric) from public, anon, authenticated;
grant execute on function registrar_pago_en_linea(uuid, text, numeric) to service_role;
revoke all on function anular_enlaces_de_cuota() from public, anon, authenticated;
revoke all on function anular_enlaces_por_adelanto() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- Verifica: links anulados
select estado, count(*) from enlaces_pago group by estado;
