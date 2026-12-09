#!/usr/bin/env bash
# ============================================================
# Suite de CONCURRENCIA de `otro_lote_abierto` — migración 036
# (20261017160000_abrir_lote_otro_lote_abierto.sql).
#
# Es un .sh por el mismo motivo que `orden_bloqueo_concurrencia.sh`: hacen falta
# DOS sesiones de verdad. Una sola transacción se ve a sí misma, así que el
# choque contra `lotes_un_abierto_por_ingrediente` no se puede provocar desde
# dentro — y fabricarlo con un `raise unique_violation` a mano probaría el
# `raise`, no el camino. `dblink` no vale: el `postgres` de Supabase no es
# superusuario (lo pagó el CI del PR #108). El paralelismo lo da el SHELL.
#
# El cruce es DETERMINISTA: la sesión paralela se queda dormida con el lock
# tomado y la principal entra mientras. No hay carrera que ganar — y desde la
# revisión de Rosi tampoco hay apuesta: `en_paralelo` (en `lib-concurrencia.sh`)
# no vuelve hasta que `pg_stat_activity` confirma que la otra está dormida con
# su transacción abierta. Antes era un `sleep 0.8`, que en un runner cargado
# podía dejar entrar a la principal primero y medir otra cosa sin avisar.
#
# ⚠ COMMITEA, y en el TENANT 1 (Vynia), por lo mismo que la otra suite de
#   concurrencia: dos sesiones no ven lo que la otra no ha comiteado. Las
#   fixtures llevan uuid aleatorios y prefijo `036 `, así que se puede repetir
#   sobre la misma BD y lo que deja se puede barrer. En CI da igual
#   (`supabase db reset`); OJO con apuntar `DB_URL` a una BD que no sea
#   desechable.
#
# EL CAMINO QUE SE PRUEBA, que no es el que parece. «Dos personas abriendo
# lotes a la vez» no llega aquí: `lote_ya_abierto` corta antes. El que llega es
# el que señaló la revisión de Rosi:
#   1. el ingrediente tiene A abierto y B cerrado;
#   2. otra sesión CORRIGE la línea de A → A queda `corregido_por` y nace A'
#      heredando el estado 'abierto';
#   3. `abrir_lote(B)` pide `for update` sobre A (su relevo) y SE QUEDA
#      ESPERANDO a esa corrección;
#   4. al comitear, el EvalPlanQual de Postgres re-evalúa A contra el `where`:
#      `corregido_por is null` ya es falso → la fila SE DESCARTA → `anterior`
#      queda NULL → no se agota a nadie;
#   5. el UPDATE final abre B y choca con A'.
# O sea: el lock hace esperar, y justo por esperar se pierde el relevo.
# ============================================================
set -uo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
T1=00000000-0000-4000-8000-000000000001
PERFIL=00000000-0000-4000-8000-000000000011
CTX="set app.canal = 'sistema'; set app.perfil_id = '$PERFIL'; set app.tenant_id = '$T1';"

fallos=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; fallos=$((fallos + 1)); }
# Portable a bash 3.2 (el de macOS): nada de `${x^^}` ni de /proc.
uuid() { psql "$DB_URL" -X -q -tAc "select extensions.gen_random_uuid()"; }
mayus() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]'; }
sql() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -tAc "$CTX $1"; }

PARALELO_LOG=$(mktemp)
# `en_paralelo` / `esperar_a_la_otra` viven en el helper común: esperan a que la
# sesión paralela esté DE VERDAD dormida con sus locks tomados (pg_stat_activity)
# en vez de apostar con un `sleep`. Ver su cabecera.
# shellcheck source=supabase/tests/lib-concurrencia.sh
. "$(cd "$(dirname "$0")" && pwd)/lib-concurrencia.sh"

echo "=== Suite de concurrencia de otro_lote_abierto (036) ==="

# ---------- Fixture: un albarán confirmado con DOS líneas del MISMO ingrediente ----------
ING=$(uuid); PRV=$(uuid); REC=$(uuid); L1=$(uuid); L2=$(uuid)
sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ING','$T1','036 Harina ${ING:0:8}');
     insert into public.proveedores  (id, tenant_id, nombre) values ('$PRV','$T1','036 Molino ${PRV:0:8}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC','$T1','$PRV', public.fn_hoy_local(), true, 'pendiente');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L1','$T1','$REC','$(mayus "036 harina a")','$ING','$(mayus "036-A-${L1:0:4}")', date '2027-05-01', 10, 'kg'),
              ('$L2','$T1','$REC','$(mayus "036 harina b")','$ING','$(mayus "036-B-${L2:0:4}")', date '2027-06-01', 10, 'kg');
     select public.confirmar_recepcion('$REC','sistema');" >/dev/null || {
  fail "(036-fix): no se pudo crear el albarán de prueba"; exit 1; }

LA=$(sql "select id from public.lotes where recepcion_linea_id = '$L1'")
LB=$(sql "select id from public.lotes where recepcion_linea_id = '$L2'")
sql "select public.abrir_lote('$LA'::uuid, public.fn_hoy_local(), 'sistema')" >/dev/null || {
  fail "(036-fix): no se pudo abrir el lote A"; exit 1; }

# ---------- 1 — El choque, traducido ----------
en_paralelo "public.corregir_linea_recepcion('$L1'::uuid,
              'el numero de lote de la harina estaba mal', null, '036-A-CORREGIDO', null, null, null, 'sistema')"
