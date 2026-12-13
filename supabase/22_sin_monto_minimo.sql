-- =====================================================================
-- 22 · SIN MONTO MÍNIMO DE PRÉSTAMO (definitivo)
-- Ejecutar DESPUÉS de 01..21. Se puede ejecutar más de una vez.
--
-- El 19 borró la clave monto_minimo, pero validar_condiciones la seguía
-- leyendo y volver a ejecutar el 16 la reponía en S/ 500. Aquí la función
-- deja de consultarla: un préstamo solo exige monto mayor que cero.
-- El límite diario por asesor y el tope por cliente NO cambian.
-- =====================================================================

delete from configuracion where clave = 'monto_minimo';

create or replace function validar_condiciones(p_monto numeric, p_plazo int) returns void
language plpgsql stable security definer set search_path = public as $$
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

-- Verificación:
--   select count(*) from configuracion where clave = 'monto_minimo';   -- 0
--   select count(*) from simular_prestamo(1, 1, current_date);          -- 1 (funciona con S/ 1)
