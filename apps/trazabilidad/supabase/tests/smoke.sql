-- ============================================================
-- Suite SQL de humo — migración 001 (etapa E1)
-- Ejecutar con: psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/smoke.sql
-- Cada test imprime PASS vía NOTICE; un fallo lanza excepción 'FAIL ...'
-- y, con ON_ERROR_STOP, psql sale con código != 0.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite de humo 001 ==='

-- (a) Las 25 tablas F1 existen y tienen RLS activado
do $$
declare
  t text;
  faltan  text[] := '{}';
  sin_rls text[] := '{}';
  tablas constant text[] := array[
    'tenants','perfiles','identidades_telegram','api_keys',
    'proveedores','ingredientes','alias','productos','producto_mapeos',
    'receta_pdfs','recetas','receta_lineas',
    'recepciones','recepcion_lineas','recepcion_fotos','lotes',
    'elaboraciones','elaboracion_lotes',
    'cierres_dia','producciones','produccion_lotes',
    'pedidos_ref','sync_runs','informes_generados','audit_log'];
begin
  foreach t in array tablas loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = t and c.relkind = 'r') then
      faltan := faltan || t;
    elsif not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = t and c.relrowsecurity) then
      sin_rls := sin_rls || t;
    end if;
  end loop;
  if faltan <> '{}' or sin_rls <> '{}' then
    raise exception 'FAIL (a): tablas ausentes % · sin RLS %', faltan, sin_rls;
  end if;
  raise notice 'PASS (a): las 25 tablas F1 existen y tienen RLS activado';
end $$;

-- (b) Veto F2/F3 (§10): esas tablas NO existen
--
-- ⚠ `registros_appcc` SALE de esta lista con la migración 028 (9-sep). El veto
-- de D20 era «fuera de la migración 001», no «nunca»: el propio D20 dice que
-- añadirla después es «puramente aditivo». La 028 la añade a petición de
-- Elena y cumple esa condición al pie de la letra — ninguna tabla de F1 la
-- referencia, el motor y el informe no la miran. Su propia suite
-- (registros_appcc.sql) cubre lo que aquí se dejaba de cubrir.
-- Las otras cuatro siguen vetadas: sin operativa detrás, no se diseñan.
do $$
declare
  t text;
  presentes text[] := '{}';
begin
  foreach t in array array['congelaciones','entregas','documentos','incidencias'] loop
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = t) then
      presentes := presentes || t;
    end if;
  end loop;
  if presentes <> '{}' then
    raise exception 'FAIL (b): tablas vetadas F2/F3 presentes en la 001: %', presentes;
  end if;
  raise notice 'PASS (b): ninguna tabla vetada F2/F3 existe';
end $$;

-- (c) Índices únicos clave: P1 (un lote abierto por ingrediente) y P2 (tenant, producto, fecha)
do $$
declare ok boolean;
begin
  select i.indisunique and i.indpred is not null into ok
    from pg_index i
    join pg_class ic on ic.oid = i.indexrelid
    join pg_class tc on tc.oid = i.indrelid
    join pg_namespace n on n.oid = tc.relnamespace
   where n.nspname = 'public' and tc.relname = 'lotes'
     and ic.relname = 'lotes_un_abierto_por_ingrediente';
  if not coalesce(ok, false) then
    raise exception 'FAIL (c1): falta el índice único parcial lotes_un_abierto_por_ingrediente (P1)';
  end if;
  raise notice 'PASS (c1): índice único parcial P1 (lote abierto único por ingrediente)';

  select i.indisunique and i.indpred is not null into ok
    from pg_index i
    join pg_class ic on ic.oid = i.indexrelid
    join pg_class tc on tc.oid = i.indrelid
    join pg_namespace n on n.oid = tc.relnamespace
   where n.nspname = 'public' and tc.relname = 'producciones'
     and ic.relname = 'producciones_una_por_producto_y_dia';
  if not coalesce(ok, false) then
    raise exception 'FAIL (c2): falta el índice único parcial producciones_una_por_producto_y_dia (P2)';
  end if;
  raise notice 'PASS (c2): índice único parcial P2 (tenant, producto, fecha) en producciones';
