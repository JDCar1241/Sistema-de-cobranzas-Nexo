-- =====================================================================
-- 42 · RESTAURAR LA EMISIÓN AUTOMÁTICA DE COMPROBANTES
-- Ejecutar DESPUÉS de 01..41 (o de 01..40 si aún no se ejecutó el 41).
-- Se puede ejecutar más de una vez.
--
-- En producción faltaban dos piezas que sí están en el repositorio:
--   * el disparador pagos_emitir_comprobante (31_comprobantes.sql), que emite
--     la boleta o factura de todo pago registrado fuera de la pantalla de Pagos
--     (link de pago, Yape, transferencia);
--   * la versión de pagar_cuota() que emite UN comprobante por operación
--     (37_factura_persona_con_ruc.sql).
-- Sin ellas el pago se guardaba sin comprobante. Este archivo las vuelve a
-- crear tal como están en el repositorio y emite los comprobantes que faltan.
-- =====================================================================

-- ---------- 1. Cada pago nuevo emite su comprobante, salvo que pagar_cuota() los agrupe ----------
create or replace function pagos_emitir_comprobante() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('nexo.agrupar_comprobante', true), '') <> 'si' then
    perform emitir_comprobante(array[new.id], null);
  end if;
  return null;
end $$;

drop trigger if exists pagos_emitir_comprobante on pagos;
create trigger pagos_emitir_comprobante after insert on pagos
  for each row execute function pagos_emitir_comprobante();

revoke all on function pagos_emitir_comprobante() from public, anon, authenticated;

-- ---------- 2. Pantalla de Pagos: paga una cuota con uno o varios medios y emite UN comprobante ----------
-- p_comprobante: para clientes con RUC, 'factura' o 'boleta'; sin RUC se ignora (boleta).
create or replace function pagar_cuota(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb, p_comprobante text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_comp uuid;
begin
  perform set_config('nexo.agrupar_comprobante', 'si', true);
  v_ids := registrar_pago_dividido(p_cuota_id, p_fecha, p_pagos);
  perform set_config('nexo.agrupar_comprobante', '', true);
  -- a un cliente sin RUC siempre boleta, aunque la pantalla mande otra cosa
  v_comp := emitir_comprobante(v_ids,
    case when (select c.ruc from clientes c join prestamos p on p.cliente_id = c.id
                 join cuotas q on q.prestamo_id = p.id where q.id = p_cuota_id) is not null
         then p_comprobante end);
  return jsonb_build_object('pagos', to_jsonb(v_ids), 'comprobante', v_comp);
end $$;

revoke all on function pagar_cuota(uuid, date, jsonb, text) from public, anon;
grant execute on function pagar_cuota(uuid, date, jsonb, text) to authenticated;

-- ---------- 3. Comprobantes que faltan ----------
-- Una operación = los pagos de una misma cuota registrados en la misma transacción
-- (mismo created_at). Se emiten en el orden en que se pagaron.
do $$
declare g record;
begin
  for g in
    select array_agg(p.id order by p.codigo) as ids
      from pagos p
     where not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id)
       and (p.interes > 0 or p.mora > 0 or p.capital > 0)
     group by p.cuota_id, p.created_at
     order by min(p.fecha_pago), min(p.created_at), min(p.codigo)
  loop
    perform emitir_comprobante(g.ids, null);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (todo en una consulta):
--   select (select count(*) from pg_trigger where tgname = 'pagos_emitir_comprobante') as disparador,      -- 1
--          (select prosrc like '%emitir_comprobante%' from pg_proc where proname = 'pagar_cuota') as emite, -- true
--          (select count(*) from pagos p where not exists
--             (select 1 from comprobante_pagos cp where cp.pago_id = p.id)) as pagos_sin_comprobante;      -- 0
-- =====================================================================
