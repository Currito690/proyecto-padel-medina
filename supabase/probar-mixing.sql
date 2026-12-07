-- PRUEBA EN PRODUCCIÓN SIN DEJAR NADA (7/12/2026): inscripción individual
-- («mixing») y máximo de horas «no puede».
--
-- Lo lanza `bash supabase/publicar-mixing.sh probar`: este fichero, con las
-- tres migraciones metidas donde pone @@MIGRACIONES@@, va ENTERO dentro de
-- BEGIN … ROLLBACK. Al terminar la base de datos queda exactamente igual.
--
-- No sale ningún correo: la función del aviso al club se cambia, SOLO dentro
-- de esta transacción, por una que cuenta los avisos y escribe «AVISO …» en
-- pantalla. El ROLLBACK deja la de producción tal cual.
--
-- Qué mirar en la salida: ninguna línea «FALLO».

\set ON_ERROR_STOP 1
BEGIN;

CREATE OR REPLACE FUNCTION public.notify_admin_on_new_registration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $f$
BEGIN
  PERFORM set_config('prueba.avisos', (coalesce(nullif(current_setting('prueba.avisos', true), ''), '0')::int + 1)::text, true);
  RAISE NOTICE 'AVISO (%): % / %', TG_TABLE_NAME, NEW.player1_name, coalesce(NEW.player2_name, '-');
  RETURN NEW;
END
$f$;

-- @@MIGRACIONES@@

\echo '== Pruebas (todo se deshace al final)'

INSERT INTO public.tournaments (id, name, status, config) VALUES
  ('7e570000-0000-4000-8000-00000000a001', 'PRUEBA mixing individual (se deshace)', 'open',
   '{"registrationMode":"individual","maxUnavailableHours":3,"registrationDeadline":"2099-12-31","categories":"Masculino C","registrationFeeEnabled":true,"registrationFeeAmount":10}'),
  ('7e570000-0000-4000-8000-00000000a002', 'PRUEBA mixing por parejas (se deshace)', 'open',
   '{"registrationDeadline":"2099-12-31","categories":"Masculino C"}'),
  ('7e570000-0000-4000-8000-00000000a003', 'PRUEBA mixing cerrado (se deshace)', 'open',
   '{"registrationMode":"individual","registrationClosed":true,"maxUnavailableHours":3,"categories":"Masculino C"}'),
  ('7e570000-0000-4000-8000-00000000a004', 'PRUEBA mixing por parejas con máximo (se deshace)', 'open',
   '{"maxUnavailableHours":3,"registrationDeadline":"2099-12-31","categories":"Masculino C"}'),
  ('7e570000-0000-4000-8000-00000000a005', 'PRUEBA mixing individual sin máximo (se deshace)', 'open',
   '{"registrationMode":"individual","registrationDeadline":"2099-12-31","categories":"Masculino C"}');

SELECT set_config('prueba.avisos', '0', true) AS avisos_al_empezar;

-- ── Como un jugador cualquiera: rol anon, con el JWT de la clave pública ──
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true) IS NOT NULL AS como_jugador_anonimo;

-- 1-12: lo de siempre del suelto.

