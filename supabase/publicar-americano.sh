#!/usr/bin/env bash
# Publica el AMERICANO (7/12/2026) en el Supabase del Plesk. Son tres migraciones:
#   20261207200000: blocked_slots admite el tipo 'americano' (los bloqueos de
#                   las pistas del americano).
#   20261207200100: un jugador no puede apuntar una PAREJA en un americano (la
#                   app 1.1.6 lo intentaría; ver su cabecera).
#   20261207200200: vaciar el nombre de un torneo individual en borrador ya no
#                   borra a sus jugadores (disparador del reinicio).
# Desde el PC, en Git Bash, en la carpeta del proyecto, paso a paso y SOLO con
# el «hazlo» de Francisco:
#
#   bash supabase/publicar-americano.sh comprobar  # solo lee: reglas, bloqueos por tipo, política y triggers
#   bash supabase/publicar-americano.sh copia      # copia de blocked_slots, tournament_registrations y sueltos en el servidor
#   bash supabase/publicar-americano.sh probar     # las tres migraciones + pruebas, con ROLLBACK
#   bash supabase/publicar-americano.sh aplicar    # las tres migraciones, en UNA transacción
#
# Orden: comprobar → copia → probar → aplicar → la web (como siempre). Las
# migraciones van ANTES que la web: la web nueva crea bloqueos 'americano' y,
# sin la primera, la base de datos los rechazaría (el americano no bloquearía
# sus pistas). Para deshacer: ver la cabecera de cada migración.
#
# Las claves del servidor no salen nunca por pantalla.
set -uo pipefail
cd "$(dirname "$0")"
LLAVE=~/.ssh/ggomez_vps
SRV=root@87.106.229.29
OPC=(-i "$LLAVE" -o ConnectTimeout=8 -o ServerAliveInterval=15)
STACK=/root/padel-migracion/stack
PSQL="cd $STACK && docker compose exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -"
M1=migrations/20261207200000_bloqueos_americano.sql
M2=migrations/20261207200100_americano_sin_parejas.sql
M3=migrations/20261207200200_reinicio_respeta_sueltos.sql
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# La red de casa corta conexiones: se reintenta solo si ssh no llega a conectar
# (código 255). Todos los pasos se pueden repetir sin estropear nada.
con_ssh() { # con_ssh <fichero de entrada | -> <orden remota>
  local entrada=$1 rc i
  shift
  for i in 1 2 3 4 5 6; do
    if [ "$entrada" = - ]; then ssh "${OPC[@]}" "$SRV" "$@" </dev/null; else ssh "${OPC[@]}" "$SRV" "$@" <"$entrada"; fi
    rc=$?
    [ $rc -ne 255 ] && return $rc
    echo "(sin conexión con el servidor; reintento $i)" >&2
    sleep 3
  done
  return 255
}

comprobar() {
  cat >"$TMP/c.sql" <<'SQL'
\echo '== 1) Regla de tipos de blocked_slots (hoy: bloqueado, entreno, torneo)'
SELECT conname, pg_get_constraintdef(oid) AS regla
  FROM pg_constraint
 WHERE conrelid = 'public.blocked_slots'::regclass AND contype = 'c'
 ORDER BY 1;
\echo '== 2) Bloqueos por tipo (ninguno puede quedar fuera de la regla nueva)'
SELECT tipo, count(*) AS bloqueos FROM public.blocked_slots GROUP BY 1 ORDER BY 1;
\echo '== 3) Columnas que usa el panel (tipo y tournament_id)'
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'blocked_slots'
 ORDER BY ordinal_position;
\echo '== 4) Políticas de tournament_registrations (la de parejas, hoy: la de 20260824100100)'
SELECT policyname, cmd, roles, with_check
  FROM pg_policies
 WHERE schemaname = 'public' AND tablename = 'tournament_registrations'
 ORDER BY 1;
\echo '== 5) Triggers de tournaments y tournament_registrations (probar mete un torneo de prueba y lo deshace)'
SELECT event_object_table AS tabla, trigger_name, action_timing, event_manipulation, action_statement
  FROM information_schema.triggers
 WHERE event_object_schema = 'public' AND event_object_table IN ('tournaments', 'tournament_registrations')
 ORDER BY 1, 2, 4;
\echo '== 6) ¿Existe ya torneo_es_americano? (hoy: no)'
SELECT proname FROM pg_proc WHERE proname = 'torneo_es_americano';
\echo '== 7) Disparador del reinicio (hoy: sin la condición de registrationMode)'
SELECT pg_get_triggerdef(oid) AS disparador
  FROM pg_trigger WHERE tgname = 'trg_tournaments_reinicio_borra_sueltos';
\echo '== 8) Triggers de tournament_individual_registrations (probar mete un suelto confirmado y lo deshace)'
SELECT trigger_name, action_timing, event_manipulation, action_condition
  FROM information_schema.triggers
 WHERE event_object_schema = 'public' AND event_object_table = 'tournament_individual_registrations'
 ORDER BY 1, 3;
SQL
  con_ssh "$TMP/c.sql" "$PSQL"
}

