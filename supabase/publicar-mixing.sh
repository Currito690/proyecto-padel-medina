#!/usr/bin/env bash
# Publica la inscripción individual («mixing») y el máximo de horas «no puede»
# (7/12/2026) en el Supabase del Plesk. Desde el PC, en Git Bash, en la carpeta
# del proyecto, paso a paso y SOLO con el «hazlo» de Francisco:
#
#   bash supabase/publicar-mixing.sh comprobar  # solo lee: disparadores, columnas,
#                                               # eliminar_mi_cuenta, ficheros de la función
#   bash supabase/publicar-mixing.sh copia      # copia de la base (esquema public) y de la
#                                               # función, en el servidor
#   bash supabase/publicar-mixing.sh probar     # las 3 migraciones + pruebas, con ROLLBACK
#                                               # (supabase/probar-mixing.sql; no manda correos)
#   bash supabase/publicar-mixing.sh aplicar    # las 3 migraciones en UNA transacción
#   bash supabase/publicar-mixing.sh funcion    # sube send-registration-admin-notify
#
# Orden: comprobar → copia → probar → aplicar → funcion → la web (como siempre).
# Las migraciones van ANTES que la web; la función, con ellas o justo después.
# Si «comprobar» dice que eliminar_mi_cuenta de producción NO es la del repo, la
# tercera migración no se aplica tal cual (ver su cabecera).
#
# Las claves del servidor no salen nunca por pantalla.
set -uo pipefail
cd "$(dirname "$0")"
LLAVE=~/.ssh/ggomez_vps
SRV=root@87.106.229.29
OPC=(-i "$LLAVE" -o ConnectTimeout=8 -o ServerAliveInterval=15)
STACK=/root/padel-migracion/stack
F=$STACK/volumes/functions
PSQL="cd $STACK && docker compose exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -"
M1=migrations/20261207100000_inscripciones_maximo_horas.sql
M2=migrations/20261207100100_inscripciones_individuales.sql
M3=migrations/20261207100200_borrado_cuenta_sueltos.sql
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
\echo '== 1) Disparadores de tournament_registrations (tiene que haber UNO que llame a notify_admin_on_new_registration)'
SELECT tgname, tgenabled, pg_get_triggerdef(t.oid) AS definicion
  FROM pg_trigger t
 WHERE tgrelid = 'public.tournament_registrations'::regclass AND NOT tgisinternal
 ORDER BY 1;
\echo '== 2) Disparadores de tournaments (la prueba crea 5 torneos de mentira y cambia 2, dentro del ROLLBACK: ninguno puede mandar nada en el momento)'
SELECT tgname, tgenabled, pg_get_triggerdef(t.oid) AS definicion
  FROM pg_trigger t
 WHERE tgrelid = 'public.tournaments'::regclass AND NOT tgisinternal
 ORDER BY 1;
\echo '== 2b) ¿Alguno de esos disparadores (o los de las inscripciones) llama a internet en el momento? usa_http_sincrono tiene que ser f en todos'
SELECT t.tgrelid::regclass AS tabla, t.tgname, p.oid::regprocedure AS funcion,
       (p.prosrc ~* 'net\.http_post') AS usa_pg_net,
       (p.prosrc ~* 'extensions\.http(_get|_post|_put|_delete)?\s*\(|(^|[^.\w])http(_get|_post|_put|_delete)?\s*\(') AS usa_http_sincrono
  FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
 WHERE t.tgrelid IN ('public.tournaments'::regclass, 'public.tournament_registrations'::regclass)
   AND NOT t.tgisinternal
 ORDER BY 1, 2;
\echo '== 3) Campos NEW.* que lee el aviso (todos tienen que existir también en la tabla de sueltos)'
SELECT string_agg(DISTINCT lower(m[1]), ', ' ORDER BY lower(m[1])) AS campos
  FROM pg_proc p, regexp_matches(p.prosrc, 'new\.([a-z_0-9]+)', 'gi') AS m
 WHERE p.oid = 'public.notify_admin_on_new_registration()'::regprocedure;
\echo '== 4) Cómo manda el aviso (net.http_post de pg_net: no sale nada hasta el COMMIT)'
SELECT (p.prosrc ~* 'net\.http_post') AS usa_pg_net,
       (p.prosrc ~* 'extensions\.http\(|[^_.]http_(get|post)\(') AS usa_http_sincrono
  FROM pg_proc p
 WHERE p.oid = 'public.notify_admin_on_new_registration()'::regprocedure;
\echo '== 5) Columnas de tournament_registrations y tournaments'
SELECT table_name, column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name IN ('tournament_registrations', 'tournaments')
 ORDER BY table_name, ordinal_position;
\echo '== 6) Lo nuevo todavía no existe (todo NULL)'
SELECT to_regclass('public.tournament_individual_registrations') AS tabla_sueltos,
       to_regprocedure('public.horas_no_puede(jsonb)') AS horas_no_puede,
       to_regprocedure('public.no_puede_valido(jsonb)') AS no_puede_valido,
       to_regprocedure('public.inscripciones_maximo_horas()') AS maximo_horas,
       to_regprocedure('public.torneo_es_individual(uuid)') AS es_individual,
       to_regprocedure('public.tournaments_reinicio_borra_sueltos()') AS reinicio_borra_sueltos;
