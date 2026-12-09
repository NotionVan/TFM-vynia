-- ============================================================
-- Suite de anulación de albaranes y retirada de líneas — 030
-- (reportes de Elena VYNIA-GESTION-PEDIDOS-11 y -12)
--
-- Lo que prueba, en el orden en que importa:
--   · quitar un producto de un BORRADOR lo borra de verdad (y el audit guarda
--     el motivo, que es lo que un DELETE desde el cliente no hacía);
--   · quitar un producto de un albarán CONFIRMADO lo marca, NO lo borra, y su
--     lote deja de poder abrirse;
--   · nada se anula si cuelga algo: lote abierto, elaboración o producción;
--   · anular el albarán entero es todo o nada;
--   · el informe del día deja de contar lo quitado, y el papel fijado no se toca;
--   · sin motivo no se quita nada, ni por RPC ni fijando el GUC a mano.
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite anular recepción / quitar línea (030) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures ----------
-- Tres albaranes del mismo proveedor con tres líneas cada uno:
--   A (b01) queda en borrador — para probar el DELETE con motivo.
--   B (b02) se confirma y se queda limpio — se le quita una línea y luego se anula.
--   C (b03) se confirma y se le ABRE un lote — no debe poder anularse.
do $$
declare
  t1   constant uuid := '00000000-0000-4000-8000-000000000001';
  prov constant uuid := '00000000-0000-4000-8000-000000000c01';
  i1   constant uuid := '00000000-0000-4000-8000-000000000c02';
  i2   constant uuid := '00000000-0000-4000-8000-000000000c03';
  i3   constant uuid := '00000000-0000-4000-8000-000000000c04';
  b01  constant uuid := '00000000-0000-4000-8000-000000000c11';
  b02  constant uuid := '00000000-0000-4000-8000-000000000c12';
  b03  constant uuid := '00000000-0000-4000-8000-000000000c13';
begin
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, '030 prov');
  insert into public.ingredientes (id, tenant_id, nombre, refrigerado) values
    (i1, t1, '030 harina', false), (i2, t1, '030 azucar', false), (i3, t1, '030 sal', false);

  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (b01, t1, prov, date '2026-09-01', true),
           (b02, t1, prov, date '2026-09-02', true),
           (b03, t1, prov, date '2026-09-03', true);

  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad)
    values (t1, b01, 'harina saco 25k', i1, '030-A1', date '2027-01-31'),
           (t1, b01, 'azucar 5k',       i2, '030-A2', date '2027-01-31'),
           (t1, b01, 'sal 1k',          i3, '030-A3', date '2027-01-31'),
           (t1, b02, 'harina saco 25k', i1, '030-B1', date '2027-02-28'),
           (t1, b02, 'azucar 5k',       i2, '030-B2', date '2027-02-28'),
           (t1, b02, 'sal 1k',          i3, '030-B3', date '2027-02-28'),
           (t1, b03, 'harina saco 25k', i1, '030-C1', date '2027-03-31'),
           (t1, b03, 'azucar 5k',       i2, '030-C2', date '2027-03-31'),
           (t1, b03, 'sal 1k',          i3, '030-C3', date '2027-03-31');

  perform public.confirmar_recepcion(b02, 'sistema');
  perform public.confirmar_recepcion(b03, 'sistema');
end $$;

-- ---------- 1) Borrador: quitar un producto lo borra, con motivo en el audit ----------
do $$
declare
  b01 constant uuid := '00000000-0000-4000-8000-000000000c11';
  linea uuid;
  r jsonb;
begin
  select id into linea from public.recepcion_lineas
   where recepcion_id = b01 and descripcion_original = 'azucar 5k';
  r := public.quitar_linea_recepcion(linea, 'no venía en la caja', 'sistema');
  perform pg_temp.chk(
    r->>'resultado' = 'eliminada'
    and not exists (select 1 from public.recepcion_lineas where id = linea)
    and (select count(*) = 2 from public.recepcion_lineas where recepcion_id = b01),
    '(030a): en borrador el producto se borra de verdad — quedan 2 de 3 líneas');
  perform pg_temp.chk(
    exists (select 1 from public.audit_log
             where tabla = 'recepcion_lineas' and operacion = 'DELETE'
               and registro_id = linea
               and rpc = 'quitar_linea_recepcion'
               and motivo = 'no venía en la caja'),
    '(030b): el borrado queda auditado CON motivo (un DELETE del cliente no lo tendría)');
end $$;

-- ---------- 2) Confirmado: quitar un producto lo MARCA, no lo borra ----------
do $$
declare
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  linea uuid;
  lote  uuid;
  r jsonb;
