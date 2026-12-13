-- =====================================================================
-- 25 · FECHA DE PAGO DE HOY Y ABONO MÍNIMO
-- Ejecutar DESPUÉS de 01..24. Se puede ejecutar más de una vez.
--
-- 1. Un pago se registra con la fecha de hoy. Solo el administrador puede
--    registrar un pago con fecha pasada (así no se baja la mora poniendo una
--    fecha anterior). Los pagos de Mercado Pago ya usan la fecha de hoy.
-- 2. Abono mínimo: un abono menor al 10 % de la cuota (configurable en
--    configuracion.abono_minimo_pct) se acepta, pero no detiene la mora ni
--    cuenta como pago para el año que lleva a cobranza extrajudicial.
--    Los varios medios de una misma operación se suman. Un pago que completa
--    la cuota siempre cuenta.
-- =====================================================================

insert into configuracion (clave, valor, descripcion)
values ('abono_minimo_pct', 10, 'Abono mínimo (% de la cuota) para detener la mora y contar como pago para extrajudicial')
on conflict (clave) do nothing;

-- ---------- 1. Fecha de pago de hoy ----------
create or replace function pagos_fecha_de_hoy() returns trigger
language plpgsql set search_path = public as $$
begin
  -- rol_actual() es null para el backend (Mercado Pago) y los scripts del administrador de la base
  if new.fecha_pago <> hoy() and coalesce(rol_actual()::text, 'administrador') <> 'administrador' then
    raise exception 'El pago se registra con la fecha de hoy (%). Solo el administrador puede registrar un pago con fecha pasada',
      to_char(hoy(), 'DD/MM/YYYY');
  end if;
  return new;
end $$;

drop trigger if exists pagos_fecha_de_hoy on pagos;
create trigger pagos_fecha_de_hoy before insert on pagos
  for each row execute function pagos_fecha_de_hoy();
revoke all on function pagos_fecha_de_hoy() from public, anon, authenticated;

-- ---------- 2. Abonos que cuentan ----------
-- Lo abonado a una cuota en un día (todos los medios juntos) y si ese día se completó
create or replace function abonos_de_cuota(p_cuota_id uuid)
returns table (fecha_pago date, abono numeric, completa boolean, valido boolean)
language sql stable set search_path = public as $$
  select g.fecha_pago, sum(g.importe), bool_or(g.saldo_cuota = 0),
         bool_or(g.saldo_cuota = 0)
           or sum(g.importe) >= c.monto * coalesce((select valor from configuracion
                                                     where clave = 'abono_minimo_pct'), 0) / 100
    from pagos g join cuotas c on c.id = g.cuota_id
   where g.cuota_id = p_cuota_id and not g.es_adelanto
   group by g.fecha_pago, c.monto
$$;

-- Mora día por día (igual que en 24, pero solo pausa un abono que cuenta)
create or replace function mora_dias(p_cuota_id uuid, p_fecha date)
returns table (dia date, base numeric, tramo bigint)
language sql stable set search_path = public as $$
  select d.dia,
         greatest(c.monto - coalesce((select sum(g.importe) from pagos g
                                       where g.cuota_id = c.id
                                         and (g.es_adelanto or g.fecha_pago < d.dia)), 0), 0),
         (select count(*) from pagos g where g.cuota_id = c.id and g.fecha_pago < d.dia)
    from cuotas c
    cross join lateral (select s::date as dia
                          from generate_series(c.fecha_vencimiento + 1, p_fecha, interval '1 day') s) d
   where c.id = p_cuota_id
     and not exists (
       select 1 from abonos_de_cuota(c.id) a
        where a.valido
          and a.fecha_pago > c.fecha_vencimiento
          and d.dia > a.fecha_pago
          and d.dia <= c.fecha_vencimiento + 30 * ((a.fecha_pago - c.fecha_vencimiento) / 30 + 1))
$$;

-- Extrajudicial: 1 año desde el último abono que cuenta o desde la cuota impaga más antigua
create or replace function fecha_extrajudicial(p_prestamo_id uuid) returns date
language sql stable set search_path = public as $$
  select (greatest(
            (select max(a.fecha_pago) from cuotas q cross join lateral abonos_de_cuota(q.id) a
              where q.prestamo_id = p.id and a.valido),
            (select max(g.fecha_pago) from pagos g where g.prestamo_id = p.id and g.es_adelanto),
            (select min(q.fecha_vencimiento) from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
          ) + interval '1 year')::date
    from prestamos p
   where p.id = p_prestamo_id and p.estado = 'activo'
     and exists (select 1 from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
$$;

revoke all on function abonos_de_cuota(uuid) from public, anon;
grant execute on function abonos_de_cuota(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select valor from configuracion where clave = 'abono_minimo_pct';                 -- 10
--   select tgname from pg_trigger where tgname = 'pagos_fecha_de_hoy';                -- 1 fila
-- =====================================================================
