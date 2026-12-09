-- ============================================================
-- Suite de controles diarios APPCC (migración 028).
-- Petición de Elena: temperaturas de nevera y arcón + cloro del agua, por día.
--
-- Lo que se prueba es lo que hace que estos apuntes valgan ante el inspector:
--   · se anotan de una vez y no se duplican;
--   · un hueco es un hueco (nunca un 0 inventado);
--   · NADIE puede pisarlos ni borrarlos — ni con SQL directo;
--   · corregir deja las dos versiones y el motivo, y el audit lo recoge;
--   · el aislamiento por obrador se comprueba a mano en la RPC (D22).
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite registros APPCC (028) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- Valor vigente de un control en un día: la fila a la que nadie apunta.
-- Lleva tenant explícito porque la suite corre como superusuario, sin RLS: sin
-- filtrar, el apunte del obrador B de (f) se mezclaría con el de Vynia.
create or replace function pg_temp.vigente(
  f date, tp text,
  t uuid default '00000000-0000-4000-8000-000000000001') returns numeric language sql as $$
  select r.valor from public.registros_appcc r
   where r.tenant_id = t and r.fecha = f and r.tipo = tp::public.tipo_registro_appcc
     and not exists (select 1 from public.registros_appcc c where c.corrige_a = r.id)
$$;

-- Cuántas filas hay de un control en un día, EN VYNIA (versiones incluidas).
create or replace function pg_temp.cuantos(f date, tp text) returns bigint language sql as $$
  select count(*) from public.registros_appcc
   where tenant_id = '00000000-0000-4000-8000-000000000001'
     and fecha = f and tipo = tp::public.tipo_registro_appcc
$$;

-- ---------- (a) los tres controles del día, en una llamada ----------
do $$
declare r jsonb; hoy date := public.fn_hoy_local();
begin
  r := public.registrar_appcc(
        '{"temperatura_nevera": 4.5, "temperatura_arcon": -19.5, "cloro_agua": 0.6}'::jsonb,
        null, 'Todo correcto', 'sistema');
  perform pg_temp.chk(jsonb_array_length(r->'registros') = 3 and (r->>'fecha')::date = hoy,
    '(a1): los tres controles se anotan en una sola confirmación, con fecha de hoy');
  perform pg_temp.chk(pg_temp.vigente(hoy, 'temperatura_nevera') = 4.5
                  and pg_temp.vigente(hoy, 'temperatura_arcon') = -19.5
                  and pg_temp.vigente(hoy, 'cloro_agua') = 0.6,
    '(a2): los tres valores quedan vigentes con su unidad propia (°C y ppm)');
  perform pg_temp.chk(pg_temp.cuantos(hoy, 'temperatura_vitrina') = 0,
    '(a3): la vitrina, que no se midió, queda como HUECO — no como cero inventado');
end $$;

