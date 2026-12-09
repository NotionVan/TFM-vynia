-- ============================================================
-- 001 (3/5) — Triggers (T12): audit, append-only, inmutabilidad
-- Fuente normativa: docs/esquema-001.md §9 (T04, APROBADO 2026-07-07)
-- ============================================================

-- Audit genérico. El canal FALLA CERRADO (§7.7): 'web' solo se asume con JWT presente;
-- sin app.canal y sin JWT, la escritura entera falla — el canal jamás se degrada en silencio.
--
-- CORRECCIÓN MÍNIMA sobre el DDL de §9: el original leía `new.tenant_id` directamente,
-- lo que rompe en tiempo de ejecución sobre `tenants` (la tabla no tiene esa columna:
-- "record new has no field tenant_id") pese a que §9 engancha trg_audit a `tenants`.
-- Se extrae vía to_jsonb(); para `tenants` el tenant del apunte es su propio id.
-- Comportamiento idéntico para el resto de tablas.
create or replace function public.fn_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  canal_txt text;
  fila      jsonb;
begin
  canal_txt := nullif(current_setting('app.canal', true), '');
  if canal_txt is null then
    if auth.uid() is not null then
      canal_txt := 'web';              -- derivación positiva: hay sesión de Supabase Auth
    else
      raise exception 'fn_audit: canal no establecido y sin JWT — llama a autenticar_api() (se falla cerrado, nunca se registra un canal falso)';
    end if;
  end if;
  fila := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  insert into public.audit_log
    (tenant_id, tabla, registro_id, operacion, datos_antes, datos_despues,
     autor_perfil_id, canal, api_key_id, rpc, motivo)
  values (
    coalesce((fila->>'tenant_id')::uuid,
             case when tg_table_name = 'tenants' then (fila->>'id')::uuid end,
             public.current_tenant_id()),
    tg_table_name,
    (fila->>'id')::uuid,
    tg_op,
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end,
    public.fn_perfil_actual(),
    canal_txt::public.canal_captura,
    nullif(current_setting('app.api_key_id', true), '')::uuid,
    nullif(current_setting('app.rpc', true), ''),
    nullif(current_setting('app.motivo', true), ''));
  return coalesce(new, old);
end $$;

-- Append-only absoluto (clase A)
create or replace function public.fn_append_only()
returns trigger language plpgsql as $$
begin
  raise exception '%: tabla de solo inserción (append-only)', tg_table_name;
end $$;

-- INSERT solo bajo RPC canónica (lista en tg_argv[0], separada por comas)
create or replace function public.fn_insert_solo_rpc()
returns trigger language plpgsql as $$
begin
  if not public.fn_rpc_activa(string_to_array(tg_argv[0], ',')) then
    raise exception '%: inserción exclusiva de las RPCs [%]', tg_table_name, tg_argv[0];
  end if;
  return new;
end $$;

-- Clase B genérica: confirmado inmutable salvo columnas de marcado, y solo bajo RPC
create or replace function public.fn_registro_confirmado_inmutable()
returns trigger language plpgsql as $$
declare
  mutables constant text[] := array[
    'corregida_por','motivo_correccion',
    'anulada_en','anulada_por','motivo_anulacion','produccion_id'];
begin
  if tg_op = 'DELETE' then
    raise exception '%: DELETE prohibido (registro de compliance)', tg_table_name;
  end if;
  if not public.fn_rpc_activa(string_to_array(tg_argv[0], ',')) then
    raise exception '%: registro confirmado; correcciones solo vía RPC [%]', tg_table_name, tg_argv[0];
  end if;
  if (to_jsonb(new) - mutables) <> (to_jsonb(old) - mutables) then
    raise exception '%: solo pueden marcarse las columnas de corrección/anulación/enlace', tg_table_name;
  end if;
  return new;
end $$;

-- lotes: clase C por columna
create or replace function public.fn_lotes_inmutabilidad()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'lotes: DELETE prohibido';
  end if;
  if new.tenant_id          is distinct from old.tenant_id
     or new.ingrediente_id     is distinct from old.ingrediente_id
     or new.recepcion_linea_id is distinct from old.recepcion_linea_id
     or new.n_lote             is distinct from old.n_lote
     or new.caducidad          is distinct from old.caducidad
     or new.corrige_a          is distinct from old.corrige_a
     or new.creado_en          is distinct from old.creado_en then
    raise exception 'lotes: columna de identidad inmutable; corrígela vía corregir_recepcion_confirmada()';
  end if;
  if (new.estado is distinct from old.estado
      or new.fecha_apertura    is distinct from old.fecha_apertura
      or new.fecha_agotamiento is distinct from old.fecha_agotamiento)
     and not public.fn_rpc_activa(array['abrir_lote','agotar_lote','corregir_registro','corregir_recepcion_confirmada']) then
    raise exception 'lotes: transición de ciclo de vida exclusiva de las RPCs';
  end if;
  if (new.corregido_por is distinct from old.corregido_por
      or new.motivo_correccion is distinct from old.motivo_correccion)
     and not public.fn_rpc_activa(array['corregir_registro','corregir_recepcion_confirmada']) then
    raise exception 'lotes: el marcado de corrección es exclusivo de las RPCs';
  end if;
  return new;
