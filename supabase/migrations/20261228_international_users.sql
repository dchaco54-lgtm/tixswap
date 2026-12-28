-- 20261228_international_users.sql
-- Registro y operación de usuarios internacionales (nacionalidad + pasaporte),
-- datos bancarios internacionales y protección de columnas sensibles.
--
-- ORDEN DE DESPLIEGUE: aplicar ANTES de desplegar el código de la rama
-- feat/international-user-registration. Es aditiva: el código actual de main
-- sigue funcionando con esta migración aplicada.
--
-- PRE-REQUISITO: ejecutar primero supabase/diagnostics/20261228_international_users_precheck.sql
-- y revisar sus resultados (duplicados de RUT, rut = '', políticas vigentes).
--
-- ROLLBACK: supabase/migrations/20261228_international_users_rollback.sql
--
-- Qué hace:
--   1. profiles: nationality, document_type, passport_number, document_issuing_country
--      + CHECKs + índice único (document_issuing_country, passport_number).
--   2. payout_accounts: campos internacionales, holder_rut pasa a NULLABLE,
--      account_scope / payout_review_status para separar liquidación nacional.
--   3. handle_new_user(): perfiles con pasaporte, sin RUT ficticio, sin rut = '',
--      y SIN tomar role/user_type/seller_tier desde raw_user_meta_data.
--   4. Triggers de protección: usuarios autenticados (navegador) no pueden
--      modificar documento, nacionalidad, roles, verificación ni bloqueo de su
--      perfil, ni escribir payout_accounts directamente (solo vía API/servidor).
--
-- No modifica datos existentes (salvo defaults en columnas nuevas).

BEGIN;

-- ============================================================
-- 1) PROFILES: identidad internacional
-- ============================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS nationality text,
  ADD COLUMN IF NOT EXISTS document_type text,
  ADD COLUMN IF NOT EXISTS passport_number text,
  ADD COLUMN IF NOT EXISTS document_issuing_country text;

