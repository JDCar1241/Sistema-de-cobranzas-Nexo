-- Pruebas de reglas de negocio y permisos de Préstamos Castillo (base local que imita Supabase).
-- Se corren con pruebas/correr.sh
\set QUIET 1
\pset pager off
\o /dev/null
set client_min_messages = warning;

-- ---------- Ayudantes ----------
create schema t;
create table t.res (n serial, grupo text, nombre text, ok boolean, det text);
grant usage on schema t to public;
grant all on t.res to public;
grant all on sequence t.res_n_seq to public;

create function t.ok(p_nombre text, p_cond boolean, p_det text default null) returns void
language plpgsql as $$
begin
  insert into t.res (grupo, nombre, ok, det)
  values (current_setting('t.grupo', true), p_nombre, coalesce(p_cond, false), p_det);
end $$;

-- Espera un error cuyo mensaje (o hint) coincida con el patrón
create function t.err(p_nombre text, p_sql text, p_patron text) returns void
language plpgsql as $$
declare v_msg text; v_hint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
    perform t.ok(p_nombre, (v_msg || ' ' || coalesce(v_hint, '')) ~* p_patron, v_msg);
    return;
  end;
  perform t.ok(p_nombre, false, 'NO FALLÓ');
end $$;

-- Voucher de transferencia aprobado (lo crea el backend tras leerlo con IA: 33)
create function t.voucher(p_ref text, p_cuota uuid) returns void
language sql security definer as $$
  insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por)
  select q.prestamo_id, q.id, 1, p_ref, md5(p_ref || clock_timestamp()::text), 'aprobado',
         (select id from perfiles where rol = 'administrador' limit 1)
    from cuotas q where q.id = p_cuota
$$;

-- Cobra y luego emite el comprobante que pide el cliente, como el cajero (44).
-- Sin tipo: boleta a una persona, factura a una empresa.
create function t.pagar(p_cuota uuid, p_fecha date, p_pagos jsonb, p_tipo text default null, p_ruc text default null)
returns jsonb language plpgsql as $$
declare r jsonb; v_tipo text;
begin
  r := pagar_cuota(p_cuota, p_fecha, p_pagos);
  select coalesce(p_tipo, case when c.tipo = 'juridica' then 'factura' else 'boleta' end) into v_tipo
    from cuotas q join prestamos p on p.id = q.prestamo_id join clientes c on c.id = p.cliente_id where q.id = p_cuota;
  return r || jsonb_build_object('comprobante', emitir_comprobante_de_pago((r -> 'pagos' ->> 0)::uuid, v_tipo, p_ruc));
end $$;

-- Ejecuta y devuelve el primer valor como texto
create function t.v(p_sql text) returns text language plpgsql as $$
declare r text;
begin execute p_sql into r; return r; end $$;
grant execute on all functions in schema t to public;

-- ---------- Datos: personal ----------
\set A  '00000000-0000-0000-0000-0000000000a1'
\set G  '00000000-0000-0000-0000-0000000000a2'
\set AT '00000000-0000-0000-0000-0000000000a3'
\set AP '00000000-0000-0000-0000-0000000000a4'
\set CT '00000000-0000-0000-0000-0000000000a5'
\set CP '00000000-0000-0000-0000-0000000000a6'
\set AI '00000000-0000-0000-0000-0000000000a7'
\set AL '00000000-0000-0000-0000-0000000000a8'

insert into auth.users (id, email) values
 (:'A','a@x'),(:'G','g@x'),(:'AT','at@x'),(:'AP','ap@x'),(:'CT','ct@x'),(:'CP','cp@x'),(:'AI','ai@x'),(:'AL','al@x');
insert into perfiles (id, nombre, rol, sede, activo) values
 (:'A','Admin','administrador',null,true),
 (:'G','Gerente','gerente',null,true),
 (:'AT','Asesor Trujillo','asesor','trujillo',true),
 (:'AP','Asesor Piura','asesor','piura',true),
 (:'CT','Asesor Cobro Trujillo','asesor','trujillo',true),
 (:'CP','Asesor Cobro Piura','asesor','piura',true),
 (:'AI','Asesor Inactivo','asesor','trujillo',false),
 (:'AL','Asesor Límite','asesor','trujillo',true);
-- Caja de las sedes (54): sobrada para las pruebas que no son de caja; el grupo 38 la ajusta
insert into caja_movimientos (sede, tipo, monto, detalle) select codigo, 'ajuste', 10000000, 'pruebas' from sedes;
-- ...y abiertas (55); el grupo 39 prueba abrir y cerrar
insert into caja_sesiones (sede, saldo_apertura) select codigo, 0 from sedes;

-- =====================================================================
set t.grupo = '01 Configuración';
select t.ok('Préstamos nuevos: TCEA de 30 % anual (49)',
  (select valor from configuracion where clave = 'tcea_pct') = 30
  and abs(power(1 + (select valor from configuracion where clave = 'tasa_interes_pct') / 100, 12) - 1.30) < 0.0000001);
-- Las pruebas siguientes se escribieron con la tasa anterior (30 % mensual): se usa esa para
-- conservar sus montos. El grupo 35 vuelve a la de 30 % anual y la prueba en un préstamo nuevo.
update configuracion set valor = 30 where clave = 'tasa_interes_pct';
select t.ok('Tasa 30 % mensual',       (select valor from configuracion where clave='tasa_interes_pct') = 30);
select t.ok('Sin monto mínimo',         not exists (select 1 from configuracion where clave='monto_minimo'));
select t.ok('Límite diario S/ 50 000',  (select valor from configuracion where clave='limite_diario_asesor') = 50000);
select t.ok('Tope cliente S/ 10 000',   (select valor from configuracion where clave='tope_capital_cliente') = 10000);
select t.ok('Sin límite de recepcionista', not exists (select 1 from configuracion where clave='limite_diario_recepcionista'));
select t.ok('Cronograma S/ 1000 x 12: cuota 313.45',
  (select monto from cronograma(1000, 12, '2026-01-01', 30) where numero=1) = 313.45);
select t.ok('Cronograma: total 3761.45',
  (select sum(monto) from cronograma(1000, 12, '2026-01-01', 30)) = 3761.45);
select t.ok('Cronograma: última cuota 313.50',
  (select monto from cronograma(1000, 12, '2026-01-01', 30) where numero=12) = 313.50);
select t.ok('Cronograma: vence cada 30 días (1.ª a los 29)',
  (select fecha_vencimiento from cronograma(1000, 12, '2026-01-01', 30) where numero=1) = '2026-01-30'
  and (select fecha_vencimiento from cronograma(1000, 12, '2026-01-01', 30) where numero=2) = '2026-03-01');
select t.ok('Cronograma 1 cuota = capital x 1.30',
  (select sum(monto) from cronograma(1000, 1, '2026-01-01', 30)) = 1300);

