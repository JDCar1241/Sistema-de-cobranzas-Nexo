-- =====================================================================
-- 37 · FACTURA PARA PERSONAS NATURALES CON RUC
-- Ejecutar DESPUÉS de 01..36. Se puede ejecutar más de una vez.
--
-- La factura exige que el adquirente tenga RUC (Reglamento de Comprobantes
-- de Pago, art. 4, num. 1.1). Hasta ahora solo las empresas (RUC 20) tenían
-- RUC en Préstamos Castillo. Una persona natural con negocio tiene RUC 10, que SUNAT forma
-- con su DNI: 10 + DNI + dígito verificador (módulo 11).
--
--  * Una persona natural puede registrar su RUC 10; la base exige que sea
--    el de su propio DNI y que el dígito verificador sea correcto.
--  * Factura: solo a clientes con RUC (empresa o persona con RUC 10).
--    Empresa → factura por defecto; persona con RUC → boleta por defecto,
--    factura si la pide. Sin RUC → siempre boleta (aunque pidan factura).
--  * La factura a una persona con RUC lleva su RUC; la boleta, su DNI.
-- =====================================================================

-- ---------- 1. RUC 10 de una persona natural ----------
-- RUC 10 que SUNAT asigna a un DNI: 10 + DNI + dígito verificador (módulo 11)
create or replace function ruc_de_dni(p_dni text) returns text
language plpgsql immutable as $$
declare
  v_base text; v_pesos int[] := array[5,4,3,2,7,6,5,4,3,2]; v_suma int := 0; v_dig int;
begin
  if p_dni is null or p_dni !~ '^[0-9]{8}$' then return null; end if;
  v_base := '10' || p_dni;
  for i in 1..10 loop
    v_suma := v_suma + substr(v_base, i, 1)::int * v_pesos[i];
  end loop;
  v_dig := 11 - (v_suma % 11);
  if v_dig = 10 then v_dig := 0; elsif v_dig = 11 then v_dig := 1; end if;
  return v_base || v_dig;
end $$;

-- El RUC ya no es solo de empresas: 20 para empresas, 10 para personas naturales
alter table clientes drop constraint if exists clientes_ruc_check;
alter table clientes drop constraint if exists clientes_ruc_formato;
alter table clientes add constraint clientes_ruc_formato check (ruc ~ '^(10|20)[0-9]{9}$');

alter table clientes drop constraint if exists cliente_natural_ok;
alter table clientes add constraint cliente_natural_ok check (
  tipo <> 'natural' or (
    dni is not null and nombres is not null and apellidos is not null
    and razon_social is null and representante_id is null
    and (ruc is null or ruc = ruc_de_dni(dni))));

alter table clientes drop constraint if exists cliente_juridica_ok;
alter table clientes add constraint cliente_juridica_ok check (
  tipo <> 'juridica' or (
    ruc ~ '^20' and razon_social is not null and representante_id is not null
    and dni is null and nombres is null and apellidos is null));

-- ---------- 2. Emisión: la factura exige RUC ----------
create or replace function emitir_comprobante(p_pagos uuid[], p_tipo text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_cli clientes%rowtype; v_prestamo uuid; v_fecha date; v_int numeric; v_mora numeric;
  v_tipo text; v_serie text; v_num int; v_grav numeric; v_id uuid; v_con_ruc boolean;
begin
  if p_pagos is null or cardinality(p_pagos) = 0 then return null; end if;
  if exists (select 1 from comprobante_pagos where pago_id = any(p_pagos)) then
    raise exception 'Ese pago ya tiene comprobante';
  end if;
  if (select count(distinct prestamo_id) from pagos where id = any(p_pagos)) <> 1 then
    raise exception 'Un comprobante cubre pagos de un solo préstamo';
  end if;

  select max(prestamo_id::text)::uuid, max(fecha_pago), coalesce(sum(interes), 0), coalesce(sum(mora), 0)
    into v_prestamo, v_fecha, v_int, v_mora
    from pagos where id = any(p_pagos);
  if v_int + v_mora <= 0 then return null; end if;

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
  -- factura → RUC; boleta → DNI de la persona (o RUC de la empresa)
  v_con_ruc := v_tipo = 'factura' or v_cli.tipo = 'juridica';

  -- correlativo sin saltos: el contador queda bloqueado hasta terminar la transacción
  update comprobante_series set ultimo = ultimo + 1 where serie = v_serie returning ultimo into v_num;

  v_grav := round(v_int / 1.18, 2);
  insert into comprobantes (tipo, serie, numero, fecha_emision, prestamo_id, cliente_id,
                            doc_tipo, doc_numero, cliente_nombre, cliente_direccion, sede,
                            interes, gravado, igv, inafecto, total)
  values (v_tipo, v_serie, v_num, v_fecha, v_prestamo, v_cli.id,
          case when v_con_ruc then 'RUC' else 'DNI' end,
          case when v_con_ruc then v_cli.ruc else v_cli.dni end,
          v_cli.nombre_mostrar, v_cli.direccion, v_cli.sede,
          v_int, v_grav, v_int - v_grav, v_mora, v_int + v_mora)
  returning id into v_id;

  insert into comprobante_pagos (comprobante_id, pago_id)
  select v_id, x from unnest(p_pagos) x;
  return v_id;
end $$;

revoke all on function emitir_comprobante(uuid[], text) from public, anon, authenticated;
grant execute on function emitir_comprobante(uuid[], text) to service_role;

-- Pantalla de Pagos: paga una cuota con uno o varios medios y emite UN comprobante.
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

-- ---------- 3. Cobro desde otra sede: también avisa si el cliente tiene RUC ----------
create or replace function prestamo_para_cobro(p_prestamo_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_res jsonb;
begin
  perform exigir_rol('administrador', 'cobranzas');
  select jsonb_build_object(
           'id', v.id, 'codigo', v.codigo, 'cliente', v.cliente, 'cliente_id', v.cliente_id, 'sede', v.sede,
           'saldo_pendiente', v.saldo_pendiente, 'total_a_pagar', v.total_a_pagar,
           'estado_actual', v.estado_actual, 'fecha_otorgamiento', v.fecha_otorgamiento,
           'es_empresa', c.tipo = 'juridica', 'tiene_ruc', c.ruc is not null, 'telefono', c.telefono,
           'ultimo_pago', (select max(fecha_pago) from pagos where prestamo_id = v.id),
           'cuotas', (select coalesce(jsonb_agg(to_jsonb(q) order by q.numero), '[]') from cuotas q where q.prestamo_id = v.id))
    into v_res
    from v_prestamos v join clientes c on c.id = v.cliente_id
   where v.id = p_prestamo_id;
  return v_res;
end $$;

revoke all on function prestamo_para_cobro(uuid) from public, anon;
grant execute on function prestamo_para_cobro(uuid) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select ruc_de_dni('12345678');                          -- 10123456781
--   select count(*) from clientes where tipo = 'natural' and ruc is not null;
--   select conname from pg_constraint where conrelid = 'clientes'::regclass and conname like '%ruc%';
-- =====================================================================
