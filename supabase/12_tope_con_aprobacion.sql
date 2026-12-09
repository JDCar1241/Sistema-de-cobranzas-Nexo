-- =====================================================================
-- 12 · TOPE POR CLIENTE CON APROBACIÓN DEL GERENTE
-- El tope de capital activo por cliente (S/ 10 000) se mantiene, pero ya
-- no es un bloqueo absoluto: si el cliente necesita más, el asesor envía
-- una solicitud y el gerente (o el administrador) la aprueba.
--   - Asesor/recepción: si supera su límite diario o el tope del cliente,
--     crear_prestamo lo rechaza y la pantalla ofrece enviar la solicitud.
--   - Administrador: puede superar el tope directamente (él mismo aprueba).
--   - Al aprobar una solicitud, el préstamo se crea aunque supere el tope.
-- Requiere 04. Se puede ejecutar varias veces.
-- =====================================================================

drop function if exists insertar_prestamo(uuid, numeric, date, int, uuid);

-- Interna: guarda el préstamo y su cronograma. p_validar_tope = false
-- cuando el préstamo ya está autorizado (administrador o solicitud aprobada).
create or replace function insertar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int, p_creador uuid,
  p_validar_tope boolean
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tasa numeric; v_tope numeric; v_activo numeric; v_total numeric; v_id uuid;
begin
  perform validar_condiciones(p_monto, p_plazo);
  if p_fecha is null then
    raise exception 'La fecha de otorgamiento es obligatoria';
  end if;

  select valor into v_tasa from configuracion where clave = 'tasa_interes_pct';
  select valor into v_tope from configuracion where clave = 'tope_capital_cliente';

  -- bloquea al cliente para evitar dos préstamos simultáneos que superen el tope
  perform 1 from clientes where id = p_cliente_id for update;
  if not found then raise exception 'El cliente no existe'; end if;

  if p_validar_tope then
    select coalesce(sum(monto_capital), 0) into v_activo
      from prestamos where cliente_id = p_cliente_id and estado = 'activo';
    if v_activo + p_monto > v_tope then
      raise exception 'Supera el tope de S/ % por cliente. Capital activo: S/ %. Disponible: S/ %. Puedes enviar una solicitud de aprobación al gerente.',
        v_tope, v_activo, greatest(v_tope - v_activo, 0)
        using hint = 'TOPE_CLIENTE';
    end if;
  end if;

  select sum(c.monto) into v_total from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  insert into prestamos (cliente_id, monto_capital, tasa_interes_pct, monto_interes,
                         total_a_pagar, plazo_meses, fecha_otorgamiento, saldo_pendiente, created_by)
  values (p_cliente_id, p_monto, v_tasa, v_total - p_monto, v_total, p_plazo, p_fecha, v_total, p_creador)
  returning id into v_id;

  insert into cuotas (prestamo_id, numero, fecha_vencimiento, monto)
  select v_id, c.numero, c.fecha_vencimiento, c.monto
    from cronograma(p_monto, p_plazo, p_fecha, v_tasa) c;

  return v_id;
end $$;

-- HU03: crea el préstamo y su cronograma (misma firma que antes)
create or replace function crear_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_limite numeric; v_hoy numeric; v_es_asesor boolean;
begin
  perform exigir_rol('administrador', 'asesor', 'recepcionista');

  if not ve_sede(sede_de_cliente(p_cliente_id)) then
    raise exception 'El cliente no pertenece a tu sede' using errcode = '42501';
  end if;

  v_es_asesor := rol_actual()::text in ('asesor', 'recepcionista');
  if v_es_asesor then
    -- un préstamo a la vez por asesor, para que dos envíos simultáneos no superen el límite
    perform pg_advisory_xact_lock(hashtext('limite_diario:' || auth.uid()::text));
    select valor into v_limite from configuracion where clave = 'limite_diario_asesor';
    v_hoy := monto_otorgado_hoy(auth.uid());
    if v_limite is not null and v_hoy + p_monto > v_limite then
      raise exception 'Supera tu límite diario de S/ %. Ya otorgaste hoy S/ %. Puedes enviar una solicitud de aprobación al gerente.',
        v_limite, v_hoy
        using hint = 'LIMITE_DIARIO';
    end if;
  end if;

  -- el administrador puede autorizar por sí mismo un préstamo sobre el tope
  return insertar_prestamo(p_cliente_id, p_monto, p_fecha, p_plazo, auth.uid(), v_es_asesor);
end $$;

-- El asesor pide autorizar un préstamo que supera su límite del día
-- o el tope del cliente
create or replace function solicitar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_plazo int, p_motivo text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform exigir_rol('asesor', 'recepcionista');
  perform validar_condiciones(p_monto, p_plazo);

  if sede_de_cliente(p_cliente_id) is null or not ve_sede(sede_de_cliente(p_cliente_id)) then
    raise exception 'El cliente no pertenece a tu sede' using errcode = '42501';
  end if;
  if nullif(trim(p_motivo), '') is null then
    raise exception 'Explica al gerente el motivo de la solicitud';
  end if;

  insert into solicitudes_prestamo (cliente_id, monto, plazo, motivo, solicitado_por)
  values (p_cliente_id, p_monto, p_plazo, trim(p_motivo), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- El gerente (o administrador) aprueba o rechaza.
-- Al aprobar, el préstamo se crea con fecha de hoy, a nombre del asesor que lo
-- pidió y aunque supere el tope del cliente (la aprobación lo autoriza).
create or replace function resolver_solicitud(
  p_id uuid, p_aprobar boolean, p_respuesta text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_s solicitudes_prestamo%rowtype; v_prestamo uuid;
begin
  perform exigir_rol('gerente', 'administrador');
  if p_aprobar is null then raise exception 'Indica si apruebas o rechazas la solicitud'; end if;

  select * into v_s from solicitudes_prestamo where id = p_id for update;
  if not found then raise exception 'La solicitud no existe'; end if;
  if v_s.estado <> 'pendiente' then raise exception 'La solicitud ya fue resuelta'; end if;

  if p_aprobar then
    v_prestamo := insertar_prestamo(v_s.cliente_id, v_s.monto, hoy(), v_s.plazo, v_s.solicitado_por, false);
  end if;

  update solicitudes_prestamo
     set estado       = case when p_aprobar then 'aprobada' else 'rechazada' end::estado_solicitud,
         revisado_por = auth.uid(),
         revisado_at  = now(),
         respuesta    = nullif(trim(p_respuesta), ''),
         prestamo_id  = v_prestamo
   where id = p_id;

  return v_prestamo;
end $$;

-- insertar_prestamo es interna: nadie la llama directamente
revoke all on function insertar_prestamo(uuid, numeric, date, int, uuid, boolean) from public, anon, authenticated;
revoke all on function crear_prestamo(uuid, numeric, date, int)      from public, anon;
revoke all on function solicitar_prestamo(uuid, numeric, int, text)  from public, anon;
revoke all on function resolver_solicitud(uuid, boolean, text)       from public, anon;
grant execute on function crear_prestamo(uuid, numeric, date, int)     to authenticated;
grant execute on function solicitar_prestamo(uuid, numeric, int, text) to authenticated;
grant execute on function resolver_solicitud(uuid, boolean, text)      to authenticated;
