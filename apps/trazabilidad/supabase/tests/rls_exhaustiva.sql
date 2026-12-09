-- ============================================================
-- Suite RLS exhaustiva — T15 (restricción #1: multi-tenant sagrado)
--
-- El humo (smoke.sql a) ya verifica ESTÁTICAMENTE que las 25 tablas tienen RLS
-- activado. Esta suite añade la garantía DINÁMICA, con datos y dos usuarios de
-- Auth reales (rol authenticated + claim JWT):
--   (a) cobertura: TODA tabla con RLS tiene política y su USING referencia el
--       aislamiento (tenant_id/current_tenant_id, o su clave propia en tenants
--       y perfiles) — ninguna tabla queda con RLS activado pero sin política
--       (eso bloquearía todo) ni con una política que no aísle;
--   (b) lectura cruzada: un usuario del obrador B ve 0 filas del obrador A en
--       CADA tabla poblada (y el A sí ve las suyas);
--   (c) escritura cruzada: UPDATE/INSERT del B sobre datos del A = 0 efectos.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite RLS exhaustiva (T15) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- (T15a) cobertura estática de políticas ----------
do $$
declare
  sin_politica text[];
  sin_aislamiento text[];
begin
  -- toda tabla public con RLS activado tiene al menos una política
  select coalesce(array_agg(c.relname), '{}') into sin_politica
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
     and not exists (select 1 from pg_policies p
                      where p.schemaname = 'public' and p.tablename = c.relname);
  if array_length(sin_politica, 1) is not null then
    raise exception 'FAIL (T15a): tablas con RLS sin política: %', sin_politica;
  end if;

  -- y toda política de aislamiento referencia el tenant (o la clave propia)
  select coalesce(array_agg(distinct p.tablename), '{}') into sin_aislamiento
    from pg_policies p
   where p.schemaname = 'public'
     and p.qual is not null
     and p.qual not ilike '%current_tenant_id%'
     and p.qual not ilike '%tenant_id%'
     and p.qual not ilike '%auth.uid%';
  if array_length(sin_aislamiento, 1) is not null then
    raise exception 'FAIL (T15a): políticas sin referencia de aislamiento: %', sin_aislamiento;
  end if;
  raise notice 'PASS (T15a): toda tabla con RLS tiene política y toda política aísla por tenant (o clave propia)';
end $$;

-- ---------- Fixtures: 2 obradores, 2 usuarios Auth, datos del A ----------
do $$
declare
  tA constant uuid := '00000000-0000-4000-8000-000000000001';  -- Vynia (seed)
  tB constant uuid := '00000000-0000-4000-8000-0000000000b2';
  uA constant uuid := '00000000-0000-4000-8000-00000000aaaa';
  uB constant uuid := '00000000-0000-4000-8000-00000000bbbb';
  pA constant uuid := '00000000-0000-4000-8000-00000000aa01';
  pB constant uuid := '00000000-0000-4000-8000-00000000bb01';
  ing uuid; prov uuid; prod uuid; rec uuid; recp uuid; pdf uuid; cierre uuid;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);

  insert into auth.users (id, email) values (uA, 'rls-a@test'), (uB, 'rls-b@test')
    on conflict do nothing;
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B RLS', 'obrador-b-rls')
    on conflict do nothing;
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values
    (pA, tA, uA, 'Usuario A', 'admin', true);
  -- perfil del B: su tenant en el GUC para pasar el WITH CHECK del insert
  perform set_config('app.tenant_id', tB::text, true);
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values
    (pB, tB, uB, 'Usuario B', 'admin', true);
  perform set_config('app.tenant_id', tA::text, true);

  -- Datos del obrador A repartidos por las tablas de negocio pobladas aquí:
  insert into public.proveedores (tenant_id, nombre) values (tA, 'Proveedor RLS') returning id into prov;
  insert into public.ingredientes (tenant_id, nombre) values (tA, 'Harina RLS') returning id into ing;
  insert into public.productos (tenant_id, nombre, slug) values (tA, 'Pan RLS', 'pan-rls') returning id into prod;
  insert into public.alias (tenant_id, tipo, texto_original, entidad_id)
    values (tA, 'ingrediente', 'HARINA RLS', ing);
  insert into public.recetas (tenant_id, nombre, tipo) values (tA, 'Receta RLS', 'final') returning id into rec;
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id) values (tA, rec, ing);
  insert into public.receta_pdfs (tenant_id, storage_path, estado) values (tA, 'a/rls.pdf', 'subido') returning id into pdf;
  insert into public.recepciones (tenant_id, tipo_documento, estado, foto_path, temperatura_estado)
    values (tA, 'albaran', 'borrador', 'a/rls.jpg', 'no_aplica') returning id into recp;
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original)
    values (tA, recp, 'HARINA RLS 25KG');
  insert into public.cierres_dia (tenant_id, fecha, estado, foto_path)
    values (tA, date '2026-07-04', 'borrador', 'a/hoja.jpg') returning id into cierre;
  perform set_config('app.rpc', 'cerrar_dia_produccion', true);
  insert into public.producciones (tenant_id, producto_id, fecha, lote_interno, cantidad, origen, confirmada_por, canal)
    values (tA, prod, date '2026-07-04', 'PAN-RLS-20260704', 5, 'cierre_dia', pA, 'sistema');
  perform set_config('app.rpc', '', true);
  perform public.ejecutar_sync(tA, 'notion', date '2026-07-04', date '2026-07-04',
    jsonb_build_array(jsonb_build_object('id_externo','rls-1','fecha','2026-07-04','producto_crudo','Pan RLS','cantidad',2)),
    'manual_web', 'test-rls');
  -- 034: el informe de impacto de una corrección también lleva datos del
  -- obrador. Se puebla aquí para que (T15b) muerda de verdad: una tabla vacía
  -- pasaría ese test trivialmente, que es peor que no tenerlo en la lista.
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);
  insert into public.correcciones_impacto
    (tenant_id, rpc, motivo, impacto, canal)
  values (tA, 'corregir_linea_recepcion', 'impacto RLS',
          '{"informes_fijados_afectados":[]}'::jsonb, 'sistema');
  perform set_config('app.rpc', '', true);
  insert into public.api_keys (tenant_id, cliente, key_hash) values (tA, 'bot', 'hash-rls-a');
  insert into public.identidades_telegram (tenant_id, perfil_id, telegram_user_id)
    values (tA, pA, 424242) on conflict do nothing;
