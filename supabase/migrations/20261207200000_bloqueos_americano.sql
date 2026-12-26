-- Bloqueos de las pistas del AMERICANO (7/12/2026).
--
-- El panel de torneos bloquea la pista de cada partido del americano igual
-- que los del cuadro (con el torneo en tournament_id, y se borran solos al
-- borrar el torneo), pero con tipo 'americano' en vez de 'torneo'. Así los
-- paneles que aún no conocen el americano (las apps 1.1.6 y 1.1.7, o una
-- pestaña vieja), que dan por suyos todos los bloqueos 'torneo' de ese torneo
-- y borran los que no salen en su cuadro, no los tocan.
--
-- Para el resto, un bloqueo 'americano' es un bloqueo más: la base de
-- datos ya rechaza las reservas de jugadores encima de cualquier bloqueo
-- (20261114110000, PM409; el aviso dirá «un bloqueo del club»).
--
-- DESHACER (primero la web anterior, que no crea bloqueos 'americano'):
--   DELETE FROM public.blocked_slots WHERE tipo = 'americano';
--   ALTER TABLE public.blocked_slots DROP CONSTRAINT IF EXISTS blocked_slots_tipo_chk;
--   ALTER TABLE public.blocked_slots
--     ADD CONSTRAINT blocked_slots_tipo_chk CHECK (tipo IN ('bloqueado', 'entreno', 'torneo'));

ALTER TABLE public.blocked_slots DROP CONSTRAINT IF EXISTS blocked_slots_tipo_chk;
ALTER TABLE public.blocked_slots
  ADD CONSTRAINT blocked_slots_tipo_chk CHECK (tipo IN ('bloqueado', 'entreno', 'torneo', 'americano'));