end $$;

-- (d0) Aserción directa: authenticated no tiene NINGÚN grant de escritura sobre clases A/B/C.
--      Complementa (d): la propiedad queda verificada en el catálogo, no solo por comportamiento.
do $$
declare g record;
begin
  for g in
    select table_name, privilege_type
    from information_schema.role_table_grants
    where grantee = 'authenticated'
      and table_schema = 'public'
      and privilege_type in ('UPDATE','DELETE','TRUNCATE')
      -- recepcion_lineas queda FUERA a propósito: es editable en borrador (cola OCR web, §3.4);
      -- su congelación tras confirmar la impone el trigger, no los grants.
      and table_name in ('lotes','producciones','elaboraciones','elaboracion_lotes',
                         'produccion_lotes','informes_generados','audit_log')
  loop
    raise exception 'FAIL (d0): authenticated tiene % sobre % — viola D6/§3.7', g.privilege_type, g.table_name;
  end loop;
  raise notice 'PASS (d0): cero grants de escritura de authenticated sobre clases A/B/C (catálogo)';
end $$;

-- (d1) 023: las tablas que deciden la AUTORÍA del audit y el acceso de los clientes de
--      sistema no las escribe nadie con JWT — ni INSERT, ni UPDATE, ni DELETE.
--      Con INSERT sobre api_keys, cualquier sesión del tenant acuñaba una api_key de
--      bot; con UPDATE sobre identidades_telegram, cambiaba quién firma cada apunte.
do $$
declare g record;
begin
  for g in
    select table_name, privilege_type
    from information_schema.role_table_grants
    where grantee = 'authenticated'
      and table_schema = 'public'
      and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')
      and table_name in ('api_keys','identidades_telegram')
  loop
    raise exception 'FAIL (d1): authenticated tiene % sobre % — la 023 lo revoca (autoría del audit)', g.privilege_type, g.table_name;
  end loop;
  raise notice 'PASS (d1): api_keys e identidades_telegram solo las escribe el owner (023)';
end $$;

-- (d) UPDATE directo con rol authenticated sobre clases A/B/C: debe fallar por PERMISOS
--     (barrera real contra el spoofing de app.rpc — §3.7/D6), aunque el GUC esté falsificado.
do $$
declare t text;
begin
  perform set_config('app.rpc', 'corregir_registro', true);   -- spoofing deliberado
  foreach t in array array['lotes','producciones','elaboraciones','produccion_lotes','informes_generados','audit_log'] loop
    begin
      execute 'set local role authenticated';
      execute format('update public.%I set tenant_id = tenant_id', t);
      raise exception 'FAIL (d): UPDATE directo sobre % con rol authenticated NO falló', t;
    exception
      when insufficient_privilege then
        null;  -- esperado: muere en los grants, no en el trigger
    end;
  end loop;
  perform set_config('app.rpc', '', true);
  raise notice 'PASS (d): UPDATE directo con authenticated denegado por permisos en clases A/B/C (incluso con app.rpc falsificado)';
end $$;

-- (e) audit_log es append-only: ni UPDATE ni DELETE, para nadie (ni el owner)
do $$
declare n bigint;
begin
  -- garantiza al menos una fila (el seed ya generó apuntes vía fn_audit)
  select count(*) into n from public.audit_log;
  if n = 0 then
    raise exception 'FAIL (e0): audit_log vacío tras el seed — fn_audit no registró los inserts';
  end if;

  begin
    update public.audit_log set motivo = 'manipulado' where id = (select min(id) from public.audit_log);
    raise exception 'FAIL (e1): UPDATE sobre audit_log NO falló';
  exception
    when others then
      if sqlerrm not like '%append-only%' then raise; end if;
  end;

  begin
    delete from public.audit_log where id = (select min(id) from public.audit_log);
    raise exception 'FAIL (e2): DELETE sobre audit_log NO falló';
  exception
    when others then
      if sqlerrm not like '%append-only%' then raise; end if;
  end;

  raise notice 'PASS (e): audit_log es append-only (UPDATE y DELETE bloqueados por trigger)';
end $$;

