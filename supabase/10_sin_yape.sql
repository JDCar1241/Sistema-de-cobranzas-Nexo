-- =====================================================================
-- 10 · SIN YAPE
-- Yape deja de aceptarse como método de pago. Los pagos antiguos con Yape
-- se conservan (los pagos no se modifican); solo se bloquean los nuevos.
-- PostgreSQL no permite borrar un valor de un enum, por eso 'yape' sigue
-- existiendo en metodo_pago, pero ya no se puede usar.
-- Se puede ejecutar varias veces.
-- =====================================================================

create or replace function bloquear_yape() returns trigger
language plpgsql as $$
begin
  if new.metodo = 'yape' then
    raise exception 'Yape ya no se acepta como método de pago. Usa efectivo, tarjeta o un link de Mercado Pago.';
  end if;
  return new;
end $$;

drop trigger if exists trg_bloquear_yape on pagos;
create trigger trg_bloquear_yape before insert on pagos
  for each row execute function bloquear_yape();

-- Verifica (pagos antiguos con Yape, si hay):
select count(*) as pagos_con_yape from pagos where metodo = 'yape';
