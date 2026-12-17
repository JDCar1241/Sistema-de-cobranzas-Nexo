-- =====================================================================
-- 40 · VALIDAR EL RUC ANTES DE EMITIR UNA FACTURA
-- Ejecutar DESPUÉS de 01..39. Se puede ejecutar más de una vez.
--
-- Al cobrar, si el cliente pide factura, la caja escribe su RUC y Préstamos Castillo lo
-- valida antes de emitirla:
--   * 11 dígitos, empieza en 10 (persona natural) o 20 (empresa).
--   * Dígito verificador correcto (módulo 11 de SUNAT).
--   * Persona natural: debe ser el RUC 10 de su propio DNI.
--   * Empresa: debe ser RUC 20 y el mismo que tiene registrado.
-- Si es válido, queda guardado en la ficha del cliente y la factura sale
-- con ese RUC (37_factura_persona_con_ruc.sql).
-- Nota: Préstamos Castillo no consulta el padrón de SUNAT (si el RUC está activo y habido).
--
--  1. ruc_valido(): formato y dígito verificador.
--  2. clientes: todo RUC nuevo o modificado debe ser válido.
--  3. registrar_ruc_para_factura(): valida y guarda el RUC del cliente de un préstamo.
-- =====================================================================

-- ---------- 1. Formato y dígito verificador ----------
create or replace function ruc_valido(p_ruc text) returns boolean
language plpgsql immutable as $$
declare
  v_pesos int[] := array[5,4,3,2,7,6,5,4,3,2]; v_suma int := 0; v_dig int;
begin
  if p_ruc is null or p_ruc !~ '^(10|20)[0-9]{9}$' then return false; end if;
  for i in 1..10 loop
    v_suma := v_suma + substr(p_ruc, i, 1)::int * v_pesos[i];
  end loop;
  v_dig := 11 - (v_suma % 11);
  if v_dig = 10 then v_dig := 0; elsif v_dig = 11 then v_dig := 1; end if;
  return substr(p_ruc, 11, 1)::int = v_dig;
end $$;

-- ---------- 2. Clientes: el RUC debe ser válido ----------
-- not valid: no revisa los RUC ya guardados, sí todo cliente nuevo o modificado
alter table clientes drop constraint if exists clientes_ruc_valido;
alter table clientes add constraint clientes_ruc_valido
  check (ruc is null or ruc_valido(ruc)) not valid;

-- ---------- 3. Validar y guardar el RUC al pedir factura ----------
create or replace function registrar_ruc_para_factura(p_prestamo_id uuid, p_ruc text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_cli clientes%rowtype; v_ruc text := btrim(coalesce(p_ruc, ''));
begin
  perform exigir_rol('administrador', 'cobranzas');

  select c.* into v_cli from clientes c join prestamos p on p.cliente_id = c.id where p.id = p_prestamo_id;
  if not found then raise exception 'Préstamo no encontrado'; end if;

  if v_ruc !~ '^[0-9]{11}$' then
    raise exception 'El RUC debe tener 11 dígitos';
  end if;
  if v_ruc !~ '^(10|20)' then
    raise exception 'El RUC debe empezar en 10 (persona natural) o 20 (empresa)';
  end if;
  if not ruc_valido(v_ruc) then
    raise exception 'RUC no válido: el dígito verificador no coincide. Revisa el número con el cliente';
  end if;

  if v_cli.tipo = 'natural' then
    if v_ruc <> ruc_de_dni(v_cli.dni) then
      raise exception 'Ese RUC no es del cliente: una persona natural tiene el RUC 10 de su DNI (%)', ruc_de_dni(v_cli.dni);
    end if;
  else
    if v_ruc !~ '^20' then
      raise exception 'Una empresa tiene RUC 20';
    end if;
    if v_cli.ruc is not null and v_cli.ruc <> v_ruc then
      raise exception 'Ese RUC no es de la empresa: tiene registrado el RUC %', v_cli.ruc;
    end if;
  end if;

  if v_cli.ruc is distinct from v_ruc then
    update clientes set ruc = v_ruc where id = v_cli.id;
  end if;
  return v_ruc;
end $$;

revoke all on function registrar_ruc_para_factura(uuid, text) from public, anon;
grant execute on function registrar_ruc_para_factura(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select ruc_valido('20000000001');   -- true
--   select ruc_valido('20000000002');   -- false (dígito verificador)
--   select count(*) from clientes where ruc is not null and not ruc_valido(ruc);  -- RUC antiguos mal escritos
-- =====================================================================
