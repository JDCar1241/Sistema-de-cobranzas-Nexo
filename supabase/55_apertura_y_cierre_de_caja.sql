-- =====================================================================
-- 55 · APERTURA Y CIERRE DE CAJA
-- Ejecutar DESPUÉS de 54. Se puede ejecutar más de una vez.
--
--  1. El asesor abre la caja de su sede al empezar el día. Con la caja
--     cerrada no se entregan préstamos ni se cobran cuotas en efectivo
--     (Yape, transferencia y links de pago siguen funcionando).
--  2. Al cerrar, cuenta el efectivo. Si no coincide con el sistema, la
--     diferencia queda registrada (con observación) y la caja pasa a ser
--     lo contado.
--  3. Al cerrar, la reposición que el gerente no atendió queda como
--     "No atendida" y el sistema pide sola una nueva por lo que falta para
--     abrir mañana con el tope de caja (si no hay un envío en camino).
--
-- Al ejecutarlo, todas las cajas quedan CERRADAS: cada asesor debe abrir
-- la suya antes de prestar o cobrar en efectivo.
-- =====================================================================

-- ---------- 1. Aperturas y cierres ----------
create table if not exists caja_sesiones (
  id              uuid primary key default gen_random_uuid(),
  sede            text not null references sedes(codigo),
  fecha           date not null default hoy(),
  abierta_at      timestamptz not null default now(),
  abierta_por     uuid references perfiles(id) default auth.uid(),
  saldo_apertura  numeric(12,2) not null,
  cerrada_at      timestamptz,
  cerrada_por     uuid references perfiles(id),
  saldo_sistema   numeric(12,2),          -- lo que decía el sistema al cerrar
  efectivo_contado numeric(12,2),         -- lo que contó el asesor
  diferencia      numeric(12,2),          -- contado - sistema (negativo = faltante)
  observacion     text,
  reposicion_id   uuid references solicitudes_fondos(id)   -- la que se pidió al cerrar
);
-- una sola caja abierta por sede
create unique index if not exists caja_sesiones_abierta on caja_sesiones (sede) where cerrada_at is null;
create index if not exists caja_sesiones_sede_idx on caja_sesiones (sede, abierta_at desc);

alter table caja_sesiones enable row level security;
drop policy if exists caja_ses_select on caja_sesiones;
create policy caja_ses_select on caja_sesiones for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'asesor') and ve_sede(sede));
revoke insert, update, delete on caja_sesiones from authenticated, anon;

-- Reposición que nadie atendió antes del cierre
alter table solicitudes_fondos drop constraint if exists solicitudes_fondos_estado_check;
alter table solicitudes_fondos add constraint solicitudes_fondos_estado_check
  check (estado in ('solicitada', 'enviada', 'recibida', 'rechazada', 'cancelada', 'no_atendida'));
alter table solicitudes_fondos add column if not exists automatica boolean not null default false;

create or replace function caja_abierta(p_sede text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from caja_sesiones where sede = p_sede and cerrada_at is null)
$$;
revoke all on function caja_abierta(text) from public, anon;
grant execute on function caja_abierta(text) to authenticated;

-- ---------- 2. Sin caja abierta no hay préstamo ni cobro en efectivo ----------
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
  if not caja_abierta(v_sede) then
    raise exception 'La caja de % está cerrada: ábrela en Solicitudes → Caja antes de entregar el préstamo.',
      (select nombre from sedes where codigo = v_sede) using errcode = 'P0001';
  end if;
  v_saldo := saldo_caja(v_sede);
  if new.monto_capital > v_saldo then
    raise exception 'No hay suficiente efectivo en caja: hay S/ % y el préstamo es de S/ %. Pide una reposición de fondos en Solicitudes.',
      to_char(v_saldo, 'FM999G999G990D00'), to_char(new.monto_capital, 'FM999G999G990D00')
      using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Antes de guardar un cobro en efectivo: la caja de quien cobra debe estar abierta
create or replace function caja_cobro_valida() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if new.metodo::text <> 'efectivo' or current_setting('nexo.demo', true) = 'on' then return new; end if;
  v_sede := coalesce((select sede from perfiles where id = new.registrado_por),
                     sede_de_prestamo(new.prestamo_id));
  if v_sede is not null and not caja_abierta(v_sede) then
    raise exception 'La caja de % está cerrada: ábrela en Solicitudes → Caja para cobrar en efectivo (Yape y transferencia sí se pueden registrar).',
      (select nombre from sedes where codigo = v_sede) using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists pagos_caja_valida on pagos;
create trigger pagos_caja_valida before insert on pagos
  for each row execute function caja_cobro_valida();

-- ---------- 3. Abrir ----------
create or replace function abrir_caja(p_sede text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_sede text; v_id uuid;
begin
  perform exigir_rol('administrador', 'asesor');
  v_sede := coalesce(sede_actual(), p_sede);
  if v_sede is null then raise exception 'Elige la sede'; end if;
  if not ve_sede(v_sede) then raise exception 'No puedes abrir la caja de otra sede' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('caja:' || v_sede));
  if caja_abierta(v_sede) then raise exception 'La caja ya está abierta'; end if;
  insert into caja_sesiones (sede, saldo_apertura) values (v_sede, saldo_caja(v_sede)) returning id into v_id;
  return v_id;
end $$;