DO $$ BEGIN
  -- Exactamente la forma que manda la página (y las apps 1.1.6).
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Uno', 'uno@ejemplo.test', '600000001',
          '[{"id":"11/12-1765100000000","day":"11/12","label":"11/12: 10:00-12:00","slots":["11/12 10:00","11/12 11:00"]}]', 'pending', 'club');
  RAISE NOTICE 'OK     1. Suelto normal (forma de la página, 2 horas, pago en el club): entra';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO  1. Suelto normal: % %', SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Dos', 'dos@ejemplo.test', '600000002',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00"]},{"day":"11/12","slots":["11/12 11:00","11/12 12:00"]}]', 'pending', 'club');
  RAISE NOTICE 'OK     2. Suelto con justo el máximo (3 horas distintas, una repetida): entra';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO  2. Suelto con justo el máximo: % %', SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Tres', 'tres@ejemplo.test', '600000003',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00"]}]', 'pending', 'club');
  RAISE NOTICE 'FALLO  3. Suelto con 4 horas (máximo 3): ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  3. Suelto con 4 horas (máximo 3) -> PM422: % | %', CASE WHEN SQLSTATE = 'PM422' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', '  prueba   UNO ', 'otro@ejemplo.test', '600000004', '[]', 'pending', 'club');
  RAISE NOTICE 'FALLO  4. Mismo nombre (con otras mayúsculas y espacios): ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  4. Mismo nombre otra vez -> 23505: %', CASE WHEN SQLSTATE = '23505' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Tarjeta', 't@ejemplo.test', '600000005', '[]', 'pending', 'card');
  RAISE NOTICE 'FALLO  5. Suelto con pago con tarjeta: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  5. Suelto con pago con tarjeta -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method, confirmation_status)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Confirmado', 'c@ejemplo.test', '600000006', '[]', 'pending', 'club', 'confirmed');
  RAISE NOTICE 'FALLO  6. Suelto que se confirma solo: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  6. Suelto que se confirma solo -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method, pareja_id)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Con Pareja', 'p@ejemplo.test', '600000007', '[]', 'pending', 'club', gen_random_uuid());
  RAISE NOTICE 'FALLO  7. Suelto que se pone pareja: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  7. Suelto que se pone pareja -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method, amount_paid)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Pagado', 'pp@ejemplo.test', '600000008', '[]', 'pending', 'club', 10);
  RAISE NOTICE 'FALLO  8. Suelto con importe pagado: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  8. Suelto con importe pagado -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a002', 'Masculino C', 'Prueba Torneo Parejas', 'tp@ejemplo.test', '600000009', '[]', 'not_required', NULL);
  RAISE NOTICE 'FALLO  9. Suelto en un torneo por parejas: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '%  9. Suelto en un torneo por parejas -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a004', 'Masculino C', 'Prueba Parejas Con Maximo', 'tpm@ejemplo.test', '600000022',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00","11/12 14:00"]}]', 'not_required', NULL);
  RAISE NOTICE 'FALLO 10. Suelto con 5 horas en un torneo por parejas con máximo 3: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 10. Suelto con 5 horas en un torneo por parejas con máximo -> 42501 (y no PM422): %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a003', 'Masculino C', 'Prueba Cerrado', 'pc@ejemplo.test', '600000010',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00","11/12 14:00"]}]', 'not_required', NULL);
  RAISE NOTICE 'FALLO 11. Suelto en un torneo cerrado: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 11. Suelto en un torneo cerrado -> 42501 (y no PM422): %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba J1', 'j1@ejemplo.test', '600000011', 'Prueba J2', '[]', 'pending', 'club');
  RAISE NOTICE 'FALLO 12. Suelto con jugador 2: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 12. Suelto con jugador 2 -> 23514: %', CASE WHEN SQLSTATE = '23514' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

