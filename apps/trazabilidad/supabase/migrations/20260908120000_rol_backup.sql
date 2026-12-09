-- ============================================================
-- 026 — Rol de solo lectura para los volcados diarios
--
-- El plan Free no hace copias de seguridad. Un sistema que debe conservar
-- registros 4–5 años (restricción #2) llevaba desde julio sin una sola.
-- Los volcados los ejecutan dos runners independientes (el NAS de Javi y
-- un cron de GitHub Actions), y ninguno de los dos debe llevar encima una
-- credencial capaz de escribir en producción.
--
-- `backup_lector`:
--   · LOGIN, sin contraseña aquí — la fija Javi (ver docs/backups.md). Sin
--     contraseña el rol no puede conectarse, así que la migración es inerte
--     hasta que alguien decida activarlo.
--   · BYPASSRLS. No es un lujo: pg_dump copia con COPY, que para un rol
--     normal SÍ está sujeto a RLS. Sin BYPASSRLS el volcado saldría vacío
--     o a medias **sin error** — un backup silenciosamente inútil, que es
--     peor que no tener backup.
--   · SELECT y nada más. Ni INSERT, ni UPDATE, ni DELETE, ni EXECUTE de las
--     RPCs. Si el NAS se compromete, el atacante lee; no borra registros de
--     compliance ni fabrica ninguno.
-- ============================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_lector') then
    create role backup_lector with login bypassrls
      nosuperuser nocreatedb nocreaterole noreplication;
  end if;
end $$;

comment on role backup_lector is
  'Solo lectura para los volcados diarios (026). BYPASSRLS para que pg_dump no salga vacío; sin permisos de escritura. Contraseña fuera del repo.';

-- Lectura de los dos esquemas que hay que restaurar: los datos propios y
-- los metadatos de Storage (los bytes de las fotos se copian aparte, por la
-- API de Storage — no viven en Postgres).
grant usage on schema public, storage to backup_lector;
grant select on all tables in schema public, storage to backup_lector;

-- Y de las tablas que se creen a partir de ahora, para que una migración
-- futura no deje un hueco silencioso en el backup.
alter default privileges in schema public grant select on tables to backup_lector;
alter default privileges in schema storage grant select on tables to backup_lector;

-- Cinturón: revocar explícitamente toda escritura, por si alguna concesión
-- amplia (a public, por ejemplo) le diera más de lo previsto.
revoke insert, update, delete, truncate on all tables in schema public  from backup_lector;
revoke insert, update, delete, truncate on all tables in schema storage from backup_lector;
revoke execute on all functions in schema public from backup_lector;
