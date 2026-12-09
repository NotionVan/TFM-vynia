-- ============================================================
-- 027 — El rol de backup también necesita leer las SECUENCIAS
--
-- Hueco de la 026: concedía `select on all tables`, pero una secuencia no
-- es una tabla. `pg_dump` lee el valor de cada secuencia para que la
-- restauración continúe la numeración donde iba:
--
--   pg_dump: error: permission denied for sequence audit_log_id_seq
--   detail:  SELECT last_value, is_called FROM public.audit_log_id_seq
--
-- y aborta el volcado entero. Lo destapó el cuarto volcado real; leyendo
-- la 026 no se veía.
--
-- Solo SELECT: basta para leer `last_value` y NO permite avanzar la
-- secuencia (eso exigiría USAGE o UPDATE). El rol sigue sin poder escribir
-- absolutamente nada.
--
-- Medido antes de escribir esto: en `public` hay 1 secuencia y 0 vistas,
-- así que con esto queda cubierto todo lo que pg_dump necesita tocar.
-- ============================================================

grant select on all sequences in schema public to backup_lector;

-- Y las que cree cualquier migración futura, para que el volcado no se
-- rompa una noche cualquiera sin que nadie haya tocado los backups.
alter default privileges in schema public grant select on sequences to backup_lector;
