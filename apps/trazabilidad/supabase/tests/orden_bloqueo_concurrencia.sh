#!/usr/bin/env bash
# ============================================================
# Suite de CONCURRENCIA del orden único de bloqueo — migración 035
# (20261017140000_orden_unico_de_bloqueo.sql).
#
# Esto es un .sh y no un .sql por un motivo medido, no por gusto: el UPDATE
# perdido y el orden de locks NO se pueden probar dentro de una sola sesión —
# una transacción se ve a sí misma, así que todo pasa—. Hacen falta dos.
#
# ⚠ La primera versión usaba `dblink` desde dentro de SQL y el CI la tumbó:
#   «password or GSSAPI delegated credentials required / Non-superusers may
#   only connect using credentials they provide». El `postgres` de Supabase
#   NO es superusuario, y dblink rechaza una conexión que el servidor acepta
#   por `trust` cuando quien llama no lo es. En local (postgres superusuario)
#   pasaba, en el CI no: la diferencia entre probarlo en tu máquina y probarlo
#   donde corre. Aquí el paralelismo lo da el SHELL —dos `psql` de verdad—, que
#   funciona igual en los dos sitios y no pide ninguna extensión nueva.
#
# El cruce es DETERMINISTA, no una carrera que se gana por azar: la segunda
# sesión se queda dormida DENTRO de su transacción con el lock ya tomado, y la
# principal entra mientras. No hay nada que ganar, hay una espera que medir.
#
# ⚠ COMMITEA, y en el TENANT 1 (Vynia): dos sesiones distintas no ven lo que la
#   otra no ha comiteado, así que no hay forma de hacerlo con rollback. Las
#   fixtures llevan uuid aleatorios y nombres con prefijo `035 `, de modo que
#   esto se puede repetir sobre la misma BD y lo que deja se puede barrer. En
#   CI da igual (`supabase db reset`), pero OJO con apuntar `DB_URL` a una BD
#   que no sea desechable: serían registros de compliance permanentes en el
#   catálogo de Elena. `seed_demo.sql`, que es el precedente de commitear,
#   escribe en el tenant 2; esto no puede, porque prueba RPC del tenant 1.
# ============================================================
set -uo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
T1=00000000-0000-4000-8000-000000000001
PERFIL=00000000-0000-4000-8000-000000000011
# `set` y no `select set_config(...)`: el select devuelve una fila, y esa fila se
# colaba en la salida de `sql()` delante del valor que de verdad se pide.
CTX="set app.canal = 'sistema'; set app.perfil_id = '$PERFIL'; set app.tenant_id = '$T1';"

fallos=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; fallos=$((fallos + 1)); }
# Portable a propósito: `/proc/sys/kernel/random/uuid` no existe en macOS y el
# `/bin/bash` de ahí es 3.2, así que tampoco vale `${x^^}`. El CI es ubuntu,
# pero el contrato del repo es «supabase db reset + suite» también en local, y
# Javi desarrolla en Mac: con bash 3.2 un `^^` ni siquiera falla en ejecución,
# revienta al parsear y `run.sh` (con `set -e`) se lleva por delante la suite.
uuid() { psql "$DB_URL" -X -q -tAc "select extensions.gen_random_uuid()"; }
mayus() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]'; }

sql() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -tAc "$CTX $1"; }

# Lanza en OTRA sesión un bloque que toma su lock, duerme y comitea. La sesión
# principal tiene ese rato para chocar contra el lock.
PARALELO_LOG=$(mktemp)
# `en_paralelo` / `esperar_a_la_otra` viven en el helper común, y en UN solo
# sitio a propósito: las dos suites de concurrencia tenían esta función copiada
# con el mismo `sleep 0.8`, así que arreglar una sola (la que señaló la revisión
# de Rosi) habría dejado dos copias divergentes. Ahora esperan a que la sesión
# paralela esté DE VERDAD dormida con su transacción abierta.
# shellcheck source=supabase/tests/lib-concurrencia.sh
. "$(cd "$(dirname "$0")" && pwd)/lib-concurrencia.sh"

# espera_error <sql> <codigo> <mensaje>
espera_error() {
  local out
  if out=$(sql "$1" 2>&1); then
    fail "$3: no falló (esperaba $2)"
  elif grep -qE "^(psql:)?.*\b$2:" <<<"$out" && [[ "$out" == *"$2:"* ]]; then
    pass "$3"
  else
    fail "$3: esperaba «$2» y salió «$(tr '\n' ' ' <<<"$out" | cut -c1-200)»"
  fi
}

# nuevo_albaran <prefijo> <n_lineas> → deja REC, ING y LIN[]
nuevo_albaran() {
  local pref=$1 n=$2 ing prv vals="" i li
  REC=$(uuid); ing=$(uuid); prv=$(uuid); ING=$ing; LIN=()
  for ((i = 1; i <= n; i++)); do
    li=$(uuid); LIN+=("$li")
    vals="$vals,('$li','$T1','$REC','$(mayus "$pref") LINEA $i','$ing','$(mayus "$pref")-$i-${li:0:4}',date '2027-03-01' + $i, ${i}0, 'kg')"
  done
  sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ing','$T1','035 $pref ${ing:0:8}');
       insert into public.proveedores  (id, tenant_id, nombre) values ('$prv','$T1','035 Molino ${prv:0:8}');
       insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
         values ('$REC','$T1','$prv', public.fn_hoy_local(), true, 'pendiente');
       insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                            ingrediente_id, n_lote, caducidad, cantidad, unidad)
         values ${vals:1};
       select public.confirmar_recepcion('$REC','sistema');" >/dev/null || {
    fail "(035-fix): no se pudo crear el albarán de prueba"; exit 1; }
}

