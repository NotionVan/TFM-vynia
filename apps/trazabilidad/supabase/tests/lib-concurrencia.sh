#!/usr/bin/env bash
# ============================================================
# Andamio común de las suites de CONCURRENCIA (se hace `source`, no se ejecuta).
#
# POR QUÉ EXISTE ESTE FICHERO: `otro_lote_abierto.sh` y
# `orden_bloqueo_concurrencia.sh` tenían el MISMO helper copiado, y las dos
# esperaban a la sesión paralela con `sleep 0.8`. La revisión de Rosi lo señaló
# sobre la primera, y arreglar una sola habría dejado dos copias divergentes —
# que es justo cómo nacen los bugs que nadie ve (misma lección que las
# constantes `PROP_*` del otro repo).
#
# EL PROBLEMA DEL `sleep`: no es que sea lento, es que es una APUESTA. Si el
# runner va cargado y la sesión paralela tarda 900 ms en tomar sus locks, la
# principal entra ANTES, no se bloquea, y el test mide otra cosa — pero no
# falla: pasa por la rama «salió adelante», que también es PASS. Un test que
# puede medir otra cosa sin avisar no vigila nada.
#
# LO QUE SE ESPERA AHORA, y por qué es determinista: la sesión paralela ejecuta
# `do $x$ begin perform <rpc>; perform pg_sleep(2); end $x$`. En cuanto
# `pg_stat_activity` la ve en `wait_event = 'PgSleep'` CON una transacción
# abierta (`xact_start not null`), es que YA pasó por la RPC y tiene todos sus
# locks de fila tomados sin comitear. Eso es exactamente la precondición que el
# `sleep` solo conseguía por estadística.
# ============================================================

# `DB_URL` y `CTX` los define la suite que hace el source. Una sesión que se
# lance a mano (no por `en_paralelo`) y que tenga que contar como «dormida»
# debe arrancar con `PGAPPNAME="$CONC_APPNAME"`.
# 80 × 0,1 s = 8 s de tope. Generoso para lo que se espera (una RPC y un
# `pg_sleep`) y acotado para que un experimento que no se monta no se coma el
# CI: si la sesión paralela no se durmió en 8 s, no va a dormirse.
CONC_ESPERA_INTENTOS=${CONC_ESPERA_INTENTOS:-80}
CONC_ULTIMA_ESPERA=""      # 'ok' | 'no_observable' | 'no_llego' | 'sin_esperar'
# Etiqueta con la que la sesión paralela se identifica en `pg_stat_activity`.
# ⚠ Sin ella se contaba CUALQUIER sesión ajena dormida en la misma base, así que
# una sesión de otra mano haciendo `pg_sleep` daba la precondición por buena y el
# test medía otra cosa (lo señaló la revisión de `calidad-seguridad`; en CI, con
# la base recién reseteada, no pasa — pero en local sí, y pasó).
CONC_APPNAME="conc-$$"

# Espera a que haya al menos N sesiones ajenas dormidas con transacción abierta.
# Devuelve 0 si las vio, 1 si no llegaron a tiempo, 2 si no se pueden observar.
esperar_sesiones_dormidas() {
  local quiero=${1:-1} i=0 fila dormidas ajenas vi_alguna=0
  while [ "$i" -lt "$CONC_ESPERA_INTENTOS" ]; do
    # Las DOS cuentas en la misma consulta y en el mismo instante: medirlas en
    # momentos distintos es comparar dos ventanas, y es justo lo que hizo que la
    # primera versión de esto diera un diagnóstico FALSO (ver abajo).
    fila=$(psql "$DB_URL" -X -q -tAc "
          select count(*) filter (where wait_event = 'PgSleep' and xact_start is not null)
                 || ':' || count(*)
            from pg_stat_activity
           where pid <> pg_backend_pid() and datname = current_database()
             and application_name like 'conc-%'" 2>/dev/null | tr -d ' ')
    dormidas=${fila%%:*}; ajenas=${fila##*:}
    [ -n "$ajenas" ] && [ "$ajenas" != "0" ] && vi_alguna=1
    if [ -n "$dormidas" ] && [ "$dormidas" -ge "$quiero" ] 2>/dev/null; then
      CONC_ULTIMA_ESPERA=ok; return 0
    fi
    i=$((i + 1)); sleep 0.1
  done
  # Distinguir «no llegó» de «no lo puedo ver» importa: con `pg_stat_activity`
  # recortada (sin superusuario ni `pg_read_all_stats`) el contador sería
  # siempre 0 y esto parecería un fallo de la BD en vez de uno del instrumento.
  #
  # ⚠ Y el veredicto se decide con `vi_alguna`, no con una cuenta final: la
  # primera versión miraba las sesiones ajenas AL ACABAR la espera, así que
  # cuando la sesión paralela moría de un error (nunca se dormía) y la otra ya
  # había terminado, contaba 0 y declaraba «no se puede observar» — un
  # diagnóstico falso que además tapaba el error de verdad. Lo destapó la propia
  # suite al correrla con este helper, no una relectura.
  if [ "$vi_alguna" = "0" ]; then
    CONC_ULTIMA_ESPERA=no_observable; return 2
  fi
  CONC_ULTIMA_ESPERA=no_llego; return 1
}

# Lanza una RPC en una sesión aparte que se queda dormida con sus locks tomados,
# y NO vuelve hasta que esa sesión está de verdad dormida.
# $1 = la expresión a ejecutar. $2 = cuántas sesiones dormidas tiene que haber
# para dar la precondición por buena (por defecto 1; el caso de los tres
# escalones de bloqueo lanza otra sesión antes y necesita 2, porque si no esta
# función volvería contando la que ya estaba).
en_paralelo() {
  local minimas=${2:-1}
  # `0` = no esperes a verla dormida, usa el margen fijo. Es para el único caso
  # en que la precondición es inobservable por construcción: una sesión que está
  # ESPERANDO un lock no aparece en `PgSleep` (ver el caso de los tres escalones
  # de bloqueo en `orden_bloqueo_concurrencia.sh`).
  # La salida de la otra sesión se GUARDA, no se tira: la versión con dblink
  # relanzaba su excepción, y perderla significa que el día que la suite se
  # ponga roja no se sabrá qué le pasó a la mitad del experimento, que es justo
  # la información cara.
  PGAPPNAME="$CONC_APPNAME" psql "$DB_URL" -X -q -c "$CTX" \
       -c "do \$x\$ begin perform $1; perform pg_sleep(2); end \$x\$;" >"$PARALELO_LOG" 2>&1 &
  PARALELO=$!
  if [ "$minimas" = "0" ]; then
    CONC_ULTIMA_ESPERA=sin_esperar
    sleep 0.8
    return 0
  fi
  esperar_sesiones_dormidas "$minimas"
  case "$CONC_ULTIMA_ESPERA" in
    no_observable)
      echo "   (aviso: no se puede leer pg_stat_activity de otras sesiones; se cae al margen fijo de 0,8 s)"
      sleep 0.8 ;;
    no_llego)
      echo "   (aviso: la sesión paralela no llegó a dormirse en el tope; el test mide lo que pueda → $(tr '\n' ' ' <"$PARALELO_LOG" | cut -c1-200))" ;;
  esac
}

esperar_a_la_otra() {
  if ! wait "$PARALELO"; then
    echo "   (aviso: la sesión paralela salió con error → $(tr '\n' ' ' <"$PARALELO_LOG" | cut -c1-200))"
  fi
}
