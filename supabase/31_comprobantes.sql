-- =====================================================================
-- 31 · BOLETAS Y FACTURAS (COMPROBANTES DE PAGO)
-- Ejecutar DESPUÉS de 01..30. Se puede ejecutar más de una vez.
--
-- Préstamos Castillo es una empresa de préstamos no supervisada por la SBS: sus intereses
-- están gravados con IGV (Informe SUNAT N.° 000055-2025-SUNAT/7T0000).
--
--  1. Cada cuota guarda su interés y su capital (sistema francés). El
--     interés de la cuota YA INCLUYE el IGV: la cuota no cambia.
--  2. Cada pago se reparte: primero la mora, luego el interés de la cuota y
--     al final su capital (art. 1257 del Código Civil). pagos.importe sigue
--     siendo lo aplicado a la cuota (= interes + capital).
--  3. Por cada operación de pago con interés o mora se emite un comprobante
--     (art. 5, num. 5 b del Reglamento de Comprobantes de Pago: al percibir
--     la retribución y por el monto percibido):
--       * Cliente con DNI → boleta, serie B001 (art. 4, num. 3.1).
--       * Empresa (RUC)   → factura, serie F001 (art. 4, num. 1.1), salvo que
--         pida boleta al pagar.
--     Contenido: interés (valor de venta + IGV 18 %) y mora como operación
--     inafecta. La devolución de capital no es venta: no va en el
--     comprobante, solo en la constancia de pago.
--  4. Una sola serie para todas las sedes; la numeración es correlativa y no
--     salta números (contador con bloqueo de fila).
--  5. Se emiten los comprobantes de los pagos ya registrados, en el orden en
--     que se pagaron, con la fecha de cada pago.
-- Representación impresa simulada (proyecto académico): no se envía a SUNAT.
-- =====================================================================

-- ---------- 1. Interés y capital de cada cuota ----------
alter table cuotas add column if not exists interes numeric(12,2);
alter table cuotas add column if not exists capital numeric(12,2);

