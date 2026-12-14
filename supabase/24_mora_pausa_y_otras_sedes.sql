-- =====================================================================
-- 24 · MORA QUE SE PAUSA AL AMORTIZAR Y BÚSQUEDA EN OTRAS SEDES
-- Ejecutar DESPUÉS de 01..23. Se puede ejecutar más de una vez.
--
-- 1. Mora (requerimiento 3): 1 % diario sobre lo que falta pagar de la cuota
--    vencida. Si el cliente amortiza una parte cuando la cuota ya está
--    vencida, la mora se detiene hasta el vencimiento de la siguiente cuota
--    (cada 30 días desde el vencimiento de la cuota); desde el día siguiente
--    vuelve a correr sobre el saldo.
--    Ejemplo: cuota que vence el 18/12/2025, pago parcial el 25/12/2025 →
--    sin mora del 26/12 al 17/01/2026; desde el 18/01/2026 corre otra vez.
-- 2. Búsqueda (requerimiento 1): al buscar, el usuario también encuentra
--    préstamos de otras sedes, marcados con su sede, solo para verlos en la
--    lista. El detalle sigue protegido por sede.
-- =====================================================================

-- ---------- 1. Mora día por día ----------
-- Un día con mora por fila: base = lo que faltaba de la cuota al empezar ese día;
-- tramo = cuántos pagos hubo antes de ese día (la mora se redondea por tramo, así
-- cuadra con la que se cobró en cada pago). Los adelantos antiguos (08) siempre
-- se descuentan de la base, como antes.
drop function if exists mora_dias(uuid, date);
create function mora_dias(p_cuota_id uuid, p_fecha date)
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
     -- pausa: un pago hecho con la cuota ya vencida detiene la mora hasta
     -- el siguiente vencimiento (vencimiento + 30, + 60, …)
     and not exists (
       select 1 from pagos g
        where g.cuota_id = c.id and not g.es_adelanto and g.importe > 0
          and g.fecha_pago > c.fecha_vencimiento
          and d.dia > g.fecha_pago
          and d.dia <= c.fecha_vencimiento + 30 * ((g.fecha_pago - c.fecha_vencimiento) / 30 + 1))
$$;

-- Mora generada por la cuota hasta p_fecha (sin restar lo ya cobrado)
create or replace function mora_acumulada(p_cuota_id uuid, p_fecha date) returns numeric
language sql stable set search_path = public as $$
  select coalesce(sum(t.mora), 0)
    from (select round(sum(m.base)
                   * coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0) / 100, 2) as mora
            from mora_dias(p_cuota_id, p_fecha) m
           group by m.tramo) t
$$;

-- Base de la mora hoy: lo que falta pagar de la cuota
create or replace function mora_base(p_cuota_id uuid) returns numeric
language sql stable set search_path = public as $$
  select greatest(c.monto - coalesce((select sum(g.importe) from pagos g where g.cuota_id = c.id), 0), 0)
    from cuotas c where c.id = p_cuota_id
$$;

-- Para la pantalla de pagos y el backend (agrega dias_mora: días que generaron mora)
create or replace function mora_de_cuota(p_cuota_id uuid, p_fecha date default hoy()) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'saldo', c.saldo,
    'mora', mora_pendiente(c.id, p_fecha),
    'total', c.saldo + mora_pendiente(c.id, p_fecha),
    'dias_atraso', case when c.saldo > 0 then greatest(p_fecha - c.fecha_vencimiento, 0) else 0 end,
    'dias_mora', case when c.saldo > 0 then (select count(*) from mora_dias(c.id, p_fecha)) else 0 end,
    'base', mora_base(c.id),
    'tasa_diaria_pct', coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0))
    from cuotas c where c.id = p_cuota_id
$$;

create index if not exists pagos_cuota_idx on pagos (cuota_id);   -- la mora se calcula por cuota y día

revoke all on function mora_dias(uuid, date) from public, anon;
grant execute on function mora_dias(uuid, date) to authenticated, service_role;

-- ---------- 2. Buscar préstamos de otras sedes ----------
-- Solo datos de la lista (sin detalle, cuotas ni pagos) y solo al buscar:
-- al menos 2 caracteres del código o del nombre del cliente.
create or replace function buscar_prestamos_otras_sedes(p_texto text)
returns table (
  id uuid, codigo text, cliente text, sede text, fecha_otorgamiento date, plazo_meses int,
  monto_capital numeric, total_a_pagar numeric, saldo_pendiente numeric, saldo_vencido numeric,
  mora_pendiente numeric, primer_vencimiento_pendiente date, estado_actual text,
  cuotas_vencidas bigint, fecha_extrajudicial date
)
language sql stable security definer set search_path = public as $$
  select v.id, v.codigo::text, v.cliente::text, v.sede::text, v.fecha_otorgamiento, v.plazo_meses::int,
         v.monto_capital::numeric, v.total_a_pagar::numeric, v.saldo_pendiente::numeric, v.saldo_vencido::numeric,
         v.mora_pendiente::numeric, v.primer_vencimiento_pendiente, v.estado_actual::text,
         v.cuotas_vencidas::bigint, v.fecha_extrajudicial
    from v_prestamos v
   where rol_actual() is not null
     and not ve_sede(v.sede)
     and length(trim(coalesce(p_texto, ''))) >= 2
     and (strpos(lower(v.codigo), lower(trim(p_texto))) > 0
          or strpos(lower(v.cliente), lower(trim(p_texto))) > 0)
   order by v.codigo
   limit 20
$$;

revoke all on function buscar_prestamos_otras_sedes(text) from public, anon;
grant execute on function buscar_prestamos_otras_sedes(text) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select proname from pg_proc where proname in ('mora_dias', 'buscar_prestamos_otras_sedes');   -- 2 filas
--   select mora_de_cuota(id) from cuotas where saldo > 0 limit 1;    -- trae "dias_mora"
-- =====================================================================
