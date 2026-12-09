-- ============================================================
-- Suite de las VALIDACIONES DE FECHAS DE LOTE — migración 041
-- (20261023130000_validaciones_fechas_lote.sql).
--
-- Qué prueba, por regla y por RPC (abrir_lote, corregir_fechas_lote,
-- corregir_linea_recepcion):
--   · fecha_futura                — BLOQUEA (apertura y agotamiento).
--   · apertura_anterior_albaran   — no se usa antes de recibirlo.
--   · lote_solapado               — intervalos [apertura, agotamiento) del
--                                   mismo ingrediente; un lote nuevo PUEDE
--                                   empezar el día en que acaba el anterior.
--   · lo que NO cuenta como solape: lotes anulados, versiones corregidas,
--     lotes cerrados, lotes de otro ingrediente.
--   · lo que NO rompe: corregir un lote que YA estaba en un solape (los dos
--     que existen en producción) sin cambiarlo de ingrediente.
--   · (revisión de Rosi, 23-oct) anulados en corregir_fechas_lote (5), lote de
--     un solo día (6, criterio 2 de Nieves), día local en las fronteras de
--     medianoche y de los dos cambios de hora (7, criterio 8), fecha del albarán
--     en corregir_cabecera_recepcion (8, criterio 5) y permisos del validador (9).
--
-- Cada regla se prueba por las dos caras (rechaza lo malo y DEJA PASAR lo
-- bueno): un validador que solo rechaza puede estar rechazando todo.
-- Fixtures dentro de una transacción con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite validaciones de fechas de lote (041) ==='

begin;

