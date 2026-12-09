-- ============================================================
-- 035 — UN ÚNICO ORDEN DE BLOQUEO: recepción → línea → lote.
--       Y el UPDATE perdido, cerrado en las cinco RPC que lo tenían.
--
-- Origen: segunda pasada de la revisión de seguridad de Rosi, esta vez sobre el
-- PR #107 (migración 034, commit 77d114b). Orden de Javi del 17-oct-2026 vía
-- Don Aurelio. La 034 metió `for update` en `corregir_linea_recepcion` y fue la
-- PRIMERA RPC del repo en tomar un lock explícito; eso dejó dos cabos sueltos
-- que esta migración ata:
--
--   (A) la 034 lee la recepción SIN lock y DESPUÉS de la línea, mientras que
--       `anular_recepcion` escribe recepción y líneas sin lock ninguno. Dos
--       funciones que tocan las mismas filas en orden distinto son, por
--       definición, la receta de un interbloqueo el día que la segunda también
--       tome locks. Aquí se fija UN orden para todas.
--
--   (B) cinco RPC leen una fila sin lock, comprueban su estado y después hacen
--       `update ... where id = <el que leyeron>`: UPDATE perdido de manual.
--
-- Puramente ADITIVA: solo `create or replace` de funciones ya existentes (misma
-- firma, mismo JSON de vuelta) y una función auxiliar nueva. No se toca ninguna
-- migración anterior, ni el esquema, ni el motor, ni el informe. Nada se borra:
-- restricción #2.
--
-- ⚠ DOS CÓDIGOS DE ERROR SÍ CAMBIAN, y la primera versión de esta cabecera
--   decía que ninguno. Medido ejecutando la misma llamada contra una BD con la
--   034 y otra con 034+035 (lo cazó la revisión de `calidad-seguridad`):
--     · `quitar_linea_recepcion`  sobre una línea de un albarán ya anulado:
--       `linea_ya_quitada` → `recepcion_descartada`
--     · `corregir_linea_recepcion` en el mismo caso:
--       `linea_quitada`    → `recepcion_descartada`
--   Es consecuencia directa de mirar la recepción ANTES que la línea, y es
--   mejor mensaje («el albarán está anulado entero» en vez de «ese producto se
--   quitó»), pero es un cambio de contrato y se dice. Las dos ganan además un
--   `recepcion_no_encontrada` que antes no existía: `quitar_linea_recepcion`
--   leía la recepción sin `if not found` y seguía adelante.
--   Comprobado que no rompe código: `grep` de esos códigos en `apps/web/src`,
--   `supabase/functions` y `packages` → cero. Nadie ramifica por ellos.
--
-- ⚠ NO HACE FALTA VENTANA DE PARADA PARA ESTA. La que sí la necesita es la
--   034: sus dos `create unique index` (sin `concurrently`) toman ACCESS
--   EXCLUSIVE sobre `recepcion_lineas` y `lotes` mientras se construyen, así
--   que bloquean toda escritura del obrador durante ese rato. Las dos tablas
--   son pequeñas hoy (segundos), pero aplicarlas fuera del horario del obrador
--   es gratis y evita que a Elena se le quede la pantalla colgada.
--
-- ------------------------------------------------------------
-- EL ORDEN, Y POR QUÉ ESE
-- ------------------------------------------------------------
-- Siempre, sin excepción:   recepciones → recepcion_lineas → lotes
--
-- Es el orden de la jerarquía del dominio (un albarán tiene líneas, una línea
-- engendra un lote) y el de la cadena de guardarraíles: anular un albarán mira
-- sus líneas, y quitar una línea mira sus lotes. Nadie va hacia atrás.
--
-- Para SABER a qué recepción pertenece una línea, o a qué línea un lote, hace
-- falta leer antes la fila de abajo. Esa lectura de NAVEGACIÓN va sin lock y no
-- se usa para decidir nada: solo da el id por el que se entra arriba. Todas las
-- comprobaciones de estado se hacen sobre la lectura CON lock.
--
-- Modo del lock:
--   · `for update` cuando la función va a escribir esa fila.
--   · `for share`  cuando solo necesita que nadie la cambie mientras decide
--     (corregir una línea no modifica su recepción, pero no puede permitir que
--     la anulen a la vez). `for share` y `for update` se excluyen entre sí, así
--     que serializan igual; lo que no hacen es serializar dos correcciones de
--     líneas distintas del mismo albarán, que es trabajo legítimo en paralelo.
--
-- Por qué NO hay interbloqueo (y no basta con que hoy no se vea):
--   · ninguna función pide un lock de un nivel superior al que ya tiene.
--   · cuando se bloquean VARIOS lotes a la vez, se hace en un solo `select`
--     ordenado por `id` (`fn_lock_lotes`), que es orden total.
--   · la excepción es `abrir_lote`, que toma el lote objetivo y después el
--     relevo (el abierto del mismo ingrediente). No puede haber ciclo: para que
--     A tomara L1→L2 y B tomara L2→L1, L1 y L2 tendrían que estar los dos
--     abiertos, y abrir un lote ya abierto se rechaza con `lote_ya_abierto`
--     antes de buscar relevo.
--
-- ------------------------------------------------------------
-- (B) EL UPDATE PERDIDO, CASO POR CASO
-- ------------------------------------------------------------
-- `quitar_linea_recepcion` leía la línea sin lock, comprobaba `corregida_por is
-- null` y luego `update ... where id = linea.id`. Si una corrección confirmaba
-- entre la lectura y el update, la anulación caía sobre la línea VIEJA, ya
-- corregida: la nueva seguía viva y Elena veía «anulada» un producto que
-- seguía en el albarán. Lo mismo con `abrir_lote`, `agotar_lote` y
-- `corregir_fechas_lote` contra el lote: la apertura caía en el lote viejo y el
-- nuevo se quedaba 'cerrado' para siempre.
--
-- ⚠ Comprobado antes de escribir, porque la revisión lo dejaba abierto: NO hay
--   ningún trigger que impida escribir en una fila con `corregido_por` puesto.
--   `fn_lotes_inmutabilidad` (007) solo mira QUÉ columnas cambian y bajo qué
--   RPC; `fn_recepcion_lineas_inmutabilidad` (026) exige estado y `corrige_a`,
--   no que la fila sea la vigente. O sea que el UPDATE perdido no lo paraba
--   nadie: la única defensa era la comprobación de la propia RPC, hecha sobre
--   una lectura sin lock.
--
-- Se arregla con `for update` y no con `update ... where corregido_por is null`
-- + `get diagnostics`: en READ COMMITTED, `select ... for update` espera a la
-- transacción que tenga la fila y al continuar RE-LEE la versión ya comprometida
-- (EvalPlanQual), así que la comprobación de estado que ya existía pasa a ver el
-- valor bueno y devuelve el MISMO error tipado de siempre (`linea_corregida`,
-- `lote_corregido`), sin inventar códigos nuevos ni duplicar la regla en dos
-- sitios. El `where` es siempre por `id` y `tenant_id`, que no cambian, así que
-- la fila no se puede «escapar» del filtro al re-leerla.
--
-- ⚠ Con una excepción que conviene dejar escrita, porque es la clase de
--   acoplamiento que se rompe sola cuando alguien añada la octava RPC: TRES de
--   estos `for update` sí llevan columnas mutables en el `where` —las líneas
--   vigentes de `anular_recepcion` (`corregida_por is null and anulada_en is
--   null`), el lote vigente de `corregir_linea_recepcion` (`corregido_por is
--   null`) y el relevo de `abrir_lote` (`estado = 'abierto' and corregido_por
--   is null`)—. Con EvalPlanQual, una fila que deje de casar al re-leerse se
--   SALTA en silencio. Los tres son seguros, pero no por sí mismos: lo son
--   porque el lock del nivel de arriba (la recepción, o la línea) le impide al
--   único escritor posible cambiar esas columnas mientras tanto.
-- ============================================================