salida=$(sql "select public.abrir_lote('$LB'::uuid, public.fn_hoy_local(), 'sistema')" 2>&1)
rc=$?
esperar_a_la_otra

if [ $rc -eq 0 ]; then
  # Que salga adelante también es un desenlace legítimo (si la corrección no
  # llegó a comitear a tiempo). Afirmar algo en CADA rama, no declarar PASS en
  # las dos: es la lección que la revisión le dejó a la otra suite.
  abiertos=$(sql "select count(*) from public.lotes
                   where tenant_id='$T1' and ingrediente_id='$ING'
                     and estado='abierto' and corregido_por is null")
  if [ "$abiertos" = "1" ]; then
    pass '(036-1a): la apertura salió adelante y el invariante se mantiene (un solo lote abierto)'
  else
    fail "(036-1a): la apertura salió adelante y quedaron $abiertos lotes abiertos del mismo ingrediente"
  fi
elif grep -q 'otro_lote_abierto:' <<<"$salida"; then
  pass '(036-1a): el choque contra lotes_un_abierto_por_ingrediente sale como otro_lote_abierto, no como unique_violation'
  # Y el mensaje NOMBRA el lote rival y está en castellano: es lo que lee
  # Elena, y un «duplicate key value violates unique constraint» no lo es.
  if grep -q 'vuelve a intentarlo' <<<"$salida" && grep -q '036-A-CORREGIDO' <<<"$salida"; then
    pass '(036-1b): y dice qué lote es y qué hacer («vuelve a intentarlo»)'
  else
    fail "(036-1b): el mensaje no nombra el lote rival ni dice qué hacer → «$(tr '\n' ' ' <<<"$salida" | cut -c1-200)»"
  fi
  if grep -qiE 'duplicate key|unique constraint|violates' <<<"$salida"; then
    fail '(036-1c): el error crudo de Postgres se sigue colando en el mensaje'
  else
    pass '(036-1c): ni una palabra del error crudo de Postgres llega al mensaje'
  fi
else
  fail "(036-1a): salió otro error → «$(tr '\n' ' ' <<<"$salida" | cut -c1-200)»"
fi

# ---------- 2 — Falla CERRADO: el rechazo no deja basura ----------
# Lo que importa tanto como el mensaje: que B siga cerrado y sin fecha, y que
# el invariante de un solo abierto por ingrediente se mantenga en toda la BD.
estado_b=$(sql "select estado || '/' || coalesce(fecha_apertura::text,'-') from public.lotes where id = '$LB'")
if [ "$estado_b" = "cerrado/-" ] || [ "$estado_b" = "abierto/$(sql "select public.fn_hoy_local()")" ]; then
  pass "(036-2a): el lote B quedó en un estado coherente ($estado_b)"
else
  fail "(036-2a): el lote B quedó en «$estado_b»"
fi
n=$(sql "select count(*) from (select tenant_id, ingrediente_id from public.lotes
          where estado='abierto' and corregido_por is null
          group by tenant_id, ingrediente_id having count(*) > 1) x")
[ "$n" = "0" ] && pass '(036-2b): ningún ingrediente con dos lotes abiertos, en toda la BD' \
               || fail "(036-2b): $n ingrediente(s) con dos lotes abiertos"

# ---------- 3 — Sin carrera, nada cambia ----------
# El relevo normal tiene que seguir funcionando igual: si esta migración lo
# hubiera roto, los tests de arriba seguirían verdes (solo miran rechazos).
ING2=$(uuid); REC2=$(uuid); L3=$(uuid); L4=$(uuid)
sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ING2','$T1','036 Azucar ${ING2:0:8}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC2','$T1','$PRV', public.fn_hoy_local(), true, 'pendiente');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L3','$T1','$REC2','$(mayus "036 azucar a")','$ING2','$(mayus "036-C-${L3:0:4}")', date '2027-05-01', 5, 'kg'),
              ('$L4','$T1','$REC2','$(mayus "036 azucar b")','$ING2','$(mayus "036-D-${L4:0:4}")', date '2027-06-01', 5, 'kg');
     select public.confirmar_recepcion('$REC2','sistema');" >/dev/null
LC=$(sql "select id from public.lotes where recepcion_linea_id = '$L3'")
LD=$(sql "select id from public.lotes where recepcion_linea_id = '$L4'")
sql "select public.abrir_lote('$LC'::uuid, public.fn_hoy_local(), 'sistema')" >/dev/null
relevo=$(sql "select (public.abrir_lote('$LD'::uuid, public.fn_hoy_local(), 'sistema')->'agotado'->>'lote_id')")
if [ "$relevo" = "$LC" ] \
   && [ "$(sql "select estado from public.lotes where id='$LC'")" = "agotado" ] \
   && [ "$(sql "select estado from public.lotes where id='$LD'")" = "abierto" ]; then
  pass '(036-3a): el relevo sin carrera sigue funcionando igual (C agotado, D abierto)'
else
  fail "(036-3a): el relevo normal se rompió (agotado devuelto: $relevo)"
fi

rm -f "$PARALELO_LOG"

if [ "$fallos" -gt 0 ]; then
  echo "=== Suite de concurrencia otro_lote_abierto (036): $fallos FALLO(S) ==="
  exit 1
fi
echo "=== Suite de concurrencia otro_lote_abierto (036): OK ==="
