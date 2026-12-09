# TFM — Plataforma de gestión y trazabilidad para un obrador artesano (Vynia)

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
- **Calidad**: Vitest + Testing Library (≈1.660 pruebas en pedidos), `node:test` (102 en la web de trazabilidad), tests SQL de RLS e inmutabilidad, CI en GitHub Actions, Sentry.

## Instalación y ejecución

Cada aplicación se instala y ejecuta por separado; las instrucciones y las variables de entorno están en su README:

- [Gestión de pedidos](apps/gestion-pedidos/README.md): `npm install`, `.env.example` → `.env.local`, `npm run dev`, `npm test`.
- [Trazabilidad](apps/trazabilidad/README.md): `supabase start`, `supabase db reset`, `apps/web` → `npm run dev`.

No hay secretos en el repositorio: los ficheros `.env.example` solo contienen los nombres de las variables.

## Estructura del proyecto

```
apps/
  gestion-pedidos/   React + funciones serverless + bot de Telegram
  trazabilidad/      Supabase (migraciones, RLS, Edge Functions) + web de gestión
```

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
- **URL de la demo**: _pendiente de publicar_ — Pedidos: `—` · Trazabilidad: `—`. No se indica ninguna dirección hasta entonces.
- **Acceso a la demo de Trazabilidad**: usuario `demo@obrador-demo.example` · contraseña: _pendiente de publicar_.

Procedimiento completo, ajustes de cada proyecto de Vercel y secretos: [`docs/despliegue-demo.md`](docs/despliegue-demo.md).

## Diapositivas

Pendiente.

## Licencia y datos

Código de un negocio real, con los datos de clientes, proveedores y credenciales sustituidos por ficticios.
Los nombres de marca (Vynia) se mantienen. Los ids de bases de datos y los correos que aparecen son de ejemplo.
