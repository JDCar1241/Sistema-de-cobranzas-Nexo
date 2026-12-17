-- =====================================================================
-- 41 · ENVÍO DE COMPROBANTES A SUNAT (por medio de Nubefact)
-- Ejecutar DESPUÉS de 01..40. Se puede ejecutar más de una vez.
--
-- Cada boleta o factura de Préstamos Castillo se envía a Nubefact (proveedor de facturación
-- electrónica), que la firma, la envía a SUNAT y devuelve el PDF, el XML, la
-- constancia de recepción (CDR), el hash y el texto del código QR.
-- Lo hace el backend (services/nubefact.js) con la clave de servicio; aquí solo
-- se guarda el resultado. El comprobante en sí no cambia (sigue inmutable).
--
-- Estados:
--   pendiente  aún no se envió (o falló la conexión: se reintenta)
--   enviado    Nubefact lo recibió; falta la respuesta de SUNAT
--   aceptado   SUNAT lo aceptó
--   rechazado  SUNAT lo rechazó (ver mensaje)
--   error      Nubefact no lo aceptó (datos o formato; ver mensaje)
-- modo: 'demo' (cuenta de pruebas, sin efecto tributario) o 'produccion'.
-- =====================================================================

create table if not exists comprobantes_sunat (
  comprobante_id uuid primary key references comprobantes(id),
  estado         text not null default 'pendiente'
                   check (estado in ('pendiente', 'enviado', 'aceptado', 'rechazado', 'error')),
  modo           text not null default 'demo' check (modo in ('demo', 'produccion')),
  serie          text,                 -- serie y número con que se emitió en Nubefact
  numero         int,
  enlace         text,
  enlace_pdf     text,
  enlace_xml     text,
  enlace_cdr     text,
  codigo_hash    text,
  cadena_qr      text,
  mensaje        text,                 -- descripción de SUNAT o error de Nubefact
  intentos       int not null default 0,
  actualizado_at timestamptz not null default now()
);

alter table comprobantes_sunat enable row level security;

-- Se ve igual que su comprobante (por sede)
drop policy if exists comprobantes_sunat_select on comprobantes_sunat;
create policy comprobantes_sunat_select on comprobantes_sunat for select to authenticated
  using (exists (select 1 from comprobantes c where c.id = comprobante_id
                  and ve_sede(sede_de_prestamo(c.prestamo_id))));

-- Solo el backend escribe
revoke all on comprobantes_sunat from anon, authenticated;
grant select on comprobantes_sunat to authenticated;
grant select, insert, update on comprobantes_sunat to service_role;

-- En tiempo real: la página del comprobante se actualiza sola cuando cambia el estado
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and tablename = 'comprobantes_sunat') then
    alter publication supabase_realtime add table comprobantes_sunat;
  end if;
end $$;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select c.serie || '-' || c.numero as sistema, s.estado, s.serie || '-' || s.numero as sunat, s.mensaje
--     from comprobantes c left join comprobantes_sunat s on s.comprobante_id = c.id
--    order by c.created_at desc;
-- =====================================================================
