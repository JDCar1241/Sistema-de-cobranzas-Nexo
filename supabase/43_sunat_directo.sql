-- =====================================================================
-- 43 · EMISIÓN DIRECTA A SUNAT (gratis, sin proveedor)
-- Ejecutar DESPUÉS de 01..42. Se puede ejecutar más de una vez.
--
-- El backend puede enviar las boletas y facturas directo a SUNAT
-- (services/sunatDirecto.js): arma el XML UBL 2.1, lo firma con el
-- certificado digital y lo envía al servicio sendBill. SUNAT no da PDF ni
-- enlaces: se guardan el XML firmado y la constancia de recepción (CDR).
--   proveedor     'sunat' (directo) o 'nubefact'
--   xml_firmado   XML del comprobante tal como se envió
--   cdr_base64    CDR de SUNAT (ZIP en base64)
-- =====================================================================

alter table comprobantes_sunat add column if not exists proveedor text not null default 'nubefact';
alter table comprobantes_sunat add column if not exists xml_firmado text;
alter table comprobantes_sunat add column if not exists cdr_base64 text;

alter table comprobantes_sunat drop constraint if exists comprobantes_sunat_proveedor_ok;
alter table comprobantes_sunat add constraint comprobantes_sunat_proveedor_ok
  check (proveedor in ('sunat', 'nubefact'));

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select c.serie || '-' || c.numero as comprobante, s.proveedor, s.estado, s.mensaje
--     from comprobantes c left join comprobantes_sunat s on s.comprobante_id = c.id
--    order by c.created_at desc;
-- =====================================================================
