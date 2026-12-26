-- AMERICANO (7/12/2026): los jugadores NO pueden apuntar una PAREJA.
--
-- En el americano cada jugador se apunta solo (tournament_individual_registrations)
-- y las parejas cambian cada ronda, así que una fila en tournament_registrations
-- no entra en ninguna ronda. La página nueva ya no las manda, pero la app de las
-- tiendas 1.1.6 no conoce la inscripción individual: pide pareja, la guarda
-- aquí (si hay cuota, con la tarjeta marcada y la cuota de los dos) y les dice
-- «pendiente de confirmación». El panel del americano no la ve y esos dos
-- jugadores llegarían el día del americano sin estar en ninguna ronda.
--
-- Con esta regla la base de datos la rechaza (42501): la app 1.1.6 enseña
-- «Las inscripciones de este torneo están cerradas.» y no llega a cobrar,
-- porque el cobro va después de guardar la inscripción (no se toca nada de
-- los cobros).
--
-- No cambia nada más: el MIXING (inscripción individual sin americano) sigue
-- admitiendo parejas ya hechas, los torneos por parejas siguen igual y el
-- admin tiene su propia política («Admins manage registrations»).
--
-- Es la política de 20260824100100 con UNA condición más (la última).
--
-- DESHACER (no hace falta tocar la web):
--   DROP POLICY IF EXISTS "Anyone can register" ON public.tournament_registrations;
--   CREATE POLICY "Anyone can register"
--     ON public.tournament_registrations
--     FOR INSERT
--     TO anon, authenticated
--     WITH CHECK (
--       payment_status IN ('pending', 'not_required')
--       AND (payment_method IS NULL OR payment_method IN ('card', 'club'))
--       AND amount_paid IS NULL
--       AND paid_at IS NULL
--       AND confirmation_status = 'pending'
--       AND confirmed_at IS NULL
--       AND public.torneo_admite_inscripciones(tournament_id)
--     );
--   DROP FUNCTION IF EXISTS public.torneo_es_americano(uuid);

-- ¿El torneo es un americano? Lo mismo que esAmericano() en src/utils/mixing.js:
-- inscripción individual y formato americano.
CREATE OR REPLACE FUNCTION public.torneo_es_americano(t_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT config ->> 'registrationMode' = 'individual'
            AND config ->> 'mixingFormat' = 'americano'
       FROM public.tournaments WHERE id = t_id),
    false
  )
$$;

-- La usa la política de INSERT, que corre con el rol del jugador.
GRANT EXECUTE ON FUNCTION public.torneo_es_americano(uuid) TO anon, authenticated;

DROP POLICY IF EXISTS "Anyone can register" ON public.tournament_registrations;
CREATE POLICY "Anyone can register"
  ON public.tournament_registrations
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    payment_status IN ('pending', 'not_required')
    AND (payment_method IS NULL OR payment_method IN ('card', 'club'))
    AND amount_paid IS NULL
    AND paid_at IS NULL
    AND confirmation_status = 'pending'
    AND confirmed_at IS NULL
    AND public.torneo_admite_inscripciones(tournament_id)
    AND NOT public.torneo_es_americano(tournament_id)
  );