-- 13-19: disponibilidad con una forma que no es la de la página -> 22023.
-- (Con "slots" como texto el panel leería una hora bloqueada que la cuenta
-- del máximo no ve: así se saltaría el máximo. Con un "id" objeto, el panel
-- se rompería al enseñar al jugador.)

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      (13, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 13', '[{"day":"11/12","slots":"11/12 10:00"}]',            '"slots" como texto'),
      (14, '7e570000-0000-4000-8000-00000000a005'::uuid, 'Prueba Forma 14', '[{"day":"11/12","slots":"11/12 10:00"}]',            '"slots" como texto, torneo individual SIN máximo'),
      (15, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 15', '{}',                                                   'la lista es un objeto'),
      (16, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 16', '[null]',                                               'una regla vacía (null)'),
      (17, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 17', '[{"day":"11/12","slots":[1015]}]',                     'una hora que no es texto'),
      (18, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 18', '[{"day":{"d":"11/12"},"slots":["11/12 10:00"]}]',     '"day" como objeto'),
      (19, '7e570000-0000-4000-8000-00000000a001'::uuid, 'Prueba Forma 19', '[{"id":{"toString":0},"day":"11/12","slots":[]}]', '"id" como objeto')
    ) AS v(n, torneo, nombre, horas, que)
  LOOP
    BEGIN
      INSERT INTO public.tournament_individual_registrations
        (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
      VALUES (c.torneo, 'Masculino C', c.nombre, 'forma' || c.n || '@ejemplo.test', '6000001' || c.n, c.horas::jsonb, 'not_required', NULL);
      RAISE NOTICE 'FALLO %. Suelto con %: ha entrado', c.n, c.que;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE '% %. Suelto con % -> 22023: % | %', CASE WHEN SQLSTATE = '22023' THEN 'OK   ' ELSE 'FALLO' END, c.n, c.que, SQLSTATE, SQLERRM;
    END;
  END LOOP;
END $$;

DO $$ BEGIN
  -- Se comprueba en la 38 que la base de datos ha puesto la fecha de ahora.
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method, created_at)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Antigua', 'antigua@ejemplo.test', '600000023', '[]', 'pending', 'club',
          '2000-01-01 00:00:00+00');
  RAISE NOTICE 'OK    20. Suelto que manda su propia fecha de inscripción (año 2000): entra (la fecha, en la 38)';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 20. Suelto con fecha propia: % %', SQLSTATE, SQLERRM;
END $$;

-- 21-25: parejas (como las mandan la página de parejas y las apps viejas).

DO $$ BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Pareja A', 'pa@ejemplo.test', '600000012', 'Prueba Pareja B', 'pb@ejemplo.test', '600000013',
          '[{"id":"11/12-1765100000001","day":"11/12","label":"11/12: 10:00-11:00","slots":["11/12 10:00"]}]', 'pending', 'club');
  RAISE NOTICE 'OK    21. Pareja (app vieja) en un torneo individual, 1 hora: entra como siempre';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 21. Pareja en un torneo individual: % %', SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Pareja C', 'pcc@ejemplo.test', '600000014', 'Prueba Pareja D', 'pd@ejemplo.test', '600000015',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00"]}]', 'pending', 'club');
  RAISE NOTICE 'FALLO 22. Pareja con 4 horas (máximo 3): ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 22. Pareja con 4 horas (máximo 3) -> PM422: % | %', CASE WHEN SQLSTATE = 'PM422' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Pareja G', 'pg@ejemplo.test', '600000024', 'Prueba Pareja H', 'ph@ejemplo.test', '600000025',
          '[{"day":"11/12","slots":"11/12 10:00"}]', 'pending', 'club');
  RAISE NOTICE 'FALLO 23. Pareja con "slots" como texto en un torneo con máximo: ha entrado';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 23. Pareja con "slots" como texto en un torneo con máximo -> 22023: %', CASE WHEN SQLSTATE = '22023' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a002', 'Masculino C', 'Prueba Pareja E', 'pe@ejemplo.test', '600000016', 'Prueba Pareja F', 'pf@ejemplo.test', '600000017',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00","11/12 14:00","11/12 15:00"]}]', 'not_required', NULL);
  RAISE NOTICE 'OK    24. Pareja con 6 horas en un torneo sin máximo: entra como siempre';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 24. Pareja en un torneo sin máximo: % %', SQLSTATE, SQLERRM;
END $$;

DO $$ BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a002', 'Masculino C', 'Prueba Pareja I', 'pi@ejemplo.test', '600000026', 'Prueba Pareja J', 'pj@ejemplo.test', '600000027',
          '[{"day":"11/12","slots":"11/12 10:00"}]', 'not_required', NULL);
  RAISE NOTICE 'OK    25. Pareja con "slots" como texto en un torneo SIN máximo: entra como siempre (sin máximo no cambia nada)';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 25. Pareja sin máximo con otra forma: % %', SQLSTATE, SQLERRM;
END $$;

-- 26-28: el jugador anónimo no lee, cambia ni borra a los sueltos.

DO $$ BEGIN
  PERFORM 1 FROM public.tournament_individual_registrations LIMIT 1;
  RAISE NOTICE 'FALLO 26. Un jugador anónimo puede LEER los sueltos';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 26. Un jugador anónimo no puede leer los sueltos -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  UPDATE public.tournament_individual_registrations SET payment_status = 'paid';
  RAISE NOTICE 'FALLO 27. Un jugador anónimo puede CAMBIAR los sueltos';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 27. Un jugador anónimo no puede cambiar los sueltos -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

DO $$ BEGIN
  DELETE FROM public.tournament_individual_registrations;
  RAISE NOTICE 'FALLO 28. Un jugador anónimo puede BORRAR los sueltos';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE '% 28. Un jugador anónimo no puede borrar los sueltos -> 42501: %', CASE WHEN SQLSTATE = '42501' THEN 'OK   ' ELSE 'FALLO' END, SQLSTATE;
