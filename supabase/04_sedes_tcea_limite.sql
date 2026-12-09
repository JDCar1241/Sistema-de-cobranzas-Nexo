-- =====================================================================
-- SEDES, TCEA, CUOTAS CADA 30 DÍAS Y LÍMITE DIARIO POR ASESOR
--
-- Ejecutar en Supabase > SQL Editor DESPUÉS de 01_esquema.sql
-- (sirve tanto para una base nueva como para una que ya tiene datos).
-- Se puede ejecutar más de una vez sin romper nada.
--
-- Qué cambia:
--   1. Sedes: cada cliente y cada usuario del personal pertenece a una sede.
--      Asesores, recepción y cobranzas solo ven su sede; gerente y
--      administrador ven todas.
--   2. Interés: cuota fija (sistema francés) con la TCEA de configuración,
--      convertida a tasa efectiva de 30 días: (1 + TCEA)^(30/360) − 1.
--   3. Vencimientos cada 30 días contando el día del préstamo:
--      cuota k vence en  fecha_otorgamiento + 30·k − 1  (1 dic → 30 dic).
--   4. Límite diario por asesor: si se supera, el asesor envía una solicitud
--      y el gerente la aprueba (el préstamo se crea solo) o la rechaza.
--
-- Los préstamos que ya existan conservan su cronograma original.
-- =====================================================================

-- ---------- 0. Rol recepcionista (faltaba en bases creadas antes) ----------
alter type rol_usuario add value if not exists 'recepcionista';
-- Nota: en este mismo script el valor nuevo solo se compara como texto
-- (rol_actual()::text), porque Postgres no deja usarlo como enum hasta confirmar.

-- ---------- 1. SEDES ----------
create table if not exists sedes (
  codigo text primary key,
  nombre text not null unique
);
insert into sedes (codigo, nombre) values
  ('chimbote', 'Chimbote'), ('trujillo', 'Trujillo'), ('chiclayo', 'Chiclayo'),
  ('tumbes', 'Tumbes'), ('piura', 'Piura')
on conflict (codigo) do nothing;

alter table perfiles add column if not exists sede text references sedes(codigo);
-- Gerente y administrador pueden no tener sede (ven todas); el resto la necesita.
-- NOT VALID: no falla con usuarios ya creados, pero se exige en altas y cambios.
alter table perfiles drop constraint if exists perfil_sede_ok;
alter table perfiles add constraint perfil_sede_ok
  check (rol::text in ('administrador', 'gerente') or sede is not null) not valid;

-- Sede del usuario autenticado
create or replace function sede_actual() returns text
language sql stable security definer set search_path = public as $$
  select sede from perfiles where id = auth.uid() and activo
$$;

create or replace function ve_todas_sedes() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(rol_actual()::text in ('administrador', 'gerente'), false)
$$;

-- ¿El usuario autenticado puede ver datos de esta sede?
create or replace function ve_sede(p_sede text) returns boolean
language sql stable security definer set search_path = public as $$
  select rol_actual() is not null
     and (ve_todas_sedes() or (p_sede is not null and p_sede = sede_actual()))
$$;

alter table clientes add column if not exists sede text references sedes(codigo);
alter table clientes alter column sede set default sede_actual();
create index if not exists clientes_sede_idx on clientes (sede);

create or replace function sede_de_cliente(p_cliente uuid) returns text
language sql stable security definer set search_path = public as $$
  select sede from clientes where id = p_cliente
$$;

create or replace function sede_de_prestamo(p_prestamo uuid) returns text
language sql stable security definer set search_path = public as $$
  select c.sede from prestamos p join clientes c on c.id = p.cliente_id where p.id = p_prestamo
$$;

