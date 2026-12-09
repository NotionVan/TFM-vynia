#!/usr/bin/env bash
# Ejecuta la suite de humo contra la BD local de supabase (o la que indique DB_URL).
# Sale con código != 0 si cualquier test falla.
set -euo pipefail
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/smoke.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/motor.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/rpcs_lotes.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/matching.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/recepciones.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/cierre_informe.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/correcciones.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/endurecer_corregir_linea.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/anular_recepcion.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/borradores_extraccion.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/recetas_pdf.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/validar_receta.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/corregir_receta_validada.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/informe_servicio.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/sync_pedidos.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/productos_mapeos.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/registros_appcc.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/appcc_extras_incidencias.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/recepcion_lineas_manuales.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/descartar_linea_pendiente.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/pedidos_recordar_nombre.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/cierre_manual.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/rls_exhaustiva.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/orden_bloqueo.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/perfil_activo_contexto.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/avisos_correccion.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/veto_canal_contexto.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/validaciones_fechas_lote.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/rollback_041.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$DIR/revoke_execute_internas_045.sql"
# Concurrencia: va en .sh porque hacen falta DOS sesiones de verdad y `dblink`
# no sirve (el `postgres` de Supabase no es superusuario; ver su cabecera).
# LAS TRES ÚLTIMAS COMMITEAN. `orden_bloqueo_concurrencia.sh` va DESPUÉS de
# `otro_lote_abierto.sh` porque sus dos invariantes finales (035-6a/6b) miden
# toda la BD y así cubren también lo que deje la otra.
bash "$DIR/otro_lote_abierto.sh"
bash "$DIR/orden_bloqueo_concurrencia.sh"