-- ---------- Auxiliar: bloquear en orden total los lotes de una cadena ----------
-- `fn_ataduras_linea` recorre la cadena de correcciones hacia atrás y mira los
-- lotes de TODAS sus líneas, así que bloquear solo el lote de la línea de la
-- punta dejaría media decisión sin cubrir. El `order by id` da orden total: dos
-- transacciones que bloqueen conjuntos de lotes que se solapen los piden en el
-- mismo orden y una espera a la otra en vez de cruzarse.
create or replace function public.fn_lock_lotes(p_linea_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare ids uuid[];
begin
  with recursive cadena as (
    select l.id, l.corrige_a from public.recepcion_lineas l where l.id = p_linea_id
    union all
    select l.id, l.corrige_a from public.recepcion_lineas l join cadena c on l.id = c.corrige_a
  )
  select coalesce(array_agg(lo.id order by lo.id), '{}')
    into ids
    from public.lotes lo
   where lo.recepcion_linea_id in (select id from cadena);
  if array_length(ids, 1) is null then return; end if;
  -- `for update` no se puede pedir sobre una consulta recursiva (PostgreSQL lo
  -- prohíbe con UNION), de ahí los dos pasos: primero los ids, luego el lock.
  perform 1 from public.lotes where id = any(ids) order by id for update;
end $$;

-- El índice que le falta a esa FK desde siempre, y que esta migración hace
-- notar: `lotes.recepcion_linea_id` no tenía ninguno (`pg_indexes`: solo
-- `lotes_pkey`, `lotes_un_abierto_por_ingrediente`, `lotes_una_correccion` y
-- `lotes_vigencia`), así que `fn_lock_lotes` hace un seq scan de `lotes` POR
-- LÍNEA, y `anular_recepcion` la llama una vez por línea. Medido hoy el coste
-- añadido es ruido (375 lotes → 1,2 ms por scan; un albarán de 60 líneas pasa
-- de 120 a 127 ms), pero es lineal en el tamaño de `lotes` y se paga
-- SOSTENIENDO `for update` sobre la recepción y todas sus líneas: con unos
-- miles de lotes y un albarán largo, eso sí se nota en el obrador.
-- Mismo criterio que el bloque B de `20260924100000_perf_rls_indices.sql`.
create index if not exists lotes_recepcion_linea on public.lotes (recepcion_linea_id);

comment on function public.fn_lock_lotes(uuid) is
  '035: bloquea en orden total (por id) los lotes de toda la cadena de correcciones de una línea. Tercer y último escalón del orden recepción → línea → lote.';

revoke all on function public.fn_lock_lotes(uuid) from public, anon, authenticated;
grant execute on function public.fn_lock_lotes(uuid) to service_role;

-- ============================================================
-- 1 — confirmar_recepcion: la recepción, con lock, al empezar.
-- Idéntica a la 026 salvo el `for update`. Sin él, dos confirmaciones
-- simultáneas del mismo albarán leen las dos `estado='borrador'` y cada una
-- fabrica su juego de lotes: duplicados permanentes en una tabla que no admite
-- DELETE. Y una confirmación que corra a la vez que una anulación decide sobre
-- un estado que ya no es el que hay.
-- ============================================================
create or replace function public.confirmar_recepcion(
  p_recepcion_id uuid,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  rcp record;
  lotes jsonb;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  -- (1) recepción
  select * into rcp from public.recepciones
   where id = p_recepcion_id and tenant_id = t
     for update;
  if not found then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if rcp.estado = 'confirmada' then
    raise exception 'recepcion_ya_confirmada: esta recepción ya se confirmó el %',
      (rcp.confirmada_en at time zone 'Europe/Madrid')::date;
  end if;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_descartada: esta recepción fue descartada; crea una nueva';
  end if;

  perform set_config('app.rpc', 'confirmar_recepcion', true);

  update public.recepciones
     set estado = 'confirmada',
         confirmada_en = now(),
         confirmada_por = perfil,
         canal_confirmacion = p_canal
   where id = rcp.id;

  with nuevos as (
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad, estado)
    select t, l.ingrediente_id, l.id, l.n_lote, l.caducidad, 'cerrado'
      from public.recepcion_lineas l
     where l.recepcion_id = rcp.id and l.corregida_por is null and l.anulada_en is null
     returning id
  )
  select coalesce(jsonb_agg(public.fn_lote_json(id)), '[]'::jsonb)
    into lotes from nuevos;

  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'recepcion_id', rcp.id,
    'lotes', lotes,
    'temperatura_pendiente', (select temperatura_estado = 'pendiente'
                                from public.recepciones where id = rcp.id));
