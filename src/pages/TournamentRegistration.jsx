import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../services/supabase';
import { toast, confirmDialog } from '../utils/notify';
import { toTitleCase } from '../utils/names';
import { serverNowMs } from '../utils/serverTime';
import { urlsVueltaRedsys, enviarARedsys } from '../utils/redsysPay';
import { maxHorasNoPuede, textoPasaDelMaximo } from '../utils/limiteHoras';
import { esInscripcionIndividual, esAmericano } from '../utils/mixing';

const HOURS = [
  '00:00','01:00','02:00','03:00','04:00','05:00','06:00','07:00','08:00','09:00','10:00','11:00',
  '12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00','20:00','21:00','22:00','23:00'
];

const fmtDateLabel = (d) =>
  `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}`;

const getActiveDates = (startDate, endDate) => {
  if (!startDate || !endDate) return [];
  const result = [];
  const start = new Date(startDate + 'T12:00:00');
  const end = new Date(endDate + 'T12:00:00');
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1))
    result.push(fmtDateLabel(d));
  return result;
};

const fmtDateDisplay = (iso) => {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
};

const fmtDayHeader = (label, startDate) => {
  const [dd, mm] = label.split('/').map(Number);
  const year = startDate ? new Date(startDate + 'T12:00:00').getFullYear() : new Date().getFullYear();
  const d = new Date(year, mm - 1, dd);
  return `${d.toLocaleDateString('es-ES', { weekday: 'short' })} ${label}`;
};

// Instante (ms) en el que vence el plazo, interpretado SIEMPRE en hora de
// Madrid. `new Date('YYYY-MM-DDTHH:mm')` usa la zona horaria del navegador:
// un jugador con el móvil en otra zona veía el plazo desplazado varias horas.
const deadlineMs = (dateStr, timeStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mi] = (timeStr || '23:59').split(':').map(Number);
  const wallUtc = Date.UTC(y, m - 1, d, hh, mi, 0);
  try {
    // Offset Madrid−UTC en esa fecha (+1h o +2h según horario de verano).
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Madrid', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const p = {};
    fmt.formatToParts(new Date(wallUtc)).forEach(({ type, value }) => { p[type] = value; });
    const madridWall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return wallUtc - (madridWall - wallUtc);
  } catch {
    return new Date(`${dateStr}T${timeStr || '23:59'}:00`).getTime();
  }
};

// Datos guardados antes de ir al TPV para poder "Reintentar pago" si vuelve
// con ?inscripcion=fallo sin crear una segunda inscripción. Se guardan también
// en localStorage (con caducidad) para que sobrevivan a una recarga o a que el
// navegador descarte la pestaña mientras el jugador está en Redsys: antes solo
// estaban en sessionStorage y el botón "Reintentar pago" desaparecía.
const retryKey = (id) => `treg:${id}`;
const RETRY_TTL_MS = 2 * 60 * 60 * 1000; // 2 h de validez para reintentar
const readStoredRetry = (id) => {
  const read = (store) => {
    try { return JSON.parse(store.getItem(retryKey(id)) || 'null'); } catch { return null; }
  };
  let v = read(sessionStorage);
  if (!v) {
    v = read(localStorage);
    if (v && v.ts && Date.now() - v.ts > RETRY_TTL_MS) {
      try { localStorage.removeItem(retryKey(id)); } catch { /* ignore */ }
      v = null;
    }
  }
  return v;
};
const writeStoredRetry = (id, data) => {
  const payload = JSON.stringify({ ...data, ts: Date.now() });
  try { sessionStorage.setItem(retryKey(id), payload); } catch { /* ignore */ }
  try { localStorage.setItem(retryKey(id), payload); } catch { /* ignore */ }
};
const clearStoredRetry = (id) => {
  try { sessionStorage.removeItem(retryKey(id)); } catch { /* ignore */ }
  try { localStorage.removeItem(retryKey(id)); } catch { /* ignore */ }
};

// Marca de "Pago recibido" en localStorage: así, si el jugador recarga la
// página de confirmación (la vuelta del TPV trae ?inscripcion=ok una sola vez),
// le volvemos a enseñar el acuse en vez del formulario vacío.
const okKey = (id) => `treg_ok:${id}`;
const OK_TTL_MS = 24 * 60 * 60 * 1000; // re-mostramos el acuse durante 24 h
const writeStoredOk = (id) => {
  try { localStorage.setItem(okKey(id), JSON.stringify({ ts: Date.now() })); } catch { /* ignore */ }
};
const readStoredOk = (id) => {
  try {
    const v = JSON.parse(localStorage.getItem(okKey(id)) || 'null');
    if (v && v.ts && Date.now() - v.ts > OK_TTL_MS) {
      try { localStorage.removeItem(okKey(id)); } catch { /* ignore */ }
      return null;
    }
    return v;
  } catch { return null; }
};