echo "=== Suite de concurrencia del orden único de bloqueo (035) ==="

# ============================================================
# 1 — Corregir y anular el MISMO albarán a la vez
# Invariante que no se puede romper nunca: una recepción 'descartada' no puede
# tener ni una línea viva. Sin el `for share` de la recepción se rompía en los
# DOS sentidos, y no lo cazaba ningún test: el trigger de inmutabilidad (030)
# deja pasar un INSERT con `corrige_a` sobre cualquier estado que no sea
# 'borrador', 'descartada' incluida.
# ============================================================

# 1a — la anulación va primero: la corrección tiene que esperar y rendirse.
# ⚠ Sin la 035 esto TAMBIÉN falla, pero por otro motivo y con otro mensaje
# (`linea_quitada`): el `for update` de la línea que puso la 034 ya hace
# esperar a la corrección, y al continuar ve la línea anulada. Lo que añade la
# 035 aquí es el código correcto — el albarán está anulado ENTERO, que es lo
# que hay que decirle a quien lo intenta. El invariante en este sentido ya lo
# salvaba la 034; el que no, es 1c.
nuevo_albaran anu 2
en_paralelo "public.anular_recepcion('$REC'::uuid, 'el albaran entero estaba mal', 'sistema')"
espera_error "select public.corregir_linea_recepcion('${LIN[0]}'::uuid,
                'corrijo mientras otro anula', null, 'ANU-CARRERA', null, null, null, 'sistema')" \
  'recepcion_descartada' \
  '(035-1a): corregir una línea de un albarán que se está anulando se rechaza (espera al lock y ve el estado nuevo)'
esperar_a_la_otra

# 1b — el invariante, medido sobre TODA la tabla, no solo sobre la fixture.
n=$(sql "select count(*) from public.recepcion_lineas l
          join public.recepciones r on r.id = l.recepcion_id
         where r.estado = 'descartada' and l.corregida_por is null and l.anulada_en is null")
[ "$n" = "0" ] && pass '(035-1b): CERO líneas vigentes en recepciones descartadas, en toda la BD' \
               || fail "(035-1b): hay $n línea(s) viva(s) en recepciones descartadas"

# 1c — EL SENTIDO QUE DE VERDAD ROMPÍA: la corrección va primero y la anulación
# llega mientras. El `update ... where recepcion_id = ...` de `anular_recepcion`
# solo alcanza las filas de SU snapshot, así que la línea nueva que acaba de
# insertar la corrección se le escapa: albarán 'descartada' con una línea viva
# dentro, y su lote sigue siendo materia prima válida para el motor.
nuevo_albaran cor 2
rec_cor=$REC
en_paralelo "public.corregir_linea_recepcion('${LIN[0]}'::uuid,
              'la cantidad eran 20 kg, no 25', null, null, null, 20, null, 'sistema')"
# ⚠ Los dos desenlaces son legítimos, así que hay que afirmar algo en CADA
# uno. La primera versión declaraba PASS en las dos ramas del `if` y medía el
# invariante con el estado DENTRO del `where`: si la anulación se rechazaba,
# el filtro era falso para toda fila, salía 0 y el test pasaba sin haber
# mirado nada. Lo cazó la revisión: una regresión que hiciera fallar SIEMPRE a
# `anular_recepcion` bajo contención habría dejado esto en verde.
if sql "select public.anular_recepcion('$rec_cor'::uuid, 'el albaran no era de este obrador', 'sistema')" >/dev/null 2>&1; then
  anulo=si
else
  anulo=no
fi
esperar_a_la_otra

