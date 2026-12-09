-- ============================================================
-- 031 — CORREGIR UNA RECETA YA VALIDADA (versión nueva con corrige_a)
--
-- Origen: Elena abre una receta validada y no puede cambiar nada, ni siquiera
-- el Rendimiento que quedó vacío al validar (la columna nació en la 012 y una
-- receta sin él se validaba igual). La única salida era «Duplicar receta…», que
-- exige OTRO nombre.
--
-- La función que lo resuelve está diseñada desde la 001 (esquema-001 §2.3 y §5,
-- T03 §6.5) y las guardas de los triggers la esperan por su nombre
-- (`fn_rpc_activa(array['corregir_receta_validada'])`), pero NUNCA se escribió.
-- Aquí se construye. No se borra nada: una receta validada tiene demasiado
-- colgando (producciones.receta_id congelado, producto_mapeos, elaboraciones,
-- informes fijados, audit_log) y `recetas` prohíbe el DELETE por trigger.
--
-- FLUJO en DOS pasos, espejo del alta (borrador → validada):
--   1) corregir_receta_validada(receta, motivo)  → crea un BORRADOR editable,
--      copia de la validada (líneas incluidas) con `corrige_a` y motivo. La
--      validada SIGUE vigente mientras tanto: ningún cierre ni informe cambia.
--   2) validar_receta(borrador)                  → si el borrador es una
--      corrección, en la misma transacción: marca la vieja `corregida_por`,
--      valida la nueva y repunta los mapeos producto→receta. Descartar el
--      borrador (descartar_receta_borrador) cancela la corrección sin rastro
--      en la vigente.
--
-- Qué NO cambia (por diseño, ya documentado en T03 §6.5 / esquema-001 §4.3):
--   · producciones.receta_id de días pasados sigue apuntando a la versión de
--     entonces (inmutable). El motor sigue la cadena hasta la cabeza, así que
--     la VISTA VIVA de un día pasado NO fijado pasará a expandir la versión
--     nueva. Los informes FIJADOS no se tocan y el día muestra el badge de
--     divergencia. validar_receta devuelve cuántas producciones y días fijados
--     quedan afectados, para decirlo en pantalla.
--   · Los cierres FUTUROS congelan la versión nueva (los mapeos se repuntan).
--
-- Cambios de esquema (aditivos):
--   · Los índices únicos de nombre/slug «vigentes» dejan fuera al BORRADOR de
--     una corrección (corrige_a no nulo y sin validar): coexiste con la
--     validada que corrige, que sigue siendo la vigente hasta el swap.
-- ============================================================

-- ---------- A — Un borrador de corrección no compite con su original ----------
drop index if exists public.recetas_nombre_vigente;
create unique index recetas_nombre_vigente
  on public.recetas (tenant_id, nombre)
  where corregida_por is null and activa and (corrige_a is null or validada_en is not null);

drop index if exists public.recetas_slug_vigente;
create unique index recetas_slug_vigente
  on public.recetas (tenant_id, slug)
  where corregida_por is null and activa and (corrige_a is null or validada_en is not null);

-- Como mucho UN borrador de corrección abierto por receta (idempotencia + evita
-- dos correcciones simultáneas que se pisarían en el swap).
create unique index if not exists recetas_una_correccion_abierta
  on public.recetas (corrige_a)
  where corrige_a is not null and validada_en is null and activa;

