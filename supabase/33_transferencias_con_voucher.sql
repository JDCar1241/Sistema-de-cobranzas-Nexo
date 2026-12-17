-- =====================================================================
-- 33 · TRANSFERENCIAS CON FOTO DEL VOUCHER VALIDADA POR IA
-- Ejecutar DESPUÉS de 01..32. Se puede ejecutar más de una vez.
--
-- En caja, el cajero escribe el N.º de operación y toma una foto del voucher.
-- El backend la lee con IA (Claude Haiku) y compara lo leído con lo escrito:
-- N.º de operación, monto, moneda, fecha y beneficiario (Préstamos Castillo). Quien decide
-- es el código del backend, no la IA. Si todo coincide, el pago se registra
-- al instante; si no, el cajero ve el motivo y se lo dice al cliente.
--
--  1. vouchers_transferencia: cada foto revisada, con lo leído y el resultado.
--     Una foto aprobada y un N.º de operación aprobado no se repiten.
--  2. registrar_pago(): una transferencia exige su voucher aprobado, así nadie
--     se salta la revisión llamando a la función directamente.
--  3. pagar_transferencia_validada(): la llama SOLO el backend (clave de
--     servicio) tras aprobar el voucher; registra el pago a nombre del cajero.
--
-- La IA lee la foto, no confirma el dinero: la conciliación con el extracto
-- del banco sigue siendo el respaldo ante un voucher falso.
-- =====================================================================

-- ---------- 1. Vouchers revisados ----------
create table if not exists vouchers_transferencia (
  id             uuid primary key default gen_random_uuid(),
  prestamo_id    uuid not null references prestamos(id),
  cuota_id       uuid not null references cuotas(id),
  importe        numeric(12,2) not null check (importe > 0),     -- lo que escribió el cajero
  referencia     text not null check (length(trim(referencia)) between 3 and 40),
  foto_hash      text not null,                                 -- SHA-256 de la imagen
  foto_path      text,                                          -- en Storage (bucket privado "vouchers")
  leido          jsonb,                                         -- lo que leyó la IA
  resultado      text not null check (resultado in ('aprobado', 'rechazado')),
  motivos        text[] not null default '{}',
  modelo         text,
  pago_id        uuid references pagos(id),
  registrado_por uuid not null references perfiles(id),
  created_at     timestamptz not null default now()
);
create index if not exists vouchers_prestamo_idx on vouchers_transferencia (prestamo_id, created_at desc);
-- La misma foto o el mismo N.º de operación no se aprueban dos veces
create unique index if not exists vouchers_foto_aprobada_idx
  on vouchers_transferencia (foto_hash) where resultado = 'aprobado';
create unique index if not exists vouchers_referencia_aprobada_idx
  on vouchers_transferencia (upper(trim(referencia))) where resultado = 'aprobado';

-- Solo lectura desde la app: los escribe el backend con la clave de servicio
alter table vouchers_transferencia enable row level security;
drop policy if exists vouchers_select on vouchers_transferencia;
create policy vouchers_select on vouchers_transferencia for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'cobranzas') and ve_prestamo(prestamo_id));
revoke insert, update, delete on vouchers_transferencia from anon, authenticated;
grant select on vouchers_transferencia to authenticated;
grant select, insert, update on vouchers_transferencia to service_role;

-- ---------- 2. Registrar un pago: la transferencia exige su voucher aprobado ----------
-- Igual que en 32, más esa regla.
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

  -- Una transferencia solo se registra con su voucher aprobado (33). Si el N.º ya
  -- se usó en otro pago, sigue de largo: el trigger de 23 da el mensaje de repetido.
  if p_metodo::text = 'transferencia'
     and not exists (select 1 from pagos where metodo = 'transferencia'
                      and upper(trim(referencia)) = upper(v_ref))
     and not exists (select 1 from vouchers_transferencia
                      where resultado = 'aprobado' and prestamo_id = v_c.prestamo_id
                        and upper(trim(referencia)) = upper(v_ref)) then
    raise exception 'La transferencia se cobra con la foto del voucher: valídala en el recuadro de Transferencia'
      using errcode = '42501';
  end if;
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

-- ---------- 3. Cobrar la transferencia aprobada (solo el backend) ----------
-- Registra el pago como si lo hiciera el cajero (registrado_por, rol y sede son
-- los suyos) y emite su comprobante. Si el pago falla (la cuota cambió, el N.º
-- ya se usó…), el voucher queda rechazado con el motivo y se puede volver a intentar.
create or replace function pagar_transferencia_validada(p_voucher_id uuid, p_comprobante text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v vouchers_transferencia%rowtype; r jsonb; v_msg text;
begin
  select * into v from vouchers_transferencia where id = p_voucher_id for update;
  if not found then raise exception 'El voucher no existe'; end if;
  if v.resultado <> 'aprobado' then raise exception 'El voucher no está aprobado'; end if;
  if v.pago_id is not null then raise exception 'El voucher ya se usó en un pago'; end if;

  -- el pago queda a nombre del cajero que tomó la foto
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v.registrado_por, 'role', 'authenticated')::text, true);
  begin
    r := pagar_cuota(v.cuota_id, hoy(),
           jsonb_build_array(jsonb_build_object('metodo', 'transferencia', 'importe', v.importe, 'referencia', v.referencia)),
           p_comprobante);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    update vouchers_transferencia set resultado = 'rechazado', motivos = motivos || v_msg where id = v.id;
    return jsonb_build_object('ok', false, 'mensaje', v_msg);
  end;
  update vouchers_transferencia set pago_id = (r -> 'pagos' ->> 0)::uuid where id = v.id;
  return r || jsonb_build_object('ok', true);
end $$;

revoke all on function pagar_transferencia_validada(uuid, text) from public, anon, authenticated;
grant execute on function pagar_transferencia_validada(uuid, text) to service_role;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from vouchers_transferencia;                      -- existe
--   select registrar_pago(<cuota>, 10, hoy(), 'transferencia', 'X-1'); -- error: "valídala en el recuadro"
-- Además, en Supabase > Storage, el backend crea solo el bucket privado "vouchers".
-- =====================================================================
