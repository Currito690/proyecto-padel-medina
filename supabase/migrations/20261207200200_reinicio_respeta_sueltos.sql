-- El disparador del REINICIO no borra a los jugadores de un torneo individual
-- (mixing o americano) solo porque se vacíe el nombre (7/12/2026).
--
-- trg_tournaments_reinicio_borra_sueltos (20261207100100) borra los sueltos
-- cuando un panel viejo reinicia el torneo: lo reconoce porque la config queda
-- en borrador, en la fase 'config', sin parejas, sin cuadro y SIN NOMBRE. Pero
-- eso también pasa si, en un torneo en borrador, el admin borra el nombre para
-- escribir otro y tarda más de 1,2 s (el autoguardado lo escribe vacío): se
-- borraban todos los apuntados y los añadidos en el club (en el americano, sus
-- rondas se quedaban con jugadores que ya no existen).
--
-- Un reinicio de verdad deja la config sin registrationMode (freshConfig del
-- panel, también en las apps 1.1.6 y 1.1.7), así que basta con no saltar
-- mientras la config siga siendo de inscripción individual. El panel nuevo
-- borra los sueltos él mismo antes de reiniciar.
--
-- DESHACER: volver a crear el disparador sin la última condición del WHEN
-- (ver 20261207100100).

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
    AND COALESCE(NEW.config ->> 'registrationMode', '') <> 'individual'
  )
  EXECUTE FUNCTION public.tournaments_reinicio_borra_sueltos();
