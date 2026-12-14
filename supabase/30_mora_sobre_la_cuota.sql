-- =====================================================================
-- 30 · MORA SIEMPRE SOBRE EL MONTO DE LA CUOTA
-- Ejecutar DESPUÉS de 01..29. Se puede ejecutar más de una vez.
--
-- Desde el 24 la mora corría sobre lo que faltaba pagar de la cuota: un pago
-- parcial bajaba la base. Ahora la mora es siempre el 1 % diario del MONTO
-- de la cuota, aunque tenga pagos parciales, hasta que se pague por completo.
--   Ej.: cuota de S/ 313.45 con S/ 100 ya pagados → la mora sigue siendo
--   S/ 3.13 por día (313.45 × 1 %), no S/ 2.13.
-- Se mantiene la pausa: un abono con la cuota ya vencida detiene la mora
-- hasta el vencimiento de la cuota siguiente (24, 25 y 29).
-- Los adelantos antiguos (08) sí se descuentan: cambiaron el monto de la
-- cuota misma, no son un pago parcial de ella.
-- =====================================================================

-- Mora día por día: base = monto de la cuota (menos adelantos antiguos)
create or replace function mora_dias(p_cuota_id uuid, p_fecha date)
returns table (dia date, base numeric, tramo bigint)
language sql stable set search_path = public as $$
  select d.dia,
         c.monto - coalesce((select sum(g.importe) from pagos g
                              where g.cuota_id = c.id and g.es_adelanto), 0),
         (select count(*) from pagos g where g.cuota_id = c.id and g.fecha_pago < d.dia)
    from cuotas c
    cross join lateral (select s::date as dia
                          from generate_series(c.fecha_vencimiento + 1, p_fecha, interval '1 day') s) d
   where c.id = p_cuota_id
     -- pausa: un abono hecho con la cuota ya vencida detiene la mora hasta
     -- el siguiente vencimiento (vencimiento + 30, + 60, …)
     and not exists (
       select 1 from abonos_de_cuota(c.id) a
        where a.valido
          and a.fecha_pago > c.fecha_vencimiento
          and d.dia > a.fecha_pago
          and d.dia <= c.fecha_vencimiento + 30 * ((a.fecha_pago - c.fecha_vencimiento) / 30 + 1))
$$;

-- Base de la mora: el monto de la cuota (la pantalla de pagos la muestra)
create or replace function mora_base(p_cuota_id uuid) returns numeric
language sql stable set search_path = public as $$
  select c.monto - coalesce((select sum(g.importe) from pagos g
                              where g.cuota_id = c.id and g.es_adelanto), 0)
    from cuotas c where c.id = p_cuota_id
$$;

update configuracion
   set descripcion = 'Mora diaria sobre el monto de la cuota vencida (%), aunque tenga pagos parciales'
 where clave = 'mora_diaria_pct';

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (una cuota vencida con un pago parcial):
--   select mora_base(id), monto, saldo from cuotas where saldo > 0 and monto_pagado > 0 limit 1;
--   -- mora_base = monto (no saldo)
-- =====================================================================
