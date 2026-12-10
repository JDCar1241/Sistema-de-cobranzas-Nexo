-- =====================================================================
-- 18 · LIBRO DE RECLAMACIONES
-- Ejecutar DESPUÉS de 01..17. Se puede ejecutar más de una vez.
--
--  * El público NO inserta directo: solo el backend (service key) crea reclamos.
--  * El personal solo ve los reclamos de su sede (ve_sede); gerente/administrador ven todas.
--  * Solo gerente/administrador responden, mediante responder_reclamo().
-- =====================================================================

create sequence if not exists reclamos_seq;

create table if not exists reclamos (
  id                uuid primary key default gen_random_uuid(),
  codigo            text not null unique
                      default ('RC-' || lpad(nextval('reclamos_seq')::text, 6, '0')),
  sede              text not null references sedes(codigo),

  -- Datos del cliente
  cliente_nombre    text not null check (length(trim(cliente_nombre)) between 3 and 120),
  cliente_tipo_doc  text not null check (cliente_tipo_doc in ('DNI','CE','PASAPORTE','RUC')),
  cliente_documento text not null check (length(trim(cliente_documento)) between 6 and 15),
  cliente_telefono  text not null check (length(trim(cliente_telefono)) between 6 and 20),
  cliente_email     text not null check (cliente_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  cliente_domicilio text not null check (length(trim(cliente_domicilio)) between 5 and 200),

  -- Qué se reclama
  tipo              text not null check (tipo in ('reclamo','queja')),
  servicio          text check (servicio is null or length(servicio) <= 200),
  monto_reclamado   numeric(12,2) check (monto_reclamado is null or monto_reclamado >= 0),
  detalle           text not null check (length(trim(detalle)) between 10 and 2000),
  pedido            text not null check (length(trim(pedido)) between 5 and 1000),

  -- Gestión interna
  estado            text not null default 'pendiente' check (estado in ('pendiente','respondido')),
  respuesta         text,
  respondido_por    uuid references perfiles(id),
  respondido_at     timestamptz,
  created_at        timestamptz not null default now(),

  constraint reclamo_respondido_coherente check (
    (estado = 'pendiente' and respuesta is null and respondido_at is null)
    or (estado = 'respondido' and respuesta is not null and respondido_at is not null)
  )
);

create index if not exists reclamos_sede_estado_idx on reclamos (sede, estado, created_at);

-- ---------- Los datos del cliente no se pueden alterar; tampoco borrar ----------
create or replace function reclamos_proteger() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Los reclamos no se pueden eliminar';
  end if;
  if (new.id, new.codigo, new.sede, new.cliente_nombre, new.cliente_tipo_doc,
      new.cliente_documento, new.cliente_telefono, new.cliente_email, new.cliente_domicilio,
      new.tipo, new.servicio, new.monto_reclamado, new.detalle, new.pedido, new.created_at)
     is distinct from
     (old.id, old.codigo, old.sede, old.cliente_nombre, old.cliente_tipo_doc,
      old.cliente_documento, old.cliente_telefono, old.cliente_email, old.cliente_domicilio,
      old.tipo, old.servicio, old.monto_reclamado, old.detalle, old.pedido, old.created_at) then
    raise exception 'Los datos del reclamo no se pueden modificar';
  end if;
  return new;
end $$;

drop trigger if exists reclamos_proteger_trg on reclamos;
create trigger reclamos_proteger_trg
  before update or delete on reclamos
  for each row execute function reclamos_proteger();

-- ---------- RLS: lectura por sede; sin escritura directa ----------
alter table reclamos enable row level security;

drop policy if exists reclamos_select on reclamos;
create policy reclamos_select on reclamos
  for select to authenticated
  using (ve_sede(sede));

revoke all on reclamos from anon, authenticated;
revoke all on sequence reclamos_seq from anon, authenticated;
grant select on reclamos to authenticated;

-- ---------- Responder: solo gerente / administrador ----------
create or replace function responder_reclamo(p_id uuid, p_respuesta text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_estado text;
begin
  perform exigir_rol('gerente', 'administrador');
  if p_respuesta is null or length(trim(p_respuesta)) < 10 then
    raise exception 'La respuesta debe tener al menos 10 caracteres';
  end if;

  select estado into v_estado from reclamos where id = p_id for update;
  if not found then raise exception 'El reclamo no existe'; end if;
  if v_estado <> 'pendiente' then raise exception 'El reclamo ya fue respondido'; end if;

  update reclamos
     set estado         = 'respondido',
         respuesta      = trim(p_respuesta),
         respondido_por = auth.uid(),
         respondido_at  = now()
   where id = p_id;
end $$;

revoke all on function responder_reclamo(uuid, text) from public, anon;
grant execute on function responder_reclamo(uuid, text) to authenticated;

-- =====================================================================
-- VERIFICACIÓN (después de ejecutar):
--   select count(*) from reclamos;                       -- 0
--   select policyname from pg_policies where tablename = 'reclamos';  -- reclamos_select
-- =====================================================================