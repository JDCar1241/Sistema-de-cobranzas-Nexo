-- =====================================================================
-- 11 · LÍMITE DIARIO POR ASESOR = S/ 50 000
-- Cada asesor puede otorgar hasta S/ 50 000 por día sin aprobación del
-- gerente. Por encima, se envía una solicitud. (El tope por cliente sigue
-- siendo S/ 10 000 de capital activo.)
-- Se puede ejecutar varias veces.
-- =====================================================================

insert into configuracion (clave, valor, descripcion) values
  ('limite_diario_asesor', 50000,
   'Monto máximo (S/) que cada asesor puede prestar por día sin aprobación del gerente')
on conflict (clave) do update set valor = excluded.valor;

-- Verifica:
select clave, valor from configuracion where clave in ('limite_diario_asesor', 'tope_capital_cliente');