-- Desglosa las cuotas de un préstamo: interés = saldo de capital × tasa;
-- capital = cuota − interés; la última cuota cierra el capital pendiente.
create or replace function desglosar_cuotas(p_prestamo_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_p prestamos%rowtype; v_saldo numeric; v_i numeric; v_ultima int; v_int numeric; c record;
begin
  select * into v_p from prestamos where id = p_prestamo_id;
  if not found then return; end if;
  v_saldo := v_p.monto_capital;
  v_i := v_p.tasa_interes_pct / 100;
  select max(numero) into v_ultima from cuotas where prestamo_id = p_prestamo_id;
  for c in select id, numero, monto from cuotas where prestamo_id = p_prestamo_id order by numero loop
    if c.numero = v_ultima then
      v_int := c.monto - least(c.monto, greatest(v_saldo, 0));
    else
      v_int := least(c.monto, greatest(round(v_saldo * v_i, 2), 0));
    end if;
    update cuotas set interes = v_int, capital = c.monto - v_int where id = c.id;
    v_saldo := v_saldo - (c.monto - v_int);
  end loop;
end $$;

-- Préstamos nuevos: al insertar sus cuotas
create or replace function cuotas_desglosar() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select distinct prestamo_id from nuevas loop
    perform desglosar_cuotas(r.prestamo_id);
  end loop;
  return null;
end $$;

drop trigger if exists cuotas_desglosar on cuotas;
create trigger cuotas_desglosar after insert on cuotas
  referencing new table as nuevas
  for each statement execute function cuotas_desglosar();

-- Préstamos existentes (solo los que aún no tienen el desglose)
do $$
declare r record;
begin
  for r in select distinct prestamo_id from cuotas where interes is null loop
    perform desglosar_cuotas(r.prestamo_id);
  end loop;
end $$;

-- ---------- 2. Reparto de cada pago: interés primero, luego capital ----------
alter table pagos add column if not exists interes numeric(12,2) not null default 0;
alter table pagos add column if not exists capital numeric(12,2) not null default 0;

-- Lo que el pago aplica a la cuota (importe) se reparte entre su interés y su capital
create or replace function pagos_repartir() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_int_cuota numeric; v_int_pagado numeric;
begin
  if new.es_adelanto then
    -- adelantos antiguos (08): reducían el capital
    new.interes := 0;
  else
    select coalesce(interes, 0) into v_int_cuota from cuotas where id = new.cuota_id;
    select coalesce(sum(interes), 0) into v_int_pagado from pagos where cuota_id = new.cuota_id;
    new.interes := least(new.importe, greatest(v_int_cuota - v_int_pagado, 0));
  end if;
  new.capital := new.importe - new.interes;
  return new;
end $$;

drop trigger if exists pagos_repartir on pagos;
create trigger pagos_repartir before insert on pagos
  for each row execute function pagos_repartir();

-- Pagos ya registrados: se reparten en el orden en que se hicieron
-- (los pagos son inmutables: se levanta la protección solo para esto)
do $$
declare g record; v_int_cuota numeric; v_int_pagado numeric; v_int numeric;
begin
  if exists (select 1 from pagos where importe > 0 and interes = 0 and capital = 0) then
    alter table pagos disable trigger pagos_inmutables;
    for g in select p.id, p.cuota_id, p.importe, p.es_adelanto from pagos p
              where p.interes = 0 and p.capital = 0
              order by p.cuota_id, p.created_at, p.codigo loop
      if g.es_adelanto then
        v_int := 0;
      else
        select coalesce(interes, 0) into v_int_cuota from cuotas where id = g.cuota_id;
        select coalesce(sum(interes), 0) into v_int_pagado from pagos where cuota_id = g.cuota_id;
        v_int := least(g.importe, greatest(v_int_cuota - v_int_pagado, 0));
      end if;
      update pagos set interes = v_int, capital = g.importe - v_int where id = g.id;
    end loop;
    alter table pagos enable trigger pagos_inmutables;
  end if;
end $$;

alter table pagos drop constraint if exists pagos_reparto_ok;
alter table pagos add constraint pagos_reparto_ok
  check (interes >= 0 and capital >= 0 and interes + capital = importe);

-- ---------- 3. Comprobantes ----------
create table if not exists comprobante_series (
  serie  text primary key,
  tipo   text not null check (tipo in ('boleta', 'factura')),
  ultimo int  not null default 0
);
insert into comprobante_series (serie, tipo) values ('B001', 'boleta'), ('F001', 'factura')
on conflict (serie) do nothing;

create table if not exists comprobantes (
  id                uuid primary key default gen_random_uuid(),
  tipo              text not null check (tipo in ('boleta', 'factura')),
  serie             text not null references comprobante_series(serie),
  numero            int  not null check (numero > 0),
  fecha_emision     date not null,
  prestamo_id       uuid not null references prestamos(id),
  cliente_id        uuid not null references clientes(id),
  -- datos del cliente al momento de emitir (no cambian si luego se edita el cliente)
  doc_tipo          text not null check (doc_tipo in ('DNI', 'RUC')),
  doc_numero        text not null,
  cliente_nombre    text not null,
  cliente_direccion text,
  sede              text references sedes(codigo),
  interes           numeric(12,2) not null,   -- interés cobrado, IGV incluido
  gravado           numeric(12,2) not null,   -- valor de venta del interés
  igv               numeric(12,2) not null,
  inafecto          numeric(12,2) not null,   -- mora
  total             numeric(12,2) not null,
  created_at        timestamptz not null default now(),
  unique (serie, numero),
  check (gravado + igv = interes and interes + inafecto = total and total > 0),
  check ((tipo = 'boleta') = (serie like 'B%'))
);
create index if not exists comprobantes_prestamo_idx on comprobantes (prestamo_id);

-- Pagos que cubre cada comprobante (un pago con varios medios = un comprobante)
create table if not exists comprobante_pagos (
  comprobante_id uuid not null references comprobantes(id),
  pago_id        uuid not null unique references pagos(id),
  primary key (comprobante_id, pago_id)
);

alter table comprobante_series enable row level security;
alter table comprobantes       enable row level security;
alter table comprobante_pagos  enable row level security;

drop policy if exists comprobantes_select on comprobantes;
create policy comprobantes_select on comprobantes for select to authenticated
  using (ve_sede(sede_de_prestamo(prestamo_id)));
drop policy if exists comprobante_pagos_select on comprobante_pagos;
create policy comprobante_pagos_select on comprobante_pagos for select to authenticated
  using (exists (select 1 from comprobantes c where c.id = comprobante_id
                  and ve_sede(sede_de_prestamo(c.prestamo_id))));

revoke all on comprobante_series, comprobantes, comprobante_pagos from anon, authenticated;
grant select on comprobantes, comprobante_pagos to authenticated;
grant select on comprobantes, comprobante_pagos, comprobante_series to service_role;

-- Inmutables, como los pagos
create or replace function comprobantes_inmutables() returns trigger
language plpgsql as $$
begin
  raise exception 'Los comprobantes no se pueden modificar ni borrar';
end $$;
drop trigger if exists comprobantes_inmutables on comprobantes;
create trigger comprobantes_inmutables before update or delete on comprobantes
  for each row execute function comprobantes_inmutables();
drop trigger if exists comprobante_pagos_inmutables on comprobante_pagos;
create trigger comprobante_pagos_inmutables before update or delete on comprobante_pagos
  for each row execute function comprobantes_inmutables();

-- Emite el comprobante de una operación (uno o varios pagos de la misma cuota).
-- p_tipo: solo para empresas, 'factura' (por defecto) o 'boleta'.
-- Devuelve null si la operación no tiene interés ni mora (solo capital).
create or replace function emitir_comprobante(p_pagos uuid[], p_tipo text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_cli clientes%rowtype; v_prestamo uuid; v_fecha date; v_int numeric; v_mora numeric;
  v_tipo text; v_serie text; v_num int; v_grav numeric; v_id uuid;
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
    if p_tipo = 'factura' then
      raise exception 'A un cliente con DNI solo se le emite boleta (la factura exige RUC)';
    end if;
    v_tipo := 'boleta';
  end if;
  if v_tipo not in ('boleta', 'factura') then
    raise exception 'Tipo de comprobante no válido: usa boleta o factura';
  end if;
  v_serie := case v_tipo when 'boleta' then 'B001' else 'F001' end;

  -- correlativo sin saltos: el contador queda bloqueado hasta terminar la transacción
  update comprobante_series set ultimo = ultimo + 1 where serie = v_serie returning ultimo into v_num;

  v_grav := round(v_int / 1.18, 2);
  insert into comprobantes (tipo, serie, numero, fecha_emision, prestamo_id, cliente_id,
                            doc_tipo, doc_numero, cliente_nombre, cliente_direccion, sede,
                            interes, gravado, igv, inafecto, total)
  values (v_tipo, v_serie, v_num, v_fecha, v_prestamo, v_cli.id,
          case when v_cli.tipo = 'juridica' then 'RUC' else 'DNI' end,
          case when v_cli.tipo = 'juridica' then v_cli.ruc else v_cli.dni end,
          v_cli.nombre_mostrar, v_cli.direccion, v_cli.sede,
          v_int, v_grav, v_int - v_grav, v_mora, v_int + v_mora)
  returning id into v_id;

  insert into comprobante_pagos (comprobante_id, pago_id)
  select v_id, x from unnest(p_pagos) x;
  return v_id;
end $$;

revoke all on function emitir_comprobante(uuid[], text) from public, anon, authenticated;
grant execute on function emitir_comprobante(uuid[], text) to service_role;

-- Cada pago nuevo emite su comprobante, salvo que pagar_cuota() los agrupe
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

-- Pantalla de Pagos: paga una cuota con uno o varios medios y emite UN comprobante.
-- p_comprobante: para empresas, 'factura' o 'boleta'; para personas se ignora (boleta).
create or replace function pagar_cuota(
  p_cuota_id uuid, p_fecha date, p_pagos jsonb, p_comprobante text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_comp uuid;
begin
  perform set_config('nexo.agrupar_comprobante', 'si', true);
  v_ids := registrar_pago_dividido(p_cuota_id, p_fecha, p_pagos);
  perform set_config('nexo.agrupar_comprobante', '', true);
  -- a una persona con DNI siempre boleta, aunque la pantalla mande otra cosa
  v_comp := emitir_comprobante(v_ids,
    case when (select c.tipo from clientes c join prestamos p on p.cliente_id = c.id
                 join cuotas q on q.prestamo_id = p.id where q.id = p_cuota_id) = 'juridica'
         then p_comprobante end);
  return jsonb_build_object('pagos', to_jsonb(v_ids), 'comprobante', v_comp);
end $$;

revoke all on function pagar_cuota(uuid, date, jsonb, text) from public, anon;
grant execute on function pagar_cuota(uuid, date, jsonb, text) to authenticated;

-- ---------- 4. Comprobantes de los pagos ya registrados ----------
-- Una operación = los pagos de una misma cuota registrados en la misma transacción
-- (mismo created_at). Se emiten en el orden en que se pagaron.
do $$
declare g record;
begin
  for g in
    select array_agg(p.id order by p.codigo) as ids, min(p.fecha_pago) as f, min(p.codigo) as cod
      from pagos p
     where not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id)
       and (p.interes > 0 or p.mora > 0)
     group by p.cuota_id, p.created_at
     order by min(p.fecha_pago), min(p.created_at), min(p.codigo)
  loop
    perform emitir_comprobante(g.ids, null);
  end loop;
end $$;

-- ---------- 5. Permisos de las funciones internas ----------
revoke all on function desglosar_cuotas(uuid) from public, anon, authenticated;
revoke all on function cuotas_desglosar() from public, anon, authenticated;
revoke all on function pagos_repartir() from public, anon, authenticated;
revoke all on function pagos_emitir_comprobante() from public, anon, authenticated;
revoke all on function comprobantes_inmutables() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select count(*) from cuotas where interes is null;                         -- 0
--   select count(*) from pagos where interes + capital <> importe;            -- 0
--   select serie, ultimo from comprobante_series;                             -- B001 y F001
--   select serie, count(*), min(numero), max(numero) from comprobantes group by 1;  -- sin saltos
-- =====================================================================
