-- =====================================================================
-- 39 · IGV SOBRE TODA LA CUOTA
-- Ejecutar DESPUÉS de 01..38. Se puede ejecutar más de una vez.
--
-- Decisión del equipo: el IGV (18 %) se calcula sobre todo lo cobrado de la
-- cuota (interés + amortización de capital), no solo sobre el interés.
-- El monto de la cuota no cambia: ya incluye el IGV.
--   valor de venta = (interés + capital) / 1.18
--   IGV            = (interés + capital) − valor de venta
-- La mora sigue como operación inafecta.
-- Nota: para SUNAT la devolución de capital no es una venta y no lleva IGV;
-- con esta regla el IGV declarado es mayor.
--
--  1. comprobantes: gravado + igv = interés + capital.
--  2. emitir_comprobante() calcula el IGV sobre interés + capital.
--  3. Los comprobantes ya emitidos se recalculan (el total no cambia).
-- =====================================================================

-- ---------- 1. Control de montos ----------
alter table comprobantes drop constraint if exists comprobantes_montos_ok;
-- Comprobantes ya emitidos: se recalculan antes de poner el control nuevo (el total no cambia)
alter table comprobantes disable trigger comprobantes_inmutables;
update comprobantes
   set gravado = round((interes + capital) / 1.18, 2),
       igv     = interes + capital - round((interes + capital) / 1.18, 2)
 where gravado + igv <> interes + capital;
alter table comprobantes enable trigger comprobantes_inmutables;

alter table comprobantes add constraint comprobantes_montos_ok check (
  capital >= 0 and gravado + igv = interes + capital and interes + inafecto + capital = total and total > 0);

-- ---------- 2. Emisión ----------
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

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from comprobantes where gravado + igv <> interes + capital;      -- 0
--   select count(*) from comprobantes where interes + inafecto + capital <> total;   -- 0
-- =====================================================================
