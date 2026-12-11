-- =====================================================================
-- 20 · MORA DIARIA Y COBRANZA EXTRAJUDICIAL
-- Ejecutar DESPUÉS de 01..19. Se puede ejecutar más de una vez.
--
-- MORA (1 % diario, configurable en configuracion.mora_diaria_pct)
--  * Cada día que una cuota sigue impaga después de su vencimiento genera
--    mora = 1 % del MONTO DE LA CUOTA (no de lo que falta del préstamo).
--    Interés simple, sin tope. Ej.: cuota de S/ 150 con 10 días de atraso
--    → S/ 15 de mora.
--  * Si la cuota tiene un pago parcial, la mora se sigue calculando sobre
--    el monto de la cuota mientras no esté pagada por completo.
--  * La mora se cobra junto con la cuota: el importe que se recibe cubre
--    primero la mora y el resto va a la cuota. pagos.importe sigue siendo
--    lo aplicado a la cuota y pagos.mora lo cobrado por mora.
--  * Ninguna cuota vencida se completa sin pagar su mora (lo vigila un
--    trigger en pagos, para cualquier forma de pago).
--  * Un pago adelantado ya no cubre cuotas vencidas con mora: primero se
--    pagan desde "Pagar cuota".
--
-- EXTRAJUDICIAL
--  * Un préstamo con cuotas vencidas pasa a 'extrajudicial' cuando pasa
--    1 año desde su último pago (o desde el vencimiento de la cuota impaga
--    más antigua, si es más reciente; por ejemplo, si nunca pagó).
--  * Un préstamo extrajudicial ya no recibe pagos de ningún tipo (caja,
--    link de Mercado Pago ni adelantos).
-- =====================================================================

-- ---------- 1. Configuración y columnas ----------
insert into configuracion (clave, valor, descripcion)
values ('mora_diaria_pct', 1, 'Mora diaria sobre el monto de la cuota vencida (%)')
on conflict (clave) do nothing;

alter table pagos add column if not exists mora numeric(12,2) not null default 0;
alter table pagos drop constraint if exists pagos_mora_ok;
alter table pagos add constraint pagos_mora_ok check (mora >= 0);

-- Mora incluida en el importe de un link de pago (importe = saldo de la cuota + mora)
alter table enlaces_pago add column if not exists mora numeric(12,2) not null default 0;

-- ---------- 2. Cálculo de la mora ----------
-- Monto de la cuota sobre el que corre la mora (sin lo que recibió por un adelanto)
create or replace function mora_base(p_cuota_id uuid) returns numeric
language sql stable set search_path = public as $$
  select c.monto - coalesce((select sum(g.importe) from pagos g
                              where g.cuota_id = c.id and g.es_adelanto), 0)
    from cuotas c where c.id = p_cuota_id
$$;

-- Mora generada por la cuota hasta p_fecha (sin restar lo ya cobrado)
create or replace function mora_acumulada(p_cuota_id uuid, p_fecha date) returns numeric
language sql stable set search_path = public as $$
  select round(mora_base(c.id)
               * coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0) / 100
               * greatest(p_fecha - c.fecha_vencimiento, 0), 2)
    from cuotas c where c.id = p_cuota_id
$$;

-- Mora ya cobrada de la cuota
create or replace function mora_cobrada(p_cuota_id uuid) returns numeric
language sql stable set search_path = public as $$
  select coalesce(sum(mora), 0) from pagos where cuota_id = p_cuota_id
$$;

-- Mora que falta pagar al p_fecha (0 si la cuota ya está pagada)
create or replace function mora_pendiente(p_cuota_id uuid, p_fecha date) returns numeric
language sql stable set search_path = public as $$
  select case when c.saldo > 0
              then greatest(mora_acumulada(c.id, p_fecha) - mora_cobrada(c.id), 0)
              else 0 end
    from cuotas c where c.id = p_cuota_id
$$;

-- Para la pantalla de pagos y el backend: cuánto se debe cobrar de una cuota en una fecha.
-- Respeta RLS (solo responde por cuotas de la sede del usuario).
create or replace function mora_de_cuota(p_cuota_id uuid, p_fecha date default hoy()) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'saldo', c.saldo,
    'mora', mora_pendiente(c.id, p_fecha),
    'total', c.saldo + mora_pendiente(c.id, p_fecha),
    'dias_atraso', case when c.saldo > 0 then greatest(p_fecha - c.fecha_vencimiento, 0) else 0 end,
    'base', mora_base(c.id),
    'tasa_diaria_pct', coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0))
    from cuotas c where c.id = p_cuota_id