END $$;

-- Avisos: 1, 2, 20, 21, 24 y 25 (las inscripciones que han entrado).
SELECT CASE WHEN current_setting('prueba.avisos', true) = '6' THEN 'OK   ' ELSE 'FALLO' END AS "29. Avisos al club (tienen que ser 6)",
       current_setting('prueba.avisos', true) AS avisos;

-- ── Un jugador con sesión iniciada que no es admin ─────────────────────────
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"7e570000-0000-4000-8000-0000000000ff"}', true) IS NOT NULL AS como_jugador_con_sesion;

DO $$
DECLARE n int;
BEGIN
  INSERT INTO public.tournament_individual_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Con Sesion', 'cs@ejemplo.test', '600000018', '[]', 'pending', 'club');
  SELECT count(*) INTO n FROM public.tournament_individual_registrations;
  RAISE NOTICE '% 30. Jugador con sesión: se apunta y no ve a nadie (ve %)', CASE WHEN n = 0 THEN 'OK   ' ELSE 'FALLO' END, n;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 30. Jugador con sesión: % %', SQLSTATE, SQLERRM;
END $$;

-- ── El admin desde el panel ────────────────────────────────────────────────
RESET ROLE;
SELECT id AS admin_id FROM public.profiles WHERE role = 'admin' ORDER BY id LIMIT 1 \gset
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', :'admin_id')::text, true) IS NOT NULL AS como_admin;
SELECT public.is_admin() AS es_admin;

DO $$
DECLARE
  a record;
  b record;
  p uuid;
  n int;
  avisos_antes text := current_setting('prueba.avisos', true);
BEGIN
  SELECT * INTO a FROM public.tournament_individual_registrations
   WHERE tournament_id = '7e570000-0000-4000-8000-00000000a001' AND player1_name = 'Prueba Uno';
  SELECT * INTO b FROM public.tournament_individual_registrations
   WHERE tournament_id = '7e570000-0000-4000-8000-00000000a001' AND player1_name = 'Prueba Dos';
  IF a.id IS NULL OR b.id IS NULL THEN
    RAISE NOTICE 'FALLO 31. El admin no ve a los sueltos';
    RETURN;
  END IF;
  RAISE NOTICE 'OK    31. El admin ve a los sueltos';

  -- Formar la pareja (como formarPareja en el panel): nace confirmada.
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone,
     unavailable_times, payment_status, payment_method, amount_paid, confirmation_status, confirmed_at)
  VALUES (a.tournament_id, a.category, a.player1_name, a.player1_email, a.player1_phone, b.player1_name, b.player1_email, b.player1_phone,
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00"]}]', 'not_required', NULL, NULL, 'confirmed', now())
  RETURNING id INTO p;
  UPDATE public.tournament_individual_registrations SET pareja_id = p
   WHERE id IN (a.id, b.id) AND pareja_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '% 32. El admin forma la pareja y enlaza a los dos (%)', CASE WHEN n = 2 THEN 'OK   ' ELSE 'FALLO' END, n;
  RAISE NOTICE '% 33. La pareja formada no avisa a nadie (avisos % -> %)',
    CASE WHEN current_setting('prueba.avisos', true) = avisos_antes THEN 'OK   ' ELSE 'FALLO' END, avisos_antes, current_setting('prueba.avisos', true);

  UPDATE public.tournament_individual_registrations
     SET payment_status = 'paid', payment_method = 'manual', amount_paid = 10, paid_at = now()
   WHERE id = a.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '% 34. El admin marca pagado a uno', CASE WHEN n = 1 THEN 'OK   ' ELSE 'FALLO' END;

  DELETE FROM public.tournament_registrations WHERE id = p;
  SELECT count(*) INTO n FROM public.tournament_individual_registrations WHERE id IN (a.id, b.id) AND pareja_id IS NULL;
  RAISE NOTICE '% 35. Deshacer la pareja deja libres a los dos (%)', CASE WHEN n = 2 THEN 'OK   ' ELSE 'FALLO' END, n;

  DELETE FROM public.tournament_individual_registrations WHERE id = b.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '% 36. El admin borra un suelto', CASE WHEN n = 1 THEN 'OK   ' ELSE 'FALLO' END;

  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone, unavailable_times, payment_status, payment_method)
  VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Admin A', 'aa@ejemplo.test', '600000019', 'Prueba Admin B', 'ab@ejemplo.test', '600000020',
          '[{"day":"11/12","slots":["11/12 10:00","11/12 11:00","11/12 12:00","11/12 13:00","11/12 14:00"]}]', 'not_required', NULL);
  RAISE NOTICE 'OK    37. El admin puede pasarse del máximo a propósito';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 31-37. Admin: % %', SQLSTATE, SQLERRM;
