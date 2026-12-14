-- =====================================================================
-- 32 · COBRAR PRÉSTAMOS DE OTRAS SEDES
-- Ejecutar DESPUÉS de 01..31. Se puede ejecutar más de una vez.
--
-- El cliente puede pagar su cuota en cualquier sede. Quien cobra
-- (administrador o cobranzas) busca el préstamo en "Pagos", aunque sea de
-- otra sede, y lo cobra con efectivo, Yape o transferencia.
--
--  1. "Atender" un préstamo = haberle registrado un pago o generado un link
--     de cobro. Quien lo atiende ve ese préstamo (cliente, cuotas, pagos y
--     comprobantes), para imprimir la constancia y el comprobante. Los
--     demás préstamos de otras sedes siguen protegidos, como en 24.
--  2. prestamo_para_cobro(): lo que la pantalla de Pagos necesita para
--     cobrar un préstamo de otra sede (sin abrir su detalle).
--  3. mora_de_cuota() se calcula aunque la cuota sea de otra sede.
--  4. registrar_pago() ya no exige que el préstamo sea de la sede del usuario.
-- =====================================================================

-- ---------- 1. Préstamos que atendió el usuario ----------
create index if not exists pagos_registrado_por_idx on pagos (registrado_por, prestamo_id);
create index if not exists enlaces_pago_creado_por_idx on enlaces_pago (creado_por, prestamo_id);

create or replace function atiende_prestamo(p_prestamo uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and rol_actual()::text in ('administrador', 'cobranzas')
     and (exists (select 1 from pagos where prestamo_id = p_prestamo and registrado_por = auth.uid())
          or exists (select 1 from enlaces_pago where prestamo_id = p_prestamo and creado_por = auth.uid()))
$$;

create or replace function atiende_cliente(p_cliente uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from prestamos p where p.cliente_id = p_cliente and atiende_prestamo(p.id))
$$;

-- Préstamo visible: de su sede o atendido por el usuario
create or replace function ve_prestamo(p_prestamo uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select ve_sede(sede_de_prestamo(p_prestamo)) or atiende_prestamo(p_prestamo)
$$;

-- Lectura (mismas reglas de 04, 06 y 31, más lo atendido)
drop policy if exists cli_select on clientes;
create policy cli_select on clientes for select to authenticated
  using (ve_sede(sede) or atiende_cliente(id));

drop policy if exists pre_select on prestamos;
create policy pre_select on prestamos for select to authenticated
  using (ve_sede(sede_de_cliente(cliente_id)) or atiende_prestamo(id));

drop policy if exists cuo_select on cuotas;
create policy cuo_select on cuotas for select to authenticated
  using (ve_prestamo(prestamo_id));

drop policy if exists pag_select on pagos;
create policy pag_select on pagos for select to authenticated
  using (ve_prestamo(prestamo_id));

drop policy if exists enlaces_pago_select on enlaces_pago;
create policy enlaces_pago_select on enlaces_pago for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'cobranzas')
         and ve_prestamo(prestamo_id));

drop policy if exists comprobantes_select on comprobantes;
create policy comprobantes_select on comprobantes for select to authenticated
  using (ve_prestamo(prestamo_id));
drop policy if exists comprobante_pagos_select on comprobante_pagos;
create policy comprobante_pagos_select on comprobante_pagos for select to authenticated
  using (exists (select 1 from comprobantes c where c.id = comprobante_id and ve_prestamo(c.prestamo_id)));

-- El envío del link por WhatsApp queda registrado aunque el cliente sea de otra sede
drop policy if exists not_select on notificaciones;
create policy not_select on notificaciones for select to authenticated
  using (ve_sede(sede_de_cliente(cliente_id))
         or (prestamo_id is not null and atiende_prestamo(prestamo_id)));
drop policy if exists not_insert on notificaciones;
create policy not_insert on notificaciones for insert to authenticated
  with check (rol_actual()::text in ('administrador', 'cobranzas')
              and (ve_sede(sede_de_cliente(cliente_id))
                   or (prestamo_id is not null and atiende_prestamo(prestamo_id)
                       and cliente_id = (select cliente_id from prestamos where id = prestamo_id)))
              and registrado_por = auth.uid());