-- ---------- (b) errores de entrada, dichos en español ----------
do $$
declare hoy date := public.fn_hoy_local();
begin
  begin
    perform public.registrar_appcc('{"temperatura_nevera": 5}'::jsonb, null, null, 'sistema');
    raise exception 'FAIL (b1): se pudo registrar dos veces el mismo control del mismo día';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('ya_registrado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (b1): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (b1): un control ya anotado no se re-registra; manda corregirlo';

  begin
    perform public.registrar_appcc('{"temperatura_nevera": 5}'::jsonb, hoy + 1, null, 'sistema');
    raise exception 'FAIL (b2): se aceptó un control de mañana';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('fecha_futura:' in sqlerrm) <> 1 then
      raise exception 'FAIL (b2): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (b2): no se registra un día que aún no ha llegado';

  begin
    perform public.registrar_appcc('{}'::jsonb, hoy - 1, null, 'sistema');
    raise exception 'FAIL (b3): se aceptó una confirmación vacía';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('sin_valores:' in sqlerrm) <> 1 then
      raise exception 'FAIL (b3): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (b3): confirmar sin escribir nada no crea un registro fantasma';

  begin
    perform public.registrar_appcc('{"temperatura_horno": 200}'::jsonb, hoy - 1, null, 'sistema');
    raise exception 'FAIL (b4): se aceptó un control que no existe';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('control_desconocido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (b4): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (b4): un control que no es de este obrador se rechaza por su nombre';

  -- Cota de cordura: 45 donde iba 4,5. NO es una cota de conformidad —
  -- (c2) comprueba que una lectura mala sí entra.
  begin
    perform public.registrar_appcc('{"cloro_agua": 45}'::jsonb, hoy - 1, null, 'sistema');
    raise exception 'FAIL (b5): se aceptó un cloro de 45 ppm (dedazo)';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%registros_appcc%' then
      raise exception 'FAIL (b5): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (b5): el dedazo evidente no entra (cota de cordura en BD)';
end $$;

-- ---------- (c) huecos explícitos y lecturas malas ----------
do $$
declare r jsonb; ayer date := public.fn_hoy_local() - 1;
begin
  r := public.registrar_appcc(
        '{"temperatura_nevera": 4.0, "temperatura_arcon": null, "cloro_agua": 0.5}'::jsonb,
        ayer, null, 'sistema');
  perform pg_temp.chk(jsonb_array_length(r->'registros') = 2
                  and pg_temp.vigente(ayer, 'temperatura_arcon') is null,
    '(c1): un control enviado en blanco NO se registra (restricción #4: nada inventado)');

  -- La app anota lo que marca el termómetro, no lo que debería marcar.
  r := public.registrar_appcc('{"temperatura_vitrina": 14.8}'::jsonb, ayer, 'La vitrina no enfriaba', 'sistema');
  perform pg_temp.chk(pg_temp.vigente(ayer, 'temperatura_vitrina') = 14.8,
    '(c2): una lectura FUERA de rango se registra tal cual — es justo la que importa');
end $$;

-- ---------- (d) inmutabilidad: nadie pisa ni borra un apunte ----------
do $$
declare uno uuid; hoy date := public.fn_hoy_local();
begin
  select id into uno from public.registros_appcc
   where tenant_id = '00000000-0000-4000-8000-000000000001'
     and fecha = hoy and tipo = 'cloro_agua';

  begin
    update public.registros_appcc set valor = 9 where id = uno;
    raise exception 'FAIL (d1): se pudo pisar un control con UPDATE directo';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%append-only%' then
      raise exception 'FAIL (d1): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (d1): UPDATE directo imposible (append-only, restricción #2)';

  begin
    delete from public.registros_appcc where id = uno;
    raise exception 'FAIL (d2): se pudo borrar un control';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%append-only%' then
      raise exception 'FAIL (d2): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (d2): DELETE imposible';

  begin
    insert into public.registros_appcc (tenant_id, fecha, tipo, valor, canal)
    values ('00000000-0000-4000-8000-000000000001', hoy - 2, 'cloro_agua', 0.4, 'sistema');
    raise exception 'FAIL (d3): se coló un apunte sin pasar por la RPC';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%inserción exclusiva%' then
      raise exception 'FAIL (d3): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (d3): INSERT directo imposible; solo registrar_appcc/corregir_appcc';
end $$;

-- ---------- (e) corrección: dos versiones, motivo y rastro ----------
do $$
declare
  uno uuid; r jsonb; hoy date := public.fn_hoy_local(); a jsonb;
begin
  select id into uno from public.registros_appcc
   where tenant_id = '00000000-0000-4000-8000-000000000001'
     and fecha = hoy and tipo = 'temperatura_nevera';

  begin
    perform public.corregir_appcc(uno, 3.0, '   ', 'sistema');
    raise exception 'FAIL (e1): se corrigió sin motivo';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('motivo_obligatorio:' in sqlerrm) <> 1 then
      raise exception 'FAIL (e1): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (e1): corregir sin motivo es imposible';

  r := public.corregir_appcc(uno, 3.0, 'Leí el termómetro de la vitrina por error', 'sistema');
  perform pg_temp.chk((r->>'valor_anterior')::numeric = 4.5 and (r->>'valor')::numeric = 3.0,
    '(e2): la corrección devuelve el valor anterior Y el nuevo');
  perform pg_temp.chk(pg_temp.vigente(hoy, 'temperatura_nevera') = 3.0
                  and exists (select 1 from public.registros_appcc where id = uno and valor = 4.5),
    '(e3): el vigente pasa a ser el corregido y el original SIGUE ENTERO en la tabla');
  perform pg_temp.chk(pg_temp.cuantos(hoy, 'temperatura_nevera') = 2,
    '(e4): quedan las dos versiones, no una');

  begin
    perform public.corregir_appcc(uno, 2.0, 'otra vez', 'sistema');
    raise exception 'FAIL (e5): se corrigió dos veces el mismo apunte (la cadena se ramificó)';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('registro_corregido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (e5): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (e5): un apunte se corrige una vez; lo siguiente corrige al vigente';

  select to_jsonb(al) into a from public.audit_log al
   where al.tabla = 'registros_appcc' and al.rpc = 'corregir_appcc'
   order by al.creado_en desc limit 1;
  perform pg_temp.chk(a is not null
                  and a->>'motivo' = 'Leí el termómetro de la vitrina por error'
                  and a->>'autor_perfil_id' = '00000000-0000-4000-8000-000000000011',
    '(e6): audit_log guarda quién corrigió, con qué RPC y por qué');
end $$;

-- ---------- (f) aislamiento por obrador (D22) ----------
do $$
declare
  tB constant uuid := '00000000-0000-4000-8000-0000000000b2';
  ajeno uuid; hoy date := public.fn_hoy_local();
begin
  insert into public.tenants (id, nombre, slug) values (tB, 'Obrador B', 'obrador-b');
  perform set_config('app.rpc', 'registrar_appcc', true);
  insert into public.registros_appcc (tenant_id, fecha, tipo, valor, canal)
  values (tB, hoy, 'cloro_agua', 0.7, 'sistema') returning id into ajeno;
  perform set_config('app.rpc', '', true);

  begin
    perform public.corregir_appcc(ajeno, 0.9, 'no debería poder', 'sistema');
    raise exception 'FAIL (f1): se corrigió el control de OTRO obrador';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('registro_no_encontrado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (f1): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (f1): un control de otro obrador no existe para esta sesión';

  -- Y el hueco de un obrador no lo tapa el registro del otro.
  perform pg_temp.chk(pg_temp.vigente(hoy, 'cloro_agua') = 0.6,
    '(f2): el vigente de Vynia no se contamina con el del obrador B');
end $$;

-- ---------- (g) RLS y grants con un usuario real (restricción #1 y D6) ----------
-- (f) prueba la comprobación de tenant DENTRO de la RPC. Esto prueba las otras
-- dos barreras: que la política RLS tapa las filas ajenas a un `authenticated`
-- de verdad, y que ese rol no tiene con qué escribir aunque se invente el GUC.
do $$
declare
  tB constant uuid := '00000000-0000-4000-8000-0000000000b2';
  uB constant uuid := '00000000-0000-4000-8000-00000000bbbb';
  pB constant uuid := '00000000-0000-4000-8000-00000000bb01';
  n int;
begin
  insert into auth.users (id) values (uB);
  insert into public.perfiles (id, tenant_id, nombre, rol, user_id)
  values (pB, tB, 'Operadora B', 'operadora', uB);

  -- Sin esto, current_tenant_id() preferiría el GUC de la fixture al JWT.
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);
  perform set_config('request.jwt.claim.sub', uB::text, true);

  set local role authenticated;
  select count(*) into n from public.registros_appcc where tenant_id <> tB;
  if n <> 0 then
    raise exception 'FAIL (g1): el obrador B ve % control(es) de Vynia', n;
  end if;
  select count(*) into n from public.registros_appcc;
  if n <> 1 then
    raise exception 'FAIL (g1): el obrador B ve % controles propios (esperaba 1)', n;
  end if;

  begin
    perform set_config('app.rpc', 'registrar_appcc', true);   -- GUC falsificado a mano
    insert into public.registros_appcc (tenant_id, fecha, tipo, valor, canal)
    values (tB, public.fn_hoy_local(), 'cloro_agua', 0.5, 'web');
    raise exception 'FAIL (g2): un authenticated escribió controles falsificando app.rpc';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%permission denied%' and sqlerrm not like '%permiso denegado%' then
      raise exception 'FAIL (g2): se paró por trigger, no por GRANT — «%»', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'PASS (g1): un usuario de otro obrador no ve ni un control de Vynia (RLS)';
  raise notice 'PASS (g2): y sin GRANT de escritura no escribe ni falsificando app.rpc (D6)';

  -- Y `anon` (sin sesión) no llega ni a intentarlo.
  set local role anon;
  begin
    perform public.registrar_appcc('{"cloro_agua": 0.5}'::jsonb, null, null, 'web');
    raise exception 'FAIL (g3): anon pudo ejecutar registrar_appcc';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if sqlerrm not like '%permission denied%' and sqlerrm not like '%permiso denegado%' then
      raise exception 'FAIL (g3): anon se paró por otra cosa que el GRANT — «%»', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'PASS (g3): anon no puede ejecutar las RPCs de controles';
end $$;

rollback;
\echo '=== registros APPCC OK ==='
