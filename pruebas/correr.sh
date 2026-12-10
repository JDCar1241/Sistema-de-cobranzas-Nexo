#!/bin/bash
# Pruebas automáticas de la base de datos de Nexo.
# Crea una base nueva en un PostgreSQL local, carga supabase/01..NN en orden
# (imitando Supabase) y comprueba reglas de negocio y permisos.
# Uso:  PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=... bash pruebas/correr.sh
# Requiere PostgreSQL 15+ con los roles anon, authenticated y service_role:
#   create role anon nologin; create role authenticated nologin;
#   create role service_role nologin bypassrls;
set -e
DB=${DB:-nexo_pruebas}
RAIZ=$(cd "$(dirname "$0")/.." && pwd)
psql -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
for f in "$RAIZ/pruebas/supabase_simulado.sql" "$RAIZ"/supabase/[0-9]*.sql; do
  if ! salida=$(psql -d $DB -q -v ON_ERROR_STOP=1 -f "$f" 2>&1); then
    echo "Falló al cargar $(basename "$f"):"; echo "$salida" | grep ERROR; exit 1
  fi
done
set +e
psql -d $DB -q -f "$RAIZ/pruebas/reglas.sql" 2>&1 | sed -n '/grupo.*pasan/,$p'
# Sale con error si alguna prueba falla o si no corrió ninguna (para GitHub Actions)
fallan=$(psql -d $DB -tAc "select count(*) filter (where not ok) || ' ' || count(*) from t.res" 2>/dev/null)
read -r nfallan ntotal <<< "${fallan:-1 0}"
if [ "$nfallan" != "0" ] || [ "$ntotal" = "0" ]; then exit 1; fi