end $$;

-- ============================================================
-- 2 — quitar_linea_recepcion: recepción → línea → lotes.
-- Cambios sobre la 026: la recepción se lee la PRIMERA y con `for update` (era
-- la segunda y sin lock), la línea con `for update` (cierra el UPDATE perdido:
-- una corrección que confirmase entre la lectura y el `update` dejaba anulada
-- la línea vieja y viva la nueva), y los lotes de su cadena quedan bloqueados
-- ANTES del guardarraíl de ataduras — si no, `abrir_lote` podía abrir el lote
-- justo después de que `fn_linea_atada` dijera que no estaba atado, y quedaba
-- un lote abierto colgando de una línea anulada.
-- ============================================================
create or replace function public.quitar_linea_recepcion(
  p_linea_id uuid,
  p_motivo   text,
  p_canal    public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  linea    record;
  rcp      record;
  rcp_id   uuid;
  ataduras jsonb;
  vigentes int;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: quitar un producto de un albarán exige decir por qué';
  end if;

  -- (0) navegación, sin lock y sin decidir nada: solo de qué albarán es.
  select recepcion_id into rcp_id from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;

  -- (1) recepción
  select * into rcp from public.recepciones where id = rcp_id and tenant_id = t
     for update;
  if not found then
    raise exception 'recepcion_no_encontrada: ese albarán no existe en este obrador';
  end if;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_descartada: este albarán ya está anulado entero';
  end if;

  -- (2) línea
  select * into linea from public.recepcion_lineas where id = p_linea_id and tenant_id = t
     for update;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if linea.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  if linea.anulada_en is not null then
    raise exception 'linea_ya_quitada: ese producto ya se quitó de este albarán el %',
      (linea.anulada_en at time zone 'Europe/Madrid')::date;
  end if;

  -- Borrador: aún no hay registro de compliance, así que la línea se borra de
  -- verdad (lo que el trigger de la 001 ya permitía). Pasa por aquí para que
  -- el audit guarde el motivo en vez de un DELETE mudo desde el cliente.
  if rcp.estado = 'borrador' then
    perform set_config('app.motivo', p_motivo, true);
    perform set_config('app.rpc', 'quitar_linea_recepcion', true);
    delete from public.recepcion_lineas where id = linea.id;
    perform set_config('app.rpc', '', true);
    perform set_config('app.motivo', '', true);
    return jsonb_build_object('linea_id', linea.id, 'recepcion_id', rcp.id,
                              'resultado', 'eliminada', 'impacto', '{}'::jsonb);
  end if;

  -- (3) lotes de la cadena, antes del guardarraíl que los mira.
  perform public.fn_lock_lotes(linea.id);

  -- Confirmado: guardarraíl. Nada de lo que cuelgue algo se anula.
  ataduras := public.fn_ataduras_linea(linea.id);
  if public.fn_linea_atada(linea.id) then
    raise exception 'linea_con_rastro: no se puede quitar «%»: su lote ya se abrió o ya se usó en producción (%). Eso es una corrección, no una retirada: corrígela con motivo desde Informes.',
      linea.descripcion_original, ataduras::text;
  end if;

  select count(*) into vigentes
    from public.recepcion_lineas l
   where l.recepcion_id = rcp.id and l.corregida_por is null and l.anulada_en is null;
  if vigentes <= 1 then
    raise exception 'ultima_linea: es el único producto que le queda al albarán; si el albarán entero no vale, anúlalo';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'quitar_linea_recepcion', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = perfil, motivo_anulacion = p_motivo
   where id = linea.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'linea_id', linea.id,
    'recepcion_id', rcp.id,
    'resultado', 'anulada',
    'impacto', ataduras || jsonb_build_object(
      'informes_fijados', public.fn_informes_fijados_en(rcp.fecha)));
end $$;