\echo '== 7) Funciones de las que dependen las migraciones'
SELECT p.oid::regprocedure AS funcion, p.provolatile AS volatil, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS dueno
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('is_admin', 'torneo_admite_inscripciones', 'norm_nombre_inscripcion', 'notify_admin_on_new_registration', 'eliminar_mi_cuenta')
 ORDER BY 1;
\echo '== 7b) Roles (el dueño de eliminar_mi_cuenta tiene que poder tocar la tabla nueva: superusuario o BYPASSRLS + el GRANT de la migración)'
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('postgres', 'supabase_admin') ORDER BY 1;
\echo '== 8) Torneos que ya tienen las claves nuevas (tiene que salir vacío)'
SELECT id, name, status FROM public.tournaments
 WHERE config ? 'maxUnavailableHours' OR config ? 'registrationMode';
\echo '== 9) Admins (la prueba hace de uno de ellos, dentro del ROLLBACK)'
SELECT count(*) AS admins FROM public.profiles WHERE role = 'admin';
SQL
  con_ssh "$TMP/c.sql" "$PSQL" || return

  echo "== 10) eliminar_mi_cuenta de producción contra 20261002100400 (IGUALES = se puede aplicar $M3)"
  echo "SELECT pg_get_functiondef('public.eliminar_mi_cuenta()'::regprocedure);" >"$TMP/f.sql"
  con_ssh "$TMP/f.sql" "cd $STACK && docker compose exec -T db psql -U supabase_admin -d postgres -At -f -" | tr -d '\r' >"$TMP/prod.txt" || return
  sed -n '/^CREATE OR REPLACE FUNCTION public.eliminar_mi_cuenta/,/^\$function\$;*$/p' migrations/20261002100400_borrado_cuenta_afinado.sql \
    | tr -d '\r' | sed 's/^\$function\$;$/$function$/' >"$TMP/repo.txt"
  if diff -wB "$TMP/repo.txt" "$TMP/prod.txt" >/dev/null; then
    echo "IGUALES"
  else
    echo "DISTINTAS (no aplicar $M3 tal cual):"
    diff -wB "$TMP/repo.txt" "$TMP/prod.txt" | head -40
  fi

  echo "== 11) Ficheros de la función: servidor contra el repo (último commit). Si index.ts o"
  echo "       inscripcion-recibida.ts NO coinciden, alguien los cambió en el servidor: no subir sin mirarlo."
  con_ssh - "cd $F && for f in send-registration-admin-notify/index.ts _shared/inscripcion-recibida.ts _shared/correo.ts; do printf '%s  %s (servidor)\n' \"\$(tr -d '\r' <\$f | md5sum | cut -c1-32)\" \$f; done; echo '-- exports de correo.ts en el servidor (index.ts usa correoConfigurado y enviarCorreo):'; grep -n '^export' _shared/correo.ts"
  local f
  for f in send-registration-admin-notify/index.ts _shared/inscripcion-recibida.ts _shared/correo.ts; do
    printf '%s  %s (repo)\n' "$(git show "HEAD:supabase/functions/$f" | tr -d '\r' | md5sum | cut -c1-32)" "$f"
  done
}

copia() {
  local fecha
  fecha=$(date +%Y%m%d-%H%M)
  con_ssh - "set -e
    mkdir -p /root/padel-migracion/backups
    cd $STACK
    docker compose exec -T db pg_dump -U supabase_admin -d postgres -Fc -n public >/root/padel-migracion/backups/antes-mixing-$fecha.dump
    ls -la /root/padel-migracion/backups/antes-mixing-$fecha.dump
    cd $F
    tar czf /root/padel-migracion/funciones-antes-mixing-$fecha.tgz send-registration-admin-notify _shared
    ls -la /root/padel-migracion/funciones-antes-mixing-$fecha.tgz"
}

probar() {
  # Sin los \r de Windows: así las órdenes de psql (\gset, \echo, :dueno) no
  # reciben un \r pegado al final.
  {
    tr -d '\r' <probar-mixing.sql | awk '/^-- @@MIGRACIONES@@/ { exit } { print }'
    cat "$M1" "$M2" "$M3" | tr -d '\r'
    tr -d '\r' <probar-mixing.sql | awk 'f { print } /^-- @@MIGRACIONES@@/ { f = 1 }'
  } >"$TMP/p.sql"
  grep -q 'CREATE OR REPLACE FUNCTION public.no_puede_valido' "$TMP/p.sql" \
    && grep -q '^ROLLBACK;' "$TMP/p.sql" || { echo "No se ha podido montar la prueba."; return 1; }
  con_ssh "$TMP/p.sql" "$PSQL" 2>&1
  echo "Si no hay ninguna línea «FALLO» y termina en «ROLLBACK hecho», se puede aplicar."
}