select set_config('app.canal', 'sistema', true);
select set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;
create or replace function pg_temp.chk_error(sql text, codigo text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sql;
    raise exception 'FAIL %: no falló (se esperaba %)', msg, codigo;
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position(codigo || ':' in sqlerrm) <> 1 then
      raise exception 'FAIL %: error inesperado «%» (se esperaba %)', msg, sqlerrm, codigo;
    end if;
  end;
  raise notice 'PASS %', msg;
end $$;
-- Mensaje de un error (para comprobar que NOMBRA al rival).
create or replace function pg_temp.msg_error(sql text) returns text language plpgsql as $$
begin
  execute sql;
  return null;
exception when others then
  return sqlerrm;
end $$;

-- ---------- Fixtures ----------
-- Albarán del 2026-06-01 con líneas para: X (varios lotes), Y (otro ingrediente).
--  X1 agotado 06-10 → 06-20     X2 agotado 06-20 → 06-30 (empieza el día en que acaba X1)
--  X3, X4, X5 cerrados          X6 agotado 07-10 → 07-20 pero ANULADO (la línea se quitó)
--  Y1 agotado 06-12 → 06-18     (otro ingrediente: nunca debe contar para X)
-- Z y V con un SOLAPE PREEXISTENTE (como los dos de producción), 06-05→06-25 y 06-15→06-25.
--  Z se resuelve en el bloque 3; V se deja intacto para el bloque 4. W: ingrediente sin lotes.
--  Y3 cerrado (se abre en 1h).
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  ix constant uuid := '00000000-0000-4000-8000-000000000a01';
  iy constant uuid := '00000000-0000-4000-8000-000000000a02';
  iz constant uuid := '00000000-0000-4000-8000-000000000a03';
  rcp constant uuid := '00000000-0000-4000-8000-000000000a04';
  prov constant uuid := '00000000-0000-4000-8000-000000000a05';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values
    (ix, t1, '041 X'), (iy, t1, '041 Y'), (iz, t1, '041 Z'),
    ('00000000-0000-4000-8000-000000000a07', t1, '041 V'), ('00000000-0000-4000-8000-000000000a06', t1, '041 W');
  insert into public.proveedores (id, tenant_id, nombre) values (prov, t1, '041 prov');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg)
    values (rcp, t1, prov, date '2026-06-01', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
  select t1, rcp, v.n, v.ing, v.n, date '2027-12-31', 1, 'ud'
  from (values ('X1', ix), ('X2', ix), ('X3', ix), ('X4', ix), ('X5', ix), ('X6', ix),
               ('Y1', iy), ('Y3', iy), ('Z1', iz), ('Z2', iz),
               ('V1', '00000000-0000-4000-8000-000000000a07'::uuid), ('V2', '00000000-0000-4000-8000-000000000a07'::uuid)) v(n, ing);
  perform set_config('app.rpc', 'confirmar_recepcion', true);
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = javi,
         canal_confirmacion = 'sistema'
   where id = rcp;
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura, fecha_agotamiento)
  select v.id, t1, v.ing,
         (select rl.id from public.recepcion_lineas rl
           where rl.recepcion_id = rcp and rl.n_lote = v.n limit 1),
         v.n, date '2027-12-31', v.est::public.estado_lote, v.ap, v.ag
  from (values
    ('00000000-0000-4000-8000-000000000b01'::uuid, ix, 'X1', 'agotado', date '2026-06-10', date '2026-06-20'),
    ('00000000-0000-4000-8000-000000000b02'::uuid, ix, 'X2', 'agotado', date '2026-06-20', date '2026-06-30'),
    ('00000000-0000-4000-8000-000000000b03'::uuid, ix, 'X3', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000b04'::uuid, ix, 'X4', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000b05'::uuid, ix, 'X5', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000b06'::uuid, ix, 'X6', 'agotado', date '2026-07-10', date '2026-07-20'),
    ('00000000-0000-4000-8000-000000000b07'::uuid, iy, 'Y1', 'agotado', date '2026-06-12', date '2026-06-18'),
    ('00000000-0000-4000-8000-000000000b08'::uuid, iz, 'Z1', 'agotado', date '2026-06-05', date '2026-06-25'),
    ('00000000-0000-4000-8000-000000000b09'::uuid, iz, 'Z2', 'agotado', date '2026-06-15', date '2026-06-25'),
    ('00000000-0000-4000-8000-000000000b0a'::uuid, iy, 'Y3', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000b0b'::uuid, '00000000-0000-4000-8000-000000000a07'::uuid, 'V1', 'agotado', date '2026-06-05', date '2026-06-25'),
    ('00000000-0000-4000-8000-000000000b0c'::uuid, '00000000-0000-4000-8000-000000000a07'::uuid, 'V2', 'agotado', date '2026-06-15', date '2026-06-25')
  ) v(id, ing, n, est, ap, ag);
  -- X6 «anulado»: su línea se quitó del albarán.
  perform set_config('app.rpc', 'quitar_linea_recepcion', true);
  perform set_config('app.motivo', 'fixture 041', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = javi, motivo_anulacion = 'fixture 041'
   where recepcion_id = rcp and n_lote = 'X6';
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
end $$;

-- ================= abrir_lote =================
-- Fecha futura (bloquea; no es un aviso).
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000b03', public.fn_hoy_local() + 1, 'sistema')$$,
  'fecha_futura', '(041-1a): abrir con fecha de mañana, rechazado');
-- Apertura anterior al albarán (06-01).
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000b03', date '2026-05-30', 'sistema')$$,
  'apertura_anterior_albaran', '(041-1b): abrir antes de la fecha del albarán, rechazado');
-- Solape: dentro de X1 (06-10 → 06-20).
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000b03', date '2026-06-15', 'sistema')$$,
  'lote_solapado', '(041-1c): abrir en mitad de un lote ya usado, rechazado');
select pg_temp.chk(
  pg_temp.msg_error($$select public.abrir_lote('00000000-0000-4000-8000-000000000b03', date '2026-06-15', 'sistema')$$) like '%X1%',
  '(041-1d): el mensaje NOMBRA el lote con el que se pisa');
-- Abierto = sin fin: abrir el 06-05 pisaría también a X1 y X2, que empiezan después.
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000b03', date '2026-06-05', 'sistema')$$,
  'lote_solapado', '(041-1e): un lote abierto no tiene fin: pisa a los que empiezan DESPUÉS');
-- No cuentan: el anulado (X6, 07-10 → 07-20) ni otro ingrediente (Y1).
-- Abrir X3 el 07-12 queda libre porque X6 está anulado; y se aísla de Y1.
do $$
declare r jsonb;
begin
  r := public.abrir_lote('00000000-0000-4000-8000-000000000b03', date '2026-07-12', 'sistema');
  perform pg_temp.chk(
    (select estado = 'abierto' and fecha_apertura = date '2026-07-12'
       from public.lotes where id = '00000000-0000-4000-8000-000000000b03'),
    '(041-1f): un lote ANULADO no cuenta como solape (X6 07-10→07-20)');