END $$;

-- ── La fecha de inscripción del suelto la pone la base de datos ────────────
RESET ROLE;
SELECT CASE WHEN created_at = now() THEN 'OK   ' ELSE 'FALLO' END AS "38. La fecha de «Prueba Antigua» es la de ahora (no la del año 2000)",
       created_at
  FROM public.tournament_individual_registrations
 WHERE player1_name = 'Prueba Antigua';

-- ── Borrar la cuenta, como el dueño de eliminar_mi_cuenta() ────────────────
-- La función corre como su dueño: aquí se hace lo mismo que ella con ese rol.
-- Si sale FALLO en la 39 y también en la 40, el problema ya existía antes
-- (la función de siempre tampoco anonimizaría las parejas).
INSERT INTO public.tournament_individual_registrations (tournament_id, category, player1_name, player1_email, player1_phone)
VALUES ('7e570000-0000-4000-8000-00000000a001', 'Masculino C', 'Prueba Baja', 'baja@ejemplo.test', '600000021');
SELECT pg_get_userbyid(p.proowner) AS dueno
  FROM pg_proc p
 WHERE p.oid = 'public.eliminar_mi_cuenta()'::regprocedure \gset
\echo '== Dueño de eliminar_mi_cuenta():' :dueno
-- Con la sesión de un CLIENTE, como cuando de verdad se borra una cuenta (al
-- personal la función no le deja): con la del admin, las políticas «Admins…»
-- podrían dejar pasar el cambio aunque la función de verdad no pudiera.
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"7e570000-0000-4000-8000-0000000000ff"}', true) IS NOT NULL AS como_cliente;
SELECT CASE WHEN public.is_admin() THEN 'FALLO' ELSE 'OK   ' END AS "Antes de la 39: la sesión es de un cliente, no del admin";
SET LOCAL ROLE :"dueno";

DO $$
DECLARE n int;
BEGIN
  UPDATE public.tournament_individual_registrations
     SET player1_name = 'Jugador eliminado', player1_email = NULL, player1_phone = NULL
   WHERE lower(player1_email) IN ('uno@ejemplo.test', 'baja@ejemplo.test');
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '% 39. Como el dueño de eliminar_mi_cuenta: anonimiza dos sueltos de la misma categoría sin chocar (%)', CASE WHEN n = 2 THEN 'OK   ' ELSE 'FALLO' END, n;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 39. Anonimizar sueltos como el dueño de eliminar_mi_cuenta: % %', SQLSTATE, SQLERRM;
END $$;

DO $$
DECLARE n int;
BEGIN
  UPDATE public.tournament_registrations
     SET player1_name = 'Jugador eliminado', player1_email = NULL, player1_phone = NULL
   WHERE lower(player1_email) = 'pe@ejemplo.test';
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '% 40. (Referencia) Como el dueño de eliminar_mi_cuenta: anonimiza una pareja (%)', CASE WHEN n = 1 THEN 'OK   ' ELSE 'FALLO' END, n;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 40. Anonimizar una pareja como el dueño de eliminar_mi_cuenta: % %', SQLSTATE, SQLERRM;
END $$;

DO $$
DECLARE n int;
BEGIN
  -- Para los sueltos, la función lee el correo verificado de la cuenta. Solo
  -- se cuentan: no sale ningún correo por pantalla.
  SELECT count(u.email) INTO n FROM auth.users u;
  RAISE NOTICE 'OK    41. Como el dueño de eliminar_mi_cuenta: puede leer el correo de las cuentas (auth.users)';
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 41. El dueño de eliminar_mi_cuenta no puede leer auth.users: % %', SQLSTATE, SQLERRM;
END $$;