-- =====================================================================
set t.grupo = '02 Anónimo (sin sesión)';
set role anon; set test.uid = '';
select t.ok('No ve clientes',      (select count(*) from clientes) = 0);
select t.ok('No ve préstamos',     (select count(*) from prestamos) = 0);
select t.ok('No ve perfiles',      (select count(*) from perfiles) = 0);
select t.ok('No ve configuración', (select count(*) from configuracion) = 0);
select t.err('No crea préstamos',  $$select crear_prestamo(gen_random_uuid(), 1000, hoy(), 12)$$, 'autorizado|permission|permiso');
select t.err('No simula préstamos', $$select * from simular_prestamo(1000, 12, hoy())$$, 'autorizado|permission');
select t.err('No registra pagos',  $$select registrar_pago(gen_random_uuid(), 1, hoy(), 'efectivo')$$, 'autorizado|permission|permiso');
select t.err('No llama insertar_prestamo', $$select insertar_prestamo(gen_random_uuid(), 1000, hoy(), 12, null, false)$$, 'permission');
select t.err('No llama registrar_pago_en_linea', $$select registrar_pago_en_linea(gen_random_uuid(), 'x', 1)$$, 'permission');
select t.err('No inserta clientes', $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','99999999','X','Y','987654321','trujillo')$$, 'row-level|permission');
reset role;

-- =====================================================================
set t.grupo = '03 Clientes';
set role authenticated; set test.uid = :'AT';
select t.ok('Asesor registra persona',
  t.v($$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','10000001','Ana','Pérez','987 654 321','trujillo') returning 1$$) = '1');
select t.err('DNI duplicado', $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','10000001','Otra','Vez','987654321','trujillo')$$, 'duplicate|unique|duplicad');
select t.err('DNI de 7 dígitos', $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','1000000','A','B','987654321','trujillo')$$, 'dni');
select t.err('Sin teléfono', $$insert into clientes (tipo, dni, nombres, apellidos, sede) values ('natural','10000002','A','B','trujillo')$$, 'telefono');
select t.err('Teléfono de 3 dígitos', $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','10000002','A','B','123','trujillo')$$, 'telefono');
select t.err('Asesor no registra en otra sede', $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','10000003','A','B','987654321','piura')$$, 'row-level');
select t.ok('Empresa con representante',
  t.v($$with r as (insert into representantes (dni, nombres, apellidos) values ('40000001','Rep','Legal') returning id)
        insert into clientes (tipo, ruc, razon_social, representante_id, telefono, sede)
        select 'juridica','20123456786','Empresa PRUEBA SAC', id, '044 123456','trujillo' from r returning 1$$) = '1');
select t.err('RUC que no empieza con 20', $$insert into clientes (tipo, ruc, razon_social, representante_id, telefono, sede) values ('juridica','10123456789','X',(select id from representantes limit 1),'987654321','trujillo')$$, 'cliente_juridica_ok');
select t.err('Editar teléfono a inválido', $$update clientes set telefono = '12' where dni = '10000001'$$, 'telefono');
select t.err('Teléfono de 8 dígitos', $$update clientes set telefono = '98765432' where dni = '10000001'$$, 'telefono');
select t.err('Teléfono de 10 dígitos', $$update clientes set telefono = '9876543210' where dni = '10000001'$$, 'telefono');
select t.err('Teléfono con +51 (11 dígitos)', $$update clientes set telefono = '+51 999 888 777' where dni = '10000001'$$, 'telefono');
select t.ok('Se guarda solo con dígitos', (select telefono from clientes where dni = '10000001') = '987654321'
  and (select telefono from clientes where ruc = '20123456786') = '044123456');
select t.ok('Editar teléfono válido',
  t.v($$update clientes set telefono = '999-888-777' where dni = '10000001' returning telefono$$) = '999888777');
select t.ok('No cambia el autor del cliente',
  (select created_by from clientes where dni='10000001')::text = :'AT'
  and coalesce(t.v(format($$update clientes set created_by = %L where dni = '10000001' returning created_by::text$$, :'AP')), :'AT') = :'AT');
-- más clientes de Trujillo para préstamos
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
select 'natural', (10000010 + g)::text, 'Cliente', 'PRUEBA ' || g, '987654' || lpad(g::text, 3, '0'), 'trujillo'
  from generate_series(1, 12) g;
set test.uid = :'AP';
select t.ok('Asesor Piura no ve clientes de Trujillo', (select count(*) from clientes where sede='trujillo') = 0);
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','20000001','Pia','Ura','968111222','piura');
set test.uid = :'CT';
select t.ok('El asesor de cobro ve clientes de su sede', (select count(*) from clientes) = 14);
set test.uid = :'AI';
select t.ok('Usuario inactivo no ve nada', (select count(*) from clientes) = 0);
select t.err('Usuario inactivo no crea préstamos', $$select crear_prestamo((select id from clientes limit 1), 1000, hoy(), 12)$$, 'autorizado|permiso');
set test.uid = :'G';
select t.ok('Gerente ve todas las sedes', (select count(distinct sede) from clientes) = 2);
reset role;

\set c1 `echo`
select id as c1 from clientes where dni='10000001' \gset
select id as c2 from clientes where dni='10000011' \gset
select id as c3 from clientes where dni='10000012' \gset
select id as cpiura from clientes where dni='20000001' \gset

-- =====================================================================
set t.grupo = '04 Préstamos';
set role authenticated; set test.uid = :'AT';
select t.ok('Simulación S/ 1000 x 12 = 313.45',
  (select monto from simular_prestamo(1000, 12, hoy()) where numero=1) = 313.45);
select t.ok('Acepta montos pequeños (S/ 100)', t.v($$select 'ok' from (select validar_condiciones(100, 12)) x$$) = 'ok');
select t.ok('Acepta S/ 1 (sin monto mínimo)', t.v($$select 'ok' from (select validar_condiciones(1, 1)) x$$) = 'ok');
select t.err('Monto cero', format($$select crear_prestamo(%L, 0, hoy(), 12)$$, :'c1'), 'mayor que cero');
select t.err('Monto 0',             format($$select crear_prestamo(%L, 0, hoy(), 12)$$, :'c1'), 'mayor que cero');
select t.err('Monto con 3 decimales', format($$select crear_prestamo(%L, 1000.555, hoy(), 12)$$, :'c1'), 'decimales');
select t.err('0 cuotas',            format($$select crear_prestamo(%L, 1000, hoy(), 0)$$, :'c1'), 'entre 1 y 60');
select t.err('61 cuotas',           format($$select crear_prestamo(%L, 1000, hoy(), 61)$$, :'c1'), 'entre 1 y 60');
select t.err('Sin fecha',           format($$select crear_prestamo(%L, 1000, null, 12)$$, :'c1'), 'fecha');
-- Prestar a un cliente de otra sede se permite (34): ver el grupo 23
select t.err('Cliente que no existe', format($$select crear_prestamo(%L, 1000, hoy(), 12)$$, gen_random_uuid()), 'existe');
select crear_prestamo(:'c1', 1000, hoy(), 12) as p1 \gset
select t.ok('Préstamo creado con 12 cuotas', (select count(*) from cuotas where prestamo_id = :'p1') = 12);
select t.ok('Total 3761.45 e interés 2761.45',
  (select total_a_pagar = 3761.45 and monto_interes = 2761.45 and saldo_pendiente = 3761.45 from prestamos where id = :'p1'));
select t.ok('Guarda la tasa 30', (select tasa_interes_pct from prestamos where id = :'p1') = 30);
select t.ok('Guarda el contrato firmado',
  (select (contrato->>'plazo_meses')::int = 12 and (contrato->>'total_a_pagar')::numeric = 3761.45
          and jsonb_array_length(contrato->'cuotas') = 12 from prestamos where id = :'p1'));
select t.ok('Código PR- asignado', (select codigo like 'PR-%' from prestamos where id = :'p1'));
select t.ok('Update directo de préstamo no toca filas', t.v(format($$update prestamos set monto_capital = 1 where id = %L returning 1$$, :'p1')) is null);
select t.ok('Update directo no cambia nada', (select monto_capital from prestamos where id = :'p1') = 1000);
-- tope por cliente
select t.err('Supera tope del cliente (asesor)', format($$select crear_prestamo(%L, 9500, hoy(), 12)$$, :'c1'), 'TOPE_CLIENTE');
set test.uid = :'CT';
set test.uid = :'G';
select t.err('Gerente no crea préstamos', format($$select crear_prestamo(%L, 1000, hoy(), 12)$$, :'c2'), 'autorizado|permiso');
set test.uid = :'A';
select t.ok('Admin supera el tope directo', t.v(format($$select crear_prestamo(%L, 9500, hoy(), 6)$$, :'c1')) is not null);
set test.uid = :'AP';
select t.ok('Asesor Piura no ve préstamos de Trujillo', (select count(*) from v_prestamos where sede='trujillo') = 0);
reset role;

-- =====================================================================
set t.grupo = '05 Límite diario y solicitudes';
set role authenticated; set test.uid = :'AL';
select t.ok('Cupo diario inicial 50 000', (select limite from consultar_cupo_diario()) = 50000);
select crear_prestamo(id, 10000, hoy(), 12) from clientes where dni in ('10000013','10000014','10000015','10000016','10000017');
select t.ok('Otorgado hoy 50 000', (select otorgado_hoy from consultar_cupo_diario()) = 50000);
select t.err('El 6.º préstamo supera el límite diario',
  $$select crear_prestamo((select id from clientes where dni='10000018'), 1000, hoy(), 12)$$, 'LIMITE_DIARIO');
select t.err('Solicitud sin motivo',
  $$select solicitar_prestamo((select id from clientes where dni='10000018'), 1000, 12, '')$$, 'motivo');
select solicitar_prestamo((select id from clientes where dni='10000018'), 1000, 12, 'Cliente recurrente') as s1 \gset
select solicitar_prestamo((select id from clientes where dni='10000019'), 2000, 6, 'Prueba de rechazo') as s2 \gset
select t.ok('Solicitud marca "supera límite diario"',
  (select supera_limite_diario and not supera_tope_cliente and otorgado_hoy = 50000 from solicitudes_prestamo where id = :'s1'));
select t.ok('Asesor ve su solicitud', (select count(*) from v_solicitudes where id = :'s1') = 1);
select t.err('Asesor no aprueba', format($$select resolver_solicitud(%L, true, 'ok')$$, :'s1'), 'autorizado|permiso');
set test.uid = :'AT';
select t.ok('Otro asesor no ve la solicitud ajena', (select count(*) from v_solicitudes where id = :'s1') = 0);
select solicitar_prestamo(:'c1', 5000, 12, 'Necesita más capital') as s3 \gset
select t.ok('Solicitud marca "supera tope del cliente"',
  (select supera_tope_cliente and capital_activo = 10500 from solicitudes_prestamo where id = :'s3'));
set test.uid = :'G';
select resolver_solicitud(:'s1', true, 'Aprobado') as pr_s1 \gset
select t.ok('Gerente aprueba: se crea el préstamo',
  (select estado = 'aprobada' and prestamo_id is not null from solicitudes_prestamo where id = :'s1'));
select t.ok('El préstamo aprobado queda a nombre del asesor',
  (select created_by::text from prestamos where id = (select prestamo_id from solicitudes_prestamo where id = :'s1')) = :'AL');
select t.err('No se aprueba dos veces', format($$select resolver_solicitud(%L, true, 'otra vez')$$, :'s1'), 'resuelta|pendiente');
select t.err('Rechazo sin motivo', format($$select resolver_solicitud(%L, false, '')$$, :'s2'), 'motivo');
select resolver_solicitud(:'s2', false, 'Sin capacidad de pago') where (select estado from solicitudes_prestamo where id = :'s2') = 'pendiente';
select t.ok('Rechazada sin préstamo',
  (select estado = 'rechazada' and prestamo_id is null from solicitudes_prestamo where id = :'s2'));
select resolver_solicitud(:'s3', true, 'Aprobado sobre el tope');
select t.ok('Aprobación sobre el tope crea el préstamo',
  (select prestamo_id is not null from solicitudes_prestamo where id = :'s3'));
reset role;

-- =====================================================================
set t.grupo = '06 Pagos de cuota';
-- préstamo con fecha pasada: tiene cuotas vencidas
set role authenticated; set test.uid = :'AT';
select crear_prestamo(:'c2', 1000, hoy() - 100, 12) as p2 \gset
reset role;
select id as q1 from cuotas where prestamo_id = :'p2' and numero = 1 \gset
select id as q2 from cuotas where prestamo_id = :'p2' and numero = 2 \gset
select id as q3 from cuotas where prestamo_id = :'p2' and numero = 3 \gset
set role authenticated; set test.uid = :'CT';
select t.ok('Préstamo con cuotas vencidas aparece vencido',
  (select estado_actual = 'vencido' and cuotas_vencidas = 3 from v_prestamos where id = :'p2'));
select t.ok('Aparece en Por cobrar', (select count(*) from v_cobranza where prestamo_id = :'p2') = 1);
select t.err('No paga la cuota 2 antes que la 1', format($$select registrar_pago(%L, 313.45, hoy(), 'efectivo')$$, :'q2'), 'más antigua');
select t.err('No acepta más que el saldo de la cuota más la mora', format($$select registrar_pago(%L, 700, hoy(), 'efectivo')$$, :'q1'), 'supera el saldo');
select t.err('No acepta fecha futura', format($$select registrar_pago(%L, 313.45, hoy() + 1, 'efectivo')$$, :'q1'), 'futura');
select t.err('No acepta fecha antes del préstamo', format($$select registrar_pago(%L, 313.45, hoy() - 101, 'efectivo')$$, :'q1'), 'anterior al préstamo');
select t.err('Yape en caja pide N.º de operación', format($$select registrar_pago(%L, 313.45, hoy(), 'yape')$$, :'q1'), 'operación');
select t.err('Mercado Pago no se registra en caja', format($$select registrar_pago(%L, 313.45, hoy(), 'mercado_pago', '123')$$, :'q1'), 'Mercado Pago');
select t.err('No acepta tarjeta', format($$select registrar_pago(%L, 313.45, hoy(), 'tarjeta')$$, :'q1'), 'no aceptado|tarjeta');
-- cuota 1 venció hace 71 días; pagada hace 10 → 61 días de mora compuesta (45): 313.45 × (1.01^61 − 1) = 261.69
select t.ok('Mora a la fecha del pago: 61 días, 1 % diario compuesto', mora_pendiente(:'q1', hoy() - 10) = 261.69);
select t.err('Cobranzas no registra pagos con fecha pasada', format($$select registrar_pago(%L, 313.45 + 261.69, hoy() - 10, 'efectivo')$$, :'q1'), 'fecha de hoy');
set test.uid = :'A';   -- solo el administrador registra con fecha pasada
select registrar_pago(:'q1', 313.45 + 261.69, hoy() - 10, 'efectivo') as pago1 \gset
select t.ok('Cuota 1 pagada', (select saldo from cuotas where id = :'q1') = 0);
select t.ok('El pago separa cuota y mora', (select importe = 313.45 and mora = 261.69 from pagos where id = :'pago1'));
select t.ok('Saldo del préstamo baja solo por la cuota', (select saldo_pendiente from prestamos where id = :'p2') = 3761.45 - 313.45);
select t.ok('Pago guarda quién lo registró', (select registrado_por::text from pagos where id = :'pago1') = :'A');
select t.ok('Pago con código', (select codigo is not null from pagos where id = :'pago1'));
select t.err('No acepta fecha antes del último pago', format($$select registrar_pago(%L, 313.45, hoy() - 11, 'efectivo')$$, :'q2'), 'último pago');
select t.ok('Acepta la misma fecha del último pago', t.v(format($$select registrar_pago(%L, 313.45 + mora_pendiente(%L, hoy() - 10), hoy() - 10, 'efectivo')$$, :'q2', :'q2')) is not null);
set test.uid = :'CT';
select t.err('No paga una cuota ya pagada', format($$select registrar_pago(%L, 313.45, hoy(), 'efectivo')$$, :'q1'), 'ya está pagada');
select t.ok('Usuario no edita pagos', t.v(format($$update pagos set importe = 1 where id = %L returning 1$$, :'pago1')) is null);
select t.ok('Usuario no borra pagos', t.v(format($$delete from pagos where id = %L returning 1$$, :'pago1')) is null);
set test.uid = :'AT';
set test.uid = :'CP';
-- Cobrar en otra sede se permite (32_cobro_en_otras_sedes.sql); ver el préstamo sin cobrarlo, no
select t.ok('Cobranzas Piura no ve el préstamo de Trujillo', (select count(*) from v_prestamos where id = :'p2') = 0);
select t.ok('Cobranzas Piura no lo ve en Por cobrar', (select count(*) from v_cobranza where prestamo_id = :'p2') = 0);
reset role;
-- borrar como dueño de la base también está bloqueado
select t.err('Ni el dueño de la base borra pagos', format($$delete from pagos where id = %L$$, :'pago1'), '.');
-- pagar todo cancela el préstamo
set role authenticated; set test.uid = :'AT';
select crear_prestamo(:'c3', 1000, hoy() - 70, 2) as p3 \gset
set test.uid = :'CT';
select registrar_pago(id, saldo + mora_pendiente(id, hoy()), hoy(), 'efectivo') from cuotas where prestamo_id = :'p3' and numero = 1;
select registrar_pago(id, saldo + mora_pendiente(id, hoy()), hoy(), 'efectivo') from cuotas where prestamo_id = :'p3' and numero = 2;
select t.ok('Pagar todas las cuotas cancela el préstamo',
  (select estado = 'cancelado' and saldo_pendiente = 0 from prestamos where id = :'p3'));
reset role;

-- =====================================================================
set t.grupo = '07 Sin pago adelantado y pagos parciales';
set role authenticated; set test.uid = :'AT';
select crear_prestamo(id, 1000, hoy(), 12) as pa1 from clientes where dni = '10000020' \gset
select crear_prestamo(id, 1000, hoy(), 2) as pa3 from clientes where dni = '10000022' \gset
reset role;
select id as pq1 from cuotas where prestamo_id = :'pa3' and numero = 1 \gset
select id as pq2 from cuotas where prestamo_id = :'pa3' and numero = 2 \gset
set role authenticated; set test.uid = :'CT';
select t.err('Ya no se simula un adelanto', format($$select simular_adelanto(%L, 100, hoy(), 'total')$$, :'pa1'), 'ya no está disponible');
select t.err('Ya no se registra un adelanto', format($$select registrar_adelanto(%L, 500, hoy(), 'efectivo', 'reducir_cuota')$$, :'pa1'), 'ya no está disponible');
select t.err('No se paga la cuota 2 antes que la 1', format($$select registrar_pago(%L, 10, hoy(), 'efectivo')$$, :'pq2'), 'más antigua');
select t.err('Un pago no cubre varias cuotas',
  format($$select registrar_pago(%L, (select sum(saldo) from cuotas where prestamo_id = %L), hoy(), 'efectivo')$$, :'pq1', :'pa3'), 'supera el saldo');
select registrar_pago(:'pq1', 100, hoy(), 'efectivo');
select registrar_pago(:'pq1', 50, hoy(), 'yape', 'YP-1001');
select t.voucher('OP-2002', :'pq1');
select registrar_pago(:'pq1', 25.50, hoy(), 'transferencia', 'OP-2002');
select t.ok('Tres pagos parciales en la misma cuota', (select count(*) from pagos where cuota_id = :'pq1') = 3);
select t.ok('...uno con Yape y su N.º de operación', (select referencia from pagos where cuota_id = :'pq1' and metodo = 'yape') = 'YP-1001');
select registrar_pago(:'pq1', saldo, hoy(), 'efectivo') from cuotas where id = :'pq1';
select t.ok('Un cuarto pago completa la cuota', (select saldo from cuotas where id = :'pq1') = 0
  and (select count(*) from pagos where cuota_id = :'pq1') = 4);
select t.err('Yape sin N.º de operación', format($$select registrar_pago(%L, 10, hoy(), 'yape')$$, :'pq2'), 'operación');
select registrar_pago(:'pq2', saldo, hoy(), 'efectivo') from cuotas where id = :'pq2';
select t.ok('Pagar cuota por cuota cancela el préstamo', (select estado from prestamos where id = :'pa3') = 'cancelado');
reset role;

-- =====================================================================
set t.grupo = '08 Links de pago y Mercado Pago';
-- el backend usa la clave de servicio
set role authenticated; set test.uid = :'AT';
select crear_prestamo(id, 1000, hoy(), 12) as pm from clientes where dni = '10000019' \gset
reset role;
select id as pmq1 from cuotas where prestamo_id = :'pm' and numero = 1 \gset
set role service_role;
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pm', :'pmq1', 313.45, now() + interval '3 days', :'CT') returning id as l1 \gset
reset role;
set role authenticated; set test.uid = :'CT';
select registrar_pago(:'pmq1', 313.45, hoy(), 'efectivo');
reset role;
select t.ok('Pagar en caja anula el link', (select estado = 'anulado' and nota ilike '%pag%' from enlaces_pago where id = :'l1'));
set role service_role;
select t.ok('Pago por link anulado queda para revisar', registrar_pago_en_linea(:'l1', 'mp-1', 313.45) = 'revisar');
select t.ok('...y no crea un pago', (select count(*) from pagos where prestamo_id = :'pm') = 1);
select id as pmq2 from cuotas where prestamo_id = :'pm' and numero = 2 \gset
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pm', :'pmq2', 313.45, now() + interval '3 days', :'CT') returning id as l2 \gset
select t.ok('Importe distinto queda para revisar', registrar_pago_en_linea(:'l2', 'mp-2', 300) = 'revisar');
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pm', :'pmq2', 313.45, now() + interval '3 days', :'CT') returning id as l3 \gset
select t.ok('Pago correcto se registra', registrar_pago_en_linea(:'l3', 'mp-3', 313.45) = 'registrado');
select t.ok('...como Mercado Pago', (select metodo from pagos where cuota_id = :'pmq2') = 'mercado_pago');
select t.ok('...y el link queda pagado', (select estado from enlaces_pago where id = :'l3') = 'pagado');
select t.ok('Aviso repetido de MP no paga dos veces', registrar_pago_en_linea(:'l3', 'mp-3', 313.45) = 'ya_registrado');
select t.ok('...sigue habiendo 2 pagos', (select count(*) from pagos where prestamo_id = :'pm') = 2);
select id as pmq3 from cuotas where prestamo_id = :'pm' and numero = 3 \gset
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pm', :'pmq3', 313.45, now() + interval '3 days', :'CT') returning id as l4 \gset
reset role;
set role authenticated; set test.uid = :'CT';
select registrar_pago(:'pmq3', 100, hoy(), 'efectivo');
reset role;
select t.ok('Un pago parcial anula el link abierto de la cuota', (select estado from enlaces_pago where id = :'l4') = 'anulado');
set role authenticated; set test.uid = :'CP';
select t.ok('Cobranzas Piura no ve links de Trujillo', (select count(*) from enlaces_pago) = 0);
reset role;

-- =====================================================================
set t.grupo = '09 Usuarios y permisos';
select t.err('Nadie puede ser recepcionista', format($$update perfiles set rol = 'recepcionista' where id = %L$$, :'AT'), 'recepcionista');
set role authenticated; set test.uid = :'AT';
select t.ok('Asesor solo ve su propio perfil', (select count(*) from perfiles) = 1);
select t.ok('Asesor no se sube a administrador',
  coalesce(t.v(format($$update perfiles set rol = 'administrador' where id = %L returning rol::text$$, :'AT')), 'asesor') = 'asesor'
  and (select rol from perfiles where id = :'AT') = 'asesor');
select t.ok('Asesor no cambia la tasa',
  coalesce(t.v($$update configuracion set valor = 1 where clave = 'tasa_interes_pct' returning 1$$), 'no') = 'no');
set test.uid = :'A';
select t.ok('Admin ve todos los perfiles', (select count(*) from perfiles) = 8);
select t.ok('Admin puede cambiar configuración',
  t.v($$update configuracion set valor = 30 where clave = 'tasa_interes_pct' returning 1$$) = '1');
reset role;

-- =====================================================================
set t.grupo = '10 Cobranza e indicadores';
set role authenticated; set test.uid = :'CT';
select t.ok('Cobranzas registra una gestión',
  t.v(format($$insert into notificaciones (cliente_id, prestamo_id, medio, comentario, registrado_por) values (%L, %L, 'llamada', 'Promete pagar', %L) returning 1$$, :'c2', :'p2', :'CT')) = '1');
set test.uid = :'CP';
select t.err('Cobranzas Piura no registra gestión de Trujillo',
  format($$insert into notificaciones (cliente_id, prestamo_id, medio, comentario, registrado_por) values (%L, %L, 'llamada', 'x', %L)$$, :'c2', :'p2', :'CP'), 'row-level');
set test.uid = :'AT';
set test.uid = :'G';
select t.ok('Indicadores: total de préstamos coincide',
  (select total_prestamos from v_indicadores) = (select count(*) from prestamos));
select t.ok('Indicadores: saldo pendiente coincide',
  (select saldo_total_pendiente from v_indicadores) = (select sum(saldo_pendiente) from prestamos));
select t.ok('Indicadores por sede suman el total',
  (select sum(total_prestamos) from v_indicadores_sede) = (select total_prestamos from v_indicadores));
select t.ok('Hay préstamos vencidos y cancelados en indicadores',
  (select prestamos_vencidos >= 1 and prestamos_cancelados >= 2 from v_indicadores));
reset role;

-- =====================================================================
set t.grupo = '11 Integridad final';
select t.ok('Todo saldo de préstamo = suma de saldos de sus cuotas',
  not exists (select 1 from prestamos p where p.saldo_pendiente <> (select coalesce(sum(saldo), 0) from cuotas where prestamo_id = p.id)));
select t.ok('Todo total = suma de montos de sus cuotas',
  not exists (select 1 from prestamos p where p.total_a_pagar <> (select coalesce(sum(monto), 0) from cuotas where prestamo_id = p.id)));
select t.ok('Préstamos sin saldo están cancelados',
  not exists (select 1 from prestamos where saldo_pendiente = 0 and estado <> 'cancelado'));
select t.ok('Todos los préstamos tienen contrato guardado', not exists (select 1 from prestamos where contrato is null));
select t.ok('Lo pagado en cuotas = suma de pagos',
  (select sum(monto_pagado) from cuotas) = (select sum(importe) from pagos));

-- =====================================================================
set t.grupo = '12 Libro de Reclamaciones';
-- El backend inserta con la service key (service_role)
set role service_role; set test.uid = '';
insert into reclamos (sede, cliente_nombre, cliente_tipo_doc, cliente_documento, cliente_telefono,
                      cliente_email, cliente_domicilio, tipo, detalle, pedido) values
 ('trujillo', 'Cliente Uno', 'DNI', '11112222', '900000001', 'uno@x.pe', 'Calle 1 123', 'reclamo',
  'Me cobraron de más en una cuota', 'Devolución del exceso'),
 ('piura', 'Cliente Dos', 'DNI', '33334444', '900000002', 'dos@x.pe', 'Calle 2 456', 'queja',
  'Mala atención en ventanilla', 'Mejor trato');
reset role;
select id as rc1 from reclamos where sede = 'trujillo' \gset
select t.ok('Código RC-000001', (select bool_and(codigo ~ '^RC-[0-9]{6}$') from reclamos));
select t.ok('Nace pendiente', (select bool_and(estado = 'pendiente') from reclamos));
set role anon;
select t.err('Anónimo no ve reclamos', 'select count(*) from reclamos', 'permission');
select t.err('Anónimo no inserta directo',
  $$insert into reclamos (sede, cliente_nombre, cliente_tipo_doc, cliente_documento, cliente_telefono, cliente_email, cliente_domicilio, tipo, detalle, pedido) values ('trujillo','Spam Spam','DNI','99998888','900000009','s@x.pe','Calle 9 999','queja','xxxxxxxxxxxx','yyyyyy')$$,
  'permission');
reset role;
set role authenticated; set test.uid = :'AT';
select t.ok('El asesor no ve reclamos (53)', (select count(*) from reclamos) = 0);
select t.err('Asesor no inserta directo',
  $$insert into reclamos (sede, cliente_nombre, cliente_tipo_doc, cliente_documento, cliente_telefono, cliente_email, cliente_domicilio, tipo, detalle, pedido) values ('trujillo','Spam Spam','DNI','99998888','900000009','s@x.pe','Calle 9 999','queja','xxxxxxxxxxxx','yyyyyy')$$,
  'permission');
select t.err('Asesor no responde', format('select responder_reclamo(%L, %L)', :'rc1', 'Respuesta suficiente'), 'autorizado|permiso');
set test.uid = :'CP';
select t.ok('El otro asesor tampoco', (select count(*) from reclamos) = 0);
set test.uid = :'G';
select t.ok('Gerente ve todas las sedes', (select count(*) from reclamos) = 2);
select t.err('Respuesta muy corta', format('select responder_reclamo(%L, %L)', :'rc1', 'ok'), 'al menos 10');
select responder_reclamo(:'rc1', 'Se devolverá el exceso en 5 días.');
select t.ok('Queda respondido y firmado por el gerente',
  (select estado = 'respondido' and respondido_por = :'G' and respondido_at is not null from reclamos where id = :'rc1'));
select t.err('No se responde dos veces', format('select responder_reclamo(%L, %L)', :'rc1', 'Otra respuesta más'), 'ya fue respondido');
select t.err('Gerente no edita directo', format($$update reclamos set respuesta = 'cambiada' where id = %L$$, :'rc1'), 'permission');
reset role;
select t.err('Nadie borra reclamos', format('delete from reclamos where id = %L', :'rc1'), 'no se pueden eliminar');
select t.err('Los datos del cliente no se modifican', format($$update reclamos set detalle = 'otro texto' where id = %L$$, :'rc1'), 'no se pueden modificar');

-- =====================================================================
set t.grupo = '13 Medios de pago y varios pagos por cuota';
set role authenticated; set test.uid = :'AT';
select crear_prestamo(:'c3', 1000, hoy() - 95, 12) as p4 \gset
reset role;
select id as m1 from cuotas where prestamo_id = :'p4' and numero = 1 \gset
select id as m2 from cuotas where prestamo_id = :'p4' and numero = 2 \gset
select id as m3 from cuotas where prestamo_id = :'p4' and numero = 3 \gset
set role authenticated; set test.uid = :'CT';
select t.err('Transferencia sin número de operación', format($$select registrar_pago(%L, 313.45, hoy(), 'transferencia')$$, :'m1'), 'número de operación');
-- la cuota 1 está vencida: lo recibido cubre primero la mora y el resto va a la cuota
set test.uid = :'A';   -- pagos con fecha pasada
select t.ok('Primer pago parcial en efectivo (mora + 100)',
  t.v(format($$select registrar_pago(%L, mora_pendiente(%L, hoy() - 2) + 100, hoy() - 2, 'efectivo')$$, :'m1', :'m1')) is not null);
select t.ok('La cuota queda con saldo', (select saldo from cuotas where id = :'m1') = 213.45);
select t.ok('Tras amortizar, la mora se detiene', mora_pendiente(:'m1', hoy() - 1) = 0);
select t.ok('Un segundo pago parcial también vale',
  t.v(format($$select registrar_pago(%L, 50, hoy() - 1, 'efectivo')$$, :'m1')) is not null
  and (select saldo from cuotas where id = :'m1') > 0);
select t.voucher('OP-778899', :'m1');
select t.voucher('OP-123', :'m3');
select t.ok('Tercer pago por transferencia la completa',
  t.v(format($$select registrar_pago(%L, saldo + mora_pendiente(%L, hoy() - 1), hoy() - 1, 'transferencia', ' OP-778899 ') from cuotas where id = %L$$, :'m1', :'m1', :'m1')) is not null);
set test.uid = :'CT';
select t.ok('Guarda el número de operación sin espacios',
  (select referencia from pagos where cuota_id = :'m1' and metodo = 'transferencia') = 'OP-778899');
select t.ok('Cuota 1 pagada con 3 pagos', (select saldo = 0 from cuotas where id = :'m1')
  and (select count(*) from pagos where cuota_id = :'m1') = 3);
select t.err('Varios medios no se pasan de la cuota', format($$select registrar_pago_dividido(%L, hoy(), '[{"metodo":"efectivo","importe":300},{"metodo":"efectivo","importe":300}]')$$, :'m2'), 'supera el saldo|como máximo');
select t.ok('Si falla, no queda ningún pago (todo o nada)', (select count(*) from pagos where cuota_id = :'m2') = 0);
select t.err('Más de cinco medios', format($$select registrar_pago_dividido(%L, hoy(), '[{"metodo":"efectivo","importe":1},{"metodo":"efectivo","importe":1},{"metodo":"efectivo","importe":1},{"metodo":"efectivo","importe":1},{"metodo":"efectivo","importe":1},{"metodo":"efectivo","importe":1}]')$$, :'m2'), 'entre uno y cinco');
select t.err('Yape dividido sin N.º de operación', format($$select registrar_pago_dividido(%L, hoy(), '[{"metodo":"yape","importe":313.45}]')$$, :'m2'), 'operación');
-- en efectivo, un solo decimal (47): los céntimos que faltan pasan a la cuota 3
select t.ok('Mismo medio dos veces (efectivo + efectivo)',
  t.v(format($$select array_length(registrar_pago_dividido(%L, hoy(), jsonb_build_array(
    jsonb_build_object('metodo', 'efectivo', 'importe', 200),
    jsonb_build_object('metodo', 'efectivo', 'importe', trunc((113.45 + mora_pendiente(%L, hoy())) * 10) / 10))), 1)$$, :'m2', :'m2')) = '2');
select t.ok('Cuota 2 pagada', (select saldo from cuotas where id = :'m2') = 0);
select t.ok('Efectivo + transferencia en una operación',
  t.v(format($$select array_length(registrar_pago_dividido(%L, hoy(), jsonb_build_array(
    jsonb_build_object('metodo', 'transferencia', 'importe', 13.45 + mora_pendiente(%L, hoy()), 'referencia', 'OP-123'),
    jsonb_build_object('metodo', 'efectivo', 'importe', 300))), 1)$$, :'m3', :'m3')) = '2');
select t.err('Tarjeta no', format($$select registrar_pago(id, 100, hoy(), 'tarjeta') from cuotas where prestamo_id = %L and numero = 4$$, :'p4'), 'no aceptado|tarjeta');
select t.ok('Pago parcial en efectivo y luego por Yape',
  t.v(format($$select registrar_pago(id, 100, hoy(), 'efectivo') from cuotas where prestamo_id = %L and numero = 4$$, :'p4')) is not null
  and t.v(format($$select registrar_pago(id, 50, hoy(), 'yape', '12345678') from cuotas where prestamo_id = %L and numero = 4$$, :'p4')) is not null);
set test.uid = :'AT';
reset role;
set role anon;
select t.err('Anónimo no llama registrar_pago_dividido', format($$select registrar_pago_dividido(%L, hoy(), '[]')$$, :'m3'), 'permission');
reset role;
select t.ok('Integridad: saldo = suma de cuotas',
  (select saldo_pendiente from prestamos where id = :'p4') = (select sum(saldo) from cuotas where prestamo_id = :'p4'));
select t.ok('Integridad: pagado en cuotas = suma de pagos',
  (select sum(monto_pagado) from cuotas where prestamo_id = :'p4') = (select sum(importe) from pagos where prestamo_id = :'p4'));

-- =====================================================================
set t.grupo = '14 Mora y extrajudicial';
select t.ok('Mora diaria 1 %', (select valor from configuracion where clave = 'mora_diaria_pct') = 1);
set role authenticated; set test.uid = :'AT';
-- pm1: la cuota 1 venció hace 10 días · pm2: hace 5 · pe1: nunca pagó · pe2: paga tarde
-- Cada uno a un cliente distinto: un cliente con atraso no recibe otro préstamo (26)
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
select 'natural', (10000040 + g)::text, 'Cliente', 'MORA ' || g, '987655' || lpad(g::text, 3, '0'), 'trujillo'
  from generate_series(1, 4) g;
select crear_prestamo(id, 1000, hoy() - 39, 12) as pm1 from clientes where dni = '10000041' \gset
select crear_prestamo(id, 1000, hoy() - 34, 12) as pm2 from clientes where dni = '10000042' \gset
select crear_prestamo(id, 1000, hoy() - 500, 12) as pe1 from clientes where dni = '10000043' \gset
select crear_prestamo(id, 1000, hoy() - 360, 12) as pe2 from clientes where dni = '10000044' \gset
reset role;
select id as mq1 from cuotas where prestamo_id = :'pm1' and numero = 1 \gset
select id as mq2 from cuotas where prestamo_id = :'pm1' and numero = 2 \gset
select id as nq1 from cuotas where prestamo_id = :'pm2' and numero = 1 \gset
select id as peq1 from cuotas where prestamo_id = :'pe1' and numero = 1 \gset
set role authenticated; set test.uid = :'CT';
select t.ok('10 días de atraso, compuesta: 313.45 × (1.01^10 − 1) = 32.79', mora_pendiente(:'mq1', hoy()) = 32.79);
select t.ok('Cuota por vencer no tiene mora', mora_pendiente(:'mq2', hoy()) = 0);
select t.ok('Pagar el día del vencimiento no genera mora', mora_pendiente(:'mq1', hoy() - 10) = 0);
select t.ok('v_cuotas muestra días de atraso y mora', (select dias_atraso = 10 and mora = 32.79 from v_cuotas where id = :'mq1'));
select t.ok('v_prestamos suma la mora', (select estado_actual = 'vencido' and mora_pendiente = 32.79 from v_prestamos where id = :'pm1'));
select t.ok('Por cobrar muestra la mora', (select mora_pendiente from v_cobranza where prestamo_id = :'pm1') = 32.79);
select t.ok('mora_de_cuota da el total a cobrar', (mora_de_cuota(:'mq1')->>'total')::numeric = 313.45 + 32.79);
-- 61: se puede pagar menos que la mora: se descuenta de la mora y la cuota queda igual
select registrar_pago(:'mq1', 20, hoy(), 'efectivo') as pgm0 \gset
select t.ok('Un pago menor a la mora va todo a la mora (61)',
  (select mora = 20 and importe = 0 from pagos where id = :'pgm0') and (select saldo from cuotas where id = :'mq1') = 313.45);
select t.ok('...la mora pendiente baja a 12.79', mora_pendiente(:'mq1', hoy()) = 12.79);
select t.ok('...y detiene la mora hasta el siguiente vencimiento', mora_pendiente(:'mq1', hoy() + 5) = 12.79);
select t.ok('...pero no reinicia los 360 días para judicial', fecha_extrajudicial(:'pm1') = (select fecha_vencimiento from cuotas where id = :'mq1') + 360);
select t.ok('...y los S/ 20 en efectivo entran a la caja', (select monto from caja_movimientos where pago_id = :'pgm0') = 20);
select registrar_pago(:'mq1', 313.45, hoy(), 'efectivo') as pgm \gset
select t.ok('Lo recibido cubre primero la mora y el resto va a la cuota',
  (select mora = 12.79 and importe = 300.66 from pagos where id = :'pgm') and (select saldo from cuotas where id = :'mq1') = 12.79);
select t.ok('La caja suma la cuota y la mora cobradas', (select monto from caja_movimientos where pago_id = :'pgm') = 313.45);
select t.ok('Mora del día ya cobrada', mora_pendiente(:'mq1', hoy()) = 0);
select t.ok('Otro pago parcial también vale', t.v(format($$select registrar_pago(%L, 10, hoy(), 'efectivo')$$, :'mq1')) is not null);
select registrar_pago(:'mq1', 2.79, hoy(), 'efectivo');   -- el pago parcial de 10 ya se registró
select t.ok('Cuota pagada: el préstamo vuelve a vigente sin mora',
  (select saldo from cuotas where id = :'mq1') = 0
  and (select estado_actual = 'vigente' and mora_pendiente = 0 from v_prestamos where id = :'pm1'));
reset role;

-- Link de pago de una cuota vencida: el importe incluye la mora del día
set role service_role;
insert into enlaces_pago (prestamo_id, cuota_id, importe, mora, vence_at, creado_por)
values (:'pm2', :'nq1', 313.45 + 10, 10, now() + interval '1 day', :'CT') returning id as lm1 \gset
select t.ok('Link con mora vieja queda para revisar', registrar_pago_en_linea(:'lm1', 'mp-mora-1', 323.45) = 'revisar');
insert into enlaces_pago (prestamo_id, cuota_id, importe, mora, vence_at, creado_por)
values (:'pm2', :'nq1', 313.45 + 15.99, 15.99, now() + interval '1 day', :'CT') returning id as lm2 \gset
select t.ok('Link con la mora del día se registra', registrar_pago_en_linea(:'lm2', 'mp-mora-2', 329.44) = 'registrado');
select t.ok('...separando cuota y mora', (select importe = 313.45 and mora = 15.99 from pagos where cuota_id = :'nq1'));
reset role;

-- Extrajudicial
set role authenticated; set test.uid = :'CT';
select t.ok('360 días sin pagar: extrajudicial', (select estado_actual from v_prestamos where id = :'pe1') = 'extrajudicial');
select t.ok('Sin pagos, el año corre desde la cuota impaga más antigua',
  (select fecha_extrajudicial = (hoy() - 471 + 360) from v_prestamos where id = :'pe1'));
select t.ok('Sale de Por cobrar', (select count(*) from v_cobranza where prestamo_id = :'pe1') = 0);
select t.err('No recibe pagos en caja',
  format($$select registrar_pago(%L, 313.45 + mora_pendiente(%L, hoy()), hoy(), 'efectivo')$$, :'peq1', :'peq1'), 'cobranza judicial');
reset role;
set role service_role;
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pe1', :'peq1', 313.45, now() + interval '1 day', :'CT') returning id as le1 \gset
select t.ok('Pago por link de un extrajudicial queda para revisar', registrar_pago_en_linea(:'le1', 'mp-ext-1', 313.45) = 'revisar');
reset role;
select t.ok('...y no crea pagos', (select count(*) from pagos where prestamo_id = :'pe1') = 0);
set role authenticated; set test.uid = :'CT';
select t.ok('Antes de pagar, el año corre desde la cuota más antigua',
  (select estado_actual = 'vencido' and fecha_extrajudicial = (hoy() - 331 + 360) from v_prestamos where id = :'pe2'));
set test.uid = :'A';
select registrar_pago(id, saldo + mora_pendiente(id, hoy() - 290), hoy() - 290, 'efectivo')
  from cuotas where prestamo_id = :'pe2' and numero = 1;
select t.ok('Un pago reinicia los 360 días: corren desde el último pago',
  (select estado_actual = 'vencido' and fecha_extrajudicial = (hoy() - 290 + 360) from v_prestamos where id = :'pe2'));
set test.uid = :'G';
select t.ok('Indicadores cuentan los extrajudiciales', (select prestamos_extrajudiciales >= 1 from v_indicadores));
reset role;

-- =====================================================================
set t.grupo = '15 N.º de operación único';
-- Cuota 4 de p4 (grupo 13): tiene saldo y aún no vence
select id as u4 from cuotas where prestamo_id = :'p4' and numero = 4 \gset
select t.voucher('OP-5555', :'u4');
select t.voucher('OP-990011', :'u4');
set role authenticated; set test.uid = :'CT';
select t.err('Transferencia con N.º de operación ya usado', format($$select registrar_pago(%L, 10, hoy(), 'transferencia', 'OP-778899')$$, :'u4'), 'ya está registrado');
select t.err('Ignora mayúsculas y espacios', format($$select registrar_pago(%L, 10, hoy(), 'transferencia', '  op-778899 ')$$, :'u4'), 'ya está registrado');
select t.err('Yape con N.º de operación ya usado', format($$select registrar_pago(%L, 10, hoy(), 'yape', 'yp-1001')$$, :'u4'), 'ya está registrado');
select t.err('Repetido dentro de un mismo pago dividido', format($$select registrar_pago_dividido(%L, hoy(),
  '[{"metodo":"transferencia","importe":5,"referencia":"OP-5555"},{"metodo":"transferencia","importe":5,"referencia":"op-5555"}]')$$, :'u4'), 'ya está registrado');
select t.ok('...y no guarda ninguno de los dos', (select count(*) from pagos where upper(referencia) = 'OP-5555') = 0);
select t.ok('El mismo número en otro medio sí vale (Yape vs transferencia)',
  t.v(format($$select registrar_pago(%L, 10, hoy(), 'yape', 'OP-778899')$$, :'u4')) is not null);
select t.ok('Un número nuevo se registra normal',
  t.v(format($$select registrar_pago(%L, 10, hoy(), 'transferencia', 'OP-990011')$$, :'u4')) is not null);
reset role;
select t.err('El índice lo impide aunque se salte el trigger',
  $$alter table pagos disable trigger pagos_referencia_unica;
    insert into pagos (cuota_id, prestamo_id, importe, fecha_pago, metodo, saldo_cuota, saldo_prestamo, referencia)
    select cuota_id, prestamo_id, importe, fecha_pago, metodo, saldo_cuota, saldo_prestamo, 'op-990011'
      from pagos where referencia = 'OP-990011'$$, 'pagos_referencia_unica_idx');
alter table pagos enable trigger pagos_referencia_unica;

-- =====================================================================
set t.grupo = '16 Mora con pausa y búsqueda en otras sedes';
-- Requerimiento 3: 1 % diario sobre lo que falta; un pago con la cuota vencida
-- detiene la mora hasta el vencimiento de la siguiente cuota (+30 días)
-- Cada préstamo atrasado con su propio cliente: con atraso no recibe otro préstamo (26)
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
select 'natural', (10000050 + g)::text, 'Cliente', 'PAUSA ' || g, '987657' || lpad(g::text, 3, '0'), 'trujillo'
  from generate_series(1, 4) g;
select crear_prestamo(id, 1000, hoy() - 120, 12) as pz from clientes where dni = '10000051' \gset
reset role;
select id as zq1, fecha_vencimiento as zv from cuotas where prestamo_id = :'pz' and numero = 1 \gset
set role authenticated; set test.uid = :'A';   -- pagos con fecha pasada
select t.ok('Antes de amortizar: 5 días compuestos = 313.45 × (1.01^5 − 1) = 15.99', mora_pendiente(:'zq1', :'zv'::date + 5) = 15.99);
select registrar_pago(:'zq1', 115.99, :'zv'::date + 5, 'efectivo') as pz1 \gset
select t.ok('El pago parcial cubre la mora y 100 de la cuota', (select mora = 15.99 and importe = 100 from pagos where id = :'pz1'));
select t.ok('Sin mora hasta el vencimiento de la siguiente cuota', mora_pendiente(:'zq1', :'zv'::date + 30) = 0);
select t.ok('Al día siguiente vuelve sobre lo que falta: 213.45 × 1 % = 2.13', mora_pendiente(:'zq1', :'zv'::date + 31) = 2.13);
select t.ok('10 días después de la pausa: 213.45 × (1.01^10 − 1) = 22.33', mora_pendiente(:'zq1', :'zv'::date + 40) = 22.33);
-- los 5 días antes del abono ya se pagaron: quedan 10 con mora pendiente (36)
select t.ok('mora_de_cuota cuenta solo los días con mora pendiente (10)',
  (mora_de_cuota(:'zq1', :'zv'::date + 40)->>'dias_mora')::int = 10
  and (mora_de_cuota(:'zq1', :'zv'::date + 40)->>'base')::numeric = 213.45);
select registrar_pago(:'zq1', 22.33 + 50, :'zv'::date + 40, 'efectivo') as pz2 \gset
select t.ok('Otro pago después de la pausa vuelve a pausar; luego corre sobre lo que queda (163.45 × 1 %)',
  mora_pendiente(:'zq1', :'zv'::date + 60) = 0 and mora_pendiente(:'zq1', :'zv'::date + 61) = 1.63);
select t.ok('Completar la cuota con la mora del día', t.v(format(
  $$select registrar_pago(%L, saldo + mora_pendiente(%L, %L::date + 61), %L::date + 61, 'efectivo') from cuotas where id = %L$$,
  :'zq1', :'zq1', :'zv', :'zv', :'zq1')) is not null);
select t.ok('...y queda pagada', (select saldo from cuotas where id = :'zq1') = 0);
-- Un pago antes de vencer no pausa ni baja la base
set test.uid = :'AT';
select crear_prestamo(id, 1000, hoy() - 50, 12) as py from clientes where dni = '10000052' \gset
reset role;
select id as yq1, fecha_vencimiento as yv from cuotas where prestamo_id = :'py' and numero = 1 \gset
set role authenticated; set test.uid = :'A';
select registrar_pago(:'yq1', 13.45, :'yv'::date, 'efectivo');
select t.ok('Pago a tiempo: la mora corre desde el día siguiente sobre lo que falta (300 × (1.01² − 1))', mora_pendiente(:'yq1', :'yv'::date + 2) = 6.03);

-- Requerimiento 1: al buscar se ven préstamos de otras sedes, marcados con su sede
set test.uid = :'CP';
select t.ok('Cobranzas Piura encuentra préstamos de Trujillo al buscar',
  (select count(*) > 0 and bool_and(sede = 'trujillo') from buscar_prestamos_otras_sedes('Pérez')));
select t.ok('...con su estado y saldo', (select bool_and(estado_actual is not null and saldo_pendiente is not null)
  from buscar_prestamos_otras_sedes('Pérez')));
select t.ok('...pero no ve su detalle', (select count(*) from prestamos where id = :'p1') = 0);
set test.uid = :'CT';
select t.ok('Su propia sede no sale como otra sede', (select count(*) from buscar_prestamos_otras_sedes('Pérez')) = 0);
select t.ok('Con menos de 2 letras no busca', (select count(*) from buscar_prestamos_otras_sedes('P')) = 0);
set test.uid = :'G';
select t.ok('El gerente ya ve todas: no hay otras sedes', (select count(*) from buscar_prestamos_otras_sedes('Pérez')) = 0);
reset role;
set role anon;
select t.err('Anónimo no busca en otras sedes', $$select * from buscar_prestamos_otras_sedes('Pérez')$$, 'permission');
reset role;

-- =====================================================================
set t.grupo = '17 Fecha de hoy y sin abono mínimo';
select t.ok('Sin abono mínimo (29): el parámetro está en 0', (select valor from configuracion where clave = 'abono_minimo_pct') = 0);
set role authenticated; set test.uid = :'AT';
select crear_prestamo(id, 1000, hoy() - 120, 12) as pw from clientes where dni = '10000053' \gset
select crear_prestamo(id, 1000, hoy() - 120, 12) as pv from clientes where dni = '10000054' \gset
reset role;
select id as wq1, fecha_vencimiento as wv from cuotas where prestamo_id = :'pw' and numero = 1 \gset
select id as vq1, fecha_vencimiento as vv from cuotas where prestamo_id = :'pv' and numero = 1 \gset
set role authenticated; set test.uid = :'CT';
select t.err('Cobranzas registra solo con la fecha de hoy', format($$select registrar_pago(%L, mora_pendiente(%L, hoy() - 1) + 100, hoy() - 1, 'efectivo')$$, :'wq1', :'wq1'), 'fecha de hoy');
set test.uid = :'A';
select t.ok('El administrador sí registra con fecha pasada',
  t.v(format($$select registrar_pago(%L, 15.99 + 20, %L::date + 5, 'efectivo')$$, :'wq1', :'wv')) is not null);
select t.ok('Un abono chico (S/ 20, menos del 10 % de la cuota) ya detiene la mora', mora_pendiente(:'wq1', :'wv'::date + 20) = 0);
select t.ok('...y vuelve tras el siguiente vencimiento sobre lo que falta (293.45 × 1 %)', mora_pendiente(:'wq1', :'wv'::date + 31) = 2.93);
select t.ok('El abono chico reinicia los 360 días para cobranza judicial',
  fecha_extrajudicial(:'pw') = (:'wv'::date + 5 + 360));
select registrar_pago(:'vq1', mora_pendiente(:'vq1', :'vv'::date + 5) + 0.10, :'vv'::date + 5, 'efectivo');
select t.ok('Hasta un abono de S/ 0.10 cuenta: reinicia los 360 días',
  fecha_extrajudicial(:'pv') = (:'vv'::date + 5 + 360));
select t.ok('...y detiene la mora', mora_pendiente(:'vq1', :'vv'::date + 20) = 0);
reset role;

-- =====================================================================
set t.grupo = '18 Préstamo nuevo con atrasos';
-- Del grupo 14: 10000044 (pe2) sigue vencido, 10000043 (pe1) está en cobranza judicial
-- y 10000041 (pm1) ya se puso al día
select id as cv from clientes where dni = '10000044' \gset
select id as cj from clientes where dni = '10000043' \gset
select id as cd from clientes where dni = '10000041' \gset
select codigo as pe2_cod from prestamos where id = :'pe2' \gset
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
select 'natural', (10000044 + g)::text, 'Cliente', 'NUEVO ' || g, '987656' || lpad(g::text, 3, '0'), 'trujillo'
  from generate_series(1, 2) g;
select id as cn1 from clientes where dni = '10000045' \gset
select id as cn2 from clientes where dni = '10000046' \gset
select t.err('Cliente con préstamo vencido no recibe otro', format('select crear_prestamo(%L, 100, hoy(), 6)', :'cv'), 'CLIENTE_CON_ATRASO');
select t.err('...y el mensaje dice cuál préstamo', format('select crear_prestamo(%L, 100, hoy(), 6)', :'cv'), :'pe2_cod');
select t.err('Cliente en cobranza judicial no recibe otro', format('select crear_prestamo(%L, 100, hoy(), 6)', :'cj'), 'cobranza judicial');
select t.err('Tampoco con fecha pasada', format('select crear_prestamo(%L, 100, hoy() - 400, 6)', :'cv'), 'CLIENTE_CON_ATRASO');
select t.err('Ni enviando una solicitud al gerente', format($$select solicitar_prestamo(%L, 100, 6, 'Lo necesita')$$, :'cv'), 'CLIENTE_CON_ATRASO');
select t.ok('Cliente que ya se puso al día sí recibe otro', t.v(format('select crear_prestamo(%L, 100, hoy(), 6)', :'cd')) is not null);
-- Sin restricción de fecha (para pruebas): futura, o anterior al registro del cliente (cn1 se creó hoy).
-- Como administrador, para no chocar con el límite diario del asesor.
set test.uid = :'A';
select t.ok('Fecha de otorgamiento futura permitida', t.v(format('select crear_prestamo(%L, 100, hoy() + 30, 6)', :'cn1')) is not null);
select t.ok('Fecha anterior al registro del cliente permitida', t.v(format('select crear_prestamo(%L, 100, hoy() - 20, 6)', :'cn1')) is not null);
select t.ok('...y queda con esa fecha', (select min(fecha_otorgamiento) from prestamos where cliente_id = :'cn1')
  < (select (created_at at time zone 'America/Lima')::date from clientes where id = :'cn1'));
-- Solicitud enviada con el cliente al día; antes de aprobarla el cliente se atrasa
set test.uid = :'AT';
select solicitar_prestamo(:'cn2', 100, 6, 'Campaña') as sx \gset
set test.uid = :'A';
select crear_prestamo(:'cn2', 100, hoy() - 40, 6);
set test.uid = :'G';
select t.err('El gerente no aprueba si el cliente se atrasó', format($$select resolver_solicitud(%L, true, 'ok')$$, :'sx'), 'CLIENTE_CON_ATRASO');
select t.ok('...y la solicitud sigue pendiente', (select estado from solicitudes_prestamo where id = :'sx') = 'pendiente');
reset role;
select t.ok('Ningún mensaje dice "cobranza extrajudicial"',
  (select count(*) from pg_proc where prosrc like '%cobranza extrajudicial%') = 0);
select t.err('El asesor no consulta atrasos directamente', format('set role authenticated; select prestamos_con_atraso(%L)', :'cv'), 'permission');
reset role;

-- =====================================================================
set t.grupo = '19 Link y QR de Mercado Pago por un abono';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000050', 'Cliente', 'QR ABONO', '987656050', 'trujillo') returning id as cqa \gset
select crear_prestamo(:'cqa', 1000, hoy() - 40, 12) as pa \gset
reset role;
select id as aq1 from cuotas where prestamo_id = :'pa' and numero = 1 \gset
select mora_pendiente(:'aq1', hoy()) as amora \gset
set role service_role;
insert into enlaces_pago (prestamo_id, cuota_id, importe, mora, vence_at, creado_por)
values (:'pa', :'aq1', :amora + 100, :amora, now() + interval '1 day', :'CT') returning id as la1 \gset
select t.ok('Un link por un abono se registra', registrar_pago_en_linea(:'la1', 'mp-abono-1', :amora + 100) = 'registrado');
select t.ok('...cubre la mora y 100 de la cuota', (select importe = 100 and mora = :amora and saldo_cuota = 213.45 and metodo = 'mercado_pago'
  from pagos where cuota_id = :'aq1'));
select t.ok('...la cuota queda con saldo', (select saldo from cuotas where id = :'aq1') = 213.45);
select t.ok('...y el préstamo baja solo por lo abonado', (select saldo_pendiente from prestamos where id = :'pa') = 3761.45 - 100);
select t.ok('El abono por QR también detiene la mora', mora_pendiente(:'aq1', hoy()) = 0);
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pa', :'aq1', 300, now() + interval '1 day', :'CT') returning id as la2 \gset
select t.ok('Un abono que pasa el saldo de la cuota queda para revisar', registrar_pago_en_linea(:'la2', 'mp-abono-2', 300) = 'revisar');
insert into enlaces_pago (prestamo_id, cuota_id, importe, vence_at, creado_por)
values (:'pa', :'aq1', 213.45, now() + interval '1 day', :'CT') returning id as la3 \gset
select t.ok('El resto de la cuota por QR la completa', registrar_pago_en_linea(:'la3', 'mp-abono-3', 213.45) = 'registrado');
select t.ok('...y la cuota queda pagada', (select saldo from cuotas where id = :'aq1') = 0);
reset role;

-- =====================================================================
set t.grupo = '20 Boletas y facturas';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000060', 'Cliente', 'BOLETA', '987656060', 'trujillo') returning id as cb \gset
insert into representantes (dni, nombres, apellidos) values ('10000061', 'Rep', 'FACTURA') returning id as rf \gset
insert into clientes (tipo, ruc, razon_social, representante_id, telefono, direccion, sede)
values ('juridica', '20999999990', 'EMPRESA FACTURA SAC', :'rf', '987656061', 'Av. Siempre Viva 1', 'trujillo') returning id as cf \gset
select crear_prestamo(:'cb', 1000, hoy() - 10, 12) as pb \gset
select crear_prestamo(:'cf', 1000, hoy() - 40, 12) as pf \gset
reset role;
select id as bq1 from cuotas where prestamo_id = :'pb' and numero = 1 \gset
select id as fq1 from cuotas where prestamo_id = :'pf' and numero = 1 \gset
select t.ok('Cuota 1 de S/ 1 000 al 30 %: 300 de interés y 13.45 de capital',
  (select interes = 300 and capital = 13.45 from cuotas where id = :'bq1'));
select t.ok('Los capitales de las cuotas suman el préstamo', (select sum(capital) from cuotas where prestamo_id = :'pb') = 1000);
select t.ok('Interés + capital = cuota en todas', (select bool_and(interes + capital = monto) from cuotas where prestamo_id = :'pb'));
-- Desde 44 el comprobante no se emite solo: los pagos de los grupos anteriores esperan a que el cliente lo pida
select t.ok('Los pagos anteriores quedan sin comprobante hasta que el cliente lo pide',
  (select count(*) from pagos p where not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id)) > 0);
select t.ok('Pagos anteriores repartidos: interés + capital = importe', (select bool_and(interes + capital = importe) from pagos));

set role authenticated; set test.uid = :'CT';
select t.pagar(:'bq1', hoy(), '[{"metodo":"efectivo","importe":100}]') as r1 \gset
reset role;
select (:'r1'::jsonb ->> 'comprobante')::uuid as cb1 \gset
select t.ok('Abono de 100: todo va a interés', (select interes = 100 and capital = 0 from pagos where cuota_id = :'bq1'));
select t.ok('A un cliente con DNI se le emite boleta', (select tipo = 'boleta' and serie = 'B001' and doc_tipo = 'DNI' from comprobantes where id = :'cb1'));
select t.ok('IGV incluido: 100 = 84.75 + 15.25', (select gravado = 84.75 and igv = 15.25 and inafecto = 0 and total = 100 from comprobantes where id = :'cb1'));
select t.voucher('OP-COMP-1', :'bq1');
set role authenticated; set test.uid = :'CT';
select t.pagar(:'bq1', hoy(), '[{"metodo":"efectivo","importe":100},{"metodo":"transferencia","importe":113.45,"referencia":"OP-COMP-1"}]') as r2 \gset
reset role;
select (:'r2'::jsonb ->> 'comprobante')::uuid as cb2 \gset
select t.ok('Dos medios en una operación: un solo comprobante', (select count(*) from comprobante_pagos where comprobante_id = :'cb2') = 2);
select t.ok('El resto: 200 de interés y 13.45 de capital; el comprobante lleva todo el pago (38) y el IGV va sobre toda la cuota (39)',
  (select interes = 200 and capital = 13.45 and total = 213.45 and gravado = 180.89 and igv = 32.56 from comprobantes where id = :'cb2'));
select t.ok('Numeración correlativa sin saltos', (select b.numero = a.numero + 1 from comprobantes a, comprobantes b where a.id = :'cb1' and b.id = :'cb2'));
select id as bq2 from cuotas where prestamo_id = :'pb' and numero = 2 \gset
set role authenticated; set test.uid = :'CT';
select t.pagar(:'bq2', hoy(), '[{"metodo":"efectivo","importe":296}]') as r3 \gset
select t.pagar(:'bq2', hoy(), '[{"metodo":"efectivo","importe":17.45}]') as r4 \gset
reset role;
select t.ok('Un pago que solo cubre capital también lleva comprobante (38)',
  (select capital = 17.45 and interes = 0 and total = 17.45 and gravado = 14.79 and igv = 2.66 from comprobantes where id = (:'r4'::jsonb ->> 'comprobante')::uuid));

select mora_pendiente(:'fq1', hoy()) as fmora \gset
set role authenticated; set test.uid = :'CT';
select t.pagar(:'fq1', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', :fmora + 50))) as r5 \gset
select mora_pendiente(:'fq1', hoy()) as fmora2 \gset
select pagar_cuota(:'fq1', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'yape', 'referencia', 'YP-EMP-56', 'importe', :fmora2 + 20))) -> 'pagos' ->> 0 as pg56 \gset
select t.err('La empresa (RUC 20) no puede pedir boleta (56)',
  format($$select emitir_comprobante_de_pago(%L, 'boleta')$$, :'pg56'), 'solo puede recibir factura');
select emitir_comprobante_de_pago(:'pg56', 'factura') as cf56 \gset
select t.ok('...recibe factura', (select tipo from comprobantes where id = :'cf56') = 'factura');
reset role;
select (:'r5'::jsonb ->> 'comprobante')::uuid as cf1 \gset
select t.ok('Empresa: factura por defecto, con RUC y dirección',
  (select tipo = 'factura' and serie = 'F001' and doc_tipo = 'RUC' and doc_numero = '20999999990' and cliente_direccion = 'Av. Siempre Viva 1' from comprobantes where id = :'cf1'));
select t.ok('La mora va como operación inafecta', (select inafecto = :fmora and interes = 50 and total = :fmora + 50 from comprobantes where id = :'cf1'));

set role authenticated; set test.uid = :'CP';
select t.ok('Cobranzas de otra sede no ve el comprobante', (select count(*) from comprobantes where id = :'cb1') = 0);
set test.uid = :'CT';
select t.ok('Cobranzas de la sede sí lo ve', (select count(*) from comprobantes where id = :'cb1') = 1);
select t.err('Nadie emite comprobantes a mano', format($$select emitir_comprobante(array[%L]::uuid[])$$, :'bq1'), 'permission');
reset role;
select t.err('Los comprobantes no se borran', format('delete from comprobantes where id = %L', :'cb1'), 'no se pueden');

-- =====================================================================
set t.grupo = '21 Cobro en otras sedes';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000070', 'Cliente', 'OTRASEDE', '987657070', 'trujillo') returning id as co \gset
select crear_prestamo(:'co', 1000, hoy() - 5, 12) as po \gset
set test.uid = :'CP';
select t.ok('Antes de cobrar, Piura no ve el préstamo de Trujillo', (select count(*) from v_prestamos where id = :'po') = 0);
select t.ok('Lo encuentra al buscar, con su sede',
  (select sede = 'trujillo' from buscar_prestamos_otras_sedes('OTRASEDE') where id = :'po'));
select prestamo_para_cobro(:'po') as dc \gset
select t.ok('Trae lo necesario para cobrarlo',
  jsonb_array_length(:'dc'::jsonb -> 'cuotas') = 12 and (:'dc'::jsonb ->> 'sede') = 'trujillo'
  and (:'dc'::jsonb ->> 'telefono') = '987657070');
select (:'dc'::jsonb -> 'cuotas' -> 0 ->> 'id')::uuid as oq1 \gset
select t.ok('Calcula la mora de una cuota de otra sede', (mora_de_cuota(:'oq1') ->> 'saldo')::numeric = 313.45);
select t.pagar(:'oq1', hoy(), '[{"metodo":"yape","importe":313.45,"referencia":"YP-OTRA-SEDE-1"}]') as ro \gset
select t.ok('Cobranzas Piura cobra la cuota de Trujillo', (select saldo from cuotas where id = :'oq1') = 0);
select t.ok('...ve su constancia', (select count(*) from pagos where cuota_id = :'oq1') = 1);
select t.ok('...ve su boleta', (select count(*) from comprobantes where id = (:'ro'::jsonb ->> 'comprobante')::uuid) = 1);
select t.ok('...y el préstamo que atendió', (select count(*) from v_prestamos where id = :'po') = 1);
select t.ok('Los demás préstamos de Trujillo siguen ocultos',
  (select count(*) from v_prestamos where sede = 'trujillo' and id <> :'po') = 0);
select t.ok('Registra el envío de un link al cliente que atendió',
  t.v(format($$insert into notificaciones (cliente_id, prestamo_id, medio, comentario, registrado_por) values (%L, %L, 'whatsapp', 'Link', %L) returning 1$$, :'co', :'po', :'CP')) = '1');
set test.uid = :'AT';
select t.ok('El asesor también pide datos de cobro (50)', t.v(format($$select prestamo_para_cobro(%L)::text$$, :'po')) is not null);
reset role;

-- =====================================================================
set t.grupo = '22 Transferencia con voucher validado';
set role authenticated; set test.uid = :'AP';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000080', 'Cliente', 'VOUCHER', '987658080', 'piura') returning id as cv8 \gset
select crear_prestamo(:'cv8', 1000, hoy() - 5, 12) as pvo \gset
reset role;
select id as vqo from cuotas where prestamo_id = :'pvo' and numero = 1 \gset
set role authenticated; set test.uid = :'CP';
select t.err('Sin voucher aprobado no se registra una transferencia',
  format($$select registrar_pago(%L, 100, hoy(), 'transferencia', 'OP-SIN-FOTO')$$, :'vqo'), 'voucher');
select t.err('El cajero no crea vouchers a mano',
  format($$insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por) values (%L, %L, 100, 'OP-X1', 'h', 'aprobado', %L)$$, :'pvo', :'vqo', :'CP'), 'permission|row-level');
select t.err('El cajero no llama a la función del backend',
  format($$select pagar_transferencia_validada(%L)$$, :'vqo'), 'permission');
reset role;
-- el backend (clave de servicio) guarda un voucher rechazado y otro aprobado
set role service_role;
insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, motivos, registrado_por)
values (:'pvo', :'vqo', 100, 'OP-RECH-1', 'foto-r', 'rechazado', '{"El beneficiario no es Préstamos Castillo"}', :'CP');
insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por)
values (:'pvo', :'vqo', 100, 'OP-VOUCH-1', 'foto-a', 'aprobado', :'CP') returning id as va \gset
select t.err('La misma foto no se aprueba dos veces',
  format($$insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por) values (%L, %L, 100, 'OP-OTRO', 'foto-a', 'aprobado', %L)$$, :'pvo', :'vqo', :'CP'), 'duplicate|unique');
select pagar_transferencia_validada(:'va') as rv \gset
reset role;
select t.ok('El voucher aprobado registra el pago', (:'rv'::jsonb ->> 'ok')::boolean
  and (select metodo = 'transferencia' and referencia = 'OP-VOUCH-1' and importe = 100 from pagos where id = (:'rv'::jsonb -> 'pagos' ->> 0)::uuid));
select t.ok('...a nombre del cajero que tomó la foto',
  (select registrado_por::text from pagos where id = (:'rv'::jsonb -> 'pagos' ->> 0)::uuid) = :'CP');
select t.ok('...sin comprobante todavía: el cliente lo pide después de pagar', (:'rv'::jsonb ->> 'comprobante') is null);
set role authenticated; set test.uid = :'CP';
select t.ok('...y el cajero emite la boleta que pide',
  t.v(format($$select emitir_comprobante_de_pago(%L, 'boleta')$$, (:'rv'::jsonb -> 'pagos' ->> 0))) is not null);
reset role;
select t.ok('El voucher queda unido al pago', (select pago_id is not null from vouchers_transferencia where id = :'va'));
set role service_role;
select t.err('Un voucher ya usado no paga dos veces', format($$select pagar_transferencia_validada(%L)$$, :'va'), 'ya se usó');
reset role;
set role authenticated; set test.uid = :'CP';
select t.err('Un voucher rechazado no habilita la transferencia',
  format($$select registrar_pago(%L, 50, hoy(), 'transferencia', 'OP-RECH-1')$$, :'vqo'), 'voucher');
select t.ok('Cobranzas ve los vouchers de su sede', (select count(*) from vouchers_transferencia where prestamo_id = :'pvo') = 2);
set test.uid = :'CT';
select t.ok('Cobranzas de otra sede no los ve', (select count(*) from vouchers_transferencia where prestamo_id = :'pvo') = 0);
reset role;
-- si el pago falla (la cuota ya cambió), el voucher queda rechazado con el motivo
set role service_role;
insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por)
values (:'pvo', :'vqo', 99999, 'OP-VOUCH-2', 'foto-b', 'aprobado', :'CP') returning id as vb \gset
select pagar_transferencia_validada(:'vb') as rb \gset
reset role;
select t.ok('Si el pago falla, devuelve el motivo', not (:'rb'::jsonb ->> 'ok')::boolean and (:'rb'::jsonb ->> 'mensaje') ~* 'supera');
select t.ok('...y el voucher queda rechazado', (select resultado = 'rechazado' and pago_id is null from vouchers_transferencia where id = :'vb'));