end $$;
-- Mismo día: X4 puede abrirse el mismo día 07-12 en que acaba el relevo X3
-- (X3 queda 07-12 → 07-12, intervalo vacío).
do $$
begin
  perform public.abrir_lote('00000000-0000-4000-8000-000000000b04', date '2026-07-12', 'sistema');
  perform pg_temp.chk(
    (select estado = 'abierto' from public.lotes where id = '00000000-0000-4000-8000-000000000b04')
    and (select estado = 'agotado' and fecha_agotamiento = date '2026-07-12'
           from public.lotes where id = '00000000-0000-4000-8000-000000000b03'),
    '(041-1g): un lote nuevo PUEDE empezar el día en que se agota el anterior (relevo)');
end $$;
-- Un lote de OTRO ingrediente en las mismas fechas no cuenta. El 19-jun es
-- «en pleno X1» (X1 = 06-10 → 06-20) y no pisa a ningún lote de Y (Y1 acaba el
-- 06-18). La versión anterior abría el 30-jun, que NO está dentro de ningún lote
-- de X (X2 acaba el 06-30 y el intervalo es semiabierto), así que no probaba lo
-- que decía su descripción.
select pg_temp.chk(
  (select (public.abrir_lote('00000000-0000-4000-8000-000000000b0a', date '2026-06-19', 'sistema')) is not null)
  and exists (select 1 from public.lotes x
               where x.ingrediente_id = '00000000-0000-4000-8000-000000000a01'
                 and x.fecha_apertura <= date '2026-06-19'
                 and coalesce(x.fecha_agotamiento, 'infinity') > date '2026-06-19'),
  '(041-1h): lotes de otro ingrediente no cuentan (Y abre el 19-jun, en pleno X1, y no choca con X)');

-- ================= corregir_fechas_lote =================
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      date '2026-06-02', public.fn_hoy_local() + 3, 'agotamiento en el futuro', 'sistema')$$,
  'fecha_futura', '(041-2a): agotamiento en el futuro, rechazado');
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      public.fn_hoy_local() + 1, public.fn_hoy_local() + 2, 'apertura en el futuro', 'sistema')$$,
  'fecha_futura', '(041-2b): apertura en el futuro, rechazada');
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      date '2026-05-31', date '2026-06-02', 'antes de recibirlo', 'sistema')$$,
  'apertura_anterior_albaran', '(041-2c): apertura anterior al albarán, rechazada');
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      date '2026-06-18', date '2026-06-22', 'pisa a X1 y X2', 'sistema')$$,
  'lote_solapado', '(041-2d): fechas que pisan a otro lote, rechazadas');
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      date '2026-06-10', date '2026-06-20', 'exactamente igual que X1', 'sistema')$$,
  'lote_solapado', '(041-2e): intervalo idéntico al de otro lote, rechazado');
-- Y lo bueno: pegado a X2 (acaba 06-30) → empieza el 06-30; y entre X2 y el relevo.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      date '2026-06-30', date '2026-07-05', 'justo después de X2', 'sistema')) is not null),
  '(041-2f): empezar el mismo día en que acaba otro lote es válido');
-- Un lote cerrado (apertura null) no se valida: dejarlo cerrado siempre se puede.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b05',
      null, null, 'lo dejo sin abrir', 'sistema')) is not null),
  '(041-2g): quitar las fechas (volver a cerrado) no se valida');
-- Un lote de otro ingrediente con fechas dentro de X no choca.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b07',
      date '2026-06-12', date '2026-06-18', 'mismas fechas de X1 pero ingrediente Y', 'sistema')) is not null),
  '(041-2h): las mismas fechas en OTRO ingrediente son válidas');

-- ================= solapes PREEXISTENTES (Z1 06-05→06-25, Z2 06-15→06-25) =================
-- Resolver uno de los dos: fecha nueva que ya no pisa → pasa. Que siga pisando → no.
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b09',
      date '2026-06-20', date '2026-06-25', 'sigue pisando a Z1', 'sistema')$$,
  'lote_solapado', '(041-3a): corregir uno de los dos lotes solapados a fechas que SIGUEN pisando, rechazado');
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000b09',
      date '2026-06-25', date '2026-06-28', 'ya no pisa a Z1', 'sistema')) is not null),
  '(041-3b): corregir el lote a fechas que ya no pisan al otro, aceptado (así se limpian los dos de producción)');

-- ================= corregir_linea_recepcion =================
-- Sin cambiar de ingrediente NO se valida: V1 y V2 (ingrediente V) llegaron
-- solapados (INSERT directo, como en producción) y corregir el nº de lote de
-- uno de ellos tiene que seguir funcionando, o no habría forma de limpiarlos.
do $$
declare
  linea uuid;
  r jsonb;
