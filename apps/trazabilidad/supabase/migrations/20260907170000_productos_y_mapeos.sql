-- ============================================================
-- 020 — ALTA DE PRODUCTO + MAPEO PRODUCTO→RECETA (cierra T44)
--
-- Reporte de Elena (7-sep, vía /fallo): «en traza he creado el producto
-- bollitos de miel y semillas pero no aparece para poder fijar los informes
-- del día». Lo que había creado era la RECETA: el producto no se podía crear
-- desde ningún sitio (la web nunca inserta en `productos`, y `alta_rapida`
-- rechaza el tipo con `tipo_no_soportado`).
--
-- Debajo había un hueco mayor: `producto_mapeos` estaba VACÍA desde el día
-- uno y no existía ninguna RPC que escribiera en ella. Como
-- `crear_produccion_manual` y `cerrar_dia_produccion` resuelven la receta
-- leyendo esa tabla:
--
--     select pm.receta_id into receta from public.producto_mapeos pm
--      where pm.tenant_id = t and pm.producto_id = producto.id and pm.activo;
--
-- ...toda producción nacía con `receta_id` NULL y el informe del día devolvía
-- cada rama como `sin_receta`. Resultado: 20 producciones sin receta y CERO
-- informes fijados en la historia del proyecto — el papel del inspector nunca
-- pudo salir limpio, que es el criterio de salida de F1.
--
-- Encaje con las decisiones ya tomadas (no se relaja ninguna):
--   · D11 — el slug queda congelado y es la base del lote interno
--     `{SLUG}-{YYYYMMDD}`. Por eso el alta vive en la WEB (nombre curado por
--     una persona) y NO en el alta rápida del bot, que recibe texto crudo.
--   · D17 — `productos` es catálogo editable con audit (salvo el slug).
--   · T03 §4.6 — `producto_mapeos` solo se activa/desactiva. Aquí no se hace
--     DELETE ni se edita el par producto↔receta: se desactiva y se crea (o se
--     reactiva) otro. El trigger `fn_mapeos_endurecidos` lo sigue vigilando.
--   · El motor NO lee esta tabla: cada producción congela su `receta_id` al
--     confirmarse el cierre. Por tanto **esto solo afecta a cierres futuros**;
--     las producciones ya registradas conservan su hueco (decisión de Javi,
--     7-sep: no se corrige el histórico).
-- ============================================================