end $$;

-- recepciones: frontera borrador/confirmado + constraints de confirmación EN BD
create or replace function public.fn_recepciones_inmutabilidad()
returns trigger language plpgsql as $$
declare
  n_incompletas    int;
  hay_refrigerados boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'recepciones: DELETE prohibido; usa descartar_recepcion() con motivo';
  end if;
  if tg_op = 'INSERT' then
    if new.estado <> 'borrador' then
      raise exception 'recepciones: toda recepción nace en borrador';
    end if;
    return new;
  end if;
  if old.estado in ('confirmada','descartada') then
    -- §3.4: exactamente DOS transiciones legales post-confirmación, por lista cerrada de columnas.
    -- (1) Cierre de la temperatura pendiente: 'pendiente' → 'registrada', con valor.
    if public.fn_rpc_activa(array['registrar_temperatura']) then
      if (to_jsonb(new) - array['temperatura_estado','temperatura_rango'])
         <> (to_jsonb(old) - array['temperatura_estado','temperatura_rango'])
         or old.temperatura_estado <> 'pendiente'
         or new.temperatura_estado <> 'registrada'
         or new.temperatura_rango is null then
        raise exception 'recepciones: registrar_temperatura solo cierra pendiente → registrada (con valor)';
      end if;
      return new;
    end if;
    -- (2) Corrección de cabecera con motivo, vía la RPC de T29.
    if public.fn_rpc_activa(array['corregir_recepcion_confirmada']) then
      if (to_jsonb(new) - array['proveedor_id','fecha','check_etiquetado_sg','etiquetado_incidencia'])
         <> (to_jsonb(old) - array['proveedor_id','fecha','check_etiquetado_sg','etiquetado_incidencia']) then
        raise exception 'recepciones: en cabecera confirmada solo son corregibles proveedor, fecha y check SG';
      end if;
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recepciones: corregir cabecera confirmada exige motivo';
      end if;
      return new;
    end if;
    raise exception 'recepciones: inmutable (estado %); correcciones vía corregir_recepcion_confirmada()', old.estado;
  end if;
  if new.estado is distinct from old.estado
     and not public.fn_rpc_activa(array['confirmar_recepcion','descartar_recepcion']) then
    raise exception 'recepciones: la transición de estado es exclusiva de las RPCs';
  end if;
  if new.estado = 'confirmada' then
    if not exists (select 1 from public.recepcion_lineas l where l.recepcion_id = new.id) then
      raise exception 'recepciones: no se confirma sin líneas';
    end if;
    select count(*) into n_incompletas
      from public.recepcion_lineas l
     where l.recepcion_id = new.id and l.corregida_por is null
       and (l.ingrediente_id is null or l.n_lote is null or l.caducidad is null);
    if n_incompletas > 0 then
      raise exception 'recepciones: % línea(s) sin resolver (ingrediente, nº de lote y caducidad obligatorios)', n_incompletas;
    end if;
    select exists (
      select 1 from public.recepcion_lineas l
        join public.ingredientes i on i.id = l.ingrediente_id
       where l.recepcion_id = new.id and i.refrigerado) into hay_refrigerados;
    if hay_refrigerados and new.temperatura_estado not in ('registrada','pendiente') then
      raise exception 'recepciones: hay refrigerados — temperatura registrada o pendiente explícito';
    end if;
    if new.temperatura_estado = 'registrada' and new.temperatura_rango is null then
      raise exception 'recepciones: temperatura registrada sin valor';
    end if;
  end if;
  return new;
end $$;

