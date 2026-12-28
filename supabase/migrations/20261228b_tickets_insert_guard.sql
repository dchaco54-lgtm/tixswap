-- 20261228b_tickets_insert_guard.sql  (RECOMENDADA, independiente)
-- Requiere 20261228_international_users.sql (usa public.is_end_user_request()).
--
-- Problema: la política RLS "Authenticated can insert own tickets" permite crear
-- publicaciones directo vía PostgREST, saltándose /api/tickets/publish
-- (perfil completo, comisiones, PDF/duplicados y elegibilidad de liquidación).
-- En el repo NO hay inserts de tickets desde el navegador: todas las publicaciones
-- pasan por /api/tickets/publish con service role.
--
-- No toca UPDATE: /api/tickets/[id] (PATCH vía cookie) actualiza con el cliente
-- del usuario y seguiría funcionando.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS block_end_user_ticket_inserts ON public.tickets;
--   DROP FUNCTION IF EXISTS public.block_end_user_ticket_inserts();

BEGIN;

CREATE OR REPLACE FUNCTION public.block_end_user_ticket_inserts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_end_user_request() THEN
    RAISE EXCEPTION 'Las publicaciones se crean desde la app.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS block_end_user_ticket_inserts ON public.tickets;

CREATE TRIGGER block_end_user_ticket_inserts
  BEFORE INSERT ON public.tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.block_end_user_ticket_inserts();

COMMIT;
