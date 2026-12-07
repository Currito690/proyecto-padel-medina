-- INSCRIPCIÓN INDIVIDUAL EN LOS TORNEOS («MIXING», 7/12/2026).
--
-- En un torneo con config.registrationMode = 'individual' (se elige en
-- «Configuración» del panel) cada jugador se apunta SOLO desde la página del
-- torneo, y el club forma después las parejas en el panel («🔀 Formar
-- parejas»), a mano o con la propuesta por horas en común.
--
-- POR QUÉ UNA TABLA APARTE y no tournament_registrations con el jugador 2 vacío:
--   · Todo lo que ya funciona con las parejas (cuadro, correo del cuadro,
--     teléfonos, CSV, cobro con tarjeta) da por hecho que cada fila es una
--     pareja: un suelto saldría como «Juan y null» y la tarjeta le cobraría la
--     cuota de dos. Y player2_name es NOT NULL.
--   · Las apps de las tiendas (1.1.6 y anteriores) y los paneles viejos no ven
--     esta tabla, así que no pueden liar a nadie.
-- Cuando el club forma una pareja, el panel crea una fila NORMAL en
-- tournament_registrations (ya 'confirmed', con los dos jugadores y la unión
-- de sus horas «no puede») y apunta en los dos sueltos pareja_id = esa fila.
-- Desde ahí la pareja sigue el camino de siempre. Deshacer la pareja = borrar
-- esa fila: los dos sueltos quedan libres solos (ON DELETE SET NULL).
--
-- COLUMNAS: las mismas que una inscripción de pareja, con las del jugador 2
-- siempre vacías (restricción tir_sin_jugador2). Así el aviso al club de
-- siempre (public.notify_admin_on_new_registration, que lee NEW.player2_name,
-- NEW.player2_email...) sirve tal cual también para esta tabla, sin tocar la
-- función que hay en el servidor.
--
-- QUIÉN PUEDE QUÉ (RLS):
--   · Jugadores (anon y authenticated): solo INSERT y solo como inscripción
--     recién hecha: pago pendiente o sin cuota, pago en el club o sin método
--     (NUNCA tarjeta: redsys-create cobra la cuota × 2, por pareja), sin
--     importe ni fechas de pago, pendiente de confirmar, sin pareja; en un
--     torneo que admite inscripciones (torneo_admite_inscripciones) y que es
--     individual (torneo_es_individual). Sin SELECT, igual que las parejas.
--   · Admin (is_admin()): todo.
--
-- DUPLICADOS: el mismo nombre (normalizado igual que en las parejas) no se
-- puede apuntar dos veces en la misma categoría del mismo torneo → 23505.
--
-- BORRAR LA CUENTA: eliminar_mi_cuenta() anonimiza también a los sueltos en
-- la migración siguiente (20261207100200), que va después de esta.
--
-- MÁXIMO DE HORAS «NO PUEDE»: el mismo trigger que las parejas
-- (20261207100000), con el mensaje en singular. Esta migración va DESPUÉS.
--
-- AVISO AL CLUB Y «HEMOS RECIBIDO TU INSCRIPCIÓN»: el mismo trigger AFTER INSERT
-- de las parejas. La función send-registration-admin-notify reconoce al
-- suelto porque no trae player2Name: hay que desplegar su versión nueva junto
-- con esta migración (la vieja devuelve 400 y no sale el correo, sin más).
--
-- PAREJAS QUE FORMA EL CLUB: nacen 'confirmed' en tournament_registrations.
-- Para que no salga un «Nueva inscripción» al club ni un «Hemos recibido
-- vuestra inscripción» a los jugadores por cada pareja formada, el aviso de
-- siempre salta ahora solo con las filas que NO nacen confirmadas. Los
-- jugadores siempre las crean 'pending' (lo exige su política), así que para
-- ellos no cambia nada. Solo se rehace el TRIGGER, no la función.
--
-- ANTES DE APLICARLA (solo lee): el trigger del aviso tiene que existir y
-- llamar a esta función; y la función solo puede leer de NEW columnas que
-- también tenga la tabla nueva.
--   SELECT tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t
--    WHERE tgrelid = 'public.tournament_registrations'::regclass AND NOT tgisinternal;
--   SELECT DISTINCT m[1] FROM pg_proc p,
--          regexp_matches(p.prosrc, 'new\.([a-z_0-9]+)', 'gi') AS m
--    WHERE p.proname = 'notify_admin_on_new_registration';
--
-- PARA DESHACERLO (deja la base de datos como estaba; borra los sueltos):
--   0.º Antes que nada, volver a subir la web anterior (o quitar
--       registrationMode de los torneos): la web nueva inscribe a los sueltos
--       en esta tabla y, sin ella, nadie se podría apuntar a esos torneos.
--   1.º Volver a poner eliminar_mi_cuenta() de 20261002100400 (la de
--       20261207100200 lee esta tabla y, sin ella, borrar una cuenta fallaría).
--   2.º Esto (el disparador del aviso, con el nombre que tenía antes; el que
--       salga en «comprobar» de supabase/publicar-mixing.sh):
--   DROP TRIGGER IF EXISTS trg_notify_admin_on_new_registration ON public.tournament_registrations;
--   CREATE TRIGGER trg_notify_admin_on_new_registration
--     AFTER INSERT ON public.tournament_registrations
--     FOR EACH ROW EXECUTE FUNCTION public.notify_admin_on_new_registration();
--   DROP TRIGGER IF EXISTS trg_tournaments_reinicio_borra_sueltos ON public.tournaments;
--   DROP FUNCTION IF EXISTS public.tournaments_reinicio_borra_sueltos();
--   DROP TABLE IF EXISTS public.tournament_individual_registrations;
--   DROP FUNCTION IF EXISTS public.torneo_es_individual(uuid);
--   3.º Deshacer 20261207100000.