-- recepcion_lineas: libres en borrador, congeladas después
create or replace function public.fn_recepcion_lineas_inmutabilidad()
returns trigger language plpgsql as $$
declare est public.estado_recepcion;
begin
  select estado into est from public.recepciones
   where id = coalesce(new.recepcion_id, old.recepcion_id);
  if tg_op = 'DELETE' then
    if est <> 'borrador' then
      raise exception 'recepcion_lineas: DELETE solo en borrador';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if est <> 'borrador' then
      if not public.fn_rpc_activa(array['corregir_recepcion_confirmada']) then
        raise exception 'recepcion_lineas: no se añaden líneas a una recepción %', est;
      end if;
      if new.corrige_a is null then
        raise exception 'recepcion_lineas: una línea sobre confirmada debe corregir a otra (corrige_a)';
      end if;
    end if;
    return new;
  end if;
  if est <> 'borrador' then
    if not public.fn_rpc_activa(array['corregir_recepcion_confirmada','corregir_registro']) then
      raise exception 'recepcion_lineas: línea de recepción % inmutable', est;
    end if;
    if (to_jsonb(new) - array['corregida_por','motivo_correccion'])
       <> (to_jsonb(old) - array['corregida_por','motivo_correccion']) then
      raise exception 'recepcion_lineas: solo puede marcarse la corrección';
    end if;
  end if;
  return new;
end $$;

-- recepcion_fotos: libres en borrador, congeladas con su recepción (flujo multi-foto, T06 §10)
create or replace function public.fn_recepcion_fotos_solo_borrador()
returns trigger language plpgsql as $$
declare est public.estado_recepcion;
begin
  select estado into est from public.recepciones
   where id = coalesce(new.recepcion_id, old.recepcion_id);
  if est <> 'borrador' then
    raise exception 'recepcion_fotos: congeladas con su recepción (estado %)', est;
  end if;
  return coalesce(new, old);
end $$;

-- cierres_dia: misma frontera que recepciones
create or replace function public.fn_cierres_inmutabilidad()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'cierres_dia: DELETE prohibido; descarta con motivo';
  end if;
  if tg_op = 'INSERT' then
    if new.estado <> 'borrador' then
      raise exception 'cierres_dia: todo cierre nace en borrador';
    end if;
    return new;
  end if;
  if old.estado in ('confirmado','descartado') then
    raise exception 'cierres_dia: un cierre % es inmutable', old.estado;
  end if;
  if new.estado is distinct from old.estado
     and not public.fn_rpc_activa(array['cerrar_dia_produccion','descartar_cierre']) then
    raise exception 'cierres_dia: la transición de estado es exclusiva de las RPCs';
  end if;
  if new.estado = 'confirmado' and (new.confirmado_en is null or new.confirmado_por is null) then
    raise exception 'cierres_dia: confirmación sin autor';
  end if;
  return new;
end $$;

-- BOM: 2 niveles exactos, impuestos en BD (el motor no implementa recursión — T03 §6.4)
create or replace function public.fn_bom_dos_niveles()
returns trigger language plpgsql as $$
declare tipo_padre public.tipo_receta; tipo_sub public.tipo_receta;
begin
  if new.subreceta_id is not null then
    select tipo into tipo_padre from public.recetas where id = new.receta_id;
    if tipo_padre <> 'final' then
      raise exception 'receta_lineas: solo una receta final puede contener una intermedia (BOM de 2 niveles)';
    end if;
    select tipo into tipo_sub from public.recetas where id = new.subreceta_id;
    if tipo_sub <> 'intermedia' then
      raise exception 'receta_lineas: la subreceta debe ser de tipo intermedia';
    end if;
  end if;
  return new;
end $$;

-- recetas: tipo/slug congelados; VALIDADA = INMUTABLE (T03 §6.5) — corrección por versión nueva.
-- El motor expande el BOM de la cabeza de cadena: editar una validada in-place reescribiría
-- los árboles de todos los días pasados no fijados sin rastro utilizable.
create or replace function public.fn_recetas_endurecidas()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'recetas: DELETE prohibido; desactívala o corrígela por versión nueva';
  end if;
  if new.tipo is distinct from old.tipo then
    raise exception 'recetas: tipo inmutable (el BOM de 2 niveles depende de él)';
  end if;
  if new.slug is distinct from old.slug then
    raise exception 'recetas: slug inmutable (hay lotes internos emitidos con él)';
  end if;
  if old.validada_en is not null then
    -- desactivar/reactivar sigue siendo operación de catálogo, con motivo
    if (to_jsonb(new) - array['activa']) = (to_jsonb(old) - array['activa']) then
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recetas: (des)activar una receta validada exige motivo';
      end if;
      return new;
    end if;
    -- cualquier otro cambio: solo el marcado de corrección, bajo la RPC canónica
    if not public.fn_rpc_activa(array['corregir_receta_validada']) then
      raise exception 'recetas: una receta validada es inmutable; versión nueva vía corregir_receta_validada()';
    end if;
    if (to_jsonb(new) - array['corregida_por','activa'])
       <> (to_jsonb(old) - array['corregida_por','activa']) then
      raise exception 'recetas: sobre una validada solo puede marcarse corregida_por';
    end if;
  end if;
  return new;