end $$;

-- ---------- (T15b) lectura cruzada: B ve 0 filas del A; A ve las suyas ----------
do $$
declare
  uB constant uuid := '00000000-0000-4000-8000-00000000bbbb';
  uA constant uuid := '00000000-0000-4000-8000-00000000aaaa';
  t text; n int; total_b int := 0;
  tablas constant text[] := array[
    'proveedores','ingredientes','productos','alias','recetas','receta_lineas',
    'receta_pdfs','recepciones','recepcion_lineas','cierres_dia','producciones',
    'pedidos_ref','sync_runs','api_keys','identidades_telegram','audit_log',
    -- ⚠ Esta lista es A MANO: una tabla nueva con tenant_id no entra sola y el
    -- test sigue en verde sin cubrirla. `correcciones_impacto` (034) se añade
    -- aquí porque nadie la habría echado en falta. Propuesta para Javi, no
    -- ejecutada en este PR: recorrer dinámicamente toda tabla con RLS y
    -- columna `tenant_id`, como ya hace (T15a) con las políticas. De paso: el
    -- «las 25 tablas F1» de smoke.sql (a) está desfasado — hoy hay 30 tablas
    -- con RLS, y ya eran 29 antes de esta migración.
    'correcciones_impacto'];
begin
  -- IMPORTANTE: limpiar los GUC de la fixture; si no, current_tenant_id() los preferiría al JWT.
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);

  -- usuario del obrador B: 0 filas AJENAS en cada tabla (las suyas propias —
  -- p. ej. el audit de su propio alta— son legítimas y se excluyen por tenant_id)
  perform set_config('request.jwt.claim.sub', uB::text, true);
  set local role authenticated;
  foreach t in array tablas loop
    execute format(
      'select count(*) from public.%I where tenant_id <> %L::uuid', t,
      '00000000-0000-4000-8000-0000000000b2') into n;
    if n <> 0 then
      raise exception 'FAIL (T15b): el obrador B ve % fila(s) de public.% del obrador A', n, t;
    end if;
    total_b := total_b + n;
  end loop;
  -- tenants: B solo se ve a sí mismo
  select count(*) into n from public.tenants;
  if n <> 1 then raise exception 'FAIL (T15b): el obrador B ve % tenants (esperaba 1: el suyo)', n; end if;
  reset role;
  raise notice 'PASS (T15b): usuario del obrador B → 0 filas ajenas en % tablas pobladas (y 1 tenant: el suyo)', array_length(tablas, 1);

  -- usuario del obrador A: sí ve sus datos
  perform set_config('request.jwt.claim.sub', uA::text, true);
  set local role authenticated;
  select count(*) into n from public.ingredientes where nombre = 'Harina RLS';
  if n <> 1 then raise exception 'FAIL (T15c): el obrador A no ve su propio ingrediente'; end if;
  select count(*) into n from public.producciones where lote_interno = 'PAN-RLS-20260704';
  if n <> 1 then raise exception 'FAIL (T15c): el obrador A no ve su producción'; end if;
  reset role;
  raise notice 'PASS (T15c): el usuario del obrador A sí ve sus propios datos (RLS no sobre-bloquea)';
end $$;

-- ---------- (T15d) escritura cruzada: 0 efectos ----------
do $$
declare
  uB constant uuid := '00000000-0000-4000-8000-00000000bbbb';
  tA constant uuid := '00000000-0000-4000-8000-000000000001';
  n int;
begin
  perform set_config('request.jwt.claim.sub', uB::text, true);
  set local role authenticated;
  -- UPDATE cruzado sobre catálogo del A (clase D, con grant): RLS lo deja en 0 filas
  update public.ingredientes set nombre = 'HACKEADO' where nombre = 'Harina RLS';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL (T15d): el obrador B actualizó % fila(s) del A', n; end if;
  -- INSERT cruzado: el WITH CHECK rechaza tenant_id ajeno
  begin
    insert into public.ingredientes (tenant_id, nombre) values (tA, 'Intruso B');
    raise exception 'FAIL (T15d): el obrador B insertó en el tenant A';
  exception
    when insufficient_privilege or check_violation then null;  -- esperado (42501 RLS)
    when others then
      if sqlerrm like 'FAIL %' then raise; end if;
      -- cualquier otro rechazo (p. ej. canal de audit) también vale: no se insertó
      null;
  end;
  reset role;
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', tA::text, true);
  select count(*) into n from public.ingredientes where nombre in ('HACKEADO', 'Intruso B');
  if n <> 0 then raise exception 'FAIL (T15d): quedó rastro de la escritura cruzada'; end if;
  raise notice 'PASS (T15d): escritura cruzada imposible (UPDATE 0 filas, INSERT rechazado)';
end $$;

rollback;
\echo '=== Suite RLS exhaustiva: todos los tests PASS (fixtures revertidos) ==='
