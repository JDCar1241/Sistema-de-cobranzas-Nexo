-- =====================================================================
-- DATOS DE DEMOSTRACIÓN (todos ficticios) para presentar Préstamos Castillo
-- Ejecutar UNA vez en el SQL Editor de Supabase, después de 01..17.
--
-- Crea 13 clientes en Trujillo, Piura y Chiclayo con casos distintos:
-- préstamos al día, vencidos con mora (con contactos de cobranza), cancelados,
-- uno en cobranza judicial (más de 360 días sin pagar),
-- con pagos parciales de una misma cuota, pagos con Yape, una empresa y una
-- solicitud pendiente del gerente.
-- Las fechas se calculan desde hoy, así que siempre se ve "actual".
--
-- Los préstamos y pagos se crean con las mismas funciones del sistema
-- (insertar_prestamo, registrar_pago), así que
-- cumplen todas las reglas: tasa, cronograma, cuota más antigua, etc.
--
-- Necesita un administrador activo. Si hay asesores en cada
-- sede, los préstamos y pagos quedan a su nombre; si no, a nombre del admin.
-- Todo queda marcado con correo @demo.nexo.test y se borra con
-- supabase/demo/borrar_demo.sql
-- =====================================================================

-- Actúa como un usuario del sistema (para que auth.uid() y los permisos funcionen)
create or replace function pg_temp.demo_como(p_rol text, p_sede text) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  select id into v_id from perfiles
   where rol::text = p_rol and sede = p_sede and activo order by created_at limit 1;
  if v_id is null then
    select id into v_id from perfiles where rol = 'administrador' and activo order by created_at limit 1;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', 'authenticated')::text, true);
  return v_id;
end $$;

