-- =====================================================================
-- 14 · POR QUÉ SE PIDE CADA SOLICITUD
-- Al enviar una solicitud se guarda qué límite supera y con qué cifras,
-- para que el gerente lo vea en la pantalla Solicitudes:
--   * supera_limite_diario: el asesor pasaría su límite del día
--   * supera_tope_cliente:  el cliente pasaría el tope de capital activo
-- Las solicitudes anteriores quedan sin este dato (columnas vacías).
-- Requiere 04 y 12. Se puede ejecutar varias veces.
-- =====================================================================

alter table solicitudes_prestamo
  add column if not exists supera_limite_diario boolean,
  add column if not exists supera_tope_cliente  boolean,
  add column if not exists limite_diario        numeric(12,2),   -- límite del asesor ese día
  add column if not exists otorgado_hoy         numeric(12,2),   -- lo que el asesor ya había prestado ese día
  add column if not exists tope_cliente         numeric(12,2),   -- tope por cliente en ese momento
  add column if not exists capital_activo       numeric(12,2);   -- lo que el cliente ya debía de capital

create or replace function solicitar_prestamo(
  p_cliente_id uuid, p_monto numeric, p_plazo int, p_motivo text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid; v_limite numeric; v_hoy numeric; v_tope numeric; v_activo numeric;
begin
  perform exigir_rol('asesor', 'recepcionista');
  perform validar_condiciones(p_monto, p_plazo);

  if sede_de_cliente(p_cliente_id) is null or not ve_sede(sede_de_cliente(p_cliente_id)) then
    raise exception 'El cliente no pertenece a tu sede' using errcode = '42501';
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

-- La vista se rehace para incluir las columnas nuevas
drop view if exists v_solicitudes;
create view v_solicitudes with (security_invoker = true) as
select
  s.*,
  c.nombre_mostrar as cliente, c.tipo as tipo_cliente, c.dni, c.ruc, c.sede,
  nombre_usuario(s.solicitado_por) as solicitante,
  nombre_usuario(s.revisado_por)   as revisor,
  p.codigo as prestamo_codigo
from solicitudes_prestamo s
join clientes c on c.id = s.cliente_id
left join prestamos p on p.id = s.prestamo_id;

grant select on v_solicitudes to authenticated;
revoke all on v_solicitudes from anon;
revoke all on function solicitar_prestamo(uuid, numeric, int, text) from public, anon;
grant execute on function solicitar_prestamo(uuid, numeric, int, text) to authenticated;
