-- =====================================================================
-- 11 · LÍMITE DIARIO = S/ 10 000
-- Cada asesor puede otorgar hasta S/ 10 000 por día sin aprobación del
-- gerente (confirmado con el profesor). Por encima, se envía una solicitud.
-- Se puede ejecutar varias veces.
-- =====================================================================

insert into configuracion (clave, valor, descripcion) values
  ('limite_diario_asesor', 10000,
   'Monto máximo (S/) que cada asesor puede prestar por día sin aprobación del gerente')
on conflict (clave) do update set valor = excluded.valor;

-- Verifica:
select clave, valor from configuracion where clave in ('limite_diario_asesor', 'tope_capital_cliente');
