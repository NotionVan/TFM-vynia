# Despliegue de la demo pública

Cómo se publica una demo que el tribunal pueda abrir sin instalar nada, **sin gastar un euro** y **sin tocar
producción** (este repositorio es una copia limpia: no contiene credenciales ni datos reales).

## Qué se despliega

```mermaid
flowchart LR
  T["Tribunal<br/>(navegador)"]
  subgraph Vercel["Vercel (plan gratuito)"]
    P["tfm-vynia-pedidos<br/>apps/gestion-pedidos<br/><i>VITE_DEMO=true</i>"]
    W["tfm-vynia-traza<br/>apps/trazabilidad/apps/web"]
  end
  subgraph Supa["Supabase (plan gratuito, proyecto NUEVO)"]
    DB[("Postgres + RLS<br/>obrador «Obrador Demo»")]
    AU["Auth<br/>usuario demo"]
    F["3 Edge Functions<br/>extraer-* (IA desactivada)"]
  end
  GH["GitHub Actions<br/>reseteo nocturno + ping semanal"]
  T --> P
  T --> W
  W --> AU
  W --> DB
  W --> F
  GH -- "seed-demo.sql" --> DB
```

| Pieza | Enfoque | Qué ve el tribunal |
|---|---|---|
| **Gestión de pedidos** | Modo demo: sin login, datos de ejemplo **en memoria** (`VITE_DEMO=true`) | Lista de pedidos, pipeline de estados, nuevo pedido, producción y ayuda. Los cambios viven solo en la pestaña: se pierden al recargar. |
| **Trazabilidad** | **Real**: web + Supabase propio sembrado con datos ficticios | Entra con el usuario demo y navega un obrador completo: recepciones y lotes, recetas, cierres de día, informe fijado, APPCC y dos borradores de extracción por revisar. Lo que escriba se guarda de verdad… hasta el reseteo de la noche. |
| **IA** | **Desactivada** (sin clave de Anthropic) | Subir una foto o un PDF responde «En la demo la extracción con IA está desactivada». Los borradores ya vienen cargados, así que el flujo de revisión y confirmación se puede enseñar entero. |

**No forman parte de la demo** (necesitan cuentas y secretos de un negocio real): el backend de Notion y las funciones
serverless de pedidos, el bot de Telegram, SumUp, los avisos de corrección (`avisar-correccion`, que escribe a un panel
externo) y la sincronización de pedidos (`sync-pedidos`, que lee Notion). Las funciones `informe-dia` y `alta-rapida`
funcionan sin IA, pero solo las usa el bot, así que tampoco se despliegan.

Coste: 0 €. Dos proyectos de Vercel y uno de Supabase en plan gratuito, sin dominio propio, sin API de pago.

---

## Paso a paso