$$;

-- ---------- 3. Extrajudicial ----------
-- Fecha en que el préstamo pasa (o pasó) a extrajudicial: 1 año después del
-- último pago o del vencimiento de la cuota impaga más antigua (lo que sea más
-- reciente). Null si está cancelado o no tiene cuotas pendientes.
create or replace function fecha_extrajudicial(p_prestamo_id uuid) returns date
language sql stable set search_path = public as $$
  select (greatest(
            (select max(g.fecha_pago) from pagos g where g.prestamo_id = p.id),
            (select min(q.fecha_vencimiento) from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
          ) + interval '1 year')::date
    from prestamos p
   where p.id = p_prestamo_id and p.estado = 'activo'
     and exists (select 1 from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
$$;

create or replace function es_extrajudicial(p_prestamo_id uuid) returns boolean
language sql stable set search_path = public as $$
  select coalesce(fecha_extrajudicial(p_prestamo_id) <= hoy(), false)
$$;

-- ---------- 4. Reglas que valen para cualquier forma de pago ----------
-- Un préstamo extrajudicial no recibe pagos (caja, link, adelanto)
create or replace function cuotas_bloquear_extrajudicial() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.monto_pagado > old.monto_pagado and es_extrajudicial(new.prestamo_id) then
    raise exception 'El préstamo está en cobranza extrajudicial (1 año sin pagos): ya no se pueden registrar pagos';
  end if;
  return new;
end $$;

drop trigger if exists cuotas_extrajudicial on cuotas;
create trigger cuotas_extrajudicial before update of monto_pagado on cuotas
  for each row execute function cuotas_bloquear_extrajudicial();

-- Ninguna cuota vencida se completa sin cobrar su mora
create or replace function pagos_exigir_mora() returns trigger
language plpgsql set search_path = public as $$
declare v_falta numeric; v_num int;
begin
  if new.es_adelanto or new.saldo_cuota > 0 then return new; end if;
  v_falta := mora_acumulada(new.cuota_id, new.fecha_pago) - mora_cobrada(new.cuota_id) - new.mora;
  if v_falta > 0 then
    select numero into v_num from cuotas where id = new.cuota_id;
    raise exception 'La cuota N.º % tiene S/ % de mora: págala junto con la cuota desde "Pagar cuota"', v_num, v_falta;
  end if;
  return new;
end $$;

drop trigger if exists pagos_mora on pagos;
create trigger pagos_mora before insert on pagos
  for each row execute function pagos_exigir_mora();

-- ---------- 5. Registrar un pago en caja (el importe incluye la mora) ----------
create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago,
  p_referencia text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid; v_ultimo date;
  v_previos int; v_saldo_cuota numeric; v_saldo_prestamo numeric; v_pago_id uuid;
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
  if es_extrajudicial(v_p.id) then
    raise exception 'El préstamo está en cobranza extrajudicial (1 año sin pagos): ya no se pueden registrar pagos';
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
  v_mora_pagada := least(p_importe, v_mora);
  v_a_cuota := p_importe - v_mora_pagada;
  if v_a_cuota <= 0 then
    raise exception 'El importe solo cubre la mora (S/ %): debe cubrir la mora y al menos parte de la cuota', v_mora;
  end if;

  -- Hasta 2 pagos por cuota: si ya tiene uno, este debe completarla
  select count(*) into v_previos from pagos where cuota_id = v_c.id and not es_adelanto;
  if v_previos >= 2 then
    raise exception 'La cuota ya tiene 2 pagos (máximo por cuota)';
  end if;
  if v_previos = 1 and p_importe <> v_c.saldo + v_mora then
    raise exception 'Es el segundo pago de esta cuota: debe completarla con S/ % (máximo 2 pagos por cuota)', v_c.saldo + v_mora;
  end if;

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

-- ---------- 6. Pagar una cuota con 2 medios (entre los dos: cuota + mora) ----------
create or replace function registrar_pago_dividido(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb
) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[] := '{}'; v_saldo numeric; v_mora numeric; v_suma numeric; r jsonb;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) not between 1 and 2 then
    raise exception 'Indica uno o dos medios de pago';
  end if;
  select saldo into v_saldo from cuotas where id = p_cuota_id;
  v_mora := coalesce(mora_pendiente(p_cuota_id, p_fecha), 0);
  select sum((x->>'importe')::numeric) into v_suma from jsonb_array_elements(p_pagos) x;
  if jsonb_array_length(p_pagos) = 2 and v_suma <> v_saldo + v_mora then
    if v_mora > 0 then
      raise exception 'Con dos medios de pago, entre los dos deben completar la cuota y su mora (S/ %)', v_saldo + v_mora;
    end if;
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

-- ---------- 7. Links de pago: el importe incluye la mora ----------
create or replace function anular_enlaces_de_cuota() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update enlaces_pago
     set estado = 'anulado', anulado_at = now(),
         nota = case when new.saldo <= 0 then 'La cuota ya se pagó'
                     else 'El monto de la cuota cambió' end
   where cuota_id = new.id and estado = 'pendiente' and importe - mora <> new.saldo;
  return null;
end $$;

create or replace function registrar_pago_en_linea(
  p_enlace_id uuid, p_mp_payment_id text, p_importe numeric
) returns text            -- 'registrado' | 'ya_registrado' | 'revisar'
language plpgsql security definer set search_path = public as $$
declare
  v_e enlaces_pago%rowtype; v_p prestamos%rowtype; v_c cuotas%rowtype;
  v_saldo_prestamo numeric; v_pago_id uuid; v_nota text; v_mora_hoy numeric;
begin
  if p_mp_payment_id is null or p_importe is null or p_importe <= 0 then
    raise exception 'Datos de pago inválidos';
  end if;

  select * into v_e from enlaces_pago where id = p_enlace_id for update;
  if not found then raise exception 'El link de pago no existe'; end if;

  if exists (select 1 from pagos_mercado_pago where mp_payment_id = p_mp_payment_id) then
    return 'ya_registrado';
  end if;

  select * into v_p from prestamos where id = v_e.prestamo_id for update;
  select * into v_c from cuotas
   where prestamo_id = v_p.id and saldo > 0
   order by numero limit 1 for update;
  if v_c.id is not null then v_mora_hoy := mora_pendiente(v_c.id, hoy()); end if;

  if v_e.estado = 'anulado' then
    v_nota := format('Pago de S/ %s por un link anulado (%s). Revisar y devolver o aplicar a mano.',
                     p_importe, coalesce(v_e.nota, 'sin motivo'));
  elsif v_p.estado = 'cancelado' or v_c.id is null then
    v_nota := format('Pago de S/ %s cuando el préstamo ya no tenía saldo. Revisar y devolver.', p_importe);
  elsif es_extrajudicial(v_p.id) then
    v_nota := format('Pago de S/ %s de un préstamo en cobranza extrajudicial: no se aplica. Revisar y devolver.', p_importe);
  elsif v_c.id <> v_e.cuota_id or p_importe <> v_e.importe or v_e.importe - v_e.mora <> v_c.saldo then
    v_nota := format('Pago de S/ %s que no coincide con la cuota pendiente (N.º %s, S/ %s + S/ %s de mora). Revisar y aplicar a mano.',
                     p_importe, v_c.numero, v_c.saldo, v_mora_hoy);
  elsif v_mora_hoy > v_e.mora then
    v_nota := format('Pago de S/ %s con la mora del día del link (S/ %s); hoy la mora es S/ %s. Revisar y cobrar la diferencia a mano.',
                     p_importe, v_e.mora, v_mora_hoy);
  end if;

  if v_nota is not null then
    insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, nota)
    values (p_mp_payment_id, v_e.id, p_importe, 'revisar', v_nota);
    update enlaces_pago set estado = 'revisar', pagado_at = coalesce(pagado_at, now()) where id = v_e.id;
    return 'revisar';
  end if;

  v_saldo_prestamo := v_p.saldo_pendiente - v_c.saldo;
  update cuotas set monto_pagado = monto_pagado + v_c.saldo where id = v_c.id;

  insert into pagos (cuota_id, prestamo_id, importe, mora, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, registrado_por)
  values (v_c.id, v_p.id, v_c.saldo, v_e.mora, hoy(), 'mercado_pago', 0, v_saldo_prestamo, v_e.creado_por)
  returning id into v_pago_id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0 then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, pago_id)
  values (p_mp_payment_id, v_e.id, p_importe, 'registrado', v_pago_id);

  update enlaces_pago
     set estado = 'pagado', anulado_at = null, nota = null, pagado_at = coalesce(pagado_at, now())
   where id = v_e.id;

  return 'registrado';
