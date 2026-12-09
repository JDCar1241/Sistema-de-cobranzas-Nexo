-- =====================================================================
-- 17 · RECHAZAR UNA SOLICITUD EXIGE MOTIVO
-- La pantalla ya lo pedía; ahora también la base de datos.
-- Requiere 12. Se puede ejecutar varias veces.
-- =====================================================================

create or replace function resolver_solicitud(
  p_id uuid, p_aprobar boolean, p_respuesta text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_s solicitudes_prestamo%rowtype; v_prestamo uuid;
begin
  perform exigir_rol('gerente', 'administrador');
  if p_aprobar is null then raise exception 'Indica si apruebas o rechazas la solicitud'; end if;
  if not p_aprobar and coalesce(trim(p_respuesta), '') = '' then
    raise exception 'Indica el motivo del rechazo';
  end if;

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

revoke all on function resolver_solicitud(uuid, boolean, text) from public, anon;
grant execute on function resolver_solicitud(uuid, boolean, text) to authenticated;