-- =====================================================================
set t.grupo = '23 Préstamos a clientes de otras sedes';
set role authenticated; set test.uid = :'AP';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000090', 'Cliente', 'PIURANO', '987659090', 'piura') returning id as cx1 \gset
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000091', 'Otro', 'PIURANO', '987659091', 'piura') returning id as cx2 \gset
set test.uid = :'AT';
select t.ok('Antes de prestarle, el asesor de Trujillo no ve al cliente de Piura', (select count(*) from clientes where id = :'cx1') = 0);
select t.ok('Lo encuentra por DNI, con su sede',
  (select sede = 'piura' and nombre_mostrar ilike '%PIURANO%' from buscar_clientes_otras_sedes('10000090')));
select t.err('No se registra de nuevo en otra sede: el DNI es único',
  $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede) values ('natural','10000090','Cliente','PIURANO','987659090','trujillo')$$, 'duplicate|unique|duplicada');
select t.ok('Su propia sede no sale en la búsqueda de otras sedes',
  (select count(*) from buscar_clientes_otras_sedes('10000001')) = 0);
select t.ok('Trae capital activo y atrasos para prestarle',
  (select (d ->> 'capital_activo')::numeric = 0 and jsonb_array_length(d -> 'atrasos') = 0 and d ->> 'sede' = 'piura'
     from (select cliente_para_prestamo(:'cx1') as d) x));
