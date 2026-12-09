# Trazabilidad

Plataforma de **trazabilidad y registros APPCC** para obradores artesanales (multi-tenant). Registra recepciones de
ingredientes, recetas, lotes de producción y cierres de jornada, y genera el **informe del día** que se entrega a
inspección sanitaria. La captura se hace con una foto desde el móvil; la IA extrae los datos y **una persona siempre
confirma** antes de guardar.

## Funcionalidades

- **Recepciones**: foto de un albarán → extracción con visión (Claude) → cola de revisión → lotes de proveedor con caducidad y temperatura.
- **Recetas**: alta desde PDF o manual, ingredientes y alérgenos, corrección de recetas ya validadas con histórico.
- **Producción y lotes**: lote interno `{PRODUCTO}-{AAAAMMDD}`, apertura de envases, trazabilidad hacia atrás y hacia delante.
- **Cierre del día**: foto de la hoja de fin de jornada (pedidos y sobrante por producto) → borrador → confirmación.
- **Informe del día**: instantánea inmutable (payload + versión + hash) lista para imprimir.
- **Registros APPCC**: temperaturas, limpieza, incidencias.
- **Multi-tenant** desde la primera migración: `tenant_id` y política RLS en todas las tablas.

Garantías de diseño: registros de compliance inmutables (las correcciones pasan por RPC con autor, motivo y valores
anteriores, y quedan en `audit_log`); el dato ilegible se marca «ilegible», nunca se inventa; los borradores viven en la
base de datos, no en memoria.

## Stack

Supabase (Postgres + RLS + Auth + Storage + Edge Functions en Deno) · React 19 + TypeScript + Vite · Claude (visión) ·
Sentry · tests SQL de RLS e inmutabilidad · tests de lógica pura con `node:test`.

## Instalación y ejecución

Requisitos: Node ≥ 22, Deno 2, [Supabase CLI](https://supabase.com/docs/guides/local-development) y Docker.

```bash
cp .env.example .env                    # rellenar (ver comentarios)
supabase start                          # stack local
supabase db reset                       # aplica las migraciones (ver nota sobre datos de ejemplo)
cd apps/web
cp .env.example .env.local 2>/dev/null  # VITE_SUPABASE_URL y VITE_SUPABASE_PUBLISHABLE_KEY
npm install && npm run dev
```

La configuración de despliegue de la web de ejemplo está en `apps/web/deploy/vercel.example.json` (cabeceras de caché y rewrite SPA).
Las Edge Functions se despliegan con `supabase functions deploy <nombre>` y necesitan `ANTHROPIC_API_KEY` como secret.

> **Datos de ejemplo**: en este repositorio no se incluyen los seeds con los datos reales del obrador. Para probar la
> extracción hay documentos sintéticos en `fixtures/` (generados, con proveedores inventados). Los tests SQL de
> `supabase/tests/` esperan un seed propio del entorno y no se ejecutan en el CI de este repositorio.

## Pruebas y CI

```bash
cd apps/web && npm test                       # lógica pura de la web (102 pruebas)
cd packages/sync && npm install && npm test   # adaptador de sincronización (6 pruebas)
node scripts/validar-fixtures.mjs             # ground truth de los documentos sintéticos
```

`.github/workflows/ci.yml`: validación de fixtures, comprobación de ficheros generados, tipos y tests de Edge Functions,
build y tests de la web, tipos del paquete de sincronización.

## Estructura

```
apps/web/            web de gestión (React + TypeScript)
supabase/migrations/ esquema versionado (solo migraciones aditivas)
supabase/functions/  Edge Functions: extracción de albaranes/recetas/fichas, informe del día, sincronización, avisos
supabase/tests/      tests SQL (RLS, inmutabilidad, RPCs)
packages/            extracción (schemas y prompts), sync (puerto/adaptador de la fuente de pedidos), tipos
fixtures/            documentos sintéticos con su ground truth
docs/                diseño: esquema, contratos de las RPC y de las Edge Functions, reglas de trazabilidad
scripts/             generadores y validadores
```
