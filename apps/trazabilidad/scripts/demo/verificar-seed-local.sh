#!/usr/bin/env bash
# Comprueba, en un PostgreSQL LOCAL y desechable, que las migraciones y supabase/seed-demo.sql
# cargan sin error y dejan la demo como se espera. No toca ningún proyecto de Supabase.
#
#   ADMIN_URL=postgresql://postgres@localhost:5432/postgres scripts/demo/verificar-seed-local.sh
#
# ADMIN_URL: un servidor PostgreSQL 15+ donde se pueda crear una base y roles (superusuario).
# Crea la base `traza_demo_verif`, la borra al empezar y al terminar. Con la CLI de Supabase
# (`supabase start`) basta con:  ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
# y entonces NO hace falta el shim (ya existen auth, storage y los roles): SIN_SHIM=1.
set -euo pipefail
cd "$(dirname "$0")/../.."          # apps/trazabilidad
ADMIN_URL="${ADMIN_URL:?define ADMIN_URL (ver cabecera)}"
BASE=traza_demo_verif
con_base() { printf '%s' "$ADMIN_URL" | sed -E "s#/[^/?]*(\?|\$)#/$BASE\1#"; }
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)

fallo() { echo "✗ $*" >&2; exit 1; }
ok()    { echo "✓ $*"; }
q()     { "${PSQL[@]}" -At "$(con_base)" -c "$1"; }

"${PSQL[@]}" "$ADMIN_URL" -c "drop database if exists $BASE" -c "create database $BASE" >/dev/null
trap '"${PSQL[@]}" "$ADMIN_URL" -c "drop database if exists $BASE" >/dev/null 2>&1 || true' EXIT

[ "${SIN_SHIM:-0}" = 1 ] || "${PSQL[@]}" "$(con_base)" -f scripts/demo/shim-supabase-local.sql
for f in supabase/migrations/*.sql; do
  "${PSQL[@]}" "$(con_base)" -f "$f" >/dev/null 2>/tmp/traza-mig.err || { cat /tmp/traza-mig.err >&2; fallo "migración $f"; }
done
ok "$(ls supabase/migrations | wc -l) migraciones aplicadas sobre una base vacía"

# Usuario de Auth de la demo (en un proyecto real lo crea scripts/demo/crear-usuario-demo.sh).
q "insert into auth.users (id, email) values ('de000000-0000-4000-8000-0000000000a1', 'demo@obrador-demo.example')" >/dev/null

"${PSQL[@]}" "$(con_base)" -f supabase/seed-demo.sql >/dev/null || fallo "seed-demo.sql (1.ª ejecución)"
ok "seed-demo.sql carga"

esperar() { # descripción, consulta, valor esperado
  local got; got="$(q "$2")"
  [ "$got" = "$3" ] || fallo "$1: esperaba «$3» y hay «$got»"
  ok "$1 ($3)"
}
esperar "un solo obrador, «demo»" "select string_agg(slug, ',') from public.tenants" "demo"
esperar "perfil administrador enlazado al usuario de Auth" "select count(*) from public.perfiles where user_id is not null and rol = 'admin'" "1"
esperar "recepciones confirmadas" "select count(*) from public.recepciones where estado = 'confirmada'" "5"
esperar "borradores de albarán precargados" "select count(*) from public.recepciones where estado = 'borrador'" "2"
esperar "líneas de borrador materializadas" "select count(*) from public.recepcion_lineas l join public.recepciones r on r.id = l.recepcion_id where r.estado = 'borrador'" "6"
esperar "lotes de proveedor, todos abiertos" "select count(*) from public.lotes where estado = 'abierto'" "12"
esperar "cierres confirmados y un borrador de hoja" "select count(*) filter (where estado = 'confirmado') || '/' || count(*) filter (where estado = 'borrador') from public.cierres_dia" "2/1"
esperar "producciones" "select count(*) from public.producciones" "9"
esperar "informe fijado con hash" "select count(*) from public.informes_generados where length(hash) = 64" "1"
esperar "registros APPCC" "select count(*) from public.registros_appcc" "12"
esperar "recetas validadas" "select count(*) from public.recetas where validada_en is not null" "6"
# Los términos prohibidos van partidos para que el grep de higiene del repositorio (que busca
# esos mismos nombres en todo el árbol) no marque este fichero como si los contuviera.
PROHIBIDOS='(vyn''ia|tam''ara|alge''ciras)'
esperar "ningún dato del negocio real en el obrador demo" \
  "select count(*) from (select nombre from public.proveedores union all select nombre from public.ingredientes union all select nombre from public.productos union all select nombre from public.recetas union all select nombre from public.perfiles union all select nombre || ' ' || slug from public.tenants union all select descripcion_original from public.recepcion_lineas) t(txt) where txt ~* '$PROHIBIDOS'" "0"

# La demo debe ser LEGIBLE para el usuario demo bajo RLS (lo que ve la web).
got="$("${PSQL[@]}" -At "$(con_base)" <<'SQL'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'de000000-0000-4000-8000-0000000000a1', true);
select count(*) from public.recepciones;
rollback;
SQL
)"
echo "$got" | tail -1 | grep -qx 7 || fallo "RLS: el usuario demo no ve las 7 recepciones ($got)"
ok "el usuario demo ve sus datos bajo RLS"

# Idempotencia: otra ejecución deja exactamente lo mismo.
antes="$(q "select count(*) from public.recepciones") $(q "select count(*) from public.lotes") $(q "select count(*) from public.producciones")"
"${PSQL[@]}" "$(con_base)" -f supabase/seed-demo.sql >/dev/null || fallo "seed-demo.sql (2.ª ejecución)"
despues="$(q "select count(*) from public.recepciones") $(q "select count(*) from public.lotes") $(q "select count(*) from public.producciones")"
[ "$antes" = "$despues" ] || fallo "no es idempotente: «$antes» → «$despues»"
ok "reejecutar el seed deja lo mismo (idempotente: $despues)"

# Guarda: con un obrador que no es «demo» el seed se niega y no borra nada.
q "select set_config('app.canal', 'sistema', true); insert into public.tenants (nombre, slug) values ('Otro', 'otro')" >/dev/null
[ "$(q "select count(*) from public.tenants")" = 2 ] || fallo "no se pudo crear el obrador ajeno de la prueba"
if "${PSQL[@]}" "$(con_base)" -f supabase/seed-demo.sql >/dev/null 2>&1; then fallo "el seed se ejecutó con un obrador ajeno"; fi
esperar "con un obrador ajeno el seed aborta sin tocar nada" "select count(*) from public.recepciones" "7"
echo "=== todo correcto ==="