-- ¿El torneo es de inscripción individual? (config.registrationMode)
CREATE OR REPLACE FUNCTION public.torneo_es_individual(t_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT config ->> 'registrationMode' FROM public.tournaments WHERE id = t_id) = 'individual',
    false
  )
$$;

-- La usa la política de INSERT, que corre con el rol del jugador.
GRANT EXECUTE ON FUNCTION public.torneo_es_individual(uuid) TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.tournament_individual_registrations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id       uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
  category            text NOT NULL,
  player1_name        text NOT NULL,
  player1_email       text,
  player1_phone       text,
  player1_shirt_size  text,
  -- Siempre vacías (ver COLUMNAS arriba).
  player2_name        text,
  player2_email       text,
  player2_phone       text,
  player2_shirt_size  text,
  unavailable_times   jsonb,
  payment_status      text NOT NULL DEFAULT 'not_required',
  payment_method      text,
  amount_paid         numeric(10,2),
  paid_at             timestamptz,
  confirmation_status text NOT NULL DEFAULT 'pending',
  confirmed_at        timestamptz,
  -- La pareja que le ha formado el club (fila de tournament_registrations).
  pareja_id           uuid REFERENCES public.tournament_registrations(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tir_sin_jugador2 CHECK (
    player2_name IS NULL AND player2_email IS NULL
    AND player2_phone IS NULL AND player2_shirt_size IS NULL
  ),
  CONSTRAINT tir_payment_status_chk CHECK (payment_status IN ('not_required', 'pending', 'paid', 'failed')),
  CONSTRAINT tir_confirmation_status_chk CHECK (confirmation_status IN ('pending', 'confirmed', 'rejected')),
  CONSTRAINT tir_shirt_size_chk CHECK (player1_shirt_size IS NULL OR player1_shirt_size IN ('XS','S','M','L','XL','XXL'))
);

COMMENT ON TABLE public.tournament_individual_registrations IS
  'Jugadores que se apuntan solos a un torneo de inscripción individual (mixing). El club les forma pareja en el panel (pareja_id → tournament_registrations).';

CREATE INDEX IF NOT EXISTS idx_tir_torneo
  ON public.tournament_individual_registrations (tournament_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tir_pareja
  ON public.tournament_individual_registrations (pareja_id);
-- El mismo jugador (nombre normalizado) una sola vez por categoría y torneo.
-- Sin las filas anonimizadas al borrar una cuenta (20261207100200): dos
-- «Jugador eliminado» de la misma categoría chocarían y el borrado fallaría.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tir_jugador_categoria
  ON public.tournament_individual_registrations (
    tournament_id, category, public.norm_nombre_inscripcion(player1_name)
  )
  WHERE player1_name IS DISTINCT FROM 'Jugador eliminado';

ALTER TABLE public.tournament_individual_registrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Jugadores se apuntan solos" ON public.tournament_individual_registrations;
CREATE POLICY "Jugadores se apuntan solos"
  ON public.tournament_individual_registrations
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    payment_status IN ('pending', 'not_required')
    AND (payment_method IS NULL OR payment_method = 'club')
    AND amount_paid IS NULL
    AND paid_at IS NULL
    AND confirmation_status = 'pending'
    AND confirmed_at IS NULL
    AND pareja_id IS NULL
    AND public.torneo_admite_inscripciones(tournament_id)
    AND public.torneo_es_individual(tournament_id)
  );

