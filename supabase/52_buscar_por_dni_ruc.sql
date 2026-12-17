-- =====================================================================
-- 52 · BUSCAR PRÉSTAMOS DE OTRAS SEDES TAMBIÉN POR DNI O RUC
-- Ejecutar DESPUÉS de 01..51. Se puede ejecutar más de una vez.
--
-- Requerimiento 1: los préstamos de clientes de otras sedes no se listan,
-- pero se encuentran al buscarlos. El buscador del Inicio y de Préstamos
-- acepta nombre, código, DNI o RUC; aquí se agrega el DNI y el RUC a la
-- búsqueda en otras sedes (24). Lo demás no cambia.
-- =====================================================================

create or replace function buscar_prestamos_otras_sedes(p_texto text)
returns table (
  id uuid, codigo text, cliente text, sede text, fecha_otorgamiento date, plazo_meses int,
  monto_capital numeric, total_a_pagar numeric, saldo_pendiente numeric, saldo_vencido numeric,
  mora_pendiente numeric, primer_vencimiento_pendiente date, estado_actual text,
  cuotas_vencidas bigint, fecha_extrajudicial date
)
language sql stable security definer set search_path = public as $$
  select v.id, v.codigo::text, v.cliente::text, v.sede::text, v.fecha_otorgamiento, v.plazo_meses::int,
         v.monto_capital::numeric, v.total_a_pagar::numeric, v.saldo_pendiente::numeric, v.saldo_vencido::numeric,
         v.mora_pendiente::numeric, v.primer_vencimiento_pendiente, v.estado_actual::text,
         v.cuotas_vencidas::bigint, v.fecha_extrajudicial
    from v_prestamos v
    join clientes c on c.id = v.cliente_id
   where rol_actual() is not null
     and not ve_sede(v.sede)
     and length(trim(coalesce(p_texto, ''))) >= 2
     and (strpos(lower(v.codigo), lower(trim(p_texto))) > 0
          or strpos(lower(v.cliente), lower(trim(p_texto))) > 0
          or (trim(p_texto) ~ '^\d{3,11}$'
              and (strpos(coalesce(c.dni, ''), trim(p_texto)) > 0
                   or strpos(coalesce(c.ruc, ''), trim(p_texto)) > 0)))
   order by v.codigo
   limit 20
$$;

revoke all on function buscar_prestamos_otras_sedes(text) from public, anon;
grant execute on function buscar_prestamos_otras_sedes(text) to authenticated;

notify pgrst, 'reload schema';
