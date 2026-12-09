-- =====================================================================
-- 07 · SEGURIDAD: nadie registra datos a nombre de otro usuario
-- Ejecutar en Supabase > SQL Editor DESPUÉS de 04, 05 y 06.
-- Se puede ejecutar más de una vez. Conserva las reglas por sede de 04.
-- =====================================================================

-- Clientes: el autor siempre es quien está conectado
drop policy if exists cli_insert on clientes;
create policy cli_insert on clientes for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'asesor', 'recepcionista')
              and sede is not null and ve_sede(sede)
              and created_by = auth.uid());

-- El autor y la fecha de alta de un cliente no se pueden cambiar después
create or replace function proteger_autor_cliente() returns trigger
language plpgsql as $$
begin
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end $$;
drop trigger if exists clientes_autor_fijo on clientes;
create trigger clientes_autor_fijo before update on clientes
  for each row execute function proteger_autor_cliente();

-- Notificaciones de cobranza: registradas por quien está conectado
drop policy if exists not_insert on notificaciones;
create policy not_insert on notificaciones for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'cobranzas')
              and ve_sede(sede_de_cliente(cliente_id))
              and registrado_por = auth.uid());

-- Configuración: no se aceptan valores negativos (tasa, tope, límite diario)
alter table configuracion drop constraint if exists configuracion_valor_ok;
alter table configuracion add constraint configuracion_valor_ok check (valor >= 0) not valid;

-- Funciones internas: nadie sin sesión las necesita
revoke all on function exigir_rol(text[]) from public, anon;
grant execute on function exigir_rol(text[]) to authenticated;