COMMENT ON COLUMN public.profiles.nationality IS 'Nacionalidad declarada, ISO 3166-1 alfa-2. NULL = no declarada (cuentas antiguas).';
COMMENT ON COLUMN public.profiles.document_type IS 'rut | passport. NULL = cuenta antigua (flujo RUT).';
COMMENT ON COLUMN public.profiles.passport_number IS 'Pasaporte normalizado (A-Z0-9). Dato sensible: no exponer públicamente.';
COMMENT ON COLUMN public.profiles.document_issuing_country IS 'País emisor del pasaporte, ISO 3166-1 alfa-2.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_nationality_iso2_chk') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_nationality_iso2_chk
      CHECK (nationality IS NULL OR nationality ~ '^[A-Z]{2}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_document_type_chk') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_document_type_chk
      CHECK (document_type IS NULL OR document_type IN ('rut', 'passport'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_passport_format_chk') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_passport_format_chk
      CHECK (passport_number IS NULL OR passport_number ~ '^[A-Z0-9]{5,20}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_issuing_country_iso2_chk') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_issuing_country_iso2_chk
      CHECK (document_issuing_country IS NULL OR document_issuing_country ~ '^[A-Z]{2}$');
  END IF;

  -- Pasaporte siempre con país emisor.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_passport_requires_country_chk') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_passport_requires_country_chk
      CHECK (passport_number IS NULL OR document_issuing_country IS NOT NULL);
  END IF;
END$$;

-- Unicidad por país emisor + número normalizado (resiste registros simultáneos).
CREATE UNIQUE INDEX IF NOT EXISTS profiles_passport_unique_by_country
  ON public.profiles (document_issuing_country, passport_number)
  WHERE passport_number IS NOT NULL;

-- ============================================================
-- 2) PAYOUT_ACCOUNTS: cuentas internacionales
-- ============================================================

ALTER TABLE public.payout_accounts
  ADD COLUMN IF NOT EXISTS holder_document_type text,
  ADD COLUMN IF NOT EXISTS holder_document_number text,
  ADD COLUMN IF NOT EXISTS bank_country text,
  ADD COLUMN IF NOT EXISTS swift_bic text,
  ADD COLUMN IF NOT EXISTS iban text,
  ADD COLUMN IF NOT EXISTS currency text,
  ADD COLUMN IF NOT EXISTS bank_local_code text,
  ADD COLUMN IF NOT EXISTS account_scope text NOT NULL DEFAULT 'domestic',
  ADD COLUMN IF NOT EXISTS payout_review_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid;

COMMENT ON COLUMN public.payout_accounts.account_scope IS 'domestic = transferencia nacional (RUT). international = requiere liquidación manual aprobada; nunca entra a lotes nacionales.';
COMMENT ON COLUMN public.payout_accounts.payout_review_status IS 'approved | pending_review | rejected. Cuentas internacionales nacen en pending_review.';
COMMENT ON COLUMN public.payout_accounts.bank_country IS 'País de la cuenta bancaria (ISO 3166-1 alfa-2), independiente de la nacionalidad.';

-- Titular internacional no tiene RUT: se permite NULL (las filas existentes no cambian).
ALTER TABLE public.payout_accounts
  ALTER COLUMN holder_rut DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payout_accounts_scope_chk') THEN
    ALTER TABLE public.payout_accounts
      ADD CONSTRAINT payout_accounts_scope_chk
      CHECK (account_scope IN ('domestic', 'international'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payout_accounts_review_status_chk') THEN
    ALTER TABLE public.payout_accounts
      ADD CONSTRAINT payout_accounts_review_status_chk
      CHECK (payout_review_status IN ('approved', 'pending_review', 'rejected'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payout_accounts_holder_document_type_chk') THEN
    ALTER TABLE public.payout_accounts
      ADD CONSTRAINT payout_accounts_holder_document_type_chk
      CHECK (holder_document_type IS NULL OR holder_document_type IN ('rut', 'passport'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payout_accounts_bank_country_iso2_chk') THEN
    ALTER TABLE public.payout_accounts
      ADD CONSTRAINT payout_accounts_bank_country_iso2_chk
      CHECK (bank_country IS NULL OR bank_country ~ '^[A-Z]{2}$');
  END IF;

  -- Nacional: exige RUT del titular (igual que antes).
  -- Internacional: exige documento del titular y país de la cuenta.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payout_accounts_holder_identity_chk') THEN
    ALTER TABLE public.payout_accounts
      ADD CONSTRAINT payout_accounts_holder_identity_chk
      CHECK (
        (account_scope = 'domestic' AND holder_rut IS NOT NULL AND btrim(holder_rut) <> '')
        OR (
          account_scope = 'international'
          AND holder_document_number IS NOT NULL
          AND btrim(holder_document_number) <> ''
          AND bank_country IS NOT NULL
        )
      ) NOT VALID;
  END IF;
END$$;

-- ============================================================
-- 3) handle_new_user(): perfiles nacionales e internacionales
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_meta jsonb := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
  v_full_name text;
  v_rut text;
  v_phone text;
  v_status text;
  v_document_type text;
  v_nationality text;
  v_passport text;
  v_issuing text;
BEGIN
  v_full_name := COALESCE(v_meta->>'full_name', '');
  v_phone := COALESCE(v_meta->>'phone', '');

  -- raw_user_meta_data lo controla el cliente en signUp():
  -- NUNCA se usa para role/user_type/seller_tier (antes permitía 'admin').
  v_status := LOWER(TRIM(COALESCE(NULLIF(TRIM(v_meta->>'status'), ''), 'online')));
  IF v_status NOT IN ('online', 'busy', 'away', 'invisible') THEN
    v_status := 'online';
  END IF;

  v_nationality := UPPER(TRIM(COALESCE(v_meta->>'nationality', '')));
  IF v_nationality !~ '^[A-Z]{2}$' THEN
    v_nationality := NULL;
  END IF;

  v_document_type := LOWER(TRIM(COALESCE(v_meta->>'document_type', '')));

  IF v_document_type = 'passport' THEN
    v_passport := regexp_replace(UPPER(COALESCE(v_meta->>'passport_number', '')), '[^A-Z0-9]', '', 'g');
    v_issuing := UPPER(TRIM(COALESCE(v_meta->>'document_issuing_country', v_nationality, '')));

    IF v_passport !~ '^[A-Z0-9]{5,20}$' OR v_issuing !~ '^[A-Z]{2}$' THEN
      -- Datos inválidos: el perfil queda incompleto y se completa en la app.
      v_passport := NULL;
      v_issuing := NULL;
      v_document_type := NULL;
    END IF;

    -- Un perfil con pasaporte no guarda RUT (ni ficticio ni vacío).
    v_rut := NULL;
  ELSE
    v_rut := NULLIF(TRIM(COALESCE(v_meta->>'rut', '')), '');
    v_passport := NULL;
    v_issuing := NULL;
    v_document_type := CASE WHEN v_rut IS NOT NULL THEN 'rut' ELSE NULL END;

    IF v_rut IS NOT NULL THEN
      PERFORM 1
      FROM public.profiles
      WHERE rut = v_rut
        AND id <> NEW.id
      LIMIT 1;

      IF FOUND THEN
        RAISE EXCEPTION 'RUT ya está registrado en otra cuenta';
      END IF;
    END IF;
  END IF;

  -- La unicidad del pasaporte la garantiza profiles_passport_unique_by_country:
  -- si hay duplicado, falla el INSERT y Supabase no crea el usuario.
  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    rut,
    phone,
    nationality,
    document_type,
    passport_number,
    document_issuing_country,
    user_type,
    seller_tier,
    role,
    is_blocked,
    seller_tier_locked,
    status,
    created_at
  )
  VALUES (
    NEW.id,
    NEW.email,
    v_full_name,
    v_rut,
    v_phone,
    v_nationality,
    v_document_type,
    v_passport,
    v_issuing,
    'standard',
    'basic',
    'standard',
    false,
    false,
    v_status,
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), NULLIF(EXCLUDED.full_name, '')),
    rut = COALESCE(NULLIF(public.profiles.rut, ''), EXCLUDED.rut),
    phone = COALESCE(NULLIF(public.profiles.phone, ''), NULLIF(EXCLUDED.phone, '')),
    nationality = COALESCE(public.profiles.nationality, EXCLUDED.nationality),
    document_type = COALESCE(public.profiles.document_type, EXCLUDED.document_type),
    passport_number = COALESCE(public.profiles.passport_number, EXCLUDED.passport_number),
    document_issuing_country = COALESCE(public.profiles.document_issuing_country, EXCLUDED.document_issuing_country),
    status = COALESCE(NULLIF(public.profiles.status, ''), EXCLUDED.status);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- 4) Protección de columnas sensibles (no depende de nombres de políticas RLS)
-- ============================================================

-- true si la petición viene de un usuario final (JWT anon/authenticated, vía PostgREST).
-- service_role (API del servidor), SQL Editor y migraciones => false.
CREATE OR REPLACE FUNCTION public.is_end_user_request()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    ''
  ) IN ('anon', 'authenticated');
$$;

CREATE OR REPLACE FUNCTION public.protect_profile_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin boolean;
BEGIN
  IF NOT public.is_end_user_request() THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (p.user_type = 'admin' OR p.role = 'admin' OR p.app_role = 'admin')
  ) INTO v_is_admin;

  IF v_is_admin THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Inserción propia desde el navegador: sin privilegios ni identidad.
    NEW.user_type := 'standard';
    NEW.role := 'standard';
    NEW.app_role := NULL;
    NEW.seller_tier := 'basic';
    NEW.seller_tier_locked := false;
    NEW.is_blocked := false;
    NEW.verified_at := NULL;
    NEW.rut := NULL;
    NEW.nationality := NULL;
    NEW.document_type := NULL;
    NEW.passport_number := NULL;
    NEW.document_issuing_country := NULL;
    IF (to_jsonb(NEW)->>'validado') = 'true' THEN
      RAISE EXCEPTION 'No puedes modificar datos protegidos de tu cuenta.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.rut IS DISTINCT FROM OLD.rut
     OR NEW.nationality IS DISTINCT FROM OLD.nationality
     OR NEW.document_type IS DISTINCT FROM OLD.document_type
     OR NEW.passport_number IS DISTINCT FROM OLD.passport_number
     OR NEW.document_issuing_country IS DISTINCT FROM OLD.document_issuing_country
     OR NEW.user_type IS DISTINCT FROM OLD.user_type
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.app_role IS DISTINCT FROM OLD.app_role
     OR NEW.seller_tier IS DISTINCT FROM OLD.seller_tier
     OR NEW.seller_tier_locked IS DISTINCT FROM OLD.seller_tier_locked
     OR NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     -- Columnas opcionales: comparación vía jsonb (no falla si no existen).
     OR (to_jsonb(NEW)->'validado') IS DISTINCT FROM (to_jsonb(OLD)->'validado')
     OR (to_jsonb(NEW)->'trust_score') IS DISTINCT FROM (to_jsonb(OLD)->'trust_score')
  THEN
    RAISE EXCEPTION 'No puedes modificar datos protegidos de tu cuenta. Solicita el cambio a soporte.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_sensitive_columns ON public.profiles;

CREATE TRIGGER protect_profile_sensitive_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_sensitive_columns();

-- payout_accounts: solo se escribe desde /api/wallet/save (service role),
-- que toma titular y documento del perfil. Lectura propia por RLS se mantiene.
CREATE OR REPLACE FUNCTION public.protect_payout_accounts_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_end_user_request() THEN
    RAISE EXCEPTION 'Los datos bancarios solo se pueden modificar desde Wallet.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_payout_accounts_writes ON public.payout_accounts;

CREATE TRIGGER protect_payout_accounts_writes
  BEFORE INSERT OR UPDATE ON public.payout_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_payout_accounts_writes();

COMMIT;

-- Verificación post-migración (solo lectura):
-- SELECT column_name, is_nullable FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name IN ('profiles', 'payout_accounts')
--    AND column_name IN ('nationality','document_type','passport_number','document_issuing_country',
--                        'holder_rut','account_scope','payout_review_status','bank_country');
-- SELECT indexname FROM pg_indexes WHERE indexname = 'profiles_passport_unique_by_country';
-- SELECT tgname FROM pg_trigger WHERE tgname IN ('on_auth_user_created','protect_profile_sensitive_columns','protect_payout_accounts_writes');