estado=$(sql "select estado from public.recepciones where id = '$rec_cor'")
vivas=$(sql "select count(*) from public.recepcion_lineas
              where recepcion_id = '$rec_cor' and corregida_por is null and anulada_en is null")
anuladas=$(sql "select count(*) from public.recepcion_lineas
                 where recepcion_id = '$rec_cor' and anulada_en is not null")
if [ "$anulo" = si ]; then
  pass '(035-1c): la anulación espera a la corrección en curso y sale adelante'
  { [ "$estado" = "descartada" ] && [ "$vivas" = "0" ]; } \
    && pass '(035-1d): ninguna línea sobrevive viva a la anulación, ni la que acababa de nacer de una corrección simultánea' \
    || fail "(035-1d): albarán en «$estado» con $vivas línea(s) viva(s)"
else
  pass '(035-1c): la anulación se rechaza limpiamente'
  # Y si se rechazó, no puede haber anulado media docena de líneas por el
  # camino: un albarán se anula entero o no se anula.
  { [ "$estado" = "confirmada" ] && [ "$anuladas" = "0" ]; } \
    && pass '(035-1d): la anulación rechazada no dejó NINGUNA línea anulada (no anula a medias)' \
    || fail "(035-1d): anulación rechazada pero el albarán quedó en «$estado» con $anuladas línea(s) anulada(s)"
fi

# ============================================================
# 2 — El UPDATE perdido: una corrección que confirma entre la lectura y el
#     `update ... where id = <lo que leí>`.
# Sin `for update`, la principal lee el estado anterior (su snapshot), pasa
# todas las comprobaciones y escribe en la fila ya corregida: anulada la vieja
# y viva la nueva, o abierto el lote viejo y el vigente cerrado para siempre.
# ============================================================
nuevo_albaran upd 3
l1=${LIN[0]}; l2=${LIN[1]}; l3=${LIN[2]}
lote3=$(sql "select id from public.lotes where recepcion_linea_id = '$l3'")
loteU1=$(sql "select id from public.lotes where recepcion_linea_id = '$l1'")

# 2a — quitar_linea_recepcion sobre una línea que se está corrigiendo.
en_paralelo "public.corregir_linea_recepcion('$l2'::uuid,
              'el numero de lote estaba mal tecleado', null, 'UPD-2B', null, null, null, 'sistema')"
espera_error "select public.quitar_linea_recepcion('$l2'::uuid, 'lo quito mientras otro lo corrige', 'sistema')" \
  'linea_corregida' \
  '(035-2a): quitar una línea que se está corrigiendo NO la anula: espera y se rechaza'
esperar_a_la_otra

# 2b — abrir_lote sobre el lote de una línea que se está corrigiendo.
en_paralelo "public.corregir_linea_recepcion('$l3'::uuid,
              'la caducidad del envase era otra', null, null, date '2027-09-09', null, null, 'sistema')"
espera_error "select public.abrir_lote('$lote3'::uuid, null, 'sistema')" \
  'lote_corregido' \
  '(035-2b): abrir el lote que se está corrigiendo NO abre la fila vieja: espera y se rechaza'
esperar_a_la_otra

# 2c — y lo mismo con la corrección de fechas, que es justo la RPC que se usa
# para arreglar un error: escribir en el lote viejo dejaba el bueno sin tocar.
en_paralelo "public.corregir_linea_recepcion('$l1'::uuid,
              'eran diez kilos y medio', null, null, null, 10.5, null, 'sistema')"
espera_error "select public.corregir_fechas_lote('$loteU1'::uuid, public.fn_hoy_local(), null, 'lo abri ayer', 'sistema')" \
  'lote_corregido' \
  '(035-2c): corregir las fechas del lote que se está corrigiendo se rechaza en vez de escribir en la fila muerta'
esperar_a_la_otra

# 2d/2e — el estado real después de las tres: ni una fila corregida tocada.
n=$(sql "select count(*) from public.recepcion_lineas where id = '$l2' and anulada_en is not null")
[ "$n" = "0" ] && pass '(035-2d): la línea vieja NO quedó anulada (el UPDATE perdido habría dicho que sí)' \
               || fail '(035-2d): la línea corregida quedó anulada'
n=$(sql "select count(*) from public.lotes where id = '$lote3' and (estado <> 'cerrado' or fecha_apertura is not null)")
[ "$n" = "0" ] && pass '(035-2e): el lote viejo sigue cerrado y sin fecha de apertura' \
               || fail '(035-2e): se escribió en el lote corregido'

# ============================================================
# 3 — Dos correcciones simultáneas de la MISMA línea
# La 034 prueba el índice único y dice de sí misma que una carrera real «sería
# flaky». No lo es si la primera se queda con el lock a propósito. Lo que se
# mide: que la segunda NO revienta con un `unique_violation` crudo (que a
# Elena le llegaría como un error de base de datos sin traducir), sino con el
# `linea_corregida` de siempre.
# ⚠ Este bloque pasa también SIN la 035: el `for update` es de la 034. Se queda
#   porque la carrera real no tenía cobertura ninguna.
# ============================================================
nuevo_albaran dos 2
en_paralelo "public.corregir_linea_recepcion('${LIN[0]}'::uuid,
              'primera correccion, la que gana', null, 'DOS-GANA', null, null, null, 'sistema')"
espera_error "select public.corregir_linea_recepcion('${LIN[0]}'::uuid,
                'segunda correccion simultanea', null, 'DOS-PIERDE', null, null, null, 'sistema')" \
  'linea_corregida' \
  '(035-3a): la segunda corrección simultánea de la misma línea se rechaza con su error tipado, no con un unique_violation'
esperar_a_la_otra

n=$(sql "select count(*) from (select corrige_a from public.recepcion_lineas
          where corrige_a is not null group by corrige_a having count(*) > 1) x")
[ "$n" = "0" ] && pass '(035-3b): ninguna cadena de líneas bifurcada en toda la BD' \
               || fail "(035-3b): $n cadena(s) de línea bifurcada(s)"
n=$(sql "select count(*) from (select corrige_a from public.lotes
          where corrige_a is not null group by corrige_a having count(*) > 1) x")
[ "$n" = "0" ] && pass '(035-3c): ninguna cadena de lotes bifurcada en toda la BD' \
               || fail "(035-3c): $n cadena(s) de lote bifurcada(s)"

