-- =====================================================================
-- DNI DEL PERSONAL (ejecutar DESPUÉS de 04_sedes_tcea_limite.sql)
--
-- Guarda el DNI de cada usuario del personal. Es opcional (los usuarios
-- creados antes quedan sin DNI), pero si se registra debe tener 8 dígitos
-- y no puede repetirse entre dos usuarios.
-- Se puede ejecutar más de una vez sin problema.
-- =====================================================================

alter table perfiles add column if not exists dni text;

alter table perfiles drop constraint if exists perfil_dni_formato;
alter table perfiles add constraint perfil_dni_formato
  check (dni is null or dni ~ '^[0-9]{8}$');

create unique index if not exists perfiles_dni_unico on perfiles (dni) where dni is not null;

-- Que la API de Supabase vea la columna nueva sin esperar
notify pgrst, 'reload schema';

-- Verifica:
select nombre, rol, sede, dni from perfiles order by created_at;