end $$;

-- receta_lineas: libres hasta la validación; después CONGELADAS — ni UPDATE, ni DELETE, ni INSERT.
-- Única excepción: la carga de líneas de una VERSIÓN NUEVA creada en esta misma transacción
-- por corregir_receta_validada (now() es constante por transacción).
create or replace function public.fn_receta_lineas_endurecidas()
returns trigger language plpgsql as $$
declare r record;
begin
  select validada_en, corregida_por, creado_en into r from public.recetas
   where id = coalesce(new.receta_id, old.receta_id);
  if r.validada_en is null then
    return coalesce(new, old);                    -- borrador de receta: edición libre con audit
  end if;
  if tg_op = 'INSERT'
     and public.fn_rpc_activa(array['corregir_receta_validada'])
     and r.corregida_por is null
     and r.creado_en = now() then
    return new;                                   -- líneas de la versión nueva, misma transacción
  end if;
  raise exception 'receta_lineas: las líneas de una receta validada son inmutables (T03 §6.5); corrección por versión nueva vía corregir_receta_validada()';
end $$;

-- producto_mapeos: solo activar/desactivar (T03 §4.6); el par producto↔receta jamás se edita
create or replace function public.fn_mapeos_endurecidos()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'producto_mapeos: DELETE prohibido; desactiva el mapeo';
  end if;
  if (to_jsonb(new) - array['activo','desactivado_en'])
     <> (to_jsonb(old) - array['activo','desactivado_en']) then
    raise exception 'producto_mapeos: solo puede activarse/desactivarse; para cambiar la receta, desactiva y crea otro mapeo';
  end if;
  return new;
end $$;

-- alias: la entidad polimórfica debe existir, en el mismo tenant y del tipo declarado
create or replace function public.fn_alias_valida()
returns trigger language plpgsql as $$
declare t uuid;
begin
  t := case new.tipo
         when 'ingrediente' then (select tenant_id from public.ingredientes where id = new.entidad_id)
         when 'proveedor'   then (select tenant_id from public.proveedores  where id = new.entidad_id)
         when 'producto'    then (select tenant_id from public.productos    where id = new.entidad_id)
       end;
  if t is null then
    raise exception 'alias: entidad_id no existe para el tipo %', new.tipo;
  end if;
  if t <> new.tenant_id then
    raise exception 'alias: la entidad referida pertenece a otro tenant';
  end if;
  return new;
end $$;

-- elaboracion_lotes: la composición de una elaboración se congela al confirmarla (T03 §6.2).
-- Solo se insertan filas en la MISMA transacción que crea la elaboración; añadir un lote a una
-- elaboración de ayer (aunque sea bajo corregir_registro) exige elaboración nueva con corrige_a.
create or replace function public.fn_elaboracion_lotes_insert()
returns trigger language plpgsql as $$
declare e record;
begin
  if not public.fn_rpc_activa(array['crear_elaboracion','corregir_registro']) then
    raise exception 'elaboracion_lotes: inserción exclusiva de las RPCs';
  end if;
  select corregida_por, creado_en into e from public.elaboraciones
   where id = new.elaboracion_id;
  if e.corregida_por is not null or e.creado_en <> now() then
    raise exception 'elaboracion_lotes: solo se insertan lotes de una elaboración creada en esta transacción; una confirmada se corrige creando otra (T03 §6.2)';
  end if;
  return new;
end $$;

-- slugs: por defecto en el alta, congelados después
create or replace function public.fn_slug_por_defecto()
returns trigger language plpgsql as $$
begin
  if new.slug is null or new.slug = '' then
    new.slug := public.fn_slug(new.nombre);
  end if;
  return new;
end $$;

create or replace function public.fn_slug_inmutable()
returns trigger language plpgsql as $$
begin
  if new.slug is distinct from old.slug then
    raise exception '%: slug inmutable (hay lotes internos emitidos con él)', tg_table_name;
  end if;
  return new;
end $$;