-- ============================================================
-- 3 — anular_recepcion: la recepción con lock al empezar, luego sus líneas,
--     luego los lotes de cada una.
-- Cambios sobre la 026: `for update` en la recepción y en el bucle de líneas, y
-- `fn_lock_lotes` por línea antes de evaluar el guardarraíl. Las dos carreras
-- que esto cierra, y que eran reales:
--   · el `update ... where recepcion_id = ... and corregida_por is null` solo
--     alcanza las filas que existen cuando empieza. Una corrección que
--     confirmase a la vez insertaba una línea NUEVA que se quedaba sin anular:
--     un albarán 'descartada' con una línea viva dentro, que es justo lo que no
--     puede pasar nunca.
--   · al revés: `corregir_linea_recepcion` leía `estado = 'confirmada'` sin
--     lock, así que una anulación en medio no le impedía insertar su línea —
--     el trigger `fn_recepcion_lineas_inmutabilidad` deja pasar el INSERT con
--     cualquier estado distinto de 'borrador' si hay `corrige_a`, 'descartada'
--     incluida. Esa puerta la cierra el `for share` de la parte 4.
-- ============================================================
create or replace function public.anular_recepcion(
  p_recepcion_id uuid,
  p_motivo       text,
  p_canal        public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil   uuid;
  t        uuid;
  rcp      record;
  l        record;
  atadas   text[] := '{}';
  lotes    jsonb  := '[]'::jsonb;
  n        int    := 0;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: anular un albarán exige decir por qué';
  end if;

  -- (1) recepción
  select * into rcp from public.recepciones where id = p_recepcion_id and tenant_id = t
     for update;
  if not found then
    raise exception 'recepcion_no_encontrada: ese albarán no existe en este obrador';
  end if;
  if rcp.estado = 'descartada' then
    raise exception 'recepcion_ya_anulada: este albarán ya estaba anulado';
  end if;
  -- Borrador: es exactamente lo que hace descartar_recepcion desde julio.
  if rcp.estado = 'borrador' then
    return public.descartar_recepcion(p_recepcion_id, p_motivo, p_canal);
  end if;

  -- (2) TODAS las líneas vigentes, de una vez y en orden total por id.
  -- ⚠ Esto NO es el bucle de abajo con el `for update` movido por gusto: la
  -- primera versión de esta migración lo tenía dentro (`for l in select …
  -- for update loop`) y ROMPÍA el invariante que la propia cabecera promete.
  -- Un `for … in <query> loop` de plpgsql no bloquea todas las filas de golpe:
  -- abre un cursor y las trae por lotes de 10 (medido en PostgreSQL 16.15,
  -- bloqueando 200 filas y contando desde otra sesión con `for update skip
  -- locked`: quedaban 190 libres). Así que hasta 10 líneas el orden se cumplía
  -- POR ACCIDENTE, y a partir de la 11.ª esta función pedía un lote (nivel 3)
  -- y luego volvía a pedir una línea (nivel 2) — el ciclo exacto con
  -- `abrir_lote`, que va línea → lote → lote relevo.
  -- Reproducido con las dos RPC reales (albarán de 15 líneas del mismo
  -- ingrediente, el lote de la primera abierto): `deadlock detected`, 3 de 3.
  -- Lo cazó la revisión de `calidad-seguridad`; un ticket de Mercadona pasa de
  -- 10 líneas de sobra, así que no era teórico.
  perform 1 from public.recepcion_lineas
   where recepcion_id = rcp.id and corregida_por is null and anulada_en is null
   order by id for update;

  -- (3) los lotes de cada una, con el nivel 2 ya tomado entero.
  -- Guardarraíl, línea a línea: si algo cuelga de cualquiera de ellas, no se
  -- anula nada (ni siquiera las demás) — un albarán se anula entero o no se anula.
  for l in select * from public.recepcion_lineas
            where recepcion_id = rcp.id and corregida_por is null and anulada_en is null
            order by creado_en loop
    perform public.fn_lock_lotes(l.id);
    if public.fn_linea_atada(l.id) then
      atadas := atadas || l.descripcion_original;
    end if;
    lotes := lotes || (public.fn_ataduras_linea(l.id)->'lotes');
    n := n + 1;
  end loop;
  if array_length(atadas, 1) > 0 then
    raise exception 'albaran_con_rastro: no se puede anular este albarán: % ya se abrió o se usó en producción. Quita o corrige eso primero (una corrección con motivo desde Informes), o anula solo lo que aún no se ha tocado.',
      array_to_string(atadas, ', ');
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'anular_recepcion', true);
  update public.recepcion_lineas
     set anulada_en = now(), anulada_por = perfil, motivo_anulacion = p_motivo
   where recepcion_id = rcp.id and corregida_por is null and anulada_en is null;
  update public.recepciones
     set estado = 'descartada', descartada_en = now(), motivo_descarte = p_motivo
   where id = rcp.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'recepcion_id', rcp.id,
    'estado', 'anulada',
    'lineas_anuladas', n,
    'lotes_inutilizados', lotes,
    'informes_fijados', public.fn_informes_fijados_en(rcp.fecha));
end $$;

