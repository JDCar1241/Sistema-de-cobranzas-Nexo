-- =====================================================================
-- 26 · SIN PRÉSTAMO NUEVO SI EL CLIENTE TIENE ATRASOS · "COBRANZA JUDICIAL"
-- Ejecutar DESPUÉS de 01..25. Se puede ejecutar más de una vez.
--
--  * Un cliente con un préstamo vencido (alguna cuota impaga después de su
--    vencimiento) o en cobranza judicial no recibe otro préstamo hasta
--    ponerse al día. Vale para todas las vías: registro directo, solicitud
--    al gerente y aprobación de una solicitud ya enviada.
--  * La fecha de otorgamiento no tiene restricción: puede ser pasada,
--    futura o anterior al registro del cliente (se necesita para pruebas).
--  * Lo que antes se mostraba como "cobranza extrajudicial" ahora dice
--    "cobranza judicial". Solo cambia el texto que ve el usuario: los
--    nombres internos (estado_actual = 'extrajudicial', es_extrajudicial,
--    fecha_extrajudicial) se mantienen para no romper vistas ni pantallas.
-- =====================================================================

-- ---------- 1. Préstamos con atraso de un cliente ----------
-- Códigos de sus préstamos con cuotas vencidas a hoy (null si está al día).
-- Un préstamo en cobranza judicial siempre tiene cuotas vencidas.
create or replace function prestamos_con_atraso(p_cliente_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select string_agg(p.codigo, ', ' order by p.codigo)
    from prestamos p
   where p.cliente_id = p_cliente_id and p.estado = 'activo'
     and exists (select 1 from cuotas q
                  where q.prestamo_id = p.id and q.saldo > 0 and q.fecha_vencimiento < hoy())
$$;

create or replace function exigir_cliente_al_dia(p_cliente_id uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_codigos text;
begin
  v_codigos := prestamos_con_atraso(p_cliente_id);
  if v_codigos is not null then
    raise exception 'El cliente tiene préstamos con cuotas vencidas o en cobranza judicial (%). Debe ponerse al día antes de recibir otro préstamo.', v_codigos
      using hint = 'CLIENTE_CON_ATRASO';
  end if;
end $$;

-- ---------- 2. Préstamos nuevos ----------
-- Trigger: cubre crear_prestamo, la aprobación de solicitudes y cualquier otra vía
create or replace function prestamos_validar_nuevo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_cliente_al_dia(new.cliente_id);
  return new;
end $$;

drop trigger if exists prestamos_validar_nuevo on prestamos;
create trigger prestamos_validar_nuevo before insert on prestamos
  for each row execute function prestamos_validar_nuevo();

-- ---------- 3. Solicitudes al gerente ----------
-- No se envía una solicitud que no se podría aprobar
create or replace function solicitudes_validar_nueva() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform exigir_cliente_al_dia(new.cliente_id);
  return new;
end $$;

drop trigger if exists solicitudes_validar_nueva on solicitudes_prestamo;
create trigger solicitudes_validar_nueva before insert on solicitudes_prestamo
  for each row execute function solicitudes_validar_nueva();

-- Solo el backend y los triggers usan estas funciones; la pantalla consulta v_prestamos
revoke all on function prestamos_con_atraso(uuid) from public, anon, authenticated;
revoke all on function exigir_cliente_al_dia(uuid) from public, anon, authenticated;
revoke all on function prestamos_validar_nuevo() from public, anon, authenticated;
revoke all on function solicitudes_validar_nueva() from public, anon, authenticated;

-- ---------- 4. "Cobranza extrajudicial" → "cobranza judicial" ----------
-- Los mensajes están dentro de funciones de 20 y 21 (registrar_pago,
-- simular_adelanto, registrar_pago_en_linea, el trigger de cuotas...) y 25.
-- En vez de copiar cada función entera, se reescribe su texto aquí.
do $$
declare r record;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosrc like '%cobranza extrajudicial%' loop
    execute replace(pg_get_functiondef(r.oid), 'cobranza extrajudicial', 'cobranza judicial');
  end loop;
end $$;

-- Descripción de la configuración del abono mínimo (25)
update configuracion set descripcion = replace(descripcion, 'para extrajudicial', 'para cobranza judicial')
 where descripcion like '%para extrajudicial%';

-- Notas ya guardadas en links y pagos por revisar
update enlaces_pago set nota = replace(nota, 'cobranza extrajudicial', 'cobranza judicial')
 where nota like '%cobranza extrajudicial%';
update pagos_mercado_pago set nota = replace(nota, 'cobranza extrajudicial', 'cobranza judicial')
 where nota like '%cobranza extrajudicial%';

-- Verificación:
--   select count(*) from pg_proc where prosrc like '%cobranza extrajudicial%';   -- 0
--   select tgname from pg_trigger where tgname in ('prestamos_validar_nuevo', 'solicitudes_validar_nueva');  -- 2 filas