# ============================================================
# 4 — agotar_lote, la quinta puerta
# No estaba en la lista de la revisión. Se incluye porque es la otra RPC que
# escribe en `lotes` leyendo sin lock: dejarla fuera habría dejado el UPDATE
# perdido vivo sobre la misma tabla.
# ============================================================
nuevo_albaran ago 2
loteAgo=$(sql "select id from public.lotes where recepcion_linea_id = '${LIN[0]}'")
sql "select public.abrir_lote('$loteAgo'::uuid, public.fn_hoy_local(), 'sistema')" >/dev/null
en_paralelo "public.corregir_linea_recepcion('${LIN[0]}'::uuid,
              'el albaran decia otra cantidad', null, null, null, 7, null, 'sistema')"
espera_error "select public.agotar_lote('$loteAgo'::uuid, null, 'sistema')" \
  'lote_corregido' \
  '(035-4a): agotar el lote que se está corrigiendo se rechaza (la quinta puerta, también cerrada)'
esperar_a_la_otra

# ============================================================
# 5 — El interbloqueo de la frontera de las 10 líneas
# `anular_recepcion` usaba `for l in select ... for update loop`, y un cursor
# de plpgsql trae 10 filas por fetch: a partir de la 11.ª línea pedía un lote
# (nivel 3) y DESPUÉS volvía a pedir una línea (nivel 2), que es el ciclo
# exacto con `abrir_lote` (línea → lote → relevo). Reproducido con las dos RPC
# reales antes de arreglarlo: `deadlock detected`, 3 de 3.
# Ningún otro test de esta suite pasa de 3 líneas, así que la frontera de las
# 10 no la miraba nadie. Un ticket de Mercadona la pasa de sobra.
# ============================================================
nuevo_albaran dlk 15
lote_pri=$(sql "select id from public.lotes where recepcion_linea_id = '${LIN[0]}'")
lote_ult=$(sql "select id from public.lotes where recepcion_linea_id = '${LIN[14]}'")
sql "select public.abrir_lote('$lote_pri'::uuid, public.fn_hoy_local(), 'sistema')" >/dev/null

# Una tercera sesión sostiene `for share` sobre la última línea: es lo que hace
# cualquiera de abrir_lote/agotar_lote/corregir_fechas_lote mientras dura su
# transacción, y es lo que deja a `anular_recepcion` esperando justo ahí.
# `PGAPPNAME` no es decoración: `esperar_sesiones_dormidas` solo cuenta las
# sesiones etiquetadas `conc-%`, para no dar por buena la precondición porque
# otra mano tenga un `pg_sleep` abierto en la misma base.
PGAPPNAME="$CONC_APPNAME" psql "$DB_URL" -X -q -c "begin; select 1 from public.recepcion_lineas where id='${LIN[14]}' for share; select pg_sleep(6); commit;" >/dev/null 2>&1 &
tercera=$!
# Esta tercera sesión tiene que tener su `for share` tomado ANTES de lanzar la
# paralela; si no, el experimento de los tres escalones no se monta.
esperar_sesiones_dormidas 1 || true
# ⚠ Y a la paralela se le pasa `0` = «no esperes a verla dormida». Pedir 2
# dormidas (como hacía la primera versión de este cambio) es INSATISFACIBLE por
# construcción, y la revisión de `calidad-seguridad` lo midió: mientras la
# tercera duerme con su `for share`, este `anular_recepcion` está ESPERANDO un
# lock (`wait_event_type = 'Lock'`), que no es `PgSleep`; y cuando por fin se
# durmiera, la tercera ya habría terminado sus 6 s. O sea que la cuenta nunca
# llegaba a 2, se agotaban los 8 s del tope SIEMPRE y la suite pagaba 10 s por
# una precondición que no se podía cumplir. Aquí el margen fijo es lo correcto:
# lo que tiene que estar tomado antes es el lock de la TERCERA, y eso sí se
# espera arriba.
en_paralelo "public.anular_recepcion('$REC'::uuid, 'anulo el albaran de 15 lineas', 'sistema')" 0
salida_principal=$(sql "select public.abrir_lote('$lote_ult'::uuid, public.fn_hoy_local(), 'sistema')" 2>&1 || true)
esperar_a_la_otra
wait "$tercera" 2>/dev/null || true

if grep -qi 'deadlock' <<<"$salida_principal$(cat "$PARALELO_LOG")"; then
  fail '(035-5a): INTERBLOQUEO entre anular_recepcion y abrir_lote con un albarán de 15 líneas'
else
  pass '(035-5a): un albarán de 15 líneas (más de un fetch del cursor) no interbloquea contra abrir_lote'
fi