begin
  select recepcion_linea_id into linea from public.lotes where id = '00000000-0000-4000-8000-000000000b0c';
  r := public.corregir_linea_recepcion(linea, 'el nº de lote estaba mal tecleado', null, 'V2-BIS', null, null, null, 'sistema');
  perform pg_temp.chk(
    (select n_lote = 'V2-BIS' and fecha_apertura = date '2026-06-15' and fecha_agotamiento = date '2026-06-25'
       from public.lotes where id = (r->>'lote_nuevo')::uuid),
    '(041-4a): corregir una línea SIN cambiar de ingrediente no se bloquea por un solape preexistente (y conserva las fechas)');
end $$;

-- Cambiando de ingrediente, el lote hereda su intervalo en otro ingrediente:
-- Y1 (06-12 → 06-18) movido a X pisaría a X1 (06-10 → 06-20): rechazado.
do $$
declare linea uuid;
begin
  select recepcion_linea_id into linea from public.lotes where id = '00000000-0000-4000-8000-000000000b07';
  perform pg_temp.chk_error(
    format($f$select public.corregir_linea_recepcion(%L, 'era harina X, no Y', %L, null, null, null, null, 'sistema')$f$,
           linea, '00000000-0000-4000-8000-000000000a01'),
    'lote_solapado', '(041-4b): cambiar de ingrediente a uno cuyo lote pisa el intervalo, rechazado');
  perform pg_temp.chk(
    (select ingrediente_id = '00000000-0000-4000-8000-000000000a02' and corregido_por is null
       from public.lotes where id = '00000000-0000-4000-8000-000000000b07'),
    '(041-4c): el rechazo no dejó nada a medias (el lote sigue en su ingrediente y vigente)');
  -- Mudarlo a un ingrediente SIN lotes (W) sí se puede.
  perform public.corregir_linea_recepcion(linea, 'era el ingrediente W, no Y', '00000000-0000-4000-8000-000000000a06', null, null, null, null, 'sistema');
  perform pg_temp.chk(
    exists (select 1 from public.lotes
             where ingrediente_id = '00000000-0000-4000-8000-000000000a06'
               and corregido_por is null and fecha_apertura = date '2026-06-12'
               and fecha_agotamiento = date '2026-06-18'),
    '(041-4d): mudar el lote a un ingrediente sin solape es válido y conserva sus fechas');
end $$;

-- ======================================================================
-- Fixtures 2 (revisión de Rosi, 23-oct): anulados, mismo día, cabecera.
--   U : albarán 06-01.  U1 agotado 06-10→06-20 ANULADO (línea quitada) ·
--       U2, U4 cerrados · U3 cerrado y ANULADO.
--   Q : albarán 06-01.  Q1 agotado 06-10→06-20 · Q2, Q3, Q4 cerrados.
--   T : albarán 06-10.  T1 agotado 06-15→06-18 · T2 cerrado ·
--       T3 agotado 06-11→06-13 ANULADO.
--   R : albarán 06-01 sin lotes (para la fecha futura de la cabecera).
-- ======================================================================
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  javi constant uuid := '00000000-0000-4000-8000-000000000011';
  prov constant uuid := '00000000-0000-4000-8000-000000000a05';
  iu constant uuid := '00000000-0000-4000-8000-000000000a21';
  iq constant uuid := '00000000-0000-4000-8000-000000000a22';
  it constant uuid := '00000000-0000-4000-8000-000000000a23';
  r_uq constant uuid := '00000000-0000-4000-8000-000000000a31';
  r_t constant uuid := '00000000-0000-4000-8000-000000000a32';
  r_r constant uuid := '00000000-0000-4000-8000-000000000a33';
