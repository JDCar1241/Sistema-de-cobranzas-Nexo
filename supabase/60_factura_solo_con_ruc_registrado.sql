-- =====================================================================
-- 60 · FACTURA SOLO CON EL RUC REGISTRADO EN LA FICHA
-- Ejecutar DESPUÉS de 01..59. Se puede ejecutar más de una vez.
--
-- Al emitir el comprobante de un pago (44):
--  * Persona sin RUC (al registrarla no se marcó "Tiene RUC"): solo boleta.
--    Ya no se puede dar un RUC en caja para sacar factura.
--  * Persona con RUC: la factura va con el RUC de su ficha; no se puede
--    poner otro.
--  * Empresa (RUC 20): siempre factura con su RUC (56), igual que antes.
-- =====================================================================

create or replace function emitir_comprobante_de_pago(p_pago_id uuid, p_tipo text, p_ruc text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare g pagos%rowtype; v_ids uuid[]; v_cli clientes%rowtype;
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

  select c.* into v_cli from clientes c join prestamos p on p.cliente_id = c.id where p.id = g.prestamo_id;
  if p_tipo = 'factura' and v_cli.tipo = 'natural' then
    if v_cli.ruc is null then
      raise exception 'El cliente no tiene RUC registrado: solo se le puede emitir boleta';
    end if;
    if nullif(btrim(coalesce(p_ruc, '')), '') is not null and btrim(p_ruc) <> v_cli.ruc then
      raise exception 'El RUC no se puede cambiar: la factura va con el RUC de la ficha del cliente (%)', v_cli.ruc;
    end if;
  end if;

  select array_agg(p.id order by p.codigo) into v_ids
    from pagos p
   where p.cuota_id = g.cuota_id and p.created_at = g.created_at
     and not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id);
  return emitir_comprobante(v_ids, p_tipo);
end $$;

revoke all on function emitir_comprobante_de_pago(uuid, text, text) from public, anon;
grant execute on function emitir_comprobante_de_pago(uuid, text, text) to authenticated;

-- Desde otra sede, la pantalla de Pagos también necesita el RUC (solo para mostrarlo)
create or replace function prestamo_para_cobro(p_prestamo_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_res jsonb;
begin
  perform exigir_rol('administrador', 'cobranzas');
  select jsonb_build_object(
           'id', v.id, 'codigo', v.codigo, 'cliente', v.cliente, 'cliente_id', v.cliente_id, 'sede', v.sede,
           'saldo_pendiente', v.saldo_pendiente, 'total_a_pagar', v.total_a_pagar,
           'estado_actual', v.estado_actual, 'fecha_otorgamiento', v.fecha_otorgamiento,
           'es_empresa', c.tipo = 'juridica', 'tiene_ruc', c.ruc is not null, 'ruc', c.ruc, 'telefono', c.telefono,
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
-- VERIFICACIÓN (con un pago de una persona sin RUC):
--   select emitir_comprobante_de_pago('<pago>', 'factura');   -- error: solo boleta
-- =====================================================================
