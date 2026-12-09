-- ============================================================
-- 023 — api_keys e identidades_telegram: solo las escribe la plataforma
-- (auditoría técnica del 7-sep, hallazgo 10)
--
-- grants.sql (001, 5/5) concedía `insert, update` sobre `api_keys` e
-- `identidades_telegram` a `authenticated` como «catálogo clase D». La única
-- política RLS es `tenant_id = current_tenant_id()`, así que cualquier sesión
-- válida del obrador podía, desde la web o con un curl a PostgREST:
--
--   · insertar una fila en `api_keys` con el `key_hash` que eligiera y tener
--     una api_key de bot operativa, acuñada sin pasar por nadie;
--   · poner `revocada_en` en la clave real del bot → Elena sin captura;
--   · reasignar un `telegram_user_id` a otro perfil → el AUTOR que `fn_audit`
--     estampa en cada apunte pasa a ser otra persona.
--
-- Lo tercero es lo grave. El audit existe para saber quién registró qué, y
-- ese «quién» se resuelve por `identidades_telegram` en todo lo que entra por
-- el bot — que es la mayoría de los registros. Una tabla que decide la autoría
-- del compliance no puede ser editable por cualquiera del tenant.
--
-- Revocar es gratis: nada legítimo escribe estas tablas con JWT. La web no las
-- toca (0 referencias fuera de `database.types.ts`), ninguna RPC las escribe,
-- y el alta de claves e identidades se hace a mano como owner (accesos.md).
-- Las Edge Functions solo las LEEN vía `srv_resolver_api_key`, que es
-- `service_role` y no depende de este grant.
--
-- `perfiles` se queda como está a propósito: `rol` no gatea nada hoy (ni en
-- migraciones ni en la web), así que editarlo no escala privilegios. Si algún
-- día `rol` autoriza algo, hay que volver aquí.
-- ============================================================

revoke insert, update on public.api_keys, public.identidades_telegram from authenticated;

comment on table public.api_keys is
  'Claves de los clientes de sistema (bot, sync): solo hash, nunca la clave en claro. '
  'Desde la 023 NO es escribible por `authenticated`: se emiten y revocan como owner, '
  'con la fila de audit correspondiente. Las Edge Functions la leen vía srv_resolver_api_key.';

comment on table public.identidades_telegram is
  'telegram_user_id → perfil. Decide el AUTOR de todo lo que entra por el bot. '
  'Desde la 023 NO es escribible por `authenticated`: se da de alta como owner.';