-- ============================================================
-- B — corregir_receta_validada: abre el borrador de corrección
-- ============================================================
create or replace function public.corregir_receta_validada(
  p_receta_id uuid,
  p_motivo    text,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  vieja record;
  abierta uuid;
  nueva uuid;
  v_motivo text := trim(coalesce(p_motivo, ''));
  v_rend text;
  v_rend_pdf boolean := false;
  n int;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into vieja from public.recetas
   where id = p_receta_id and tenant_id = t
   for update;
  if not found then
    raise exception 'receta_no_encontrada: esa receta no existe en este obrador';
  end if;
  if vieja.validada_en is null then
    raise exception 'receta_sin_validar: esa receta es un borrador; edítala directamente';
  end if;
  if vieja.corregida_por is not null then
    raise exception 'receta_no_vigente: esa versión ya fue sustituida por otra; corrige la vigente';
  end if;
  if not vieja.activa then
    raise exception 'receta_retirada: esa receta está desactivada; no se corrige';
  end if;
  if v_motivo = '' then
    raise exception 'motivo_obligatorio: indica por qué se corrige la receta (queda en el histórico)';
  end if;

  -- Idempotente: si ya hay una corrección abierta de esta receta, se devuelve.
  select id into abierta from public.recetas
   where tenant_id = t and corrige_a = vieja.id and validada_en is null and activa;
  if abierta is not null then
    return jsonb_build_object('receta_id', abierta, 'corrige_a', vieja.id, 'idempotente', true);
  end if;

  -- Si la validada no tiene rendimiento pero su PDF sí lo traía, se PROPONE en
  -- el borrador (R4: nada se da por bueno sin que una persona lo valide).
  v_rend := nullif(trim(coalesce(vieja.rendimiento, '')), '');
  if v_rend is null and vieja.pdf_id is not null then
    select nullif(trim(pdf.extraccion->'extraccion'->'receta'->'rendimiento'->>'valor'), '')
      into v_rend
      from public.receta_pdfs pdf
     where pdf.id = vieja.pdf_id and pdf.tenant_id = t;
    v_rend_pdf := v_rend is not null;
  end if;

  perform set_config('app.rpc', 'corregir_receta_validada', true);

  insert into public.recetas
    (tenant_id, nombre, slug, tipo, pdf_id, rendimiento, corrige_a, motivo_correccion)
  values
    (t, vieja.nombre, vieja.slug, vieja.tipo, vieja.pdf_id, v_rend, vieja.id, v_motivo)
  returning id into nueva;

  -- Las líneas se copian tal cual; una subreceta se repunta a la CABEZA de su
  -- cadena (si la intermedia se corrigió después, la nueva versión ya nace
  -- apuntando a la vigente).
  insert into public.receta_lineas (tenant_id, receta_id, ingrediente_id, subreceta_id, cantidad, unidad)
  select t, nueva, rl.ingrediente_id,
         case when rl.subreceta_id is null then null
              else public.fn_receta_cabeza(rl.subreceta_id) end,
         rl.cantidad, rl.unidad
    from public.receta_lineas rl
   where rl.receta_id = vieja.id and rl.tenant_id = t
   order by rl.creado_en, rl.id;
  get diagnostics n = row_count;

  perform set_config('app.rpc', '', true);

  return jsonb_build_object(
    'receta_id', nueva, 'corrige_a', vieja.id, 'estado', 'borrador',
    'lineas', n, 'rendimiento_propuesto_del_pdf', v_rend_pdf);
end $$;

-- ============================================================
-- C — validar_receta: además, cierra la corrección si el borrador lo es
--     (misma firma que la 012; create or replace)
-- ============================================================
create or replace function public.validar_receta(
  p_receta_id uuid,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t uuid;
  rec record;
  vieja record;
  n int;
  n_sin_cantidad int;
  avisos text[] := array[]::text[];
  movidos int := 0;
  m record;
  familia uuid[];
  n_prod int := 0;
  n_dias int := 0;
  n_dias_fijados int := 0;
  n_elab int := 0;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  select * into rec from public.recetas where id = p_receta_id and tenant_id = t for update;
  if not found then
    raise exception 'receta_no_encontrada: esa receta no existe en este obrador';
  end if;
  if rec.validada_en is not null then
    raise exception 'receta_ya_validada: esta receta ya se validó el %',
      (rec.validada_en at time zone 'Europe/Madrid')::date;
  end if;
  select count(*), count(*) filter (where cantidad is null)
    into n, n_sin_cantidad
    from public.receta_lineas where receta_id = p_receta_id and tenant_id = t;
  if n = 0 then
    raise exception 'receta_sin_lineas: no se valida una receta sin componentes';
  end if;

  -- Avisos (no bloquean: el flujo de Elena no se para por un hueco; la web los
  -- enseña antes de validar y esto los deja dichos también en la respuesta).
  if nullif(trim(coalesce(rec.rendimiento, '')), '') is null then
    avisos := array_append(avisos, 'sin_rendimiento');
  end if;
  if n_sin_cantidad > 0 then
    avisos := array_append(avisos, 'lineas_sin_cantidad');
  end if;

  if rec.corrige_a is not null then
    -- ---------- Es la corrección de una validada: swap atómico ----------
    select * into vieja from public.recetas
     where id = rec.corrige_a and tenant_id = t for update;
    if not found then
      raise exception 'correccion_invalida: la receta que se corrige no existe en este obrador';
    end if;
    if vieja.validada_en is null or vieja.tipo <> rec.tipo or vieja.slug <> rec.slug then
      raise exception 'correccion_invalida: el borrador no corresponde a la receta que dice corregir';
    end if;
    if vieja.corregida_por is not null then
      raise exception 'correccion_obsoleta: la receta original ya fue sustituida por otra versión; descarta este borrador y vuelve a corregir la vigente';
    end if;
    if not vieja.activa then
      raise exception 'receta_retirada: la receta original se desactivó; descarta este borrador';
    end if;
    if not rec.activa then
      raise exception 'correccion_cancelada: este borrador de corrección se canceló; abre una nueva desde la receta validada';
    end if;
    if trim(rec.nombre) = '' then
      raise exception 'nombre_vacio: la receta necesita un nombre';
    end if;
    -- Si en la corrección se renombró, que no choque con OTRA receta vigente (antes de
    -- tocar nada: el índice único lo diría igual, pero después del swap y sin explicación).
    if exists (select 1 from public.recetas o
                where o.tenant_id = t and o.nombre = rec.nombre
                  and o.id <> vieja.id and o.id <> rec.id
                  and o.corregida_por is null and o.activa
                  and (o.corrige_a is null or o.validada_en is not null)) then
      raise exception 'receta_nombre_existe: ya hay otra receta vigente llamada «%»; cambia el nombre antes de validar', rec.nombre;
    end if;

    -- 1) La vieja pasa a «sustituida». Bajo la RPC canónica de la que el trigger
    --    fn_recetas_endurecidas solo deja marcar corregida_por.
    perform set_config('app.rpc', 'corregir_receta_validada', true);
    update public.recetas set corregida_por = rec.id where id = vieja.id;

    -- 2) Los productos que la tenían asignada pasan a la versión nueva: desactivar
    --    ANTES de activar (índice único parcial tenant+producto where activo).
    for m in select id, producto_id from public.producto_mapeos
              where tenant_id = t and receta_id = vieja.id and activo
    loop
      update public.producto_mapeos
         set activo = false, desactivado_en = now() where id = m.id;
      insert into public.producto_mapeos (tenant_id, producto_id, receta_id)
      values (t, m.producto_id, rec.id);
      movidos := movidos + 1;
    end loop;
  end if;

  perform set_config('app.rpc', 'validar_receta', true);
  update public.recetas
     set validada_en = now(), validada_por = perfil
   where id = p_receta_id;
  perform set_config('app.rpc', '', true);

  if rec.corrige_a is not null then
    -- Informe de impacto (solo lectura): qué queda afectado en la vista viva.
    select array_agg(f) into familia from public.fn_receta_familia(p_receta_id) f;
    select count(*), count(distinct fecha)
      into n_prod, n_dias
      from public.producciones
     where tenant_id = t and corregida_por is null and receta_id = any (familia);
    select count(distinct ig.fecha) into n_dias_fijados
      from public.informes_generados ig
     where ig.tenant_id = t
       and ig.fecha in (select p.fecha from public.producciones p
                         where p.tenant_id = t and p.corregida_por is null
                           and p.receta_id = any (familia));
    select count(*) into n_elab
      from public.elaboraciones e
     where e.tenant_id = t and e.corregida_por is null and e.receta_id = any (familia);
  end if;

  return jsonb_build_object(
    'receta_id', p_receta_id, 'estado', 'validada', 'lineas', n,
    'avisos', to_jsonb(avisos),
    'corrige_a', rec.corrige_a,
    'mapeos_movidos', movidos,
    'impacto', case when rec.corrige_a is null then null else jsonb_build_object(
      'producciones_pasadas', n_prod,
      'dias_afectados', n_dias,
      'dias_con_informe_fijado', n_dias_fijados,
      'elaboraciones', n_elab) end);
end $$;

-- ---------- Grants: superficie de la web (authenticated) ----------
revoke execute on function public.corregir_receta_validada(uuid, text, public.canal_captura) from public, anon;
grant  execute on function public.corregir_receta_validada(uuid, text, public.canal_captura) to authenticated, service_role;

comment on function public.corregir_receta_validada(uuid, text, public.canal_captura) is
  '031 (T03 §6.5): abre un BORRADOR de corrección de una receta validada (copia con líneas, corrige_a y motivo). La validada sigue vigente hasta validar_receta. Idempotente.';
comment on function public.validar_receta(uuid, public.canal_captura) is
  'T50/T73 + 031: congela un borrador (validada_en/por; exige >=1 línea). Si el borrador corrige una validada, sustituye la vieja (corregida_por), repunta los mapeos producto→receta y devuelve el informe de impacto.';
