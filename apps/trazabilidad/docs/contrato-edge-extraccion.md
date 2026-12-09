# Contrato — Edge Function `extraer-documento` (T34) y API de borradores (009)

> **Estado:** implementado (2026-07-08). Modelo por defecto `claude-opus-4-8` (desarrollo/calibración T33); en producción se decidirá tras medir contra el corpus de T05 (candidato: `claude-sonnet-5` si pasa el listón ≥90% en lote/caducidad; **descartado el 23-sep-2026**, ver `docs/adr-modelo-extraccion.md`). El modelo se cambia sin desplegar: variable `EXTRACCION_MODELO`.

## Autenticación

**Doble entrada** (desde el 21-sep-2026, mismo patrón que `extraer-receta` y `extraer-ficha`):

- **Bot** — cabecera **`x-trz-api-key`** con la clave del cliente (bot/sync, T20). Convención: en `api_keys.key_hash` vive el **sha256 hex** de la clave en claro. `telegram_user_id` en el body identifica al operador (via `identidades_telegram`) — obligatorio en esta entrada: la auditoría exige perfil. **Es la ruta de siempre y tiene prioridad**: si llegan las dos cabeceras se usa la clave, así que el contrato del bot no cambia.
- **Web** — cabecera **`Authorization: Bearer <jwt>`** de la sesión Supabase (`supabase.functions.invoke`). Se verifica el JWT y el tenant y el perfil salen de `perfiles.user_id` del usuario (canal `web`); no lleva `telegram_user_id`. Es lo que permite subir la foto desde Recepciones y Cierres y que un obrador distinto del de la clave del bot reciba fotos.
- Sin ninguna de las dos → `401 sin_api_key`. JWT no válido → `401 sin_sesion`; usuario sin perfil activo → `401 sin_perfil`.
- La función usa service_role **internamente**; el bot jamás lo ve. Las RPCs `srv_*` de la migración 009 solo son ejecutables por service_role.

## Petición — ingesta en una sola llamada

El bot manda los **bytes** de la foto; la función sube a Storage, crea el borrador y extrae, **todo del lado servidor** (1 foto = 1 llamada, regla dura de Elena). El bot no toca Storage ni usa service_role.

```
POST /functions/v1/extraer-documento
x-trz-api-key: <clave>
{
  "tipo_documento": "albaran" | "ticket_mercadona" | "etiqueta_mercadona" | "hoja_jornada",
  "telegram_user_id": 123456,          // operador (obligatorio: auditoría)
  "imagen_base64": "<bytes de la foto en base64, sin prefijo data:>",
  "media_type": "image/jpeg",          // opcional: image/jpeg|png|webp|application/pdf (def. jpeg)
  "fecha": "2026-07-08",               // opcional, solo hoja_jornada (def. hoy Europe/Madrid)
  "recepcion_id": "…",                 // opcional, solo Mercadona: borrador ya abierto (2ª+ foto)
  "idempotency_key": "AgACAgQAAx…",    // opcional pero recomendado: file_unique_id de Telegram
  "modo": "fondo"                      // opcional, SOLO web (JWT): ver «Modo fondo» abajo
}
```

### Modo fondo (web, desde el 23-sep-2026)

Con `"modo": "fondo"` y sesión web, en albarán y hoja de jornada la función responde **`202 {
recepcion_id|cierre_id, storage_path, fecha?, estado: "leyendo" }`** en cuanto existe el borrador
(unos segundos) y sigue leyendo en segundo plano con `EdgeRuntime.waitUntil`. Al acabar guarda el
sobre con `srv_guardar_extraccion` **siempre**, también si el modelo no respondió (sobre con
`extraccion: {}`, `valida: false` y `error_validacion: "modelo_no_disponible: …"`), porque la web
interpreta «borrador con foto y sin `extraccion_bruta`» como «leyendo» (`apps/web/src/lib/lectura.ts`,
tope de 3 min). Si la persona confirma o descarta antes de que acabe, el guardado falla con
`*_no_borrador` y se ignora. El bot (x-trz-api-key) y Mercadona siguen en síncrono. Una función con
modo fondo desplegada es compatible con una web vieja (que no manda `modo`).

El tipo lo declara el flujo del bot, nunca lo adivina el modelo (T06 §2).

### Idempotencia (evita borradores duplicados por reenvío)

Un mismo documento puede llegar **dos veces** (reentrega del update de Telegram o
reenvío del operador). Para que N envíos = **1 borrador**, la función deriva una
**clave de idempotencia**: `idempotency_key` del body si el bot la manda (usa el
`file_unique_id` de Telegram, estable por foto), o si no el **hash sha256 del
contenido** de la imagen (mismos bytes ⇒ misma clave). Aplica a albarán y hoja de
jornada (Mercadona es multi-foto; su contenedor no se deduplica todavía).

