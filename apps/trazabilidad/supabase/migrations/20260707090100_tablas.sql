-- ============================================================
-- 001 (2/5) — Tablas e índices (F1)
-- Fuente normativa: docs/esquema-001.md §9 (T04, APROBADO 2026-07-07)
-- ============================================================

-- ---------- Núcleo multi-tenant (T10) ----------
create table public.tenants (
  id        uuid primary key default gen_random_uuid(),
  nombre    text not null,
  slug      text not null unique,
  creado_en timestamptz not null default now()
);

create table public.perfiles (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  user_id   uuid unique references auth.users(id),
  nombre    text not null,
  rol       public.rol_perfil not null default 'operadora',
  activo    boolean not null default true,
  creado_en timestamptz not null default now()
);

create table public.identidades_telegram (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  perfil_id        uuid not null references public.perfiles(id),
  telegram_user_id bigint not null unique,
  activa           boolean not null default true,
  creado_en        timestamptz not null default now()
);

create table public.api_keys (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id),
  cliente     text not null,                      -- 'bot' | 'sync'
  key_hash    text not null unique,               -- nunca la clave en claro
  creado_en   timestamptz not null default now(),
  revocada_en timestamptz
);

-- ---------- Catálogo (clase D) ----------
create table public.proveedores (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  nombre    text not null,
  activo    boolean not null default true,
  creado_en timestamptz not null default now(),
  unique (tenant_id, nombre)
);

create table public.ingredientes (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  nombre         text not null,
  refrigerado    boolean not null default false,
  -- Adenda 2: composición y alérgenos por ingrediente, editables con audit normal (datos F1)
  composicion    text,
  alergenos      public.alergeno_ue[] not null default '{}',
  nota_alergenos text,                 -- matices: trazas, "no apto para..."
  -- Sin columnas F3 (ficha técnica, certificado SG): llegan con la tabla `documentos`
  -- en la 002+, como cambio puramente aditivo (§10) — la 001 no reserva huecos especulativos.
  activo         boolean not null default true,
  creado_en      timestamptz not null default now(),
  unique (tenant_id, nombre)
);

create table public.alias (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  tipo              public.tipo_entidad_alias not null,
  texto_original    text not null,
  texto_normalizado text generated always as (public.fn_normalizar(texto_original)) stored,
  entidad_id        uuid not null,               -- polimórfica por tipo; validada por trigger (fn_alias_valida)
  creado_en         timestamptz not null default now(),
  unique (tenant_id, tipo, texto_normalizado)
);

create table public.productos (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  nombre    text not null,
  slug      text not null,                        -- congelado: base del lote interno
  notion_id text,                                 -- referencia al catálogo Notion (nullable)
  activo    boolean not null default true,
  creado_en timestamptz not null default now(),
  unique (tenant_id, nombre),
  unique (tenant_id, slug)
);

-- ---------- Recetario (RCT) ----------
create table public.receta_pdfs (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  storage_path   text not null,
  estado         public.estado_receta_pdf not null default 'subido',
  extraccion     jsonb,
  error_motivo   text,
  modelo_version text,
  prompt_version text,
  creado_en      timestamptz not null default now()
);

create table public.recetas (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  nombre            text not null,
  slug              text not null,                -- congelado: lote interno de elaboraciones
  tipo              public.tipo_receta not null,  -- congelado (BOM 2 niveles)
  pdf_id            uuid references public.receta_pdfs(id),
  validada_por      uuid references public.perfiles(id),
  validada_en       timestamptz,
  -- T03 §6.5: una receta validada es inmutable; se corrige por VERSIÓN NUEVA enlazada
  corrige_a         uuid references public.recetas(id),
  corregida_por     uuid references public.recetas(id),
  motivo_correccion text,
  activa            boolean not null default true,
  creado_en         timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)
);
-- Unicidades sobre filas vigentes: las versiones de una misma receta comparten nombre y slug
create unique index recetas_nombre_vigente
  on public.recetas (tenant_id, nombre) where corregida_por is null;
create unique index recetas_slug_vigente
  on public.recetas (tenant_id, slug) where corregida_por is null;

create table public.receta_lineas (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  receta_id      uuid not null references public.recetas(id),
  ingrediente_id uuid references public.ingredientes(id),
  subreceta_id   uuid references public.recetas(id),
  cantidad       numeric,
  unidad         text,
  creado_en      timestamptz not null default now(),
  check (num_nonnulls(ingrediente_id, subreceta_id) = 1)   -- ingrediente XOR intermedia
);

