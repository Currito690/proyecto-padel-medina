-- MÁXIMO DE HORAS «NO PUEDE» EN LAS INSCRIPCIONES A TORNEOS (7/12/2026).
--
-- El admin puede poner en cada torneo (config.maxUnavailableHours, en
-- «Configuración» del panel) el máximo de horas que una inscripción puede
-- marcar en la rejilla como «no podemos jugar». Con más no se puede inscribir;
-- con exactamente el máximo, sí. La página de inscripción ya lo avisa y no deja
-- enviar, pero el INSERT va directo con la clave pública: sin esta regla
-- cualquiera se lo saltaría, y las apps de las tiendas (1.1.6 y anteriores)
-- llevan dentro la página vieja, que no lo mira.
--
-- QUÉ SE CUENTA: los slots DISTINTOS ("dd/mm HH:00") de unavailable_times, lo
-- mismo que contarHorasNoPuede en src/utils/limiteHoras.js. «A cualquier hora»
-- ([] o NULL) cuenta 0. Un JSON raro (que no sea una lista, reglas sin
-- "slots") cuenta lo que se entienda y no rompe nada.
--
-- EL MÁXIMO: config ->> 'maxUnavailableHours' como entero de 1 a 4 cifras (lo
-- mismo que maxHorasNoPuede en limiteHoras.js). Si falta, está vacío, vale 0 o
-- no es un entero, no hay límite: los torneos de antes siguen igual.
--
-- A QUIÉN: solo a los jugadores. Exentos, igual que en
-- trg_zz_bookings_rechaza_solapes: las sesiones SQL sin ningún JWT (psql,
-- cron), el service_role y los admin (is_admin()), que corrigen horas y hacen
-- excepciones a propósito.
--
-- CUÁNDO: solo en INSERT. Los jugadores no pueden cambiar una inscripción ya
-- hecha (no tienen política de UPDATE); las cambia el admin desde el panel.
--
-- ORDEN CON LA POLÍTICA «Anyone can register»: en Postgres los triggers BEFORE
-- saltan ANTES que el WITH CHECK de las políticas. Si el torneo ya no admite
-- inscripciones (cerrado, plazo vencido, cuadro publicado), este trigger no
-- dice nada y deja que la política dé su 42501 de siempre: la página enseña
-- «inscripciones cerradas» y no «demasiadas horas».
--
-- ERROR: SQLSTATE 'PM422', HINT 'DEMASIADAS_HORAS' y un mensaje en español
-- listo para enseñar. PostgREST lo devuelve con HTTP 400 y code 'PM422'; la
-- página nueva lo reconoce (TournamentRegistration.jsx). Las apps viejas
-- enseñan «Hubo un error al registrarte. Vuelve a intentarlo.».
--
-- FORMA DE unavailable_times: con un máximo puesto, la cuenta solo vale si la
-- lista tiene la forma que manda la página (la web y las apps 1.1.6, igual):
-- [{ id, day, label, slots: ["dd/mm HH:00", …] }, …], o [] o NULL. Si no
-- (p. ej. "slots" como texto suelto, que el programador sí leería como hora
-- bloqueada, o un "id" que es un objeto, que tumbaría el panel), se rechaza
-- con SQLSTATE '22023' y HINT 'DISPONIBILIDAD_NO_VALIDA':
-- sin eso, una petición hecha a mano se saltaría el máximo. A los jugadores
-- sueltos del «mixing» (20261207100100) se les pide siempre, haya máximo o no,
-- porque el panel pinta sus reglas tal cual. Sin máximo, las parejas siguen
-- exactamente como antes.
--
-- DESPLIEGUE: esta migración ANTES que la web nueva. Mientras ningún torneo
-- tenga config.maxUnavailableHours no cambia nada.
--
-- ANTES DE APLICARLA (solo lee): torneos que ya tienen la clave puesta.
--   SELECT id, name, config ->> 'maxUnavailableHours' AS maximo
--     FROM public.tournaments WHERE config ? 'maxUnavailableHours';
--
-- PARA DESHACERLO (deja la base de datos como estaba), con la web anterior
-- ya subida y DESPUÉS de deshacer 20261207100200 y 20261207100100 (el
-- disparador de los sueltos usa esta función y no deja borrarla mientras exista):
--   DROP TRIGGER IF EXISTS trg_inscripciones_maximo_horas ON public.tournament_registrations;
--   DROP FUNCTION IF EXISTS public.inscripciones_maximo_horas();
--   DROP FUNCTION IF EXISTS public.horas_no_puede(jsonb);
--   DROP FUNCTION IF EXISTS public.no_puede_valido(jsonb);

-- Horas «no puede» de unavailable_times: slots distintos.
CREATE OR REPLACE FUNCTION public.horas_no_puede(p_reglas jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT count(DISTINCT s.slot)::int
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_reglas) = 'array' THEN p_reglas ELSE '[]'::jsonb END
         ) AS r(regla)
   CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(r.regla -> 'slots') = 'array' THEN r.regla -> 'slots' ELSE '[]'::jsonb END
         ) AS s(slot)
$$;

