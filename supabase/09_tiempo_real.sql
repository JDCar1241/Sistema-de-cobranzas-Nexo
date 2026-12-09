-- =====================================================================
-- 09 · TIEMPO REAL
-- Publica los cambios de pagos, cuotas y préstamos para que las pantallas
-- abiertas se actualicen solas (por ejemplo, al entrar un pago de Mercado Pago).
-- Cada usuario solo recibe cambios de las filas que puede ver (RLS).
-- Ejecutar después de 06 y 08. Se puede ejecutar varias veces.
-- =====================================================================

do $$
declare
  t text;
begin
  foreach t in array array['pagos', 'cuotas', 'prestamos', 'adelantos', 'enlaces_pago'] loop
    if to_regclass('public.' || t) is not null
       and not exists (select 1 from pg_publication_tables
                       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t)
    then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Verifica:
select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;
