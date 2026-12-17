-- =====================================================================
-- 53 · RECLAMOS: SOLO ADMINISTRADOR Y GERENTE
-- Ejecutar DESPUÉS de 01..52. Se puede ejecutar más de una vez.
--
-- El asesor ya no ve el Libro de Reclamaciones (ni en el menú ni en la
-- base). Los clientes siguen registrando reclamos desde la página pública
-- (18) y solo el gerente o el administrador los ven y responden.
-- =====================================================================

drop policy if exists reclamos_select on reclamos;
create policy reclamos_select on reclamos
  for select to authenticated
  using (rol_actual()::text in ('administrador', 'gerente') and ve_sede(sede));

notify pgrst, 'reload schema';