export default function TournamentRegistration() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [tournament, setTournament] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  // Vuelta del TPV (?inscripcion=ok|fallo): 'ok' | 'fallo' | null
  const [searchParams, setSearchParams] = useSearchParams();
  const [payScreen, setPayScreen] = useState(null);
  const [retrying, setRetrying] = useState(false);

  // Form state
  const [cat, setCat] = useState('');
  const [p1Name, setP1Name] = useState('');
  const [p1Email, setP1Email] = useState('');
  const [p1Phone, setP1Phone] = useState('');
  const [p1Size, setP1Size] = useState('');
  const [p2Name, setP2Name] = useState('');
  const [p2Email, setP2Email] = useState('');
  const [p2Phone, setP2Phone] = useState('');
  const [p2Size, setP2Size] = useState('');

  // Dual category
  const [cat2, setCat2] = useState('');
  const [dualCategory, setDualCategory] = useState(false);

  // Método de pago elegido por el jugador (solo si feeEnabled): 'card' | 'club'
  const [paymentChoice, setPaymentChoice] = useState('card');

  // Grid unavailability state
  const [gridBlockedSlots, setGridBlockedSlots] = useState(new Set());
  const [gridDragging, setGridDragging] = useState(false);
  const [gridDragAction, setGridDragAction] = useState(null);
  // DISPONIBILIDAD OBLIGATORIA (27/10/2026): la pareja tiene que decir si puede
  // jugar a cualquier hora o marcar las horas en las que NO puede. Antes se
  // podía inscribir sin tocar la rejilla y el club no sabía si era «a cualquier
  // hora» o «no me he fijado». null = sin elegir; 'all' = a cualquier hora;
  // 'some' = hay horas que no (y entonces hay que marcar al menos una).
  const [availChoice, setAvailChoice] = useState(null);
  const availSectionRef = useRef(null);
  // Lock síncrono anti doble-click: si el user pulsa "Inscribirse" dos veces
  // rápido, el primero pone esto en true y el segundo se rechaza al instante,
  // sin esperar al re-render que desactiva el botón vía `loading`.
  const submitLockRef = useRef(false);

  useEffect(() => {
    const fetchTournament = async () => {
      const { data, error } = await supabase
        .from('tournaments')
        .select('*')
        .eq('id', id)
        .single();
      // Vuelta del TPV: enseñamos el resultado del pago aunque el torneo haya
      // cerrado o publicado el cuadro mientras el jugador estaba en Redsys.
      // Antes nadie leía este parámetro y el jugador volvía al formulario
      // vacío, creía que no había funcionado y se inscribía (y pagaba) otra vez.
      const payResult = searchParams.get('inscripcion');
      if (payResult === 'ok' || payResult === 'fallo') {
        if (data) setTournament(data);
        setPayScreen(payResult);
        if (payResult === 'ok') {
          clearStoredRetry(id);
          writeStoredOk(id);
        } else if (payResult === 'fallo') {
          // Si el storage se perdió (recarga, pestaña descartada) pero el TPV
          // nos devuelve el id (y el importe) en la URL, reconstruimos el dato
          // de reintento para que "Reintentar pago" siga disponible.
          const regFromUrl = searchParams.get('reg');
          const impFromUrl = parseFloat(searchParams.get('imp') || '');
          if (regFromUrl && impFromUrl > 0 && !readStoredRetry(id)) {
            writeStoredRetry(id, { registrationId: regFromUrl, totalFee: impFromUrl });
          }
        }
        setSearchParams({}, { replace: true });
        setLoading(false);
        return;
      }
      // Sin parámetro del TPV pero con acuse de pago guardado: re-mostramos
      // "Pago recibido" tras una recarga en vez del formulario.
      if (readStoredOk(id)) {
        if (data) setTournament(data);
        setPayScreen('ok');
        setLoading(false);
        return;
      }
      // Pago a medias (fuimos al TPV y no se completó): re-mostramos "Pago no
      // completado" con "Reintentar pago" aunque se haya recargado la página,
      // sin depender solo de sessionStorage. Así no vuelve al formulario vacío
      // ni se inscribe (ni paga) por segunda vez.
      if (readStoredRetry(id)?.registrationId) {
        if (data) setTournament(data);
        setPayScreen('fallo');
        setLoading(false);
        return;
      }
      if (error || !data) {
        setError('Este torneo no existe o ya ha cerrado inscripciones.');
      } else {
        // El cuadro solo se ve cuando el admin lo publica explícitamente
        // (config.bracketPublished === true). Si solo lo ha generado en
        // local pero no publicado, mantenemos el form de inscripción
        // accesible para que sigan llegando inscritos.
        if (data.config?.bracketPublished === true) {
          navigate(`/torneos/${id}/cuadro`, { replace: true });
          return;
        }
        // If tournament is not open for registration
        if (data.status !== 'open') {
          setError('Este torneo no existe o ya ha cerrado inscripciones.');
          setLoading(false);
          return;
        }
        setTournament(data);
        const categories = data.config?.categories?.split(',').map(c => c.trim()).filter(Boolean) || [];
        setCat(categories[0] || '');
      }
      setLoading(false);
    };
    fetchTournament();
  }, [id]);

  // Al volver del TPV con "atrás", el navegador puede restaurar la página desde
  // la bfcache con los botones aún en "Procesando...". pageshow con persisted
  // significa restauración: soltamos el lock y reactivamos los botones.
  useEffect(() => {
    const onPageShow = (e) => {
      if (e.persisted) {
        submitLockRef.current = false;
        setLoading(false);
        setRetrying(false);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const activeDays = tournament
    ? getActiveDates(tournament.config.startDate, tournament.config.endDate)
    : [];

  const deadlinePassed = (() => {
    // Si el admin cerró las inscripciones manualmente, ignoramos la fecha.
    if (tournament?.config?.registrationClosed) return true;
    if (!tournament?.config?.registrationDeadline) return false;
    const time = tournament.config.registrationDeadlineTime || '23:59';
    // Hora del servidor (no del reloj del navegador) para que un usuario con
    // el reloj atrasado no pueda inscribirse fuera de plazo.
    return serverNowMs() > deadlineMs(tournament.config.registrationDeadline, time);
  })();

  const getHoursForDay = (day) => {
    if (!tournament) return HOURS;
    const cfg = tournament.config;
    const isFirst = day === activeDays[0];
    const startH = isFirst && cfg.firstDayStartHour ? cfg.firstDayStartHour : cfg.startHour;
    const sIdx = HOURS.indexOf(startH);
    const eIdx = HOURS.indexOf(cfg.endHour);
    if (sIdx < 0 || eIdx < 0) return HOURS;
    return HOURS.slice(sIdx, eIdx + 1);
  };

  const allGridHours = (() => {
    if (!activeDays.length) return [];
    let minIdx = HOURS.length;
    let maxIdx = 0;
    activeDays.forEach(day => {
      const hrs = getHoursForDay(day);
      if (hrs.length) {
        minIdx = Math.min(minIdx, HOURS.indexOf(hrs[0]));
        maxIdx = Math.max(maxIdx, HOURS.indexOf(hrs[hrs.length - 1]));
      }
    });
    return minIdx >= HOURS.length ? [] : HOURS.slice(minIdx, maxIdx + 1);
  })();

  const hoursToRanges = (hours) => {
    const ranges = [];
    let i = 0;
    while (i < hours.length) {
      let j = i;
      while (j + 1 < hours.length && HOURS.indexOf(hours[j + 1]) === HOURS.indexOf(hours[j]) + 1) j++;
      const endIdx = HOURS.indexOf(hours[j]);
      const endH = endIdx < HOURS.length - 1 ? HOURS[endIdx + 1] : hours[j];
      ranges.push(`${hours[i]}-${endH}`);
      i = j + 1;
    }
    return ranges;
  };

  const handleCellMouseDown = (day, hour) => {
    const key = `${day} ${hour}`;
    const action = gridBlockedSlots.has(key) ? 'unblock' : 'block';
    setGridDragAction(action);
    setGridDragging(true);
    setGridBlockedSlots(prev => {
      const next = new Set(prev);
      if (action === 'block') next.add(key); else next.delete(key);
      return next;
    });
  };

  const handleCellMouseEnter = (day, hour) => {
    if (!gridDragging) return;
    const key = `${day} ${hour}`;
    setGridBlockedSlots(prev => {
      const next = new Set(prev);
      if (gridDragAction === 'block') next.add(key); else next.delete(key);
      return next;
    });
  };

  // Soporte táctil: en móvil no hay mousedown/mouseenter al arrastrar el dedo.
  // Con elementFromPoint localizamos la celda bajo el toque y reutilizamos la
  // misma lógica de ratón. Las celdas válidas llevan touch-action:none para que
  // el arrastre marque horas en vez de hacer scroll.
  const cellFromTouch = (touch) => {
    if (!touch) return null;
    const el = document.elementFromPoint(touch.clientX, touch.clientY);
    const cell = el && el.closest ? el.closest('[data-grid-cell="1"]') : null;
    if (!cell) return null;
    return { day: cell.getAttribute('data-day'), hour: cell.getAttribute('data-hour') };
  };
  // Tras un TOQUE, el móvil manda además a la misma celda los eventos de ratón
  // «de compatibilidad» (mousedown, mouseup, click). Sin esto, el toque marcaba
  // la celda y ese mousedown la volvía a desmarcar: de una en una no se podía
  // marcar nada, solo arrastrando (8/12/2026). Así que el ratón no cuenta
  // durante un momento (1 s, con la hora de cada evento) después de tocar la
  // rejilla. preventDefault() no sirve: React pone los touchstart como pasivos.
  const ultimoToqueRef = useRef(-Infinity);
  const ratonDeUnToque = (e) => e.timeStamp - ultimoToqueRef.current < 1000;
  const handleGridTouchStart = (e) => {
    ultimoToqueRef.current = e.timeStamp;
    const c = cellFromTouch(e.touches[0]);
    if (c) handleCellMouseDown(c.day, c.hour);
  };
  const handleGridTouchEnd = (e) => {
    ultimoToqueRef.current = e.timeStamp;
    setGridDragging(false);
  };
  const handleGridTouchMove = (e) => {
    if (!gridDragging) return;
    const c = cellFromTouch(e.touches[0]);
    if (c) handleCellMouseEnter(c.day, c.hour);
  };

  const giftIsShirt = tournament?.config?.gift === 'shirt';
  const feeEnabled = !!tournament?.config?.registrationFeeEnabled;
  const feeAmount = parseFloat(tournament?.config?.registrationFeeAmount || 0);

  // INSCRIPCIÓN INDIVIDUAL («mixing», 7/12/2026): con config.registrationMode
  // = 'individual' cada jugador se apunta SOLO y el club forma después las
  // parejas en el panel. Se guarda en otra tabla
  // (tournament_individual_registrations, migración 20261207100100) y la
  // cuota solo se paga en el club: el pago con tarjeta cobra la de una pareja.
  const individual = esInscripcionIndividual(tournament?.config);
  // AMERICANO (7/12/2026): también individual, pero las parejas cambian en
  // cada ronda (utils/americano.js). NO se pide la disponibilidad ni hay
  // máximo de horas: las rondas van seguidas, a la hora y en las pistas que
  // pone el club. Se envía unavailable_times vacío (la base de datos lo acepta).
  const americano = esAmericano(tournament?.config);

  // MÁXIMO DE HORAS «NO PUEDE» (7/12/2026): el admin puede limitar cuántas
  // horas marca una pareja como «no podemos jugar». Si marca más, no puede
  // inscribirse en el torneo. Vacío o menor que 1 = sin límite. La base de
  // datos lo vuelve a comprobar (error PM422, ver utils/limiteHoras.js).
  // En un americano no hay máximo (no se marcan horas).
  const maxNoPuede = americano ? null : maxHorasNoPuede(tournament?.config);
  // Horas «no puede» que se guardarían de verdad: las celdas marcadas dentro
  // del horario de cada día, contadas igual que al montar unavailable_times.
  // En un americano, 0 aunque quede algo marcado de antes (si el club lo ha
  // cambiado a americano con el formulario abierto): no se envía.
  const horasNoPuede = !americano && availChoice === 'some'
    ? activeDays.reduce((n, day) => n + getHoursForDay(day).filter(h => gridBlockedSlots.has(`${day} ${h}`)).length, 0)
    : 0;
  const pasaDelMaximo = maxNoPuede != null && horasNoPuede > maxNoPuede;

  const handleSubmit = async (e) => {
    e.preventDefault();
    // Anti doble-click DURO: lock + setLoading se ponen ANTES de cualquier
    // operación asíncrona (incluido el check de duplicados). Antes el lock
    // se ponía después del await del SELECT de duplicados, y entre el click
    // y ese momento entraban hasta 7 inscripciones en el mismo segundo.
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setLoading(true);

    // Helper: si una validación síncrona o el check de duplicados rechaza
    // la inscripción, hay que liberar el lock para que el usuario pueda
    // corregir y volver a darle.
    const releaseLock = () => {
      submitLockRef.current = false;
      setLoading(false);
    };

    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const e1 = (p1Email || '').trim();
    const e2 = (p2Email || '').trim();
    if (individual) {
      // Un solo jugador: nombre, teléfono y correo obligatorios (el correo es
      // por donde se entera de la inscripción y del cuadro con su pareja).
      if (!p1Name || !cat) {
        toast('Introduce tu nombre y la categoría.');
        return releaseLock();
      }
      if (!p1Phone) {
        toast('El teléfono es obligatorio.');
        return releaseLock();
      }
      if (!e1) {
        toast('Indica tu correo. Lo necesitamos para avisarte de la inscripción y del cuadro.');
        return releaseLock();
      }
      if (!emailRe.test(e1)) { toast('El correo no es válido.', 'error'); return releaseLock(); }
      if (giftIsShirt && !p1Size) {
        toast('Indica tu talla de camiseta.');
        return releaseLock();
      }
    } else {
      if (!p1Name || !p2Name || !cat) {
        toast('Introduce el nombre de ambos jugadores y la categoría.');
        return releaseLock();
      }
      if (!p1Phone || !p2Phone) {
        toast('El teléfono de ambos jugadores es obligatorio.');
        return releaseLock();
      }
      // Mínimo un correo válido en la pareja para poder enviar la confirmación
      // del admin. Da igual si es del J1 o del J2; si están los dos, mejor.
      if (!e1 && !e2) {
        toast('Indica al menos un correo (de J1 o J2). Lo necesitamos para avisaros cuando el club confirme la pareja.');
        return releaseLock();
      }
      if (e1 && !emailRe.test(e1)) { toast('El correo del Jugador 1 no es válido.', 'error'); return releaseLock(); }
      if (e2 && !emailRe.test(e2)) { toast('El correo del Jugador 2 no es válido.', 'error'); return releaseLock(); }
      if (giftIsShirt && (!p1Size || !p2Size)) {
        toast('Indica la talla de camiseta de cada jugador.');
        return releaseLock();
      }
    }
    // La disponibilidad es obligatoria: o «a cualquier hora» o la rejilla con
    // al menos una hora marcada. Si no, el programador trabaja a ciegas.
    // Menos en un americano, que no la pide (ni se pinta la sección): ahí
    // pasaDelMaximo siempre es false (sin horas ni máximo).
    const irADisponibilidad = () => {
      try { availSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch { /* sin scroll */ }
    };
    if (!americano && !availChoice) {
      toast(individual
        ? 'Indica tu disponibilidad: «Puedo jugar a cualquier hora» o marca las horas en las que NO puedes.'
        : 'Indica vuestra disponibilidad: «Podemos jugar a cualquier hora» o marcad las horas en las que NO podéis.', 'error');
      irADisponibilidad();
      return releaseLock();
    }
    if (!americano && availChoice === 'some' && gridBlockedSlots.size === 0) {
      toast(individual
        ? 'Marca en la rejilla al menos una hora en la que NO puedes jugar, o elige «Puedo jugar a cualquier hora».'
        : 'Marcad en la rejilla al menos una hora en la que NO podéis jugar, o elegid «Podemos jugar a cualquier hora».', 'error');
      irADisponibilidad();
      return releaseLock();
    }
    if (pasaDelMaximo) {
      toast(textoPasaDelMaximo(horasNoPuede, maxNoPuede, individual), 'error', 9000);
      irADisponibilidad();
      return releaseLock();
    }
    // Normalización a Title Case para evitar variantes "JUAN" / "juan" / "Juan"
    // que ensucian el cuadro y rompen la detección de duplicados.
    const p1NameNorm = toTitleCase(p1Name);
    const p2NameNorm = toTitleCase(p2Name);
    // El jugador suelto se apunta a una sola categoría (si quiere dos, se
    // apunta dos veces).
    const finalCategory = !individual && dualCategory && cat2 && cat2 !== cat ? `${cat} y ${cat2}` : cat;

    // Re-comprobamos el plazo contra la BBDD justo antes de insertar: una
    // pestaña abierta antes del cierre (manual, por fecha o por publicar el
    // cuadro) no debe poder inscribirse después. Si la consulta falla
    // seguimos con lo ya cargado; la policy de INSERT vuelve a comprobarlo.
    // (Aquí había un SELECT a tournament_registrations para detectar parejas
    // duplicadas, pero los jugadores no tienen policy SELECT y siempre
    // devolvía vacío; el duplicado se detecta ahora por el error 23505 del
    // INSERT gracias al índice único de la migración 20260824110000.)
    try {
      const { data: fresh } = await supabase
        .from('tournaments')
        .select('status, config')
        .eq('id', id)
        .single();
      if (fresh) {
        const cfg = fresh.config || {};
        const closedNow = fresh.status !== 'open'
          || cfg.registrationClosed === true
          || cfg.bracketPublished === true
          || (!!cfg.registrationDeadline && serverNowMs() > deadlineMs(cfg.registrationDeadline, cfg.registrationDeadlineTime || '23:59'));
        if (closedNow) {
          toast('El plazo de inscripción ha finalizado.', 'error');
          // Forzamos la vista "Inscripción Cerrada" con lo que dice la BBDD.
          setTournament(t => (t ? { ...t, config: { ...t.config, ...cfg, registrationClosed: true } } : t));
          return releaseLock();
        }
        // El club ha podido cambiar el tipo de inscripción (parejas ↔
        // individual) con el formulario abierto: se enseña el de ahora y se
        // pide repasar, porque cambian los datos que hacen falta. Se trae
        // también mixingFormat, por si ahora es un americano.
        const textoAhoraAmericano = 'El club ha cambiado este torneo a americano: te apuntas tú solo y en cada ronda juegas con un compañero distinto. Revisa el formulario y vuelve a enviarlo.';
        if (esInscripcionIndividual(cfg) !== individual) {
          setTournament(t => (t ? { ...t, config: { ...t.config, registrationMode: cfg.registrationMode ?? null, mixingFormat: cfg.mixingFormat ?? null } } : t));
          toast(esAmericano(cfg)
            ? textoAhoraAmericano
            : esInscripcionIndividual(cfg)
              ? 'El club ha cambiado este torneo a inscripción individual: cada jugador se apunta solo. Revisa el formulario y vuelve a enviarlo.'
              : 'El club ha cambiado este torneo a inscripción por parejas. Revisa el formulario y vuelve a enviarlo.', 'info', 9000);
          return releaseLock();
        }
        // Lo mismo si, siendo individual, pasa a americano o deja de serlo:
        // el americano no pide la disponibilidad y el otro sí (sin esto, se
        // apuntaría «a cualquier hora» sin haberlo dicho).
        if (esAmericano(cfg) !== americano) {
          setTournament(t => (t ? { ...t, config: { ...t.config, mixingFormat: cfg.mixingFormat ?? null } } : t));
          toast(esAmericano(cfg)
            ? textoAhoraAmericano
            : 'El club ha cambiado el formato de este torneo: ahora el club forma las parejas y hay que indicar tu disponibilidad. Revisa el formulario y vuelve a enviarlo.', 'info', 9000);
          return releaseLock();
        }
        // El admin ha podido poner o cambiar el máximo de horas «no puede»
        // con el formulario abierto: se enseña el de ahora y se mira con él.
        // En un americano no hay máximo (y aquí ya se sabe que sigue siéndolo).
        const maxAhora = americano ? null : maxHorasNoPuede(cfg);
        if (maxAhora !== maxNoPuede) {
          setTournament(t => (t ? { ...t, config: { ...t.config, maxUnavailableHours: cfg.maxUnavailableHours ?? null } } : t));
        }
        if (maxAhora != null && horasNoPuede > maxAhora) {
          toast(textoPasaDelMaximo(horasNoPuede, maxAhora, individual), 'error', 9000);
          irADisponibilidad();
          return releaseLock();
        }
      }
    } catch (chkErr) {
      console.warn('No se pudo re-comprobar el plazo antes de inscribir:', chkErr);
    }

    // Convert grid to unavailable_times array («a cualquier hora» = sin bloqueos).
    // En un americano, siempre la lista vacía: no se pide la disponibilidad
    // y no se manda nada de lo que pudiera quedar marcado de antes.
    const byDay = {};
    (americano || availChoice === 'all' ? [] : activeDays).forEach(day => {
      const blocked = getHoursForDay(day).filter(h => gridBlockedSlots.has(`${day} ${h}`));
      if (blocked.length > 0) byDay[day] = blocked;
    });
    const unavailableTimes = Object.entries(byDay).map(([day, hours]) => ({
      id: `${day}-${Date.now()}`,
      day,
      label: `${day}: ${hoursToRanges(hours).join(', ')}`,
      slots: hours.map(h => `${day} ${h}`),
    }));

    const paymentStatus = feeEnabled && feeAmount > 0 ? 'pending' : 'not_required';
    const totalFee = feeEnabled && feeAmount > 0 ? feeAmount * 2 : 0; // por pareja = 2 jugadores
    // Método elegido por el jugador (solo si hay fee): 'card' o 'club'. El
    // jugador suelto solo paga en el club: nunca va a la pasarela.
    const chosenMethod = (feeEnabled && feeAmount > 0) ? (individual ? 'club' : paymentChoice) : null;

    // Generamos el UUID en el cliente para no necesitar SELECT después del
    // INSERT (los clientes no-admin no tienen policy SELECT sobre la tabla).
    // Si no hay crypto.randomUUID (navegadores/WebView antiguos) generamos un
    // UUID v4 válido con getRandomValues: un id "r_<ts>_<azar>" no es UUID y
    // rompía el INSERT en la columna uuid.
    const genUuidV4 = () => {
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40; // versión 4
      b[8] = (b[8] & 0x3f) | 0x80; // variante 10xx
      const h = [...b].map(x => x.toString(16).padStart(2, '0'));
      return `${h[0]}${h[1]}${h[2]}${h[3]}-${h[4]}${h[5]}-${h[6]}${h[7]}-${h[8]}${h[9]}-${h[10]}${h[11]}${h[12]}${h[13]}${h[14]}${h[15]}`;
    };
    const registrationId = (crypto.randomUUID && crypto.randomUUID()) || genUuidV4();

    // El jugador suelto va a su tabla (sin jugador 2 ni pago con tarjeta).
    // Sin `id`: lo pone la base de datos y no hace falta para nada después.
    const { error: insError } = individual
      ? await supabase
        .from('tournament_individual_registrations')
        .insert({
          tournament_id: id,
          category: finalCategory,
          player1_name: p1NameNorm,
          player1_email: e1,
          player1_phone: p1Phone,
          player1_shirt_size: giftIsShirt ? (p1Size || null) : null,
          unavailable_times: unavailableTimes,
          payment_status: paymentStatus,
          payment_method: chosenMethod, // 'club' | null
        })
      : await supabase
        .from('tournament_registrations')
        .insert({
          id: registrationId,
          tournament_id: id,
          category: finalCategory,
          player1_name: p1NameNorm,
          player1_email: p1Email,
          player1_phone: p1Phone,
          player2_name: p2NameNorm,
          player2_email: p2Email,
          player2_phone: p2Phone,
          unavailable_times: unavailableTimes,
          player1_shirt_size: giftIsShirt ? (p1Size || null) : null,
          player2_shirt_size: giftIsShirt ? (p2Size || null) : null,
          payment_status: paymentStatus,
          payment_method: chosenMethod, // 'card' | 'club' | null
          amount_paid: null,
        });

    if (insError) {
      const insMsg = String(insError.message || '');
      // 23505 = unique_violation: la misma pareja ya está inscrita en esa
      // categoría (índice único uq_tournament_registrations_pareja_categoria,
      // migración 20260824110000: mismo torneo + misma categoría + nombres
      // normalizados sin importar el orden J1/J2). Para los sueltos, el mismo
      // nombre en la misma categoría (uq_tir_jugador_categoria).
      if (insError.code === '23505') {
        toast(individual
          ? 'Ya hay un jugador con ese nombre inscrito en esta categoría. Si crees que es un error, contacta con el club.'
          : 'Esta pareja ya está inscrita en esa categoría. Si crees que es un error, contacta con el club.', 'error');
      } else if (insError.code === 'PM422' || insError.hint === 'DEMASIADAS_HORAS') {
        // Regla de la base de datos (20261207100000): más horas «no puede»
        // que el máximo del torneo. El mensaje ya viene en español.
        toast(insMsg || (individual
          ? 'Has marcado más horas en las que no puedes jugar de las que admite este torneo.'
          : 'Habéis marcado más horas en las que no podéis jugar de las que admite este torneo.'), 'error', 9000);
        irADisponibilidad();
        // Se trae el máximo de ahora para que el contador lo enseñe.
        supabase.from('tournaments').select('config').eq('id', id).single()
          .then(({ data }) => {
            if (data?.config) setTournament(t => (t ? { ...t, config: { ...t.config, maxUnavailableHours: data.config.maxUnavailableHours ?? null } } : t));
          }, () => { /* se queda el que había */ });
      } else if (insError.hint === 'DISPONIBILIDAD_NO_VALIDA') {
        // Regla de la base de datos (20261207100000): la lista de horas «no
        // puede» no tiene la forma de siempre. Esta página siempre la manda
        // bien; si pasara, el mensaje ya viene en español.
        toast(insMsg || 'La disponibilidad enviada no es válida. Vuelve a cargar la página e inténtalo de nuevo.', 'error', 9000);
      } else if (insError.code === '42501' || /row-level security/i.test(insMsg)) {
        // La policy de INSERT (torneo_admite_inscripciones) ha dicho que no:
        // el torneo cerró, venció el plazo o se publicó el cuadro mientras el
        // jugador rellenaba el formulario. Decirle "vuelve a intentarlo" aquí
        // le engaña: enseñamos la vista de inscripción cerrada.
        // En la tabla de los sueltos la regla pide además que el torneo siga
        // siendo individual: si el club lo acaba de pasar a parejas, se dice eso.
        let cambioDeTipo = false;
        if (individual) {
          try {
            const { data: f } = await supabase.from('tournaments').select('config').eq('id', id).single();
            if (f?.config && !esInscripcionIndividual(f.config)) {
              cambioDeTipo = true;
              setTournament(t => (t ? { ...t, config: { ...t.config, registrationMode: f.config.registrationMode ?? null } } : t));
              toast('El club ha cambiado este torneo a inscripción por parejas. Revisa el formulario y vuelve a enviarlo.', 'info', 9000);
            }
          } catch { /* se trata como cerrado */ }
        }
        if (!cambioDeTipo) {
          toast('Las inscripciones de este torneo están cerradas.', 'error');
          setTournament(t => (t ? { ...t, config: { ...t.config, registrationClosed: true } } : t));
        }
      } else {
        toast('Hubo un error al registrarte. Vuelve a intentarlo.', 'error');
      }
      console.error(insError);
      setLoading(false);
      submitLockRef.current = false; // permitir reintento
      return;
    }

    // El aviso al club por correo lo envía un trigger de BBDD al insertar la
    // fila (migración admin_notify_on_registration). No se llama desde aquí:
    // hacerlo también duplicaba el correo al club en cada inscripción.

    // Si el jugador eligió tarjeta va SIEMPRE al TPV. Antes se saltaba cuando
    // el pago no era "obligatorio" y el jugador creía haber pagado sin pagar.
    // Si eligió "Pago en el club" (chosenMethod === 'club') la inscripción
    // queda como 'pending' y será el admin quien marque el pago como recibido.
    if (totalFee > 0 && chosenMethod === 'card') {
      try {
        writeStoredRetry(id, { registrationId, totalFee });
        await redirectToRedsys(registrationId, totalFee);
        return; // el navegador navegará al TPV
      } catch (e) {
        console.error('Error iniciando pago:', e);
        toast('No se pudo conectar con la pasarela de pago. Tu inscripción quedó como pendiente; el club te indicará cómo pagar.', 'error');
        setSuccess(true);
        setLoading(false);
        return;
      }
    }

    setSuccess(true);
    setLoading(false);
  };

  const redirectToRedsys = async (registrationId, amount) => {
    const rutaOk = `/torneos/${id}?inscripcion=ok`;
    // Llevamos el id de inscripción y el importe en la URL de vuelta: si el
    // storage se pierde (recarga, pestaña descartada), "Reintentar pago" se
    // reconstruye desde aquí al volver del TPV.
    const rutaKo = `/torneos/${id}?inscripcion=fallo&reg=${registrationId}&imp=${amount}`;
    const { successUrl, failUrl } = urlsVueltaRedsys(rutaOk, rutaKo);
    const notifyUrl  = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/redsys-notify`;

    const res = await supabase.functions.invoke('redsys-create', {
      body: {
        kind: 'tournament',
        registrationId,
        tournamentName: tournament?.name || 'Torneo',
        amount,
        successUrl,
        failUrl,
        notifyUrl,
        paymentMethod: 'card',
      },
    });
    if (res.error || !res.data || res.data.error) {
      throw new Error(res.error?.message || res.data?.error || 'Pasarela no disponible');
    }
    const data = res.data;

    // Web/Android: form POST a Redsys. iPhone: hoja de pago dentro de la app.
    await enviarARedsys(data, {
      rutaOk,
      rutaKo,
      // Los jugadores no pueden leer las inscripciones (RLS). redsys-create no
      // escribe nada y responde «ya está pagada» si el aviso de Redsys ya la
      // confirmó: lo usamos como comprobación (no se envía nada a Redsys).
      comprobarPagado: async () => {
        const r = await supabase.functions.invoke('redsys-create', {
          body: { kind: 'tournament', registrationId, tournamentName: tournament?.name || 'Torneo', amount, successUrl, failUrl, notifyUrl, paymentMethod: 'card' },
        });
        return /ya est[aá] pagada/i.test(r.data?.error || '');
      },
    });
  };

  // Reintento del pago tras volver del TPV con ?inscripcion=fallo. Reusa el
  // registrationId guardado antes del primer intento: redsys-create genera un
  // orderId nuevo por llamada y redsys-notify pasa la fila de 'failed' a 'paid'.
  const handleRetryPayment = async () => {
    const stored = readStoredRetry(id);
    if (!stored?.registrationId || !(stored.totalFee > 0)) return;
    setRetrying(true);
    try {
      await redirectToRedsys(stored.registrationId, stored.totalFee);
    } catch (e) {
      console.error('Error reintentando pago:', e);
      toast('No se pudo conectar con la pasarela de pago. Contacta con el club para abonar la cuota.', 'error');
      setRetrying(false);
    }
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: '40px', height: '40px', border: '3px solid #E2E8F0', borderTopColor: '#0F172A', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
        <style>{`@keyframes spin { 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#F8FAFC' }}>
        <div style={{ backgroundColor: 'white', padding: '3rem', borderRadius: '1.5rem', textAlign: 'center', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}>
          <span style={{ fontSize: '3rem', display: 'block', marginBottom: '1rem' }}>😢</span>
          <h1 style={{ margin: '0 0 1rem', fontSize: '1.5rem', fontWeight: 800 }}>Ups...</h1>
          <p style={{ color: '#64748B' }}>{error}</p>
          <button onClick={() => navigate('/')} style={{ marginTop: '1.5rem', padding: '0.75rem 1.5rem', backgroundColor: '#0F172A', color: 'white', border: 'none', borderRadius: '0.75rem', fontWeight: 600, cursor: 'pointer' }}>
            Volver a Padel Medina
          </button>
        </div>
      </div>
    );
  }

  // Vuelve al formulario limpio para inscribir a OTRA pareja. Borra los
  // marcadores (ok/retry van por torneo, no por inscripción), importante en un
  // móvil o tablet compartidos del club: sin esto, esa pantalla se quedaba 24h.
  const hacerOtraInscripcion = () => {
    clearStoredRetry(id);
    try { localStorage.removeItem(okKey(id)); } catch { /* ignore */ }
    setPayScreen(null);
    setSuccess(false);
    window.location.href = `/torneos/${id}`;
  };

  // Vuelta del TPV con pago fallido/cancelado: la fila ya existe ('failed'),
  // así que NO mostramos el formulario (evita una segunda inscripción).
  if (payScreen === 'fallo') {
    const canRetry = !!readStoredRetry(id)?.registrationId;
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FEF2F2' }}>
        <div style={{ backgroundColor: 'white', padding: '3rem', borderRadius: '1.5rem', textAlign: 'center', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)', maxWidth: '440px' }}>
          <div style={{ width: '64px', height: '64px', backgroundColor: '#FEE2E2', color: '#DC2626', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1.5rem', fontSize: '2rem' }}>✕</div>
          <h1 style={{ margin: '0 0 0.5rem', fontSize: '1.5rem', fontWeight: 900, color: '#0F172A' }}>Pago no completado</h1>
          <p style={{ color: '#475569', marginBottom: '1rem', lineHeight: '1.5' }}>
            El pago no se ha completado, pero <strong>vuestra inscripción ya está registrada</strong> como pendiente. No hace falta inscribirse otra vez.
          </p>
          <p style={{ color: '#64748B', fontSize: '0.9rem', marginBottom: '2rem', lineHeight: '1.5' }}>
            {canRetry
              ? 'Puedes reintentar el pago ahora o abonar la cuota en el club.'
              : 'Pasa por el club para abonar la cuota o escríbenos a padelmedina@hotmail.com.'}
          </p>
          {canRetry && (
            <button onClick={handleRetryPayment} disabled={retrying} style={{ width: '100%', padding: '0.875rem', backgroundColor: '#15803D', color: 'white', border: 'none', borderRadius: '0.75rem', fontWeight: 700, cursor: retrying ? 'not-allowed' : 'pointer', fontSize: '1rem', marginBottom: '0.75rem' }}>
              {retrying ? 'Conectando con la pasarela...' : 'Reintentar pago'}
            </button>
          )}
          <button onClick={hacerOtraInscripcion} style={{ width: '100%', padding: '0.875rem', backgroundColor: 'transparent', color: '#15803D', border: '1.5px solid #BBF7D0', borderRadius: '0.75rem', fontWeight: 700, cursor: 'pointer', fontSize: '1rem', marginBottom: '0.75rem' }}>
            Inscribir a otra pareja
          </button>
          <button onClick={() => navigate('/')} style={{ width: '100%', padding: '0.875rem', backgroundColor: '#0F172A', color: 'white', border: 'none', borderRadius: '0.75rem', fontWeight: 700, cursor: 'pointer', fontSize: '1rem' }}>
            Ir a Padel Medina
          </button>
        </div>
      </div>
    );
  }

  // Inscripción guardada (o vuelta del TPV con pago OK: ?inscripcion=ok).
  if (success || payScreen === 'ok') {
    const paid = payScreen === 'ok';
    // Jugador suelto (mixing): nunca pasa por la pasarela.
    const suelto = individual && !paid;
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: paid ? '#F0FDF4' : '#FFFBEB' }}>
        <div style={{ backgroundColor: 'white', padding: '3rem', borderRadius: '1.5rem', textAlign: 'center', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)', maxWidth: '440px' }}>
          <div style={{ width: '64px', height: '64px', backgroundColor: paid ? '#DCFCE7' : '#FEF3C7', color: paid ? '#15803D' : '#B45309', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1.5rem', fontSize: '2rem' }}>{paid ? '✓' : '⏳'}</div>
          <h1 style={{ margin: '0 0 0.5rem', fontSize: '1.5rem', fontWeight: 900, color: '#0F172A' }}>{paid ? 'Pago recibido' : 'Inscripción recibida'}</h1>
          <p style={{ color: '#475569', marginBottom: '1rem', lineHeight: '1.5' }}>
            {paid
              ? <>El pago se ha realizado correctamente. La inscripción queda <strong>pendiente de confirmación</strong> por parte del club.</>
              : suelto
                // En un americano no hay pareja fija: cada ronda, otro compañero.
                ? (americano
                  ? <>Ya estás apuntado. <strong>En cada ronda jugarás con un compañero distinto</strong> y contra rivales distintos.</>
                  : <>Ya estás apuntado. <strong>El club formará las parejas</strong> con los jugadores inscritos.</>)
                : <>Tu inscripción está <strong>pendiente de confirmación</strong> por parte del club.</>}
          </p>
          <p style={{ color: '#64748B', fontSize: '0.9rem', marginBottom: '2rem', lineHeight: '1.5' }}>
            {suelto
              ? (americano
                ? 'Cuando se publique el cuadro te avisaremos por correo y en él verás con quién juegas cada ronda, contra quién y a qué hora.'
                : 'Cuando se publique el cuadro te avisaremos por correo y en él verás tu pareja y los horarios de tus partidos.')
              : 'Recibiréis un correo cuando validemos que la pareja encaja en la categoría seleccionada.'}
          </p>
          <button onClick={hacerOtraInscripcion} style={{ width: '100%', padding: '0.875rem', backgroundColor: 'transparent', color: '#15803D', border: '1.5px solid #BBF7D0', borderRadius: '0.75rem', fontWeight: 700, cursor: 'pointer', fontSize: '1rem', marginBottom: '0.75rem' }}>
            {suelto ? 'Inscribir a otro jugador' : 'Inscribir a otra pareja'}
          </button>
          <button onClick={() => navigate('/')} style={{ width: '100%', padding: '0.875rem', backgroundColor: '#0F172A', color: 'white', border: 'none', borderRadius: '0.75rem', fontWeight: 700, cursor: 'pointer', fontSize: '1rem' }}>
            Ir a Padel Medina
          </button>
        </div>
      </div>
    );
  }

  const categories = tournament.config.categories.split(',').map(c => c.trim()).filter(Boolean);

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#F8FAFC', padding: 'clamp(1rem, 4vw, 2rem) 1rem' }} onMouseUp={() => setGridDragging(false)}>
      <style>{`@media (max-width: 480px) { .treg-main { padding: 1.25rem !important; border-radius: 1rem !important; } .treg-title { font-size: 1.5rem !important; } }`}</style>
      <div style={{ maxWidth: '640px', margin: '0 auto 0.75rem' }}>
        <button onClick={() => (window.history.length <= 1 ? navigate('/') : navigate(-1))} style={{ background: 'none', border: 'none', color: '#1B3A6E', fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.875rem', padding: 0, transition: 'opacity 0.15s' }}
          onMouseOver={e => e.currentTarget.style.opacity = '0.7'}
          onMouseOut={e => e.currentTarget.style.opacity = '1'}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
          </svg>
          Volver
        </button>
      </div>
      <main className="treg-main" style={{ maxWidth: '640px', margin: '0 auto', backgroundColor: 'white', padding: '2rem', borderRadius: '1.5rem', boxShadow: '0 10px 25px -5px rgba(0,0,0,0.05)' }}>

        {/* Aviso del club (config.avisoPublico): lo ve cualquiera que entre al torneo. */}
        {typeof tournament.config.avisoPublico === 'string' && tournament.config.avisoPublico.trim() && (
          <div role="status" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '1rem 1.1rem', marginBottom: '1.5rem', backgroundColor: '#FFFBEB', border: '1.5px solid #FCD34D', borderRadius: '1rem', color: '#78350F' }}>
            <span aria-hidden="true" style={{ fontSize: '1.4rem', lineHeight: 1 }}>⚠️</span>
            <div>
              <p style={{ margin: 0, fontWeight: 800, fontSize: '0.95rem' }}>Aviso del club</p>
              <p style={{ margin: '0.25rem 0 0', fontSize: '0.95rem', lineHeight: 1.5, whiteSpace: 'pre-line' }}>{tournament.config.avisoPublico.trim()}</p>
            </div>
          </div>
        )}

        <div style={{ textAlign: 'center', marginBottom: '2.5rem' }}>
          {tournament.config.posterUrl && (
            <img src={tournament.config.posterUrl} alt={`Cartel: ${tournament.name}`} style={{ display: 'block', width: '100%', maxHeight: '75vh', objectFit: 'contain', borderRadius: '1rem', marginBottom: '1.25rem', backgroundColor: '#F8FAFC' }} />
          )}
          <div style={{ display: 'inline-block', padding: '0.5rem 1rem', backgroundColor: deadlinePassed ? '#FEE2E2' : '#EFF6FF', color: deadlinePassed ? '#DC2626' : '#2563EB', fontWeight: 800, borderRadius: '2rem', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '1rem' }}>
            {deadlinePassed ? 'Inscripción Cerrada' : 'Inscripción Abierta'}
          </div>
          <h1 className="treg-title" style={{ margin: '0 0 0.5rem', fontSize: '2rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.03em' }}>
            {tournament.name}
          </h1>
          {tournament.config.startDate && tournament.config.endDate && (
            <p style={{ margin: '0.25rem 0 0', color: '#475569', fontWeight: 700, fontSize: '0.95rem' }}>
              {fmtDateDisplay(tournament.config.startDate)} — {fmtDateDisplay(tournament.config.endDate)}
            </p>
          )}
          {tournament.config.registrationDeadline && (
            <p style={{ margin: '0.5rem 0 0', color: deadlinePassed ? '#DC2626' : '#92400E', fontWeight: 600, fontSize: '0.82rem', backgroundColor: deadlinePassed ? '#FEE2E2' : '#FFFBEB', display: 'inline-block', padding: '0.3rem 0.75rem', borderRadius: '2rem' }}>
              Plazo: {fmtDateDisplay(tournament.config.registrationDeadline)}
              {tournament.config.registrationDeadlineTime && tournament.config.registrationDeadlineTime !== '23:59' ? ` a las ${tournament.config.registrationDeadlineTime}` : ''}
              {deadlinePassed ? ' · CERRADO' : ''}
            </p>
          )}
          {!deadlinePassed && (
            <p style={{ margin: '0.75rem 0 0', color: '#64748B', fontWeight: 500 }}>
              {individual
                ? 'Rellena tus datos para apuntarte al torneo.'
                : 'Rellena los datos de tu pareja para apuntaros al torneo.'}
            </p>
          )}
          {!deadlinePassed && individual && !americano && (
            <p data-aviso-individual style={{ margin: '0.75rem auto 0', maxWidth: '30rem', color: '#1E3A8A', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '0.75rem', padding: '0.6rem 0.9rem', fontSize: '0.85rem', fontWeight: 600, lineHeight: 1.5 }}>
              🔀 Inscripción individual: te apuntas tú solo y el club forma las parejas con los jugadores inscritos.
            </p>
          )}
          {/* En un americano el club no forma parejas fijas: cambian en cada ronda. */}
          {!deadlinePassed && americano && (
            <p data-aviso-americano style={{ margin: '0.75rem auto 0', maxWidth: '30rem', color: '#1E3A8A', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '0.75rem', padding: '0.6rem 0.9rem', fontSize: '0.85rem', fontWeight: 600, lineHeight: 1.5 }}>
              🎾 Americano: te apuntas tú solo. En cada ronda juegas con un compañero distinto y contra rivales distintos. Cada juego que gana tu pareja suma para ti, y gana quien más juegos sume.
            </p>
          )}
        </div>

        {deadlinePassed && (
          <div style={{ textAlign: 'center', padding: '2rem', backgroundColor: '#FEF2F2', borderRadius: '1rem', border: '1px solid #FECACA', marginBottom: '1rem' }}>
            <div style={{ width: '52px', height: '52px', borderRadius: '50%', backgroundColor: '#FECACA', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#DC2626" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
              </svg>
            </div>
            <p style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#DC2626' }}>El plazo de inscripción ha finalizado.</p>
            <p style={{ margin: '0.5rem 0 0', color: '#7F1D1D', fontSize: '0.9rem' }}>Contacta con el club en padelmedina@hotmail.com para más información.</p>
          </div>
        )}
        <form onSubmit={handleSubmit} style={{ display: deadlinePassed ? 'none' : 'flex', flexDirection: 'column', gap: '2rem' }}>

          {/* 1 — Categoría */}
          <section>
            <h2 style={stepStyle}>
              <Num>1</Num> Categoría
            </h2>
            <select value={cat} onChange={e => { setCat(e.target.value); setCat2(''); }} style={selectStyle} required>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {categories.length > 1 && !individual && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginTop: '0.75rem', cursor: 'pointer', fontSize: '0.9rem', color: '#475569', fontWeight: 600 }}>
                <input type="checkbox" checked={dualCategory} onChange={e => { setDualCategory(e.target.checked); if (!e.target.checked) setCat2(''); }} style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#F97316' }} />
                ¿Participáis también en otra categoría?
              </label>
            )}
            {dualCategory && !individual && (
              <div style={{ marginTop: '0.5rem' }}>
                <p style={{ margin: '0 0 0.4rem', fontSize: '0.78rem', color: '#92400E', fontWeight: 600 }}>Segunda categoría:</p>
                <select value={cat2} onChange={e => setCat2(e.target.value)} style={selectStyle} required={dualCategory}>
                  <option value="">-- Selecciona --</option>
                  {categories.filter(c => c !== cat).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            )}
          </section>

          {/* 2 — Jugadores */}
          <section>
            <h2 style={stepStyle}>
              <Num>2</Num> {individual ? 'Tus datos' : 'Jugadores'}
            </h2>
            {individual ? (
              /* Jugador suelto: un solo jugador, con el correo obligatorio. Los
                 campos del jugador 2 no se pintan (ocultos con `required`
                 pararían el envío sin decir nada). */
              <div data-tus-datos style={{ border: '1.5px solid #E2E8F0', borderRadius: '1rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <input type="text" required placeholder="Nombre completo *" autoComplete="name" value={p1Name} onChange={e => setP1Name(e.target.value)} style={inputStyle} />
                <input type="email" required placeholder="Correo *" autoComplete="email" value={p1Email} onChange={e => setP1Email(e.target.value)} style={inputStyle} />
                <input type="tel" required placeholder="Teléfono *" autoComplete="tel" value={p1Phone} onChange={e => setP1Phone(e.target.value)} style={inputStyle} />
                {giftIsShirt && (
                  <select required value={p1Size} onChange={e => setP1Size(e.target.value)} style={{ ...inputStyle, cursor: 'pointer', backgroundColor: '#F0F9FF' }}>
                    <option value="">Talla camiseta *</option>
                    {['XS','S','M','L','XL','XXL'].map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                )}
              </div>
            ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              {/* Jugador 1 */}
              <div style={{ border: '1.5px solid #E2E8F0', borderRadius: '1rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <p style={{ margin: 0, fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Jugador 1</p>
                <input type="text" required placeholder="Nombre completo" value={p1Name} onChange={e => setP1Name(e.target.value)} style={inputStyle} />
                <input type="email" placeholder="Correo" value={p1Email} onChange={e => setP1Email(e.target.value)} style={inputStyle} />
                <input type="tel" required placeholder="Teléfono *" value={p1Phone} onChange={e => setP1Phone(e.target.value)} style={inputStyle} />
                {giftIsShirt && (
                  <select required value={p1Size} onChange={e => setP1Size(e.target.value)} style={{ ...inputStyle, cursor: 'pointer', backgroundColor: '#F0F9FF' }}>
                    <option value="">Talla camiseta *</option>
                    {['XS','S','M','L','XL','XXL'].map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                )}
              </div>
              {/* Jugador 2 */}
              <div style={{ border: '1.5px solid #E2E8F0', borderRadius: '1rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <p style={{ margin: 0, fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Jugador 2</p>
                <input type="text" required placeholder="Nombre completo" value={p2Name} onChange={e => setP2Name(e.target.value)} style={inputStyle} />
                <input type="email" placeholder="Correo" value={p2Email} onChange={e => setP2Email(e.target.value)} style={inputStyle} />
                <input type="tel" required placeholder="Teléfono *" value={p2Phone} onChange={e => setP2Phone(e.target.value)} style={inputStyle} />
                {giftIsShirt && (
                  <select required value={p2Size} onChange={e => setP2Size(e.target.value)} style={{ ...inputStyle, cursor: 'pointer', backgroundColor: '#F0F9FF' }}>
                    <option value="">Talla camiseta *</option>
                    {['XS','S','M','L','XL','XXL'].map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                )}
              </div>
            </div>
            )}
            <p style={{ margin: '0.6rem 0 0', fontSize: '0.78rem', color: '#475569', fontWeight: 600 }}>
              {individual
                ? '📧 Te escribiremos a este correo para confirmar tu inscripción y avisarte cuando se publique el cuadro.'
                : '📧 Indica al menos un correo (J1 o J2). Lo usaremos para avisaros cuando el club valide la inscripción.'}
            </p>
            {giftIsShirt && (
              <p style={{ margin: '0.4rem 0 0', fontSize: '0.78rem', color: '#0369A1', fontWeight: 600 }}>
                {individual
                  ? '🎁 Este torneo regala camiseta a los inscritos. Indica tu talla.'
                  : '🎁 Este torneo regala camiseta a los inscritos. Indica la talla de cada jugador.'}
              </p>
            )}
            {feeEnabled && feeAmount > 0 && individual && (
              <div data-cuota-individual style={{ marginTop: '0.75rem', padding: '0.85rem 1rem', backgroundColor: '#F0FDF4', border: '1.5px solid #BBF7D0', borderRadius: '0.75rem' }}>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#15803D', fontWeight: 800 }}>
                  💳 Cuota de inscripción
                </p>
                <p style={{ margin: '0.3rem 0 0 0', fontSize: '0.78rem', color: '#166534', lineHeight: 1.5 }}>
                  <strong>{feeAmount.toFixed(2).replace('.', ',')} € por jugador</strong> · se paga en el club
                </p>
                <p style={{ margin: '0.55rem 0 0', fontSize: '0.74rem', color: '#166534', lineHeight: 1.4 }}>
                  Tu inscripción quedará como pendiente. Pasa por el club a abonar la cuota; el organizador la marcará como pagada al recibirla.
                </p>
              </div>
            )}
            {feeEnabled && feeAmount > 0 && !individual && (
              <div style={{ marginTop: '0.75rem', padding: '0.85rem 1rem', backgroundColor: '#F0FDF4', border: '1.5px solid #BBF7D0', borderRadius: '0.75rem' }}>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#15803D', fontWeight: 800 }}>
                  💳 Cuota de inscripción
                </p>
                <p style={{ margin: '0.3rem 0 0 0', fontSize: '0.78rem', color: '#166534', lineHeight: 1.5 }}>
                  {feeAmount.toFixed(2).replace('.', ',')} € por jugador · <strong>{(feeAmount * 2).toFixed(2).replace('.', ',')} € por pareja</strong>
                </p>

                {/* Selector de método de pago */}
                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.65rem 0.8rem', borderRadius: '0.625rem', border: `1.5px solid ${paymentChoice === 'card' ? '#15803D' : '#BBF7D0'}`, backgroundColor: paymentChoice === 'card' ? 'white' : '#F7FEE7', cursor: 'pointer', fontWeight: 700, color: '#0F172A', fontSize: '0.85rem' }}>
                    <input type="radio" name="paymentChoice" value="card" checked={paymentChoice === 'card'} onChange={() => setPaymentChoice('card')} style={{ accentColor: '#15803D' }} />
                    💳 Pagar ahora con tarjeta
                    <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: '#64748B', fontWeight: 600 }}>Pasarela segura</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.65rem 0.8rem', borderRadius: '0.625rem', border: `1.5px solid ${paymentChoice === 'club' ? '#15803D' : '#BBF7D0'}`, backgroundColor: paymentChoice === 'club' ? 'white' : '#F7FEE7', cursor: 'pointer', fontWeight: 700, color: '#0F172A', fontSize: '0.85rem' }}>
                    <input type="radio" name="paymentChoice" value="club" checked={paymentChoice === 'club'} onChange={() => setPaymentChoice('club')} style={{ accentColor: '#15803D' }} />
                    🏪 Pagar en el club
                    <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: '#64748B', fontWeight: 600 }}>Pendiente</span>
                  </label>
                </div>

                <p style={{ margin: '0.55rem 0 0', fontSize: '0.74rem', color: '#166534', lineHeight: 1.4 }}>
                  {paymentChoice === 'card'
                    ? 'Al pulsar "Inscribirse" se abrirá la pasarela de pago segura. Si falla, tu inscripción quedará como pendiente y el club te indicará cómo pagar.'
                    : 'Tu inscripción quedará como pendiente. Pasa por el club a abonar la cuota; el organizador la marcará como pagada al recibirla.'}
                </p>
              </div>
            )}
          </section>

          {/* 3 — Horarios no disponibles (en un americano no se piden: ni la
              rejilla, ni las dos opciones, ni el máximo de horas) */}
          {!americano && (
          <section ref={availSectionRef}>
            <h2 style={stepStyle}>
              <Num>3</Num> Disponibilidad
            </h2>

            {/* Obligatorio: una de las dos opciones (27/10/2026) */}
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.85rem', color: '#475569', lineHeight: 1.5 }}>
              <strong>Obligatorio.</strong> {individual
                ? 'El club organiza los partidos y las parejas con esto: elige una opción.'
                : 'El club organiza los partidos con esto: elegid una opción.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.6rem', marginBottom: '1rem' }}>
              {(individual
                ? [
                  { id: 'all', titulo: '✅ Puedo jugar a cualquier hora', detalle: 'Sin restricciones: no hace falta marcar nada.' },
                  { id: 'some', titulo: '⛔ Hay horas en las que NO puedo jugar', detalle: maxNoPuede != null ? `Marca en la rejilla las horas en las que no puedes (como máximo ${maxNoPuede}).` : 'Marca en la rejilla las horas en las que no puedes.' },
                ]
                : [
                  { id: 'all', titulo: '✅ Podemos jugar a cualquier hora', detalle: 'Sin restricciones: no hace falta marcar nada.' },
                  { id: 'some', titulo: '⛔ Hay horas en las que NO podemos jugar', detalle: maxNoPuede != null ? `Marcad en la rejilla las horas en las que no podéis (como máximo ${maxNoPuede}).` : 'Marcad en la rejilla las horas en las que no podéis.' },
                ]).map(op => {
                const activa = availChoice === op.id;
                return (
                  <button
                    key={op.id}
                    type="button"
                    data-avail={op.id}
                    aria-pressed={activa}
                    onClick={() => { setAvailChoice(op.id); if (op.id === 'all') setGridBlockedSlots(new Set()); }}
                    style={{ textAlign: 'left', padding: '0.8rem 1rem', borderRadius: '0.9rem', cursor: 'pointer', border: `2px solid ${activa ? '#0F172A' : '#E2E8F0'}`, backgroundColor: activa ? '#F1F5F9' : 'white', boxShadow: activa ? '0 0 0 3px rgba(15,23,42,0.08)' : 'none' }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: '#0F172A' }}>{op.titulo}</div>
                    <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: '0.15rem' }}>{op.detalle}</div>
                  </button>
                );
              })}
            </div>

            {availChoice === 'all' && (
              <p style={{ margin: 0, fontSize: '0.82rem', color: '#166534', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: '0.75rem', padding: '0.75rem 1rem', lineHeight: 1.5 }}>
                {individual
                  ? 'Perfecto: te podrán poner a cualquier hora del torneo.'
                  : 'Perfecto: os podrán poner a cualquier hora del torneo.'}
              </p>
            )}

            {availChoice === 'some' && (
              <>

            {/* Warning */}
            <div style={{ backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '0.75rem', padding: '0.75rem 1rem', marginBottom: '1rem' }}>
              <p style={{ margin: 0, fontSize: '0.82rem', color: '#92400E', lineHeight: 1.5 }}>
                Selecciona las celdas en las que {individual ? <strong>NO PUEDES JUGAR</strong> : <>la pareja <strong>NO PUEDE JUGAR</strong></>}. Puedes pulsar y arrastrar para marcar varias horas a la vez.
              </p>
              {maxNoPuede != null && (
                <p style={{ margin: '0.4rem 0 0', fontSize: '0.82rem', color: '#92400E', lineHeight: 1.5 }}>
                  En este torneo se pueden marcar como máximo <strong>{maxNoPuede} hora{maxNoPuede !== 1 ? 's' : ''}</strong>. Con más, no {individual ? 'te puedes' : 'os podéis'} inscribir.
                </p>
              )}
              {individual && (
                <p style={{ margin: '0.4rem 0 0', fontSize: '0.82rem', color: '#92400E', lineHeight: 1.5 }}>
                  Cuantas menos horas marques, más fácil será encontrarte pareja.
                </p>
              )}
            </div>

            {/* Legend */}
            <div style={{ display: 'flex', gap: '1rem', marginBottom: '0.75rem', fontSize: '0.75rem', fontWeight: 600, color: '#64748B' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <div style={{ width: '14px', height: '14px', borderRadius: '3px', backgroundColor: '#FED7AA', border: '1px solid #F97316' }} />
                No puede jugar
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <div style={{ width: '14px', height: '14px', borderRadius: '3px', backgroundColor: '#DCFCE7', border: '1px solid #86EFAC' }} />
                Disponible
              </div>
            </div>

            {/* Grid */}
            <div
              style={{ overflowX: 'auto', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}
              onTouchStart={handleGridTouchStart}
              onTouchMove={handleGridTouchMove}
              onTouchEnd={handleGridTouchEnd}
              onTouchCancel={handleGridTouchEnd}
            >
              <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.72rem', userSelect: 'none' }}>
                <thead>
                  <tr style={{ backgroundColor: '#F8FAFC' }}>
                    <th style={{ padding: '0.5rem 0.6rem', color: '#94A3B8', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '48px' }}>Hora</th>
                    {activeDays.map(day => (
                      <th key={day} style={{ padding: '0.5rem 0.4rem', color: '#0F172A', fontWeight: 700, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '72px' }}>
                        {fmtDayHeader(day, tournament.config.startDate)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {allGridHours.map((hour, hIdx) => (
                    <tr key={hour} style={{ backgroundColor: hIdx % 2 === 0 ? 'white' : '#FAFAFA' }}>
                      <td style={{ padding: '0.15rem 0.6rem', color: '#64748B', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>{hour}</td>
                      {activeDays.map(day => {
                        const isValid = getHoursForDay(day).includes(hour);
                        const isBlocked = gridBlockedSlots.has(`${day} ${hour}`);
                        return (
                          <td key={day} style={{ padding: '0.15rem 0.3rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0' }}>
                            <div
                              data-grid-cell={isValid ? '1' : undefined}
                              data-day={day}
                              data-hour={hour}
                              onMouseDown={isValid ? (e) => { if (!ratonDeUnToque(e)) handleCellMouseDown(day, hour); } : undefined}
                              onMouseEnter={isValid ? (e) => { if (!ratonDeUnToque(e)) handleCellMouseEnter(day, hour); } : undefined}
                              style={{
                                height: '24px',
                                borderRadius: '4px',
                                cursor: isValid ? 'pointer' : 'default',
                                touchAction: isValid ? 'none' : undefined,
                                backgroundColor: !isValid ? '#F1F5F9' : isBlocked ? '#FED7AA' : '#DCFCE7',
                                border: `1px solid ${!isValid ? '#E2E8F0' : isBlocked ? '#F97316' : '#86EFAC'}`,
                                transition: 'background-color 0.08s',
                              }}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {gridBlockedSlots.size > 0 && (
              <p data-contador-no-puede style={{ margin: '0.6rem 0 0', fontSize: '0.78rem', color: '#DC2626', fontWeight: 600 }}>
                {horasNoPuede} hora{horasNoPuede !== 1 ? 's' : ''} marcada{horasNoPuede !== 1 ? 's' : ''} como no disponible
                {maxNoPuede != null && ` (máximo ${maxNoPuede})`}
              </p>
            )}
            {pasaDelMaximo && (
              <div role="alert" data-aviso-maximo style={{ marginTop: '0.6rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '0.75rem', padding: '0.75rem 1rem' }}>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#991B1B', fontWeight: 700, lineHeight: 1.5 }}>
                  {individual
                    ? `Te pasas del máximo: has marcado ${horasNoPuede} horas y este torneo admite ${maxNoPuede}. Con más horas en las que no puedes jugar, no te puedes inscribir.`
                    : `Os pasáis del máximo: habéis marcado ${horasNoPuede} horas y este torneo admite ${maxNoPuede}. Con más horas en las que no podéis jugar, no os podéis inscribir.`}
                </p>
              </div>
            )}
            {gridBlockedSlots.size === 0 && (
              <p style={{ margin: '0.6rem 0 0', fontSize: '0.78rem', color: '#B45309', fontWeight: 600 }}>
                {individual
                  ? 'Marca al menos una hora. Si en realidad puedes a cualquier hora, elige la primera opción.'
                  : 'Marcad al menos una hora. Si en realidad podéis a cualquier hora, elegid la primera opción.'}
              </p>
            )}
              </>
            )}
          </section>
          )}

          <button
            type="submit"
            disabled={loading}
            style={{ width: '100%', padding: '1rem', borderRadius: '1rem', border: 'none', backgroundColor: '#0F172A', color: 'white', fontWeight: 800, fontSize: '1.1rem', cursor: loading ? 'not-allowed' : 'pointer' }}
          >
            {loading ? 'Procesando...' : 'Inscribirse al Torneo'}
          </button>
          <p style={{ textAlign: 'center', fontSize: '0.75rem', color: '#94A3B8', margin: '0.5rem 0 0' }}>
            Al inscribirte aceptas nuestra{' '}
            <a href="/privacidad" target="_blank" rel="noopener noreferrer" style={{ color: '#64748B', textDecoration: 'underline' }}>Política de Privacidad</a>
            {' '}y el{' '}
            <a href="/aviso-legal" target="_blank" rel="noopener noreferrer" style={{ color: '#64748B', textDecoration: 'underline' }}>Aviso legal</a>
          </p>
        </form>
      </main>
    </div>
  );
}

// Small helpers for consistent styling
const Num = ({ children }) => (
  <span style={{ width: '24px', height: '24px', backgroundColor: '#0F172A', color: 'white', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.8rem', flexShrink: 0 }}>
    {children}
  </span>
);

const stepStyle = { margin: '0 0 1rem', fontSize: '1.1rem', fontWeight: 800, color: '#1E293B', display: 'flex', alignItems: 'center', gap: '0.5rem' };
const inputStyle = { padding: '0.7rem 0.875rem', borderRadius: '0.6rem', border: '1.5px solid #CBD5E1', width: '100%', boxSizing: 'border-box', fontSize: '0.9rem' };
const selectStyle = { width: '100%', padding: '1rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '1rem', outline: 'none', backgroundColor: '#F8FAFC', cursor: 'pointer' };