-- ============================================================
-- 4 — corregir_linea_recepcion: la de la 034, con el orden puesto del derecho.
-- Lo que cambia respecto a la 034 (nada más; sus siete endurecimientos quedan
-- intactos y la firma y el JSON de vuelta son los mismos):
--   · la recepción pasa a leerse la PRIMERA y con `for share` (era la segunda
--     y sin lock ninguno);
--   · un albarán ya anulado se rechaza con su propio código `recepcion_descartada`.
--     ⚠ La primera versión decía que antes caía en `recepcion_no_confirmada` y
--     eso es FALSO, medido: ese código no era alcanzable en el caso real,
--     porque `anular_recepcion` anula todas las líneas vigentes y saltaba antes
--     la comprobación de `anulada_en` → `linea_quitada`. Para llegar a
--     `recepcion_no_confirmada` haría falta una línea viva dentro de un albarán
--     descartado, que es justo el estado corrupto que esta migración impide.
--     El cambio es bueno; el porqué que se contaba, no lo era;
--   · el lote vigente se elige con `order by id`: `select ... into` con varias
--     filas se queda con una cualquiera, y aunque el índice único de la 034
--     impide que haya dos, el determinismo es gratis;
-- ⚠ ESTA FUNCIÓN SE RE-DERIVÓ DE LA 034 EN SU COMMIT `f2c2599`, no del `77d114b`
--   con el que se escribió la primera versión de esta migración. La rama del
--   #107 se movió mientras tanto (la revisión de `calidad-seguridad` le metió
--   diez arreglos, entre ellos que el veto de canal dejaba pasar 'bot'), y un
--   `create or replace` copiado de la versión vieja los habría REVERTIDO en
--   silencio: la 035 corre después, así que su cuerpo es el que queda. Lo cazó
--   el CI del PR #108 (`FAIL (034-5b2)`), no una relectura. Lección para la
--   próxima migración que reemplace una función de una rama viva: el cuerpo se
--   vuelve a sacar de la base en el momento de rebasar, no se arrastra.
--
--   · `correcciones_impacto.rpc` guarda 'corregir_recepcion_confirmada', que es
--     lo que valen `app.rpc`, el trigger `trg_solo_rpc` y la fila de
--     `audit_log`. Con 'corregir_linea_recepcion' (el nombre de la función) no
--     se podía cruzar una cosa con la otra por ese campo, que es justo para lo
--     que está. La tabla se estrena con esta migración (0 filas en producción
--     el 17-oct), así que no hay histórico que convertir.
-- ============================================================
create or replace function public.corregir_linea_recepcion(
  p_linea_id       uuid,
  p_motivo         text,
  p_ingrediente_id uuid default null,
  p_n_lote         text default null,
  p_caducidad      date default null,
  p_cantidad       numeric default null,
  p_unidad         text default null,
  p_canal          public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  vieja record;
  rcp_id uuid;
  est public.estado_recepcion;
  fecha_recepcion date;
  lote_viejo record;
  linea_nueva uuid;
  lote_nuevo uuid;
  impacto jsonb;
  hoy date := public.fn_hoy_local();   -- la función normativa, no un now() a mano
  nuevo_ingrediente uuid;
  nuevo_n_lote text;
  nueva_caducidad date;
  nueva_cantidad numeric;
  nueva_unidad text;
begin
  -- (4) El canal, antes de tocar nada.
  -- ⚠ La primera versión de esta migración vetaba solo 'sistema' y dejaba
  -- pasar 'bot', que es el OTRO valor del enum y el agujero de verdad: 'bot'
  -- es la otra identidad real de Elena, así que una corrección hecha a mano
  -- desde el navegador quedaba en `audit_log` indistinguible de una del bot de
  -- Telegram, con `api_key_id` a NULL como única pista. Lo cazó la revisión de
  -- `calidad-seguridad` y se reprodujo ejecutándolo: con
  -- `request.jwt.claims = {"role":"authenticated"}`, `'sistema'` se rechazaba y
  -- `'bot'` entraba, dejando `audit canal: bot`. Un cero probado contra un
  -- único caso de control no es un cero.
  -- Ahora la lista es blanca: desde el navegador, solo 'web'. Medido que no
  -- rompe a nadie legítimo: `grep p_canal apps/web/src` no devuelve ningún
  -- otro valor, y ninguna Edge Function llama a esta RPC.
  if p_canal <> 'web' and public.fn_rol_jwt() = 'authenticated' then
    raise exception 'canal_no_permitido: una corrección hecha por una persona desde la web no puede registrarse con otro canal (%)', p_canal;
  end if;

  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  -- (3) Perfil activo. El rol NO se exige: ver cabecera.
  if not exists (select 1 from public.perfiles
                  where id = perfil and tenant_id = t and activo) then
    raise exception 'perfil_inactivo: ese usuario no está activo en este obrador';
  end if;

  -- (5) El motivo tiene que decir algo.
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: corregir una línea confirmada exige motivo';
  end if;
  if not public.fn_motivo_util(p_motivo) then
    raise exception 'motivo_insuficiente: escribe qué estaba mal, con palabras (al menos 3 letras)';
  end if;

  -- (5) Caducidad dentro de lo creíble: lo que se quiere cazar es el año mal
  -- teclado, que es el error que originó la pantalla. No se compara con la
  -- fecha de la recepción a propósito: un proveedor puede entregar algo ya
  -- caducado y eso hay que poder registrarlo.
  if p_caducidad is not null
     and (p_caducidad < hoy - interval '10 years'
       or p_caducidad > hoy + interval '10 years') then
    -- En DD-MM-YYYY: todo lo que Elena ve en esa pantalla va por `fechaDMY`,
    -- y el `%` de un `date` saldría en ISO con el DateStyle del servidor.
    raise exception 'caducidad_fuera_de_rango: % no es una fecha de caducidad creíble; revisa el año',
      to_char(p_caducidad, 'DD-MM-YYYY');
  end if;

  -- ORDEN ÚNICO (035): recepción → línea → lote. La 034 leía la recepción SIN
  -- lock y DESPUÉS de la línea, mientras `anular_recepcion` la toma la primera:
  -- dos funciones que tocan las mismas filas en orden inverso.
  --
  -- (0) navegación, sin lock y sin decidir nada: solo de qué albarán es.
  select recepcion_id into rcp_id from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;

  -- (1) recepción, `for share`: corregir una línea NO modifica su albarán, pero
  -- no puede permitir que lo anulen a la vez. Sin este lock la carrera era real
  -- y en los dos sentidos: `fn_recepcion_lineas_inmutabilidad` (030) deja pasar
  -- un INSERT con `corrige_a` sobre CUALQUIER estado que no sea 'borrador',
  -- 'descartada' incluida, así que una corrección simultánea a una anulación
  -- dejaba una línea viva (con su lote) dentro de un albarán anulado; y al
  -- revés, el `update` de la anulación solo alcanza las filas que existían
  -- cuando empezó, así que la línea nueva se quedaba sin anular.
  -- `for share` (y no `for update`) deja correr en paralelo dos correcciones de
  -- líneas distintas del mismo albarán, que es trabajo legítimo.
  select estado, fecha into est, fecha_recepcion
    from public.recepciones where id = rcp_id and tenant_id = t
      for share;
  if not found then
    raise exception 'recepcion_no_encontrada: ese albarán no existe en este obrador';
  end if;
  if est = 'descartada' then
    raise exception 'recepcion_descartada: este albarán está anulado entero; no hay nada que corregir';
  end if;
  if est <> 'confirmada' then
    raise exception 'recepcion_no_confirmada: las líneas en borrador se editan directamente';
  end if;

  -- (2) línea, `for update`. Sin esto, dos correcciones simultáneas leen las
  -- dos `corregida_por is null` y la cadena se BIFURCA: dos cabezas vivas, y
  -- `fn_lote_cabeza` (que la recorre por `corregido_por`) elige una rama al
  -- azar. Con el lock, la segunda espera y al continuar ve `corregida_por`
  -- puesto → sale por `linea_corregida`.
  select * into vieja from public.recepcion_lineas
   where id = p_linea_id and tenant_id = t
     for update;
  if not found then
    raise exception 'linea_no_encontrada: esa línea no existe en este obrador';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'linea_corregida: esa línea ya fue corregida; opera sobre la vigente';
  end if;
  -- Conservado de la 030: una línea ya quitada no se corrige.
  if vieja.anulada_en is not null then
    raise exception 'linea_quitada: ese producto se quitó del albarán; no hay nada que corregir';
  end if;
  if p_ingrediente_id is not null and not exists (
      select 1 from public.ingredientes where id = p_ingrediente_id and tenant_id = t) then
    raise exception 'ingrediente_no_encontrado: ese ingrediente no existe en este obrador';
  end if;

  -- (5) Una corrección que no corrige nada ensucia para siempre una tabla
  -- inmutable y mueve la cabeza de cadena sin motivo.
  nuevo_ingrediente := coalesce(p_ingrediente_id, vieja.ingrediente_id);
  nuevo_n_lote      := coalesce(p_n_lote,         vieja.n_lote);
  nueva_caducidad   := coalesce(p_caducidad,      vieja.caducidad);
  nueva_cantidad    := coalesce(p_cantidad,       vieja.cantidad);
  nueva_unidad      := coalesce(p_unidad,         vieja.unidad);
  if nuevo_ingrediente is not distinct from vieja.ingrediente_id
     and nuevo_n_lote    is not distinct from vieja.n_lote
     and nueva_caducidad is not distinct from vieja.caducidad
     and nueva_cantidad  is not distinct from vieja.cantidad
     and nueva_unidad    is not distinct from vieja.unidad then
    raise exception 'correccion_sin_cambios: no has cambiado nada; no se registra una corrección vacía';
  end if;

  -- Lock también del lote vigente: `corregir_lote_ciclo_vida` escribe sobre la
  -- misma fila, y una bifurcación en lotes rompe `fn_lote_cabeza` igual que en
  -- líneas. Sin fila, `lote_viejo.id` queda null y el bloque de abajo no corre.
  select * into lote_viejo from public.lotes
   where recepcion_linea_id = vieja.id and corregido_por is null
   order by id
     for update;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_recepcion_confirmada', true);

  -- 1) Línea nueva enlazada; la vieja queda marcada.
  insert into public.recepcion_lineas
    (tenant_id, recepcion_id, descripcion_original, ingrediente_id, n_lote,
     caducidad, cantidad, unidad, foto_etiqueta_path, confianza, extraido,
     corrige_a, motivo_correccion)
  values
    (t, vieja.recepcion_id, vieja.descripcion_original,
     nuevo_ingrediente, nuevo_n_lote, nueva_caducidad, nueva_cantidad, nueva_unidad,
     vieja.foto_etiqueta_path, vieja.confianza, vieja.extraido,
     vieja.id, p_motivo)
  returning id into linea_nueva;
  update public.recepcion_lineas
     set corregida_por = linea_nueva, motivo_correccion = p_motivo
   where id = vieja.id;

  -- 2) Lote nuevo enlazado al erróneo, heredando el ciclo de vida.
  if lote_viejo.id is not null then
    insert into public.lotes
      (tenant_id, ingrediente_id, recepcion_linea_id, n_lote, caducidad,
       estado, corrige_a, motivo_correccion)
    values
      (t, coalesce(p_ingrediente_id, lote_viejo.ingrediente_id), linea_nueva,
       coalesce(p_n_lote, lote_viejo.n_lote),
       coalesce(p_caducidad, lote_viejo.caducidad),
       'cerrado', lote_viejo.id, p_motivo)
    returning id into lote_nuevo;
    update public.lotes
       set corregido_por = lote_nuevo, motivo_correccion = p_motivo
     where id = lote_viejo.id;
    if lote_viejo.fecha_apertura is not null then
      update public.lotes
         set estado = lote_viejo.estado,
             fecha_apertura = lote_viejo.fecha_apertura,
             fecha_agotamiento = lote_viejo.fecha_agotamiento
       where id = lote_nuevo;
    end if;
  end if;

  impacto := jsonb_build_object(
    'elaboraciones_afectadas', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'elaboracion_id', e.id, 'receta', rc.nombre, 'fecha', e.fecha,
          'lote_interno', e.lote_interno)), '[]'::jsonb)
        from public.elaboracion_lotes el
        join public.elaboraciones e on e.id = el.elaboracion_id and e.corregida_por is null
        join public.recetas rc on rc.id = e.receta_id
       where el.lote_id = lote_viejo.id),
    'producciones_afectadas', case when lote_nuevo is null then '[]'::jsonb
      else public.fn_producciones_que_consumen(lote_nuevo) end,
    -- (6) Los informes fijados: el rango de vigencia del lote MÁS el día de la
    -- recepción. Sin el segundo, un lote que nunca se abrió daba lista vacía —
    -- y el informe de ese día sí lista la recepción y sus líneas, o sea que sí
    -- queda desalineado con lo que ahora dice la BD.
    'informes_fijados_afectados', (
      select coalesce(jsonb_agg(distinct jsonb_build_object(
          'fecha', ig.fecha, 'version', ig.version)), '[]'::jsonb)
        from public.informes_generados ig
       where ig.tenant_id = t
         and (
           (lote_viejo.id is not null
            and lote_viejo.fecha_apertura is not null
            and ig.fecha >= lote_viejo.fecha_apertura
            and ig.fecha <= coalesce(lote_viejo.fecha_agotamiento, hoy))
           or (fecha_recepcion is not null and ig.fecha = fecha_recepcion))));

  -- (6) Y se guarda. Antes solo volvía en la respuesta HTTP: cerrar la pestaña
  -- borraba la única copia de qué informes dejaban de cuadrar.
  insert into public.correcciones_impacto
    (tenant_id, rpc, linea_original, linea_nueva, lote_original, lote_nuevo,
     motivo, impacto, autor_perfil_id, canal)
  values
    (t, 'corregir_recepcion_confirmada', vieja.id, linea_nueva, lote_viejo.id,
     lote_nuevo, p_motivo, impacto, perfil, p_canal);

  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'linea_original', vieja.id, 'linea_nueva', linea_nueva,
    'lote_original', lote_viejo.id, 'lote_nuevo', lote_nuevo,
    'impacto', impacto);