select crear_prestamo(:'cx1', 1000, hoy(), 12) as px \gset
select t.ok('El asesor de Trujillo le otorga el préstamo', (select count(*) from cuotas where prestamo_id = :'px') = 12);
select t.ok('El préstamo es de la sede del cliente', sede_de_prestamo(:'px') = 'piura');
select t.ok('...a nombre del asesor que lo otorgó', (select created_by::text from prestamos where id = :'px') = :'AT');
select t.ok('Quien lo otorgó ve el préstamo y al cliente',
  (select count(*) from v_prestamos where id = :'px') = 1 and (select count(*) from clientes where id = :'cx1') = 1);
select t.ok('...pero no edita al cliente de otra sede',
  t.v(format($$update clientes set telefono = '987000000' where id = %L returning 1$$, :'cx1')) is null);
select t.ok('Los demás clientes de Piura siguen ocultos', (select count(*) from clientes where sede = 'piura' and id <> :'cx1') = 0);
select t.ok('Cuenta para su límite diario', monto_otorgado_hoy(:'AT') >= 1000);
select solicitar_prestamo(:'cx2', 20000, 12, 'Cliente con negocio estable') as sx \gset
select t.ok('Envía una solicitud para un cliente de otra sede y la ve',
  (select count(*) from v_solicitudes where id = :'sx') = 1);