create or replace function pg_temp.demo_cliente(
  p_dni text, p_nombres text, p_apellidos text, p_telefono text, p_sede text, p_dias int
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  perform pg_temp.demo_como('asesor', p_sede);  -- los clientes los registra el asesor
  insert into clientes (tipo, dni, nombres, apellidos, telefono, correo, direccion, sede, created_at)
  values ('natural', p_dni, p_nombres, p_apellidos, p_telefono,
          lower(split_part(p_nombres, ' ', 1) || '.' || split_part(p_apellidos, ' ', 1)) || '@demo.nexo.test',
          'Av. Demostración ' || (100 + p_dias), p_sede, now() - make_interval(days => p_dias))
  returning id into v_id;
  return v_id;
end $$;

-- Préstamo otorgado hace p_dias días, registrado por un asesor de la sede
create or replace function pg_temp.demo_prestamo(
  p_cliente uuid, p_monto numeric, p_cuotas int, p_dias int
) returns uuid language plpgsql as $$
declare v_id uuid; v_sede text; v_asesor uuid;
begin
  select sede into v_sede from clientes where id = p_cliente;
  v_asesor := pg_temp.demo_como('asesor', v_sede);
  v_id := insertar_prestamo(p_cliente, p_monto, hoy() - p_dias, p_cuotas, v_asesor, true);
  update prestamos set created_at = now() - make_interval(days => p_dias) where id = v_id;
  return v_id;
end $$;

-- Paga las próximas p_n cuotas, cada una unos días antes de su vencimiento
-- Voucher aprobado de una transferencia (33_transferencias_con_voucher.sql): en el
-- sistema lo crea el backend tras leer la foto con IA. Sin el 33, no hace nada.
create or replace function pg_temp.demo_voucher(p_cuota uuid, p_ref text, p_importe numeric) returns void
language plpgsql as $$
begin
  if to_regclass('public.vouchers_transferencia') is null then return; end if;
  execute 'insert into vouchers_transferencia (prestamo_id, cuota_id, importe, referencia, foto_hash, resultado, registrado_por)
           select prestamo_id, id, $3, $2, md5($2), ''aprobado'', auth.uid() from cuotas where id = $1'
    using p_cuota, p_ref, p_importe;
end $$;

create or replace function pg_temp.demo_pagar(p_prestamo uuid, p_n int) returns void
language plpgsql as $$
declare r record; v_fecha date; v_min date; i int := 0;
begin
  -- pagos de días pasados: solo el administrador (25_fecha_de_hoy_y_abono_minimo.sql)
  perform pg_temp.demo_como('administrador', null);
  for r in select id, numero, saldo, fecha_vencimiento from cuotas
            where prestamo_id = p_prestamo and saldo > 0 order by numero limit p_n loop
    select greatest(p.fecha_otorgamiento, coalesce(max(g.fecha_pago), p.fecha_otorgamiento))
      into v_min from prestamos p left join pagos g on g.prestamo_id = p.id
     where p.id = p_prestamo group by p.fecha_otorgamiento;
    v_fecha := least(greatest(r.fecha_vencimiento - (r.numero % 4), v_min), hoy());
    if r.numero % 3 = 0 then
      perform pg_temp.demo_voucher(r.id, 'OP-' || upper(right(replace(r.id::text, '-', ''), 10)), r.saldo);
      perform registrar_pago(r.id, r.saldo, v_fecha, 'transferencia'::metodo_pago,
                             'OP-' || upper(right(replace(r.id::text, '-', ''), 10)));   -- único por cuota
    else
      perform registrar_pago(r.id, r.saldo, v_fecha, 'efectivo'::metodo_pago);
    end if;
    i := i + 1;
  end loop;
end $$;

create or replace function pg_temp.demo_contacto(
  p_prestamo uuid, p_medio text, p_comentario text, p_dias int
) returns void language plpgsql as $$
declare v_quien uuid;
begin
  v_quien := pg_temp.demo_como('asesor', sede_de_prestamo(p_prestamo));
  insert into notificaciones (cliente_id, prestamo_id, medio, comentario, fecha_contacto, registrado_por)
  select cliente_id, id, p_medio::medio_notificacion, p_comentario,
         now() - make_interval(days => p_dias), v_quien
    from prestamos where id = p_prestamo;
end $$;

-- La demostración no mueve la caja de las sedes (54)
set nexo.demo = 'on';

do $$
declare
  c uuid; p uuid; q uuid; v_rep uuid; v_ases uuid; r record; v_saldo_q numeric;
begin
  if not exists (select 1 from perfiles where rol = 'administrador' and activo) then
    raise exception 'Se necesita al menos un administrador activo';
  end if;
  if exists (select 1 from clientes where correo like '%@demo.nexo.test') then
    raise exception 'Los datos de demostración ya están cargados. Para recargarlos, ejecuta antes supabase/demo/borrar_demo.sql';
  end if;
  perform pg_temp.demo_como('administrador', null);

  -- ---------------- TRUJILLO ----------------
  -- 1. Al día: 3 cuotas pagadas a tiempo
  c := pg_temp.demo_cliente('00000101', 'Lucía', 'Ramos Torres', '900000101', 'trujillo', 105);
  p := pg_temp.demo_prestamo(c, 6000, 12, 100);
  perform pg_temp.demo_pagar(p, 3);

  -- 2. Vencido: pagó 2 y debe 3; cobranzas ya lo contactó
  c := pg_temp.demo_cliente('00000102', 'Carlos', 'Medina Quispe', '900000102', 'trujillo', 165);
  p := pg_temp.demo_prestamo(c, 2500, 6, 160);
  perform pg_temp.demo_pagar(p, 2);
  perform pg_temp.demo_contacto(p, 'llamada', 'No contestó. Se deja mensaje.', 40);
  perform pg_temp.demo_contacto(p, 'whatsapp', 'Dice que paga a fin de mes.', 12);
  perform pg_temp.demo_contacto(p, 'presencial', 'Visita a domicilio: se compromete a pagar una cuota esta semana.', 2);

  -- 3. Cancelado: pagó todas sus cuotas
  c := pg_temp.demo_cliente('00000103', 'Rosa', 'Huamán Castillo', '900000103', 'trujillo', 155);
  p := pg_temp.demo_prestamo(c, 1500, 4, 150);
  perform pg_temp.demo_pagar(p, 4);

  -- 4. Va pagando su cuota del mes por partes: efectivo, Yape y transferencia
  c := pg_temp.demo_cliente('00000104', 'Jorge', 'Salazar Vega', '900000104', 'trujillo', 75);
  p := pg_temp.demo_prestamo(c, 3000, 10, 70);
  perform pg_temp.demo_pagar(p, 2);
  perform pg_temp.demo_como('asesor', 'trujillo');
  select id into q from cuotas where prestamo_id = p and saldo > 0 order by numero limit 1;
  -- partes de la cuota (sirven con cualquier tasa): 40 % en efectivo (un decimal), 25 % por Yape y 20 % por transferencia
  select saldo into v_saldo_q from cuotas where id = q;
  perform registrar_pago(q, trunc(v_saldo_q * 0.40, 1), hoy(), 'efectivo'::metodo_pago);
  perform registrar_pago(q, round(v_saldo_q * 0.25, 2), hoy(), 'yape'::metodo_pago, '04512387');
  perform pg_temp.demo_voucher(q, 'OP-204518', round(v_saldo_q * 0.20, 2));
  perform registrar_pago(q, round(v_saldo_q * 0.20, 2), hoy(), 'transferencia'::metodo_pago, 'OP-204518');

  -- 5. Paga su cuota del mes por Yape antes de que venza
  c := pg_temp.demo_cliente('00000105', 'Ana', 'Flores Paredes', '900000105', 'trujillo', 68);
  p := pg_temp.demo_prestamo(c, 1200, 6, 65);
  perform pg_temp.demo_pagar(p, 2);
  perform pg_temp.demo_como('asesor', 'trujillo');
  select id into q from cuotas where prestamo_id = p and saldo > 0 order by numero limit 1;
  perform registrar_pago(q, (select saldo from cuotas where id = q), hoy(), 'yape'::metodo_pago, '04519962');

  -- 6. Empresa con representante legal, préstamo reciente sin pagos
  perform pg_temp.demo_como('asesor', 'trujillo');
  insert into representantes (dni, nombres, apellidos)
  values ('00000106', 'Pedro', 'Castro León') returning id into v_rep;
  insert into clientes (tipo, ruc, razon_social, representante_id, telefono, correo, direccion, sede, created_at)
  values ('juridica', '20000000109', 'INVERSIONES DEMO NORTE S.A.C.', v_rep, '044000106',
          'contacto@demo.nexo.test', 'Jr. Ejemplo 450', 'trujillo', now() - interval '12 days')
  returning id into c;
  p := pg_temp.demo_prestamo(c, 8000, 18, 10);

  -- 7. Cliente nuevo, registrado hoy, aún sin préstamo
  c := pg_temp.demo_cliente('00000107', 'Miguel', 'Torres Ríos', '900000107', 'trujillo', 0);

  -- 8. Pide más de lo que permite el tope: solicitud pendiente para el gerente
  c := pg_temp.demo_cliente('00000108', 'Elena', 'Vargas Ruiz', '900000108', 'trujillo', 45);
  p := pg_temp.demo_prestamo(c, 9000, 12, 40);
  perform pg_temp.demo_pagar(p, 1);
  v_ases := pg_temp.demo_como('asesor', 'trujillo');
  insert into solicitudes_prestamo (cliente_id, monto, plazo, motivo, solicitado_por,
                                    supera_limite_diario, supera_tope_cliente,
                                    limite_diario, otorgado_hoy, tope_cliente, capital_activo)
  select c, 5000, 12, 'Quiere ampliar su bodega. Paga puntual su préstamo actual.', v_ases,
         false, true,
         (select valor from configuracion where clave = 'limite_diario_asesor'), 0,
         (select valor from configuracion where clave = 'tope_capital_cliente'), 9000;

  -- ---------------- PIURA ----------------
  c := pg_temp.demo_cliente('00000201', 'Luis', 'Chávez Mendoza', '900000201', 'piura', 100);
  p := pg_temp.demo_prestamo(c, 4000, 12, 95);
  perform pg_temp.demo_pagar(p, 1);
  perform pg_temp.demo_contacto(p, 'llamada', 'Número apagado.', 20);
  perform pg_temp.demo_contacto(p, 'sms', 'Se envía recordatorio de las cuotas vencidas.', 6);

  c := pg_temp.demo_cliente('00000202', 'Carmen', 'Rojas Silva', '900000202', 'piura', 42);
  p := pg_temp.demo_prestamo(c, 2000, 6, 40);
  perform pg_temp.demo_pagar(p, 1);

  -- ---------------- CHICLAYO ----------------
  c := pg_temp.demo_cliente('00000301', 'Raúl', 'Díaz Campos', '900000301', 'chiclayo', 135);
  p := pg_temp.demo_prestamo(c, 5000, 12, 130);
  perform pg_temp.demo_pagar(p, 4);

  c := pg_temp.demo_cliente('00000302', 'Patricia', 'León Gutiérrez', '900000302', 'chiclayo', 125);
  p := pg_temp.demo_prestamo(c, 800, 3, 120);
  perform pg_temp.demo_pagar(p, 3);

  -- Cobranza judicial: nunca pagó y ya pasaron más de 360 días desde su primera cuota
  c := pg_temp.demo_cliente('00000303', 'Óscar', 'Mendoza Arce', '900000303', 'chiclayo', 425);
  p := pg_temp.demo_prestamo(c, 1500, 6, 420);
  perform pg_temp.demo_contacto(p, 'llamada', 'Número fuera de servicio.', 300);
  perform pg_temp.demo_contacto(p, 'presencial', 'Ya no vive en la dirección registrada.', 120);

  -- Comprobantes de los pagos de la demo: boleta (persona) o factura (empresa), como si el
  -- cliente los hubiera pedido en caja (44). Sin el 44, ya los emitió el disparador de 31/42.
  if to_regprocedure('emitir_comprobante(uuid[], text)') is not null then
    for r in select array_agg(g.id order by g.codigo) as ids
               from pagos g join prestamos p on p.id = g.prestamo_id join clientes c on c.id = p.cliente_id
              where c.correo like '%@demo.nexo.test'
                and not exists (select 1 from comprobante_pagos cp where cp.pago_id = g.id)
              group by g.cuota_id, g.created_at
              order by min(g.fecha_pago), min(g.created_at) loop
      perform emitir_comprobante(r.ids, null);
    end loop;
  end if;

  raise notice 'Datos de demostración cargados: 13 clientes.';
end $$;
reset nexo.demo;

-- Resumen de lo cargado
select c.sede, c.nombre_mostrar as cliente, v.codigo, v.monto_capital as capital,
       v.estado_actual as estado, v.saldo_pendiente as saldo
  from clientes c left join v_prestamos v on v.cliente_id = c.id
 where c.correo like '%@demo.nexo.test'
 order by c.sede desc, c.dni;
