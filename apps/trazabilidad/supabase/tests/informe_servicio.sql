-- ============================================================
-- Suite informe por servicio — 013 (superficie del bot para el informe del día)
-- Aceptaciones:
--   · srv_informe_dia(tenant, fecha): devuelve el informe del tenant fijando el
--     GUC; NO filtra por RLS (service_role la salta) → el aislamiento lo dan los
--     filtros tenant_id explícitos de fn_informe_payload/informe_dia.
--   · Un tenant JAMÁS ve producciones de otro (multi-tenant, restricción #1).
--   · srv_fijar_informe fija el snapshot del tenant correcto.
--   · Superficie exclusiva de service_role.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite informe por servicio (013) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  t2   constant uuid := '00000000-0000-4000-8000-0000000000e2';
  prod1 uuid; f constant date := date '2026-07-03'; r jsonb;
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.tenant_id', t1::text, true);
  perform set_config('app.perfil_id', javi::text, true);

  -- 2º obrador (vacío) para el test de aislamiento
  insert into public.tenants (id, nombre, slug) values (t2, 'Obrador Test 013', 'obrador-test-013')
    on conflict do nothing;

  -- producto + producción de t1 en el día f
  insert into public.productos (tenant_id, nombre, slug) values (t1, 'Producto Informe 013', 'producto-informe-013')
    returning id into prod1;
  perform set_config('app.rpc', 'cerrar_dia_produccion', true);
  insert into public.producciones
    (tenant_id, producto_id, fecha, lote_interno, cantidad, origen, confirmada_por, canal)
  values
    (t1, prod1, f, public.fn_lote_interno('producto-informe-013', f), 10, 'cierre_dia', javi, 'sistema');
  perform set_config('app.rpc', '', true);

  -- (013a) srv_informe_dia(t1) ve la producción del día
  r := public.srv_informe_dia(t1, f);
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones') = 1 and (r->>'fecha')::date = f,
    '(013a): srv_informe_dia devuelve el informe del obrador (1 producción)');

  -- (013b) AISLAMIENTO: otro obrador no ve las producciones ajenas
  r := public.srv_informe_dia(t2, f);
  perform pg_temp.chk(
    jsonb_array_length(r->'producciones') = 0,
    '(013b): otro obrador no ve producciones ajenas (multi-tenant, restricción #1)');

  -- (013c) tenant inexistente → error tipado
  begin
    perform public.srv_informe_dia('00000000-0000-4000-8000-0000000000ff', f);
    raise exception 'FAIL (013c): tenant inexistente no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('tenant_invalido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (013c): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (013c): tenant inexistente rechazado';

  -- (013d) srv_fijar_informe fija el snapshot del obrador correcto
  r := public.srv_fijar_informe(t1, javi, f, 'bot');
  perform pg_temp.chk(
    (r->>'version')::int = 1
    and (select count(*) = 1 from public.informes_generados where tenant_id = t1 and fecha = f),
    '(013d): srv_fijar_informe crea el snapshot v1 del obrador');
  r := public.srv_informe_dia(t1, f);
  perform pg_temp.chk(
    (r->'metadatos'->>'fijado')::boolean = true and (r->'metadatos'->>'version_fijada')::int = 1,
    '(013e): tras fijar, el informe reporta fijado=true v1');
end $$;

-- (013f) superficie exclusiva de service_role
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('authenticated', 'public.srv_informe_dia(uuid,date)', 'execute')
    and not has_function_privilege('anon', 'public.srv_fijar_informe(uuid,uuid,date,public.canal_captura)', 'execute')
    and has_function_privilege('service_role', 'public.srv_informe_dia(uuid,date)', 'execute'),
    '(013f): srv_informe_dia/srv_fijar_informe exclusivas de service_role');
end $$;

rollback;
\echo '=== Suite informe por servicio: todos los tests PASS (fixtures revertidos) ==='
