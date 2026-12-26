// MÁXIMO DE HORAS «NO PUEDE» DE LOS TORNEOS (7/12/2026)
//
// config.maxUnavailableHours: lo pone el admin en «Configuración». Es el número
// máximo de horas que una inscripción puede marcar en la rejilla como «no
// podemos jugar»; con más no se puede inscribir. Si falta, está vacío o es
// menor que 1, no hay límite. Con exactamente el máximo SÍ se puede.
//
// Las horas son los slots DISTINTOS de unavailable_times ("dd/mm HH:00"), lo
// mismo que cuenta la regla de la base de datos
// (supabase/migrations/20261207100000_inscripciones_maximo_horas.sql): si se
// cambia la cuenta aquí, hay que cambiarla también allí.

// Número máximo de horas del torneo, o null si no hay límite. Solo vale un
// entero de 1 a 4 cifras (igual que la regla de la base de datos).
export function maxHorasNoPuede(config) {
  const texto = String(config?.maxUnavailableHours ?? '').trim();
  if (!/^[0-9]{1,4}$/.test(texto)) return null;
  const n = Number(texto);
  return n >= 1 ? n : null;
}

// Horas «no puede» de una inscripción: slots distintos de unavailable_times
// (o de prefRules, que tienen la misma forma).
export function contarHorasNoPuede(reglas) {
  if (!Array.isArray(reglas)) return 0;
  const vistas = new Set();
  reglas.forEach((r) => {
    (Array.isArray(r?.slots) ? r.slots : []).forEach((s) => { if (s != null) vistas.add(String(s)); });
  });
  return vistas.size;
}

// ¿unavailable_times tiene la forma que manda la página? Lo mismo que
// public.no_puede_valido en la base de datos (20261207100000): null, o una
// lista de reglas (objetos) con "slots" como lista de textos, "day" y
// "label", si vienen, de texto, e "id", si viene, de texto o número. Con otra
// forma la base de datos rechaza la inscripción (22023) si el torneo tiene
// máximo o si es de un jugador suelto.
export function disponibilidadValida(reglas) {
  if (reglas == null) return true;
  if (!Array.isArray(reglas)) return false;
  const textoONada = (v) => v == null || typeof v === 'string';
  return reglas.every((r) => r != null && typeof r === 'object' && !Array.isArray(r)
    && (textoONada(r.id) || typeof r.id === 'number')
    && textoONada(r.day) && textoONada(r.label)
    && Array.isArray(r.slots) && r.slots.every((s) => typeof s === 'string'));
}

// Texto para quien se pasa del máximo. `tu` = inscripción individual (tú) en
// vez de pareja (vosotros).
export function textoPasaDelMaximo(horas, max, tu = false) {
  return tu
    ? `Has marcado ${horas} horas en las que no puedes jugar y en este torneo el máximo es ${max}. Con más horas no te puedes inscribir.`
    : `Habéis marcado ${horas} horas en las que no podéis jugar y en este torneo el máximo es ${max}. Con más horas no os podéis inscribir.`;
}