create table public.producto_mapeos (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  producto_id    uuid not null references public.productos(id),
  receta_id      uuid not null references public.recetas(id),
  activo         boolean not null default true,
  creado_en      timestamptz not null default now(),
  desactivado_en timestamptz
);
create unique index producto_mapeos_activo_unico
  on public.producto_mapeos (tenant_id, producto_id) where activo;
comment on table public.producto_mapeos is
  'Solo activar/desactivar (T03 §4.6): DELETE y UPDATE de producto_id/receta_id prohibidos por trigger. '
  'El motor no lee esta tabla: cada producción congela su receta_id al confirmarse el cierre.';

-- ---------- Recepción (RCP) ----------
create table public.recepciones (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id),
  tipo_documento        public.tipo_documento_recepcion not null default 'albaran',
  estado                public.estado_recepcion not null default 'borrador',
  proveedor_id          uuid references public.proveedores(id),
  fecha                 date,
  foto_path             text,                     -- flujo albarán: 1 foto, 1 página (P7)
  extraccion_bruta      jsonb,                    -- flujo albarán: extracción de esa foto
  fusion                jsonb,                    -- flujo Mercadona: estado fusion-mercadona.v0 (T06 §10.5);
                                                  -- las fotos y sus extracciones viven en recepcion_fotos
  modelo_version        text,
  prompt_version        text,
  check_etiquetado_sg   boolean,                  -- obligatorio al confirmar
  etiquetado_incidencia text,
  temperatura_estado    public.estado_temperatura not null default 'no_aplica',
  temperatura_rango     text,                     -- rangos exactos: calibración en T63 (abierto §12)
  confirmada_en         timestamptz,
  confirmada_por        uuid references public.perfiles(id),
  canal_confirmacion    public.canal_captura,
  descartada_en         timestamptz,
  motivo_descarte       text,
  creado_en             timestamptz not null default now(),
  check (estado <> 'confirmada' or (
         confirmada_en is not null and confirmada_por is not null and
         proveedor_id  is not null and fecha is not null and
         check_etiquetado_sg is not null))
);

create table public.recepcion_lineas (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id),
  recepcion_id         uuid not null references public.recepciones(id),
  descripcion_original text not null,             -- texto tal cual del documento
  ingrediente_id       uuid references public.ingredientes(id),  -- NOT NULL al confirmar (trigger)
  n_lote               text,
  caducidad            date,
  cantidad             numeric,
  unidad               text,
  foto_etiqueta_path   text,                      -- solo flujo Mercadona (multi-foto)
  confianza            jsonb,                     -- por campo, del extractor
  extraido             jsonb,                     -- snapshot extraído (columnas = confirmado)
  corrige_a            uuid references public.recepcion_lineas(id),
  corregida_por        uuid references public.recepcion_lineas(id),
  motivo_correccion    text,
  creado_en            timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)  -- corrección sin motivo: imposible en BD
);

-- Fotos del borrador multi-foto Mercadona (T06 §10): una extracción independiente por foto,
-- incluidas etiquetas aún huérfanas o ambiguas (que no corresponden a ninguna línea todavía).
create table public.recepcion_fotos (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  recepcion_id   uuid not null references public.recepciones(id),
  tipo           text not null check (tipo in ('ticket','etiqueta')),
  storage_path   text not null,
  extraccion     jsonb,                           -- etiqueta-mercadona.v0 | ticket-mercadona.v0
  modelo_version text,
  prompt_version text,
  creado_en      timestamptz not null default now()
);

-- ---------- Lotes de proveedor (LOT) — clase C ----------
create table public.lotes (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id),
  ingrediente_id     uuid not null references public.ingredientes(id),
  recepcion_linea_id uuid not null references public.recepcion_lineas(id),
  n_lote             text not null,
  caducidad          date not null,
  estado             public.estado_lote not null default 'cerrado',  -- UI/dashboard; el motor NO lo lee (T03)
  fecha_apertura     date,
  fecha_agotamiento  date,
  corrige_a          uuid references public.lotes(id),
  corregido_por      uuid references public.lotes(id),
  motivo_correccion  text,
  creado_en          timestamptz not null default now(),
  check (
    (estado = 'cerrado' and fecha_apertura is null     and fecha_agotamiento is null) or
    (estado = 'abierto' and fecha_apertura is not null and fecha_agotamiento is null) or
    (estado = 'agotado' and fecha_apertura is not null and fecha_agotamiento is not null)),
  check (fecha_agotamiento is null or fecha_agotamiento >= fecha_apertura),
  check (corrige_a is null or motivo_correccion is not null)
);
-- P1: un solo lote abierto por ingrediente, garantizado en BD
create unique index lotes_un_abierto_por_ingrediente
  on public.lotes (tenant_id, ingrediente_id)
  where estado = 'abierto' and corregido_por is null;
