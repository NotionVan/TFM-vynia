-- ============================================================
-- 001 (1/5) — Extensiones, tipos y funciones auxiliares
-- Fuente normativa: docs/esquema-001.md §9 (T04, APROBADO 2026-07-07)
--                   + directives/resolucion-trazabilidad.md (T03)
-- ============================================================

-- El doc define las funciones auxiliares antes que las tablas que referencian
-- (fn_perfil_actual → perfiles): se desactiva la validación de cuerpos para
-- respetar ese orden. Ajuste de empaquetado, no de comportamiento.
set check_function_bodies = off;

-- ---------- Extensiones ----------
create extension if not exists pgcrypto  with schema extensions;
create extension if not exists unaccent  with schema extensions;
create extension if not exists pg_trgm   with schema extensions;

-- ---------- Tipos ----------
create type public.canal_captura as enum ('bot','web','sistema');
create type public.rol_perfil    as enum ('admin','operadora');

-- Los 14 alérgenos de declaración obligatoria (Anexo II, Regl. UE 1169/2011):
--  gluten (cereales con gluten) · crustaceos · huevos · pescado · cacahuetes ·
--  soja · leche (incl. lactosa) · frutos_de_cascara · apio · mostaza ·
--  sesamo (granos de sésamo) · sulfitos (SO2 y sulfitos >10 mg/kg) ·
--  altramuces · moluscos
create type public.alergeno_ue as enum (
  'gluten','crustaceos','huevos','pescado','cacahuetes','soja','leche',
  'frutos_de_cascara','apio','mostaza','sesamo','sulfitos','altramuces','moluscos');
comment on type public.alergeno_ue is
  'Catálogo cerrado: 14 alérgenos del Anexo II del Regl. (UE) 1169/2011. Ampliarlo = cambio legal, no de producto.';

create type public.estado_lote              as enum ('cerrado','abierto','agotado');
create type public.estado_recepcion         as enum ('borrador','confirmada','descartada');
create type public.tipo_documento_recepcion as enum ('albaran','ticket_mercadona');
create type public.estado_temperatura       as enum ('registrada','pendiente','no_aplica');
create type public.tipo_entidad_alias       as enum ('ingrediente','proveedor','producto');
create type public.tipo_receta              as enum ('final','intermedia');
create type public.estado_receta_pdf        as enum ('subido','extraido','error');
create type public.estado_cierre            as enum ('borrador','confirmado','descartado');
create type public.estado_sync_run          as enum ('ok','parcial','error');

-- ---------- Funciones auxiliares ----------
-- Tenant de la petición: GUC (Edge Functions autenticadas por api_key) o perfil del JWT.
create or replace function public.current_tenant_id()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare t uuid;
begin
  t := nullif(current_setting('app.tenant_id', true), '')::uuid;
  if t is not null then return t; end if;
  select tenant_id into t from public.perfiles where user_id = auth.uid();
  return t;
end $$;

create or replace function public.fn_perfil_actual()
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif(current_setting('app.perfil_id', true), '')::uuid,
    (select p.id from public.perfiles p where p.user_id = auth.uid()))
$$;

-- Normalización para matching/alias (wrapper IMMUTABLE consciente: diccionario unaccent fijo).
create or replace function public.fn_normalizar(t text)
returns text language sql immutable as $$
  select lower(extensions.unaccent(coalesce(t,'')))
$$;

-- Slug para lote interno: MAYÚSCULAS, sin acentos, [A-Z0-9] y guiones.
create or replace function public.fn_slug(nombre text)
returns text language sql immutable as $$
  select trim(both '-' from
         upper(regexp_replace(extensions.unaccent(coalesce(nombre,'')), '[^a-zA-Z0-9]+', '-', 'g')))
$$;

-- ¿Estamos dentro de una RPC canónica autorizada? (las RPCs hacen set_config('app.rpc', ..., true))
create or replace function public.fn_rpc_activa(permitidas text[])
returns boolean language sql stable as $$
  select coalesce(nullif(current_setting('app.rpc', true), ''), '') = any (permitidas)
$$;
