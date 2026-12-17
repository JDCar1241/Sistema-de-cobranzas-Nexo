-- =====================================================================
-- 58 · SE VUELVE A PRESTAR A CLIENTES DE OTRAS SEDES
-- Ejecutar DESPUÉS de 01..57. Se puede ejecutar más de una vez.
--
-- Deshace 57: el asesor puede otorgar (o solicitar) un préstamo a un cliente
-- registrado en otra sede, como en 34. Lo que no se permite es registrar al
-- mismo cliente dos veces (el DNI y el RUC son únicos en todas las sedes).
-- =====================================================================

drop trigger if exists prestamos_solo_su_sede on prestamos;
drop trigger if exists solicitudes_solo_su_sede on solicitudes_prestamo;
drop function if exists prestamo_solo_en_su_sede();

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select tgname from pg_trigger where tgname in ('prestamos_solo_su_sede', 'solicitudes_solo_su_sede');   -- 0 filas
-- =====================================================================
