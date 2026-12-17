-- =====================================================================
-- PAGOS EN LÍNEA CON MERCADO PAGO (ejecutar DESPUÉS de 05_dni_personal.sql)
--
-- 1. Nuevo método de pago 'mercado_pago'.
-- 2. enlaces_pago: cada link de pago generado para un préstamo.
-- 3. pagos_mercado_pago: cada pago aprobado que avisó Mercado Pago (uno por
--    id de pago, así el mismo aviso repetido no se aplica dos veces y un link
--    pagado dos veces registra ambos pagos).
-- 4. registrar_pago_en_linea(): la llama SOLO el backend (clave de servicio).
--    Aplica el dinero con las mismas reglas que un pago en caja: siempre a la
--    cuota pendiente más antigua y sin superar su saldo; si el importe cubre
--    más de una cuota, genera un pago por cuota. Si el importe supera lo que
--    se debe, no aplica nada y lo deja en 'revisar'.
--
-- Se puede ejecutar más de una vez sin problema.
-- =====================================================================

-- ---------- 1. Método de pago ----------
alter type metodo_pago add value if not exists 'mercado_pago';

-- ---------- 2. Links de pago ----------
create table if not exists enlaces_pago (
  id               uuid primary key default gen_random_uuid(),
  prestamo_id      uuid not null references prestamos(id),
  cuota_id         uuid not null references cuotas(id),      -- cuota que cubría al generarse
  importe          numeric(12,2) not null check (importe > 0),
  estado           text not null default 'pendiente'
                   check (estado in ('pendiente', 'pagado', 'revisar')),
  url              text,
  mp_preference_id text,
  vence_at         timestamptz not null,
  creado_por       uuid references perfiles(id),
  created_at       timestamptz not null default now(),
  pagado_at        timestamptz
);
create index if not exists enlaces_pago_prestamo_idx on enlaces_pago (prestamo_id, created_at desc);

-- ---------- 3. Pagos avisados por Mercado Pago ----------
create table if not exists pagos_mercado_pago (
  mp_payment_id text primary key,
  enlace_id     uuid not null references enlaces_pago(id),
  importe       numeric(12,2) not null,
  estado        text not null check (estado in ('registrado', 'revisar')),
  pago_id       uuid references pagos(id),        -- primer pago generado en el sistema
  nota          text,                             -- motivo si quedó en 'revisar'
  created_at    timestamptz not null default now()
);

-- Solo lectura desde la app: las escribe el backend con la clave de servicio
alter table enlaces_pago enable row level security;
drop policy if exists enlaces_pago_select on enlaces_pago;
create policy enlaces_pago_select on enlaces_pago for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente', 'cobranzas')
         and ve_sede(sede_de_prestamo(prestamo_id)));
revoke insert, update, delete on enlaces_pago from anon, authenticated;

alter table pagos_mercado_pago enable row level security;
drop policy if exists pagos_mercado_pago_select on pagos_mercado_pago;
create policy pagos_mercado_pago_select on pagos_mercado_pago for select to authenticated
  using (exists (select 1 from enlaces_pago e where e.id = enlace_id));   -- hereda la regla de enlaces_pago
revoke insert, update, delete on pagos_mercado_pago from anon, authenticated;

-- ---------- 4. Registrar el pago confirmado por Mercado Pago ----------
create or replace function registrar_pago_en_linea(
  p_enlace_id uuid, p_mp_payment_id text, p_importe numeric
) returns text            -- 'registrado' | 'ya_registrado' | 'revisar'
language plpgsql security definer set search_path = public as $$
declare
  v_e enlaces_pago%rowtype; v_p prestamos%rowtype; v_c cuotas%rowtype;
  v_resto numeric := p_importe; v_aplicar numeric; v_saldo_prestamo numeric;
  v_pago_id uuid; v_primero uuid; v_nota text;
begin
  if p_mp_payment_id is null or p_importe is null or p_importe <= 0 then
    raise exception 'Datos de pago inválidos';
  end if;

  -- El bloqueo ordena los avisos simultáneos del mismo link
  select * into v_e from enlaces_pago where id = p_enlace_id for update;
  if not found then raise exception 'El link de pago no existe'; end if;

  -- El mismo aviso puede llegar varias veces: se aplica una sola
  if exists (select 1 from pagos_mercado_pago where mp_payment_id = p_mp_payment_id) then
    return 'ya_registrado';
  end if;

  select * into v_p from prestamos where id = v_e.prestamo_id for update;

  -- Más dinero del que se debe (p. ej. ya pagó en caja): no se aplica, se revisa a mano
  if v_p.estado = 'cancelado' or p_importe > v_p.saldo_pendiente then
    v_nota := format('Pago de S/ %s mayor al saldo del préstamo (S/ %s). Revisar y devolver o aplicar a mano.',
                     p_importe, v_p.saldo_pendiente);
    insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, nota)
    values (p_mp_payment_id, v_e.id, p_importe, 'revisar', v_nota);
    update enlaces_pago set estado = 'revisar', pagado_at = coalesce(pagado_at, now()) where id = v_e.id;
    return 'revisar';
  end if;

  -- A las cuotas pendientes en orden, sin superar el saldo de cada una
  v_saldo_prestamo := v_p.saldo_pendiente;
  for v_c in select * from cuotas
              where prestamo_id = v_p.id and saldo > 0
              order by numero for update
  loop
    exit when v_resto <= 0;
    v_aplicar := least(v_resto, v_c.saldo);
    v_resto := v_resto - v_aplicar;
    v_saldo_prestamo := v_saldo_prestamo - v_aplicar;

    update cuotas set monto_pagado = monto_pagado + v_aplicar where id = v_c.id;

    insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo,
                       saldo_cuota, saldo_prestamo, registrado_por)
    values (v_c.id, v_p.id, v_aplicar, hoy(), 'mercado_pago',
            v_c.saldo - v_aplicar, v_saldo_prestamo, v_e.creado_por)
    returning id into v_pago_id;
    v_primero := coalesce(v_primero, v_pago_id);
  end loop;

  update prestamos
     set saldo_pendiente = v_saldo_prestamo,
         estado = case when v_saldo_prestamo <= 0 then 'cancelado'::estado_prestamo else estado end
   where id = v_p.id;

  insert into pagos_mercado_pago (mp_payment_id, enlace_id, importe, estado, pago_id)
  values (p_mp_payment_id, v_e.id, p_importe, 'registrado', v_primero);

  update enlaces_pago
     set estado = case when estado = 'revisar' then 'revisar' else 'pagado' end,
         pagado_at = coalesce(pagado_at, now())
   where id = v_e.id;

  return 'registrado';
end $$;

-- Solo el backend (service_role) puede registrar pagos en línea
revoke all on function registrar_pago_en_linea(uuid, text, numeric) from public, anon, authenticated;
grant execute on function registrar_pago_en_linea(uuid, text, numeric) to service_role;

-- Que la API de Supabase vea los cambios sin esperar
notify pgrst, 'reload schema';
