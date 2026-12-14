-- =====================================================================
-- BORRA los datos de demostración que cargó datos_demo.sql
-- Solo toca clientes con correo @demo.nexo.test y todo lo que cuelga de
-- ellos (préstamos, cuotas, pagos, comprobantes, adelantos, links, contactos, solicitudes).
-- Los datos reales no se tocan.
--
-- Pagos y adelantos son inmutables en el sistema; aquí se desactiva esa
-- protección solo durante este borrado y se vuelve a activar al final.
-- =====================================================================
begin;

create temp table demo_c on commit drop as
  select id, representante_id from clientes where correo like '%@demo.nexo.test';
create temp table demo_p on commit drop as
  select id from prestamos where cliente_id in (select id from demo_c);

alter table pagos     disable trigger pagos_inmutables;
alter table adelantos disable trigger adelantos_inmutables;

-- Vouchers de transferencia de la demo (33; si aún no existe, no hace nada)
do $$
begin
  if to_regclass('public.vouchers_transferencia') is not null then
    delete from vouchers_transferencia where prestamo_id in (select id from demo_p);
  end if;
end $$;

-- Comprobantes de la demo (31_comprobantes.sql; si aún no existe, no hace nada)
do $$
begin
  if to_regclass('public.comprobantes') is not null then
    alter table comprobante_pagos disable trigger comprobante_pagos_inmutables;
    alter table comprobantes      disable trigger comprobantes_inmutables;
    delete from comprobante_pagos where comprobante_id in
      (select id from comprobantes where prestamo_id in (select id from demo_p));
    delete from comprobantes where prestamo_id in (select id from demo_p);
    alter table comprobante_pagos enable trigger comprobante_pagos_inmutables;
    alter table comprobantes      enable trigger comprobantes_inmutables;
    -- el correlativo vuelve al último número que quedó (no se reutiliza ninguno)
    update comprobante_series s
       set ultimo = coalesce((select max(numero) from comprobantes c where c.serie = s.serie), 0);
  end if;
end $$;

delete from pagos_mercado_pago where enlace_id in
  (select id from enlaces_pago where prestamo_id in (select id from demo_p));
delete from enlaces_pago         where prestamo_id in (select id from demo_p);
delete from adelantos            where prestamo_id in (select id from demo_p);
delete from pagos                where prestamo_id in (select id from demo_p);
delete from notificaciones       where cliente_id  in (select id from demo_c);
delete from solicitudes_prestamo where cliente_id  in (select id from demo_c);
delete from cuotas               where prestamo_id in (select id from demo_p);
delete from prestamos            where id          in (select id from demo_p);
delete from clientes             where id          in (select id from demo_c);
delete from representantes r
 where r.id in (select representante_id from demo_c)
   and not exists (select 1 from clientes where representante_id = r.id);

alter table pagos     enable trigger pagos_inmutables;
alter table adelantos enable trigger adelantos_inmutables;

select (select count(*) from demo_c) as clientes_borrados,
       (select count(*) from demo_p) as prestamos_borrados;

commit;
