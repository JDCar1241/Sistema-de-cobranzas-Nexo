-- =====================================================================
-- 41 · MORA COMPUESTA SOBRE LO QUE FALTA PAGAR
-- Ejecutar DESPUÉS de 01..40. Se puede ejecutar más de una vez.
--
-- La mora es el 1 % diario de lo que se debe pagar ese día: lo que falta de
-- la cuota MÁS la mora ya acumulada (reemplaza a 30, que la calculaba
-- siempre sobre el monto de la cuota y sin acumular).
--   Ej.: cuota de S/ 100 vencida:
--     día 1 → 1 % de 100.00 = 1.00   (debe 101.00)
--     día 2 → 1 % de 101.00 = 1.01   (debe 102.01)
--     día 3 → 1 % de 102.01 = 1.02   (debe 103.03)
--   Mora de n días = saldo × ((1 + 1 %)^n − 1).
-- Abono parcial: cubre primero la mora y el resto va a la cuota; la mora se
-- detiene hasta el siguiente vencimiento (24, 25 y 29) y después vuelve a
-- correr sobre lo que quedó. Ej.: de 100 se abonan 60 → al reanudar, 1 % de 40.
-- =====================================================================

-- ---------- 1. Días con mora y su base: lo que faltaba de la cuota ese día ----------
-- tramo = cuántos pagos hubo antes de ese día: cada pago salda la mora hasta ese
-- día, así que en cada tramo la mora vuelve a acumularse desde cero.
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
     -- pausa: un abono hecho con la cuota ya vencida detiene la mora hasta
     -- el siguiente vencimiento (vencimiento + 30, + 60, …)
     and not exists (
       select 1 from abonos_de_cuota(c.id) a
        where a.valido
          and a.fecha_pago > c.fecha_vencimiento
          and d.dia > a.fecha_pago
          and d.dia <= c.fecha_vencimiento + 30 * ((a.fecha_pago - c.fecha_vencimiento) / 30 + 1))
$$;

-- ---------- 2. Mora acumulada: compuesta día a día dentro de cada tramo ----------
create or replace function mora_acumulada(p_cuota_id uuid, p_fecha date) returns numeric
language sql stable set search_path = public as $$
  select coalesce(sum(t.mora), 0)
    from (select round(max(m.base)
                   * (power(1 + coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0) / 100,
                            count(*)) - 1), 2) as mora
            from mora_dias(p_cuota_id, p_fecha) m
           group by m.tramo) t
$$;

-- ---------- 3. Base de la mora hoy: lo que falta pagar de la cuota ----------
create or replace function mora_base(p_cuota_id uuid) returns numeric
language sql stable set search_path = public as $$
  select greatest(c.monto - coalesce((select sum(g.importe) from pagos g where g.cuota_id = c.id), 0), 0)
    from cuotas c where c.id = p_cuota_id
$$;

update configuracion
   set descripcion = 'Mora diaria (%) sobre lo que falta pagar de la cuota más la mora acumulada (compuesta)'
 where clave = 'mora_diaria_pct';

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (cuota de S/ 100, 2 días vencida, sin abonos):
--   100 × (1.01² − 1) = 2.01
--   select mora_pendiente(id, fecha_vencimiento + 2), monto from cuotas where saldo > 0 limit 1;
-- =====================================================================