begin
  insert into public.ingredientes (id, tenant_id, nombre) values
    (iu, t1, '041 U'), (iq, t1, '041 Q'), (it, t1, '041 T');
  insert into public.recepciones (id, tenant_id, proveedor_id, fecha, check_etiquetado_sg) values
    (r_uq, t1, prov, date '2026-06-01', true),
    (r_t,  t1, prov, date '2026-06-10', true),
    (r_r,  t1, prov, date '2026-06-01', true);
  insert into public.recepcion_lineas (tenant_id, recepcion_id, descripcion_original,
                                       ingrediente_id, n_lote, caducidad, cantidad, unidad)
  select t1, v.rcp, v.n, v.ing, v.n, date '2027-12-31', 1, 'ud'
  from (values
    ('U1', iu, r_uq), ('U2', iu, r_uq), ('U3', iu, r_uq), ('U4', iu, r_uq),
    ('Q1', iq, r_uq), ('Q2', iq, r_uq), ('Q3', iq, r_uq), ('Q4', iq, r_uq),
    ('T1', it, r_t), ('T2', it, r_t), ('T3', it, r_t),
    ('R1', iq, r_r)) v(n, ing, rcp);
  perform set_config('app.rpc', 'confirmar_recepcion', true);
  update public.recepciones
     set estado = 'confirmada', confirmada_en = now(), confirmada_por = javi,
         canal_confirmacion = 'sistema'
   where id in (r_uq, r_t, r_r);
  insert into public.lotes (id, tenant_id, ingrediente_id, recepcion_linea_id, n_lote,
                            caducidad, estado, fecha_apertura, fecha_agotamiento)
  select v.id, t1, v.ing,
         (select rl.id from public.recepcion_lineas rl
           where rl.recepcion_id = v.rcp and rl.n_lote = v.n limit 1),
         v.n, date '2027-12-31', v.est::public.estado_lote, v.ap, v.ag
  from (values
    ('00000000-0000-4000-8000-000000000c01'::uuid, iu, r_uq, 'U1', 'agotado', date '2026-06-10', date '2026-06-20'),
    ('00000000-0000-4000-8000-000000000c02'::uuid, iu, r_uq, 'U2', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c03'::uuid, iu, r_uq, 'U3', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c04'::uuid, iu, r_uq, 'U4', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c11'::uuid, iq, r_uq, 'Q1', 'agotado', date '2026-06-10', date '2026-06-20'),
    ('00000000-0000-4000-8000-000000000c12'::uuid, iq, r_uq, 'Q2', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c13'::uuid, iq, r_uq, 'Q3', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c14'::uuid, iq, r_uq, 'Q4', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c21'::uuid, it, r_t, 'T1', 'agotado', date '2026-06-15', date '2026-06-18'),
    ('00000000-0000-4000-8000-000000000c22'::uuid, it, r_t, 'T2', 'cerrado', null::date, null::date),
    ('00000000-0000-4000-8000-000000000c23'::uuid, it, r_t, 'T3', 'agotado', date '2026-06-11', date '2026-06-13')
  ) v(id, ing, rcp, n, est, ap, ag);
  -- Anulados: se quitan las líneas U1, U3 y T3.
  perform set_config('app.rpc', 'quitar_linea_recepcion', true);
  perform set_config('app.motivo', 'fixture 041 (2)', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = javi, motivo_anulacion = 'fixture 041 (2)'
   where (recepcion_id = r_uq and n_lote in ('U1', 'U3')) or (recepcion_id = r_t and n_lote = 'T3');
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);
end $$;

-- ================= ANULADOS en corregir_fechas_lote (revisión de Rosi) =================
-- Criterio: un lote de un producto que se quitó del albarán no ocupa intervalo
-- ni se puede resucitar.
-- U1 está anulado y ocupaba 06-10 → 06-20: U2 puede quedarse con fechas que lo pisan.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c02',
      date '2026-06-12', date '2026-06-18', 'dentro de un lote anulado', 'sistema')) is not null),
  '(041-5a): un lote ANULADO no cuenta como solape en corregir_fechas_lote');
-- Y a la inversa: darle fechas a un lote anulado se rechaza (lote_anulado, 030),
-- tenga o no tenga rival.
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c03',
      date '2026-07-01', date '2026-07-02', 'resucitar un anulado', 'sistema')$$,
  'lote_anulado', '(041-5b): no se le pueden poner fechas a un lote anulado');
select pg_temp.chk_error(
  $$select public.abrir_lote('00000000-0000-4000-8000-000000000c03', date '2026-07-01', 'sistema')$$,
  'lote_anulado', '(041-5c): y abrir un lote anulado tampoco');
-- Dejar un anulado sin fechas (cerrado) no es resucitarlo: no se valida ni se rechaza.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c03',
      null, null, 'sigue cerrado', 'sistema')) is not null),
  '(041-5d): dejar un lote anulado cerrado (sin fechas) no se bloquea');

