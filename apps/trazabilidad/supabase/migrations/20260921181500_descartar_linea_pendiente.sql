-- ============================================================
-- 031 — DESCARTAR UNA LÍNEA PENDIENTE DE UN CIERRE YA CONFIRMADO.
--
-- Origen: Javi, 21-sep-2026, sobre el bloque «Líneas pendientes de días ya
-- cerrados» de Cierres. Al confirmar un cierre, toda línea de la hoja sin
-- producto o sin cantidad NO crea producción y se estampa en
-- `cierres_dia.lineas_pendientes` (007). Hasta hoy la pantalla solo ofrecía
-- «Dar de alta» (exige producto y cantidad reales): una línea que era basura de
-- lectura de la foto («<- Bollaol = 2») no tenía salida y se quedaba semanas
-- contando como «producción sin registrar» en el informe del día.
--
-- CRITERIO (restricción #2 del CLAUDE.md): un cierre confirmado es inmutable y
-- esto es un registro de compliance. NO se borra la línea ni se edita el jsonb
-- de `cierres_dia`: se escribe una fila NUEVA en una tabla append-only que dice
-- «la línea nº N de este cierre se descartó, la descartó X, este día, por este
-- motivo, y esto era lo que decía». `cierres_dia` no se toca (su trigger sigue
-- rechazando cualquier UPDATE sobre un confirmado) y `lineas_pendientes` sigue
-- siendo lo que la hoja dijo el día del cierre.
--
-- Identidad de la línea: su posición (0-based) en `lineas_pendientes`. Es
-- estable porque el array se estampa una sola vez, en la confirmación, y el
-- cierre confirmado no admite UPDATE. Además se guarda copia literal de la
-- línea (`linea`) para que el descarte se entienda sin abrir el cierre.
--
-- EFECTO EN EL INFORME (fn_informe_payload, reescrita al final):
--   · la línea descartada deja de contar como `producciones_sin_registrar` y
--     como hueco (`resumen_huecos.produccion_sin_registrar`): alguien la revisó
--     y decidió que no era producción.
--   · pero NO desaparece: el payload gana una sección `lineas_descartadas`
--     (línea original + motivo + quién + cuándo) para que el inspector vea que
--     se decidió y por qué, en vez de una omisión sin explicar.
--   · la sección SOLO existe si hay algún descarte. Así el payload de todo día
--     sin descartes es byte a byte el de antes y ningún informe ya fijado pasa a
--     «difiere del fijado» por culpa de esta migración.
--   · un día con informe ya fijado que contaba la línea: el fijado NO se toca
--     (D14). La vista viva pasa a diferir → badge «difiere del fijado» y quien
--     quiera que el papel refleje el descarte vuelve a fijar (versión N+1).
--     La RPC lo avisa en `informes_fijados`, como anular_recepcion (030).
--
-- Migración ADITIVA: tabla nueva, RPC nueva y `create or replace` de una
-- función (fn_informe_payload) con la definición de la 030 + los tres cambios
-- de arriba. No altera columnas ni datos existentes.
-- ============================================================

-- ---------- A — Tabla append-only de descartes ----------
create table public.cierre_lineas_descartadas (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id),
  cierre_id      uuid not null references public.cierres_dia(id),
  indice         integer not null check (indice >= 0),   -- posición en cierres_dia.lineas_pendientes
  linea          jsonb not null,                         -- copia literal de la línea descartada
  motivo         text not null check (coalesce(trim(motivo), '') <> ''),
  descartada_en  timestamptz not null default now(),
  descartada_por uuid references public.perfiles(id),
  canal          public.canal_captura not null,
  -- Una línea se descarta UNA vez: la decisión no se pisa ni se reescribe el motivo.
  unique (cierre_id, indice)
);

comment on table public.cierre_lineas_descartadas is
  'Líneas pendientes de un cierre confirmado que una persona revisó y decidió que no eran '
  'producción (basura de lectura de la foto, duplicada…). Append-only: el cierre no se toca; '
  'informe_dia deja de contarlas como hueco y las muestra aparte con su motivo.';

create index cierre_lineas_descartadas_cierre
  on public.cierre_lineas_descartadas (tenant_id, cierre_id);