-- Nombre de un usuario del personal (la tabla perfiles no es visible para todos los roles)
create or replace function nombre_usuario(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select nombre from perfiles where id = p_id and rol_actual() is not null
$$;

-- ---------- 2. CONFIGURACIÓN ----------
update configuracion
   set descripcion = 'TCEA: tasa de costo efectivo anual (%). Cuota fija cada 30 días.'
 where clave = 'tasa_interes_pct';
insert into configuracion (clave, valor, descripcion) values
  ('limite_diario_asesor', 10000,
   'Monto máximo (S/) que cada asesor puede prestar por día sin aprobación del gerente')
on conflict (clave) do nothing;

-- ---------- 3. CRONOGRAMA (única fuente del cálculo) ----------
-- Lo usa crear_prestamo() para guardar y la pantalla para la vista previa,
-- así lo que se muestra es exactamente lo que se guarda.
create or replace function cronograma(p_monto numeric, p_plazo int, p_fecha date, p_tcea numeric)
returns table (numero int, fecha_vencimiento date, monto numeric)
language plpgsql immutable as $$
declare
  v_i numeric; v_f numeric; v_r numeric; v_cuota numeric; v_total numeric; k int;
begin
  v_i := power(1 + p_tcea / 100, 30.0 / 360) - 1;          -- tasa efectiva de 30 días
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

create or replace function validar_condiciones(p_monto numeric, p_plazo int) returns void
language plpgsql immutable as $$
begin
  if p_monto is null or p_monto <= 0 then
    raise exception 'El monto debe ser mayor que cero';
  end if;
  if p_monto <> round(p_monto, 2) then
    raise exception 'El monto admite hasta 2 decimales';
  end if;
  if p_plazo is null or p_plazo < 1 or p_plazo > 60 then
    raise exception 'El número de cuotas debe estar entre 1 y 60';
  end if;
end $$;

-- Vista previa para la pantalla "Registrar préstamo"
create or replace function simular_prestamo(p_monto numeric, p_plazo int, p_fecha date)
returns table (numero int, fecha_vencimiento date, monto numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_tcea numeric;
begin
  if rol_actual() is null then
    raise exception 'No autorizado para esta operación' using errcode = '42501';
  end if;
  perform validar_condiciones(p_monto, p_plazo);
  select valor into v_tcea from configuracion where clave = 'tasa_interes_pct';
  return query select * from cronograma(p_monto, p_plazo, coalesce(p_fecha, hoy()), v_tcea);
end $$;

-- ---------- 4. CREAR PRÉSTAMO ----------
-- Interna: valida tope del cliente, guarda el préstamo y su cronograma.
-- No se expone a los usuarios (ver permisos al final).
create or replace function insertar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int, p_creador uuid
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

  select coalesce(sum(monto_capital), 0) into v_activo
    from prestamos where cliente_id = p_cliente_id and estado = 'activo';
  if v_activo + p_monto > v_tope then
    raise exception 'Supera el tope de S/ % por cliente. Capital activo: S/ %. Disponible: S/ %',
      v_tope, v_activo, v_tope - v_activo;
  end if;

  select sum(c.monto) into v_total from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  insert into prestamos (cliente_id, monto_capital, tasa_interes_pct, monto_interes,
                         total_a_pagar, plazo_meses, fecha_otorgamiento, saldo_pendiente, created_by)
  values (p_cliente_id, p_monto, v_tasa, v_total - p_monto, v_total, p_plazo, p_fecha, v_total, p_creador)
  returning id into v_id;

  insert into cuotas (prestamo_id, numero, fecha_vencimiento, monto)
  select v_id, c.numero, c.fecha_vencimiento, c.monto
    from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  return v_id;
end $$;

-- Capital que un usuario otorgó hoy (hora de Lima)
create or replace function monto_otorgado_hoy(p_usuario uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto_capital), 0) from prestamos
   where created_by = p_usuario
     and (created_at at time zone 'America/Lima')::date = hoy()
$$;

-- Cupo del día para la pantalla (aplica = false si el rol no tiene límite)
create or replace function consultar_cupo_diario()
returns table (aplica boolean, limite numeric, otorgado_hoy numeric, disponible_hoy numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_limite numeric; v_hoy numeric;
begin
  if rol_actual() is null then
    raise exception 'No autorizado para esta operación' using errcode = '42501';
  end if;
  if rol_actual()::text not in ('asesor', 'recepcionista') then
    return query select false, null::numeric, null::numeric, null::numeric;
    return;
  end if;
  select valor into v_limite from configuracion where clave = 'limite_diario_asesor';
  v_hoy := monto_otorgado_hoy(auth.uid());
  return query select true, v_limite, v_hoy, greatest(v_limite - v_hoy, 0);
end $$;

-- HU03: crea el préstamo y su cronograma (misma firma que antes)
create or replace function crear_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_limite numeric; v_hoy numeric;
begin
  perform exigir_rol('administrador', 'asesor', 'recepcionista');

  if not ve_sede(sede_de_cliente(p_cliente_id)) then
    raise exception 'El cliente no pertenece a tu sede' using errcode = '42501';
  end if;

  if rol_actual()::text in ('asesor', 'recepcionista') then
    -- un préstamo a la vez por asesor, para que dos envíos simultáneos no superen el límite
    perform pg_advisory_xact_lock(hashtext('limite_diario:' || auth.uid()::text));
    select valor into v_limite from configuracion where clave = 'limite_diario_asesor';
    v_hoy := monto_otorgado_hoy(auth.uid());
    if v_limite is not null and v_hoy + p_monto > v_limite then
      raise exception 'Supera tu límite diario de S/ %. Ya otorgaste hoy S/ %. Puedes enviar una solicitud de aprobación al gerente.',
        v_limite, v_hoy
        using hint = 'LIMITE_DIARIO';
    end if;
  end if;

  return insertar_prestamo(p_cliente_id, p_monto, p_fecha, p_plazo, auth.uid());
end $$;

-- ---------- 5. SOLICITUDES AL GERENTE ----------
do $$ begin
  create type estado_solicitud as enum ('pendiente', 'aprobada', 'rechazada');
exception when duplicate_object then null;
end $$;

create table if not exists solicitudes_prestamo (
  id             uuid primary key default gen_random_uuid(),
  cliente_id     uuid not null references clientes(id),
  monto          numeric(12,2) not null check (monto > 0),
  plazo          int not null check (plazo between 1 and 60),
  motivo         text,
  estado         estado_solicitud not null default 'pendiente',
  solicitado_por uuid not null references perfiles(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  revisado_por   uuid references perfiles(id),
  revisado_at    timestamptz,
  respuesta      text,
  prestamo_id    uuid references prestamos(id)
);
create index if not exists solicitudes_estado_idx on solicitudes_prestamo (estado, created_at);

-- El asesor pide autorizar un préstamo que supera su límite del día
create or replace function solicitar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_plazo int, p_motivo text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_tope numeric; v_activo numeric; v_id uuid;
begin
  perform exigir_rol('asesor', 'recepcionista');
  perform validar_condiciones(p_monto, p_plazo);

  if sede_de_cliente(p_cliente_id) is null or not ve_sede(sede_de_cliente(p_cliente_id)) then
    raise exception 'El cliente no pertenece a tu sede' using errcode = '42501';
  end if;

  -- se avisa ya si el cliente no tiene cupo, para no mandar una solicitud imposible
  select valor into v_tope from configuracion where clave = 'tope_capital_cliente';
  select coalesce(sum(monto_capital), 0) into v_activo
    from prestamos where cliente_id = p_cliente_id and estado = 'activo';
  if v_activo + p_monto > v_tope then
    raise exception 'Supera el tope de S/ % por cliente. Disponible: S/ %', v_tope, v_tope - v_activo;
  end if;

  insert into solicitudes_prestamo (cliente_id, monto, plazo, motivo, solicitado_por)
  values (p_cliente_id, p_monto, p_plazo, nullif(trim(p_motivo), ''), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- El gerente (o administrador) aprueba o rechaza.
-- Al aprobar, el préstamo se crea con fecha de hoy y a nombre del asesor que lo pidió.
create or replace function resolver_solicitud(
  p_id uuid, p_aprobar boolean, p_respuesta text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_s solicitudes_prestamo%rowtype; v_prestamo uuid;
begin
  perform exigir_rol('gerente', 'administrador');
  if p_aprobar is null then raise exception 'Indica si apruebas o rechazas la solicitud'; end if;

  select * into v_s from solicitudes_prestamo where id = p_id for update;
  if not found then raise exception 'La solicitud no existe'; end if;
  if v_s.estado <> 'pendiente' then raise exception 'La solicitud ya fue resuelta'; end if;

  if p_aprobar then
    v_prestamo := insertar_prestamo(v_s.cliente_id, v_s.monto, hoy(), v_s.plazo, v_s.solicitado_por);
  end if;

  update solicitudes_prestamo
     set estado       = case when p_aprobar then 'aprobada' else 'rechazada' end::estado_solicitud,
         revisado_por = auth.uid(),
         revisado_at  = now(),
         respuesta    = nullif(trim(p_respuesta), ''),
         prestamo_id  = v_prestamo
   where id = p_id;

  return v_prestamo;
end $$;

-- =====================================================================
-- VISTAS (las columnas nuevas van al final para poder reemplazarlas)
-- =====================================================================
create or replace view v_prestamos with (security_invoker = true) as
select
  p.*,
  c.nombre_mostrar as cliente,
  case
    when p.estado = 'cancelado' then 'cancelado'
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
  c.sede
from prestamos p
join clientes c on c.id = p.cliente_id;

create or replace view v_cobranza with (security_invoker = true) as
select
  v.id as prestamo_id, v.codigo, v.cliente_id, v.cliente,
  c.telefono, c.correo, c.direccion,
  v.cuotas_vencidas, v.saldo_vencido, v.saldo_pendiente,
  v.primer_vencimiento_pendiente,
  (select max(n.fecha_contacto) from notificaciones n
    where n.cliente_id = v.cliente_id) as ultima_notificacion,
  v.sede
from v_prestamos v
join clientes c on c.id = v.cliente_id
where v.estado_actual = 'vencido';

-- Indicadores por sede (respeta lo que cada usuario puede ver)
create or replace view v_indicadores_sede with (security_invoker = true) as
select
  s.codigo as sede,
  s.nombre,
  count(v.id)                                              as total_prestamos,
  coalesce(sum(v.monto_capital), 0)                        as monto_total_prestado,
  coalesce(sum(v.saldo_pendiente), 0)                      as saldo_total_pendiente,
  coalesce(sum(v.saldo_vencido), 0)                        as saldo_total_vencido,
  count(v.id) filter (where v.estado_actual = 'vigente')   as prestamos_vigentes,
  count(v.id) filter (where v.estado_actual = 'vencido')   as prestamos_vencidos,
  count(v.id) filter (where v.estado_actual = 'cancelado') as prestamos_cancelados
from sedes s
left join v_prestamos v on v.sede = s.codigo
group by s.codigo, s.nombre;

create or replace view v_solicitudes with (security_invoker = true) as
select
  s.*,
  c.nombre_mostrar as cliente, c.tipo as tipo_cliente, c.dni, c.ruc, c.sede,
  nombre_usuario(s.solicitado_por) as solicitante,
  nombre_usuario(s.revisado_por)   as revisor,
  p.codigo as prestamo_codigo
from solicitudes_prestamo s
join clientes c on c.id = s.cliente_id
left join prestamos p on p.id = s.prestamo_id;

-- =====================================================================
-- SEGURIDAD: cada uno ve solo su sede (gerente y administrador, todas)
-- =====================================================================
alter table sedes                enable row level security;
alter table solicitudes_prestamo enable row level security;

drop policy if exists sedes_select on sedes;
create policy sedes_select on sedes for select to authenticated
  using (rol_actual() is not null);

drop policy if exists sol_select on solicitudes_prestamo;
create policy sol_select on solicitudes_prestamo for select to authenticated
  using (solicitado_por = auth.uid() or rol_actual()::text in ('gerente', 'administrador'));

drop policy if exists cli_select on clientes;
create policy cli_select on clientes for select to authenticated
  using (ve_sede(sede));
drop policy if exists cli_insert on clientes;
create policy cli_insert on clientes for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'asesor', 'recepcionista')
              and sede is not null and ve_sede(sede));
drop policy if exists cli_update on clientes;
create policy cli_update on clientes for update to authenticated
  using (rol_actual()::text in ('administrador', 'asesor', 'recepcionista') and ve_sede(sede))
  with check (rol_actual()::text in ('administrador', 'asesor', 'recepcionista')
              and sede is not null and ve_sede(sede));

drop policy if exists repr_insert on representantes;
create policy repr_insert on representantes for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'asesor', 'recepcionista'));
drop policy if exists repr_update on representantes;
create policy repr_update on representantes for update to authenticated
  using (rol_actual()::text in ('administrador', 'asesor', 'recepcionista'))
  with check (rol_actual()::text in ('administrador', 'asesor', 'recepcionista'));

drop policy if exists pre_select on prestamos;
create policy pre_select on prestamos for select to authenticated
  using (ve_sede(sede_de_cliente(cliente_id)));
drop policy if exists cuo_select on cuotas;
create policy cuo_select on cuotas for select to authenticated
  using (ve_sede(sede_de_prestamo(prestamo_id)));
drop policy if exists pag_select on pagos;
create policy pag_select on pagos for select to authenticated
  using (ve_sede(sede_de_prestamo(prestamo_id)));

drop policy if exists not_select on notificaciones;
create policy not_select on notificaciones for select to authenticated
  using (ve_sede(sede_de_cliente(cliente_id)));
drop policy if exists not_insert on notificaciones;
create policy not_insert on notificaciones for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'cobranzas')
              and ve_sede(sede_de_cliente(cliente_id)));