end $$;

-- ============================================================
-- 5 — abrir_lote: línea → lote objetivo → lote relevo.
-- Cambios sobre la 026:
--   · se lee primero el `recepcion_linea_id` del lote (navegación, sin lock) y
--     se bloquea esa línea `for share`. Esto no es ceremonia: el guardarraíl
--     `fn_lote_anulado` pregunta si la línea está anulada, y
--     `quitar_linea_recepcion` pregunta si el lote está abierto. Las dos
--     preguntas se hacían sin lock, así que las dos podían contestar «no» a la
--     vez y quedaba un lote ABIERTO colgando de una línea ANULADA — un
--     ingrediente retirado del albarán alimentando el motor de trazabilidad.
--   · `for update` en el lote objetivo y en el relevo: cierra el UPDATE perdido
--     (abrir un lote ya corregido escribía en la fila vieja y dejaba la nueva
--     cerrada para siempre, porque ningún trigger lo impide).
--   · un lote de elaboración no tiene línea de recepción: ahí no hay nada que
--     bloquear arriba y se entra directo por el lote.
-- ============================================================
create or replace function public.abrir_lote(
  p_lote_id uuid,
  p_fecha   date default null,
  p_canal   public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  fecha  date := coalesce(p_fecha, public.fn_hoy_local());
  lote   record;
  anterior record;
  linea_id uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  -- (0) navegación, sin lock.
  select recepcion_linea_id into linea_id from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  -- (2) la línea de la que cuelga (los lotes de elaboración no tienen).
  if linea_id is not null then
    perform 1 from public.recepcion_lineas where id = linea_id for share;
  end if;

  -- (3) el lote.
  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id()
     for update;
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  -- 030: el producto se quitó del albarán (o el albarán entero se anuló).
  if public.fn_lote_anulado(lote.id) then
    raise exception 'lote_anulado: el lote % viene de un producto que se quitó del albarán; no se puede abrir', lote.n_lote;
  end if;
  if lote.estado = 'abierto' then
    raise exception 'lote_ya_abierto: el lote % ya está abierto desde el %', lote.n_lote, lote.fecha_apertura;
  end if;
  if lote.estado = 'agotado' then
    raise exception 'lote_ya_agotado: el lote % se agotó el %; reabrirlo es una corrección (corregir_fechas_lote)', lote.n_lote, lote.fecha_agotamiento;
  end if;
  if fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede abrir un lote con fecha futura (%)', fecha;
  end if;

  -- Relevo: agotar el abierto actual del ingrediente en la misma transacción.
  -- Segundo lote de la misma función, y el único sitio del repo donde se
  -- bloquean dos lotes sin `order by id`. No puede haber ciclo: para que una
  -- transacción tomara L1→L2 y otra L2→L1, L1 y L2 tendrían que estar los dos
  -- abiertos a la vez, y abrir un lote ya abierto se rechaza arriba con
  -- `lote_ya_abierto` antes de llegar aquí.
  -- ⚠ Lo que este lock NO cierra, para que nadie lo lea de más: es
  -- snapshot-based, así que si otra transacción abre otro lote del mismo
  -- ingrediente y comitea en medio, esta no lo ve y acaba chocando contra
  -- `lotes_un_abierto_por_ingrediente` con un `unique_violation` crudo. Es
  -- PREEXISTENTE y el `for update` no lo empeora; queda escrito porque el
  -- párrafo de arriba razona sobre ciclos y podría leerse como que la apertura
  -- concurrente queda resuelta, y no lo está.
  select * into anterior from public.lotes
   where tenant_id = public.current_tenant_id()
     and ingrediente_id = lote.ingrediente_id
     and estado = 'abierto' and corregido_por is null
   order by id
     for update;
  perform set_config('app.rpc', 'abrir_lote', true);
  if anterior.id is not null then
    if anterior.fecha_apertura > fecha then
      raise exception 'fecha_incoherente: el lote % que quedaría agotado se abrió el %, posterior a la fecha de apertura pedida (%)',
        anterior.n_lote, anterior.fecha_apertura, fecha;
    end if;
    update public.lotes
       set estado = 'agotado', fecha_agotamiento = fecha
     where id = anterior.id;
  end if;
  update public.lotes
     set estado = 'abierto', fecha_apertura = fecha
   where id = lote.id;
  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'abierto', public.fn_lote_json(lote.id) || jsonb_build_object('fecha_apertura', fecha),
    'agotado', case when anterior.id is null then null
                    else public.fn_lote_json(anterior.id) end);