create index lotes_vigencia
  on public.lotes (tenant_id, ingrediente_id, fecha_apertura, fecha_agotamiento);

-- ---------- Elaboraciones intermedias (RCT) ----------
create table public.elaboraciones (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  receta_id         uuid not null references public.recetas(id),   -- tipo 'intermedia' (valida la RPC)
  fecha             date not null,                                  -- día local Europe/Madrid
  lote_interno      text not null,                                  -- {SLUG-RECETA}-{YYYYMMDD}
  confirmada_en     timestamptz not null default now(),
  confirmada_por    uuid not null references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.elaboraciones(id),
  corregida_por     uuid references public.elaboraciones(id),
  motivo_correccion text,
  creado_en         timestamptz not null default now(),
  check (corrige_a is null or motivo_correccion is not null)
);
-- T03 decisión 8: una elaboración por receta intermedia y día (sobre filas vigentes)
create unique index elaboraciones_una_por_receta_y_dia
  on public.elaboraciones (tenant_id, receta_id, fecha)
  where corregida_por is null;

create table public.elaboracion_lotes (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  elaboracion_id uuid not null references public.elaboraciones(id),
  ingrediente_id uuid not null references public.ingredientes(id),
  lote_id        uuid references public.lotes(id),   -- NULL = confirmada sin lote (hueco heredado, T03 §6.3)
  creado_en      timestamptz not null default now(),
  unique (tenant_id, elaboracion_id, ingrediente_id)
);

-- ---------- Cierre de día y producciones (SYNC) ----------
create table public.cierres_dia (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id),
  fecha              date not null,
  estado             public.estado_cierre not null default 'borrador',
  foto_path          text not null,               -- la hoja de fin de jornada
  extraccion_bruta   jsonb,
  modelo_version     text,
  prompt_version     text,
  contraste_pedidos  jsonb,                       -- discrepancias vs pedidos_ref (informativas, nunca bloqueantes)
  lineas_pendientes  jsonb,                       -- líneas no computables (cantidad/producto sin resolver), estampadas
                                                  -- por cerrar_dia_produccion EN la confirmación (§4.3); informe_dia
                                                  -- las lee para el motivo produccion_sin_registrar (T03 §5, motivo 7)
  confirmado_en      timestamptz,
  confirmado_por     uuid references public.perfiles(id),
  canal_confirmacion public.canal_captura,
  motivo_descarte    text,
  creado_en          timestamptz not null default now()
);
create unique index cierres_dia_uno_por_fecha
  on public.cierres_dia (tenant_id, fecha) where estado <> 'descartado';

create table public.producciones (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  producto_id       uuid not null references public.productos(id),
  receta_id         uuid references public.recetas(id),     -- CONGELADA al confirmar el cierre (T03 §4.6);
                                                            -- NULL = sin mapeo activo en ese momento (sin_receta).
                                                            -- El motor lee SOLO esto; jamás producto_mapeos.
  fecha             date not null,                -- día local Europe/Madrid
  lote_interno      text not null,                -- {SLUG-PRODUCTO}-{YYYYMMDD}
  cantidad          integer not null check (cantidad > 0),
  cantidad_pedidos  integer check (cantidad_pedidos >= 0),  -- de la hoja (Adenda 1)
  sobrante          integer check (sobrante >= 0),          -- de la hoja; alimenta F2/F4 sin construirlas
  origen            text not null default 'cierre_dia' check (origen in ('cierre_dia','manual')),
  cierre_id         uuid references public.cierres_dia(id),
  confirmada_en     timestamptz not null default now(),
  confirmada_por    uuid not null references public.perfiles(id),
  canal             public.canal_captura not null,
  corrige_a         uuid references public.producciones(id),
  corregida_por     uuid references public.producciones(id),
  motivo_correccion text,
  creado_en         timestamptz not null default now(),
  check (cantidad_pedidos is null or sobrante is null
         or cantidad = cantidad_pedidos + sobrante),
  check (corrige_a is null or motivo_correccion is not null)
);
-- P2: nunca se repite producto el mismo día (sobre filas vigentes)
create unique index producciones_una_por_producto_y_dia
  on public.producciones (tenant_id, producto_id, fecha)
  where corregida_por is null;
create index producciones_por_fecha on public.producciones (tenant_id, fecha);