-- ------------------------------------------------------------
-- crear_producto — alta de producto en el catálogo (superficie WEB)
-- ------------------------------------------------------------
create or replace function public.crear_producto(
  p_nombre text,
  p_canal  public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  v_nombre text := trim(coalesce(p_nombre, ''));
  v_slug   text;
  pid      uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if v_nombre = '' then
    raise exception 'nombre_vacio: el producto necesita un nombre';
  end if;

  if exists (select 1 from public.productos
              where tenant_id = t and lower(nombre) = lower(v_nombre)) then
    raise exception 'producto_duplicado: ya existe un producto con ese nombre';
  end if;

  -- El slug es la base del lote interno y queda congelado (D11): dos nombres
  -- distintos que colapsan al mismo slug harían indistinguibles sus lotes.
  v_slug := public.fn_slug(v_nombre);
  if exists (select 1 from public.productos where tenant_id = t and slug = v_slug) then
    raise exception 'slug_duplicado: ya hay un producto cuyo código interno sería "%" — usa un nombre que se distinga más', v_slug;
  end if;

  perform set_config('app.rpc', 'crear_producto', true);
  insert into public.productos (tenant_id, nombre, slug)
  values (t, v_nombre, v_slug)
  returning id into pid;

  return jsonb_build_object('producto_id', pid, 'nombre', v_nombre, 'slug', v_slug);
end $$;

revoke all on function public.crear_producto(text, public.canal_captura)
  from public, anon;
grant execute on function public.crear_producto(text, public.canal_captura)
  to authenticated, service_role;

comment on function public.crear_producto(text, public.canal_captura) is
  'Alta de producto en el catálogo (web). El slug se deriva del nombre y queda congelado (D11).';

-- ------------------------------------------------------------
-- asignar_receta_a_producto — el mapeo que faltaba (T44)
--
-- Idempotente: reasignar la misma receta no cambia nada. Cambiar de receta
-- desactiva el mapeo vigente y activa el nuevo, sin DELETE ni edición del par.
-- ------------------------------------------------------------
create or replace function public.asignar_receta_a_producto(
  p_producto_id uuid,
  p_receta_id   uuid,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil     uuid;
  t          uuid;
  v_prod     record;
  v_receta   record;
  v_activo   record;
  v_previo   uuid;
  mid        uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select id, nombre into v_prod from public.productos
   where id = p_producto_id and tenant_id = t and activo;
  if v_prod.id is null then
    raise exception 'producto_no_encontrado: ese producto no existe o está dado de baja';
  end if;

  select id, nombre, tipo, activa, validada_en, corregida_por into v_receta
    from public.recetas where id = p_receta_id and tenant_id = t;
  if v_receta.id is null then
    raise exception 'receta_no_encontrada: esa receta no existe';
  end if;
  -- Una producción final expande una receta final; las intermedias cuelgan de
  -- ella por el BOM, no del producto.
  if v_receta.tipo <> 'final' then
    raise exception 'receta_no_final: "%" es una elaboración intermedia; el producto necesita una receta final', v_receta.nombre;
  end if;
  if v_receta.validada_en is null then
    raise exception 'receta_sin_validar: valida primero la receta "%" para poder asignarla', v_receta.nombre;
  end if;
  if not v_receta.activa or v_receta.corregida_por is not null then
    raise exception 'receta_no_vigente: la receta "%" ya no está vigente; asigna la versión buena', v_receta.nombre;
  end if;

  select id, receta_id into v_activo from public.producto_mapeos
   where tenant_id = t and producto_id = p_producto_id and activo;

  if v_activo.id is not null and v_activo.receta_id = p_receta_id then
    return jsonb_build_object('mapeo_id', v_activo.id, 'producto_id', p_producto_id,
      'receta_id', p_receta_id, 'sin_cambios', true);
  end if;

  perform set_config('app.rpc', 'asignar_receta_a_producto', true);

  -- Desactivar ANTES de activar: el índice único parcial
  -- (tenant, producto) where activo se comprueba fila a fila.
  if v_activo.id is not null then
    v_previo := v_activo.receta_id;
    update public.producto_mapeos
       set activo = false, desactivado_en = now()
     where id = v_activo.id;
  end if;

  -- Si el par ya existió y se desactivó, se reactiva esa misma fila: la tabla
  -- solo admite activar/desactivar, y así la auditoría cuenta la historia
  -- completa en vez de acumular filas equivalentes.
  select id into mid from public.producto_mapeos
   where tenant_id = t and producto_id = p_producto_id and receta_id = p_receta_id
   order by creado_en desc limit 1;

  if mid is not null then
    update public.producto_mapeos
       set activo = true, desactivado_en = null
     where id = mid;
  else
    insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
    values (t, p_producto_id, p_receta_id)
    returning id into mid;
  end if;

  return jsonb_build_object('mapeo_id', mid, 'producto_id', p_producto_id,
    'receta_id', p_receta_id, 'receta_anterior', v_previo,
    -- Aviso explícito: el cambio no reescribe nada de lo ya cerrado.
    'afecta', 'solo a los cierres a partir de ahora');
end $$;

revoke all on function public.asignar_receta_a_producto(uuid, uuid, public.canal_captura)
  from public, anon;
grant execute on function public.asignar_receta_a_producto(uuid, uuid, public.canal_captura)
  to authenticated, service_role;

comment on function public.asignar_receta_a_producto(uuid, uuid, public.canal_captura) is
  'Activa el mapeo producto→receta que el cierre del día congela en cada producción (T44). Solo afecta a cierres futuros.';

-- ------------------------------------------------------------
-- quitar_receta_de_producto — devuelve el producto a "sin receta" (T44)
-- ------------------------------------------------------------
create or replace function public.quitar_receta_de_producto(
  p_producto_id uuid,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t      uuid;
  mid    uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select id into mid from public.producto_mapeos
   where tenant_id = t and producto_id = p_producto_id and activo;
  if mid is null then
    return jsonb_build_object('producto_id', p_producto_id, 'sin_cambios', true);
  end if;

  perform set_config('app.rpc', 'quitar_receta_de_producto', true);
  update public.producto_mapeos
     set activo = false, desactivado_en = now()
   where id = mid;

  return jsonb_build_object('mapeo_id', mid, 'producto_id', p_producto_id, 'activo', false);
end $$;

revoke all on function public.quitar_receta_de_producto(uuid, public.canal_captura)
  from public, anon;
grant execute on function public.quitar_receta_de_producto(uuid, public.canal_captura)
  to authenticated, service_role;

comment on function public.quitar_receta_de_producto(uuid, public.canal_captura) is
  'Desactiva el mapeo vigente de un producto; vuelve a salir como pendiente de receta (T44).';

-- ------------------------------------------------------------
-- Backfill — los mapeos que la tabla debería haber tenido desde el principio
--
-- 28 de los 29 productos activos tienen una receta final vigente con el MISMO
-- slug: el mapeo no es ambiguo, simplemente nunca se pudo escribir. Se hace
-- aquí para que los cierres de mañana ya salgan sin huecos, en vez de exigir
-- 28 clics antes de que la app sirva para lo que existe.
--
-- Idempotente (`not exists` sobre el mapeo activo) y conservador: solo empareja
-- por slug EXACTO, nunca por parecido. Lo que no case se asigna a mano en la
-- web, que es justo lo que estas RPCs vienen a permitir.
--
-- `app.canal = 'sistema'` porque no hay persona detrás: el CHECK de `audit_log`
-- (D16) solo admite autor NULL con ese canal.
-- ------------------------------------------------------------
do $$
declare n integer;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.rpc', 'backfill_producto_mapeos_020', true);

  insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
  select distinct on (p.id) p.tenant_id, p.id, r.id
    from public.productos p
    join public.recetas r
      on r.tenant_id = p.tenant_id
     and r.slug = p.slug
     and r.tipo = 'final'
     and r.activa
     and r.validada_en is not null
     and r.corregida_por is null
   where p.activo
     and not exists (select 1 from public.producto_mapeos m
                      where m.producto_id = p.id and m.activo)
   order by p.id, r.validada_en desc;

  get diagnostics n = row_count;
  raise notice 'backfill producto_mapeos: % mapeo(s) creados', n;
end $$;
