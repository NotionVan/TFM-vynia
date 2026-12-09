-- ============================================================
-- Suite de la API de borradores para extracción — 009 (E3: T34/T35 parcial)
-- Aceptaciones:
--   · srv_resolver_api_key: hash válido → tenant/perfil; revocada → error.
--   · Borradores de recepción y cierre creados solo por la superficie srv_*.
--   · srv_guardar_extraccion persiste el sobre SIEMPRE y materializa líneas
--     solo si la extracción es válida y legible; re-extracción regenera.
--   · La superficie es exclusiva de service_role (authenticated sin EXECUTE).
-- Fixtures con ROLLBACK final.
-- ============================================================

\set ON_ERROR_STOP on
\echo '=== Suite borradores + extracción (009) ==='

begin;

create or replace function pg_temp.chk(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL %', msg; end if;
  raise notice 'PASS %', msg;
end $$;

-- ---------- Fixtures ----------
do $$
declare t1 constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  perform set_config('app.canal', 'sistema', true);
  perform set_config('app.perfil_id', '00000000-0000-4000-8000-000000000011', true);
  perform set_config('app.tenant_id', t1::text, true);
  insert into public.api_keys (id, tenant_id, cliente, key_hash) values
    ('00000000-0000-4000-8000-000000000b01', t1, 'bot', encode(extensions.digest('clave-test-bot', 'sha256'), 'hex'));
  insert into public.identidades_telegram (tenant_id, perfil_id, telegram_user_id) values
    (t1, '00000000-0000-4000-8000-000000000012', 999111)
  on conflict (telegram_user_id) do nothing;
end $$;

-- ---------- srv_resolver_api_key ----------
do $$
declare r jsonb;
begin
  r := public.srv_resolver_api_key(
    encode(extensions.digest('clave-test-bot', 'sha256'), 'hex'), 999111);
  perform pg_temp.chk(
    (r->>'tenant_id')::uuid = '00000000-0000-4000-8000-000000000001'
    and (r->>'perfil_id')::uuid = '00000000-0000-4000-8000-000000000012'
    and r->>'cliente' = 'bot',
    '(009a): api_key válida + telegram conocido → tenant, perfil y cliente');
  begin
    perform public.srv_resolver_api_key('hash-que-no-existe');
    raise exception 'FAIL (009b): clave inexistente no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('api_key_invalida:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009b): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009b): api_key desconocida o revocada, rechazada';
  begin
    perform public.srv_resolver_api_key(
      encode(extensions.digest('clave-test-bot', 'sha256'), 'hex'), 123456789);
    raise exception 'FAIL (009c): telegram desconocido no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('telegram_desconocido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009c): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009c): telegram_user_id no dado de alta, rechazado';
end $$;