- **Primer envío:** crea el borrador con la clave y extrae normalmente.
- **Reenvío (misma clave):** la RPC devuelve el borrador **existente** en vez de
  crear otro; la función **no re-sube ni re-extrae** (ahorra la llamada de visión),
  borra la copia recién subida —huérfana— y responde `200 { ok, idempotente: true,
  recepcion_id?|cierre_id?, mensaje }`.

> **Web (canal `web`)**: sin `idempotency_key` se genera una clave aleatoria por petición, no el hash — volver a subir el mismo archivo tras confirmar o descartar el borrador anterior crea un borrador nuevo, en vez de devolver el ya cerrado. El hash por defecto es solo del bot.
>
> Recomendación al bot: mandar siempre `idempotency_key = file_unique_id`. Sin ella
> el fallback por hash solo deduplica bytes idénticos (Telegram puede recomprimir en
> una redescarga y cambiar el hash).

## Pipeline interno

1. `srv_resolver_api_key(hash, telegram_user_id)` → tenant + perfil (obligatorio).
2. **Sube la foto** a `fotos/{tenant_id}/{tipo}/{uuid}.{ext}` con service_role (respeta el prefijo de tenant de la RLS del bucket para que la web del tenant la lea). Los bytes se reutilizan en memoria para el modelo (sin re-descargar).
3. **Crea/localiza el borrador** con la RPC `srv_*` que toque: albarán → `srv_crear_borrador_recepcion`; hoja → `srv_crear_borrador_cierre`; Mercadona → `srv_crear_borrador_recepcion` (contenedor, si no llega `recepcion_id`) + `srv_anadir_foto_mercadona`.
4. Visión LLM con el prompt del tipo + su schema embebido **+ las `$defs` de `comunes.v0.json`** (desde el 23-sep-2026; antes el modelo deducía la forma de `campo_texto` etc.; composición en `_shared/prompt-extraccion.ts`, compartida con `scripts/medir-extraccion.ts`). **Sin structured-output grammar**: los schemas usan condicionales `if/then` (candado de ilegibilidad D3) que se validan con **Ajv 2020** en la función — un único reintento con el error como feedback (T06 §3.6).
5. Sobre `{extraccion, metadatos}` (T06 §4.7) persistido **siempre**, valide o no, via `srv_guardar_extraccion`. Para el albarán, la extracción válida y legible **materializa `recepcion_lineas` en borrador** (regenerables en cada re-extracción; lo ilegible queda `NULL`, jamás inventado).

## Respuestas

- `200` → `{ recepcion_id?|cierre_id?, foto_id?, storage_path, extraccion, metadatos, persistido }`. `metadatos.tokens` = `{ entrada, salida, cache_escritura, cache_lectura, llamadas, por_intento[] }`: uso REAL de tokens del modelo (suma de las llamadas, con el desglose por intento; ver `_shared/uso.ts`). Se guardan tokens y no dólares a propósito: la tarifa se aplica al leer, con el `modelo` del mismo sobre. La confianza por campo viaja dentro de `extraccion`; los umbrales (0.80 general / 0.90 crítico) los aplica el cliente leyendo `packages/extraccion/config.json`.
- `200` **idempotente** → el mismo cuerpo que un éxito normal (`recepcion_id?|cierre_id?, storage_path, extraccion, metadatos, persistido`) **más** `idempotente: true`, cuando el documento ya se había recibido (misma clave): se devuelve el borrador original, sin re-extraer ni duplicar. (Hasta el 23-sep este documento decía `{ ok, idempotente, mensaje }`; el código nunca devolvió eso.)
- `202` **modo fondo** → `{ recepcion_id|cierre_id, storage_path, fecha?, estado: "leyendo" }` (ver arriba).
- `metadatos` lleva además `duracion_total_ms` (desde que entra la petición hasta que acaba la lectura; `duracion_ms` sigue siendo solo el bucle del modelo) y `velocidad` (`"standard"`/`"fast"` por intento).
- `422` → mismo cuerpo **más** `error: "extraccion_invalida: …"` (el borrador y el bruto quedaron guardados con `metadatos.valida=false`; el bot deriva a la cola web de Javi).
- `400` `tipo_invalido` / `sin_imagen` / `sin_operador` / `media_type_invalido` / `imagen_invalida` / `borrador_fallido:<motivo>` · `401` `sin_api_key` / `api_key_invalida` / `sin_perfil` · `500` `storage_fallida` / `persistencia_fallida` · `502` `modelo_no_disponible`.

