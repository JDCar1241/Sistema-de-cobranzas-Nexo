-- =====================================================================
-- 56 · LA EMPRESA (RUC 20) SOLO RECIBE FACTURA
-- Ejecutar DESPUÉS de 01..55. Se puede ejecutar más de una vez.
--
-- Una empresa con RUC 20 está obligada a sustentar sus gastos con
-- factura: el sistema ya no le emite boleta (antes podía pedirla).
-- La persona natural sigue eligiendo: boleta, o factura si tiene RUC 10.
-- Los comprobantes ya emitidos no cambian.
-- =====================================================================

create or replace function comprobante_empresa_factura() returns trigger
language plpgsql as $$
begin
  if new.tipo = 'boleta' and new.doc_tipo = 'RUC' and new.doc_numero like '20%' then
    raise exception 'Una empresa (RUC 20) solo puede recibir factura, no boleta';
  end if;
  return new;
end $$;

drop trigger if exists comprobantes_empresa_factura on comprobantes;
create trigger comprobantes_empresa_factura before insert on comprobantes
  for each row execute function comprobante_empresa_factura();
