-- =====================================================================
-- 36 · DÍAS CON MORA PENDIENTE
-- Ejecutar DESPUÉS de 01..35. Se puede ejecutar más de una vez.
--
-- Las pantallas mostraban "N días de atraso" (desde el vencimiento) junto a
-- la mora pendiente, pero esa mora no es de todos esos días: cada abono paga
-- primero la mora hasta ese día, y tras un abono la mora se pausa hasta el
-- siguiente vencimiento (24, 29 y 30).
--   Ej.: cuota vencida el 09/12; abono el 14/12 (paga 5 días de mora); pausa
--   hasta el 08/01; al 12/01 hay 34 días de atraso, pero la mora pendiente es
--   de 4 días (del 09/01 al 12/01).
--
--  1. dias_mora_pendiente(): días con mora después del último abono.
--  2. v_cuotas: nueva columna dias_mora (la usa el detalle del préstamo).
--  3. mora_de_cuota(): dias_mora pasa a ser esos días (la usa Pagos).
-- =====================================================================

-- ---------- 1. Días con mora que aún no se pagan ----------
create or replace function dias_mora_pendiente(p_cuota_id uuid, p_fecha date) returns int
language sql stable set search_path = public as $$
  select case when c.saldo > 0 then
           (select count(*)::int from mora_dias(c.id, p_fecha) m
             where m.dia > coalesce((select max(g.fecha_pago) from pagos g
                                      where g.cuota_id = c.id and not g.es_adelanto), '-infinity'::date))
         else 0 end
    from cuotas c where c.id = p_cuota_id
$$;

revoke all on function dias_mora_pendiente(uuid, date) from public, anon;
grant execute on function dias_mora_pendiente(uuid, date) to authenticated, service_role;

-- ---------- 2. Vista de cuotas (igual que en 20, más dias_mora) ----------
drop view if exists v_cuotas;
create view v_cuotas with (security_invoker = true) as
select
  q.*,
  case when q.saldo > 0 then greatest(hoy() - q.fecha_vencimiento, 0) else 0 end as dias_atraso,
  mora_pendiente(q.id, hoy())      as mora,
  mora_cobrada(q.id)               as mora_cobrada,
  dias_mora_pendiente(q.id, hoy()) as dias_mora
from cuotas q;

grant select on v_cuotas to authenticated, service_role;
revoke all on v_cuotas from anon;

-- ---------- 3. Para la pantalla de Pagos y el backend (igual que en 24 y 32) ----------
create or replace function mora_de_cuota(p_cuota_id uuid, p_fecha date default hoy()) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'saldo', c.saldo,
    'mora', mora_pendiente(c.id, p_fecha),
    'total', c.saldo + mora_pendiente(c.id, p_fecha),
    'dias_atraso', case when c.saldo > 0 then greatest(p_fecha - c.fecha_vencimiento, 0) else 0 end,
    'dias_mora', dias_mora_pendiente(c.id, p_fecha),
    'base', mora_base(c.id),
    'tasa_diaria_pct', coalesce((select valor from configuracion where clave = 'mora_diaria_pct'), 0))
    from cuotas c where c.id = p_cuota_id
$$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select numero, dias_atraso, dias_mora, mora from v_cuotas where saldo > 0 and mora > 0 limit 5;
--   -- dias_mora <= dias_atraso; mora = dias_mora × 1 % × monto de la cuota
-- =====================================================================