-- ---------- Borrador albarán + extracción con líneas ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r jsonb; rid uuid; sobre jsonb;
begin
  r := public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/albaran-test.jpg', 'bot');
  rid := (r->>'recepcion_id')::uuid;
  perform pg_temp.chk(
    (select estado = 'borrador' and foto_path = 'vynia/albaran-test.jpg'
       from public.recepciones where id = rid),
    '(009d): borrador de albarán creado con su única foto (P7)');

  begin
    perform public.srv_crear_borrador_recepcion(t1, tam, 'albaran', null, 'bot');
    raise exception 'FAIL (009e): albarán sin foto no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('foto_obligatoria:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009e): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009e): flujo albarán exige foto';

  sobre := jsonb_build_object(
    'extraccion', jsonb_build_object(
      'schema_version', 'albaran.v0', 'tipo_documento', 'albaran',
      'ilegible', false, 'motivo_ilegible', null,
      'cabecera', '{}'::jsonb,
      'lineas', jsonb_build_array(
        jsonb_build_object(
          'texto_original', 'HARINA PANIFICABLE 25KG L: H26-0611 CAD: 15/12/2026',
          'producto_texto', jsonb_build_object('valor','HARINA PANIFICABLE','confianza',0.96,'ilegible',false),
          'cantidad', jsonb_build_object('valor',25,'confianza',0.94,'ilegible',false),
          'unidad', jsonb_build_object('valor','kg','confianza',0.94,'ilegible',false),
          'numero_lote', jsonb_build_object('valor','H26-0611','confianza',0.92,'ilegible',false),
          'caducidad', jsonb_build_object('valor','2026-12-15','confianza',0.95,'ilegible',false)),
        jsonb_build_object(
          'texto_original', 'ALMIDON MAIZ 5KG L: [manchado]',
          'producto_texto', jsonb_build_object('valor','ALMIDON MAIZ','confianza',0.95,'ilegible',false),
          'cantidad', jsonb_build_object('valor',5,'confianza',0.93,'ilegible',false),
          'unidad', jsonb_build_object('valor','kg','confianza',0.93,'ilegible',false),
          'numero_lote', jsonb_build_object('valor',null,'confianza',0,'ilegible',true),
          'caducidad', jsonb_build_object('valor',null,'confianza',0,'ilegible',true)))),
    'metadatos', jsonb_build_object('modelo','claude-test','prompt_version','prompt-albaran.v1',
                                    'schema_version','albaran.v0','valida',true));
  r := public.srv_guardar_extraccion(t1, tam, 'recepcion', rid, sobre, 'bot');
  perform pg_temp.chk(
    (r->>'lineas')::int = 2
    and (select count(*) = 2 from public.recepcion_lineas where recepcion_id = rid)
    and (select n_lote = 'H26-0611' and caducidad = date '2026-12-15' and cantidad = 25
           from public.recepcion_lineas where recepcion_id = rid
          and descripcion_original like 'HARINA%')
    and (select n_lote is null and (confianza->'numero_lote')::numeric = 0
           from public.recepcion_lineas where recepcion_id = rid
          and descripcion_original like 'ALMIDON%'),
    '(009f): extracción válida materializa líneas; lo ilegible queda NULL, jamás inventado');
  perform pg_temp.chk(
    (select extraccion_bruta->'metadatos'->>'modelo' = 'claude-test'
        and modelo_version = 'claude-test' and prompt_version = 'prompt-albaran.v1'
       from public.recepciones where id = rid),
    '(009g): el sobre completo y las versiones quedan en la recepción');

  -- Re-extracción: regenera las líneas del borrador (sin duplicar)
  r := public.srv_guardar_extraccion(t1, tam, 'recepcion', rid, sobre, 'bot');
  perform pg_temp.chk(
    (select count(*) = 2 from public.recepcion_lineas where recepcion_id = rid),
    '(009h): re-extraer un borrador regenera las líneas, no las duplica');

  -- Extracción inválida: el bruto se guarda SIEMPRE, sin líneas
  r := public.srv_guardar_extraccion(t1, tam, 'recepcion', rid,
        jsonb_build_object('extraccion', jsonb_build_object('salida_no_json','blah'),
                           'metadatos', jsonb_build_object('modelo','claude-test',
                             'prompt_version','prompt-albaran.v1','valida',false)), 'bot');
  perform pg_temp.chk(
    (r->>'lineas')::int = 0
    and (select count(*) = 0 from public.recepcion_lineas where recepcion_id = rid)
    and (select (extraccion_bruta->'metadatos'->>'valida')::boolean = false
           from public.recepciones where id = rid),
    '(009i): extracción inválida → bruto persistido igualmente, cero líneas');
end $$;

-- ---------- Flujo Mercadona: contenedor + fotos ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r jsonb; rid uuid; fid uuid;
begin
  r := public.srv_crear_borrador_recepcion(t1, tam, 'ticket_mercadona', null, 'bot');
  rid := (r->>'recepcion_id')::uuid;
  r := public.srv_anadir_foto_mercadona(t1, tam, rid, 'ticket', 'vynia/tkt-1.jpg', 'bot');
  fid := (r->>'foto_id')::uuid;
  perform public.srv_anadir_foto_mercadona(t1, tam, rid, 'etiqueta', 'vynia/etq-1.jpg', 'bot');
  perform pg_temp.chk(
    (select count(*) = 2 from public.recepcion_fotos where recepcion_id = rid),
    '(009j): el borrador Mercadona acumula ticket + etiquetas en cualquier orden');
  begin
    perform public.srv_anadir_foto_mercadona(t1, tam, rid, 'ticket', 'vynia/tkt-2.jpg', 'bot');
    raise exception 'FAIL (009k): segundo ticket no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('ticket_duplicado:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009k): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009k): nunca dos tickets en un borrador (§10.4)';

  r := public.srv_guardar_extraccion(t1, tam, 'recepcion_foto', fid,
        jsonb_build_object('extraccion', jsonb_build_object('schema_version','ticket-mercadona.v0'),
                           'metadatos', jsonb_build_object('modelo','claude-test',
                             'prompt_version','prompt-ticket-mercadona.v1','valida',true)), 'bot');
  perform pg_temp.chk(
    (select extraccion->'extraccion'->>'schema_version' = 'ticket-mercadona.v0'
       from public.recepcion_fotos where id = fid),
    '(009l): la extracción por foto persiste en recepcion_fotos');