end $$;

-- ============================================================
-- 6 — agotar_lote: mismo patrón, misma enfermedad.
-- NO estaba en la lista de la revisión (que nombra quitar_linea, anular,
-- confirmar, abrir_lote y corregir_fechas_lote), y se incluye a propósito: es
-- la quinta RPC que escribe en `lotes` leyendo sin lock, y dejarla fuera habría
-- hecho inútil el orden — basta una puerta abierta para que el UPDATE perdido
-- siga ocurriendo sobre la misma tabla. Única diferencia con la 020: la
-- navegación, el `for share` de la línea y el `for update` del lote.
-- ============================================================
create or replace function public.agotar_lote(
  p_lote_id uuid,
  p_fecha   date default null,
  p_canal   public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  fecha  date := coalesce(p_fecha, public.fn_hoy_local());
  lote   record;
  linea_id uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);

  select recepcion_linea_id into linea_id from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if linea_id is not null then
    perform 1 from public.recepcion_lineas where id = linea_id for share;
  end if;

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id()
     for update;
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  if lote.estado = 'agotado' then
    raise exception 'lote_ya_agotado: el lote % ya consta agotado el %', lote.n_lote, lote.fecha_agotamiento;
  end if;
  if lote.estado = 'cerrado' then
    raise exception 'lote_no_abierto: el lote % nunca se abrió; no se puede agotar', lote.n_lote;
  end if;
  if fecha < lote.fecha_apertura then
    raise exception 'fecha_incoherente: agotamiento (%) anterior a la apertura (%)', fecha, lote.fecha_apertura;
  end if;
  if fecha > public.fn_hoy_local() then
    raise exception 'fecha_futura: no se puede agotar un lote con fecha futura (%)', fecha;
  end if;

  perform set_config('app.rpc', 'agotar_lote', true);
  update public.lotes
     set estado = 'agotado', fecha_agotamiento = fecha
   where id = lote.id;
  perform set_config('app.rpc', '', true);

  return public.fn_lote_json(lote.id);