-- ---------- 2. Datos para cobrar un préstamo de otra sede ----------
create or replace function prestamo_para_cobro(p_prestamo_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_res jsonb;
begin
  perform exigir_rol('administrador', 'cobranzas');
  select jsonb_build_object(
           'id', v.id, 'codigo', v.codigo, 'cliente', v.cliente, 'cliente_id', v.cliente_id, 'sede', v.sede,
           'saldo_pendiente', v.saldo_pendiente, 'total_a_pagar', v.total_a_pagar,
           'estado_actual', v.estado_actual, 'fecha_otorgamiento', v.fecha_otorgamiento,
           'es_empresa', c.tipo = 'juridica', 'telefono', c.telefono,
           'ultimo_pago', (select max(fecha_pago) from pagos where prestamo_id = v.id),
           'cuotas', (select coalesce(jsonb_agg(to_jsonb(q) order by q.numero), '[]') from cuotas q where q.prestamo_id = v.id))
    into v_res
    from v_prestamos v join clientes c on c.id = v.cliente_id
   where v.id = p_prestamo_id;
  return v_res;
end $$;

revoke all on function prestamo_para_cobro(uuid) from public, anon;
grant execute on function prestamo_para_cobro(uuid) to authenticated;

-- ---------- 3. Mora de una cuota de cualquier sede ----------
-- La pantalla de Pagos la pide por el id de la cuota (24 y 30): sin esto, una
-- cuota de otra sede saldría sin mora.
alter function mora_de_cuota(uuid, date) security definer;

-- ---------- 4. Registrar un pago en caja: cualquier sede ----------
-- Igual que en 21, sin la regla "El préstamo no pertenece a tu sede".
create or replace function registrar_pago(
  p_cuota_id uuid, p_importe numeric, p_fecha date, p_metodo metodo_pago,
  p_referencia text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c cuotas%rowtype; v_p prestamos%rowtype; v_antigua uuid; v_ultimo date;
  v_saldo_cuota numeric; v_saldo_prestamo numeric; v_pago_id uuid;
  v_ref text := nullif(trim(p_referencia), '');
  v_mora numeric; v_mora_pagada numeric; v_a_cuota numeric;
begin
  perform exigir_rol('administrador', 'cobranzas');

  if p_importe is null or p_importe <= 0 then
    raise exception 'El importe debe ser mayor que cero';
  end if;
  if p_importe <> round(p_importe, 2) then
    raise exception 'El importe admite hasta 2 decimales';
  end if;
  if p_fecha is null or p_metodo is null then
    raise exception 'La fecha y el medio de pago son obligatorios';
  end if;
  if p_metodo::text = 'mercado_pago' then
    raise exception 'Los pagos de Mercado Pago se registran solos al pagar el link';
  end if;
  if p_metodo::text not in ('efectivo', 'transferencia', 'yape') then
    raise exception 'Medio de pago no aceptado. Usa efectivo, transferencia o Yape';
  end if;
  if p_metodo::text in ('transferencia', 'yape') and (v_ref is null or length(v_ref) < 3) then
    raise exception 'Indica el número de operación del %', case when p_metodo::text = 'yape' then 'Yape' else 'la transferencia' end;
  end if;
  if p_fecha > hoy() then
    raise exception 'La fecha de pago no puede ser futura';
  end if;

  select * into v_c from cuotas where id = p_cuota_id for update;
  if not found then raise exception 'La cuota no existe'; end if;

  select * into v_p from prestamos where id = v_c.prestamo_id for update;
  if v_p.estado = 'cancelado' then raise exception 'El préstamo ya está cancelado'; end if;
  if es_extrajudicial(v_p.id) then
    raise exception 'El préstamo está en cobranza judicial (1 año sin pagos): ya no se pueden registrar pagos';
  end if;
  if v_c.saldo <= 0 then raise exception 'La cuota ya está pagada'; end if;

  if p_fecha < v_p.fecha_otorgamiento then
    raise exception 'La fecha de pago no puede ser anterior al préstamo (%)',
      to_char(v_p.fecha_otorgamiento, 'DD/MM/YYYY');
  end if;
  select max(fecha_pago) into v_ultimo from pagos where prestamo_id = v_p.id;
  if v_ultimo is not null and p_fecha < v_ultimo then
    raise exception 'La fecha de pago no puede ser anterior al último pago (%)',
      to_char(v_ultimo, 'DD/MM/YYYY');
  end if;

  select id into v_antigua from cuotas
   where prestamo_id = v_c.prestamo_id and saldo > 0
   order by numero limit 1;
  if v_antigua <> v_c.id then
    raise exception 'Debe pagarse primero la cuota más antigua pendiente';
  end if;

  -- Lo recibido cubre primero la mora a la fecha del pago; el resto va a la cuota
  v_mora := mora_pendiente(v_c.id, p_fecha);
  if p_importe > v_c.saldo + v_mora then
    if v_mora > 0 then
      raise exception 'El importe supera el saldo de la cuota más la mora (S/ % + S/ % de mora = S/ %)',
        v_c.saldo, v_mora, v_c.saldo + v_mora;
    end if;
    raise exception 'El importe supera el saldo de la cuota (S/ %)', v_c.saldo;
  end if;
  v_mora_pagada := least(p_importe, v_mora);
  v_a_cuota := p_importe - v_mora_pagada;
  if v_a_cuota <= 0 then
    raise exception 'El importe solo cubre la mora (S/ %): debe cubrir la mora y al menos parte de la cuota', v_mora;
  end if;

  v_saldo_cuota    := v_c.saldo - v_a_cuota;
  v_saldo_prestamo := v_p.saldo_pendiente - v_a_cuota;

  update cuotas set monto_pagado = monto_pagado + v_a_cuota where id = v_c.id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0
                       then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos (cuota_id, prestamo_id, importe, mora, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, referencia)
  values (v_c.id, v_p.id, v_a_cuota, v_mora_pagada, p_fecha, p_metodo,
          v_saldo_cuota, v_saldo_prestamo, v_ref)
  returning id into v_pago_id;

  return v_pago_id;
end $$;

revoke all on function registrar_pago(uuid, numeric, date, metodo_pago, text) from public, anon;
grant execute on function registrar_pago(uuid, numeric, date, metodo_pago, text) to authenticated;

-- ---------- 5. Permisos de las funciones internas ----------
revoke all on function atiende_prestamo(uuid) from public, anon;
revoke all on function atiende_cliente(uuid) from public, anon;
revoke all on function ve_prestamo(uuid) from public, anon;
grant execute on function atiende_prestamo(uuid), atiende_cliente(uuid), ve_prestamo(uuid) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (con un usuario de cobranzas de otra sede):
--   select prestamo_para_cobro('<id de un préstamo de otra sede>');   -- trae cuotas
--   select prosecdef from pg_proc where proname = 'mora_de_cuota';     -- true
-- =====================================================================
