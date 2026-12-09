-- ============================================================
-- Suite de confirmar_recepcion / descartar_recepcion — T27 (etapa E2)
-- Aceptación del plan: 3 líneas → 1 recepción + 3 lotes + audit en una
-- transacción; segunda confirmación falla; UPDATE posterior rechazado por BD.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite recepciones (T27) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures: dos borradores (uno completo, otro incompleto) ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  prov constant uuid := '00000000-0000-4000-8000-000000000801';
  ing1 constant uuid := '00000000-0000-4000-8000-000000000802';
  ing2 constant uuid := '00000000-0000-4000-8000-000000000803';
  frio constant uuid := '00000000-0000-4000-8000-000000000804';  -- refrigerado
  ok    constant uuid := '00000000-0000-4000-8000-000000000811';
  malo  constant uuid := '00000000-0000-4000-8000-000000000812';
  sobra constant uuid := '00000000-0000-4000-8000-000000000813';
begin
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, 'T27 prov');
  insert into public.ingredientes (id, tenant_id, nombre, refrigerado) values
    (ing1, t1, 'T27 harina', false), (ing2, t1, 'T27 azucar', false),
    (frio, t1, 'T27 nata', true);
  -- Borrador completo: 3 líneas (una refrigerada) + temperatura pendiente explícita
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha,
                                  check_etiquetado_sg, temperatura_estado)
    values (ok, t1, prov, date '2026-07-01', true, 'pendiente');
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad)
    values (t1, ok, 'harina saco', ing1, 'T27-H1', date '2026-12-31'),
           (t1, ok, 'azucar',      ing2, 'T27-A1', date '2027-06-30'),
           (t1, ok, 'nata brick',  frio, 'T27-N1', date '2026-08-15');
  -- Borrador incompleto: línea sin nº de lote
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (malo, t1, prov, date '2026-07-01', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, caducidad)
    values (t1, malo, 'sin lote legible', ing1, date '2026-12-31');
  -- Borrador para descartar
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (sobra, t1, prov, date '2026-07-01', true);
end $$;

-- ---------- Camino feliz: 3 líneas → 3 lotes cerrados, todo auditado ----------
do $$
declare r jsonb;
begin
  r := public.confirmar_recepcion('00000000-0000-4000-8000-000000000811', 'sistema');
  perform pg_temp.chk(
    jsonb_array_length(r->'lotes') = 3
    and (r->>'temperatura_pendiente')::boolean
    and (select count(*) = 3 from public.lotes l
          join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
         where rl.recepcion_id = '00000000-0000-4000-8000-000000000811'
           and l.estado = 'cerrado')
    and (select estado = 'confirmada' and confirmada_por is not null
           from public.recepciones where id = '00000000-0000-4000-8000-000000000811'),
    '(T27a): 3 líneas → 1 recepción confirmada + 3 lotes cerrados en una transacción');
  perform pg_temp.chk(
    (select count(*) from public.audit_log
      where rpc = 'confirmar_recepcion'
        and tabla in ('recepciones','lotes')
        and autor_perfil_id = '00000000-0000-4000-8000-000000000011') = 4,
    '(T27b): audit con autor persona: 1 transición + 3 lotes bajo rpc=confirmar_recepcion');
end $$;

-- ---------- Doble confirmación e incompletos fallan ----------
do $$
begin
  begin
    perform public.confirmar_recepcion('00000000-0000-4000-8000-000000000811', 'sistema');
    raise exception 'FAIL (T27c): la segunda confirmación no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('recepcion_ya_confirmada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T27c): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T27c): la segunda confirmación falla con error tipado';
  begin
    perform public.confirmar_recepcion('00000000-0000-4000-8000-000000000812', 'sistema');
    raise exception 'FAIL (T27d): confirmar un borrador incompleto no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%sin resolver%' then
      raise exception 'FAIL (T27d): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T27d): borrador con línea sin resolver, rechazado EN BD';
  perform pg_temp.chk(
    (select count(*) from public.lotes l
      join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
     where rl.recepcion_id = '00000000-0000-4000-8000-000000000812') = 0,
    '(T27e): el intento fallido no dejó lotes huérfanos (rollback transaccional)');
end $$;

-- ---------- UPDATE directo posterior, rechazado por BD ----------
do $$
begin
  begin
    update public.recepciones set fecha = date '2026-07-02'
     where id = '00000000-0000-4000-8000-000000000811';
    raise exception 'FAIL (T27f): el UPDATE directo sobre confirmada no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
  end;
  raise notice 'PASS (T27f): la recepción confirmada es inmutable ante UPDATE directo';
end $$;

-- ---------- Descarte con motivo; confirmada no se descarta ----------
do $$
declare r jsonb;
begin
  begin
    perform public.descartar_recepcion('00000000-0000-4000-8000-000000000813', '', 'sistema');
    raise exception 'FAIL (T27g): descartar sin motivo no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T27g): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T27g): descartar sin motivo, rechazado';
  r := public.descartar_recepcion('00000000-0000-4000-8000-000000000813',
        'foto duplicada', 'sistema');
  perform pg_temp.chk(
    (select estado = 'descartada' and motivo_descarte = 'foto duplicada'
       from public.recepciones where id = '00000000-0000-4000-8000-000000000813'),
    '(T27h): descarte de borrador con motivo trazado');
  begin
    perform public.descartar_recepcion('00000000-0000-4000-8000-000000000811',
      'ya no la quiero', 'sistema');
    raise exception 'FAIL (T27i): descartar una confirmada no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('recepcion_no_es_borrador:' in sqlerrm) <> 1 then
      raise exception 'FAIL (T27i): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (T27i): una recepción confirmada no puede descartarse';
end $$;

rollback;
\echo '=== Suite recepciones: todos los tests PASS (fixtures revertidos) ==='