-- ---------- RLS (restricción #1) ----------
alter table public.cierre_lineas_descartadas enable row level security;
create policy aislamiento_tenant on public.cierre_lineas_descartadas
  for all
  using (tenant_id = public.current_tenant_id())
  with check (tenant_id = public.current_tenant_id());

-- ---------- Grants ----------
-- El REVOKE va primero (ver registros_appcc, 021): Supabase concede por defecto
-- INSERT/UPDATE/DELETE a authenticated sobre toda tabla nueva de `public`.
revoke all on public.cierre_lineas_descartadas from anon, authenticated;
grant all on public.cierre_lineas_descartadas to service_role;
grant select on public.cierre_lineas_descartadas to authenticated;

-- ---------- Triggers ----------
create trigger trg_audit after insert or update or delete on public.cierre_lineas_descartadas
  for each row execute function public.fn_audit();
create trigger trg_ao before update or delete on public.cierre_lineas_descartadas
  for each row execute function public.fn_append_only();
create trigger trg_solo_rpc before insert on public.cierre_lineas_descartadas
  for each row execute function public.fn_insert_solo_rpc('descartar_linea_pendiente');

-- ---------- B — RPC: descartar una línea pendiente ----------
create or replace function public.descartar_linea_pendiente(
  p_cierre_id uuid,
  p_indice    integer,
  p_motivo    text,
  p_canal     public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil  uuid;
  t       uuid;
  cierre  record;
  linea   jsonb;
  previa  record;
  nuevo   uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'motivo_obligatorio: di por qué se descarta la línea (queda escrito en el registro y en el informe)';
  end if;

  select * into cierre from public.cierres_dia
   where id = p_cierre_id and tenant_id = t;
  if not found then
    raise exception 'cierre_no_encontrado: ese cierre no existe en este obrador';
  end if;
  if cierre.estado <> 'confirmado' then
    raise exception 'cierre_no_confirmado: solo se descartan líneas pendientes de un cierre confirmado (estado: %)', cierre.estado;
  end if;

  if p_indice is null or p_indice < 0
     or p_indice >= jsonb_array_length(coalesce(cierre.lineas_pendientes, '[]'::jsonb)) then
    raise exception 'linea_no_encontrada: ese cierre no tiene una línea pendiente nº %', p_indice;
  end if;
  linea := cierre.lineas_pendientes -> p_indice;

  -- Idempotente: un doble clic o un reintento no pisa el motivo original.
  select * into previa from public.cierre_lineas_descartadas
   where cierre_id = cierre.id and indice = p_indice;
  if found then
    return jsonb_build_object(
      'cierre_id', cierre.id, 'indice', p_indice, 'resultado', 'ya_descartada',
      'descartada_en', previa.descartada_en, 'motivo', previa.motivo,
      'informes_fijados', public.fn_informes_fijados_en(cierre.fecha));
  end if;

  perform set_config('app.motivo', trim(p_motivo), true);
  perform set_config('app.rpc', 'descartar_linea_pendiente', true);
  insert into public.cierre_lineas_descartadas
    (tenant_id, cierre_id, indice, linea, motivo, descartada_por, canal)
  values (t, cierre.id, p_indice, linea, trim(p_motivo), perfil, p_canal)
  returning id into nuevo;
  perform set_config('app.rpc', '', true);
  perform set_config('app.motivo', '', true);

  return jsonb_build_object(
    'cierre_id', cierre.id, 'fecha', cierre.fecha, 'indice', p_indice,
    'resultado', 'descartada', 'descarte_id', nuevo,
    'informes_fijados', public.fn_informes_fijados_en(cierre.fecha));
end $$;

comment on function public.descartar_linea_pendiente(uuid, integer, text, public.canal_captura) is
  '031: marca como descartada (con motivo obligatorio) una línea pendiente de un cierre confirmado. '
  'No borra ni edita el cierre: escribe en cierre_lineas_descartadas (append-only). Idempotente.';

-- ---------- C — El informe cuenta lo que sigue pendiente y enseña lo descartado ----------
-- Idéntica a la de la 030 salvo:
--   (1) `producciones_sin_registrar` y `resumen_huecos.produccion_sin_registrar`
--       excluyen las líneas con descarte (posición = indice, vía WITH ORDINALITY);
--   (2) `lineas_descartadas`: sección nueva, presente SOLO si hay descartes
--       (para no alterar el hash de ningún día que no los tenga).
create or replace function public.fn_informe_payload(p_fecha date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'fecha', p_fecha,
    'producciones', (
      select coalesce(jsonb_agg(public.trazabilidad_produccion(p.id) order by p.lote_interno), '[]'::jsonb)
        from public.producciones p
       where p.fecha = p_fecha and p.corregida_por is null
         and p.tenant_id = public.current_tenant_id()),
    'producciones_sin_registrar', (
      select coalesce(jsonb_agg(lp.linea || jsonb_build_object('motivo', 'produccion_sin_registrar')), '[]'::jsonb)
        from public.cierres_dia c,
             lateral (select value as linea, ord
                        from jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb)) with ordinality as e(value, ord)) lp
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()
         and not exists (select 1 from public.cierre_lineas_descartadas d
                          where d.cierre_id = c.id and d.indice = lp.ord - 1)),
    'recepciones', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'recepcion_id', r.id, 'estado', r.estado,
          'proveedor', (select pv.nombre from public.proveedores pv where pv.id = r.proveedor_id),
          'check_etiquetado_sg', r.check_etiquetado_sg,
          'etiquetado_incidencia', r.etiquetado_incidencia,
          'temperatura_estado', r.temperatura_estado,
          'temperatura_rango', r.temperatura_rango,
          'lineas', (select coalesce(jsonb_agg(jsonb_build_object(
                       'descripcion', rl.descripcion_original,
                       'ingrediente', (select i.nombre from public.ingredientes i where i.id = rl.ingrediente_id),
                       'n_lote', rl.n_lote, 'caducidad', rl.caducidad,
                       'lote', (select public.fn_lote_json(l.id) from public.lotes l
                                 where l.recepcion_linea_id = rl.id and l.corregido_por is null))), '[]'::jsonb)
                       from public.recepcion_lineas rl
                      where rl.recepcion_id = r.id and rl.corregida_por is null
                        and rl.anulada_en is null))
          order by r.creado_en), '[]'::jsonb)
        from public.recepciones r
       where r.fecha = p_fecha and r.estado <> 'descartada'
         and r.tenant_id = public.current_tenant_id()),
    'aperturas_lote', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'momento_registro', a.creado_en,
          'accion', case when (a.datos_despues->>'estado') = 'abierto' then 'abierto' else 'agotado' end,
          'lote', public.fn_lote_json((a.datos_despues->>'id')::uuid),
          'autor', (select pf.nombre from public.perfiles pf where pf.id = a.autor_perfil_id),
          'canal', a.canal)
          order by a.creado_en), '[]'::jsonb)
        from public.audit_log a
       where a.tabla = 'lotes' and a.rpc in ('abrir_lote','agotar_lote')
         and a.tenant_id = public.current_tenant_id()
         and ((a.datos_despues->>'fecha_apertura')::date = p_fecha and (a.datos_despues->>'estado') = 'abierto'
              or (a.datos_despues->>'fecha_agotamiento')::date = p_fecha and (a.datos_despues->>'estado') = 'agotado')),
    'contraste_pedidos', (
      select c.contraste_pedidos from public.cierres_dia c
       where c.fecha = p_fecha and c.estado = 'confirmado'
         and c.tenant_id = public.current_tenant_id()),
    'resumen_huecos', jsonb_build_object(
      'motor', (
        select coalesce(jsonb_agg(h), '[]'::jsonb)
          from public.producciones p,
               lateral jsonb_array_elements(coalesce(public.trazabilidad_produccion(p.id)->'huecos', '[]'::jsonb)) h
         where p.fecha = p_fecha and p.corregida_por is null
           and p.tenant_id = public.current_tenant_id()),
      'produccion_sin_registrar', (
        select count(*) from public.cierres_dia c,
               lateral jsonb_array_elements(coalesce(c.lineas_pendientes, '[]'::jsonb)) with ordinality as e(value, ord)
         where c.fecha = p_fecha and c.estado = 'confirmado'
           and c.tenant_id = public.current_tenant_id()
           and not exists (select 1 from public.cierre_lineas_descartadas d
                            where d.cierre_id = c.id and d.indice = e.ord - 1)),
      'captura', jsonb_build_object(
        'temperaturas_pendientes', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'confirmada' and r.temperatura_estado = 'pendiente'
            and r.tenant_id = public.current_tenant_id()),
        'recepciones_borrador', (select count(*) from public.recepciones r
          where r.fecha = p_fecha and r.estado = 'borrador'
            and r.tenant_id = public.current_tenant_id()),
        'cierre_confirmado', exists (select 1 from public.cierres_dia c
          where c.fecha = p_fecha and c.estado = 'confirmado'
            and c.tenant_id = public.current_tenant_id()))))
  || case when exists (select 1 from public.cierre_lineas_descartadas d
                         join public.cierres_dia c on c.id = d.cierre_id
                        where c.fecha = p_fecha and c.estado = 'confirmado'
                          and c.tenant_id = public.current_tenant_id()
                          and d.tenant_id = public.current_tenant_id())
       then jsonb_build_object('lineas_descartadas', (
         select jsonb_agg(d.linea || jsonb_build_object(
                  'motivo_descarte', d.motivo,
                  'descartada_en', d.descartada_en,
                  'descartada_por', (select pf.nombre from public.perfiles pf where pf.id = d.descartada_por),
                  'canal', d.canal)
                order by d.indice)
           from public.cierre_lineas_descartadas d
           join public.cierres_dia c on c.id = d.cierre_id
          where c.fecha = p_fecha and c.estado = 'confirmado'
            and c.tenant_id = public.current_tenant_id()
            and d.tenant_id = public.current_tenant_id()))
       else '{}'::jsonb end
$$;

-- ---------- Grants de la RPC ----------
revoke execute on function
  public.descartar_linea_pendiente(uuid, integer, text, public.canal_captura)
from public, anon;
grant execute on function
  public.descartar_linea_pendiente(uuid, integer, text, public.canal_captura)
to authenticated, service_role;