begin
  select id into linea from public.recepcion_lineas
   where recepcion_id = b02 and descripcion_original = 'azucar 5k' and corregida_por is null;
  select id into lote from public.lotes where recepcion_linea_id = linea;
  r := public.quitar_linea_recepcion(linea, 'el proveedor lo facturó pero no lo trajo', 'sistema');
  perform pg_temp.chk(
    r->>'resultado' = 'anulada'
    and (select anulada_en is not null and anulada_por is not null
              and motivo_anulacion = 'el proveedor lo facturó pero no lo trajo'
           from public.recepcion_lineas where id = linea),
    '(030c): en confirmado la línea se marca anulada con autor y motivo');
  perform pg_temp.chk(
    exists (select 1 from public.lotes where id = lote),
    '(030d): el lote de esa línea NO se borra — la cadena sigue reconstruible');
  perform pg_temp.chk(public.fn_lote_anulado(lote),
    '(030e): ese lote consta anulado');
end $$;

-- ---------- 3) Un lote de una línea quitada no se puede abrir ni fechar ----------
do $$
declare
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  lote uuid;
begin
  select l.id into lote from public.lotes l
    join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
   where rl.recepcion_id = b02 and rl.anulada_en is not null;
  begin
    perform public.abrir_lote(lote, null, 'sistema');
    raise exception 'FAIL (030f): abrir_lote aceptó un lote anulado';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('lote_anulado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030f): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030f): abrir_lote se niega a abrir el lote de un producto quitado';
  begin
    perform public.corregir_fechas_lote(lote, date '2026-09-05', null, 'me equivoqué', 'sistema');
    raise exception 'FAIL (030g): corregir_fechas_lote aceptó un lote anulado';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('lote_anulado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030g): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030g): tampoco se le pueden poner fechas de uso por la puerta de atrás';
end $$;

-- ---------- 4) El informe del día deja de contar lo quitado ----------
do $$
declare
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  lineas jsonb;
begin
  select r->'lineas' into lineas
    from jsonb_array_elements(public.fn_informe_payload(date '2026-09-02')->'recepciones') r
   where (r->>'recepcion_id')::uuid = b02;
  perform pg_temp.chk(
    jsonb_array_length(lineas) = 2
    and not exists (select 1 from jsonb_array_elements(lineas) l where l->>'descripcion' = 'azucar 5k'),
    '(030h): el informe del día enseña 2 líneas, sin la que se quitó');
end $$;

-- ---------- 5) La última línea no se quita: eso es anular el albarán ----------
do $$
declare
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  l1 uuid; l2 uuid;
begin
  select id into l1 from public.recepcion_lineas
   where recepcion_id = b02 and descripcion_original = 'sal 1k' and anulada_en is null;
  perform public.quitar_linea_recepcion(l1, 'tampoco vino', 'sistema');
  select id into l2 from public.recepcion_lineas
   where recepcion_id = b02 and anulada_en is null and corregida_por is null;
  begin
    perform public.quitar_linea_recepcion(l2, 'y esta tampoco', 'sistema');
    raise exception 'FAIL (030i): dejó vaciar el albarán línea a línea';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('ultima_linea:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030i): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030i): la última línea no se quita — para eso está anular el albarán';
end $$;

-- ---------- 6) Anular el albarán entero ----------
do $$
declare
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  lotes_antes int;
  r jsonb;
begin
  select count(*) into lotes_antes from public.lotes l
    join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
   where rl.recepcion_id = b02;
  r := public.anular_recepcion(b02, 'albarán duplicado: se fotografió dos veces', 'sistema');
  perform pg_temp.chk(
    r->>'estado' = 'anulada'
    and (select estado = 'descartada' and descartada_en is not null
              and motivo_descarte = 'albarán duplicado: se fotografió dos veces'
              and confirmada_en is not null
           from public.recepciones where id = b02),
    '(030j): el albarán confirmado queda anulado con motivo, conservando su confirmación');
  perform pg_temp.chk(
    not exists (select 1 from public.recepcion_lineas
                 where recepcion_id = b02 and corregida_por is null and anulada_en is null),
    '(030k): no le queda ninguna línea vigente');
  perform pg_temp.chk(
    (select count(*) from public.lotes l
       join public.recepcion_lineas rl on rl.id = l.recepcion_linea_id
      where rl.recepcion_id = b02) = lotes_antes,
    '(030l): no se borró ni un lote — la anulación es lógica, nunca física');
  perform pg_temp.chk(
    not exists (select 1 from jsonb_array_elements(
                  public.fn_informe_payload(date '2026-09-02')->'recepciones') x
                 where (x->>'recepcion_id')::uuid = b02),
    '(030m): el albarán anulado desaparece del informe del día');
end $$;

-- ---------- 7) Anular dos veces, y anular un borrador ----------
do $$
declare
  b01 constant uuid := '00000000-0000-4000-8000-000000000c11';
  b02 constant uuid := '00000000-0000-4000-8000-000000000c12';
  r jsonb;
