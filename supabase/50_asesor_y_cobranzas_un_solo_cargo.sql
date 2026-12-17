-- =====================================================================
-- 50 · ASESOR Y COBRANZAS SON UN SOLO CARGO
-- Ejecutar DESPUÉS de 01..49. Se puede ejecutar más de una vez.
--
-- Decisión del equipo: ya no hay "Encargado de cobranzas". El asesor de
-- cada sede registra clientes y préstamos Y TAMBIÉN cobra: registra pagos
-- (efectivo, Yape, transferencia), genera links de pago, emite comprobantes
-- y contacta a los clientes morosos.
--
--  1. exigir_rol(): una operación que pedía 'cobranzas' también la puede
--     hacer el asesor (así no hay que reescribir cada función de cobro).
--  2. Las reglas de lectura y escritura que nombraban a 'cobranzas'
--     (préstamos atendidos, notificaciones, links de pago, vouchers) ahora
--     incluyen al asesor.
--  3. Los usuarios de cobranzas pasan a asesor (con su misma sede) y ya
--     nadie puede tener ese cargo. El valor sigue en el tipo rol_usuario
--     (Postgres no permite quitarlo), igual que 'recepcionista' (16).
-- =====================================================================

-- ---------- 1. Permisos de cobranzas para el asesor ----------
create or replace function exigir_rol(variadic roles text[]) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_rol text := rol_actual()::text;
begin
  if v_rol is null
     or not (v_rol = any(roles) or (v_rol = 'asesor' and 'cobranzas' = any(roles))) then
    raise exception 'No autorizado para esta operación' using errcode = '42501';
  end if;
end $$;
revoke all on function exigir_rol(text[]) from public, anon;
grant execute on function exigir_rol(text[]) to authenticated;

-- ---------- 2. Reglas que nombraban a cobranzas ----------
-- Préstamo atendido (34): lo otorgó, o lo cobró / le generó un link
create or replace function atiende_prestamo(p_prestamo uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and rol_actual() is not null
     and (exists (select 1 from prestamos where id = p_prestamo and created_by = auth.uid())
          or (rol_actual()::text in ('administrador', 'asesor', 'cobranzas')
              and (exists (select 1 from pagos where prestamo_id = p_prestamo and registrado_por = auth.uid())
                   or exists (select 1 from enlaces_pago where prestamo_id = p_prestamo and creado_por = auth.uid()))))
$$;

-- Contactos de cobranza (32)
drop policy if exists not_insert on notificaciones;
create policy not_insert on notificaciones for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'asesor', 'cobranzas')
              and (ve_sede(sede_de_cliente(cliente_id))
                   or (prestamo_id is not null and atiende_prestamo(prestamo_id)
                       and cliente_id = (select cliente_id from prestamos where id = prestamo_id)))
              and registrado_por = auth.uid());

-- Links de pago (32)
drop policy if exists enlaces_pago_select on enlaces_pago;
create policy enlaces_pago_select on enlaces_pago for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'asesor', 'cobranzas')
         and ve_prestamo(prestamo_id));

-- Vouchers de transferencia (33)
drop policy if exists vouchers_select on vouchers_transferencia;
create policy vouchers_select on vouchers_transferencia for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'asesor', 'cobranzas') and ve_prestamo(prestamo_id));

-- ---------- 3. Sin cargo Cobranzas ----------
update perfiles set rol = 'asesor' where rol::text = 'cobranzas';
alter table perfiles drop constraint if exists perfiles_sin_cobranzas;
alter table perfiles add constraint perfiles_sin_cobranzas
  check (rol::text <> 'cobranzas');
