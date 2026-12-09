-- ============================================================
-- 028 — El ticket de Mercadona materializa sus líneas (T65)
--
-- Reporte de Elena (VYNIA-GESTION-PEDIDOS-T): «en los tickets de Mercadona
-- incluidos en la recepción de traza. Tiene que venir los campos para poner el
-- producto y los números de lote de cada producto».
--
-- Causa: `srv_guardar_extraccion` materializa `recepcion_lineas` SOLO en el
-- objetivo 'recepcion' (flujo albarán). En el flujo Mercadona cada foto se
-- extrae con objetivo 'recepcion_foto' y su JSON se queda en
-- `recepcion_fotos.extraccion`: nadie convierte nunca la compra del ticket en
-- líneas. Consecuencias encadenadas:
--   · la cola web abre el borrador y pinta una tabla VACÍA — ni campo de
--     producto ni de nº de lote que rellenar (justo lo que reporta Elena);
--   · `confirmar_recepcion` es inalcanzable: el trigger de inmutabilidad corta
--     con «recepciones: no se confirma sin líneas»;
--   · y como no hay líneas, tampoco hay lotes: por eso el ticket de super
--     lleva 0 usos de 28 recepciones desde julio.
--
-- Arreglo: en el objetivo 'recepcion_foto', cuando la foto es el TICKET (la
-- única que aporta la lista de la compra, T06 §7), se materializan sus líneas
-- en `recepcion_lineas` igual que hace el albarán con las suyas.
--
-- Lo que este cambio NO hace, a propósito:
--   · No inventa lote ni caducidad. El ticket no los trae (T06 §7): quedan NULL
--     y los teclea la persona leyendo las etiquetas de cada producto. Ese es el
--     dato que Elena pide poder escribir, y sigue exigiéndolo la confirmación.
--   · No implementa la fusión etiqueta↔línea (T06 §10, D5/D6): eso es servicio
--     propio con scores en BD y no hace falta para desatascar la captura.
--   · No regenera: si el borrador ya tiene líneas, no se toca ninguna. Un
--     borrador Mercadona vive 24-48 h y entre foto y foto la persona ya ha
--     podido teclear números de lote; re-extraer no puede borrárselos.
-- ============================================================

create or replace function public.srv_guardar_extraccion(
  p_tenant   uuid,
  p_perfil   uuid,
  p_objetivo text,          -- 'recepcion' | 'recepcion_foto' | 'cierre'
  p_id       uuid,
  p_sobre    jsonb,
  p_canal    public.canal_captura default 'bot')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  extr    jsonb := p_sobre->'extraccion';
  modelo  text  := p_sobre->'metadatos'->>'modelo';
  pversion text := p_sobre->'metadatos'->>'prompt_version';
  valida  boolean := coalesce((p_sobre->'metadatos'->>'valida')::boolean, true);
  legible boolean;
  linea   jsonb;
  n_lineas int := 0;