-- (f) Hardening 002: todas las funciones propias tienen search_path fijado (proconfig)
do $$
declare
  f text;
  sin text[] := '{}';
  fns constant text[] := array[
    'current_tenant_id','fn_perfil_actual','fn_normalizar','fn_slug','fn_rpc_activa',
    'fn_audit','fn_append_only','fn_insert_solo_rpc','fn_registro_confirmado_inmutable',
    'fn_lotes_inmutabilidad','fn_recepciones_inmutabilidad','fn_recepcion_lineas_inmutabilidad',
    'fn_recepcion_fotos_solo_borrador','fn_cierres_inmutabilidad','fn_bom_dos_niveles',
    'fn_recetas_endurecidas','fn_receta_lineas_endurecidas','fn_mapeos_endurecidos',
    'fn_alias_valida','fn_elaboracion_lotes_insert','fn_slug_por_defecto',
    'fn_slug_inmutable','fn_pedidos_ref_canonica'];
begin
  foreach f in array fns loop
    if not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = f
         and exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                      where c like 'search_path=%')) then
      sin := sin || f;
    end if;
  end loop;
  if sin <> '{}' then
    raise exception 'FAIL (f): funciones sin search_path fijado: %', sin;
  end if;
  raise notice 'PASS (f): las % funciones propias tienen search_path fijado', array_length(fns, 1);
end $$;

-- (g) Hardening 002: anon sin EXECUTE sobre las 3 SECURITY DEFINER
--     (y authenticated sin EXECUTE sobre fn_audit — el trigger no lo necesita)
do $$
begin
  if has_function_privilege('anon', 'public.current_tenant_id()', 'execute') then
    raise exception 'FAIL (g1): anon puede ejecutar current_tenant_id()';
  end if;
  if has_function_privilege('anon', 'public.fn_perfil_actual()', 'execute') then
    raise exception 'FAIL (g2): anon puede ejecutar fn_perfil_actual()';
  end if;
  if has_function_privilege('anon', 'public.fn_audit()', 'execute') then
    raise exception 'FAIL (g3): anon puede ejecutar fn_audit()';
  end if;
  if has_function_privilege('authenticated', 'public.fn_audit()', 'execute') then
    raise exception 'FAIL (g4): authenticated puede ejecutar fn_audit()';
  end if;
  -- contraprueba: las políticas RLS se evalúan con los privilegios del consultante
  if not has_function_privilege('authenticated', 'public.current_tenant_id()', 'execute') then
    raise exception 'FAIL (g5): authenticated SIN EXECUTE sobre current_tenant_id() — rompería aislamiento_tenant';
  end if;
  raise notice 'PASS (g): EXECUTE de las SECURITY DEFINER revocado a anon (y fn_audit también a authenticated)';
end $$;

-- (h) Storage T13: el bucket `fotos` existe y es PRIVADO
do $$
declare es_publico boolean;
begin
  select b.public into es_publico from storage.buckets b where b.id = 'fotos';
  if es_publico is null then
    raise exception 'FAIL (h): el bucket fotos no existe';
  end if;
  if es_publico then
    raise exception 'FAIL (h): el bucket fotos es publico — debe ser privado';
  end if;
  raise notice 'PASS (h): bucket fotos existe y es privado';
end $$;

-- (i) Storage T13: NINGUNA política de DELETE/UPDATE sobre el bucket fotos
--     (las fotos de compliance no se borran ni sobreescriben — clase B)
do $$
declare p record;
begin
  for p in
    select policyname, cmd from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and cmd in ('DELETE','UPDATE','ALL')
       and (coalesce(qual,'') || coalesce(with_check,'')) like '%fotos%'
  loop
    raise exception 'FAIL (i): existe política % (%) sobre el bucket fotos', p.policyname, p.cmd;
  end loop;
  raise notice 'PASS (i): sin políticas de DELETE/UPDATE para el bucket fotos';
end $$;