set test.uid = :'AP';
select t.ok('El asesor de Piura también ve el préstamo', (select count(*) from v_prestamos where id = :'px') = 1);
set test.uid = :'CT';
select t.ok('Cobranzas de Trujillo no lo ve', (select count(*) from v_prestamos where id = :'px') = 0);
select t.ok('Todo asesor busca clientes de otras sedes (50)', (select count(*) from buscar_clientes_otras_sedes('10000090')) > 0);
select t.ok('...y pide sus datos para prestar', t.v(format($$select cliente_para_prestamo(%L)::text$$, :'cx1')) is not null);
reset role;
set role anon;
select t.err('Anónimo no busca clientes', $$select * from buscar_clientes_otras_sedes('10000090')$$, 'permission');
reset role;

-- =====================================================================
set t.grupo = '24 Fecha simulada para pruebas';
select (now() at time zone 'America/Lima')::date as hoy_real \gset
select t.ok('Sin días simulados, hoy() es la fecha real', hoy() = :'hoy_real'::date);
select mora_pendiente(:'vqo', hoy()) as mora_antes \gset
insert into configuracion (clave, valor, descripcion) values ('dias_simulados', 40, 'prueba');
select t.ok('Con 40 días simulados, hoy() se adelanta 40 días', hoy() = :'hoy_real'::date + 40);
select t.ok('La mora corre con la fecha simulada', mora_pendiente(:'vqo', hoy()) > :mora_antes);
set role authenticated; set test.uid = :'CP';
select t.ok('Los usuarios también ven la fecha simulada', hoy() = :'hoy_real'::date + 40);
reset role;
delete from configuracion where clave = 'dias_simulados';
select t.ok('Al borrarla, vuelve la fecha real', hoy() = :'hoy_real'::date);

