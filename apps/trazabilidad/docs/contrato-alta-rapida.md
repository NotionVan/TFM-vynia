# Contrato — Edge Function `alta-rapida` (alta de ingrediente/proveedor desde el bot)

El bot da de alta entidades del catálogo sin pasar por la web. Reutiliza
`alta_rapida` (T28) vía `srv_alta_rapida` (migración 015, solo service_role):
mismas validaciones (nombre no vacío; productos prohibidos por D11), misma
reactivación por conflicto de nombre y mismo aprendizaje de alias.

## Petición

```
POST /functions/v1/alta-rapida
x-trz-api-key: <clave del bot>
content-type: application/json

{
  "telegram_user_id": 900000022,        // obligatorio (auditoría)
  "tipo": "ingrediente" | "proveedor",
  "nombre": "Harina de teff",
  "texto_original": "HARINA TEFF ECO",   // opcional: aprende alias
  "refrigerado": true                     // opcional, solo ingredientes
}
```

## Respuesta

- **200** `{ ok: true, tipo, entidad_id, nombre, alias_guardado, texto }` —
  `texto` va listo para el chat (para ingredientes incluye el recordatorio de
  completar alérgenos en la web; dato sanitario, nunca se autocompleta).
- **4xx/5xx** `{ ok: false, status, error: "codigo: mensaje" }` — códigos:
  `sin_api_key`, `sin_operador`, `tipo_invalido`, `nombre_vacio`,
  `alta_fallida` (y los de `srv_resolver_api_key`).

Idempotencia práctica: repetir el alta con el mismo nombre reactiva la entidad
existente y devuelve el mismo formato `ok` (no es error).
