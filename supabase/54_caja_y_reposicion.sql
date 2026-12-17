-- =====================================================================
-- 54 · CAJA POR SEDE Y REPOSICIÓN DE FONDOS
-- Ejecutar DESPUÉS de 01..53. Se puede ejecutar más de una vez.
--
-- Cada sede tiene una caja de efectivo:
--   + suben las cuotas cobradas en efectivo (en la sede de quien cobra)
--   + suben las reposiciones de fondos que la sede recibe
--   - bajan los préstamos entregados (en la sede de quien lo entrega;
--     si es el administrador, en la del cliente)
-- No se puede entregar un préstamo por más de lo que hay en caja.
--
-- Reposición de fondos (se ve en Solicitudes):
--   1. El asesor la pide (sugerido: lo que falta para el tope de caja).
--   2. El gerente (o el administrador) la aprueba con el monto que envía,
--      o la rechaza con un motivo.
--   3. El asesor registra cuánto recibió: recién ahí sube la caja.
--   Solo una solicitud en curso por sede.
--
-- Los datos de demostración (supabase/demo) no tocan la caja.
--
-- Al ejecutarlo por primera vez cada sede empieza con el tope de caja
-- (S/ 50 000). El administrador puede corregirlo con ajustar_caja().
-- =====================================================================

insert into configuracion (clave, valor, descripcion) values
  ('tope_caja', 50000, 'Efectivo con el que abre la caja de cada sede (S/): referencia para pedir reposición')
on conflict (clave) do nothing;

-- ---------- 1. Movimientos de caja ----------
create table if not exists caja_movimientos (
  id            uuid primary key default gen_random_uuid(),
  sede          text not null references sedes(codigo),
  tipo          text not null check (tipo in ('inicial', 'reposicion', 'prestamo', 'cobro', 'ajuste')),
  monto         numeric(12,2) not null,          -- + entra, - sale
  prestamo_id   uuid references prestamos(id) on delete cascade,
  pago_id       uuid references pagos(id) on delete cascade,
  solicitud_id  uuid,
  detalle       text,
  registrado_por uuid references perfiles(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  check (monto <> 0)
);
create index if not exists caja_mov_sede_idx on caja_movimientos (sede, created_at);
create unique index if not exists caja_mov_pago_uq on caja_movimientos (pago_id) where pago_id is not null;
create unique index if not exists caja_mov_prestamo_uq on caja_movimientos (prestamo_id) where prestamo_id is not null;

alter table caja_movimientos enable row level security;
drop policy if exists caja_mov_select on caja_movimientos;
create policy caja_mov_select on caja_movimientos for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'asesor') and ve_sede(sede));
-- Nadie escribe directo: solo los triggers y funciones de abajo
revoke insert, update, delete on caja_movimientos from authenticated, anon;

create or replace function saldo_caja(p_sede text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto), 0) from caja_movimientos where sede = p_sede
$$;
revoke all on function saldo_caja(text) from public, anon;
grant execute on function saldo_caja(text) to authenticated;

-- ---------- 2. El préstamo sale de la caja ----------
create or replace function caja_prestamo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text; v_saldo numeric;
begin
  if current_setting('nexo.demo', true) = 'on' then return new; end if;   -- datos de demostración
  -- sale de la caja de quien lo entrega (un asesor puede prestar a un cliente de otra sede: 34)
  v_sede := coalesce((select sede from perfiles where id = new.created_by), sede_de_cliente(new.cliente_id));
  if v_sede is null then return new; end if;
  -- un préstamo a la vez por sede, para que dos entregas no gasten el mismo dinero
  perform pg_advisory_xact_lock(hashtext('caja:' || v_sede));
  v_saldo := saldo_caja(v_sede);
  if new.monto_capital > v_saldo then
    raise exception 'No hay suficiente efectivo en caja: hay S/ % y el préstamo es de S/ %. Pide una reposición de fondos en Solicitudes.',
      to_char(v_saldo, 'FM999G999G990D00'), to_char(new.monto_capital, 'FM999G999G990D00')
      using errcode = 'P0001';
  end if;
  return new;
