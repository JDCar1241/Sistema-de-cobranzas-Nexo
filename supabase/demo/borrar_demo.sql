-- =====================================================================
-- BORRA los datos de demostración que cargó datos_demo.sql
-- Solo toca clientes con correo @demo.nexo.test y todo lo que cuelga de
-- ellos (préstamos, cuotas, pagos, adelantos, links, contactos, solicitudes).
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