-- =====================================================================
set t.grupo = '25 Días con mora pendiente';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000095', 'Cliente', 'DIASMORA', '987659095', 'trujillo') returning id as cdm \gset
select crear_prestamo(:'cdm', 1000, hoy() - 70, 12) as pdm \gset
reset role;
select id as dq1, fecha_vencimiento as dv from cuotas where prestamo_id = :'pdm' and numero = 1 \gset
select t.ok('Sin abonos: días con mora = días de atraso',
  (select (d ->> 'dias_mora')::int = 5 and (d ->> 'dias_atraso')::int = 5 from (select mora_de_cuota(:'dq1', :'dv'::date + 5) as d) x));
-- abono 5 días después del vencimiento (paga esos 5 días de mora); pausa hasta el vencimiento + 30
set role authenticated; set test.uid = :'A';
select registrar_pago(:'dq1', mora_pendiente(:'dq1', :'dv'::date + 5) + 100, :'dv'::date + 5, 'efectivo');
reset role;
select t.ok('Durante la pausa no hay días con mora', (mora_de_cuota(:'dq1', :'dv'::date + 15) ->> 'dias_mora')::int = 0);
select t.ok('Tras el abono y la pausa: 40 días de atraso, pero 10 con mora pendiente',
  (select (d ->> 'dias_mora')::int = 10 and (d ->> 'dias_atraso')::int = 40 from (select mora_de_cuota(:'dq1', :'dv'::date + 40) as d) x));
select t.ok('La mora pendiente es de esos 10 días, sobre lo que falta: 213.45 × (1.01^10 − 1)', mora_pendiente(:'dq1', :'dv'::date + 40) = 22.33);
set role authenticated; set test.uid = :'CT';
select t.ok('La vista de cuotas trae los días con mora de hoy',
  (select dias_mora = dias_mora_pendiente(id, hoy()) and dias_mora > 0 and dias_mora < dias_atraso from v_cuotas where id = :'dq1'));
reset role;

-- =====================================================================
set t.grupo = '26 Factura para personas con RUC';
select t.ok('RUC 10 de un DNI con su dígito verificador', ruc_de_dni('12345678') = '10123456781');
select t.ok('RUC 10 de otro DNI', ruc_de_dni('10000250') = '10100002502');
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, direccion, sede, ruc)
values ('natural', '10000250', 'Persona', 'CON RUC', '987656070', 'Jr. Negocio 70', 'trujillo', ruc_de_dni('10000250'))
returning id as cr \gset
select t.err('Una persona no puede tener un RUC que no es de su DNI',
  $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede, ruc)
    values ('natural', '10000251', 'Persona', 'RUC AJENO', '987656071', 'trujillo', '10100002502')$$, 'cliente_natural_ok');
select t.err('Ni un RUC 10 con el dígito verificador mal',
  $$insert into clientes (tipo, dni, nombres, apellidos, telefono, sede, ruc)
    values ('natural', '10000252', 'Persona', 'DIGITO MAL', '987656072', 'trujillo', '10100002520')$$, 'cliente_natural_ok');
select t.err('Una empresa sigue necesitando RUC 20',
  format($$insert into clientes (tipo, ruc, razon_social, representante_id, telefono, sede)
           values ('juridica', '10100002502', 'EMPRESA MAL', %L, '987656073', 'trujillo')$$, :'rf'), 'cliente_juridica_ok');
select crear_prestamo(:'cr', 1000, hoy() - 10, 12) as pr \gset
reset role;
select id as rq1 from cuotas where prestamo_id = :'pr' and numero = 1 \gset
set role authenticated; set test.uid = :'CT';
select t.pagar(:'rq1', hoy(), '[{"metodo":"efectivo","importe":100}]') as r7 \gset
select t.pagar(:'rq1', hoy(), '[{"metodo":"efectivo","importe":100}]', 'factura') as r8 \gset
reset role;
select (:'r7'::jsonb ->> 'comprobante')::uuid as cr1 \gset
select (:'r8'::jsonb ->> 'comprobante')::uuid as cr2 \gset
select t.ok('Persona con RUC: boleta por defecto, con su DNI',
  (select tipo = 'boleta' and serie = 'B001' and doc_tipo = 'DNI' and doc_numero = '10000250' from comprobantes where id = :'cr1'));
select t.ok('Persona con RUC: si la pide, factura con su RUC 10',
  (select tipo = 'factura' and serie = 'F001' and doc_tipo = 'RUC' and doc_numero = '10100002502' from comprobantes where id = :'cr2'));
select t.ok('Cliente sin RUC: boleta por defecto',
  (select tipo = 'boleta' from comprobantes where id = :'cb1'));
set role authenticated; set test.uid = :'AT';
update clientes set ruc = ruc_de_dni(dni) where id = :'cb';
select t.ok('Se le puede registrar el RUC a un cliente que ya existe', (select ruc = '10100000607' from clientes where id = :'cb'));
reset role;

-- =====================================================================
set t.grupo = '27 Comprobante con todo el pago';
select t.ok('Todo pago cobrado con su comprobante pedido lo tiene (grupo 20)',
  (select count(*) from pagos p where p.prestamo_id in (:'pb', :'pf')
      and not exists (select 1 from comprobante_pagos cp where cp.pago_id = p.id)) = 0);
select t.ok('Total = interés + mora + capital en todos',
  (select bool_and(interes + inafecto + capital = total) from comprobantes));
select t.ok('El total del comprobante = lo pagado (importe + mora) en todos',
  (select bool_and(c.total = x.pagado) from comprobantes c
     join (select cp.comprobante_id, sum(p.importe + p.mora) as pagado
             from comprobante_pagos cp join pagos p on p.id = cp.pago_id group by 1) x on x.comprobante_id = c.id));
select t.err('No se acepta un total que no cuadra',
  format($$insert into comprobantes (tipo, serie, numero, fecha_emision, prestamo_id, cliente_id, doc_tipo, doc_numero,
           cliente_nombre, interes, gravado, igv, inafecto, capital, total)
           values ('boleta', 'B001', 999999, hoy(), %L, %L, 'DNI', '10000060', 'X', 100, 84.75, 15.25, 0, 50, 100)$$, :'pb', :'cb'),
  'comprobantes_montos_ok');