begin
  perform public.fn_srv_contexto(p_tenant, p_perfil, p_canal, 'srv_guardar_extraccion');
  if p_sobre->'metadatos' is null or extr is null then
    raise exception 'sobre_invalido: se espera {extraccion, metadatos} (T06 §4.7)';
  end if;
  legible := valida and not coalesce((extr->>'ilegible')::boolean, false);

  if p_objetivo = 'recepcion' then
    select * into r from public.recepciones
     where id = p_id and tenant_id = p_tenant;
    if not found then
      raise exception 'recepcion_no_encontrada: ese borrador no existe en este obrador';
    end if;
    if r.estado <> 'borrador' then
      raise exception 'recepcion_no_borrador: la recepción ya está %', r.estado;
    end if;
    update public.recepciones
       set extraccion_bruta = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;
    -- Líneas en borrador: regeneradas desde la extracción válida y legible.
    delete from public.recepcion_lineas where recepcion_id = p_id and tenant_id = p_tenant;
    if legible then
      for linea in select * from jsonb_array_elements(coalesce(extr->'lineas', '[]'::jsonb))
      loop
        insert into public.recepcion_lineas
          (tenant_id, recepcion_id, descripcion_original,
           n_lote, caducidad, cantidad, unidad, confianza, extraido)
        values
          (p_tenant, p_id, linea->>'texto_original',
           linea->'numero_lote'->>'valor',
           (linea->'caducidad'->>'valor')::date,
           (linea->'cantidad'->>'valor')::numeric,
           linea->'unidad'->>'valor',
           jsonb_build_object(
             'producto_texto', linea->'producto_texto'->'confianza',
             'cantidad',       linea->'cantidad'->'confianza',
             'unidad',         linea->'unidad'->'confianza',
             'numero_lote',    linea->'numero_lote'->'confianza',
             'caducidad',      linea->'caducidad'->'confianza'),
           linea);
        n_lineas := n_lineas + 1;
      end loop;
    end if;
    return jsonb_build_object('objetivo', 'recepcion', 'id', p_id, 'lineas', n_lineas);

  elsif p_objetivo = 'recepcion_foto' then
    select f.*, rc.estado as estado_recepcion into r
      from public.recepcion_fotos f
      join public.recepciones rc on rc.id = f.recepcion_id
     where f.id = p_id and f.tenant_id = p_tenant;
    if not found then
      raise exception 'foto_no_encontrada: esa foto no existe en este obrador';
    end if;
    if r.estado_recepcion <> 'borrador' then
      raise exception 'recepcion_no_borrador: la recepción ya está %', r.estado_recepcion;
    end if;
    update public.recepcion_fotos
       set extraccion = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;

    -- El ticket es la lista de la compra: es lo que da a la persona una fila
    -- por producto donde escribir el ingrediente y el nº de lote. La etiqueta
    -- no crea líneas (su fusión es T06 §10, servicio aparte).
    if r.tipo = 'ticket' and legible
       and not exists (select 1 from public.recepcion_lineas
                        where recepcion_id = r.recepcion_id and tenant_id = p_tenant) then
      for linea in select * from jsonb_array_elements(coalesce(extr->'lineas', '[]'::jsonb))
      loop
        insert into public.recepcion_lineas
          (tenant_id, recepcion_id, descripcion_original,
           n_lote, caducidad, cantidad, unidad, confianza, extraido)
        values
          (p_tenant, r.recepcion_id, linea->>'texto_original',
           null,   -- el ticket NO trae lote (T06 §7): lo teclea la persona
           null,   -- ni caducidad, por lo mismo
           (linea->'cantidad'->>'valor')::numeric,
           linea->'unidad'->>'valor',
           jsonb_build_object(
             'producto_texto', linea->'producto_texto'->'confianza',
             'cantidad',       linea->'cantidad'->'confianza',
             'unidad',         linea->'unidad'->'confianza'),
           linea);
        n_lineas := n_lineas + 1;
      end loop;
    end if;
    return jsonb_build_object('objetivo', 'recepcion_foto', 'id', p_id,
                              'recepcion_id', r.recepcion_id, 'lineas', n_lineas);

  elsif p_objetivo = 'cierre' then
    select * into r from public.cierres_dia
     where id = p_id and tenant_id = p_tenant;
    if not found then
      raise exception 'cierre_no_encontrado: ese cierre no existe en este obrador';
    end if;
    if r.estado <> 'borrador' then
      raise exception 'cierre_no_borrador: el cierre ya está %', r.estado;
    end if;
    update public.cierres_dia
       set extraccion_bruta = p_sobre, modelo_version = modelo, prompt_version = pversion
     where id = p_id;
    return jsonb_build_object('objetivo', 'cierre', 'id', p_id);
  end if;

  raise exception 'objetivo_invalido: % (se espera recepcion, recepcion_foto o cierre)', p_objetivo;
end $$;

comment on function public.srv_guardar_extraccion(uuid,uuid,text,uuid,jsonb,public.canal_captura) is
  'T34/T65: persiste el sobre {extraccion, metadatos} y materializa líneas en borrador — del albarán y, desde la 028, también del ticket de Mercadona (sin lote ni caducidad: los pone la persona).';