end $$;

-- ---------- 028 — El ticket materializa sus líneas (reporte de Elena) ----------
-- Sin esto el borrador Mercadona llega a la web sin una sola fila: ni campo de
-- producto ni de nº de lote, y confirmar_recepcion corta por «sin líneas».
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r jsonb; rid uuid; fid uuid; fetq uuid; ticket jsonb;
begin
  r := public.srv_crear_borrador_recepcion(t1, tam, 'ticket_mercadona', null, 'bot');
  rid := (r->>'recepcion_id')::uuid;
  fid := (public.srv_anadir_foto_mercadona(t1, tam, rid, 'ticket', 'vynia/tkt-lineas.jpg', 'bot')->>'foto_id')::uuid;
  fetq := (public.srv_anadir_foto_mercadona(t1, tam, rid, 'etiqueta', 'vynia/etq-lineas.jpg', 'bot')->>'foto_id')::uuid;

  ticket := jsonb_build_object(
    'extraccion', jsonb_build_object(
      'schema_version', 'ticket-mercadona.v0', 'tipo_documento', 'ticket_mercadona',
      'ilegible', false, 'motivo_ilegible', null,
      'cabecera', jsonb_build_object(
        'fecha', jsonb_build_object('valor','2026-09-09','confianza',0.97,'ilegible',false),
        'numero_documento', jsonb_build_object('valor','1234-567-890123','confianza',0.95,'ilegible',false)),
      'lineas', jsonb_build_array(
        jsonb_build_object(
          'texto_original', 'HUEVOS L DOCENA',
          'producto_texto', jsonb_build_object('valor','HUEVOS L DOCENA','confianza',0.96,'ilegible',false),
          'cantidad', jsonb_build_object('valor',1,'confianza',0.95,'ilegible',false),
          'unidad', jsonb_build_object('valor','ud','confianza',0.95,'ilegible',false)),
        jsonb_build_object(
          'texto_original', 'LECHE SIN LACTOSA 1L',
          'producto_texto', jsonb_build_object('valor','LECHE SIN LACTOSA','confianza',0.94,'ilegible',false),
          'cantidad', jsonb_build_object('valor',6,'confianza',0.93,'ilegible',false),
          'unidad', jsonb_build_object('valor','ud','confianza',0.93,'ilegible',false)))),
    'metadatos', jsonb_build_object('modelo','claude-test',
      'prompt_version','prompt-ticket-mercadona.v1','valida',true));

  r := public.srv_guardar_extraccion(t1, tam, 'recepcion_foto', fid, ticket, 'bot');
  perform pg_temp.chk(
    (r->>'lineas')::int = 2 and (r->>'recepcion_id')::uuid = rid
    and (select count(*) = 2 from public.recepcion_lineas where recepcion_id = rid),
    '(028a): el ticket materializa una línea por producto en el borrador');
  perform pg_temp.chk(
    (select n_lote is null and caducidad is null and cantidad = 6 and unidad = 'ud'
       from public.recepcion_lineas
      where recepcion_id = rid and descripcion_original = 'LECHE SIN LACTOSA 1L'),
    '(028b): el ticket no trae lote ni caducidad — quedan vacíos para teclearlos, jamás inventados');
  perform pg_temp.chk(
    (select (confianza->'producto_texto')::numeric = 0.94 and extraido->>'texto_original' = 'LECHE SIN LACTOSA 1L'
       from public.recepcion_lineas
      where recepcion_id = rid and descripcion_original = 'LECHE SIN LACTOSA 1L'),
    '(028c): confianza por campo y snapshot de lo extraído, como en el albarán');

  -- La etiqueta NO crea líneas (su fusión es T06 §10, servicio aparte).
  perform public.srv_guardar_extraccion(t1, tam, 'recepcion_foto', fetq,
    jsonb_build_object('extraccion', jsonb_build_object(
        'schema_version','etiqueta-mercadona.v0', 'ilegible', false,
        'lineas', jsonb_build_array(jsonb_build_object('texto_original','NO DEBE CREAR LINEA'))),
      'metadatos', jsonb_build_object('modelo','claude-test',
        'prompt_version','prompt-etiqueta-mercadona.v1','valida',true)), 'bot');
  perform pg_temp.chk(
    (select count(*) = 2 from public.recepcion_lineas where recepcion_id = rid),
    '(028d): una etiqueta no añade líneas al borrador');

  -- Lo que la persona teclea sobrevive a una re-extracción del ticket.
  update public.recepcion_lineas set n_lote = 'L-TECLEADO-A-MANO'
   where recepcion_id = rid and descripcion_original = 'HUEVOS L DOCENA';
  r := public.srv_guardar_extraccion(t1, tam, 'recepcion_foto', fid, ticket, 'bot');
  perform pg_temp.chk(
    (r->>'lineas')::int = 0
    and (select count(*) = 2 from public.recepcion_lineas where recepcion_id = rid)
    and (select n_lote = 'L-TECLEADO-A-MANO' from public.recepcion_lineas
          where recepcion_id = rid and descripcion_original = 'HUEVOS L DOCENA'),
    '(028e): re-extraer el ticket no duplica líneas ni borra lo ya tecleado');

  -- Ticket ilegible: cero líneas inventadas (mismo criterio que el albarán).
  declare rid2 uuid; fid2 uuid;
  begin
    rid2 := (public.srv_crear_borrador_recepcion(t1, tam, 'ticket_mercadona', null, 'bot')->>'recepcion_id')::uuid;
    fid2 := (public.srv_anadir_foto_mercadona(t1, tam, rid2, 'ticket', 'vynia/tkt-borroso.jpg', 'bot')->>'foto_id')::uuid;
    r := public.srv_guardar_extraccion(t1, tam, 'recepcion_foto', fid2,
      jsonb_build_object('extraccion', jsonb_build_object(
          'schema_version','ticket-mercadona.v0', 'ilegible', true,
          'motivo_ilegible','borrosa', 'lineas', '[]'::jsonb),
        'metadatos', jsonb_build_object('modelo','claude-test',
          'prompt_version','prompt-ticket-mercadona.v1','valida',true)), 'bot');
    perform pg_temp.chk(
      (r->>'lineas')::int = 0
      and (select count(*) = 0 from public.recepcion_lineas where recepcion_id = rid2)
      and (select extraccion is not null from public.recepcion_fotos where id = fid2),
      '(028f): ticket ilegible → el bruto se guarda igual, sin una sola línea');
  end;
