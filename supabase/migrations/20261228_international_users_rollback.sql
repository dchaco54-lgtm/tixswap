-- 20261228_international_users_rollback.sql
-- Revierte 20261228_international_users.sql.
--
-- ANTES de ejecutar:
--   1. Revertir/desplegar el código previo (main sin feat/international-user-registration).
--   2. Respaldar filas internacionales (el rollback NO borra columnas con datos):
--        SELECT id, nationality, document_type, passport_number, document_issuing_country
--          FROM public.profiles WHERE document_type IS NOT NULL OR nationality IS NOT NULL;
--        SELECT * FROM public.payout_accounts WHERE account_scope = 'international';
--
-- Mitigación: las columnas nuevas se conservan (aditivas, sin impacto en el código previo).
-- Solo se eliminan triggers/constraints y se restaura handle_new_user() de 20260414.
-- Restaurar NOT NULL en payout_accounts.holder_rut solo es posible si no hay cuentas
-- internacionales; si existen, el bloque lo informa y lo omite.

BEGIN;

DROP TRIGGER IF EXISTS protect_profile_sensitive_columns ON public.profiles;
DROP FUNCTION IF EXISTS public.protect_profile_sensitive_columns();
DROP TRIGGER IF EXISTS protect_payout_accounts_writes ON public.payout_accounts;
DROP FUNCTION IF EXISTS public.protect_payout_accounts_writes();
DROP FUNCTION IF EXISTS public.is_end_user_request();

ALTER TABLE public.payout_accounts DROP CONSTRAINT IF EXISTS payout_accounts_holder_identity_chk;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payout_accounts WHERE holder_rut IS NULL) THEN
    RAISE NOTICE 'Hay payout_accounts sin holder_rut (internacionales): se mantiene holder_rut NULLABLE.';
  ELSE
    ALTER TABLE public.payout_accounts ALTER COLUMN holder_rut SET NOT NULL;
  END IF;
END$$;

-- handle_new_user() vuelve a la versión de 20260414_fix_auth_signup_trigger.sql,
-- pero SIN tomar role/user_type desde metadata y guardando rut vacío como NULL
-- (corrección de seguridad que no conviene revertir).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
  v_rut text;
  v_phone text;
  v_status text;
BEGIN
  v_full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', '');
  v_rut := NULLIF(TRIM(COALESCE(NEW.raw_user_meta_data->>'rut', '')), '');
  v_phone := COALESCE(NEW.raw_user_meta_data->>'phone', '');

  v_status := LOWER(TRIM(COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'status'), ''), 'online')));
  IF v_status NOT IN ('online', 'busy', 'away', 'invisible') THEN
    v_status := 'online';
  END IF;

  IF v_rut IS NOT NULL THEN
    PERFORM 1 FROM public.profiles WHERE rut = v_rut AND id <> NEW.id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'RUT ya está registrado en otra cuenta';
    END IF;
  END IF;

  INSERT INTO public.profiles (
    id, email, full_name, rut, phone, user_type, seller_tier, role,
    is_blocked, seller_tier_locked, status, created_at
  )
  VALUES (
    NEW.id, NEW.email, v_full_name, v_rut, v_phone, 'standard', 'basic', 'standard',
    false, false, v_status, NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), NULLIF(EXCLUDED.full_name, '')),
    rut = COALESCE(NULLIF(public.profiles.rut, ''), EXCLUDED.rut),
    phone = COALESCE(NULLIF(public.profiles.phone, ''), NULLIF(EXCLUDED.phone, '')),
    status = COALESCE(NULLIF(public.profiles.status, ''), EXCLUDED.status);

  RETURN NEW;
END;
$$;

-- Índice y CHECKs de profiles se pueden mantener sin impacto. Para eliminarlos:
-- DROP INDEX IF EXISTS public.profiles_passport_unique_by_country;
-- ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_nationality_iso2_chk,
--   DROP CONSTRAINT IF EXISTS profiles_document_type_chk,
--   DROP CONSTRAINT IF EXISTS profiles_passport_format_chk,
--   DROP CONSTRAINT IF EXISTS profiles_issuing_country_iso2_chk,
--   DROP CONSTRAINT IF EXISTS profiles_passport_requires_country_chk;

COMMIT;