-- =====================================================================
set t.grupo = '28 IGV sobre toda la cuota';
select t.ok('Valor de venta + IGV = interés + capital en todos',
  (select bool_and(gravado + igv = interes + capital) from comprobantes));
select t.ok('El IGV es el 18 % del valor de venta (±1 céntimo) en todos',
  (select bool_and(abs(igv - round(gravado * 0.18, 2)) <= 0.01) from comprobantes));
select t.ok('La mora sigue inafecta: no entra al valor de venta',
  (select gravado = round(50 / 1.18, 2) and inafecto = :fmora from comprobantes where id = :'cf1'));
reset role;

-- =====================================================================
set t.grupo = '31 Mora compuesta sobre lo que falta';
select t.ok('Cuota de 100, 1 día: 1 % de 100 = 1.00', round(100 * (power(1.01, 1) - 1), 2) = 1.00);
select t.ok('Cuota de 100, 2 días: 1 % de 100 + 1 % de 101 = 2.01', round(100 * (power(1.01, 2) - 1), 2) = 2.01);
select t.ok('mora_acumulada usa la misma fórmula (313.45, 2 días)', mora_pendiente(:'yq1', :'yv'::date + 2) = round(300 * (power(1.01, 2) - 1), 2));
select t.ok('La base de la mora es lo que falta de la cuota', (mora_de_cuota(:'zq1', :'zv'::date + 40) ->> 'base')::numeric < 313.45);
=======
set t.grupo = '29 La factura pide RUC y lo valida';
select t.ok('RUC con dígito verificador correcto', ruc_valido('20000000001') and ruc_valido(ruc_de_dni('12345678')));
select t.ok('RUC con dígito verificador mal', not ruc_valido('20000000002'));
select t.ok('RUC que no empieza en 10 ni 20', not ruc_valido('30000000001') and not ruc_valido('2000000001'));
select t.err('Una empresa nueva no puede tener un RUC con el dígito mal',
  format($$insert into clientes (tipo, ruc, razon_social, representante_id, telefono, sede)
           values ('juridica', '20000000002', 'EMPRESA DIGITO MAL', %L, '987656080', 'trujillo')$$, :'rf'), 'clientes_ruc_valido');
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, direccion, sede)
values ('natural', '10000253', 'Persona', 'PIDE FACTURA', '987656081', 'Jr. Factura 81', 'trujillo')
returning id as cv \gset
select crear_prestamo(:'cv', 1000, hoy() - 10, 12) as pv \gset
set test.uid = :'CT';
select t.err('RUC con letras o incompleto',
  format($$select registrar_ruc_para_factura(%L, '1010000253')$$, :'pv'), '11 dígitos');
select t.err('RUC con el dígito verificador mal',
  format($$select registrar_ruc_para_factura(%L, %L)$$, :'pv', left(ruc_de_dni('10000253'), 10) ||
         ((right(ruc_de_dni('10000253'), 1)::int + 1) % 10)), 'dígito verificador');
select t.err('RUC válido pero de otra persona',
  format($$select registrar_ruc_para_factura(%L, %L)$$, :'pv', ruc_de_dni('12345678')), 'no es del cliente');
select t.err('Una persona natural no puede facturar con un RUC 20',
  format($$select registrar_ruc_para_factura(%L, '20000000001')$$, :'pv'), 'no es del cliente');
select t.err('Una empresa no puede cambiar su RUC al facturar',
  format($$select registrar_ruc_para_factura(%L, '20000000001')$$, :'pf'), 'tiene registrado');
select t.ok('El RUC de la empresa se valida', registrar_ruc_para_factura(:'pf', '20999999990') = '20999999990');
select t.ok('El RUC 10 de su DNI se valida y queda en su ficha',
  registrar_ruc_para_factura(:'pv', ruc_de_dni('10000253')) = ruc_de_dni('10000253'));
reset role;
select t.ok('Queda guardado en el cliente', (select ruc = ruc_de_dni('10000253') from clientes where id = :'cv'));
select id as vq1 from cuotas where prestamo_id = :'pv' and numero = 1 \gset
set role authenticated; set test.uid = :'CT';
select t.pagar(:'vq1', hoy(), '[{"metodo":"efectivo","importe":100}]', 'factura') as r9 \gset
reset role;
select t.ok('Con el RUC validado, sale factura con ese RUC',
  (select tipo = 'factura' and doc_tipo = 'RUC' and doc_numero = ruc_de_dni('10000253')
     from comprobantes where id = (:'r9'::jsonb ->> 'comprobante')::uuid));

-- =====================================================================
set t.grupo = '30 Boleta o factura después de pagar';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000097', 'Persona', 'SINRUC', '987659097', 'trujillo') returning id as cn \gset
select crear_prestamo(:'cn', 1000, hoy() - 5, 12) as pn \gset
reset role;
select id as nq1 from cuotas where prestamo_id = :'pn' and numero = 1 \gset
set role authenticated; set test.uid = :'CT';
select pagar_cuota(:'nq1', hoy(), '[{"metodo":"efectivo","importe":50},{"metodo":"efectivo","importe":30}]') as rn \gset
select (:'rn'::jsonb -> 'pagos' ->> 0) as pn1, (:'rn'::jsonb -> 'pagos' ->> 1) as pn2 \gset
select t.ok('Registrar el pago ya no emite el comprobante',
  (:'rn'::jsonb ->> 'comprobante') is null
  and (select count(*) from comprobante_pagos where pago_id in (:'pn1', :'pn2')) = 0);
select t.err('Sin elegir no se emite', format($$select emitir_comprobante_de_pago(%L, null)$$, :'pn1'), 'boleta o factura');
select t.err('Persona sin RUC: solo boleta (60)', format($$select emitir_comprobante_de_pago(%L, 'factura')$$, :'pn1'), 'solo se le puede emitir boleta');
select t.err('...aunque dé un RUC en caja (60)', format($$select emitir_comprobante_de_pago(%L, 'factura', %L)$$, :'pn1', ruc_de_dni('10000097')), 'solo se le puede emitir boleta');
set test.uid = :'CP';
select t.err('Cobranzas de otra sede no emite el de un pago que no cobró', format($$select emitir_comprobante_de_pago(%L, 'boleta')$$, :'pn1'), 'sede|permiso');
reset role;
-- en su ficha se marca "Tiene RUC": su RUC 10 (37)
update clientes set ruc = ruc_de_dni('10000097') where id = :'cn';
set role authenticated; set test.uid = :'CT';
select t.err('Con RUC, no se puede poner otro RUC (60)', format($$select emitir_comprobante_de_pago(%L, 'factura', '10123456789')$$, :'pn2'), 'no se puede cambiar');
select emitir_comprobante_de_pago(:'pn2', 'factura') as cn1 \gset
select t.ok('Factura con el RUC 10 de su ficha', (select tipo = 'factura' and doc_tipo = 'RUC' and doc_numero = ruc_de_dni('10000097') from comprobantes where id = :'cn1'));
select t.ok('...un solo comprobante para los dos medios de la operación', (select count(*) from comprobante_pagos where comprobante_id = :'cn1') = 2);
select t.err('Un pago con comprobante no se emite dos veces', format($$select emitir_comprobante_de_pago(%L, 'boleta')$$, :'pn1'), 'ya tiene comprobante');
reset role;

-- ==============================================================
-- =====================================================================
set t.grupo = '32 Cobranza judicial a los 360 días';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000098', 'Cliente', 'JUDICIAL HOY', '987659098', 'trujillo') returning id as cj1 \gset
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000099', 'Cliente', 'JUDICIAL MANANA', '987659099', 'trujillo') returning id as cj2 \gset
-- como el ejemplo: préstamo del 22/11/2025, cuota 1 el 21/12/2025, judicial el 16/12/2026 (389 días después)
select crear_prestamo(:'cj1', 1000, hoy() - 389, 12) as pj1 \gset
select crear_prestamo(:'cj2', 1000, hoy() - 388, 12) as pj2 \gset
reset role;
select t.ok('La cuota 1 vence 29 días después del préstamo (30 contando el día de entrega)',
  (select fecha_vencimiento = hoy() - 360 from cuotas where prestamo_id = :'pj1' and numero = 1));
select t.ok('Sin pagos, el día 360 desde la cuota impaga ya es judicial', es_extrajudicial(:'pj1') and fecha_extrajudicial(:'pj1') = hoy());
select t.ok('El día 359 todavía no', not es_extrajudicial(:'pj2') and fecha_extrajudicial(:'pj2') = hoy() + 1);
select t.ok('Los mensajes dicen 360 días', (select count(*) from pg_proc where prosrc like '%(1 año sin pagos)%') = 0);

-- =====================================================================
set t.grupo = '33 Efectivo con un solo decimal';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000100', 'Cliente', 'EFECTIVO', '987659100', 'trujillo') returning id as ce \gset
-- 2 cuotas de S/ 706.13 + S/ 706.12 (préstamo de 1000 en 2 cuotas), la 1 vence en 29 días: sin mora
select crear_prestamo(:'ce', 1000, hoy(), 2) as pe \gset
reset role;
select id as eq1, monto as em1 from cuotas where prestamo_id = :'pe' and numero = 1 \gset
select id as eq2, monto as em2 from cuotas where prestamo_id = :'pe' and numero = 2 \gset
set role authenticated; set test.uid = :'CT';
select t.err('En efectivo no se aceptan céntimos sueltos',
  format($$select pagar_cuota(%L, hoy(), '[{"metodo":"efectivo","importe":100.05}]')$$, :'eq1'), 'un solo decimal');
