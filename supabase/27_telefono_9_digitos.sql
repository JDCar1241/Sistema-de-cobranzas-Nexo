-- =====================================================================
-- 27 · TELÉFONO DEL CLIENTE: 9 DÍGITOS
-- Ejecutar DESPUÉS de 01..26. Se puede ejecutar más de una vez.
--
-- El sistema es para clientes peruanos: el teléfono de una persona o una
-- empresa tiene exactamente 9 dígitos (p. ej. 987654321). Se guarda solo
-- con dígitos: si llega "987 654 321" o "987-654-321", queda "987654321".
-- Reemplaza la regla de 16 (de 7 a 15 dígitos).
--
-- Clientes ya registrados: los que tienen 9 dígitos con espacios o guiones
-- se limpian solos. Los que no tienen 9 dígitos se conservan, pero al
-- editarlos hay que corregir el teléfono (el aviso al final dice cuántos son).
-- =====================================================================

-- ---------- 1. Guardar solo los dígitos ----------
create or replace function clientes_telefono_digitos() returns trigger
language plpgsql set search_path = public as $$
begin
  new.telefono := nullif(regexp_replace(coalesce(new.telefono, ''), '\D', '', 'g'), '');
  return new;
end $$;

drop trigger if exists clientes_telefono_digitos on clientes;
create trigger clientes_telefono_digitos before insert or update of telefono on clientes
  for each row execute function clientes_telefono_digitos();
revoke all on function clientes_telefono_digitos() from public, anon, authenticated;

-- ---------- 2. Exactamente 9 dígitos ----------
-- not valid: no revisa los clientes antiguos, pero sí todo lo nuevo y cada edición
alter table clientes drop constraint if exists clientes_telefono_obligatorio;
alter table clientes add constraint clientes_telefono_obligatorio
  check (coalesce(telefono, '') ~ '^[0-9]{9}$') not valid;   -- coalesce: sin teléfono también falla

-- ---------- 3. Limpiar los antiguos que ya tienen 9 dígitos ----------
update clientes set telefono = regexp_replace(telefono, '\D', '', 'g')
 where telefono !~ '^[0-9]{9}$'
   and regexp_replace(coalesce(telefono, ''), '\D', '', 'g') ~ '^[0-9]{9}$';

do $$
declare n int;
begin
  select count(*) into n from clientes where telefono is null or telefono !~ '^[0-9]{9}$';
  if n > 0 then
    raise notice '% cliente(s) tienen un teléfono que no es de 9 dígitos: corrígelo al editarlos', n;
  end if;
end $$;

-- Verificación:
--   select dni, ruc, telefono from clientes where telefono is null or telefono !~ '^[0-9]{9}$';   -- los que falta corregir