end $$;

create or replace function caja_prestamo_registrar() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if current_setting('nexo.demo', true) = 'on' then return new; end if;
  -- sale de la caja de quien lo entrega (un asesor puede prestar a un cliente de otra sede: 34)
  v_sede := coalesce((select sede from perfiles where id = new.created_by), sede_de_cliente(new.cliente_id));
  if v_sede is not null then
    insert into caja_movimientos (sede, tipo, monto, prestamo_id, detalle, registrado_por)
    values (v_sede, 'prestamo', -new.monto_capital, new.id, 'Préstamo ' || new.codigo, new.created_by);
  end if;
  return new;
end $$;

drop trigger if exists prestamos_caja_valida on prestamos;
create trigger prestamos_caja_valida before insert on prestamos
  for each row execute function caja_prestamo();
drop trigger if exists prestamos_caja_mov on prestamos;
create trigger prestamos_caja_mov after insert on prestamos
  for each row execute function caja_prestamo_registrar();

-- ---------- 3. El cobro en efectivo entra a la caja de quien cobra ----------
create or replace function caja_cobro() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if new.metodo::text <> 'efectivo' or current_setting('nexo.demo', true) = 'on' then return new; end if;
  v_sede := coalesce((select sede from perfiles where id = new.registrado_por),
                     sede_de_prestamo(new.prestamo_id));
  if v_sede is not null then
    insert into caja_movimientos (sede, tipo, monto, prestamo_id, pago_id, detalle, registrado_por)
    values (v_sede, 'cobro', new.importe, null, new.id, 'Cobro ' || new.codigo, new.registrado_por);
  end if;
  return new;
end $$;

drop trigger if exists pagos_caja_mov on pagos;
create trigger pagos_caja_mov after insert on pagos
  for each row execute function caja_cobro();

-- ---------- 4. Caja inicial de cada sede (solo la primera vez) ----------
insert into caja_movimientos (sede, tipo, monto, detalle, registrado_por)
select s.codigo, 'inicial', (select valor from configuracion where clave = 'tope_caja'), 'Caja inicial', null
  from sedes s
 where not exists (select 1 from caja_movimientos m where m.sede = s.codigo);

-- Corrección del administrador: deja la caja en el monto contado
create or replace function ajustar_caja(p_sede text, p_saldo numeric, p_motivo text) returns numeric
language plpgsql security definer set search_path = public as $$
declare v_dif numeric;
begin
  perform exigir_rol('administrador');
  if p_saldo is null or p_saldo < 0 then raise exception 'El monto contado no puede ser negativo'; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Indica el motivo del ajuste'; end if;
  perform pg_advisory_xact_lock(hashtext('caja:' || p_sede));
  v_dif := round(p_saldo, 2) - saldo_caja(p_sede);
  if v_dif <> 0 then
    insert into caja_movimientos (sede, tipo, monto, detalle) values (p_sede, 'ajuste', v_dif, trim(p_motivo));
  end if;
  return saldo_caja(p_sede);
end $$;
revoke all on function ajustar_caja(text, numeric, text) from public, anon;
grant execute on function ajustar_caja(text, numeric, text) to authenticated;

-- ---------- 5. Caja de cada sede ----------
create or replace view v_caja with (security_invoker = true) as
select s.codigo as sede, s.nombre,
       coalesce(sum(m.monto), 0)::numeric(12,2) as saldo,
       coalesce(sum(m.monto) filter (where m.tipo = 'cobro' and (m.created_at at time zone 'America/Lima')::date = hoy()), 0)::numeric(12,2) as cobrado_hoy,
       coalesce(-sum(m.monto) filter (where m.tipo = 'prestamo' and (m.created_at at time zone 'America/Lima')::date = hoy()), 0)::numeric(12,2) as prestado_hoy,
       (select valor from configuracion where clave = 'tope_caja')::numeric(12,2) as tope
  from sedes s
  join caja_movimientos m on m.sede = s.codigo
 group by s.codigo, s.nombre;