copia() {
  local fecha
  fecha=$(date +%Y%m%d-%H%M)
  con_ssh - "set -e
    mkdir -p /root/padel-migracion/backups
    cd $STACK
    docker compose exec -T db pg_dump -U supabase_admin -d postgres -Fc -t public.blocked_slots -t public.tournament_registrations -t public.tournament_individual_registrations >/root/padel-migracion/backups/antes-americano-$fecha.dump
    ls -la /root/padel-migracion/backups/antes-americano-$fecha.dump"
}

probar() {
  {
    echo 'BEGIN;'
    tr -d '\r' <"$M1"
    tr -d '\r' <"$M2"
    tr -d '\r' <"$M3"
    cat <<'SQL'
\echo '== Prueba: se puede crear un bloqueo americano y uno de tipo inventado falla'
DO $$
DECLARE
  v_pista uuid;
BEGIN
  SELECT id INTO v_pista FROM public.courts ORDER BY name LIMIT 1;
  IF v_pista IS NULL THEN RAISE EXCEPTION 'FALLO: no hay pistas para probar'; END IF;
  INSERT INTO public.blocked_slots (court_id, date, time_slot, tipo)
  VALUES (v_pista, DATE '2099-01-01', '10:00 - 10:20', 'americano');
  RAISE NOTICE 'ok: bloqueo americano creado';
  BEGIN
    INSERT INTO public.blocked_slots (court_id, date, time_slot, tipo)
    VALUES (v_pista, DATE '2099-01-01', '11:00 - 11:20', 'inventado');
    RAISE EXCEPTION 'FALLO: la regla deja crear un tipo inventado';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'ok: un tipo inventado se rechaza';
  END;
END
$$;
SELECT conname, pg_get_constraintdef(oid) AS regla
  FROM pg_constraint WHERE conname = 'blocked_slots_tipo_chk';
\echo '== Prueba: en un americano no se puede apuntar una pareja; en un torneo por parejas, sí'
DO $$
DECLARE
  v_am uuid := gen_random_uuid();
  v_par uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.tournaments (id, name, status, config) VALUES
    (v_am, 'PRUEBA americano (se deshace)', 'open', '{"registrationMode":"individual","mixingFormat":"americano","categories":"C"}'::jsonb),
    (v_par, 'PRUEBA parejas (se deshace)', 'open', '{"categories":"C"}'::jsonb);
  IF NOT public.torneo_es_americano(v_am) THEN RAISE EXCEPTION 'FALLO: no reconoce el americano'; END IF;
  IF public.torneo_es_americano(v_par) THEN RAISE EXCEPTION 'FALLO: un torneo por parejas sale como americano'; END IF;
  IF NOT public.torneo_admite_inscripciones(v_par) THEN RAISE EXCEPTION 'FALLO: el torneo de prueba no admite inscripciones'; END IF;
  PERFORM set_config('pm.prueba_am', v_am::text, true);
  RAISE NOTICE 'ok: torneo_es_americano distingue el americano del torneo por parejas';
END
$$;
\echo '   ningún torneo de verdad sale como americano todavía:'
SELECT count(*) AS americanos FROM public.tournaments
 WHERE public.torneo_es_americano(id) AND name NOT LIKE 'PRUEBA %';
SET LOCAL ROLE anon;
DO $$
BEGIN
  INSERT INTO public.tournament_registrations
    (tournament_id, category, player1_name, player1_email, player1_phone, player2_name, player2_email, player2_phone,
     unavailable_times, payment_status, payment_method, amount_paid)
  VALUES (current_setting('pm.prueba_am')::uuid, 'C', 'Prueba Uno', 'prueba1@ejemplo.invalid', '600000001',
          'Prueba Dos', '', '600000002', '[]'::jsonb, 'not_required', NULL, NULL);
  RAISE EXCEPTION 'FALLO: deja apuntar una pareja en un americano';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'ok: una pareja en un americano se rechaza (42501)';
END
$$;
RESET ROLE;
\echo '== Prueba: vaciar el nombre de un americano en borrador no borra a sus jugadores; un reinicio, sí'
DO $$
DECLARE
  v_t uuid := gen_random_uuid();
  v_n int;
BEGIN
  INSERT INTO public.tournaments (id, name, status, config) VALUES
    (v_t, 'PRUEBA reinicio (se deshace)', 'draft',
     '{"name":"PRUEBA","phase":"config","participants":[],"rounds":{},"categories":"C","registrationMode":"individual","mixingFormat":"americano"}'::jsonb);
  -- Confirmado: así no salta el aviso de «nueva inscripción».
  INSERT INTO public.tournament_individual_registrations (tournament_id, category, player1_name, payment_status, confirmation_status, confirmed_at)
  VALUES (v_t, 'C', 'Prueba Club', 'not_required', 'confirmed', now());
  UPDATE public.tournaments
     SET config = '{"name":"","phase":"config","participants":[],"rounds":{},"categories":"C","registrationMode":"individual","mixingFormat":"americano"}'::jsonb
   WHERE id = v_t;
  SELECT count(*) INTO v_n FROM public.tournament_individual_registrations WHERE tournament_id = v_t;
  IF v_n <> 1 THEN RAISE EXCEPTION 'FALLO: vaciar el nombre ha borrado a los jugadores'; END IF;
  RAISE NOTICE 'ok: vaciar el nombre no borra a los jugadores';
  UPDATE public.tournaments
     SET config = '{"name":"","phase":"config","participants":[],"rounds":{},"categories":"C"}'::jsonb
   WHERE id = v_t;
  SELECT count(*) INTO v_n FROM public.tournament_individual_registrations WHERE tournament_id = v_t;
  IF v_n <> 0 THEN RAISE EXCEPTION 'FALLO: un reinicio de verdad ya no borra a los jugadores'; END IF;
  RAISE NOTICE 'ok: un reinicio de verdad sí los borra';
END
$$;
ROLLBACK;
\echo 'ROLLBACK hecho'
SQL
  } >"$TMP/p.sql"
  con_ssh "$TMP/p.sql" "$PSQL" 2>&1
  echo "Si no hay ninguna línea «FALLO» y termina en «ROLLBACK hecho», se puede aplicar."
}

