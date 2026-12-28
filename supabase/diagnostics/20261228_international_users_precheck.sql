-- Diagnóstico SOLO LECTURA previo a 20261228_international_users.sql.
-- Ejecutar en Supabase SQL Editor (producción) y revisar cada resultado.

-- 1) Columnas reales de profiles y payout_accounts
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name IN ('profiles', 'payout_accounts', 'payout_batches')
ORDER BY table_name, ordinal_position;

-- 2) Índices y constraints (unicidad de RUT, user_id en payout_accounts)
SELECT tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename IN ('profiles', 'payout_accounts');

SELECT conrelid::regclass AS table_name, conname, pg_get_constraintdef(oid) AS def
FROM pg_constraint
WHERE conrelid IN ('public.profiles'::regclass, 'public.payout_accounts'::regclass);

-- 3) Políticas RLS vigentes
SELECT tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('profiles', 'payout_accounts', 'tickets');

-- 4) Triggers existentes
SELECT event_object_schema, event_object_table, trigger_name, action_timing, event_manipulation, action_statement
FROM information_schema.triggers
WHERE event_object_table IN ('users', 'profiles', 'payout_accounts');

-- 5) Definición actual de handle_new_user()
SELECT pg_get_functiondef('public.handle_new_user()'::regprocedure);

-- 6) Datos que pueden chocar con índices (sin exponer valores)
SELECT count(*) FILTER (WHERE rut = '') AS rut_vacio,
       count(*) FILTER (WHERE rut IS NULL) AS rut_null,
       count(*) AS total
FROM public.profiles;

SELECT count(*) AS ruts_duplicados
FROM (SELECT rut FROM public.profiles WHERE rut IS NOT NULL AND rut <> '' GROUP BY rut HAVING count(*) > 1) d;

SELECT count(*) AS payout_sin_holder_rut FROM public.payout_accounts WHERE holder_rut IS NULL OR holder_rut = '';

-- 7) Usuarios con privilegios (revisar que todos sean legítimos)
SELECT id, email, user_type, role, app_role FROM public.profiles
WHERE user_type = 'admin' OR role = 'admin' OR app_role = 'admin';