RESET ROLE;

-- ── Reiniciar el torneo, como el panel de la app 1.1.6 ─────────────────────
-- Lo hace el admin: la MISMA fila pasa a borrador con la config vacía
-- (handleResetTournament). Los sueltos de ese torneo se tienen que ir.
SELECT set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', :'admin_id')::text, true) IS NOT NULL AS como_admin_otra_vez;

DO $$
DECLARE
  antes int;
  despues int;
  otro_antes int;
  otro_despues int;
BEGIN
  INSERT INTO public.tournament_individual_registrations (tournament_id, category, player1_name, player1_email, player1_phone)
  VALUES ('7e570000-0000-4000-8000-00000000a005', 'Masculino C', 'Prueba Otro Torneo', 'otrotorneo@ejemplo.test', '600000030');
  SELECT count(*) INTO antes FROM public.tournament_individual_registrations WHERE tournament_id = '7e570000-0000-4000-8000-00000000a001';
  SELECT count(*) INTO otro_antes FROM public.tournament_individual_registrations WHERE tournament_id = '7e570000-0000-4000-8000-00000000a005';

  -- Un cambio normal de la config de un torneo abierto no borra a nadie.
  UPDATE public.tournaments
     SET config = config || '{"maxUnavailableHours":10}'::jsonb, config_rev = config_rev + 1
   WHERE id = '7e570000-0000-4000-8000-00000000a005';
  SELECT count(*) INTO otro_despues FROM public.tournament_individual_registrations WHERE tournament_id = '7e570000-0000-4000-8000-00000000a005';
  RAISE NOTICE '% 42. Cambiar la config de un torneo abierto no borra a sus sueltos (% -> %)',
    CASE WHEN otro_antes = 1 AND otro_despues = 1 THEN 'OK   ' ELSE 'FALLO' END, otro_antes, otro_despues;

  -- El reinicio, con la misma config vacía que escriben el panel nuevo y el de la app 1.1.6.
  UPDATE public.tournaments
     SET name = 'Torneo', status = 'draft', config_rev = config_rev + 1,
         config = '{"name":"","categories":"Masculino, Femenino","startDate":"","endDate":"","registrationDeadline":"","registrationDeadlineTime":"23:59","startHour":"09:00","endHour":"22:00","firstDayStartHour":"16:00","courtsCount":2,"courtStartHours":{},"matchDurationByCategory":{"Masculino":60,"Femenino":60},"formatByCategory":{},"dualCategoryMaxMatches":1,"restMinutesBetweenMatches":30,"rounds":{},"consRounds":{},"participants":[],"phase":"config"}'::jsonb
   WHERE id = '7e570000-0000-4000-8000-00000000a001';
  SELECT count(*) INTO despues FROM public.tournament_individual_registrations WHERE tournament_id = '7e570000-0000-4000-8000-00000000a001';
  SELECT count(*) INTO otro_despues FROM public.tournament_individual_registrations WHERE tournament_id = '7e570000-0000-4000-8000-00000000a005';
  RAISE NOTICE '% 43. Reiniciar un torneo individual (como la app 1.1.6) borra a sus sueltos (% -> %)',
    CASE WHEN antes > 0 AND despues = 0 THEN 'OK   ' ELSE 'FALLO' END, antes, despues;
  RAISE NOTICE '% 44. Y no toca a los sueltos de otro torneo (%)',
    CASE WHEN otro_despues = 1 THEN 'OK   ' ELSE 'FALLO' END, otro_despues;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'FALLO 42-44. Reiniciar el torneo: % %', SQLSTATE, SQLERRM;
END $$;

\echo '== Disparadores después de las migraciones (tiene que haber UN aviso por tabla de inscripciones, con WHEN, y el del reinicio en tournaments)'
SELECT tgrelid::regclass AS tabla, tgname, pg_get_triggerdef(oid) AS definicion
  FROM pg_trigger
 WHERE tgrelid IN ('public.tournament_registrations'::regclass, 'public.tournament_individual_registrations'::regclass, 'public.tournaments'::regclass)
   AND NOT tgisinternal
 ORDER BY 1, 2;

ROLLBACK;
\echo '== ROLLBACK hecho: la base de datos queda como estaba'