Todo se hace desde la raíz del repositorio, salvo donde se indique. Se necesita: cuenta de Vercel, cuenta de
Supabase (organización con hueco para un proyecto gratuito más), [Supabase CLI](https://supabase.com/docs/guides/local-development),
`psql` y Node 22.

### 1. Proyecto de Supabase (demo)

1. Crear un proyecto **nuevo** en plan gratuito (p. ej. `tfm-vynia-demo`). Guardar la contraseña de la base de datos.
   **No reutilizar el proyecto de ningún obrador real**: el seed se niega a ejecutarse si encuentra un obrador que no
   sea `demo`, pero la barrera correcta es no apuntarlo allí.
2. Aplicar las migraciones (51) sobre el proyecto vacío:

   ```bash
   cd apps/trazabilidad
   supabase login
   supabase link --project-ref <ref-del-proyecto-demo>
   supabase db push                      # en un proyecto nuevo aplica todo el histórico
   ```

   Alternativa sin CLI: `psql "$DEMO_DB_URL" -v ON_ERROR_STOP=1 -f` sobre cada fichero de `supabase/migrations/` en orden.
   (La migración `20260924100000` solo altera la política del histórico de otro sistema *si existe*: en un proyecto
   nuevo no existe y se salta. Sin ese ajuste las migraciones se paraban ahí.)
3. En el panel → **Authentication → Providers → Email**: desactivar *Allow new users to sign up* (nadie debe poder
   registrarse; el único usuario lo crea el paso 4). En **Authentication → URL Configuration** dejar:
   `Site URL` = `https://tfm-vynia-traza.vercel.app`, y en *Redirect URLs* las dos webs de producción, con y sin `/**`:
   `https://tfm-vynia-traza.vercel.app`, `https://tfm-vynia-traza.vercel.app/**`, `https://tfm-vynia-pedidos.vercel.app`
   y `https://tfm-vynia-pedidos.vercel.app/**` (Pedidos no usa el login, pero se deja por si acaso). Lo mismo se puede
   hacer con la CLI: `supabase config push` con un `config.toml` que solo declare `[auth] site_url = ...` y
   `additional_redirect_urls = [...]` (más `[auth.email] enabled = true`, para no apagar el proveedor de correo al
   desactivar el registro).
4. Crear el usuario demo (la contraseña la eliges tú y la publicas en el README; no vive en el repositorio):

   ```bash
   SUPABASE_URL=https://<ref>.supabase.co \
   SUPABASE_SERVICE_ROLE_KEY=<service_role del proyecto DEMO> \
   DEMO_PASSWORD=<mínimo 12 caracteres> \
   scripts/demo/crear-usuario-demo.sh          # correo: demo@obrador-demo.example
   ```
5. Cargar el obrador de ejemplo. La cadena de conexión es la del **pooler en modo sesión** (puerto 5432; Panel →
   *Connect*): la conexión directa es solo IPv6 y las runners de GitHub no la alcanzan.

   ```bash
   export DEMO_DB_URL='postgresql://postgres.<ref>:<contraseña>@aws-0-<región>.pooler.supabase.com:5432/postgres'
   psql "$DEMO_DB_URL" -v ON_ERROR_STOP=1 -f supabase/seed-demo.sql
   ```

   Es idempotente: se puede repetir cuando se quiera para volver al estado inicial. Enlaza el perfil administrador con el
   usuario del paso 4 (si el usuario se crea después, repetir el seed).
6. Desplegar las funciones de extracción en modo demo (sin IA) y fijar su variable:

   ```bash
   supabase secrets set DEMO_MODE=true
   supabase functions deploy extraer-documento extraer-receta extraer-ficha
   ```

   `verify_jwt` ya viene declarado por función en `supabase/config.toml`. **No** definir `ANTHROPIC_API_KEY`: sin ella (o
   con `DEMO_MODE=true`) las tres responden con el aviso de demo antes de crear nada.
7. Anotar `Project URL` y la clave **publishable/anon** (Panel → *Settings → API*): son las del paso 3 de Vercel.

### 2. Proyectos de Vercel

Crear dos proyectos importando el mismo repositorio de GitHub. Plan *Hobby*; sin dominios propios.

**A. Gestión de pedidos** — nombre sugerido `tfm-vynia-pedidos`

| Ajuste | Valor |
|---|---|
| Root Directory | `apps/gestion-pedidos` |
| Framework Preset | Vite |
| Node.js Version | 22.x |
| Install Command | `npm ci` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Variable (Production y Preview) | `VITE_DEMO` = `true` |

No lleva ninguna otra variable. El directorio `api/` se despliega como funciones, pero sin secretos todas responden con
error y la interfaz en modo demo no las llama nunca (hay un test que lo comprueba).

**Plan Hobby y `api/`:** `apps/gestion-pedidos/api` contiene 33 funciones y Hobby admite como máximo 12 funciones
serverless por despliegue (`No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan`).
Hay que excluirlo con el `.vercelignore` de la raíz del repositorio, que contiene `apps/gestion-pedidos/api` y se aplica
tanto al desplegar con la CLI (`vercel deploy --prod`) como desde Git. En la demo solo se necesita el frontend.

**B. Trazabilidad (web)** — nombre sugerido `tfm-vynia-traza`

| Ajuste | Valor |
|---|---|
| Root Directory | `apps/trazabilidad/apps/web` |
| Framework Preset | Vite |
| Node.js Version | 22.x |
| Install Command | `npm ci` |
| Build Command | `npm run build` (ejecuta `tsc` y `vite build`) |
| Output Directory | `dist` |
| `VITE_SUPABASE_URL` | URL del proyecto de Supabase **demo** |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | clave publishable/anon del proyecto demo |

Sin esas dos variables la web no arranca (a propósito: no hay respaldo a ninguna base real). Hay un `vercel.json` en
la raíz del proyecto con el rewrite SPA y las cabeceras de caché.

### 3. Reseteo nocturno y anti-pausa (GitHub Actions)

Los dos workflows están en `.github/workflows/` y **están apagados mientras no existan sus secretos** (terminan en verde
sin hacer nada). Se encienden creando los secretos en *Settings → Secrets and variables → Actions*:

| Secreto | Para qué | Valor |
|---|---|---|
| `DEMO_DB_URL` | `demo-reset.yml` (03:15 UTC): recarga `seed-demo.sql` | La cadena del pooler en modo sesión del paso 1.5 |
| `DEMO_SUPABASE_URL` | `demo-ping.yml` (lunes 07:30 UTC): evita la pausa por inactividad | `https://<ref>.supabase.co` |
| `DEMO_SUPABASE_ANON_KEY` | `demo-ping.yml` | clave publishable/anon del proyecto demo |
| `DEMO_WEB_URLS` | *(opcional)* `demo-ping.yml`: comprueba que las webs responden | URLs de las dos webs, separadas por espacio |

Una ejecución manual (pestaña *Actions → Run workflow*) sirve para probarlos. Los workflows programados solo corren desde
la rama por defecto.

### 4. Comprobación final

```bash
# Pedidos: abre, sin login, y no llama a /api
curl -sI https://<pedidos>.vercel.app | head -1                       # HTTP/2 200
# Trazabilidad: la web carga y la función de IA responde con el aviso (no con un 500)
curl -s -X POST https://<ref>.supabase.co/functions/v1/extraer-receta \
  -H 'content-type: application/json' -d '{"pdf_base64":"x"}'        # {"ok":false,"demo":true,"error":"En la demo la extracción con IA…"}
```

En el navegador: entrar en Trazabilidad con el usuario demo, comprobar Dashboard, Recepciones (2 borradores por
revisar), Cierres (1 borrador de hoja y 2 confirmados), Informes (el del día −4 fijado) y que subir una foto muestra el
aviso de demo. Comprobar también que ningún texto de la web, de las funciones ni del seed nombra el negocio real.

---

## Qué trae el seed (`apps/trazabilidad/supabase/seed-demo.sql`)

Obrador «Obrador Demo» (`slug = demo`), todo ficticio y con fechas **relativas a hoy**:

- 6 proveedores, 12 ingredientes (con alérgenos y refrigerados), 8 productos y alias de los textos de los albaranes.
- Recetario con una elaboración intermedia (mezcla de panadería) y cinco recetas finales validadas; los productos
  Magdalenas, Pan de molde y Cookies quedan **sin receta a propósito** para enseñar el hueco «sin receta» del informe.
- 5 recepciones confirmadas con sus lotes (uno con temperatura registrada), 12 lotes abiertos, 2 elaboraciones.
- 2 cierres de día confirmados (9 producciones) y el **informe del día −4 fijado** (snapshot con hash).
- 12 registros APPCC y 6 pedidos de contraste.
- **Borradores de extracción precargados** desde `fixtures/demo/`: 2 albaranes (uno con ingredientes que no están en el
  catálogo, para ver la cola de líneas por resolver) y la hoja de jornada de ayer.

Las fotos de esos borradores no existen en Storage (el visor de imagen de un borrador mostrará un hueco): lo que se
enseña es la extracción ya leída y su revisión. Los documentos con los que se generaron están en
`apps/trazabilidad/fixtures/demo/`.

## Verificación local del seed

`apps/trazabilidad/scripts/demo/verificar-seed-local.sh` aplica las 51 migraciones y el seed sobre una base desechable,
comprueba recuentos, el acceso del usuario demo bajo RLS, la idempotencia y que el seed se niega si hay otro obrador:

```bash
# con la CLI de Supabase (supabase start):
SIN_SHIM=1 ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres apps/trazabilidad/scripts/demo/verificar-seed-local.sh
# con un PostgreSQL 15+ pelado (crea un esquema mínimo de auth/storage):
ADMIN_URL=postgresql://postgres@localhost:5432/postgres apps/trazabilidad/scripts/demo/verificar-seed-local.sh
```

## Riesgos y límites conocidos

- **Pausa de Supabase**: un proyecto gratuito sin actividad una semana se pausa. El ping semanal y el reseteo nocturno
  lo evitan, pero solo si los secretos existen; si la demo se pausa, se restaura desde el panel.
- **Datos escritos por el público**: el reseteo borra todo cada noche. Durante el día cualquiera con la contraseña
  publicada puede crear o corregir registros del obrador demo (no hay datos reales que proteger). Tras la defensa
  conviene desactivar el reseteo o cambiar la contraseña.
- **El reseteo usa `session_replication_role = replica`** para saltarse los triggers de inmutabilidad al vaciar: está
  probado en PostgreSQL 16 local, **no** contra un proyecto de Supabase real (en Supabase el rol `postgres` puede
  cambiarlo, pero conviene comprobarlo en la primera ejecución manual del workflow).
- **Sentry**: las DSN del código son de ejemplo; en la demo no se reporta nada útil.
- **Sin dominio propio**: las URLs son `*.vercel.app` y `*.supabase.co`.