# ============================================================
# 6 — LOS DOS INVARIANTES, al final y sobre TODA la base
# Petición explícita de la revisión de Rosi sobre el PR #108. Los bloques de
# arriba miden el desenlace de cada carrera por separado; esto mide el ESTADO
# en que queda la base cuando han corrido todas, que es lo que de verdad no
# puede romperse — y lo mide sobre la tabla entera, no sobre sus fixtures (un
# invariante medido solo sobre lo que acabas de crear no es un invariante).
# Va al final a propósito: si una carrera futura dejara basura, aquí se ve
# aunque su propio bloque se declarara contento.
#
# ⚠ Esta suite es la ÚLTIMA que commitea antes del seed de demo, así que estos
# dos números cubren también lo que haya dejado `otro_lote_abierto.sh` (036),
# que corre justo antes en `run.sh`.
# ============================================================
n=$(sql "select count(*) from public.recepcion_lineas l
          join public.recepciones r on r.id = l.recepcion_id
         where r.estado = 'descartada' and l.corregida_por is null and l.anulada_en is null")
[ "$n" = "0" ] && pass '(035-6a): INVARIANTE — cero líneas vigentes en recepciones descartadas, en toda la BD' \
               || fail "(035-6a): hay $n línea(s) viva(s) en recepciones descartadas"

# El otro sentido del mismo agujero: un lote con fecha de apertura cuya línea
# está anulada es materia prima RETIRADA del albarán alimentando el motor
# (`lote_vigente` exige `fecha_apertura is not null`, así que ése es el umbral
# que importa, no `estado = 'abierto'`). La 030 lo prohíbe por el otro lado
# —no se anula una línea cuyo lote se abrió— y la 035 cerró la carrera que lo
# colaba; esto comprueba que las dos cosas juntas bastan.
n=$(sql "select count(*) from public.lotes lo
          join public.recepcion_lineas rl on rl.id = lo.recepcion_linea_id
         where lo.fecha_apertura is not null and rl.anulada_en is not null")
[ "$n" = "0" ] && pass '(035-6b): INVARIANTE — cero lotes con fecha de apertura colgando de líneas anuladas' \
               || fail "(035-6b): hay $n lote(s) abierto(s) colgando de una línea anulada"

# ---------- 7 — DOS CORRECCIONES DE CABECERA A LA VEZ, campos distintos ----------
# El hueco que la 035 dejó abierto y que la revisión de Rosi encontró en el 038:
# `corregir_cabecera_recepcion` NO estaba entre las cinco RPC que la 035
# arregló (no la redeclaraba), así que leía la recepción sin `for update`.
#
# Mientras los `coalesce(p_x, x)` iban EN LÍNEA dentro del `update`, eso no
# hacía daño: Postgres los evaluaba con la fila RE-LEÍDA tras esperar el lock.
# El 038 los pasó a variables calculadas antes del update —para poder contar el
# «antes → después» en el aviso a Javi— y con eso INTRODUJO la pérdida: la
# segunda corrección escribía el valor VIEJO del campo que la primera acababa
# de cambiar, y encima avisaba de un «antes» que ya no era el vigente.
#
# El experimento: una sesión cambia el PROVEEDOR y se queda dormida con el lock;
# la principal cambia la FECHA. Al final tienen que estar LOS DOS cambios.
# Sin `for update` en la lectura, el proveedor vuelve al viejo.
REC7=$(uuid); PRV7A=$(uuid); PRV7B=$(uuid); ING7=$(uuid); L7=$(uuid)
sql "insert into public.proveedores (id, tenant_id, nombre) values
       ('$PRV7A','$T1','035-7 Molino viejo ${PRV7A:0:6}'),
       ('$PRV7B','$T1','035-7 Molino nuevo ${PRV7B:0:6}');
     insert into public.ingredientes (id, tenant_id, nombre) values ('$ING7','$T1','035-7 Harina ${ING7:0:6}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC7','$T1','$PRV7A', date '2026-10-01', true, 'no_aplica');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L7','$T1','$REC7','$(mayus "035-7 harina")','$ING7','$(mayus "035-7-${L7:0:4}")', date '2027-09-01', 5, 'kg');
     select public.confirmar_recepcion('$REC7','sistema');" >/dev/null || \
  fail "(035-7fix): no se pudo preparar el albarán de la cabecera"

en_paralelo "public.corregir_cabecera_recepcion('$REC7'::uuid,
              'el proveedor del albaran estaba mal', '$PRV7B'::uuid, null, null, null, 'sistema')"
salida7=$(sql "select public.corregir_cabecera_recepcion('$REC7'::uuid,
                 'la fecha del albaran estaba mal', null, date '2026-10-05', null, null, 'sistema')" 2>&1)
rc7=$?
esperar_a_la_otra

if [ $rc7 -ne 0 ]; then
  # Serializar con un error tipado sería un desenlace aceptable; perder un
  # cambio en silencio, no. Se afirma en las dos ramas (lección de la 1a).
  pass "(035-7a): la segunda corrección de cabecera no se colvió silenciosa (rechazada: $(printf '%s' "$salida7" | tr '\n' ' ' | cut -c1-60))"
else
  estado7=$(sql "select (proveedor_id = '$PRV7B')::text || '/' || (fecha = date '2026-10-05')::text
                   from public.recepciones where id = '$REC7'")
  if [ "$estado7" = "true/true" ]; then
    pass '(035-7a): dos correcciones de cabecera a la vez conservan LOS DOS cambios (proveedor y fecha)'
  else
    fail "(035-7a): UPDATE PERDIDO en la cabecera — proveedor_nuevo/fecha_nueva = $estado7 (se esperaba true/true)"
  fi
fi

# Y el aviso a Javi tiene que contar el «antes» VIGENTE, no el que leyó antes de
# esperar: si la segunda corrección dijera «antes: 01-10-2026» cuando la primera
# ya había dejado otra cosa, el aviso sería falso aunque la fila quedara bien.
avisos7=$(sql "select count(*) from public.avisos_correccion
                where entidad_id = '$REC7' and rpc = 'corregir_cabecera_recepcion'")
[ "${avisos7:-0}" -ge 1 ] \
  && pass "(035-7b): las correcciones de cabecera concurrentes dejaron su aviso en la cola ($avisos7)" \
  || fail "(035-7b): no hay aviso de la corrección de cabecera (se esperaba al menos 1)"

# ⚠ Aquí había un (035-7c) que comprobaba que ningún aviso de fecha declarase un
# «antes» distinto de 01-10-2026. La revisión de `calidad-seguridad` demostró que
# era una TAUTOLOGÍA en su propio escenario: la sesión paralela de 7a cambia el
# proveedor y nunca la fecha, así que ese «antes» es cierto con y sin el arreglo
# (medido: pasaba igual con el mutante). Lo que quería comprobar —que el aviso
# cuenta el «antes» VIGENTE— lo hace 7d de verdad, haciendo que las dos
# correcciones toquen el MISMO campo. Un assert que no puede fallar es peor que
# no tenerlo: ocupa sitio y da confianza falsa.

# ---------- 7d — El «antes» del aviso, con las dos tocando EL MISMO campo ----------
# El 7a caza la pérdida de la FILA; esto caza la mentira del AVISO, que es el
# otro síntoma que nombró la revisión y que 7a NO distingue (con campos
# distintos, el «antes» de cada uno sale bien aunque se pierda el otro).
# Las dos cambian la FECHA: la segunda tiene que decir «antes: la que dejó la
# primera». Sin `for update` dice la original, y Javi lee un aviso falso.
REC7D=$(uuid); ING7D=$(uuid); L7D=$(uuid)
sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ING7D','$T1','035-7d Harina ${ING7D:0:6}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC7D','$T1','$PRV7A', date '2026-10-01', true, 'no_aplica');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L7D','$T1','$REC7D','$(mayus "035-7d harina")','$ING7D','$(mayus "035-7D-${L7D:0:4}")', date '2027-09-01', 5, 'kg');
     select public.confirmar_recepcion('$REC7D','sistema');" >/dev/null || \
  fail "(035-7dfix): no se pudo preparar el segundo albarán"

en_paralelo "public.corregir_cabecera_recepcion('$REC7D'::uuid,
              'primera pasada de la fecha', null, date '2026-10-03', null, null, 'sistema')"
salida7d=$(sql "select public.corregir_cabecera_recepcion('$REC7D'::uuid,
                  'segunda pasada de la fecha', null, date '2026-10-07', null, null, 'sistema')" 2>&1)
rc7d=$?
esperar_a_la_otra

if [ $rc7d -ne 0 ]; then
  pass "(035-7d): la segunda corrección del mismo campo se rechazó en vez de mentir ($(printf '%s' "$salida7d" | tr '\n' ' ' | cut -c1-50))"
else
  # El aviso de la segunda (la que dice 07-10) tiene que declarar antes=03-10.
  antes7d=$(sql "select coalesce(max(c->>'antes'),'(sin aviso)')
                   from public.avisos_correccion a, jsonb_array_elements(a.cambios) c
                  where a.entidad_id = '$REC7D' and c->>'campo' = 'Fecha del albarán'
                    and c->>'despues' = '07-10-2026'")
  if [ "$antes7d" = "03-10-2026" ]; then
    pass '(035-7d): el aviso de la segunda corrección declara el «antes» VIGENTE (03-10), no el original'
  else
    fail "(035-7d): el aviso declara antes=$antes7d; con el valor vigente tendría que ser 03-10-2026"
  fi
fi

# ---------- 8 — DOS BARRIDOS de la cola de avisos A LA VEZ (038) ----------
# La revisión de `calidad-seguridad` encontró que el mecanismo central nuevo de
# la 038 —reservar con `for update skip locked` para que dos barridos no manden
# el mismo aviso dos veces— **no lo probaba ningún test de dos sesiones**, y que
# un comentario de `avisos_correccion.sql` decía que lo cubría esta suite
# cuando era falso (`grep srv_avisos_correccion_pendientes supabase/tests/*.sh`
# → 0). Esto lo cubre de verdad, y es el sitio: aquí es donde hay dos sesiones.
#
# Lo que tiene que pasar: las dos llamadas devuelven avisos DISTINTOS (se
# reparten) y entre las dos cubren la cola. Si `skip locked` no estuviera, la
# segunda esperaría a la primera y acabaría devolviendo lo mismo o nada.
ING8=$(uuid); PRV8=$(uuid); REC8=$(uuid); L8=$(uuid)
sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ING8','$T1','035-8 Harina ${ING8:0:6}');
     insert into public.proveedores  (id, tenant_id, nombre) values ('$PRV8','$T1','035-8 Molino ${PRV8:0:6}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC8','$T1','$PRV8', date '2026-10-01', true, 'no_aplica');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L8','$T1','$REC8','$(mayus "035-8 harina")','$ING8','$(mayus "035-8-${L8:0:4}")', date '2027-09-01', 5, 'kg');
     select public.confirmar_recepcion('$REC8','sistema');" >/dev/null || \
  fail "(035-8fix): no se pudo preparar el albarán de los avisos"

# Seis correcciones = seis avisos en la cola, por el camino legal.
for d in 02 03 04 05 06 07; do
  sql "select public.corregir_cabecera_recepcion('$REC8'::uuid,
         'correccion 035-8 del dia $d', null, date '2026-10-$d', null, null, 'sistema')" >/dev/null
done
pend8=$(sql "select count(*) from public.avisos_correccion
              where tenant_id='$T1' and entidad_id='$REC8' and enviado_en is null and reclamado_en is null")

if [ "${pend8:-0}" -lt 2 ]; then
  fail "(035-8a): no se pudieron encolar avisos para el experimento (hay $pend8)"
else
  # ⚠ CÓMO SE PRUEBA EL `skip locked`, Y POR QUÉ NO BASTA MIRAR LOS IDS.
  # La primera versión de este bloque lanzaba las dos llamadas a la vez y
  # comprobaba que los ids no se solapasen. Pasaba igual **sin** `skip locked`:
  # la segunda sesión se queda ESPERANDO, y cuando la primera comitea re-evalúa
  # los candidatos, ve el `reclamado_en` ya escrito y coge los otros tres. Mismo
  # resultado. O sea que la no-duplicación la garantiza `reclamado_en`, y lo que
  # aporta `skip locked` es NO BLOQUEAR — así que hay que medir el TIEMPO.
  #
  # Montaje: A reserva dentro de una transacción ABIERTA y duerme 3 s; B llama
  # mientras. Con `skip locked`, B vuelve en milisegundos con otros avisos; sin
  # él, B tarda los 3 s que A tiene la transacción abierta.
  LOG_A=$(mktemp); LOG_B=$(mktemp)
  PGAPPNAME="$CONC_APPNAME" psql "$DB_URL" -X -q -tAc "
      begin;
      select coalesce(string_agg(x->>'id', ',' order by x->>'id'), '')
        from jsonb_array_elements(public.srv_avisos_correccion_pendientes('$T1'::uuid, 3)->'avisos') x;
      select pg_sleep(3);
      commit;" >"$LOG_A" 2>&1 &
  pa=$!
  if ! esperar_sesiones_dormidas 1; then
    fail "(035-8a): no se pudo montar el experimento (la sesión A no llegó a reservar y dormirse: $CONC_ULTIMA_ESPERA)"
  else
    # ⚠ El tiempo se mide con el `\timing` de psql, no con `date` alrededor:
    # el reloj de fuera incluye el arranque del proceso, la conexión y el TLS,
    # que aquí son decenas de milisegundos y no tienen nada que ver con lo que
    # se quiere medir (si la RPC se queda esperando un lock ajeno). `\timing`
    # cronometra el viaje de ida y vuelta de la sentencia ya conectado. Se
    # conserva el reloj de fuera como RESPALDO y se dice cuál se usó: si algún
    # día psql dejara de imprimir esa línea, el test no puede quedarse mudo.
    t_ini=$(date +%s%N)
    psql "$DB_URL" -X -q -tA -v ON_ERROR_STOP=1 >"$LOG_B" 2>&1 <<SQL_B
\timing on
select coalesce(string_agg(x->>'id', ',' order by x->>'id'), '')
  from jsonb_array_elements(public.srv_avisos_correccion_pendientes('$T1'::uuid, 3)->'avisos') x;
SQL_B
    t_pared=$(( ($(date +%s%N) - t_ini) / 1000000 ))
    t_srv=$(grep -oE '^Time: [0-9.]+ ms' "$LOG_B" | head -1 | grep -oE '[0-9]+' | head -1)
    if [ -n "${t_srv:-}" ]; then t_ms=$t_srv; t_fuente="servidor"; else t_ms=$t_pared; t_fuente="reloj de fuera, sin linea Time:"; fi
    # ⚠ Hay que ESPERAR a A antes de leer sus ids: su `psql -c` no escribe la
    # salida hasta que comitea, así que leerla antes daba la lista vacía y el
    # «solape = 0» salía cierto por no tener con qué comparar. La medición del
    # tiempo ya está tomada arriba, así que esperar aquí no la contamina.
    wait "$pa" 2>/dev/null || true
    idsA=$(grep -oE '[0-9a-f-]{36}(,[0-9a-f-]{36})*' "$LOG_A" | head -1)
    idsB=$(grep -oE '[0-9a-f-]{36}(,[0-9a-f-]{36})*' "$LOG_B" | head -1)

    solape=0
    IFS=','; for id in $idsA; do
      [ -z "$id" ] && continue
      case ",$idsB," in *",$id,"*) solape=$((solape + 1));; esac
    done; unset IFS
    nA=$(printf '%s' "$idsA" | tr ',' '\n' | grep -c . || true)
    nB=$(printf '%s' "$idsB" | tr ',' '\n' | grep -c . || true)

    if [ "${nA:-0}" -eq 0 ] || [ "${nB:-0}" -eq 0 ]; then
      # Sin las dos listas no hay nada que comparar, y un «solape 0» sobre una
      # lista vacía sería un PASS vacío por dentro.
      fail "(035-8a): el experimento no se montó: A=${nA:-0} B=${nB:-0} (A=«$(head -c 80 <"$LOG_A")» B=«$(head -c 80 <"$LOG_B")»)"
    else
      [ "$solape" = "0" ] \
        && pass "(035-8a): dos barridos simultáneos se reparten la cola sin solaparse (A=$nA, B=$nB, solape=0)" \
        || fail "(035-8a): $solape aviso(s) salieron en LAS DOS sesiones — eso es un aviso duplicado a Javi"
      # 1500 ms: muy por encima del coste real (milisegundos) y muy por debajo
      # de los 3 s que esperaría sin `skip locked`.
      [ "$t_ms" -lt 1500 ] \
        && pass "(035-8b): y el segundo NO espera al primero: ${t_ms} ms ($t_fuente) con una transacción ajena abierta (skip locked)" \
        || fail "(035-8b): el segundo barrido tardó ${t_ms} ms ($t_fuente; reloj de fuera ${t_pared} ms) — se quedó esperando el lock del primero (¿falta skip locked?)"
    fi
  fi
  wait "$pa" 2>/dev/null || true
  rm -f "$LOG_A" "$LOG_B"
fi

# ---------- 035-8c · el SUELO del backoff, que es lo que hace que la reserva valga ----------
# Tercera revisión de `calidad-seguridad`. La reserva (`reclamado_en`) es lo que
# impide el aviso duplicado, y lo que la mantiene en pie entre un barrido y el
# siguiente es el SUELO del backoff:
#
#     reclamado_en < now() - least(greatest(v_base, v_base * intentos), v_techo)
#                                  ^^^^^^^^ esto
#
# Con `intentos = 0` —que es el caso NORMAL, un aviso recién encolado que nadie
# ha intentado entregar todavía— `v_base * intentos` da `interval '0'`, así que
# sin el `greatest` la condición queda en `reclamado_en < now()`: un aviso
# reservado hace un milisegundo vuelve a salir en el barrido siguiente y Javi
# recibe el mismo aviso dos veces. El `greatest` le pone los 2 minutos de suelo.
#
# ⚠ POR QUÉ ESTO VIVE AQUÍ Y NO EN `avisos_correccion.sql`: ese fichero entero
# es UNA transacción (`begin` … `rollback`), y `now()` es constante dentro de
# una transacción. Con el mutante puesto, `reclamado_en = now()` tampoco es
# `< now()`, así que el segundo barrido tampoco se lo llevaría y el test pasaría
# igual **sin** el suelo: no probaría nada. Aquí cada `sql` es un psql propio, o
# sea una transacción propia con su `now()` posterior — que es exactamente el
# escenario real (dos invocaciones de la Edge Function, segundos aparte).
REC8C=$(uuid); PRV8C=$(uuid); ING8C=$(uuid); L8C=$(uuid)
sql "insert into public.ingredientes (id, tenant_id, nombre) values ('$ING8C','$T1','035-8c Harina ${ING8C:0:6}');
     insert into public.proveedores  (id, tenant_id, nombre) values ('$PRV8C','$T1','035-8c Molino ${PRV8C:0:6}');
     insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg, temperatura_estado)
       values ('$REC8C','$T1','$PRV8C', date '2026-10-01', true, 'no_aplica');
     insert into public.recepcion_lineas (id, tenant_id, recepcion_id, descripcion_original,
                                          ingrediente_id, n_lote, caducidad, cantidad, unidad)
       values ('$L8C','$T1','$REC8C','$(mayus "035-8c harina")','$ING8C','$(mayus "035-8C-${L8C:0:4}")', date '2027-09-01', 5, 'kg');
     select public.confirmar_recepcion('$REC8C','sistema');" >/dev/null ||   fail "(035-8cfix): no se pudo preparar el albarán del suelo del backoff"