DROP POLICY IF EXISTS "Admins gestionan los sueltos" ON public.tournament_individual_registrations;
CREATE POLICY "Admins gestionan los sueltos"
  ON public.tournament_individual_registrations
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Permisos de tabla (las políticas de arriba limitan las filas). Explícitos:
-- en este servidor los permisos por defecto no siempre se aplican. Primero se
-- quitan los que hayan puesto los permisos por defecto (p. ej. TRUNCATE, que
-- no pasa por las políticas), y luego se da solo lo que hace falta.
REVOKE ALL ON public.tournament_individual_registrations FROM PUBLIC;
REVOKE ALL ON public.tournament_individual_registrations FROM anon, authenticated;
GRANT INSERT ON public.tournament_individual_registrations TO anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.tournament_individual_registrations TO authenticated;
GRANT ALL ON public.tournament_individual_registrations TO service_role;
-- eliminar_mi_cuenta() (20261207100200) corre como su dueño y anonimiza
-- también a los sueltos: si su dueño es postgres y no supabase_admin (el
-- dueño de esta tabla), sin esto borrar una cuenta fallaría.
GRANT ALL ON public.tournament_individual_registrations TO postgres;

-- Máximo de horas «no puede» (función de 20261207100000).
DROP TRIGGER IF EXISTS trg_inscripciones_maximo_horas ON public.tournament_individual_registrations;
CREATE TRIGGER trg_inscripciones_maximo_horas
  BEFORE INSERT ON public.tournament_individual_registrations
  FOR EACH ROW EXECUTE FUNCTION public.inscripciones_maximo_horas();

-- Aviso al club y «hemos recibido tu inscripción» (la función de siempre).
DROP TRIGGER IF EXISTS trg_notify_admin_on_new_individual_registration ON public.tournament_individual_registrations;
CREATE TRIGGER trg_notify_admin_on_new_individual_registration
  AFTER INSERT ON public.tournament_individual_registrations
  FOR EACH ROW WHEN (NEW.confirmation_status IS DISTINCT FROM 'confirmed')
  EXECUTE FUNCTION public.notify_admin_on_new_registration();

-- Las parejas que forma el club (nacen confirmadas) no avisan a nadie. Se
-- quitan TODOS los triggers de la tabla que llaman a la función del aviso,
-- se llamen como se llamen, para que no quede uno viejo al lado del nuevo
-- (saldrían dos correos). Si la función no existe, el ::regprocedure falla y
-- la migración entera se deshace sola.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT t.tgname
      FROM pg_trigger t
     WHERE t.tgrelid = 'public.tournament_registrations'::regclass
       AND NOT t.tgisinternal
       AND t.tgfoid = 'public.notify_admin_on_new_registration()'::regprocedure
  LOOP
    EXECUTE format('DROP TRIGGER %I ON public.tournament_registrations', r.tgname);
  END LOOP;
END
$$;
CREATE TRIGGER trg_notify_admin_on_new_registration
  AFTER INSERT ON public.tournament_registrations
  FOR EACH ROW WHEN (NEW.confirmation_status IS DISTINCT FROM 'confirmed')
  EXECUTE FUNCTION public.notify_admin_on_new_registration();

-- REINICIAR EL TORNEO desde un panel viejo (apps 1.1.6): ese panel borra solo
-- las parejas y deja la MISMA fila de tournaments en borrador con la config
-- vacía, que se reutiliza para el torneo siguiente; los sueltos, con su
-- nombre, correo y teléfono, se quedarían pegados a ella. El panel nuevo ya
-- los borra él; esto cubre a los demás. Solo salta con la «firma» exacta del
-- reinicio (borrador, fase de configuración, sin parejas ni cuadro y sin
-- nombre en la config). Un torneo en borrador no admite inscripciones, así
-- que ahí no hay sueltos que se puedan perder.
CREATE OR REPLACE FUNCTION public.tournaments_reinicio_borra_sueltos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.tournament_individual_registrations WHERE tournament_id = NEW.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_tournaments_reinicio_borra_sueltos ON public.tournaments;
CREATE TRIGGER trg_tournaments_reinicio_borra_sueltos
  AFTER UPDATE OF config ON public.tournaments
  FOR EACH ROW WHEN (
    NEW.status = 'draft'
    AND NEW.config ->> 'phase' = 'config'
    AND NEW.config -> 'participants' = '[]'::jsonb
    AND NEW.config -> 'rounds' = '{}'::jsonb
    AND COALESCE(NEW.config ->> 'name', '') = ''
    AND OLD.config IS DISTINCT FROM NEW.config
  )
  EXECUTE FUNCTION public.tournaments_reinicio_borra_sueltos();

-- Que la API (PostgREST) vea la tabla nueva sin reiniciar nada.
NOTIFY pgrst, 'reload schema';