grant select on v_caja to authenticated;

-- ---------- 6. Solicitudes de reposición ----------
create sequence if not exists solicitudes_fondos_seq;
create table if not exists solicitudes_fondos (
  id             uuid primary key default gen_random_uuid(),
  codigo         text not null unique default ('SF-' || lpad(nextval('solicitudes_fondos_seq')::text, 4, '0')),
  sede           text not null references sedes(codigo),
  monto_pedido   numeric(12,2) not null check (monto_pedido > 0),
  caja_al_pedir  numeric(12,2) not null,
  comentario     text,
  estado         text not null default 'solicitada'
                   check (estado in ('solicitada', 'enviada', 'recibida', 'rechazada', 'cancelada')),
  pedido_por     uuid references perfiles(id) default auth.uid(),
  monto_enviado  numeric(12,2) check (monto_enviado > 0),
  enviado_por    uuid references perfiles(id),
  enviado_at     timestamptz,
  respuesta      text,
  monto_recibido numeric(12,2) check (monto_recibido > 0),
  recibido_por   uuid references perfiles(id),
  recibido_at    timestamptz,
  created_at     timestamptz not null default now()
);
-- una sola en curso por sede
create unique index if not exists solicitudes_fondos_en_curso
  on solicitudes_fondos (sede) where estado in ('solicitada', 'enviada');

alter table solicitudes_fondos enable row level security;
drop policy if exists sol_fondos_select on solicitudes_fondos;
create policy sol_fondos_select on solicitudes_fondos for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'asesor') and ve_sede(sede));
revoke insert, update, delete on solicitudes_fondos from authenticated, anon;

create or replace view v_solicitudes_fondos with (security_invoker = true) as
select f.*, s.nombre as sede_nombre,
       pp.nombre as solicitante, pe.nombre as gerente, pr.nombre as receptor
  from solicitudes_fondos f
  join sedes s on s.codigo = f.sede
  left join perfiles pp on pp.id = f.pedido_por
  left join perfiles pe on pe.id = f.enviado_por
  left join perfiles pr on pr.id = f.recibido_por;
grant select on v_solicitudes_fondos to authenticated;