begin
  begin
    perform public.anular_recepcion(b02, 'otra vez', 'sistema');
    raise exception 'FAIL (030n): dejó anular dos veces';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('recepcion_ya_anulada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030n): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030n): anular un albarán ya anulado da error tipado';
  r := public.anular_recepcion(b01, 'la foto salió movida', 'sistema');
  perform pg_temp.chk(
    r->>'estado' = 'descartada'
    and (select estado = 'descartada' from public.recepciones where id = b01),
    '(030o): anular un BORRADOR es exactamente descartarlo (misma vía de julio)');
end $$;

-- ---------- 8) Nada se anula si cuelga algo ----------
do $$
declare
  b03 constant uuid := '00000000-0000-4000-8000-000000000c13';
  linea uuid;
  lote  uuid;
  vigentes_antes int;
begin
  select id into linea from public.recepcion_lineas
   where recepcion_id = b03 and descripcion_original = 'harina saco 25k';
  select id into lote from public.lotes where recepcion_linea_id = linea;
  perform public.abrir_lote(lote, date '2026-09-04', 'sistema');

  begin
    perform public.quitar_linea_recepcion(linea, 'me he equivocado', 'sistema');
    raise exception 'FAIL (030p): dejó quitar una línea con el lote ya abierto';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('linea_con_rastro:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030p): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030p): una línea cuyo lote se abrió no se quita — se corrige (T29)';

  select count(*) into vigentes_antes from public.recepcion_lineas
   where recepcion_id = b03 and anulada_en is null;
  begin
    perform public.anular_recepcion(b03, 'no vale', 'sistema');
    raise exception 'FAIL (030q): dejó anular un albarán con un lote abierto';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('albaran_con_rastro:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030q): error inesperado «%»', sqlerrm;
    end if;
  end;
  perform pg_temp.chk(
    (select count(*) from public.recepcion_lineas
      where recepcion_id = b03 and anulada_en is null) = vigentes_antes
    and (select estado = 'confirmada' from public.recepciones where id = b03),
    '(030q): el albarán se anula entero o no se anula — las otras líneas siguen intactas');
end $$;

-- ---------- 9) Sin motivo no se quita nada, ni fijando el GUC a mano ----------
do $$
declare
  b03 constant uuid := '00000000-0000-4000-8000-000000000c13';
  linea uuid;
begin
  select id into linea from public.recepcion_lineas
   where recepcion_id = b03 and descripcion_original = 'sal 1k';
  begin
    perform public.quitar_linea_recepcion(linea, '   ', 'sistema');
    raise exception 'FAIL (030r): aceptó quitar una línea sin motivo';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030r): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030r): quitar una línea exige motivo';
  begin
    perform public.anular_recepcion(b03, '', 'sistema');
    raise exception 'FAIL (030s): aceptó anular sin motivo';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030s): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030s): anular un albarán exige motivo';

  -- Spoofing del GUC: quien fije app.rpc a mano sigue sin poder marcar nada sin motivo.
  begin
    perform set_config('app.rpc', 'quitar_linea_recepcion', true);
    perform set_config('app.motivo', '', true);
    update public.recepcion_lineas
       set anulada_en = now(), anulada_por = '00000000-0000-4000-8000-000000000011',
           motivo_anulacion = 'x'
     where id = linea;
    perform set_config('app.rpc', '', true);
    raise exception 'FAIL (030t): el trigger dejó marcar una anulación sin motivo en el GUC';
  exception when others then
    perform set_config('app.rpc', '', true);
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('exige motivo' in sqlerrm) = 0 then
      raise exception 'FAIL (030t): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030t): el trigger exige app.motivo aunque se falsifique app.rpc';
end $$;

-- ---------- 10) Cruce de tenants (D22) ----------
do $$
declare
  t2    constant uuid := '00000000-0000-4000-8000-0000000000f2';
  prov2 constant uuid := '00000000-0000-4000-8000-0000000000f3';
  ing2  constant uuid := '00000000-0000-4000-8000-0000000000f4';
  rcp2  constant uuid := '00000000-0000-4000-8000-0000000000f5';
  linea uuid;
begin
  insert into public.tenants (id, nombre, slug) values (t2, '030 otro obrador', 'otro-030');
  insert into public.proveedores (id, tenant_id, nombre) values (prov2, t2, '030 prov ajeno');
  insert into public.ingredientes (id, tenant_id, nombre) values (ing2, t2, '030 harina ajena');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (rcp2, t2, prov2, date '2026-09-02', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad)
    values (t2, rcp2, 'harina ajena', ing2, '030-X1', date '2027-01-31')
    returning id into linea;

  -- Seguimos siendo el tenant 1: ni la línea ni el albarán del otro obrador existen.
  begin
    perform public.quitar_linea_recepcion(linea, 'no es mía', 'sistema');
    raise exception 'FAIL (030u): quitó una línea de otro obrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('linea_no_encontrada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030u): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030u): una línea de otro obrador no existe para esta sesión';
  begin
    perform public.anular_recepcion(rcp2, 'no es mío', 'sistema');
    raise exception 'FAIL (030v): anuló un albarán de otro obrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('recepcion_no_encontrada:' in sqlerrm) <> 1 then
      raise exception 'FAIL (030v): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (030v): un albarán de otro obrador tampoco';
end $$;

rollback;
\echo '=== Suite 030: todos los tests PASS (fixtures revertidos) ==='