-- Solo la usa el trigger (que corre como su dueño): fuera de la API.
REVOKE ALL ON FUNCTION public.horas_no_puede(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.horas_no_puede(jsonb) FROM anon, authenticated;

-- ¿unavailable_times tiene la forma que manda la página? NULL, o una lista de
-- reglas (objetos) con "slots" como lista de textos; "day" y "label", si
-- vienen, de texto, e "id", si viene, de texto o número (el panel los enseña
-- tal cual, o los usa de clave de React, y un objeto ahí lo rompería).
-- Los CASE evitan que jsonb_array_elements reciba algo que no sea una lista,
-- evalúe Postgres las condiciones en el orden que evalúe.
CREATE OR REPLACE FUNCTION public.no_puede_valido(p_reglas jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_reglas IS NULL THEN true
    WHEN jsonb_typeof(p_reglas) <> 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(p_reglas) = 'array' THEN p_reglas ELSE '[]'::jsonb END
             ) AS r(regla)
       WHERE jsonb_typeof(r.regla) IS DISTINCT FROM 'object'
          OR COALESCE(jsonb_typeof(r.regla -> 'id'), 'null') NOT IN ('string', 'number', 'null')
          OR COALESCE(jsonb_typeof(r.regla -> 'day'), 'null') NOT IN ('string', 'null')
          OR COALESCE(jsonb_typeof(r.regla -> 'label'), 'null') NOT IN ('string', 'null')
          OR jsonb_typeof(r.regla -> 'slots') IS DISTINCT FROM 'array'
          OR EXISTS (
               SELECT 1
                 FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(r.regla -> 'slots') = 'array' THEN r.regla -> 'slots' ELSE '[]'::jsonb END
                      ) AS s(slot)
                WHERE jsonb_typeof(s.slot) IS DISTINCT FROM 'string'
             )
    )
  END
$$;

REVOKE ALL ON FUNCTION public.no_puede_valido(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.no_puede_valido(jsonb) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.inscripciones_maximo_horas()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_max_txt text;
  v_modo    text;
  v_max     int;
  v_horas   int;
  -- Jugador suelto del «mixing» (tabla de 20261207100100).
  v_suelto  boolean := TG_TABLE_NAME = 'tournament_individual_registrations';
BEGIN
  -- Exentos: sesión SQL sin ningún JWT (psql, cron)...
  IF nullif(current_setting('request.jwt.claims', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.role', true), '') IS NULL THEN
    RETURN NEW;
  END IF;
  -- ...el service_role...
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  -- ...y los admin, que hacen excepciones a propósito.
  IF public.is_admin() THEN
    RETURN NEW;
  END IF;

  -- Torneo que ya no admite inscripciones: que lo diga la política (42501).
  IF NOT public.torneo_admite_inscripciones(NEW.tournament_id) THEN
    RETURN NEW;
  END IF;

  SELECT btrim(t.config ->> 'maxUnavailableHours'), t.config ->> 'registrationMode'
    INTO v_max_txt, v_modo
    FROM public.tournaments t
   WHERE t.id = NEW.tournament_id;

  IF v_suelto THEN
    -- Suelto en un torneo que no es individual: que lo diga la política (42501),
    -- no «demasiadas horas».
    IF v_modo IS DISTINCT FROM 'individual' THEN
      RETURN NEW;
    END IF;
    -- La hora de inscripción la pone la base de datos: con ella se decide quién
    -- es el jugador 1 de la pareja y quién se queda sin pareja si son impares.
    NEW.created_at := now();
  END IF;

  -- [0-9] y no \d: \d puede aceptar cifras de otros alfabetos y el ::int fallaría.
  -- El ::int va en su propio IF: en SQL un AND no asegura qué lado se mira antes.
  IF v_max_txt ~ '^[0-9]{1,4}$' THEN
    v_max := v_max_txt::int;
    IF v_max < 1 THEN
      v_max := NULL;   -- 0 = sin límite
    END IF;
  END IF;

  -- Forma de la disponibilidad (ver FORMA DE unavailable_times arriba).
  IF (v_suelto OR v_max IS NOT NULL) AND NOT public.no_puede_valido(NEW.unavailable_times) THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'La disponibilidad enviada no es válida. Vuelve a cargar la página e inténtalo de nuevo.',
      HINT    = 'DISPONIBILIDAD_NO_VALIDA';
  END IF;

  IF v_max IS NULL THEN
    RETURN NEW;
  END IF;

  v_horas := public.horas_no_puede(NEW.unavailable_times);
  IF v_horas <= v_max THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'PM422',
    -- Los jugadores sueltos del «mixing» (20261207100100) en singular.
    MESSAGE = CASE WHEN TG_TABLE_NAME = 'tournament_individual_registrations'
                THEN format('Has marcado %s horas en las que no puedes jugar y en este torneo el máximo es %s. Con más horas no te puedes inscribir.', v_horas, v_max)
                ELSE format('Habéis marcado %s horas en las que no podéis jugar y en este torneo el máximo es %s. Con más horas no os podéis inscribir.', v_horas, v_max)
              END,
    DETAIL  = format('Horas «no puede» marcadas: %s. Máximo del torneo: %s.', v_horas, v_max),
    HINT    = 'DEMASIADAS_HORAS';
END;
$function$;

DROP TRIGGER IF EXISTS trg_inscripciones_maximo_horas ON public.tournament_registrations;
CREATE TRIGGER trg_inscripciones_maximo_horas
  BEFORE INSERT ON public.tournament_registrations
  FOR EACH ROW EXECUTE FUNCTION public.inscripciones_maximo_horas();