end $$;

revoke all on function registrar_pago_en_linea(uuid, text, numeric) from public, anon, authenticated;
grant execute on function registrar_pago_en_linea(uuid, text, numeric) to service_role;
revoke all on function anular_enlaces_de_cuota() from public, anon, authenticated;

-- Links abiertos de préstamos que ya son extrajudiciales
update enlaces_pago e
   set estado = 'anulado', anulado_at = now(), nota = 'El préstamo pasó a cobranza extrajudicial'
 where e.estado = 'pendiente' and es_extrajudicial(e.prestamo_id);

-- ---------- 8. Pago adelantado: primero las cuotas vencidas con su mora ----------
create or replace function simular_adelanto(
  p_prestamo_id uuid, p_importe numeric, p_fecha date, p_modalidad text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_mora numeric;
begin
  perform exigir_rol('administrador', 'cobranzas', 'gerente');
  if not ve_sede(sede_de_prestamo(p_prestamo_id)) then
    raise exception 'El préstamo no pertenece a tu sede' using errcode = '42501';
  end if;
  if es_extrajudicial(p_prestamo_id) then
    raise exception 'El préstamo está en cobranza extrajudicial (1 año sin pagos): ya no se pueden registrar pagos';
  end if;
  select coalesce(sum(mora_pendiente(id, coalesce(p_fecha, hoy()))), 0) into v_mora
    from cuotas where prestamo_id = p_prestamo_id and saldo > 0;
  if v_mora > 0 then
    raise exception 'Hay cuotas vencidas con S/ % de mora: primero págalas desde "Pagar cuota"', v_mora;
  end if;
  return plan_adelanto(p_prestamo_id, p_importe, p_fecha, p_modalidad) - 'futuras';
end $$;

revoke all on function simular_adelanto(uuid, numeric, date, text) from public, anon;
grant execute on function simular_adelanto(uuid, numeric, date, text) to authenticated;

-- ---------- 9. Vistas ----------
-- Se recrean (en vez de "create or replace") porque cambian columnas.
drop view if exists v_cobranza, v_indicadores, v_indicadores_sede, v_cuotas;
drop view if exists v_prestamos;

create view v_prestamos with (security_invoker = true) as
select
  p.*,
  c.nombre_mostrar as cliente,
  case
    when p.estado = 'cancelado' then 'cancelado'
    when es_extrajudicial(p.id) then 'extrajudicial'
    when exists (select 1 from cuotas q
                  where q.prestamo_id = p.id and q.saldo > 0
                    and q.fecha_vencimiento < hoy()) then 'vencido'
    else 'vigente'
  end as estado_actual,
  (select count(*) from cuotas q
    where q.prestamo_id = p.id and q.saldo > 0
      and q.fecha_vencimiento < hoy())                       as cuotas_vencidas,
  (select coalesce(sum(q.saldo), 0) from cuotas q
    where q.prestamo_id = p.id and q.saldo > 0
      and q.fecha_vencimiento < hoy())                       as saldo_vencido,
  (select min(q.fecha_vencimiento) from cuotas q
    where q.prestamo_id = p.id and q.saldo > 0)              as primer_vencimiento_pendiente,
  c.sede,
  (select max(g.fecha_pago) from pagos g where g.prestamo_id = p.id) as ultimo_pago,
  (select coalesce(sum(mora_pendiente(q.id, hoy())), 0) from cuotas q
    where q.prestamo_id = p.id and q.saldo > 0
      and q.fecha_vencimiento < hoy())                       as mora_pendiente,
  -- solo para préstamos con atraso: cuándo pasa (o pasó) a extrajudicial
  case when exists (select 1 from cuotas q
                     where q.prestamo_id = p.id and q.saldo > 0
                       and q.fecha_vencimiento < hoy())
       then fecha_extrajudicial(p.id) end                    as fecha_extrajudicial
from prestamos p
join clientes c on c.id = p.cliente_id;

-- Cuotas con su atraso y mora a hoy
create view v_cuotas with (security_invoker = true) as
select
  q.*,
  case when q.saldo > 0 then greatest(hoy() - q.fecha_vencimiento, 0) else 0 end as dias_atraso,
  mora_pendiente(q.id, hoy()) as mora,
  mora_cobrada(q.id)          as mora_cobrada
from cuotas q;

-- Bandeja de cobranza: solo préstamos que aún se pueden cobrar (los
-- extrajudiciales salen de aquí)
create view v_cobranza with (security_invoker = true) as
select
  v.id as prestamo_id, v.codigo, v.cliente_id, v.cliente,
  c.telefono, c.correo, c.direccion,
  v.cuotas_vencidas, v.saldo_vencido, v.saldo_pendiente,
  v.primer_vencimiento_pendiente,
  (select max(n.fecha_contacto) from notificaciones n
    where n.cliente_id = v.cliente_id) as ultima_notificacion,
  v.sede,
  v.mora_pendiente,
  v.fecha_extrajudicial
from v_prestamos v
join clientes c on c.id = v.cliente_id
where v.estado_actual = 'vencido';

create view v_indicadores with (security_invoker = true) as
select
  count(*)                                                  as total_prestamos,
  coalesce(sum(monto_capital), 0)                           as monto_total_prestado,
  coalesce(sum(saldo_pendiente), 0)                         as saldo_total_pendiente,
  count(*) filter (where estado_actual = 'vigente')         as prestamos_vigentes,
  count(*) filter (where estado_actual = 'vencido')         as prestamos_vencidos,
  count(*) filter (where estado_actual = 'cancelado')       as prestamos_cancelados,
  count(*) filter (where estado_actual = 'extrajudicial')   as prestamos_extrajudiciales,
  coalesce(sum(saldo_pendiente) filter (where estado_actual = 'extrajudicial'), 0) as saldo_extrajudicial,
  coalesce(sum(mora_pendiente) filter (where estado_actual = 'vencido'), 0)        as mora_por_cobrar
from v_prestamos;

create view v_indicadores_sede with (security_invoker = true) as
select
  s.codigo as sede,
  s.nombre,
  count(v.id)                                                    as total_prestamos,
  coalesce(sum(v.monto_capital), 0)                              as monto_total_prestado,
  coalesce(sum(v.saldo_pendiente), 0)                            as saldo_total_pendiente,
  coalesce(sum(v.saldo_vencido), 0)                              as saldo_total_vencido,
  count(v.id) filter (where v.estado_actual = 'vigente')         as prestamos_vigentes,
  count(v.id) filter (where v.estado_actual = 'vencido')         as prestamos_vencidos,
  count(v.id) filter (where v.estado_actual = 'cancelado')       as prestamos_cancelados,
  count(v.id) filter (where v.estado_actual = 'extrajudicial')   as prestamos_extrajudiciales,
  coalesce(sum(v.mora_pendiente) filter (where v.estado_actual = 'vencido'), 0) as mora_por_cobrar
from sedes s
left join v_prestamos v on v.sede = s.codigo
group by s.codigo, s.nombre;

grant select on v_prestamos, v_cuotas, v_cobranza, v_indicadores, v_indicadores_sede to authenticated, service_role;
revoke all on v_prestamos, v_cuotas, v_cobranza, v_indicadores, v_indicadores_sede from anon;

-- ---------- 10. Permisos de las funciones nuevas ----------
revoke all on function mora_base(uuid) from public, anon;
revoke all on function mora_acumulada(uuid, date) from public, anon;
revoke all on function mora_cobrada(uuid) from public, anon;
revoke all on function mora_pendiente(uuid, date) from public, anon;
revoke all on function mora_de_cuota(uuid, date) from public, anon;
revoke all on function fecha_extrajudicial(uuid) from public, anon;
revoke all on function es_extrajudicial(uuid) from public, anon;
grant execute on function mora_base(uuid), mora_acumulada(uuid, date), mora_cobrada(uuid),
  mora_pendiente(uuid, date), mora_de_cuota(uuid, date), fecha_extrajudicial(uuid), es_extrajudicial(uuid)
  to authenticated, service_role;
revoke all on function cuotas_bloquear_extrajudicial() from public, anon, authenticated;
revoke all on function pagos_exigir_mora() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select valor from configuracion where clave = 'mora_diaria_pct';           -- 1
--   select estado_actual, count(*) from v_prestamos group by 1;                -- incluye 'extrajudicial'
--   select codigo, mora_pendiente, fecha_extrajudicial from v_prestamos
--    where estado_actual in ('vencido', 'extrajudicial');
-- =====================================================================