end $$;

-- ---------- Cierre de día ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r jsonb; cid uuid;
begin
  r := public.srv_crear_borrador_cierre(t1, tam, 'vynia/hoja-test.jpg', date '2026-07-05', 'bot');
  cid := (r->>'cierre_id')::uuid;
  perform pg_temp.chk(
    (select estado = 'borrador' and foto_path = 'vynia/hoja-test.jpg'
       from public.cierres_dia where id = cid),
    '(009m): cierre en borrador con la foto de la hoja de jornada');
  begin
    perform public.srv_crear_borrador_cierre(t1, tam, 'vynia/hoja-test-2.jpg', date '2026-07-05', 'bot');
    raise exception 'FAIL (009n): segundo cierre del mismo día no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('cierre_ya_existe:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009n): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009n): un día no descartado no admite segundo cierre';
  perform public.srv_guardar_extraccion(t1, tam, 'cierre', cid,
    jsonb_build_object('extraccion', jsonb_build_object('schema_version','hoja-jornada.v0'),
                       'metadatos', jsonb_build_object('modelo','claude-test',
                         'prompt_version','prompt-hoja-jornada.v1','valida',true)), 'bot');
  perform pg_temp.chk(
    (select extraccion_bruta is not null and prompt_version = 'prompt-hoja-jornada.v1'
       from public.cierres_dia where id = cid),
    '(009o): la extracción de la hoja persiste en el cierre');
end $$;

-- ---------- Idempotencia de borradores (011): reenvío no duplica ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r1 jsonb; r2 jsonb; r3 jsonb; rid uuid;
begin
  r1 := public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/idem-A.jpg', 'bot', 'telegram-file-AAA');
  rid := (r1->>'recepcion_id')::uuid;
  perform pg_temp.chk(
    (r1->'idempotente') is null and r1->>'estado' = 'borrador',
    '(011a): primer envío con clave crea un borrador nuevo');

  -- reenvío EXACTO (misma clave, incluso otra foto): devuelve el borrador original
  r2 := public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/idem-A-reenvio.jpg', 'bot', 'telegram-file-AAA');
  perform pg_temp.chk(
    (r2->>'recepcion_id')::uuid = rid
    and (r2->>'idempotente')::boolean = true
    and (select count(*) = 1 from public.recepciones where idempotency_key = 'telegram-file-AAA'),
    '(011b): reenvío con la misma clave devuelve el borrador original, no lo duplica');

  -- clave distinta → borrador distinto
  r3 := public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/idem-B.jpg', 'bot', 'telegram-file-BBB');
  perform pg_temp.chk(
    (r3->>'recepcion_id')::uuid <> rid and (r3->'idempotente') is null,
    '(011c): una clave distinta sí crea otro borrador');

  -- sin clave (null): comportamiento legado, se insertan ambos
  perform public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/sinclave-1.jpg', 'bot', null);
  perform public.srv_crear_borrador_recepcion(t1, tam, 'albaran', 'vynia/sinclave-2.jpg', 'bot', null);
  perform pg_temp.chk(
    (select count(*) = 2 from public.recepciones
       where foto_path in ('vynia/sinclave-1.jpg','vynia/sinclave-2.jpg')),
    '(011d): sin clave se insertan ambos (compatibilidad hacia atrás)');