-- ---------- 4. Cerrar ----------
create or replace function cerrar_caja(p_contado numeric, p_observacion text default null, p_sede text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_sede text; v_ses caja_sesiones; v_sistema numeric; v_dif numeric; v_falta numeric;
  v_rep uuid; v_no_atendidas int;
begin
  perform exigir_rol('administrador', 'asesor');
  v_sede := coalesce(sede_actual(), p_sede);
  if v_sede is null then raise exception 'Elige la sede'; end if;
  if not ve_sede(v_sede) then raise exception 'No puedes cerrar la caja de otra sede' using errcode = '42501'; end if;
  if p_contado is null or p_contado < 0 then raise exception 'Escribe el efectivo contado'; end if;
  perform pg_advisory_xact_lock(hashtext('caja:' || v_sede));
  select * into v_ses from caja_sesiones where sede = v_sede and cerrada_at is null for update;
  if not found then raise exception 'La caja ya está cerrada'; end if;

  v_sistema := saldo_caja(v_sede);
  v_dif := round(p_contado, 2) - v_sistema;
  if v_dif <> 0 and coalesce(trim(p_observacion), '') = '' then
    raise exception 'El efectivo contado no coincide con el sistema (S/ %): explica la diferencia en la observación', v_sistema;
  end if;
  if v_dif <> 0 then
    insert into caja_movimientos (sede, tipo, monto, detalle)
    values (v_sede, 'ajuste', v_dif, 'Diferencia al cerrar caja: ' || trim(p_observacion));
  end if;

  -- la reposición que el gerente no atendió ya no vale
  update solicitudes_fondos set estado = 'no_atendida' where sede = v_sede and estado = 'solicitada';
  get diagnostics v_no_atendidas = row_count;

  -- pide sola lo que falta para abrir mañana con el tope (si no hay un envío en camino)
  v_falta := (select valor from configuracion where clave = 'tope_caja') - round(p_contado, 2);
  if v_falta > 0 and not exists (select 1 from solicitudes_fondos where sede = v_sede and estado = 'enviada') then
    insert into solicitudes_fondos (sede, monto_pedido, caja_al_pedir, comentario, automatica)
    values (v_sede, v_falta, round(p_contado, 2), 'Pedida al cerrar caja para abrir con el tope', true)
    returning id into v_rep;
  end if;

  update caja_sesiones
     set cerrada_at = now(), cerrada_por = auth.uid(), saldo_sistema = v_sistema,
         efectivo_contado = round(p_contado, 2), diferencia = v_dif,
         observacion = nullif(trim(p_observacion), ''), reposicion_id = v_rep
   where id = v_ses.id;

  return jsonb_build_object('diferencia', v_dif, 'reposicion', (select codigo from solicitudes_fondos where id = v_rep),
                            'monto_reposicion', case when v_rep is not null then v_falta end,
                            'no_atendidas', v_no_atendidas);
end $$;

revoke all on function abrir_caja(text) from public, anon;
revoke all on function cerrar_caja(numeric, text, text) from public, anon;
grant execute on function abrir_caja(text) to authenticated;
grant execute on function cerrar_caja(numeric, text, text) to authenticated;

-- ---------- 5. Vistas ----------
-- v_caja con el estado de la caja (se agregan columnas al final)
create or replace view v_caja with (security_invoker = true) as
select s.codigo as sede, s.nombre,
       coalesce(sum(m.monto), 0)::numeric(12,2) as saldo,
       coalesce(sum(m.monto) filter (where m.tipo = 'cobro' and (m.created_at at time zone 'America/Lima')::date = hoy()), 0)::numeric(12,2) as cobrado_hoy,
       coalesce(-sum(m.monto) filter (where m.tipo = 'prestamo' and (m.created_at at time zone 'America/Lima')::date = hoy()), 0)::numeric(12,2) as prestado_hoy,
       (select valor from configuracion where clave = 'tope_caja')::numeric(12,2) as tope,
       (select a.abierta_at from caja_sesiones a where a.sede = s.codigo and a.cerrada_at is null) as abierta_at,
       (select max(a.cerrada_at) from caja_sesiones a where a.sede = s.codigo) as ultimo_cierre
  from sedes s
  join caja_movimientos m on m.sede = s.codigo
 group by s.codigo, s.nombre;
grant select on v_caja to authenticated;

create or replace view v_caja_sesiones with (security_invoker = true) as
select c.*, s.nombre as sede_nombre, pa.nombre as abrio, pc.nombre as cerro,
       f.codigo as reposicion_codigo
  from caja_sesiones c
  join sedes s on s.codigo = c.sede
  left join perfiles pa on pa.id = c.abierta_por
  left join perfiles pc on pc.id = c.cerrada_por
  left join solicitudes_fondos f on f.id = c.reposicion_id;
grant select on v_caja_sesiones to authenticated;

-- v_solicitudes_fondos con la columna nueva "automatica" (f.* la trae)
drop view if exists v_solicitudes_fondos;
create view v_solicitudes_fondos with (security_invoker = true) as
select f.*, s.nombre as sede_nombre,
       pp.nombre as solicitante, pe.nombre as gerente, pr.nombre as receptor
  from solicitudes_fondos f
  join sedes s on s.codigo = f.sede
  left join perfiles pp on pp.id = f.pedido_por
  left join perfiles pe on pe.id = f.enviado_por
  left join perfiles pr on pr.id = f.recibido_por;
grant select on v_solicitudes_fondos to authenticated;

notify pgrst, 'reload schema';