-- ================= I1: lote abierto y agotado el MISMO DÍA (criterio 2 de Nieves) =================
-- `daterange(d, d, '[)')` es vacío y `&&` nunca lo ve; ese día se usó igual.
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c12',
      date '2026-06-15', date '2026-06-15', 'un día dentro de Q1', 'sistema')$$,
  'lote_solapado', '(041-6a): abrir y agotar el mismo día DENTRO de otro lote se rechaza');
select pg_temp.chk(
  pg_temp.msg_error($$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c12',
      date '2026-06-15', date '2026-06-15', 'un día dentro de Q1', 'sistema')$$) like '%Q1%',
  '(041-6b): el mensaje nombra el lote que cubre ese día');
-- Pegado al borde NO es «por dentro»: Q1 empieza el 06-10 (relevo) y acaba el 06-20.
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c12',
      date '2026-06-10', date '2026-06-10', 'un día pegado al inicio de Q1', 'sistema')) is not null),
  '(041-6c): un lote de un día pegado al borde de otro (el día en que empieza) es válido');
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c13',
      date '2026-06-20', date '2026-06-20', 'un día pegado al final de Q1', 'sistema')) is not null),
  '(041-6d): ... y el día en que acaba también');
-- Al revés: ya existe un lote de un solo día (Q3 el 06-20); un rango nuevo que
-- lo contiene por dentro se rechaza, pegado a su borde se acepta.
select pg_temp.chk_error(
  $$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c14',
      date '2026-06-19', date '2026-06-23', 'contiene el día de Q3', 'sistema')$$,
  'lote_solapado', '(041-6e): un rango que CONTIENE un lote de un solo día se rechaza');
select pg_temp.chk(
  (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c14',
      date '2026-06-20', date '2026-06-23', 'empieza el día de Q3', 'sistema')) is not null),
  '(041-6f): ... pero empezar el mismo día en que está ese lote de un solo día es válido');

-- ================= I2: el día local en las fronteras (criterio 8 de Nieves) =================
-- Verano (CEST, UTC+2): medianoche de Madrid = 22:00 UTC.
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-07-15 21:59:59+00') = date '2026-07-15',
  '(041-7a): 21:59:59 UTC en verano sigue siendo el mismo día en Madrid');
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-07-15 22:00:00+00') = date '2026-07-16',
  '(041-7b): 22:00:00 UTC en verano ya es el día siguiente en Madrid');
-- Invierno (CET, UTC+1): medianoche de Madrid = 23:00 UTC.
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-01-15 22:59:59+00') = date '2026-01-15',
  '(041-7c): 22:59:59 UTC en invierno sigue siendo el mismo día en Madrid');
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-01-15 23:00:00+00') = date '2026-01-16',
  '(041-7d): 23:00:00 UTC en invierno ya es el día siguiente en Madrid');
-- Cambio de hora de octubre (25-oct-2026, a las 01:00 UTC se pasa de CEST a CET).
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-10-24 21:59:59+00') = date '2026-10-24'
                and public.fn_dia_local(timestamptz '2026-10-24 22:00:00+00') = date '2026-10-25',
  '(041-7e): la noche del 24 al 25-oct sigue en horario de verano (frontera a las 22:00 UTC)');
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-10-25 00:30:00+00') = date '2026-10-25'
                and public.fn_dia_local(timestamptz '2026-10-25 01:30:00+00') = date '2026-10-25',
  '(041-7f): las dos 02:30 locales del día del cambio caen en el 25-oct');
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-10-25 22:59:59+00') = date '2026-10-25'
                and public.fn_dia_local(timestamptz '2026-10-25 23:00:00+00') = date '2026-10-26',
  '(041-7g): tras el cambio la frontera pasa a las 23:00 UTC (el 25-oct dura 25 horas)');
-- Cambio de hora de marzo (29-mar-2026, a las 01:00 UTC se pasa de CET a CEST).
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-03-28 22:59:59+00') = date '2026-03-28'
                and public.fn_dia_local(timestamptz '2026-03-28 23:00:00+00') = date '2026-03-29',
  '(041-7h): la noche del 28 al 29-mar sigue en horario de invierno (frontera a las 23:00 UTC)');
select pg_temp.chk(public.fn_dia_local(timestamptz '2026-03-29 21:59:59+00') = date '2026-03-29'
                and public.fn_dia_local(timestamptz '2026-03-29 22:00:00+00') = date '2026-03-30',
  '(041-7i): tras el cambio de marzo la frontera vuelve a las 22:00 UTC (el 29-mar dura 23 horas)');