sql "select public.corregir_cabecera_recepcion('$REC8C'::uuid,
       'correccion 035-8c para medir el suelo del backoff', null, date '2026-10-09', null, null, 'sistema')" >/dev/null ||   fail "(035-8cfix): no se pudo encolar el aviso del suelo del backoff"

# Dos barridos en DOS transacciones distintas, uno detrás del otro. El primero
# reserva; el segundo tiene que volver de vacío.
n1=$(sql "select jsonb_array_length(public.srv_avisos_correccion_pendientes('$T1'::uuid, 50, 5)->'avisos')")
n2=$(sql "select jsonb_array_length(public.srv_avisos_correccion_pendientes('$T1'::uuid, 50, 5)->'avisos')")
if [ "${n1:-0}" -lt 1 ]; then
  # Sin nada que reservar, un «el segundo vuelve vacío» sería un PASS vacío.
  fail "(035-8c): el experimento no se montó: el primer barrido no reservó nada (n1=${n1:-0})"
else
  [ "${n2:-x}" = "0" ] \
    && pass "(035-8c): un aviso recién reservado NO vuelve en el barrido siguiente (suelo del backoff, n1=$n1)" \
    || fail "(035-8c): el segundo barrido se llevó $n2 aviso(s) ya reservados — Javi recibiría el aviso dos veces (¿falta el suelo \`greatest(v_base, …)\` del backoff?)"
fi

rm -f "$PARALELO_LOG"

if [ "$fallos" -gt 0 ]; then
  echo "=== Suite de concurrencia (035): $fallos FALLO(S) ==="
  exit 1
fi
echo "=== Suite de concurrencia (035): OK ==="
