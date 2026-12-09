# Gestión de pedidos (Vynia)

Aplicación web para gestionar los **encargos de un obrador artesano sin gluten**: crear pedidos, seguir su estado
(de «Sin empezar» a «Recogido»), calcular la producción diaria y que el cliente consulte su pedido por teléfono.
Notion hace de base de datos; el negocio lo usa a diario desde el móvil.

## Funcionalidades

- **Pedidos**: lista por fecha y estado, pipeline de un toque, ficha de cliente, edición de productos, notas y fecha, cambios de estado en bloque, aviso por WhatsApp (enlace `wa.me` prellenado).
- **Nuevo pedido**: formulario en dos pasos, sugerencias de fecha según la producción de los próximos días, **«Pegar pedido»** (texto, captura o dictado por voz → parseo con visión de Claude).
- **Producción**: productos agregados por día, plan de producción y excedente disponible para vender.
- **Seguimiento público** (`/seguimiento`): el cliente consulta su pedido por teléfono (con límite de peticiones).
- **Bot de Telegram**: consultas por texto o voz, creación de pedidos con botones de confirmación, caja del mostrador (SumUp), resumen matinal, avisos de cierre, enlaces a la trazabilidad.
- **Fiabilidad**: copia nocturna de las bases de datos, reconciliación de registros huérfanos, errores a Sentry, alertas por Telegram.

## Stack

React 19 + Vite 6 (frontend) · funciones serverless de Vercel (`api/`) · Notion API como base de datos ·
Supabase Auth (magic link) · Claude (Anthropic) para visión y lenguaje · Groq Whisper (voz) · Telegram Bot API ·
Vitest + Testing Library (pruebas) · Sentry (errores).

## Instalación y ejecución

Requisitos: Node 22.

```bash
npm install
cp .env.example .env.local   # rellena los valores (ver comentarios en el fichero)
npm run dev                  # solo frontend (modo demo sin API)
# con las funciones serverless: usa `vercel dev` con las variables de entorno definidas
```

Los ids de las bases de datos de Notion que aparecen en `api/_notion.js` son valores de ejemplo: hay que sustituirlos
por los de tu propio workspace (las propiedades esperadas están descritas en los comentarios de ese fichero).

## Pruebas y CI

```bash
npm test          # 1.664 pruebas de unidad e integración (Vitest, con Notion y Telegram simulados)
npm run build
```

`.github/workflows/ci.yml` ejecuta pruebas, build y `npm audit` en cada push y pull request.
La configuración de despliegue de referencia está en `deploy/vercel.example.json` (rutas, crons, cabeceras de seguridad).

## Estructura

```
api/            funciones serverless: pedidos, clientes, registros, producción, tracking, bot de Telegram y crons
api/cron/       tareas programadas (copia nocturna, resumen matinal, reconciliación…)
src/            frontend React (componentes, hooks, contextos, utilidades puras)
public/         seguimiento público (HTML sin framework), logos y fuentes
supabase/       migración del canal de preguntas del bot
__tests__/      pruebas
deploy/         configuración de despliegue de ejemplo
```