-- fn_hoy_local() = fn_dia_local(now()) y NO depende de la zona de la SESIÓN
-- (current_date sí). Con dos zonas extremas, al menos una da un current_date
-- distinto del día de Madrid a cualquier hora: una regresión a current_date
-- rompe esto.
do $$
declare
  zona_original text := current_setting('TimeZone');
  madrid date := (now() at time zone 'Europe/Madrid')::date;
  distinto int := 0;
  z text;
begin
  perform pg_temp.chk(public.fn_hoy_local() = public.fn_dia_local(now()) and public.fn_hoy_local() = madrid,
    '(041-7j): fn_hoy_local() es fn_dia_local(now()) y es el día de Madrid');
  foreach z in array array['Etc/GMT+12', 'Pacific/Kiritimati'] loop
    perform set_config('TimeZone', z, true);
    if current_date <> madrid then distinto := distinto + 1; end if;
    perform pg_temp.chk(public.fn_hoy_local() = madrid,
      format('(041-7k): con la sesión en %s, fn_hoy_local() sigue siendo el día de Madrid', z));
  end loop;
  perform set_config('TimeZone', zona_original, true);
  perform pg_temp.chk(distinto >= 1,
    '(041-7l): el test discrimina: en alguna zona extrema current_date ≠ día de Madrid');
end $$;
-- Y las RPC usan ese «hoy», no el de la sesión: hoy de Madrid se acepta y
-- mañana se rechaza con la sesión en cualquiera de las dos zonas extremas.
do $$
declare
  zona_original text := current_setting('TimeZone');
  z text;
  hoy date := public.fn_hoy_local();
begin
  foreach z in array array['Etc/GMT+12', 'Pacific/Kiritimati'] loop
    perform set_config('TimeZone', z, true);
    perform pg_temp.chk_error(
      format($f$select public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c04', %L, null, 'mañana', 'sistema')$f$, hoy + 1),
      'fecha_futura', format('(041-7m): mañana de Madrid es futuro aunque la sesión esté en %s', z));
    perform pg_temp.chk(
      (select (public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c04', hoy, null, 'hoy', 'sistema')) is not null),
      format('(041-7n): hoy de Madrid se acepta aunque la sesión esté en %s', z));
    perform public.corregir_fechas_lote('00000000-0000-4000-8000-000000000c04', null, null, 'vuelve a cerrado', 'sistema');
  end loop;
  perform set_config('TimeZone', zona_original, true);
end $$;

-- ================= B1: la fecha del albarán (criterio 5 de Nieves) =================
-- Albarán T: 06-10, con T1 abierto el 06-15 (vigente), T2 cerrado y T3 anulado
-- (abierto el 06-11, que NO debe contar).
select pg_temp.chk_error(
  $$select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'fecha mal tecleada',
      null, public.fn_hoy_local() + 1, null, null, 'sistema')$$,
  'fecha_futura', '(041-8a): la fecha del albarán no puede ser de mañana');
select pg_temp.chk_error(
  $$select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'fecha mal tecleada',
      null, date '2026-06-16', null, null, 'sistema')$$,
  'apertura_anterior_albaran', '(041-8b): no se puede mover el albarán a después de la apertura de uno de sus lotes');
select pg_temp.chk(
  pg_temp.msg_error($$select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'fecha mal tecleada',
      null, date '2026-06-16', null, null, 'sistema')$$) like '%T1%'
  and pg_temp.msg_error($$select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'fecha mal tecleada',
      null, date '2026-06-16', null, null, 'sistema')$$) like '%15-06-2026%'
  and pg_temp.msg_error($$select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'fecha mal tecleada',
      null, date '2026-06-16', null, null, 'sistema')$$) not like '%T3%',
  '(041-8c): el mensaje nombra el lote vigente (T1) con la fecha en DD-MM-YYYY, y no el anulado (T3, que se abrió antes)');
select pg_temp.chk(
  (select fecha = date '2026-06-10' from public.recepciones where id = '00000000-0000-4000-8000-000000000a32'),
  '(041-8d): el rechazo no cambió nada (el albarán sigue en su fecha)');
-- Lo bueno: hasta el mismo día de la apertura (no es «anterior»), y hacia atrás.
select public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'el albarán llegó el 15',
      null, date '2026-06-15', null, null, 'sistema');
