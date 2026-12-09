#!/usr/bin/env bash
# Crea (o actualiza la contraseña de) el usuario de la demo en Supabase Auth, por la API de
# administración. El seed (supabase/seed-demo.sql) lo enlaza después por su correo.
#
#   SUPABASE_URL=https://<ref>.supabase.co \
#   SUPABASE_SERVICE_ROLE_KEY=<clave service_role del proyecto de demo> \
#   DEMO_PASSWORD=<contraseña que se publicará en el README> \
#   scripts/demo/crear-usuario-demo.sh
#
# · La contraseña NO está en el repositorio: la pones tú al ejecutarlo y la publicas donde
#   quieras que la vea el tribunal (README, diapositivas). Es una cuenta de demo, de un obrador
#   con datos inventados que se resetea cada noche.
# · Usa SOLO la clave service_role del proyecto de DEMO. Nunca la de otro proyecto.
# · Idempotente: si el usuario ya existe, le cambia la contraseña.
set -euo pipefail
: "${SUPABASE_URL:?falta SUPABASE_URL}"
: "${SUPABASE_SERVICE_ROLE_KEY:?falta SUPABASE_SERVICE_ROLE_KEY}"
: "${DEMO_PASSWORD:?falta DEMO_PASSWORD}"
EMAIL="${DEMO_EMAIL:-demo@obrador-demo.example}"
[ "${#DEMO_PASSWORD}" -ge 12 ] || { echo "DEMO_PASSWORD debe tener al menos 12 caracteres" >&2; exit 1; }

api() { curl -sS -o /tmp/traza-auth.json -w '%{http_code}' -X "$1" "${SUPABASE_URL%/}/auth/v1/admin/$2" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'content-type: application/json' ${3:+--data "$3"}; }

cuerpo=$(EMAIL="$EMAIL" PW="$DEMO_PASSWORD" python3 -c 'import json,os; print(json.dumps({"email":os.environ["EMAIL"],"password":os.environ["PW"],"email_confirm":True}))')
codigo=$(api POST users "$cuerpo")
case "$codigo" in
  200|201) echo "✓ usuario $EMAIL creado" ;;
  422)  # ya existe: se busca su id y se le cambia la contraseña
    api GET "users?per_page=1000" >/dev/null
    id=$(EMAIL="$EMAIL" python3 -c 'import json,os; d=json.load(open("/tmp/traza-auth.json")); print(next((u["id"] for u in d.get("users",[]) if u.get("email")==os.environ["EMAIL"]),""))')
    [ -n "$id" ] || { echo "✗ el usuario existe pero no se encuentra su id" >&2; exit 1; }
    codigo=$(api PUT "users/$id" "$(PW="$DEMO_PASSWORD" python3 -c 'import json,os; print(json.dumps({"password":os.environ["PW"],"email_confirm":True}))')")
    [ "$codigo" = 200 ] || { echo "✗ no se pudo actualizar la contraseña (HTTP $codigo)" >&2; exit 1; }
    echo "✓ usuario $EMAIL ya existía: contraseña actualizada" ;;
  *) echo "✗ Auth respondió HTTP $codigo" >&2; exit 1 ;;
esac
rm -f /tmp/traza-auth.json
echo "Ahora ejecuta supabase/seed-demo.sql para enlazar el perfil del obrador demo con este usuario."