aplicar() {
  { echo 'BEGIN;'; tr -d '\r' <"$M1"; tr -d '\r' <"$M2"; tr -d '\r' <"$M3"; echo 'COMMIT;'; } >"$TMP/a.sql"
  con_ssh "$TMP/a.sql" "$PSQL" 2>&1 || { echo "NO aplicado (la transacción se deshace entera)."; return 1; }
  cat >"$TMP/v.sql" <<'SQL'
\echo '== Regla de tipos ahora (tiene que salir americano)'
SELECT conname, pg_get_constraintdef(oid) AS regla
  FROM pg_constraint WHERE conname = 'blocked_slots_tipo_chk';
\echo '== Política de parejas ahora (tiene que acabar en NOT torneo_es_americano)'
SELECT policyname, with_check
  FROM pg_policies
 WHERE schemaname = 'public' AND tablename = 'tournament_registrations' AND policyname = 'Anyone can register';
\echo '== Disparador del reinicio ahora (tiene que acabar en registrationMode <> individual)'
SELECT pg_get_triggerdef(oid) AS disparador
  FROM pg_trigger WHERE tgname = 'trg_tournaments_reinicio_borra_sueltos';
SQL
  con_ssh "$TMP/v.sql" "$PSQL"
}

case "${1:-}" in
  comprobar | copia | probar | aplicar) "$1" ;;
  *) echo "Uso: bash supabase/publicar-americano.sh comprobar|copia|probar|aplicar" >&2; exit 2 ;;
esac
