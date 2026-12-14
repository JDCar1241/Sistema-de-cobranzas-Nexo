-- =====================================================================
-- 35 · FECHA SIMULADA (solo para probar la mora y los vencimientos)
-- Ejecutar DESPUÉS de 01..34. Se puede ejecutar más de una vez.
--
-- Todo el sistema toma la fecha de hoy() (y el frontend, de la misma
-- configuración). Con la clave 'dias_simulados' en configuracion, hoy()
-- adelanta esa cantidad de días; sin ella, es la fecha real de Lima.
--
--   Adelantar 20 días:
--     insert into configuracion (clave, valor, descripcion)
--     values ('dias_simulados', 20, 'Días que se adelanta la fecha (solo pruebas)')
--     on conflict (clave) do update set valor = excluded.valor;
--   Volver a la fecha real:
--     delete from configuracion where clave = 'dias_simulados';
--
-- Los pagos que se registren con la fecha simulada quedan con esa fecha
-- (los pagos no se borran): prueba con préstamos de la demo o de prueba.
-- =====================================================================

create or replace function hoy() returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone 'America/Lima')::date
         + coalesce((select valor::int from configuracion where clave = 'dias_simulados'), 0)
$$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select hoy();   -- la fecha real, o la adelantada si hay 'dias_simulados'
-- =====================================================================
