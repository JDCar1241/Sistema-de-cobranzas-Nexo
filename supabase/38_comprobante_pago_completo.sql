-- =====================================================================
-- 38 · EL COMPROBANTE LLEVA TODO EL PAGO
-- Ejecutar DESPUÉS de 01..37. Se puede ejecutar más de una vez.
--
-- Decisión del equipo: el importe total de la boleta o factura es todo lo
-- que pagó el cliente, igual que en la constancia:
--   interés (gravado, con IGV) + mora (inafecta) + amortización de capital.
-- La amortización de capital va como una línea inafecta (no lleva IGV).
-- Nota: para SUNAT la devolución del capital no es una venta; aquí se
-- incluye para que el comprobante cuadre con lo pagado.
--
--  1. comprobantes.capital: capital cobrado en la operación.
--     total = interés + mora + capital.
--  2. Todo pago lleva comprobante, aunque solo cubra capital.
--  3. Los comprobantes ya emitidos se completan con su capital, y los pagos
--     que solo cubrían capital reciben su comprobante.
-- =====================================================================

-- ---------- 1. Capital en el comprobante ----------
alter table comprobantes add column if not exists capital numeric(12,2) not null default 0;

-- Quita el control anterior (interés + mora = total) y pone el nuevo
do $$
declare r record;
begin
  for r in select conname from pg_constraint
            where conrelid = 'comprobantes'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%gravado + igv%'
  loop
    execute format('alter table comprobantes drop constraint %I', r.conname);
  end loop;
end $$;
alter table comprobantes add constraint comprobantes_montos_ok check (
  capital >= 0 and gravado + igv = interes and interes + inafecto + capital = total and total > 0);

-- ---------- 2. Emisión: todo el pago ----------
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

  v_grav := round(v_int / 1.18, 2);
  insert into comprobantes (tipo, serie, numero, fecha_emision, prestamo_id, cliente_id,
                            doc_tipo, doc_numero, cliente_nombre, cliente_direccion, sede,
                            interes, gravado, igv, inafecto, capital, total)
  values (v_tipo, v_serie, v_num, v_fecha, v_prestamo, v_cli.id,
          case when v_con_ruc then 'RUC' else 'DNI' end,
          case when v_con_ruc then v_cli.ruc else v_cli.dni end,
          v_cli.nombre_mostrar, v_cli.direccion, v_cli.sede,
          v_int, v_grav, v_int - v_grav, v_mora, v_cap, v_int + v_mora + v_cap)
  returning id into v_id;

  insert into comprobante_pagos (comprobante_id, pago_id)
  select v_id, x from unnest(p_pagos) x;
  return v_id;
end $$;

revoke all on function emitir_comprobante(uuid[], text) from public, anon, authenticated;
grant execute on function emitir_comprobante(uuid[], text) to service_role;

-- ---------- 3. Comprobantes ya emitidos y pagos sin comprobante ----------
-- Los comprobantes son inmutables: se levanta la protección solo para agregarles su capital
do $$
begin
  if exists (select 1 from comprobantes c
              where c.capital = 0
                and exists (select 1 from comprobante_pagos cp join pagos p on p.id = cp.pago_id
                             where cp.comprobante_id = c.id and p.capital > 0)) then
    alter table comprobantes disable trigger comprobantes_inmutables;
    update comprobantes c
       set capital = x.cap, total = c.interes + c.inafecto + x.cap
      from (select cp.comprobante_id, sum(p.capital) as cap
              from comprobante_pagos cp join pagos p on p.id = cp.pago_id
             group by cp.comprobante_id) x
     where x.comprobante_id = c.id and c.capital = 0 and x.cap > 0;
    alter table comprobantes enable trigger comprobantes_inmutables;
  end if;
end $$;

-- Pagos que solo cubrían capital (antes no llevaban comprobante), en el orden en que se pagaron
do $$
declare g record;
begin
  for g in
    select array_agg(p.id order by p.codigo) as ids
      from pagos p
     where not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id)
       and p.importe + p.mora > 0
     group by p.cuota_id, p.created_at
     order by min(p.fecha_pago), min(p.created_at), min(p.codigo)
  loop
    perform emitir_comprobante(g.ids, null);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from comprobantes where interes + inafecto + capital <> total;   -- 0
--   select count(*) from pagos p where not exists
--     (select 1 from comprobante_pagos cp where cp.pago_id = p.id);                   -- 0
-- =====================================================================
