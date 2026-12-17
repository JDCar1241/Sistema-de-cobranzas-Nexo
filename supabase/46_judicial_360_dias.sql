-- =====================================================================
-- 46 · COBRANZA JUDICIAL A LOS 360 DÍAS
-- Ejecutar DESPUÉS de 01..45. Se puede ejecutar más de una vez.
--
-- El préstamo pasa a cobranza judicial a los 360 días (año comercial), no a
-- "1 año" de calendario: el día 360 desde el último abono que cuenta o desde
-- el vencimiento de la cuota impaga más antigua.
--   Ej.: préstamo del 22/11/2025 → la cuota 1 vence el 21/12/2025 (30 días
--   contando el día de la entrega); sin ningún pago, es judicial desde el
--   21/12/2025 + 360 días = 16/12/2026.
--
--  1. fecha_extrajudicial(): + 360 días (igual que en 25, que sumaba 1 año).
--  2. Los mensajes "(1 año sin pagos)" pasan a "(360 días sin pagos)".
-- =====================================================================

-- ---------- 1. Fecha de cobranza judicial ----------
create or replace function fecha_extrajudicial(p_prestamo_id uuid) returns date
language sql stable set search_path = public as $$
  select greatest(
           (select max(a.fecha_pago) from cuotas q cross join lateral abonos_de_cuota(q.id) a
             where q.prestamo_id = p.id and a.valido),
           (select max(g.fecha_pago) from pagos g where g.prestamo_id = p.id and g.es_adelanto),
           (select min(q.fecha_vencimiento) from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
         ) + 360
    from prestamos p
   where p.id = p_prestamo_id and p.estado = 'activo'
     and exists (select 1 from cuotas q where q.prestamo_id = p.id and q.saldo > 0)
$$;

-- ---------- 2. Mensajes: "360 días sin pagos" ----------
-- Solo cambia el texto que ve el usuario (como hizo 26 con "cobranza judicial")
do $$
declare r record;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosrc like '%(1 año sin pagos)%'
  loop
    execute replace(pg_get_functiondef(r.oid), '(1 año sin pagos)', '(360 días sin pagos)');
  end loop;
end $$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from pg_proc where prosrc like '%(1 año sin pagos)%';   -- 0
--   select codigo, fecha_extrajudicial from v_prestamos where fecha_extrajudicial is not null limit 5;
-- =====================================================================
