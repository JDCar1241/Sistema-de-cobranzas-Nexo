-- =====================================================================
-- 59 · LA CAJA ESTÁ ABIERTA POR DEFECTO
-- Ejecutar DESPUÉS de 01..58. Se puede ejecutar más de una vez.
--
-- Con 55, una caja cerrada impedía entregar préstamos y cobrar en efectivo
-- hasta que alguien la abriera. Ahora:
--  1. Todas las cajas quedan abiertas.
--  2. Si una caja está cerrada, el siguiente préstamo o cobro en efectivo la
--     abre sola (con lo que quedó en el último cierre), en vez de bloquear.
--  El cierre sigue igual: es el arqueo del día (efectivo contado, faltante o
--  sobrante con observación, reposición automática si falta para el tope).
-- =====================================================================

-- ---------- 1. Abre la caja de una sede si está cerrada (uso interno) ----------
create or replace function abrir_caja_si_cerrada(p_sede text, p_por uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_sede is null or caja_abierta(p_sede) then return; end if;
  insert into caja_sesiones (sede, saldo_apertura, abierta_por)
  values (p_sede, saldo_caja(p_sede), p_por);
end $$;
revoke all on function abrir_caja_si_cerrada(text, uuid) from public, anon, authenticated;

-- ---------- 2. Préstamo: si la caja está cerrada, se abre sola ----------
create or replace function caja_prestamo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text; v_saldo numeric;
begin
  if current_setting('nexo.demo', true) = 'on' then return new; end if;   -- datos de demostración
  -- sale de la caja de quien lo entrega (un asesor puede prestar a un cliente de otra sede: 34)
  v_sede := coalesce((select sede from perfiles where id = new.created_by), sede_de_cliente(new.cliente_id));
  if v_sede is null then return new; end if;
  -- un préstamo a la vez por sede, para que dos entregas no gasten el mismo dinero
  perform pg_advisory_xact_lock(hashtext('caja:' || v_sede));
  perform abrir_caja_si_cerrada(v_sede, coalesce(auth.uid(), new.created_by));
  v_saldo := saldo_caja(v_sede);
  if new.monto_capital > v_saldo then
    raise exception 'No hay suficiente efectivo en caja: hay S/ % y el préstamo es de S/ %. Pide una reposición de fondos en Solicitudes.',
      to_char(v_saldo, 'FM999G999G990D00'), to_char(new.monto_capital, 'FM999G999G990D00')
      using errcode = 'P0001';
  end if;
  return new;
end $$;

-- ---------- 3. Cobro en efectivo: si la caja está cerrada, se abre sola ----------
create or replace function caja_cobro_valida() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_sede text;
begin
  if new.metodo::text <> 'efectivo' or current_setting('nexo.demo', true) = 'on' then return new; end if;
  v_sede := coalesce((select sede from perfiles where id = new.registrado_por),
                     sede_de_prestamo(new.prestamo_id));
  if v_sede is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('caja:' || v_sede));
  perform abrir_caja_si_cerrada(v_sede, coalesce(auth.uid(), new.registrado_por));
  return new;
end $$;

-- ---------- 4. Todas las cajas abiertas desde ya ----------
insert into caja_sesiones (sede, saldo_apertura)
select s.codigo, saldo_caja(s.codigo)
  from sedes s
 where not caja_abierta(s.codigo);

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select sede, abierta_at from v_caja;   -- todas con abierta_at
-- =====================================================================
