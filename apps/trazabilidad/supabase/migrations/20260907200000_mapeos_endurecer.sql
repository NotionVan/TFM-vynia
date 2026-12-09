-- ============================================================
-- 021 — ENDURECER producto_mapeos (auditoría de calidad y seguridad, 7-sep)
--
-- La 020 puso `producto_mapeos` en uso por primera vez. La auditoría del mismo
-- día encontró que las reglas de negocio que `asignar_receta_a_producto`
-- comprueba con cuidado (receta final, validada y vigente; tenant de AMBAS
-- filas) **no se aplican donde de verdad se puede escribir**:
--
--   · `grants.sql:44` concede `insert, update` sobre la tabla a `authenticated`
--     desde la 001.
--   · La única política RLS es `tenant_id = current_tenant_id()`, que valida el
--     tenant de la PROPIA fila y nunca el de la receta referenciada.
--   · `trg_endurecido` es `before update or delete`: **el INSERT no pasa por
--     ningún control**.
--
-- Así que cualquier sesión válida podía hacer `POST /rest/v1/producto_mapeos`
-- y mapear su producto a una receta en borrador, intermedia, ya sustituida —o
-- de otro obrador—. `cerrar_dia_produccion` congela ese `receta_id` sin
-- revalidarlo, y de ahí sale el árbol del informe que se le enseña al
-- inspector. Con un solo tenant operativo no era explotable, pero incumple D22
-- («cada RPC valida el tenant de todas las filas que referencia») y el propio
-- criterio de `grants.sql:11-13` (D6): quien escriba a mano debe fallar por
-- PERMISOS, no solo por trigger.
--
-- Ahora que existe la RPC canónica, `producto_mapeos` deja de ser clase D.
-- ============================================================

-- ------------------------------------------------------------
-- 1) Cerrar la puerta lateral: se escribe por la RPC o no se escribe
-- ------------------------------------------------------------
revoke insert, update on public.producto_mapeos from authenticated;

comment on table public.producto_mapeos is
  'Solo activar/desactivar (T03 §4.6): DELETE y UPDATE de producto_id/receta_id prohibidos por trigger. '
  'El motor no lee esta tabla: cada produccion congela su receta_id al confirmarse el cierre. '
  'Desde la 021 NO es escribible directamente por `authenticated`: el unico camino es '
  'asignar_receta_a_producto / quitar_receta_de_producto, que validan tenant y vigencia de la receta.';

-- ------------------------------------------------------------
-- 2) Cinturón sobre tirantes: coherencia de tenant en la propia tabla
--
-- Aunque el grant ya esté revocado, la FK sigue siendo simple (D22 lo asume a
-- propósito) y `service_role` sí escribe. Este trigger es el equivalente de
-- `fn_alias_valida`, que hace exactamente esto para la otra tabla con
-- referencia polimórfica. Barato y cierra la clase entera de fallo.
-- ------------------------------------------------------------
create or replace function public.fn_mapeos_tenant_coherente()
returns trigger language plpgsql set search_path = '' as $$
declare tp uuid; tr uuid;
begin
  select tenant_id into tp from public.productos where id = new.producto_id;
  select tenant_id into tr from public.recetas   where id = new.receta_id;
  if tp is null or tr is null then
    raise exception 'producto_mapeos: el producto o la receta no existen';
  end if;
  if tp <> new.tenant_id or tr <> new.tenant_id then
    raise exception 'producto_mapeos: el producto o la receta pertenecen a otro obrador';
  end if;
  return new;
end $$;

drop trigger if exists trg_mapeo_tenant on public.producto_mapeos;
create trigger trg_mapeo_tenant before insert or update on public.producto_mapeos
  for each row execute function public.fn_mapeos_tenant_coherente();

-- ------------------------------------------------------------
-- 3) Retirar una receta devuelve sus productos a "sin receta"
--
-- `fn_recetas_endurecidas` permite a propósito desactivar una receta validada
-- («desactivar/reactivar sigue siendo operación de catálogo»), y `authenticated`
-- tiene UPDATE sobre `recetas`. Pero el mapeo se quedaba activo apuntando a
-- ella, y el siguiente cierre congelaba esa receta retirada en una fila
-- INMUTABLE: el informe del inspector expandiría el BOM de algo que se dejó de
-- usar. La RPC lo impide al ASIGNAR (`receta_no_vigente`) y nadie lo revisaba
-- después.
--
-- Se falla en ABIERTO a propósito: el producto vuelve a salir como hueco
-- `sin_receta` en el informe —visible y reparable— en vez de arrastrar en
-- silencio una receta que ya no representa lo que se hornea.
-- ------------------------------------------------------------
create or replace function public.fn_receta_retirada_desactiva_mapeos()
returns trigger language plpgsql set search_path = '' as $$
begin
  update public.producto_mapeos
     set activo = false, desactivado_en = now()
   where receta_id = new.id and activo;
  return new;
end $$;

drop trigger if exists trg_receta_retirada on public.recetas;
create trigger trg_receta_retirada after update on public.recetas
  for each row
  when (old.activa and not new.activa)
  execute function public.fn_receta_retirada_desactiva_mapeos();

-- ------------------------------------------------------------
-- 4) `quitar_receta_de_producto` valida el producto que referencia
--
-- Era la única de las tres que no lo hacía: se apoyaba en que la consulta al
-- mapeo lleva `tenant_id = t`. No permitía tocar filas ajenas —el filtro lo
-- impide— pero incumplía la contrapartida de D22, y el efecto observable era
-- que pasarle el producto de otro obrador devolvía `{"sin_cambios": true}`:
-- la app decía «guardado» sobre algo que no existe.
-- ------------------------------------------------------------
create or replace function public.quitar_receta_de_producto(
  p_producto_id uuid,
  p_canal       public.canal_captura default 'web')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  perfil uuid;
  t      uuid;
  mid    uuid;
begin
  perform set_config('app.canal', p_canal::text, true);
  perfil := public.fn_rpc_contexto(p_canal);
  t := public.current_tenant_id();

  if not exists (select 1 from public.productos
                  where id = p_producto_id and tenant_id = t and activo) then
    raise exception 'producto_no_encontrado: ese producto no existe o esta dado de baja';
  end if;

  select id into mid from public.producto_mapeos
   where tenant_id = t and producto_id = p_producto_id and activo;
  if mid is null then
    return jsonb_build_object('producto_id', p_producto_id, 'sin_cambios', true);
  end if;

  perform set_config('app.rpc', 'quitar_receta_de_producto', true);
  update public.producto_mapeos
     set activo = false, desactivado_en = now()
   where id = mid;

  return jsonb_build_object('mapeo_id', mid, 'producto_id', p_producto_id, 'activo', false);
end $$;

revoke all on function public.quitar_receta_de_producto(uuid, public.canal_captura)
  from public, anon;
grant execute on function public.quitar_receta_de_producto(uuid, public.canal_captura)
  to authenticated, service_role;