end $$;

-- ============================================================
-- 7 — corregir_fechas_lote: línea → lote.
-- Cambios sobre la 026: navegación + `for share` de la línea + `for update` del
-- lote. Aquí el UPDATE perdido era el más feo de los tres, porque esta RPC es
-- precisamente la que se usa para arreglar un error: la corrección caía sobre
-- el lote viejo y el vigente se quedaba con las fechas malas.
-- ============================================================
create or replace function public.corregir_fechas_lote(
  p_lote_id          uuid,
  p_fecha_apertura   date,
  p_fecha_agotamiento date,
  p_motivo           text,
  p_canal            public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  lote   record;
  linea_id uuid;
  nuevo_estado public.estado_lote;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: una corrección de fechas necesita motivo';
  end if;

  select recepcion_linea_id into linea_id from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id();
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if linea_id is not null then
    perform 1 from public.recepcion_lineas where id = linea_id for share;
  end if;

  select * into lote from public.lotes
   where id = p_lote_id and tenant_id = public.current_tenant_id()
     for update;
  if not found then
    raise exception 'lote_no_encontrado: ese lote no existe en este obrador';
  end if;
  if lote.corregido_por is not null then
    raise exception 'lote_corregido: este registro fue corregido; opera sobre la versión vigente';
  end if;
  -- 030: darle fecha de apertura a un lote anulado lo devolvería al motor.
  if p_fecha_apertura is not null and public.fn_lote_anulado(lote.id) then
    raise exception 'lote_anulado: el lote % viene de un producto que se quitó del albarán; no se le pueden poner fechas de uso', lote.n_lote;
  end if;
  if p_fecha_apertura is null and p_fecha_agotamiento is not null then
    raise exception 'fechas_incoherentes: no puede haber agotamiento sin apertura';
  end if;
  if p_fecha_agotamiento is not null and p_fecha_agotamiento < p_fecha_apertura then
    raise exception 'fechas_incoherentes: agotamiento (%) anterior a la apertura (%)',
      p_fecha_agotamiento, p_fecha_apertura;
  end if;

  nuevo_estado := case
    when p_fecha_apertura is null then 'cerrado'
    when p_fecha_agotamiento is null then 'abierto'
    else 'agotado' end;

  if nuevo_estado = 'abierto' and exists (
      select 1 from public.lotes l
      where l.tenant_id = lote.tenant_id and l.ingrediente_id = lote.ingrediente_id
        and l.estado = 'abierto' and l.corregido_por is null and l.id <> lote.id) then
    raise exception 'otro_lote_abierto: ya hay otro lote abierto de este ingrediente; agótalo o corrígelo primero';
  end if;

  perform set_config('app.motivo', p_motivo, true);
  perform set_config('app.rpc', 'corregir_registro', true);
  update public.lotes
     set estado = nuevo_estado,
         fecha_apertura = p_fecha_apertura,
         fecha_agotamiento = p_fecha_agotamiento
   where id = lote.id;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return public.fn_lote_json(lote.id);
end $$;

comment on function public.corregir_linea_recepcion(uuid, text, uuid, text, date, numeric, text, public.canal_captura) is
  'T29 (endurecida 034, reordenada 035): línea + lote corregidos por fila nueva enlazada (nada se borra). Locks en el orden único recepción (for share) → línea (for update) → lote (for update).';