select pg_temp.chk(
  (select fecha = date '2026-06-15' from public.recepciones where id = '00000000-0000-4000-8000-000000000a32'),
  '(041-8e): el albarán puede pasar al mismo día en que se abre su lote');
select pg_temp.chk(
  (select (public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'en realidad llegó el 5',
      null, date '2026-06-05', null, null, 'sistema')) is not null),
  '(041-8f): moverlo hacia atrás es válido');
-- Sin lotes con apertura (R1 está cerrado) la fecha solo está limitada por «hoy»:
-- hoy se acepta, mañana no.
select pg_temp.chk(
  (select (public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a33', 'llegó hoy',
      null, public.fn_hoy_local(), null, null, 'sistema')) is not null),
  '(041-8g): la fecha de hoy se acepta (sin lotes abiertos)');
-- Si la fecha NO cambia, corregir otro campo no se bloquea por ella (aquí T1 se
-- abre el 06-15 y el albarán se dejó a 06-15; se corrige solo el etiquetado).
select pg_temp.chk(
  (select (public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'etiquetado sin comprobar',
      null, null, false, 'sin etiqueta', 'sistema')) is not null),
  '(041-8h): corregir otro campo sin cambiar la fecha no se bloquea');
-- Un lote cerrado (T2) no cuenta: T1 se anula... se comprueba con un albarán donde
-- solo hay un cerrado y un anulado, R: ya cubierto en 8g. Aquí, el anulado:
-- T3 (anulado, apertura 06-11) no frena mover el albarán a 06-14, que sí es
-- posterior a su apertura y anterior a la de T1.
select pg_temp.chk(
  (select (public.corregir_cabecera_recepcion('00000000-0000-4000-8000-000000000a32', 'llegó el 14',
      null, date '2026-06-14', null, null, 'sistema')) is not null),
  '(041-8i): un lote anulado (T3, abierto antes) no impide mover el albarán');

-- ================= permisos: el validador ya no es SECURITY DEFINER =================
-- Un usuario real (rol authenticated) usa las RPC y la validación corre; pero
-- no puede llamar al validador directamente.
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  u1 constant uuid := '00000000-0000-4000-8000-0000000dd001';
  pf1 constant uuid := '00000000-0000-4000-8000-0000000dd101';
  err text;
begin
  insert into auth.users (id, email) values (u1, '041-perm@test') on conflict do nothing;
  insert into public.perfiles (id, tenant_id, user_id, nombre, rol, activo) values (pf1, t1, u1, '041 permisos', 'admin', true);
  perform set_config('app.tenant_id', '', true);
  perform set_config('app.perfil_id', '', true);
  perform set_config('app.canal', '', true);
  perform set_config('request.jwt.claim.sub', u1::text, true);
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  set local role authenticated;
  -- U4 (cerrado, ingrediente U) abierto el 06-15: pisa a U2 (06-12 → 06-18).
  begin
    perform public.abrir_lote('00000000-0000-4000-8000-000000000c04', date '2026-06-15', 'web');
    reset role;
    raise exception 'FAIL (041-9a): el usuario autenticado pudo abrir un lote que pisa a otro';
  exception when others then
    reset role;
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('lote_solapado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (041-9a): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (041-9a): como usuario autenticado, la validación corre dentro de la RPC (INVOKER anidado en DEFINER) y rechaza el solape';
  -- Y una apertura válida sí pasa con el mismo rol.
  set local role authenticated;
  perform public.abrir_lote('00000000-0000-4000-8000-000000000c04', date '2026-06-21', 'web');
  reset role;
  perform pg_temp.chk(
    (select estado = 'abierto' from public.lotes where id = '00000000-0000-4000-8000-000000000c04'),
    '(041-9b): y una apertura válida pasa con el mismo rol (sin permission denied en el validador)');
  -- El validador, directamente, no.
  set local role authenticated;
  begin
    perform public.fn_validar_fechas_lote('00000000-0000-4000-8000-000000000c04',
      '00000000-0000-4000-8000-000000000a21', date '2026-06-30', null, null, null);
    reset role;
    raise exception 'FAIL (041-9c): authenticated pudo llamar al validador';
  exception when insufficient_privilege then
    reset role;
  end;
  raise notice 'PASS (041-9c): el validador no es llamable directamente por authenticated';
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('app.tenant_id', t1::text, true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  perform set_config('app.canal', 'sistema', true);
end $$;

rollback;
\echo '=== Suite validaciones de fechas de lote (041): todos los tests PASS (fixtures revertidos) ==='