-- pedidos_ref: referencia, no compliance (T07 §3.4). Escriben el sync Y la corrección manual
-- de la web (corregir_pedido_ref), siempre con audit normal. Nunca DELETE físico: la anulación
-- es soft-delete simétrico vía anulado_en (T07 §5.1).
create or replace function public.fn_pedidos_ref_canonica()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'pedidos_ref: DELETE prohibido; anula con anulado_en';
  end if;
  if not public.fn_rpc_activa(array['ejecutar_sync','reprocesar_pendientes','corregir_pedido_ref']) then
    raise exception 'pedidos_ref: escritura exclusiva del sync o de corregir_pedido_ref()';
  end if;
  return new;
end $$;

-- ---------- Enganche de triggers ----------
-- Audit en todas las tablas de negocio (audit_log se excluye a sí misma)
do $$
declare t text;
begin
  foreach t in array array[
    'tenants','perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados']
  loop
    execute format(
      'create trigger trg_audit after insert or update or delete on public.%I
         for each row execute function public.fn_audit()', t);
  end loop;
end $$;

-- Clase A
create trigger trg_ao before update or delete on public.audit_log
  for each row execute function public.fn_append_only();
create trigger trg_ao before update or delete on public.informes_generados
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.informes_generados
  for each row execute function public.fn_insert_solo_rpc('fijar_informe');

-- Recepción
create trigger trg_inmut before insert or update or delete on public.recepciones
  for each row execute function public.fn_recepciones_inmutabilidad();
create trigger trg_inmut before insert or update or delete on public.recepcion_lineas
  for each row execute function public.fn_recepcion_lineas_inmutabilidad();
create trigger trg_inmut before insert or update or delete on public.recepcion_fotos
  for each row execute function public.fn_recepcion_fotos_solo_borrador();

-- Lotes: creación solo desde la confirmación (o su corrección) + clase C
create trigger trg_solo_rpc before insert on public.lotes
  for each row execute function public.fn_insert_solo_rpc('confirmar_recepcion,corregir_recepcion_confirmada');
create trigger trg_inmut before update or delete on public.lotes
  for each row execute function public.fn_lotes_inmutabilidad();

-- Elaboraciones (nacen confirmadas)
create trigger trg_solo_rpc before insert on public.elaboraciones
  for each row execute function public.fn_insert_solo_rpc('crear_elaboracion,corregir_registro');
create trigger trg_inmut before update or delete on public.elaboraciones
  for each row execute function public.fn_registro_confirmado_inmutable('corregir_registro');
create trigger trg_insert before insert on public.elaboracion_lotes
  for each row execute function public.fn_elaboracion_lotes_insert();  -- solo en la transacción que crea la elaboración
create trigger trg_ao before update or delete on public.elaboracion_lotes
  for each row execute function public.fn_append_only();  -- se corrigen creando otra elaboración

-- Cierre de día y producciones
create trigger trg_inmut before insert or update or delete on public.cierres_dia
  for each row execute function public.fn_cierres_inmutabilidad();
create trigger trg_solo_rpc before insert on public.producciones
  for each row execute function public.fn_insert_solo_rpc('cerrar_dia_produccion,crear_produccion_manual,corregir_registro');
create trigger trg_inmut before update or delete on public.producciones
  for each row execute function public.fn_registro_confirmado_inmutable('corregir_registro');

-- Overrides
create trigger trg_solo_rpc before insert on public.produccion_lotes
  for each row execute function public.fn_insert_solo_rpc('asignar_lote_a_produccion');
create trigger trg_inmut before update or delete on public.produccion_lotes
  for each row execute function
    public.fn_registro_confirmado_inmutable('asignar_lote_a_produccion,cerrar_dia_produccion,corregir_registro');

-- Recetario
create trigger trg_bom before insert or update on public.receta_lineas
  for each row execute function public.fn_bom_dos_niveles();
create trigger trg_endurecida before insert or update or delete on public.receta_lineas
  for each row execute function public.fn_receta_lineas_endurecidas();
create trigger trg_endurecida before update or delete on public.recetas
  for each row execute function public.fn_recetas_endurecidas();
create trigger trg_slug_def before insert on public.recetas
  for each row execute function public.fn_slug_por_defecto();
create trigger trg_endurecido before update or delete on public.producto_mapeos
  for each row execute function public.fn_mapeos_endurecidos();

-- Productos y alias
create trigger trg_slug_def before insert on public.productos
  for each row execute function public.fn_slug_por_defecto();
create trigger trg_slug_inm before update on public.productos
  for each row execute function public.fn_slug_inmutable();
create trigger trg_valida before insert or update on public.alias
  for each row execute function public.fn_alias_valida();

-- Sync
create trigger trg_canonica before insert or update or delete on public.pedidos_ref
  for each row execute function public.fn_pedidos_ref_canonica();
