-- ============================================================
-- 044 — Una línea de recepción solo se cuelga de una recepción de SU obrador.
--
-- Origen: el hueco preexistente que encontró el PR #68 (21-sep-2026) y que la
-- suite `recepcion_lineas_manuales.sql` dejó anotado sin cubrir; ítem 23 de la
-- deuda técnica de las apps de Vynia (cerebro). Numeración: 042 y 043 quedan
-- reservadas por el plan de la 041 (exclusión anti-solapes e índice de nombre).
--
-- EL AGUJERO. Un usuario autenticado del obrador B inserta en
-- `recepcion_lineas` una fila con `tenant_id = B` (la RLS lo deja: solo mira el
-- tenant de la línea) y el `recepcion_id` de un borrador del obrador A. El
-- trigger `fn_recepcion_lineas_inmutabilidad` lee la recepción con los permisos
-- de quien inserta, o sea bajo RLS: no ve la de A, `est` queda NULL, y
-- `NULL <> 'borrador'` no es verdadero, así que la línea pasa. Cuando A confirma
-- su borrador, `confirmar_recepcion` la cuenta y crea un lote de A con un
-- ingrediente de B. Explotable solo conociendo el UUID del borrador (aleatorio),
-- pero desde el 21-sep el obrador `demo` comparte proyecto con Vynia.
--
-- QUÉ HACE. UN `create or replace` de la función del trigger: el cuerpo vigente
-- (030) más una comprobación al principio, en INSERT y UPDATE:
--   · la recepción tiene que existir para quien escribe (bajo RLS, o sea en su
--     obrador), y
--   · su `tenant_id` tiene que ser el de la línea (cubre también a las RPC
--     `security definer`, que no pasan por RLS).
-- Cero tablas, columnas o índices: no toma más lock que el de su fila de
-- `pg_proc` durante milisegundos, y no necesita ventana fuera del horario del
-- obrador.
--
-- POR QUÉ NO QUITA NADA LEGÍTIMO. Todos los caminos que crean líneas (web,
-- `srv_guardar_extraccion`, correcciones) las cuelgan de una recepción del
-- mismo obrador: es lo que comprueba `confirmar_recepcion` al leerla con
-- `tenant_id = current_tenant_id()`. Una línea con otro tenant que su recepción
-- no tiene sentido en ningún flujo. DELETE no cambia: borrar exige ver la fila
-- (RLS) y el borrador.
--
-- ROLLBACK. Volver a ejecutar el `create or replace` de la 030
-- (20260911100000_anular_recepcion_y_lineas.sql, bloque de esta función).
-- ============================================================

create or replace function public.fn_recepcion_lineas_inmutabilidad()
returns trigger language plpgsql set search_path = '' as $$
declare
  est public.estado_recepcion;
  t_rcp uuid;
begin
  select estado, tenant_id into est, t_rcp from public.recepciones
   where id = coalesce(new.recepcion_id, old.recepcion_id);
  if tg_op = 'DELETE' then
    if est <> 'borrador' then
      raise exception 'recepcion_lineas: DELETE solo en borrador';
    end if;
    return old;
  end if;
  -- 044: la recepción existe para quien escribe y es del mismo obrador que la línea.
  if t_rcp is null then
    raise exception 'recepcion_no_encontrada: esa recepción no existe en este obrador';
  end if;
  if t_rcp <> new.tenant_id then
    raise exception 'recepcion_lineas: la línea y su recepción son de obradores distintos';
  end if;
  if tg_op = 'INSERT' then
    if est <> 'borrador' then
      if not public.fn_rpc_activa(array['corregir_recepcion_confirmada']) then
        raise exception 'recepcion_lineas: no se añaden líneas a una recepción %', est;
      end if;
      if new.corrige_a is null then
        raise exception 'recepcion_lineas: una línea sobre confirmada debe corregir a otra (corrige_a)';
      end if;
    end if;
    return new;
  end if;
  if est <> 'borrador' then
    -- 030: quitar una línea de un albarán confirmado = marcarla anulada.
    if public.fn_rpc_activa(array['quitar_linea_recepcion','anular_recepcion']) then
      if (to_jsonb(new) - array['anulada_en','anulada_por','motivo_anulacion'])
         <> (to_jsonb(old) - array['anulada_en','anulada_por','motivo_anulacion']) then
        raise exception 'recepcion_lineas: al quitar una línea solo puede marcarse su anulación';
      end if;
      if coalesce(current_setting('app.motivo', true), '') = '' then
        raise exception 'recepcion_lineas: quitar una línea confirmada exige motivo';
      end if;
      return new;
    end if;
    if not public.fn_rpc_activa(array['corregir_recepcion_confirmada','corregir_registro']) then
      raise exception 'recepcion_lineas: línea de recepción % inmutable', est;
    end if;
    if (to_jsonb(new) - array['corregida_por','motivo_correccion'])
       <> (to_jsonb(old) - array['corregida_por','motivo_correccion']) then
      raise exception 'recepcion_lineas: solo puede marcarse la corrección';
    end if;
  end if;
  return new;
end $$;