aplicar() {
  { echo 'BEGIN;'; cat "$M1" "$M2" "$M3" | tr -d '\r'; echo 'COMMIT;'; } >"$TMP/a.sql"
  con_ssh "$TMP/a.sql" "$PSQL" 2>&1 || { echo "NO aplicado (la transacción se deshace entera)."; return 1; }
  cat >"$TMP/v.sql" <<'SQL'
\echo '== Permisos de la tabla nueva'
\dp public.tournament_individual_registrations
\echo '== Políticas'
SELECT polname, polcmd, polroles::regrole[] AS roles FROM pg_policy
 WHERE polrelid = 'public.tournament_individual_registrations'::regclass ORDER BY 1;
\echo '== Disparadores (UN aviso por tabla de inscripciones, con WHEN, y el del reinicio en tournaments)'
SELECT tgrelid::regclass AS tabla, tgname, pg_get_triggerdef(oid) AS definicion
  FROM pg_trigger
 WHERE tgrelid IN ('public.tournament_registrations'::regclass, 'public.tournament_individual_registrations'::regclass, 'public.tournaments'::regclass)
   AND NOT tgisinternal
 ORDER BY 1, 2;
SQL
  con_ssh "$TMP/v.sql" "$PSQL"
  # La API tiene que ver la tabla: un anónimo que intenta leerla recibe
  # «permission denied» (42501), no «no existe» (PGRST205).
  con_ssh - 'cd /root/padel-migracion/stack
KONG=$(grep "^KONG_HTTP_PORT=" .env | cut -d= -f2 | tr -d "\047\"")
case $KONG in *:*) H=$KONG ;; *) H=localhost:$KONG ;; esac
K=$(grep "^ANON_KEY=" .env | cut -d= -f2- | tr -d "\047\"")
c=$(curl -sS --max-time 20 -o /tmp/r.txt -w "%{http_code}" "http://$H/rest/v1/tournament_individual_registrations?select=id&limit=1" -H "apikey: $K" -H "Authorization: Bearer $K")
echo "API, leer los sueltos como anónimo -> $c $(head -c 160 /tmp/r.txt)"
rm -f /tmp/r.txt'
}

funcion() {
  local fecha i ok=0
  fecha=$(date +%Y%m%d-%H%M%S)
  con_ssh - "cd $F && tar czf /root/padel-migracion/funciones-antes-mixing-$fecha.tgz send-registration-admin-notify _shared/inscripcion-recibida.ts && echo 'Copia: /root/padel-migracion/funciones-antes-mixing-$fecha.tgz'" || return
  for i in 1 2 3 4 5 6; do
    if scp -q "${OPC[@]}" functions/send-registration-admin-notify/index.ts "$SRV:$F/send-registration-admin-notify/index.ts" \
      && scp -q "${OPC[@]}" functions/_shared/inscripcion-recibida.ts "$SRV:$F/_shared/inscripcion-recibida.ts"; then
      ok=1
      break
    fi
    echo "(scp falló; reintento $i)" >&2
    sleep 3
  done
  [ $ok = 1 ] || { echo "No se ha podido subir la función."; return 1; }
  echo "Código subido."
  con_ssh - 'cd /root/padel-migracion/stack
S=$(docker inspect -f "{{index .Config.Labels \"com.docker.compose.service\"}}" supabase-edge-functions)
docker compose up -d --force-recreate --no-deps "$S" >/dev/null 2>&1
for i in $(seq 1 30); do [ "$(docker inspect -f "{{.State.Health.Status}}" supabase-edge-functions)" = healthy ] && break; sleep 2; done
echo "Contenedor de funciones: $(docker inspect -f "{{.State.Health.Status}}" supabase-edge-functions)"
KONG=$(grep "^KONG_HTTP_PORT=" .env | cut -d= -f2 | tr -d "\047\"")
case $KONG in *:*) H=$KONG ;; *) H=localhost:$KONG ;; esac
K=$(grep "^SERVICE_ROLE_KEY=" .env | cut -d= -f2- | tr -d "\047\"")
# Con el cuerpo vacío contesta 400 sin mandar nada: así se ve que el código nuevo arranca.
c=$(curl -sS --max-time 30 -o /tmp/r.txt -w "%{http_code}" -X POST "http://$H/functions/v1/send-registration-admin-notify" -H "Authorization: Bearer $K" -H "apikey: $K" -H "Content-Type: application/json" -d "{}")
echo "send-registration-admin-notify -> $c $(head -c 120 /tmp/r.txt)"
rm -f /tmp/r.txt
docker logs --since 2m supabase-edge-functions 2>&1 | grep -iE "error|exception" | grep -v "Missing authorization" | tail -5 || true'
  echo "Si da 400 (y no 500 ni «worker boot error»), el código nuevo está bien en el servidor."
}

case "${1:-}" in
  comprobar | copia | probar | aplicar | funcion) "$1" ;;
  *) echo "Uso: bash supabase/publicar-mixing.sh comprobar|copia|probar|aplicar|funcion" >&2; exit 2 ;;
esac