## RPCs de borrador (migración 009, solo service_role)

| RPC | Hace | Errores tipados |
|---|---|---|
| `srv_crear_borrador_recepcion(tenant, perfil, tipo, foto_path?, canal, idempotency_key?)` | Recepción en borrador (albarán exige foto, P7). Con clave repetida devuelve el borrador existente (`idempotente:true`) | `foto_obligatoria`, `perfil_invalido` |
| `srv_anadir_foto_mercadona(tenant, perfil, recepcion, 'ticket'\|'etiqueta', path, canal)` | Acumula fotos del borrador Mercadona | `ticket_duplicado`, `flujo_incorrecto`, `recepcion_no_borrador` |
| `srv_crear_borrador_cierre(tenant, perfil, foto_path, fecha?, canal, idempotency_key?)` | Cierre de día en borrador (fecha por defecto: hoy Europe/Madrid). Reenvío exacto → `idempotente:true` | `cierre_ya_existe` |
| `srv_guardar_extraccion(tenant, perfil, objetivo, id, sobre, canal)` | Persiste el sobre; albarán → regenera líneas | `sobre_invalido`, `*_no_borrador`, `objetivo_invalido` |
| `srv_resolver_api_key(hash, telegram_id?)` | Autenticación del cliente | `api_key_invalida`, `telegram_desconocido` |

## Secrets / despliegue

**Estado:** desplegada **v2, ACTIVE, `verify_jwt=false`** (2026-07-08). `ANTHROPIC_API_KEY` puesta como secret de Edge Functions.

```bash
# Dashboard → Edge Functions → Secrets: ANTHROPIC_API_KEY (hecho)
supabase functions deploy extraer-documento --no-verify-jwt
# EXTRACCION_MODELO: NO fijarla. Sin secret manda MODELO_POR_DEFECTO (packages/extraccion/config.json).
#   claude-sonnet-5 está descartado (docs/adr-modelo-extraccion.md, 23-sep-2026); un secret pisa el código sin avisar.
# opcional: supabase secrets set EXTRACCION_RAPIDA=1   # modo rápido (mismo modelo, ~2× precio); si falla, cae a normal
```

Medir antes de cambiar modelo o modo: `scripts/medir-extraccion.ts` (latencia, tokens y acierto por
configuración contra `fixtures/demo` rasterizado; cabecera del script).

> **Nota de entorno (Claude Code web):** el CLI `supabase functions deploy` puede
> fallar con `TransportError` al atravesar el proxy del entorno (el asset sí sube y
> la versión avanza; el error es en la telemetría final — verificar con
> `GET /v1/projects/<ref>/functions/extraer-documento`). Alternativa fiable: el MCP
> de Supabase (`deploy_edge_function`) o la Management API por `curl`.

## Prueba end-to-end (2026-07-08)

2 albaranes de ejemplo (Aurora 9 líneas, Mirador 5): **HTTP 200, 14/14
lote+caducidad correctos**, foto en Storage con prefijo de tenant, borrador +
líneas materializadas, audit `canal=bot`. El Mirador validó al 2º intento
(auto-corrección del reintento). Detalle observado: unidad "CAR"→`null`; `FCP
11/2026`→`2026-11-30`. Corpus/arnés en `packages/extraccion/corpus/` +
`scripts/evaluar-extraccion.mjs`.

Tests: `supabase/tests/borradores_extraccion.sql` (22 asserts, en `run.sh`/CI; incluye 011a–011e de idempotencia).

## Idempotencia — migración 011 (2026-07-08)

Raíz del incidente del 8 jul (borradores Mirador duplicados en la cola): `srv_crear_borrador_recepcion` insertaba una recepción **en cada llamada**, sin clave. La deduplicación del bot (`_seenUpdates`) vive en su repo y no atrapó el reenvío; la barrera durable se puso aquí, donde todo reenvío acaba aterrizando.

- Columna `idempotency_key` (nullable, solo se fija en el INSERT → transparente a los triggers de inmutabilidad) en `recepciones` y `cierres_dia`, con índice único **parcial** `(tenant_id, idempotency_key) where idempotency_key is not null`.
- `ON CONFLICT DO NOTHING` no dispara el trigger AFTER INSERT de audit para el intento deduplicado (no ensucia `audit_log`); la RPC recupera y devuelve el borrador ya creado.
- `cierres_dia` ya estaba a salvo por su índice único `(tenant_id, fecha)`; aquí el reenvío exacto pasa de `cierre_ya_existe` (error) a respuesta idempotente.
- **Pendiente de aplicar en cloud** (junto con 010) + **redeploy** de la Edge Function.
