-- =====================================================================
-- 44 · EL CLIENTE ELIGE BOLETA O FACTURA DESPUÉS DE PAGAR
-- Ejecutar DESPUÉS de 01..43. Se puede ejecutar más de una vez.
--
-- Se cobra primero y, en caja, el cliente pide boleta o factura:
--   * Empresa: la factura lleva el RUC de la empresa.
--   * Persona natural: para factura da su RUC 10; se valida y queda en su
--     ficha (registrar_ruc_para_factura, 40_validar_ruc_factura.sql).
--   * Si no elige en ese momento, el pago queda "sin comprobante" y se emite
--     después desde el historial de pagos.
-- Emitido el comprobante, la pantalla lo envía a SUNAT (41 y 43).
--
--  1. Registrar un pago ya no emite el comprobante: se quita el disparador
--     que 42 volvió a crear y pagar_cuota ya no lo emite.
--  2. emitir_comprobante(): la de 39 (por si una versión anterior de este
--     archivo la había cambiado).
--  3. emitir_comprobante_de_pago(): la llama la pantalla; emite UN
--     comprobante para la operación del pago (todos sus medios).
-- =====================================================================

-- ---------- 1. El pago ya no emite el comprobante solo ----------
drop trigger if exists pagos_emitir_comprobante on pagos;

create or replace function pagar_cuota(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb, p_comprobante text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ids uuid[];
begin
  -- p_comprobante se mantiene por compatibilidad: el comprobante se pide después (44)
  v_ids := registrar_pago_dividido(p_cuota_id, p_fecha, p_pagos);
  return jsonb_build_object('pagos', to_jsonb(v_ids), 'comprobante', null);
end $$;

revoke all on function pagar_cuota(uuid, date, jsonb, text) from public, anon;
grant execute on function pagar_cuota(uuid, date, jsonb, text) to authenticated;

-- ---------- 2. Emisión: la de 39 ----------
-- Una versión anterior de este archivo (numerada 40) la cambiaba por una de 3 parámetros
drop function if exists emitir_comprobante(uuid[], text, text);
create or replace function emitir_comprobante(p_pagos uuid[], p_tipo text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_cli clientes%rowtype; v_prestamo uuid; v_fecha date; v_int numeric; v_mora numeric; v_cap numeric;
  v_tipo text; v_serie text; v_num int; v_grav numeric; v_id uuid; v_con_ruc boolean;
begin
  if p_pagos is null or cardinality(p_pagos) = 0 then return null; end if;
  if exists (select 1 from comprobante_pagos where pago_id = any(p_pagos)) then
    raise exception 'Ese pago ya tiene comprobante';
  end if;
  if (select count(distinct prestamo_id) from pagos where id = any(p_pagos)) <> 1 then
    raise exception 'Un comprobante cubre pagos de un solo préstamo';
  end if;

  select max(prestamo_id::text)::uuid, max(fecha_pago),
         coalesce(sum(interes), 0), coalesce(sum(mora), 0), coalesce(sum(capital), 0)
    into v_prestamo, v_fecha, v_int, v_mora, v_cap
    from pagos where id = any(p_pagos);
  if v_int + v_mora + v_cap <= 0 then return null; end if;

  select c.* into v_cli from clientes c join prestamos p on p.cliente_id = c.id where p.id = v_prestamo;
  if v_cli.tipo = 'juridica' then
    v_tipo := coalesce(nullif(p_tipo, ''), 'factura');
  else
    v_tipo := coalesce(nullif(p_tipo, ''), 'boleta');
  end if;
  if v_tipo not in ('boleta', 'factura') then
    raise exception 'Tipo de comprobante no válido: usa boleta o factura';
  end if;
  if v_tipo = 'factura' and v_cli.ruc is null then
    raise exception 'La factura exige RUC: registra el RUC del cliente o emite boleta';
  end if;
  v_serie := case v_tipo when 'boleta' then 'B001' else 'F001' end;
  v_con_ruc := v_tipo = 'factura' or v_cli.tipo = 'juridica';

  -- correlativo sin saltos: el contador queda bloqueado hasta terminar la transacción
  update comprobante_series set ultimo = ultimo + 1 where serie = v_serie returning ultimo into v_num;

  -- IGV sobre toda la cuota cobrada (interés + capital); la mora queda inafecta
  v_grav := round((v_int + v_cap) / 1.18, 2);
  insert into comprobantes (tipo, serie, numero, fecha_emision, prestamo_id, cliente_id,
                            doc_tipo, doc_numero, cliente_nombre, cliente_direccion, sede,
                            interes, gravado, igv, inafecto, capital, total)
  values (v_tipo, v_serie, v_num, v_fecha, v_prestamo, v_cli.id,
          case when v_con_ruc then 'RUC' else 'DNI' end,
          case when v_con_ruc then v_cli.ruc else v_cli.dni end,
          v_cli.nombre_mostrar, v_cli.direccion, v_cli.sede,
          v_int, v_grav, v_int + v_cap - v_grav, v_mora, v_cap, v_int + v_mora + v_cap)
  returning id into v_id;

  insert into comprobante_pagos (comprobante_id, pago_id)
  select v_id, x from unnest(p_pagos) x;
  return v_id;
end $$;

revoke all on function emitir_comprobante(uuid[], text) from public, anon, authenticated;
grant execute on function emitir_comprobante(uuid[], text) to service_role;

-- ---------- 3. El cajero emite la boleta o factura que pide el cliente ----------
-- Una operación = los pagos de la misma cuota registrados juntos (varios medios):
-- llevan un solo comprobante.
create or replace function emitir_comprobante_de_pago(p_pago_id uuid, p_tipo text, p_ruc text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare g pagos%rowtype; v_ids uuid[]; v_tipo_cli text;
begin
  perform exigir_rol('administrador', 'cobranzas');
  if p_tipo is null or p_tipo not in ('boleta', 'factura') then
    raise exception 'Elige boleta o factura';
  end if;
  select * into g from pagos where id = p_pago_id;
  if not found then raise exception 'El pago no existe'; end if;
  if not ve_prestamo(g.prestamo_id) then
    raise exception 'El pago no es de tu sede' using errcode = '42501';
  end if;
  if exists (select 1 from comprobante_pagos where pago_id = p_pago_id) then
    raise exception 'Este pago ya tiene comprobante';
  end if;

  -- Factura a una persona natural: valida su RUC 10 y lo guarda en su ficha (40)
  select c.tipo into v_tipo_cli from clientes c join prestamos p on p.cliente_id = c.id where p.id = g.prestamo_id;
  if p_tipo = 'factura' and v_tipo_cli = 'natural' and nullif(btrim(coalesce(p_ruc, '')), '') is not null then
    perform registrar_ruc_para_factura(g.prestamo_id, p_ruc);
  end if;

  select array_agg(p.id order by p.codigo) into v_ids
    from pagos p
   where p.cuota_id = g.cuota_id and p.created_at = g.created_at
     and not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id);
  return emitir_comprobante(v_ids, p_tipo);
end $$;

revoke all on function emitir_comprobante_de_pago(uuid, text, text) from public, anon;
grant execute on function emitir_comprobante_de_pago(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select tgname from pg_trigger where tgname = 'pagos_emitir_comprobante';   -- 0 filas
--   select emitir_comprobante_de_pago('<id de un pago sin comprobante>', 'boleta');
-- =====================================================================