-- 1. Pedir (asesor de la sede; el administrador indica la sede)
create or replace function pedir_reposicion(p_monto numeric, p_comentario text default null, p_sede text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_sede text; v_id uuid; v_curso text;
begin
  perform exigir_rol('administrador', 'asesor');
  v_sede := coalesce(sede_actual(), p_sede);
  if v_sede is null then raise exception 'Elige la sede que pide la reposición'; end if;
  if not ve_sede(v_sede) then raise exception 'No puedes pedir fondos para otra sede' using errcode = '42501'; end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto a pedir debe ser mayor que cero'; end if;
  select codigo into v_curso from solicitudes_fondos where sede = v_sede and estado in ('solicitada', 'enviada');
  if v_curso is not null then
    raise exception 'Ya tienes la solicitud % en curso. Podrás pedir otra cuando termine.', v_curso;
  end if;
  insert into solicitudes_fondos (sede, monto_pedido, caja_al_pedir, comentario)
  values (v_sede, round(p_monto, 2), saldo_caja(v_sede), nullif(trim(p_comentario), ''))
  returning id into v_id;
  return v_id;
end $$;

-- 2a. El gerente aprueba y envía
create or replace function enviar_reposicion(p_id uuid, p_monto numeric, p_respuesta text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v solicitudes_fondos;
begin
  perform exigir_rol('administrador', 'gerente');
  select * into v from solicitudes_fondos where id = p_id for update;
  if not found or not ve_sede(v.sede) then raise exception 'Solicitud no encontrada'; end if;
  if v.estado <> 'solicitada' then raise exception 'La solicitud % ya fue atendida', v.codigo; end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto a enviar debe ser mayor que cero'; end if;
  update solicitudes_fondos
     set estado = 'enviada', monto_enviado = round(p_monto, 2), enviado_por = auth.uid(), enviado_at = now(),
         respuesta = nullif(trim(p_respuesta), '')
   where id = p_id;
end $$;

-- 2b. El gerente rechaza
create or replace function rechazar_reposicion(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare v solicitudes_fondos;
begin
  perform exigir_rol('administrador', 'gerente');
  select * into v from solicitudes_fondos where id = p_id for update;
  if not found or not ve_sede(v.sede) then raise exception 'Solicitud no encontrada'; end if;
  if v.estado <> 'solicitada' then raise exception 'La solicitud % ya fue atendida', v.codigo; end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Indica el motivo del rechazo'; end if;
  update solicitudes_fondos
     set estado = 'rechazada', enviado_por = auth.uid(), enviado_at = now(), respuesta = trim(p_motivo)
   where id = p_id;
end $$;

-- El asesor cancela la suya mientras nadie la atendió
create or replace function cancelar_reposicion(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v solicitudes_fondos;
begin
  perform exigir_rol('administrador', 'asesor');
  select * into v from solicitudes_fondos where id = p_id for update;
  if not found or not ve_sede(v.sede) then raise exception 'Solicitud no encontrada'; end if;
  if v.estado <> 'solicitada' then raise exception 'La solicitud % ya fue atendida: no se puede cancelar', v.codigo; end if;
  update solicitudes_fondos set estado = 'cancelada' where id = p_id;
end $$;

-- 3. El asesor registra lo que recibió: sube la caja
create or replace function recibir_reposicion(p_id uuid, p_monto numeric)
returns numeric language plpgsql security definer set search_path = public as $$
declare v solicitudes_fondos;
begin
  perform exigir_rol('administrador', 'asesor');
  select * into v from solicitudes_fondos where id = p_id for update;
  if not found or not ve_sede(v.sede) then raise exception 'Solicitud no encontrada'; end if;
  if v.estado <> 'enviada' then raise exception 'La solicitud % no tiene un envío en camino', v.codigo; end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto recibido debe ser mayor que cero'; end if;
  if p_monto > v.monto_enviado then
    raise exception 'Recibiste más de lo enviado (S/ %): revisa el monto', v.monto_enviado;
  end if;
  update solicitudes_fondos
     set estado = 'recibida', monto_recibido = round(p_monto, 2), recibido_por = auth.uid(), recibido_at = now()
   where id = p_id;
  perform pg_advisory_xact_lock(hashtext('caja:' || v.sede));
  insert into caja_movimientos (sede, tipo, monto, solicitud_id, detalle)
  values (v.sede, 'reposicion', round(p_monto, 2), v.id, 'Reposición ' || v.codigo);
  return saldo_caja(v.sede);
end $$;

revoke all on function pedir_reposicion(numeric, text, text) from public, anon;
revoke all on function enviar_reposicion(uuid, numeric, text) from public, anon;
revoke all on function rechazar_reposicion(uuid, text) from public, anon;
revoke all on function cancelar_reposicion(uuid) from public, anon;
revoke all on function recibir_reposicion(uuid, numeric) from public, anon;
grant execute on function pedir_reposicion(numeric, text, text) to authenticated;
grant execute on function enviar_reposicion(uuid, numeric, text) to authenticated;
grant execute on function rechazar_reposicion(uuid, text) to authenticated;
grant execute on function cancelar_reposicion(uuid) to authenticated;
grant execute on function recibir_reposicion(uuid, numeric) to authenticated;

notify pgrst, 'reload schema';
