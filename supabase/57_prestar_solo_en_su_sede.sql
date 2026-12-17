-- =====================================================================
-- 57 · EL ASESOR SOLO PRESTA A CLIENTES DE SU SEDE
-- Ejecutar DESPUÉS de 01..56. Se puede ejecutar más de una vez.
--
-- Deshace la parte de 34 que dejaba otorgar (o solicitar) un préstamo a un
-- cliente registrado en otra sede: el préstamo se otorga en la sede del
-- cliente. COBRAR cuotas de otras sedes se sigue permitiendo (32).
--  * El asesor: solo clientes de su sede (préstamo y solicitud al gerente).
--  * Gerente y administrador (ven todas las sedes) no cambian: el gerente
--    aprueba solicitudes de cualquier sede.
--  * Los préstamos ya otorgados no se tocan.
-- =====================================================================

create or replace function prestamo_solo_en_su_sede() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if rol_actual()::text in ('asesor', 'recepcionista') then
    v_sede := sede_de_cliente(new.cliente_id);
    if v_sede is not null and v_sede is distinct from sede_actual() then
      raise exception 'Este cliente está registrado en la sede %: el préstamo se otorga allí. Desde tu sede solo puedes cobrarle sus cuotas.',
        coalesce((select nombre from sedes where codigo = v_sede), v_sede);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists prestamos_solo_su_sede on prestamos;
create trigger prestamos_solo_su_sede before insert on prestamos
  for each row execute function prestamo_solo_en_su_sede();

drop trigger if exists solicitudes_solo_su_sede on solicitudes_prestamo;
create trigger solicitudes_solo_su_sede before insert on solicitudes_prestamo
  for each row execute function prestamo_solo_en_su_sede();

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select tgname from pg_trigger where tgname in ('prestamos_solo_su_sede', 'solicitudes_solo_su_sede');   -- 2 filas
-- =====================================================================