create table public.produccion_lotes (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  -- clave natural (T03 decisión 6): registrable a mediodía, antes de que exista la producción
  producto_id      uuid not null references public.productos(id),
  fecha            date not null,
  ingrediente_id   uuid not null references public.ingredientes(id),
  lote_id          uuid not null references public.lotes(id),
  produccion_id    uuid references public.producciones(id),  -- lo enlaza cerrar_dia_produccion
  asignado_en      timestamptz not null default now(),
  asignado_por     uuid not null references public.perfiles(id),
  canal            public.canal_captura not null,
  anulada_en       timestamptz,
  anulada_por      uuid references public.perfiles(id),
  motivo_anulacion text,
  creado_en        timestamptz not null default now(),
  check (anulada_en is null
         or (anulada_por is not null and motivo_anulacion is not null))
);
-- A lo sumo un override activo por (producción futura, ingrediente)
create unique index produccion_lotes_activo_unico
  on public.produccion_lotes (tenant_id, producto_id, fecha, ingrediente_id)
  where anulada_en is null;

-- ---------- Sync de contraste (SYNC) ----------
-- Vocabulario y columnas alineados con T07 §3.1/§7.1 (T04 es la única fuente del DDL):
-- un valor de disparo por origen — cron matutino, botón web, bot T68 (lote intradía), bot T78 (cierre).
-- 'cron_tarde' no existe: el run vespertino se eliminó (T07 §1).
create table public.sync_runs (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id),
  disparo       text not null check (disparo in ('cron','manual_web','bot_intradia','bot_cierre')),
  rango_desde   date,                             -- ventana efectivamente leída (T07 §3.2)
  rango_hasta   date,
  actor         text,                             -- api_key usada / usuario que disparó
  inicio        timestamptz not null default now(),
  fin           timestamptz,
  estado        public.estado_sync_run,
  contadores    jsonb,          -- leidos, insertados, actualizados, sin_cambio, pendientes_mapeo,
                                -- anulados, discrepancias_post_cierre, filas_invalidas (T07 §7.1)
  errores       jsonb,
  discrepancias jsonb           -- incluye discrepancia_post_cierre sobre días fijados (T42)
);

-- Referencia, NO compliance (T07 §3.4): caché de pedidos para contraste informativo y botones T68.
-- Sin máquina de estados, sin flag de protección: anulación = soft-delete simétrico (anulado_en);
-- corrección manual web con audit normal; última escritura gana (T07 §5.1/§5.3).
-- La única protección estructural es la de los días con informe fijado (§8.5).
create table public.pedidos_ref (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  fuente         text not null default 'notion',  -- el puerto es core-agnóstico (T07 §2.1)
  id_externo     text not null,                   -- Notion: page_id de la línea (T08: una página = una línea)
  fecha          date not null,
  producto_crudo text not null,                   -- texto tal cual de la fuente, siempre conservado
  producto_id    uuid references public.productos(id),  -- NULL = pendiente de mapeo
  cantidad       integer not null,
  anulado_en     timestamptz,                     -- NULL = vigente; la reaparición en la fuente lo reactiva
  sync_run_id    uuid references public.sync_runs(id),  -- último run que la tocó
  creado_en      timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (tenant_id, fuente, id_externo)          -- clave natural de upsert idempotente (T07 §3.3)
);
create index pedidos_ref_por_fecha on public.pedidos_ref (tenant_id, fecha);

-- ---------- Informes fijados (TRZ) — clase A ----------
create table public.informes_generados (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id),
  fecha      date not null,
  version    integer not null,                    -- correlativo por (tenant, fecha); lo asigna fijar_informe
  payload    jsonb not null,                      -- el informe COMPLETO (T31), autosuficiente
  hash       text not null,                       -- sha256 del payload canónico
  fijado_en  timestamptz not null default now(),
  fijado_por uuid not null references public.perfiles(id),
  canal      public.canal_captura not null,
  unique (tenant_id, fecha, version)
);

-- ---------- Audit (FUND) — clase A ----------
create table public.audit_log (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null,
  tabla           text not null,
  registro_id     uuid,
  operacion       text not null,                  -- INSERT | UPDATE | DELETE
  datos_antes     jsonb,
  datos_despues   jsonb,
  autor_perfil_id uuid,
  canal           public.canal_captura not null,
  api_key_id      uuid,
  rpc             text,
  motivo          text,
  creado_en       timestamptz not null default now(),
  check (canal = 'sistema' or autor_perfil_id is not null)  -- toda acción humana lleva persona (§7)
);
create index audit_log_por_registro on public.audit_log (tenant_id, tabla, registro_id);
create index audit_log_por_fecha    on public.audit_log (tenant_id, creado_en);
