-- =====================================================================
-- 34 · PRÉSTAMOS A CLIENTES DE OTRAS SEDES
-- Ejecutar DESPUÉS de 01..33. Se puede ejecutar más de una vez.
--
-- El asesor (o recepción) puede otorgar un préstamo a un cliente registrado
-- en otra sede, con las mismas reglas: límite diario, tope por cliente,
-- cliente al día y, si los supera, solicitud al gerente.
--
--  1. El préstamo pertenece a la sede del cliente (allí se cobra y se ve en
--     sus listas), pero quien lo otorgó también lo ve: préstamo, cuotas,
--     pagos y contrato. Igual con el cliente de una solicitud que envió.
--  2. buscar_clientes_otras_sedes(): encontrar al cliente por DNI, RUC o nombre.
--  3. cliente_para_prestamo(): sus datos, capital activo y préstamos con
--     atraso, para la pantalla de préstamo nuevo y el contrato previo.
--  4. crear_prestamo() y solicitar_prestamo() ya no exigen que el cliente sea
--     de la sede del usuario.
-- =====================================================================

-- ---------- 1. Quién "atiende" un préstamo o un cliente (amplía 32) ----------
create index if not exists prestamos_created_by_idx on prestamos (created_by);
create index if not exists solicitudes_solicitado_por_idx on solicitudes_prestamo (solicitado_por, cliente_id);

create or replace function atiende_prestamo(p_prestamo uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and rol_actual() is not null
     and (exists (select 1 from prestamos where id = p_prestamo and created_by = auth.uid())   -- lo otorgó (34)
          or (rol_actual()::text in ('administrador', 'cobranzas')                              -- lo cobró (32)
              and (exists (select 1 from pagos where prestamo_id = p_prestamo and registrado_por = auth.uid())
                   or exists (select 1 from enlaces_pago where prestamo_id = p_prestamo and creado_por = auth.uid()))))
$$;

create or replace function atiende_cliente(p_cliente uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from prestamos p where p.cliente_id = p_cliente and atiende_prestamo(p.id))
      or (auth.uid() is not null
          and exists (select 1 from solicitudes_prestamo s
                       where s.cliente_id = p_cliente and s.solicitado_por = auth.uid()))
$$;

-- ---------- 2. Buscar clientes de otras sedes ----------
-- Solo datos para elegirlo (sin teléfono, dirección ni préstamos) y solo al
-- buscar: al menos 2 caracteres del DNI, RUC o nombre.
create or replace function buscar_clientes_otras_sedes(p_texto text)
returns table (id uuid, tipo text, dni text, ruc text, nombre_mostrar text, sede text)
language sql stable security definer set search_path = public as $$
  select c.id, c.tipo::text, c.dni::text, c.ruc::text, c.nombre_mostrar::text, c.sede::text
    from clientes c
   where rol_actual()::text in ('administrador', 'asesor', 'recepcionista')
     and not ve_sede(c.sede)
     and length(trim(coalesce(p_texto, ''))) >= 2
     and (strpos(coalesce(c.dni, ''), trim(p_texto)) > 0
          or strpos(coalesce(c.ruc, ''), trim(p_texto)) > 0
          or strpos(lower(c.nombre_mostrar), lower(trim(p_texto))) > 0)
   order by c.nombre_mostrar
   limit 8
$$;

revoke all on function buscar_clientes_otras_sedes(text) from public, anon;
grant execute on function buscar_clientes_otras_sedes(text) to authenticated;

-- ---------- 3. Datos del cliente para otorgarle un préstamo ----------
create or replace function cliente_para_prestamo(p_cliente_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_res jsonb;
begin
  perform exigir_rol('administrador', 'asesor', 'recepcionista');
  select to_jsonb(c)
         || jsonb_build_object(
              'representantes', (select to_jsonb(r) - 'id' - 'created_at' from representantes r where r.id = c.representante_id),
              'capital_activo', (select coalesce(sum(p.monto_capital), 0) from prestamos p
                                  where p.cliente_id = c.id and p.estado = 'activo'),
              'atrasos', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'codigo', v.codigo,
                                                                      'estado_actual', v.estado_actual) order by v.codigo), '[]')
                            from v_prestamos v
                           where v.cliente_id = c.id and v.estado_actual in ('vencido', 'extrajudicial')))
    into v_res
    from clientes c
   where c.id = p_cliente_id;
  return v_res;
end $$;

revoke all on function cliente_para_prestamo(uuid) from public, anon;
grant execute on function cliente_para_prestamo(uuid) to authenticated;

-- ---------- 4. Otorgar y solicitar: cualquier sede ----------
-- Igual que en 12, sin la regla "El cliente no pertenece a tu sede".
create or replace function crear_prestamo(
  p_cliente_id uuid, p_monto numeric, p_fecha date, p_plazo int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_limite numeric; v_hoy numeric; v_es_asesor boolean;
begin
  perform exigir_rol('administrador', 'asesor', 'recepcionista');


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

revoke all on function crear_prestamo(uuid, numeric, date, int) from public, anon;
grant execute on function crear_prestamo(uuid, numeric, date, int) to authenticated;

-- Igual que en 14, sin la regla de sede.
create or replace function solicitar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_plazo int, p_motivo text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid; v_limite numeric; v_hoy numeric; v_tope numeric; v_activo numeric;
begin
  perform exigir_rol('asesor', 'recepcionista');
  perform validar_condiciones(p_monto, p_plazo);

  if sede_de_cliente(p_cliente_id) is null then
    raise exception 'El cliente no existe';
  end if;
  if nullif(trim(p_motivo), '') is null then
    raise exception 'Explica al gerente el motivo de la solicitud';
  end if;

  select valor into v_limite from configuracion where clave = 'limite_diario_asesor';
  v_hoy := monto_otorgado_hoy(auth.uid());
  select valor into v_tope from configuracion where clave = 'tope_capital_cliente';
  select coalesce(sum(monto_capital), 0) into v_activo
    from prestamos where cliente_id = p_cliente_id and estado = 'activo';

  insert into solicitudes_prestamo (cliente_id, monto, plazo, motivo, solicitado_por,
                                    supera_limite_diario, supera_tope_cliente,
                                    limite_diario, otorgado_hoy, tope_cliente, capital_activo)
  values (p_cliente_id, p_monto, p_plazo, trim(p_motivo), auth.uid(),
          v_limite is not null and v_hoy + p_monto > v_limite,
          v_tope is not null and v_activo + p_monto > v_tope,
          v_limite, v_hoy, v_tope, v_activo)
  returning id into v_id;
  return v_id;
end $$;

revoke all on function solicitar_prestamo(uuid, numeric, int, text) from public, anon;
grant execute on function solicitar_prestamo(uuid, numeric, int, text) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (con un asesor de otra sede):
--   select * from buscar_clientes_otras_sedes('<DNI de un cliente de otra sede>');   -- 1 fila
--   select cliente_para_prestamo('<id>');                                             -- trae capital_activo
-- =====================================================================
