#!/bin/bash
# Pruebas automáticas de la base de datos de Préstamos Castillo.
# Crea una base nueva en un PostgreSQL local, carga supabase/01..NN en orden
# (imitando Supabase) y comprueba reglas de negocio y permisos.
# Uso:  PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=... bash pruebas/correr.sh
# Requiere PostgreSQL 15+ con los roles anon, authenticated y service_role:
#   create role anon nologin; create role authenticated nologin;
#   create role service_role nologin bypassrls;
set -e
DB=${DB:-castillo_pruebas}
RAIZ=$(cd "$(dirname "$0")/.." && pwd)
psql -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
for f in "$RAIZ/pruebas/supabase_simulado.sql" "$RAIZ"/supabase/[0-9]*.sql; do
  if ! salida=$(psql -d $DB -q -v ON_ERROR_STOP=1 -f "$f" 2>&1); then
    echo "Falló al cargar $(basename "$f"):"; echo "$salida" | grep ERROR; exit 1
  fi
done
set +e
psql -d $DB -q -f "$RAIZ/pruebas/reglas.sql" 2>&1 | sed -n '/grupo.*pasan/,$p'
# Datos de demostración: deben cargarse, cuadrar y borrarse sin dejar rastro
demo=$( { PGOPTIONS="-c client_min_messages=warning" psql -d $DB -q -v ON_ERROR_STOP=1 -f "$RAIZ/supabase/demo/datos_demo.sql" >/dev/null &&
          psql -d $DB -tAc "select (select count(*) from clientes where correo like '%@demo.nexo.test') = 13
                              and (select bool_and(p.saldo_pendiente = (select coalesce(sum(saldo), 0) from cuotas where prestamo_id = p.id)) from prestamos p)" &&
          psql -d $DB -q -v ON_ERROR_STOP=1 -f "$RAIZ/supabase/demo/borrar_demo.sql" >/dev/null &&
          psql -d $DB -tAc "select count(*) from clientes where correo like '%@demo.nexo.test'"; } 2>&1 | tr -s '\r\n' '  ')
if [ "$demo" = "t 0 " ]; then echo "Datos de demostración: cargan, cuadran y se borran bien"
else echo "Datos de demostración: FALLÓ → $demo"; demo_falla=1; fi

# Sale con error si alguna prueba falla o si no corrió ninguna (para GitHub Actions)
fallan=$(psql -d $DB -tAc "select count(*) filter (where not ok) || ' ' || count(*) from t.res" 2>/dev/null)
read -r nfallan ntotal <<< "${fallan:-1 0}"
if [ "$nfallan" != "0" ] || [ "$ntotal" = "0" ] || [ -n "$demo_falla" ]; then exit 1; fi
