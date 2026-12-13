-- =====================================================================
-- 23 · N.º DE OPERACIÓN ÚNICO (transferencia y Yape)
-- Ejecutar DESPUÉS de 01..22. Se puede ejecutar más de una vez.
--
-- Un mismo N.º de operación no puede registrarse dos veces para el mismo
-- medio: así una transferencia o un Yape no se aplica a dos cuotas.
-- La comparación ignora mayúsculas y espacios ("op-123" = " OP-123 ").
-- El mismo número sí puede existir en Yape y en transferencia, porque
-- vienen de sistemas distintos.
-- =====================================================================

-- ---------- 1. Revisar que no haya repetidos antes de crear el índice ----------
do $$
declare v_rep text;
begin
  select string_agg(format('%s %s (%s veces)', metodo, ref, n), '; ')
    into v_rep
    from (select metodo, upper(trim(referencia)) as ref, count(*) as n
            from pagos
           where metodo::text in ('transferencia', 'yape') and referencia is not null
           group by 1, 2 having count(*) > 1) d;
  if v_rep is not null then
    raise exception 'Hay N.º de operación repetidos en pagos: %', v_rep
      using hint = 'Revísalos y corrige la referencia del pago equivocado antes de ejecutar este archivo.';
  end if;
end $$;

-- ---------- 2. Mensaje claro para el cajero ----------
create or replace function referencia_unica() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_fecha date;
begin
  if new.metodo::text in ('transferencia', 'yape') and new.referencia is not null then
    select fecha_pago into v_fecha
      from pagos
     where metodo = new.metodo
       and upper(trim(referencia)) = upper(trim(new.referencia))
     limit 1;
    if found then
      raise exception 'El N.º de operación % ya está registrado en un pago por % del %',
        trim(new.referencia), case when new.metodo::text = 'yape' then 'Yape' else 'transferencia' end,
        to_char(v_fecha, 'DD/MM/YYYY')
        using hint = 'Verifica el número con el cliente: una misma operación no se puede usar dos veces.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists pagos_referencia_unica on pagos;
create trigger pagos_referencia_unica before insert on pagos
  for each row execute function referencia_unica();

-- ---------- 3. Garantía en la base (también ante dos cajeros a la vez) ----------
create unique index if not exists pagos_referencia_unica_idx
  on pagos (metodo, upper(trim(referencia)))
  where metodo in ('transferencia'::metodo_pago, 'yape'::metodo_pago) and referencia is not null;

-- Verificación:
--   select indexname from pg_indexes where indexname = 'pagos_referencia_unica_idx';   -- 1 fila