select t.ok('Con un decimal sí', t.v(format($$select pagar_cuota(%L, hoy(), '[{"metodo":"efectivo","importe":100.50}]')$$, :'eq1')) is not null);
-- a la cuota 1 le faltan ahora (monto − 100.50); se paga todo menos los céntimos sueltos
select (trunc((:em1 - 100.50) * 10) / 10)::numeric(12,2) as resto1, (:em1 - 100.50 - trunc((:em1 - 100.50) * 10) / 10)::numeric(12,2) as cent1 \gset
select pagar_cuota(:'eq1', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', :resto1)));
select t.ok('La cuota queda pagada aunque falten céntimos', (select saldo = 0 from cuotas where id = :'eq1'));
select t.ok('...y esos céntimos pasan a la cuota siguiente', (select monto = :em2 + :cent1 from cuotas where id = :'eq2'));
select t.ok('La deuda total no cambia', (select saldo_pendiente from prestamos where id = :'pe') = (select sum(saldo) from cuotas where prestamo_id = :'pe'));
select t.ok('Queda registrado el traslado', (select count(*) from redondeos_efectivo where cuota_origen = :'eq1' and cuota_destino = :'eq2' and tipo = 'traslado' and monto = :cent1) = 1);
-- última cuota: la empresa asume los céntimos
select (select saldo from cuotas where id = :'eq2') as saldo2 \gset
select pagar_cuota(:'eq2', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', trunc(:saldo2 * 10) / 10)));
select t.ok('Última cuota: queda pagada y el préstamo se cancela',
  (select saldo = 0 from cuotas where id = :'eq2') and (select estado = 'cancelado' and saldo_pendiente = 0 from prestamos where id = :'pe'));
select t.ok('...la empresa asume la diferencia (sin cuota destino)',
  (select count(*) from redondeos_efectivo where cuota_origen = :'eq2' and cuota_destino is null and monto = :saldo2 - trunc(:saldo2 * 10) / 10) = 1);
select t.ok('Con otro medio no hay redondeo: Yape puede pagar céntimos', t.v($$select count(*) from redondeos_efectivo r join pagos g on g.id = r.pago_id where g.metodo <> 'efectivo'$$) = '0');
reset role;

-- =====================================================================
set t.grupo = '34 Efectivo: solo hacia abajo (51)';
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000101', 'Cliente', 'HACIA ABAJO', '987659101', 'trujillo') returning id as ch \gset
select crear_prestamo(:'ch', 1000, hoy(), 3) as ph \gset
reset role;
select id as hq1, saldo as hs1 from cuotas where prestamo_id = :'ph' and numero = 1 \gset
select id as hq2, monto as hm2 from cuotas where prestamo_id = :'ph' and numero = 2 \gset
select id as hq3 from cuotas where prestamo_id = :'ph' and numero = 3 \gset
select t.ok('La cuota 1 tiene céntimos sueltos (para la prueba)', round(:hs1 * 100)::int % 10 <> 0);
select ceil(:hs1 * 10) / 10 as arriba1, trunc(:hs1 * 10) / 10 as abajo1, :hs1 - trunc(:hs1 * 10) / 10 as falta1 \gset
set role authenticated; set test.uid = :'CT';
select t.err('No se cobra hacia arriba (ej.: 2.16 no se cobra 2.20)',
  format($$select pagar_cuota(%L, hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', %s)))$$, :'hq1', :arriba1), 'como máximo');
select pagar_cuota(:'hq1', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', :abajo1))) as rh \gset
select t.ok('Se cobra hacia abajo (2.10) y la cuota queda pagada', (select saldo = 0 from cuotas where id = :'hq1'));
select t.ok('...el pago queda por lo que se cobró', (select importe = :abajo1 from pagos where id = (:'rh'::jsonb -> 'pagos' ->> 0)::uuid));
select t.ok('...los céntimos que faltan pasan a la cuota siguiente', (select monto = :hm2 + :falta1 from cuotas where id = :'hq2'));
select t.ok('...y lo que debe el préstamo cuadra', (select saldo_pendiente from prestamos where id = :'ph') = (select sum(saldo) from cuotas where prestamo_id = :'ph'));
select t.ok('Queda anotado como traslado', (select count(*) from redondeos_efectivo where cuota_origen = :'hq1' and cuota_destino = :'hq2' and tipo = 'traslado' and monto = :falta1) = 1);
reset role;
-- última cuota: igual, solo hacia abajo
set role authenticated; set test.uid = :'CT';
select pagar_cuota(:'hq2', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'yape', 'importe', saldo, 'referencia', 'YP-ARRIBA-2'))) from cuotas where id = :'hq2';
reset role;
select saldo as hs3 from cuotas where id = :'hq3' \gset
set role authenticated; set test.uid = :'CT';
select t.ok('La última cuota tiene céntimos sueltos (para la prueba)', round(:hs3 * 100)::int % 10 <> 0);
select t.err('En la última cuota tampoco se cobra hacia arriba',
  format($$select pagar_cuota(%L, hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', %s)))$$, :'hq3', ceil(:hs3 * 10) / 10), 'como máximo');
select pagar_cuota(:'hq3', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', trunc(:hs3 * 10) / 10)));
select t.ok('...hacia abajo sí: la empresa asume los céntimos y el préstamo se cancela',
  (select estado = 'cancelado' from prestamos where id = :'ph')
  and (select count(*) from redondeos_efectivo where cuota_origen = :'hq3' and tipo = 'asumido') = 1);
reset role;
select t.ok('Los redondeos anteriores quedan con su tipo', (select bool_and((tipo = 'asumido') = (cuota_destino is null)) from redondeos_efectivo));

-- =====================================================================
set t.grupo = '35 Tasa de 30 % anual (TCEA)';
update configuracion set valor = (power(1.30::numeric, 1.0 / 12) - 1) * 100 where clave = 'tasa_interes_pct';
set role authenticated; set test.uid = :'AT';
select t.ok('S/ 1 000 en 12 cuotas al 30 % anual: cuota de S/ 95.79', (select monto from simular_prestamo(1000, 12, hoy()) where numero = 1) = 95.79);
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000102', 'Cliente', 'TCEA 30', '987659102', 'trujillo') returning id as ct30 \gset
select crear_prestamo(:'ct30', 1000, hoy(), 12) as pt30 \gset
reset role;
select t.ok('Total a pagar S/ 1 149.43', (select total_a_pagar = 1149.43 and monto_interes = 149.43 from prestamos where id = :'pt30'));
select t.ok('El contrato guarda la tasa exacta (TCEA 30 %)',
  (select abs(power(1 + (contrato ->> 'tasa_mensual')::numeric / 100, 12) - 1.30) < 0.0000001 from prestamos where id = :'pt30'));
select t.ok('La columna muestra 2.21 % mensual', (select tasa_interes_pct = 2.21 from prestamos where id = :'pt30'));
select t.ok('Interés de la cuota 1 con la tasa exacta: 1 000 × 2.2104 % = 22.10', (select interes = 22.10 from cuotas where prestamo_id = :'pt30' and numero = 1));
select t.ok('Interés + capital = cuota en todas', (select bool_and(interes + capital = monto) from cuotas where prestamo_id = :'pt30'));
select t.ok('Los capitales suman el préstamo', (select sum(capital) from cuotas where prestamo_id = :'pt30') = 1000);
select t.ok('Los préstamos anteriores conservan su tasa y sus cuotas', (select tasa_interes_pct = 30 and total_a_pagar = 3761.45 from prestamos where id = :'p1'));

-- =====================================================================
set t.grupo = '36 Asesor y cobranzas: un solo cargo';
select t.ok('Ya nadie tiene el cargo Cobranzas', not exists (select 1 from perfiles where rol::text = 'cobranzas'));
select t.err('No se puede volver a dar el cargo Cobranzas',
  format($$update perfiles set rol = 'cobranzas' where id = %L$$, :'AT'), 'perfiles_sin_cobranzas');
set role authenticated; set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000103', 'Cliente', 'UN SOLO CARGO', '987659103', 'trujillo') returning id as cu \gset
select crear_prestamo(:'cu', 1000, hoy() - 40, 12) as pu \gset
select id as qu from cuotas where prestamo_id = :'pu' and numero = 1 \gset
select t.ok('El asesor registra el cliente y el préstamo', (select count(*) from v_prestamos where id = :'pu') = 1);
select t.ok('...y cobra la cuota él mismo',
  t.v(format($$select t.pagar(%L, hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo', 'importe', trunc(((select saldo from cuotas where id = %L) + mora_pendiente(%L, hoy())) * 10) / 10)))::text$$, :'qu', :'qu', :'qu')) is not null);
select t.ok('...con su boleta', (select count(*) from comprobantes where prestamo_id = :'pu' and tipo = 'boleta') = 1);
select t.ok('El asesor registra una gestión de cobranza',
  t.v(format($$insert into notificaciones (cliente_id, prestamo_id, medio, comentario, registrado_por) values (%L, %L, 'llamada', 'Promete pagar', %L) returning 1$$, :'cu', :'pu', :'AT')) = '1');
select t.ok('El asesor ve los links de pago y vouchers de su sede',
  t.v($$select count(*)::text from enlaces_pago$$) is not null and t.v($$select count(*)::text from vouchers_transferencia$$) is not null);
set test.uid = :'AP';
select t.err('El asesor de otra sede no registra gestiones de un préstamo ajeno',
  format($$insert into notificaciones (cliente_id, prestamo_id, medio, comentario, registrado_por) values (%L, %L, 'llamada', 'x', %L)$$, :'cu', :'pu', :'AP'), 'row-level');
set test.uid = :'G';
select t.err('El gerente sigue sin cobrar', format($$select prestamo_para_cobro(%L)$$, :'pu'), 'autorizado|permiso');
reset role;

-- =====================================================================
set t.grupo = '37 Buscar préstamos de otras sedes por DNI o RUC (52)';
set role authenticated; set test.uid = :'AP';
select t.ok('Por DNI encuentra el préstamo de otra sede', (select count(*) from buscar_prestamos_otras_sedes('10000103') where id = :'pu') = 1);
select t.ok('Por una parte del DNI también', (select count(*) from buscar_prestamos_otras_sedes('000103') where id = :'pu') = 1);
set test.uid = :'AT';
select t.ok('Los de su sede no salen como de otra sede', (select count(*) from buscar_prestamos_otras_sedes('10000103')) = 0);
reset role;

-- =====================================================================
set t.grupo = '38 Caja por sede y reposición de fondos (54)';
select t.ok('Cada sede abrió con S/ 50 000', (select bool_and(monto = 50000) and count(*) = (select count(*) from sedes) from caja_movimientos where tipo = 'inicial'));
set role authenticated; set test.uid = :'AT';
select t.ok('El asesor solo ve la caja de su sede', (select count(*) = 1 and bool_and(sede = 'trujillo') from v_caja));
select t.err('El asesor no puede ajustar la caja', $$select ajustar_caja('trujillo', 1000, 'x')$$, 'autorizado');
select t.err('Nadie escribe directo en la caja', $$insert into caja_movimientos (sede, tipo, monto) values ('trujillo', 'ajuste', 1)$$, 'permission|permiso|row-level');
set test.uid = :'A';
select t.ok('El administrador deja la caja en lo contado', ajustar_caja('trujillo', 1000, 'Conteo') = 1000);
select t.err('El ajuste necesita motivo', $$select ajustar_caja('trujillo', 1000, '')$$, 'motivo');
set test.uid = :'AT';
insert into clientes (tipo, dni, nombres, apellidos, telefono, sede)
values ('natural', '10000104', 'Cliente', 'CAJA', '987659104', 'trujillo') returning id as cc \gset
select t.err('No presta más de lo que hay en caja', format($$select crear_prestamo(%L, 1500, hoy() - 40, 6)$$, :'cc'), 'suficiente efectivo');
select crear_prestamo(:'cc', 800, hoy() - 40, 6) as pc \gset
select t.ok('El préstamo entregado sale de la caja', (select saldo from v_caja) = 200);
select t.ok('...y queda en lo prestado hoy', (select prestado_hoy from v_caja) >= 800);
select id as qc from cuotas where prestamo_id = :'pc' and numero = 1 \gset
select t.pagar(:'qc', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo',
  'importe', trunc(((select saldo from cuotas where id = :'qc') + mora_pendiente(:'qc', hoy())) * 10) / 10))) \gset r_
select t.ok('La cuota cobrada en efectivo entra a la caja, con su mora (61)',
  (select saldo from v_caja) = 200 + (select sum(importe + mora) from pagos where cuota_id = :'qc'));
select t.ok('...y suma en cobrado hoy', (select cobrado_hoy from v_caja) >= (select sum(importe + mora) from pagos where cuota_id = :'qc'));
select saldo as caja_antes from v_caja \gset
select id as qc2 from cuotas where prestamo_id = :'pc' and numero = 2 \gset
select t.pagar(:'qc2', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'yape', 'referencia', 'YP-CAJA-1',
  'importe', (select saldo from cuotas where id = :'qc2') + mora_pendiente(:'qc2', hoy())))) \gset r_
select t.ok('Lo cobrado por Yape no entra a la caja', (select saldo from v_caja) = :'caja_antes');

select pedir_reposicion(5000, 'Para la semana') as sf \gset
select t.ok('El asesor pide reposición', (select estado = 'solicitada' and caja_al_pedir = :'caja_antes' from solicitudes_fondos where id = :'sf'));
select t.ok('Con código SF-', (select codigo like 'SF-%' from solicitudes_fondos where id = :'sf'));
select t.err('Solo una en curso por sede', $$select pedir_reposicion(100)$$, 'en curso');
select t.err('El asesor no aprueba su propia reposición', format($$select enviar_reposicion(%L, 5000)$$, :'sf'), 'autorizado');
set test.uid = :'AP';
select t.ok('La otra sede no la ve', (select count(*) from solicitudes_fondos where id = :'sf') = 0);
select t.ok('...y pide la suya aparte', pedir_reposicion(300) is not null);
set test.uid = :'G';
select t.ok('El gerente ve las de todas las sedes', (select count(*) from v_solicitudes_fondos where estado = 'solicitada') = 2);
select enviar_reposicion(:'sf', 4000, 'Va por agencia');
select t.ok('El gerente la aprueba y envía S/ 4 000', (select estado = 'enviada' and monto_enviado = 4000 from solicitudes_fondos where id = :'sf'));
select t.ok('...pero la caja no sube hasta que llegue', (select saldo from v_caja where sede = 'trujillo') = :'caja_antes');
select t.err('No se envía dos veces', format($$select enviar_reposicion(%L, 1)$$, :'sf'), 'ya fue atendida');
set test.uid = :'AT';
select t.err('No se recibe más de lo enviado', format($$select recibir_reposicion(%L, 4500)$$, :'sf'), 'más de lo enviado');
select t.ok('El asesor registra lo recibido y sube la caja', recibir_reposicion(:'sf', 4000) = :'caja_antes'::numeric + 4000);
select t.ok('La solicitud queda recibida', (select estado = 'recibida' and monto_recibido = 4000 from solicitudes_fondos where id = :'sf'));
select pedir_reposicion(1000) as sf2 \gset
set test.uid = :'G';
select t.err('Rechazar pide motivo', format($$select rechazar_reposicion(%L, '')$$, :'sf2'), 'motivo');
select rechazar_reposicion(:'sf2', 'Hay suficiente');
select t.ok('El gerente la rechaza con motivo', (select estado = 'rechazada' and respuesta = 'Hay suficiente' from solicitudes_fondos where id = :'sf2'));
set test.uid = :'AT';
select pedir_reposicion(1000) as sf3 \gset
select cancelar_reposicion(:'sf3');
select t.ok('El asesor cancela la suya si nadie la atendió', (select estado from solicitudes_fondos where id = :'sf3') = 'cancelada');
reset role;

-- =====================================================================
set t.grupo = '39 Apertura y cierre de caja (55)';
set role authenticated; set test.uid = :'AT';
select t.ok('La caja de la sede está abierta', (select abierta_at is not null from v_caja));
select t.err('No se abre dos veces', $$select abrir_caja()$$, 'ya está abierta');
select saldo as c39 from v_caja \gset
select pedir_reposicion(700, 'manual') as sf39 \gset
select t.err('Si lo contado no cuadra, pide observación', format($$select cerrar_caja(%s)$$, :'c39'::numeric - 10), 'observación');
select cerrar_caja(:'c39'::numeric - 10, 'Faltó un billete') as cierre \gset
select t.ok('El faltante queda registrado', (select diferencia = -10 and efectivo_contado = :'c39'::numeric - 10 and observacion = 'Faltó un billete' from caja_sesiones where sede = 'trujillo' and cerrada_at is not null order by cerrada_at desc limit 1));
select t.ok('...y la caja pasa a ser lo contado', (select saldo from v_caja) = :'c39'::numeric - 10);
select t.ok('La reposición no atendida queda como No atendida', (select estado from solicitudes_fondos where id = :'sf39') = 'no_atendida');
select t.ok('La caja queda cerrada', (select abierta_at is null and ultimo_cierre is not null from v_caja));
select t.err('No se cierra dos veces', $$select cerrar_caja(0)$$, 'ya está cerrada');
-- 59: la caja está abierta por defecto: el siguiente cobro en efectivo (o préstamo) la abre sola
select id as q39 from cuotas where prestamo_id = :'pc' and numero = 3 \gset
select t.pagar(:'q39', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'yape', 'referencia', 'YP-CAJA-39', 'importe', 10))) \gset r_
select t.ok('Con la caja cerrada, Yape se cobra y no la abre', (select abierta_at is null from v_caja));
select t.pagar(:'q39', hoy(), jsonb_build_array(jsonb_build_object('metodo', 'efectivo',
  'importe', trunc(((select saldo from cuotas where id = :'q39') + mora_pendiente(:'q39', hoy())) * 10) / 10))) \gset r_
select t.ok('Un cobro en efectivo la abre sola (59)', (select abierta_at is not null from v_caja));
select t.ok('Al abrirse, arranca con lo que quedó en el cierre', (select saldo_apertura = :'c39'::numeric - 10 from caja_sesiones where sede = 'trujillo' and cerrada_at is null));
reset role;
-- cierre con caja baja: pide sola lo que falta para el tope
set role authenticated; set test.uid = :'A';
select ajustar_caja('trujillo', 20000, 'Prueba de cierre');
set test.uid = :'AT';
select cerrar_caja(20000) ->> 'reposicion' as auto39 \gset
select t.ok('Al cerrar pide sola lo que falta para abrir con el tope', (select automatica and estado = 'solicitada' and monto_pedido = 30000 from solicitudes_fondos where codigo = :'auto39'));
select t.ok('El cierre queda unido a esa reposición', (select reposicion_codigo from v_caja_sesiones where sede = 'trujillo' order by cerrada_at desc limit 1) = :'auto39');
select crear_prestamo(:'cc', 100, hoy(), 6) as p59 \gset
select t.ok('Un préstamo también abre sola la caja cerrada (59)', (select abierta_at is not null from v_caja));
set test.uid = :'AP';
select t.ok('Otra sede no ve los cierres de Trujillo', (select count(*) from v_caja_sesiones where sede = 'trujillo') = 0);
set test.uid = :'G';
select t.err('El gerente no abre ni cierra cajas', $$select abrir_caja('trujillo')$$, 'autorizado');
select t.ok('...pero ve las de todas las sedes', (select count(distinct sede) from v_caja_sesiones) = (select count(*) from sedes));
reset role;

-- ---------- Resultado ----------
\o
\pset format aligned
select grupo, count(*) filter (where ok) as pasan, count(*) filter (where not ok) as fallan from t.res group by grupo order by grupo;
select count(*) filter (where ok) as total_pasan, count(*) filter (where not ok) as total_fallan from t.res;
select n, grupo, nombre, det from t.res where not ok order by n;