-- (j) 025: el histórico de Nutrigestión vive en un bucket privado y solo se
--     puede leer con sesión, acotado al obrador. Antes viajaba en el build
--     de Vercel y era público (auditoría 7-sep, hallazgo 8).
do $$
declare es_publico boolean; n_select int; n_escritura int;
begin
  select b.public into es_publico from storage.buckets b where b.id = 'historico';
  if es_publico is null then
    raise exception 'FAIL (j1): el bucket historico no existe';
  end if;
  if es_publico then
    raise exception 'FAIL (j1): el bucket historico es publico — debe ser privado';
  end if;
  raise notice 'PASS (j1): bucket historico existe y es privado';

  select count(*) into n_select from pg_policies
   where schemaname = 'storage' and tablename = 'objects'
     and cmd = 'SELECT' and coalesce(qual,'') like '%historico%';
  if n_select < 1 then
    raise exception 'FAIL (j2): sin política de lectura para el bucket historico';
  end if;
  raise notice 'PASS (j2): la lectura del historico pasa por RLS de tenant';

  select count(*) into n_escritura from pg_policies
   where schemaname = 'storage' and tablename = 'objects'
     and cmd in ('INSERT','UPDATE','DELETE','ALL')
     and (coalesce(qual,'') || coalesce(with_check,'')) like '%historico%';
  if n_escritura > 0 then
    raise exception 'FAIL (j3): el historico no debe ser escribible con JWT (% políticas)', n_escritura;
  end if;
  raise notice 'PASS (j3): el historico es de solo lectura para authenticated';
end $$;

-- (k) 026: el rol de los volcados diarios lee y solo lee.
--     Las dos mitades importan por motivos distintos:
--       · BYPASSRLS — sin él, pg_dump copia con COPY sujeto a RLS y el volcado
--         sale VACÍO sin dar error. Un backup que parece bueno y no lo es.
--       · cero escritura — esa credencial vive en el NAS de Javi y en los
--         secretos de GitHub. Si alguna se compromete, se lee; no se borran
--         registros de compliance ni se fabrican.
do $$
declare g record; tiene_bypass boolean; puede_escribir int;
begin
  select rolbypassrls into tiene_bypass from pg_roles where rolname = 'backup_lector';
  if tiene_bypass is null then
    raise exception 'FAIL (k1): el rol backup_lector no existe (026)';
  end if;
  if not tiene_bypass then
    raise exception 'FAIL (k1): backup_lector sin BYPASSRLS — los volcados saldrían vacíos';
  end if;
  raise notice 'PASS (k1): backup_lector puede leerlo todo (BYPASSRLS)';

  select count(*) into puede_escribir
    from information_schema.role_table_grants
   where grantee = 'backup_lector'
     and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE');
  if puede_escribir > 0 then
    for g in
      select table_name, privilege_type from information_schema.role_table_grants
       where grantee = 'backup_lector'
         and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')
       limit 1
    loop
      raise exception 'FAIL (k2): backup_lector tiene % sobre % — debe ser de solo lectura',
        g.privilege_type, g.table_name;
    end loop;
  end if;
  raise notice 'PASS (k2): backup_lector no puede escribir en ninguna tabla';
end $$;

-- (k3) 027: y también lee las SECUENCIAS. Una secuencia no es una tabla, así
--      que el grant de la 026 no las cubría: pg_dump lee su last_value y
--      abortaba el volcado entero con «permission denied for sequence
--      audit_log_id_seq». Solo SELECT — no permite avanzarlas.
do $$
declare s record; sin_permiso text[] := '{}';
begin
  for s in
    select c.oid, c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'S'
  loop
    if not has_sequence_privilege('backup_lector', s.oid, 'SELECT') then
      sin_permiso := sin_permiso || s.relname;
    end if;
    if has_sequence_privilege('backup_lector', s.oid, 'UPDATE') then
      raise exception 'FAIL (k3): backup_lector puede AVANZAR la secuencia % — debe ser solo lectura', s.relname;
    end if;
  end loop;
  if sin_permiso <> '{}' then
    raise exception 'FAIL (k3): pg_dump abortaría — secuencias ilegibles para backup_lector: %', sin_permiso;
  end if;
  raise notice 'PASS (k3): backup_lector lee todas las secuencias y no puede avanzarlas';
end $$;

\echo '=== Suite de humo 001: todos los tests PASS ==='
