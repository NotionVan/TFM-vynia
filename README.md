# TFM — Plataforma de gestión y trazabilidad para un obrador artesano (Vynia)

[![CI · Gestión de pedidos](https://github.com/NotionVan/TFM-vynia/actions/workflows/ci-gestion-pedidos.yml/badge.svg)](https://github.com/NotionVan/TFM-vynia/actions/workflows/ci-gestion-pedidos.yml)
[![CI · Trazabilidad](https://github.com/NotionVan/TFM-vynia/actions/workflows/ci-trazabilidad.yml/badge.svg)](https://github.com/NotionVan/TFM-vynia/actions/workflows/ci-trazabilidad.yml)

Trabajo de Fin de Máster · BIG School.

Este repositorio reúne las **dos aplicaciones** que sostienen la operativa de un obrador artesano sin gluten (Vynia),
construidas con IA como socio de desarrollo:

| Aplicación | Qué resuelve | Carpeta |
|---|---|---|
| **Gestión de pedidos** | Encargos de clientes, producción diaria, seguimiento para el cliente y un bot de Telegram para el equipo | [`apps/gestion-pedidos`](apps/gestion-pedidos) |
| **Trazabilidad** | Recepción de ingredientes, lotes, recetas y registros APPCC con informe para inspección sanitaria | [`apps/trazabilidad`](apps/trazabilidad) |

Las dos se hablan: el bot de pedidos recibe fotos de albaranes y hojas de cierre y las envía a la API de trazabilidad;
la trazabilidad lee la producción de los pedidos a través de un adaptador desacoplado de la fuente.

## Descripción del problema

Un obrador pequeño vive de tres papeles: el encargo del cliente (que llega por WhatsApp), la hoja de producción del día
y el cuaderno de trazabilidad que exige sanidad. Los tres se llevaban a mano o en herramientas dispersas. El objetivo fue
**eliminar la fricción de la persona que está amasando**: una foto y una confirmación, en español, desde el móvil.

## Stack

- **Frontend**: React 19, Vite 6 (TypeScript en trazabilidad).
- **Backend**: funciones serverless de Vercel (pedidos) y Edge Functions de Supabase en Deno (trazabilidad).
- **Datos**: Notion como base de datos operativa (pedidos) y Postgres/Supabase con RLS multi-tenant (trazabilidad).
- **IA**: Claude (Anthropic) para extracción con visión de documentos y para el lenguaje natural del bot; Groq Whisper para voz.
- **Calidad**: Vitest + Testing Library (1.664 pruebas en pedidos), `node:test` (102 en la web de trazabilidad y 6 en el adaptador de sincronización), tests SQL de RLS e inmutabilidad, CI en GitHub Actions, Sentry.

## Instalación y ejecución

Requisitos generales: Node 22. Para trazabilidad además Deno 2, la [Supabase CLI](https://supabase.com/docs/guides/local-development) y Docker.
Cada aplicación se instala y ejecuta por separado; sus variables de entorno están comentadas en su `.env.example`.

**Gestión de pedidos** (detalle en su [README](apps/gestion-pedidos/README.md)):

```bash
cd apps/gestion-pedidos
npm install
cp .env.example .env.local   # rellena los valores
npm run dev                  # frontend en modo demo, sin API
npm test                     # 1.664 pruebas
```

**Trazabilidad** (detalle en su [README](apps/trazabilidad/README.md)):

```bash
cd apps/trazabilidad
cp .env.example .env
supabase start               # stack local (Docker)
supabase db reset            # aplica las migraciones
cd apps/web
cp .env.example .env.local   # VITE_SUPABASE_URL y VITE_SUPABASE_PUBLISHABLE_KEY
npm install && npm run dev
npm test                     # 102 pruebas de la lógica de la web
```

No hay secretos en el repositorio: los ficheros `.env.example` solo contienen marcadores y valores locales de ejemplo, nunca credenciales reales.

## Estructura del proyecto

```
apps/
  gestion-pedidos/        React + funciones serverless + bot de Telegram
    api/                  funciones serverless (pedidos, clientes, registros, producción, seguimiento, webhook del bot)
    api/cron/             tareas programadas: copia nocturna, resumen matinal, reconciliación, calentamiento
    src/                  frontend: components/, hooks/, context/, utils/ (lógica pura), styles/
    public/               seguimiento público (HTML sin framework), logos y fuentes
    supabase/             migración del canal de preguntas del bot
    __tests__/            pruebas (Vitest + Testing Library)
    deploy/               configuración de despliegue de ejemplo
  trazabilidad/           Supabase + web de gestión
    supabase/migrations/  esquema multi-tenant con RLS (51 migraciones)
    supabase/functions/   Edge Functions (Deno): extraer-documento, extraer-receta, extraer-ficha, informe-dia, sync-pedidos…
    supabase/tests/       tests SQL de RLS e inmutabilidad
    apps/web/             web de gestión en React + TypeScript (src/pages: recepciones, recetas, lotes, cierres, informes…)
    packages/extraccion/  esquemas y prompts de extracción con IA
    packages/sync/        adaptador que lee la producción de los pedidos
    packages/types/       tipos compartidos
    fixtures/             documentos sintéticos para probar la extracción
    docs/                 especificación, esquema y contratos entre piezas
docs/
  presentacion/           diapositivas del TFM (Marp: .md, .pdf y .html)
```

## Arquitectura

Las dos aplicaciones son independientes (cada una se despliega y se prueba por separado) y se comunican por contratos
explícitos: el bot de pedidos es **cliente** de la API de trazabilidad con su propia clave (nunca con la clave de
servicio), y la trazabilidad lee los pedidos a través de un puerto `ProductionSource` con un único adaptador de Notion.

```mermaid
flowchart LR
  P([Persona en el obrador]) -->|foto, voz o texto| TG[Bot de Telegram]
  C([Cliente]) -->|teléfono| SEG[Seguimiento público]
  TG --> API[API de pedidos<br/>funciones serverless]
  WEB1[Web de pedidos<br/>React] --> API
  SEG --> API
  API <--> N[(Notion<br/>pedidos y clientes)]
  API -->|visión y lenguaje| IA[Claude]
  API -->|albarán u hoja de cierre| EF[Edge Functions<br/>Supabase]
  EF -->|extracción| IA
  EF <--> DB[(Postgres + RLS<br/>trazabilidad)]
  WEB2[Web de trazabilidad<br/>React + TS] --> DB
  ADP[Adaptador ProductionSource] -->|lee producción| N
  ADP --> DB
  P2([Persona que revisa]) --> WEB2
```

Principios que se mantienen en las dos: multi-tenant desde el primer día, registros de cumplimiento inmutables, y la IA
**propone** pero nunca guarda sin confirmación humana.

## Funcionalidades

**Gestión de pedidos**: lista y pipeline de estados, creación de pedidos con parseo de capturas de WhatsApp y dictado por voz,
producción agregada por día, seguimiento público por teléfono, bot de Telegram (consultas, creación con botones, caja,
avisos), copias nocturnas y vigilancia de fallos.

**Trazabilidad**: albaranes por foto con revisión humana, recetas desde PDF, lotes internos y de proveedor, cierre del día
por foto, informe inmutable con hash, registros APPCC, multi-tenant con auditoría completa.

## Uso de IA en el desarrollo

El código se ha desarrollado con **Claude Code** como programador de pareja bajo un método de trabajo explícito:
especificación previa de cada cambio, pruebas antes de dar nada por hecho (cada corrección lleva su test de regresión
y se comprueba con mutaciones que lo ponen en rojo), revisión adversarial de seguridad de los cambios sensibles por un
segundo agente, y registro de incidentes y decisiones. En producción, la IA **nunca guarda sin confirmación humana**:
extrae, propone y una persona decide.

## Despliegue

La demo pública se compone de dos webs en Vercel y un proyecto de Supabase, todo en plan gratuito y **sin IA de pago**:

```mermaid
flowchart LR
  T["Navegador"] --> P["Vercel · Gestión de pedidos<br/>modo demo, datos en memoria"]
  T --> W["Vercel · Trazabilidad (web)"]
  W --> S[("Supabase · Postgres + Auth<br/>obrador «Obrador Demo» ficticio")]
  W --> F["Edge Functions de extracción<br/>(IA desactivada en la demo)"]
  G["GitHub Actions"] -- "reseteo nocturno + ping" --> S
```

- **Pedidos**: `VITE_DEMO=true` salta el login y usa datos de ejemplo en memoria; no hay Notion ni backend detrás.
  Configuración de referencia de la versión completa (rutas, crons, cabeceras) en `apps/gestion-pedidos/deploy/vercel.example.json`.
- **Trazabilidad**: web real contra un Supabase propio, sembrado con datos ficticios (`apps/trazabilidad/supabase/seed-demo.sql`);
  las funciones de extracción responden «la extracción con IA está desactivada en la demo». Configuración de ejemplo en `apps/trazabilidad/apps/web/deploy/vercel.example.json`.
- **Reseteo**: una acción de GitHub recarga el obrador demo cada noche; otra hace un ping semanal para que Supabase no pause el proyecto (ambas apagadas hasta que se definan sus secretos).
- **URL de la demo**: [Pedidos](https://tfm-vynia-pedidos.vercel.app) · [Trazabilidad](https://tfm-vynia-traza.vercel.app).
- **Acceso a la demo de Trazabilidad**: usuario `demo@obrador-demo.example` · contraseña: `receta-lote-sal-3497`.
  Los datos son ficticios y se reinician cada noche.

Procedimiento completo, ajustes de cada proyecto de Vercel y secretos: [`docs/despliegue-demo.md`](docs/despliegue-demo.md).

## Integración continua

Dos workflows de GitHub Actions en `.github/workflows/`, cada uno con filtro de rutas para ejecutarse solo cuando cambia su aplicación:

- `ci-gestion-pedidos.yml`: pruebas (Vitest), build (Vite) y `npm audit`.
- `ci-trazabilidad.yml`: validación de fixtures y de ficheros generados, `vercel.json`, tipos y pruebas de las Edge Functions (Deno), build y pruebas de la web, y tipos y pruebas de `packages/sync`.

Ningún job usa secretos. Se han quitado de la copia pública los pasos que los necesitaban: despliegues a Vercel, subida de *source maps* a Sentry y cualquier acceso a Supabase remoto. Tampoco se ejecutan en CI los tests SQL de RLS (`supabase db reset`), porque requieren los datos del obrador real; se ejecutan en local con la Supabase CLI.

## Diapositivas

Presentación del proyecto (14 diapositivas): [PDF](docs/presentacion/presentacion.pdf) · [HTML](docs/presentacion/presentacion.html) · [fuente Marp](docs/presentacion/presentacion.md).

## Licencia y datos

Código de un negocio real, con los datos de clientes, proveedores y credenciales sustituidos por ficticios.
Los nombres de marca (Vynia) se mantienen. Los ids de bases de datos y los correos que aparecen son de ejemplo.
