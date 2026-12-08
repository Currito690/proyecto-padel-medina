// ¿Hay que preguntar «¿Llegas o te vas?» antes de guardar un fichaje?
//
// La app decide si toca entrada o salida mirando el último fichaje FIRMADO.
// Si antes se olvidó una firma, el sentido sale al revés: al llegar se guarda
// «salida», al irse «entrada», y ese día casi no cuenta (pasó varias veces en
// octubre y noviembre de 2026). En los casos dudosos, en vez de adivinar, se
// pregunta.
//
//   reales: fichajes FIRMADOS (manual = false) de la ventana, del más antiguo al más nuevo
//   clases: [{ ini, fin }] en ms de las clases (entrenos) de la JORNADA; vacío si no se sabe
//   ahora:  ms
//
// Devuelve null (no hay duda) o { tipoAuto, motivo, soloConfirmar, deOtroDia }.

const MIN = 60 * 1000;
const HORA = 60 * MIN;

export const LIMITES_DUDA = {
  recienteMs: 5 * MIN,        // acaba de fichar hace nada
  muyLargaMs: 14 * HORA,      // entrada abierta desde hace demasiado
  horaMadrugada: 5,           // la jornada cambia a las 5:00: de madrugada sigue siendo la de ayer
  antesDeClaseMs: 60 * MIN,   // «salida» poco antes de que empiece una clase...
  enClaseMs: 30 * MIN,        // ...o con la clase recién empezada
  claseSinFicharMs: 45 * MIN, // clase empezada hace rato sin entrada fichada
};

const pad2 = (n) => String(n).padStart(2, '0');
const msDe = (f) => new Date(f.fichado_at).getTime();
const hhmm = (t) => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const diaDe = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

// Las 5:00 en que empezó la jornada de t: las de hoy o, de madrugada, las de
// ayer. Con el calendario local (no restando 5 h), para que la noche del
// cambio de hora también cuadre.
const inicioJornadaDe = (t) => {
  const d = new Date(t);
  if (d.getHours() < LIMITES_DUDA.horaMadrugada) d.setDate(d.getDate() - 1);
  d.setHours(LIMITES_DUDA.horaMadrugada, 0, 0, 0);
  return d;
};

// Día de la jornada («AAAA-MM-DD»): hasta las 5:00 todavía es la de ayer
// (Lolo se va muchas noches pasada la medianoche).
export const jornadaDe = (t) => diaDe(inicioJornadaDe(t));

// Salida FIRMADA en la que el trabajador dijo, al fichar, que se le había
// olvidado una firma (la app le pone «[olvido] …» en la nota). Al emparejar
// entradas y salidas (panel del admin e informe del monitor) NO cierra
// ninguna entrada anterior: podría ser de otro día y saldría una jornada de
// 30 o 70 horas. Queda suelta, y la entrada de antes, abierta.
export const esSalidaOlvido = (f) => f.tipo === 'salida' && !f.manual && /^\[olvido\]/.test(f.nota || '');

// Lo que dijo al fichar, para enseñarlo en el panel (sin la parte «[diag]»).
export const textoOlvido = (f) => {
  if (!f || f.manual || !f.nota) return '';
  const parte = f.nota.split(' | ').find(p => p.startsWith('[olvido]'));
  return parte ? parte.replace(/^\[olvido\]\s*/, '') : '';
};

// Cuándo empezó la jornada de «ahora» (las 5:00 de hoy, o de ayer de madrugada), en ms.
export const inicioJornada = (ahora) => inicioJornadaDe(ahora).getTime();

// Cuándo fue (t en ms o ISO), con la preposición que pida la frase:
//   'a'     → «a las 09:07» · «ayer a las 23:58» · «el 28/11 a las 12:00»
//   'de'    → «de las 09:07» · «de ayer a las 23:58» · «del 28/11 a las 12:00»
//   'desde' → «desde las 09:07» · «desde ayer a las 23:58» · «desde el 28/11 a las 12:00»
export function cuandoFue(t, ahora, prep = 'a') {
  const hora = hhmm(t);
  if (diaDe(t) === diaDe(ahora)) return `${prep} las ${hora}`;
  const ayer = new Date(ahora);
  ayer.setDate(ayer.getDate() - 1);
  if (diaDe(t) === diaDe(ayer)) return `${prep === 'a' ? '' : `${prep} `}ayer a las ${hora}`;
  const d = new Date(t);
  const fecha = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  return `${prep === 'de' ? 'del' : prep === 'desde' ? 'desde el' : 'el'} ${fecha} a las ${hora}`;
}

export function dudaFichaje({ reales, clases = [], ahora }) {
  const L = LIMITES_DUDA;
  const ult = reales.length ? reales[reales.length - 1] : null;
  const tipoAuto = ult?.tipo === 'entrada' ? 'salida' : 'entrada';

  // Dos fichajes seguidos en pocos minutos: casi siempre es repetir el de
  // antes por no ver si había salido. No se ofrece el contrario (sería el
  // mismo que acaba de fichar): solo confirmar o cancelar.
  if (ult && ahora - msDe(ult) < L.recienteMs) {
    return {
      tipoAuto,
      soloConfirmar: true,
      motivo: `Acabas de fichar la ${ult.tipo.toUpperCase()} ${cuandoFue(msDe(ult), ahora, 'a')}.`,
    };
  }

  if (tipoAuto === 'salida') {
    const desde = msDe(ult);
    // Entrada de OTRA jornada: o se le olvidó la salida, o aquella «entrada»
    // era en realidad su salida. Dentro de la misma jornada (también pasada
    // la medianoche, en las noches de torneo) solo se pregunta si es muy larga.
    const deOtroDia = jornadaDe(desde) !== jornadaDe(ahora);
    if (deOtroDia || ahora - desde > L.muyLargaMs) {
      return {
        tipoAuto,
        deOtroDia,
        motivo: deOtroDia
          ? `Tienes la entrada abierta ${cuandoFue(desde, ahora, 'desde')}.`
          : `Tienes la entrada abierta ${cuandoFue(desde, ahora, 'desde')}, hace más de ${Math.floor((ahora - desde) / HORA)} horas.`,
      };
    }
    // Irse justo cuando empieza una clase no cuadra: lo normal es que acabe
    // de llegar y que antes se le olvidara fichar la salida.
    const clase = clases.find(c => c.ini > desde && c.fin > ahora
      && c.ini - ahora <= L.antesDeClaseMs && ahora - c.ini <= L.enClaseMs);
    if (clase) return { tipoAuto, motivo: `Tienes clase a las ${hhmm(clase.ini)} y la app iba a fichar tu SALIDA.` };
    return null;
  }

  // Toca «entrada», pero después de su último fichaje (una salida, o nada en
  // la ventana) ya empezó hace rato una clase de la jornada: lo normal es que
  // se vaya sin haber fichado al llegar. Lo de antes de esa salida ya se
  // resolvió (o se preguntó) en su momento.
  const desdeUlt = ult ? msDe(ult) : -Infinity;
  const clase = clases.find(c => c.ini > desdeUlt && ahora - c.ini >= L.claseSinFicharMs);
  if (clase) return { tipoAuto, motivo: `Tenías clase a las ${hhmm(clase.ini)} y no tienes la entrada fichada.` };
  return null;
}