-- Los pagos también respetan la sede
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

  if p_importe > v_c.saldo then
    raise exception 'El importe supera el saldo de la cuota (S/ %)', v_c.saldo;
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

-- =====================================================================
-- PERMISOS DE LAS FUNCIONES
-- (Supabase da acceso a todo lo nuevo por defecto: se restringe aquí)
-- =====================================================================
revoke all on function insertar_prestamo(uuid, numeric, date, int, uuid)
  from public, anon, authenticated;
revoke all on function monto_otorgado_hoy(uuid) from public, anon, authenticated;

revoke all on function crear_prestamo(uuid, numeric, date, int)           from public, anon;
revoke all on function registrar_pago(uuid, numeric, date, metodo_pago)   from public, anon;
revoke all on function simular_prestamo(numeric, int, date)               from public, anon;
revoke all on function consultar_cupo_diario()                            from public, anon;
revoke all on function solicitar_prestamo(uuid, numeric, int, text)       from public, anon;
revoke all on function resolver_solicitud(uuid, boolean, text)            from public, anon;
revoke all on function nombre_usuario(uuid)                               from public, anon;
revoke all on function sede_de_cliente(uuid)                              from public, anon;
revoke all on function sede_de_prestamo(uuid)                             from public, anon;

grant execute on function crear_prestamo(uuid, numeric, date, int)         to authenticated;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago) to authenticated;
grant execute on function simular_prestamo(numeric, int, date)             to authenticated;
grant execute on function consultar_cupo_diario()                          to authenticated;
grant execute on function solicitar_prestamo(uuid, numeric, int, text)     to authenticated;
grant execute on function resolver_solicitud(uuid, boolean, text)          to authenticated;
grant execute on function nombre_usuario(uuid)                             to authenticated;
grant execute on function sede_de_cliente(uuid)                            to authenticated;
grant execute on function sede_de_prestamo(uuid)                           to authenticated;

-- =====================================================================
-- DESPUÉS DE EJECUTAR (solo si la base ya tenía datos):
--   * Asigna sede a cada asesor, recepcionista y encargado de cobranzas
--     (pantalla Usuarios). Sin sede no ven clientes ni préstamos.
--   * Asigna sede a los clientes existentes; sin sede solo los ven el
--     gerente y el administrador. Por ejemplo, todos a Chimbote:
--       update clientes set sede = 'chimbote' where sede is null;
-- =====================================================================
