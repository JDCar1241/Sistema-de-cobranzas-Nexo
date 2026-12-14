-- =====================================================================
-- 26 · LINK Y QR DE MERCADO PAGO POR UN ABONO
-- Ejecutar DESPUÉS de 01..25. Se puede ejecutar más de una vez.
--
-- Hasta ahora el link de Mercado Pago cobraba siempre la cuota completa más
-- la mora. Ahora también puede cobrar un abono (por ejemplo, el medio "Yape"
-- de la caja con S/ 47.89): lo pagado cubre la mora del link y el resto va a
-- la cuota, igual que un pago parcial en caja. Valen las mismas reglas
-- (mora con pausa, abono mínimo, extrajudicial).
-- Si lo que iría a la cuota es cero o pasa el saldo, el pago queda "para revisar".
-- =====================================================================

create or replace function registrar_pago_en_linea(
  p_enlace_id uuid, p_mp_payment_id text, p_importe numeric
) returns text            -- 'registrado' | 'ya_registrado' | 'revisar'
language plpgsql security definer set search_path = public as $$
declare
  v_e enlaces_pago%rowtype; v_p prestamos%rowtype; v_c cuotas%rowtype;
  v_saldo_prestamo numeric; v_pago_id uuid; v_nota text; v_mora_hoy numeric; v_a_cuota numeric;
begin
  if p_mp_payment_id is null or p_importe is null or p_importe <= 0 then
    raise exception 'Datos de pago inválidos';
  end if;

  select * into v_e from enlaces_pago where id = p_enlace_id for update;
  if not found then raise exception 'El link de pago no existe'; end if;

  if exists (select 1 from pagos_mercado_pago where mp_payment_id = p_mp_payment_id) then
    return 'ya_registrado';
  end if;

  select * into v_p from prestamos where id = v_e.prestamo_id for update;
  select * into v_c from cuotas
   where prestamo_id = v_p.id and saldo > 0
   order by numero limit 1 for update;
  if v_c.id is not null then v_mora_hoy := mora_pendiente(v_c.id, hoy()); end if;

  if v_e.estado = 'anulado' then
    v_nota := format('Pago de S/ %s por un link anulado (%s). Revisar y devolver o aplicar a mano.',
                     p_importe, coalesce(v_e.nota, 'sin motivo'));
  elsif v_p.estado = 'cancelado' or v_c.id is null then
    v_nota := format('Pago de S/ %s cuando el préstamo ya no tenía saldo. Revisar y devolver.', p_importe);
  elsif es_extrajudicial(v_p.id) then
    v_nota := format('Pago de S/ %s de un préstamo en cobranza extrajudicial: no se aplica. Revisar y devolver.', p_importe);
  -- el link puede ser de la cuota completa o de un abono: lo que va a la cuota no puede pasarse del saldo
  elsif v_c.id <> v_e.cuota_id or p_importe <> v_e.importe
        or v_e.importe - v_e.mora <= 0 or v_e.importe - v_e.mora > v_c.saldo then
    v_nota := format('Pago de S/ %s que no coincide con la cuota pendiente (N.º %s, S/ %s + S/ %s de mora). Revisar y aplicar a mano.',
                     p_importe, v_c.numero, v_c.saldo, v_mora_hoy);
  elsif v_mora_hoy > v_e.mora then
    v_nota := format('Pago de S/ %s con la mora del día del link (S/ %s); hoy la mora es S/ %s. Revisar y cobrar la diferencia a mano.',
                     p_importe, v_e.mora, v_mora_hoy);
  end if;

  if v_nota is not null then
    insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, nota)
    values (p_mp_payment_id, v_e.id, p_importe, 'revisar', v_nota);
    update enlaces_pago set estado = 'revisar', pagado_at = coalesce(pagado_at, now()) where id = v_e.id;
    return 'revisar';
  end if;

  v_a_cuota := v_e.importe - v_e.mora;
  v_saldo_prestamo := v_p.saldo_pendiente - v_a_cuota;
  update cuotas set monto_pagado = monto_pagado + v_a_cuota where id = v_c.id;

  insert into pagos (cuota_id, prestamo_id, importe, mora, fecha_pago, metodo,
                     saldo_cuota, saldo_prestamo, registrado_por)
  values (v_c.id, v_p.id, v_a_cuota, v_e.mora, hoy(), 'mercado_pago', v_c.saldo - v_a_cuota, v_saldo_prestamo, v_e.creado_por)
  returning id into v_pago_id;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0 then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, pago_id)
  values (p_mp_payment_id, v_e.id, p_importe, 'registrado', v_pago_id);

  update enlaces_pago
     set estado = 'pagado', anulado_at = null, nota = null, pagado_at = coalesce(pagado_at, now())
   where id = v_e.id;

  return 'registrado';
end $$;

revoke all on function registrar_pago_en_linea(uuid, text, numeric) from public, anon, authenticated;
grant execute on function registrar_pago_en_linea(uuid, text, numeric) to service_role;

notify pgrst, 'reload schema';