end $$;

-- ---------- Idempotencia del cierre (011): reenvío exacto no rompe ----------
do $$
declare
  t1 constant uuid := '00000000-0000-4000-8000-000000000001';
  tam constant uuid := '00000000-0000-4000-8000-000000000012';
  r1 jsonb; r2 jsonb; cid uuid;
begin
  r1 := public.srv_crear_borrador_cierre(t1, tam, 'vynia/hoja-idem.jpg', date '2026-07-06', 'bot', 'telegram-hoja-XYZ');
  cid := (r1->>'cierre_id')::uuid;
  -- reenvío EXACTO (misma clave): idempotente, mismo cierre, sin cierre_ya_existe
  r2 := public.srv_crear_borrador_cierre(t1, tam, 'vynia/hoja-idem.jpg', date '2026-07-06', 'bot', 'telegram-hoja-XYZ');
  perform pg_temp.chk(
    (r2->>'cierre_id')::uuid = cid
    and (r2->>'idempotente')::boolean = true
    and (select count(*) = 1 from public.cierres_dia where idempotency_key = 'telegram-hoja-XYZ'),
    '(011e): reenvío exacto de la hoja devuelve el mismo cierre (idempotente, no error)');
end $$;

-- ---------- Superficie exclusiva de service_role ----------
do $$
begin
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.srv_guardar_extraccion(uuid,uuid,text,uuid,jsonb,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.srv_resolver_api_key(text,bigint)', 'execute')
    and has_function_privilege('service_role',
      'public.srv_crear_borrador_cierre(uuid,uuid,text,date,public.canal_captura,text)', 'execute')
    and not has_function_privilege('authenticated',
      'public.srv_crear_borrador_recepcion(uuid,uuid,public.tipo_documento_recepcion,text,public.canal_captura,text)', 'execute'),
    '(009p): la superficie srv_* es exclusiva de service_role (incl. firmas con idempotencia)');
end $$;

-- ---------- Perfil de otro tenant, rechazado ----------
do $$
begin
  begin
    perform public.srv_crear_borrador_recepcion(
      '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000ff',
      'albaran', 'x.jpg', 'bot');
    raise exception 'FAIL (009q): perfil inexistente no falló';
  exception when others then
    if sqlerrm like 'FAIL %' then raise; end if;
    if position('perfil_invalido:' in sqlerrm) <> 1 then
      raise exception 'FAIL (009q): error inesperado «%»', sqlerrm;
    end if;
  end;
  raise notice 'PASS (009q): perfil inexistente o de otro obrador, rechazado';
end $$;

-- ---------- 015 — srv_alta_rapida (alta de ingrediente desde el bot) ----------
do $$
declare r jsonb; n int;
begin
  r := public.srv_alta_rapida(
    '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000012',
    'ingrediente', 'Harina de teff', 'HARINA TEFF ECO', true, 'bot');
  select count(*) into n from public.ingredientes
   where nombre = 'Harina de teff' and refrigerado and activo;
  perform pg_temp.chk(
    (r->>'entidad_id') is not null and n = 1 and (r->>'alias_guardado')::boolean = true,
    '(015a): srv_alta_rapida crea el ingrediente refrigerado y aprende el alias');
  perform pg_temp.chk(
    not has_function_privilege('authenticated',
      'public.srv_alta_rapida(uuid,uuid,public.tipo_entidad_alias,text,text,boolean,public.canal_captura)', 'execute')
    and not has_function_privilege('anon',
      'public.srv_alta_rapida(uuid,uuid,public.tipo_entidad_alias,text,text,boolean,public.canal_captura)', 'execute')
    and has_function_privilege('service_role',
      'public.srv_alta_rapida(uuid,uuid,public.tipo_entidad_alias,text,text,boolean,public.canal_captura)', 'execute'),
    '(015b): srv_alta_rapida es exclusiva de service_role');
end $$;

rollback;
\echo '=== Suite borradores + extracción: todos los tests PASS (fixtures revertidos) ==='
