import React, { useState, useEffect, useRef } from 'react';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { supabase } from '../../services/supabase';
import { useAuth } from '../../context/AuthContext';
import { toast, confirmDialog } from '../../utils/notify';
import { toTitleCase, normalizeForCompare } from '../../utils/names';
import { origenPublico } from '../../utils/origen';
import { useServerTime, formatNowShort, isServerTimeSynced, serverNowMs } from '../../utils/serverTime';
// Programador de partidos (parrilla y agenda en minutos de verdad).
import CuadroArbol from '../CuadroArbol';
import { descargarBlob, descargarDataUrl, descargarTexto } from '../../utils/descargas';
import { dibujarCuadroPdf } from '../../utils/cuadroPdf';
import { prepararCartel } from '../../utils/cartel';
import { registrarTrabajoPendiente } from '../../utils/versionNueva';
import { maxHorasNoPuede, contarHorasNoPuede } from '../../utils/limiteHoras';
import { esInscripcionIndividual, esAmericano, matrizComunes, sugerirParejas, unirNoDisponibles } from '../../utils/mixing';
import { partidosConHora as partidosDelAmericano, categoriasAmericano, normalizarAmericano, americanoVigente, diaCorto } from '../../utils/americano';
import AmericanoPanel from './AmericanoPanel';
import { crearParrilla, intervalosExternos, agendaDeCuadros, crearAgenda, elegirHueco, ocupar, ocuparPartido, liberar, huecosComunes, parsearTiempo, textoTiempo, disponibleEn, horasBloqueadas, parejaLibre, pistaLibre, colocarPorAfinidad, restarTramos, horasDeInicio, etiquetaHora, toMin as aMinutos } from '../../utils/torneoHorarios';

const HOURS = [
  '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '10:00', '11:00', 
  '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'
];

// Estilos para usar el panel en el móvil sin ampliar ni reducir: los grupos
// de botones pasan a rejilla de dos columnas, los modales ocupan la pantalla,
// las rejillas de horas se compactan y la primera columna se queda fija.
const ESTILOS_MOVIL = `
  .tm-btn-group { max-width: 100%; min-width: 0; flex-shrink: 1 !important; }
  .tm-btn-group > button { max-width: 100%; }
  .tm-modal-box { max-width: 100%; }
  .tm-solo-movil { display: none; }
  .tm-dia-toggle, .tm-hora-toggle { cursor: pointer; }
  @media (max-width: 640px) {
    .tm-solo-escritorio { display: none !important; }
    .tm-solo-movil { display: block; }
    .tm-btn-group { width: 100%; display: grid !important; grid-template-columns: 1fr 1fr; gap: 0.4rem !important; }
    .tm-btn-group > * { width: 100%; min-width: 0; }
    .tm-btn-group button { white-space: normal !important; min-height: 44px; font-size: 0.78rem !important; padding: 0.5rem 0.6rem !important; line-height: 1.25; justify-content: center; }
    .tm-btn-group > .tm-menu-mas { grid-column: 1 / -1; }
    .tm-menu-mas > button { width: 100%; }
    .tm-menu-mas-lista { position: static !important; min-width: 0 !important; width: 100%; margin-top: 0.4rem; box-shadow: none !important; }
    .tm-section-header { flex-direction: column; align-items: stretch !important; }
    .tm-modal-overlay { padding: 0.5rem !important; align-items: flex-start !important; }
    .tm-modal-box { margin-top: 0.5rem !important; margin-bottom: 0.5rem !important; border-radius: 0.9rem !important; }
    .tm-modal-box > div { padding-left: 0.85rem !important; padding-right: 0.85rem !important; }
    .tm-grid-horas th, .tm-grid-horas td { min-width: 0 !important; padding: 0.15rem 0.2rem !important; font-size: 0.66rem !important; }
    .tm-grid-horas th:first-child, .tm-grid-horas td:first-child { position: sticky; left: 0; z-index: 2; background-color: #F8FAFC; }
    .tm-grid-horas th:first-child { z-index: 3; }
    .tm-tabla-horas th, .tm-tabla-horas td { min-width: 0 !important; padding: 0.3rem 0.25rem !important; font-size: 0.7rem !important; }
    .tm-cab-cuadro { flex-direction: column; align-items: flex-start !important; }
    .tm-cab-cuadro > div { flex-wrap: wrap; gap: 0.5rem 0.9rem !important; }
    .tm-cab-cat { padding: 0.8rem 1rem !important; }
    .tm-cab-cat h2 { font-size: 1.1rem !important; }
    .tm-caja-cuadro { padding: 0.75rem !important; }
  }
`;

const fmtDateLabel = (d) =>
  `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}`;

// Clasificación de liguilla con desempates. Orden: puntos → enfrentamiento
// directo → diferencia de sets → diferencia de juegos → partidos ganados.
// Lee los juegos de match.score ("6-4 7-6(5)" = p1 6/7, p2 4/6). MISMA lógica
// en el panel del admin y en la página pública del cuadro.
const computeLiguillaStandings = (catRounds) => {
  const setToken = (raw) => {
    const s = String(raw).replace(/\(.*?\)/g, '').replace(/[[\]]/g, '');
    const m = s.match(/^(\d+)-(\d+)$/);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
  };
  const map = {};
  const h2h = {}; // h2h[ganadorId][perdedorId] = true
  (catRounds || []).forEach(round => (round || []).forEach(m => {
    [m.p1, m.p2].forEach(p => {
      if (p && !p.isBye && !map[p.id]) {
        map[p.id] = { pair: p, pj: 0, pg: 0, pp: 0, pts: 0, sf: 0, sa: 0, gf: 0, ga: 0 };
      }
    });
    if (m.winner && m.p1 && m.p2 && !m.p1.isBye && !m.p2.isBye && map[m.p1.id] && map[m.p2.id]) {
      const a = map[m.p1.id], b = map[m.p2.id];
      a.pj++; b.pj++;
      if (m.winner.id === m.p1.id) { a.pg++; a.pts += 2; b.pp++; }
      else { b.pg++; b.pts += 2; a.pp++; }
      let w1 = 0, w2 = 0;
      String(m.score || '').trim().split(/\s+/).forEach(raw => {
        const set = setToken(raw);
        if (!set) return;
        a.gf += set[0]; a.ga += set[1];
        b.gf += set[1]; b.ga += set[0];
        if (set[0] > set[1]) w1++; else if (set[1] > set[0]) w2++;
      });
      a.sf += w1; a.sa += w2;
      b.sf += w2; b.sa += w1;
      const win = m.winner.id, lose = m.winner.id === m.p1.id ? m.p2.id : m.p1.id;
      (h2h[win] = h2h[win] || {})[lose] = true;
    }
  }));
  return Object.values(map).sort((x, y) => {
    if (y.pts !== x.pts) return y.pts - x.pts;
    if (h2h[x.pair.id]?.[y.pair.id]) return -1;
    if (h2h[y.pair.id]?.[x.pair.id]) return 1;
    const xs = x.sf - x.sa, ys = y.sf - y.sa;
    if (ys !== xs) return ys - xs;
    const xg = x.gf - x.ga, yg = y.gf - y.ga;
    if (yg !== xg) return yg - xg;
    return y.pg - x.pg;
  });
};

// Categoría de una pareja → lista de categorías (doble inscripción "A y B",
// también el separador antiguo "A + B").
const SPLIT_CAT_RE = /\s+y\s+|\s+\+\s+/;
const catsOf = (p) => (p?.category || '').split(SPLIT_CAT_RE).map(s => s.trim()).filter(Boolean);
const sameCat = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// ¿Juega la pareja en esta categoría? Primero el texto completo: si la
// categoría del torneo lleva " y " en el nombre ("Masculino 4ª y 5ª") no hay
// que trocearla.
const playsInCat = (p, cat) => sameCat(p?.category, cat) || catsOf(p).some(c => sameCat(c, cat));

// Jugadores en dos categorías con parejas DISTINTAS (Iván juega en C con
// Diego Sánchez y en D con Diego de los Reyes). Se guardan en
// tConfig.jugadoresCompartidos = [{ jugador, parejas: [id, id, …] }] y el
// programador no deja que esas parejas jueguen a la vez ni sin descanso.
// Con dualCategoryMaxMatches = 2 el club permite que coincidan: no se vincula.
// Devuelve { idPareja: [ids vinculados] } (ids como texto).
const vinculosDeParejas = (cfg) => {
  const out = {};
  if (Number(cfg?.dualCategoryMaxMatches) === 2) return out;
  (cfg?.jugadoresCompartidos || []).forEach(v => {
    const ids = (v?.parejas || []).map(String);
    ids.forEach(a => { out[a] = Array.from(new Set([...(out[a] || []), ...ids.filter(b => b !== a)])); });
  });
  return out;
};
// Lo que se programa SOLO (generar el cuadro, «Recalcular horarios», el
// partido siguiente al meter un resultado y la consolación) nunca empieza
// antes de ahora + este margen, con la hora del servidor. Antes, en pleno
// torneo, podía caer en horas que ya habían pasado. Las horas puestas a mano
// y los partidos jugados no se tocan, y lo que ya no cabe queda "Sin hueco".
// Antes del torneo no cambia nada. El editor de hora a mano no tiene corte.
const MARGEN_AUTOMATICO_MIN = 30;
const parrillaParaProgramar = (cfg) => crearParrilla(cfg, { desdeMs: serverNowMs() + MARGEN_AUTOMATICO_MIN * 60000 });
// Frase para los avisos cuando el corte deja fuera horas del torneo ('' si no).
const avisoCorte = (parrilla) => {
  if (!parrilla.slots.some(s => s.abs < parrilla.corte)) return '';
  const primero = parrilla.slots.find(s => s.abs >= parrilla.corte);
  return primero
    ? ` Nada automático antes del ${primero.slot}: las horas que ya han pasado, o que empiezan en menos de ${MARGEN_AUTOMATICO_MIN} min, no se usan.`
    : ' Ya no quedan horas del torneo por delante para programar nada automático.';
};
// Texto de una regla de "no puede" ({ day, slots: ['dd/mm HH:00'], label })
// sacado de sus horas: «14/11: 20:00-24:00». La etiqueta guardada no vale
// para la hora de las 23:00: se escribía «…-23:00», como si la pareja
// pudiera a esa hora, y ahora un día del torneo puede tener partidos a las
// 23:00 y a las 24:00 (endHourByDay).
const textoRegla = (r) => {
  const horas = [...new Set((r?.slots || []).map(s => String(s).split(' ')))]
    .filter(([d, h]) => d === r?.day && /^\d{1,2}:\d{2}$/.test(h || ''));
  if (!r?.day || horas.length === 0 || horas.length !== (r.slots || []).length) return r?.label || r?.day || '';
  const mins = [...new Set(horas.map(([, h]) => aMinutos(h)))].sort((a, b) => a - b);
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const tramos = [];
  mins.forEach(m => {
    const ultimo = tramos[tramos.length - 1];
    if (ultimo && ultimo[1] === m) ultimo[1] = m + 60;
    else tramos.push([m, m + 60]);
  });
  return `${r.day}: ${tramos.map(([a, b]) => `${hhmm(a)}-${hhmm(b)}`).join(', ')}`;
};
// Jugadores de una pareja a partir de su nombre ("Ivan y Diego Sanchez").
const jugadoresDe = (p) => String(p?.name || '').split(/\s+y\s+/i).map(s => s.trim()).filter(Boolean);
// Añade/quita el vínculo entre dos parejas en la lista de jugadores compartidos.
const vincularParejas = (lista, idA, idB, jugador) => {
  const a = String(idA), b = String(idB);
  const grupos = (lista || []).map(g => ({ ...g, parejas: (g.parejas || []).map(String) }));
  const conA = grupos.find(g => g.parejas.includes(a));
  const conB = grupos.find(g => g.parejas.includes(b));
  if (conA && conB && conA === conB) return grupos;
  if (conA && conB) {
    conA.parejas = Array.from(new Set([...conA.parejas, ...conB.parejas]));
    return grupos.filter(g => g !== conB);
  }
  if (conA) { conA.parejas.push(b); return grupos; }
  if (conB) { conB.parejas.push(a); return grupos; }
  return [...grupos, { jugador: jugador || '', parejas: [a, b] }];
};
const desvincularPareja = (lista, id) => (lista || [])
  .map(g => ({ ...g, parejas: (g.parejas || []).map(String).filter(x => x !== String(id)) }))
  .filter(g => g.parejas.length >= 2);

// Quita la hora AUTOMÁTICA a los partidos que aún no tienen sus dos parejas
// ("? vs ?", "X vs ?"): antes se les reservaba hora provisional y el club
// prefiere esos huecos libres. Se respetan las horas puestas a mano y los
// partidos ya jugados. Se aplica al cargar el torneo (cuadros antiguos).
const esParejaDeVerdad = (p) => !!p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
const sinHorasProvisionales = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;
  let cambia = false;
  const out = Object.fromEntries(Object.entries(obj).map(([cat, rs]) => [cat, (rs || []).map(r => (r || []).map(m => {
    if (!m || !m.time || m.timeManual || m.winner || m.score) return m;
    if (esParejaDeVerdad(m.p1) && esParejaDeVerdad(m.p2)) return m;
    cambia = true;
    const c = { ...m, time: null };
    delete c.sinHueco;
    return c;
  }))]));
  return cambia ? out : obj;
};

// Cabeza de serie POR CATEGORÍA. Una pareja con doble inscripción puede ser
// #1 en una categoría y no serlo en la otra, así que el número vive en
// `seedByCat`. El campo antiguo `seed` (torneos ya guardados) sigue valiendo
// para su (primera) categoría.
const getSeed = (p, cat) => {
  const v = p?.seedByCat?.[cat];
  if (Number.isFinite(v)) return v;
  if (Number.isFinite(p?.seed)) {
    const cats = catsOf(p);
    if (cats.length <= 1 || sameCat(cats[0], cat)) return p.seed;
  }
  return undefined;
};
// Devuelve una copia de la pareja con el seed de `cat` cambiado (n == null lo
// quita). El `seed` antiguo se migra a su categoría para no perderlo.
const withSeed = (p, cat, n) => {
  const seedByCat = { ...(p.seedByCat || {}) };
  if (Number.isFinite(p.seed)) {
    const c0 = catsOf(p)[0];
    if (c0 && seedByCat[c0] == null) seedByCat[c0] = p.seed;
  }
  if (n == null || !Number.isFinite(Number(n))) delete seedByCat[cat];
  else seedByCat[cat] = Number(n);
  const cp = { ...p, seedByCat };
  delete cp.seed;
  return cp;
};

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

// JSON con las claves ordenadas: la base de datos (jsonb) devuelve las claves
// en otro orden que el panel, así se pueden comparar dos configs por contenido.
const jsonEstable = (v) => JSON.stringify(v, (_k, x) => (
  x && typeof x === 'object' && !Array.isArray(x)
    ? Object.keys(x).sort().reduce((o, k) => { o[k] = x[k]; return o; }, {})
    : x
));

// Valores por defecto de la configuración de un torneo.
const CONFIG_POR_DEFECTO = {
  name: '',
  categories: 'Masculino, Femenino',
  startDate: '', endDate: '',
  registrationDeadline: '',
  startHour: '09:00', endHour: '22:00',
  firstDayStartHour: '16:00',
  courtsCount: 2,
  courtStartHours: {},
  matchDurationByCategory: { 'Masculino': 60, 'Femenino': 60 },
  formatByCategory: {},
  dualCategoryMaxMatches: 1,
  restMinutesBetweenMatches: 30,
};

const MENSAJE_CONFLICTO = 'Este torneo se ha cambiado desde otro dispositivo (otra pestaña, el móvil o la app). Para no pisar esos cambios, desde que sale este aviso lo que cambies aquí NO se guarda. Pulsa «Cargar lo último» y repite lo último que hiciste.';
const MENSAJE_CAMBIOS_FUERA = 'Hay cambios en este torneo hechos desde otro dispositivo (otra pestaña, el móvil o la app). Pulsa «Cargar lo último» para verlos; hasta entonces, lo que cambies aquí no se guarda.';
const MENSAJE_CARGA_FALLIDA = 'No se ha podido cargar el torneo (¿sin conexión?). Para no guardar datos viejos, esta pantalla no guarda nada. Pulsa «Cargar lo último» cuando vuelva la conexión.';

const TournamentEditor = ({ tournamentKey, onBack }) => {
  const [isExporting, setIsExporting] = useState(false);
  const [editingScoreId, setEditingScoreId] = useState(null);
  const [scoreInput, setScoreInput] = useState('');
  const [swapMode, setSwapMode] = useState({}); // keyed by `${isCons}-${cat}`
  const [selectedSwapSlot, setSelectedSwapSlot] = useState(null); // {key, cat, isCons, matchIdx, side}
  const loadSavedState = () => {
    try {
      const saved = localStorage.getItem(`padel_medina_tournament_${tournamentKey}`);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.warn('Error reading tournament state from localStorage', e);
    }
    return null;
  };

  const savedData = loadSavedState();
  const [phase, setPhase] = useState(savedData?.phase || 'config');
  // publishedId == tournamentKey desde el momento que el torneo existe en DB
  // (todos se crean ya en Supabase). Se mantiene como estado por compatibilidad.
  const [publishedId, setPublishedId] = useState(tournamentKey);
  const [syncing, setSyncing] = useState(false);
  const [dbLoaded, setDbLoaded] = useState(false);
  const [dbStatus, setDbStatus] = useState('draft');
  
  // ── Sincronización con la base de datos ──
  // sincronizadoRef: el config tal como está en la base de datos según ESTA
  // pantalla (lo último que cargó o guardó), en JSON estable. Si la base de
  // datos ya no coincide, alguien lo ha cambiado desde otro sitio (otra
  // pestaña, el móvil, la app, un cambio a mano) y esta pantalla no lo pisa.
  const sincronizadoRef = useRef(null);
  const conflictoRemotoRef = useRef(false);
  const [conflictoRemoto, setConflictoRemoto] = useState(false);
  // Revisión del config en la base de datos (columna config_rev) que va con
  // sincronizadoRef. Cada guardado manda la siguiente y solo se aplica si la
  // base de datos sigue en esta; la base de datos rechaza los guardados que no
  // la traen (paneles antiguos). null = la base de datos aún no tiene la
  // columna: se guarda como antes.
  const revRef = useRef(null);
  const revDe = (fila) => (Number.isInteger(fila?.config_rev) ? fila.config_rev : null);

  const [tConfig, setTConfig] = useState(() => {
    const fallback = { ...CONFIG_POR_DEFECTO };
    if (savedData?.tConfig) {
      return { ...fallback, ...savedData.tConfig, categories: savedData.tConfig.categories || 'Masculino, Femenino' };
    }
    return fallback;
  });
  
  const catListDefault = tConfig.categories.split(',').map(c => c.trim()).filter(Boolean);

  const [participants, setParticipants] = useState(() => {
     const firstCat = catListDefault[0] || 'General';
     // Remap any 'General' legacy category to the first real category on load
     return (savedData?.participants || []).map(p => ({
       ...p,
       category: (!p.category || p.category === 'General') ? firstCat : p.category
     }));
  });
  const [newCouple, setNewCouple] = useState('');
  // Default to first category so dropdown is never empty
  const [newCoupleCategory, setNewCoupleCategory] = useState(catListDefault[0] || '');
  // Si las categorías cambian (carga desde BBDD, edición en Config) la
  // seleccionada puede dejar de existir: se pasa a la primera real. El ''
  // (filtro "Todas") se respeta.
  useEffect(() => {
    const cats = (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean);
    if (newCoupleCategory && !cats.includes(newCoupleCategory)) setNewCoupleCategory(cats[0] || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tConfig.categories]);
  const [rounds, setRounds] = useState(() => {
     if (savedData?.rounds && Array.isArray(savedData.rounds)) {
        return { 'General': savedData.rounds };
     }
     return savedData?.rounds || {};
  });
  
  const [consRounds, setConsRounds] = useState(() => {
     if (savedData?.consRounds && Array.isArray(savedData.consRounds)) {
        return { 'General': savedData.consRounds };
     }
     return savedData?.consRounds || {};
  });

  const [editingParticipant, setEditingParticipant] = useState(null);
  const [nombresEdit, setNombresEdit] = useState({ j1: '', j2: '' });
  const [gridBlockedSlots, setGridBlockedSlots] = useState(new Set());
  const [gridDragging, setGridDragging] = useState(false);
  const [showAvailability, setShowAvailability] = useState(false);
  const [availabilityCategory, setAvailabilityCategory] = useState('');
  const [hoveredSlot, setHoveredSlot] = useState(null);
  // Mapa de disponibilidad: 'resumen' (todos los días) o 'pistas' (un día, pista por pista)
  const [mapaVista, setMapaVista] = useState('resumen');
  const [mapaDia, setMapaDia] = useState(null);
  const [gridDragAction, setGridDragAction] = useState(null);
  // Editor de horario con cuadrante (día × hora × pista)
  const [editingTime, setEditingTime] = useState(null); // { match, isCons, cat } | null
  const [editingTimeDay, setEditingTimeDay] = useState(null);
  // Panel de inscripciones (con talla y pago)
  const [showRegistrations, setShowRegistrations] = useState(false);
  const [regsList, setRegsList] = useState([]);
  const [loadingRegs, setLoadingRegs] = useState(false);
  // Reservas externas (gente que reservó pista normal) en el rango de
  // fechas del torneo. El scheduler las trata como slots ocupados, así
  // ningún partido del torneo cae sobre una reserva.
  // Formato: { 'DD/MM HH:00': Set<nº de pista 1..courtsCount> } — la misma
  // clave/pista que usa el scheduler, si no nunca coincidirían.
  const [externalBookings, setExternalBookings] = useState({});
  // Lo mismo con los minutos exactos, { 'dd/mm': { pista: [[ini, fin]] } }: lo usa el programador.
  const [externalIntervals, setExternalIntervals] = useState({});
  // Filtro de categoría en el panel de inscripciones. 'Todas' muestra todo.
  const [regsCatFilter, setRegsCatFilter] = useState('Todas');
  // Modal de edición de disponibilidad para una inscripción online concreta.
  // Reutiliza gridBlockedSlots / handleCellMouseDown del editor de parejas.
  const [editingRegAvail, setEditingRegAvail] = useState(null);
  const [savingRegAvail, setSavingRegAvail] = useState(false);
  // QR del enlace público de inscripción (data URL para mostrar y descargar)
  const [qrDataUrl, setQrDataUrl] = useState('');
  // Panel de cabezas de serie (selector por categoría)
  const [showSeedsPanel, setShowSeedsPanel] = useState(false);
  // «🔀 Formar parejas» (mixing, 7/12/2026): jugadores que se apuntan solos
  // (tabla tournament_individual_registrations) y las parejas que les forma
  // el club. mixElegido = id del primer jugador elegido para formar pareja a
  // mano; mixPropuesta = parejas propuestas por horarios, aún sin crear.
  const [showMixing, setShowMixing] = useState(false);
  const [sueltos, setSueltos] = useState([]);
  const [loadingSueltos, setLoadingSueltos] = useState(false);
  const [mixCat, setMixCat] = useState('');
  const [mixElegido, setMixElegido] = useState(null);
  const [mixPropuesta, setMixPropuesta] = useState(null);
  const [mixTrabajando, setMixTrabajando] = useState(false);
  // «🎾 Americano» (7/12/2026): página de las rondas y resultados del
  // americano (AmericanoPanel), en vez de formar parejas fijas.
  const [showAmericano, setShowAmericano] = useState(false);
  // Editor de pistas durante el torneo (panel modal)
  const [showCourtsEditor, setShowCourtsEditor] = useState(false);
  // Dropdown "Más opciones" en la cabecera del cuadro. Agrupa las acciones
  // secundarias y destructivas para reducir la cantidad de botones visibles
  // (antes había 8 botones seguidos en la barra → ahora 3 principales + 1
  // menú con el resto). Se cierra al elegir cualquier opción o al click fuera.
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  // Móvil: el cuadro se ve una ronda cada vez (píldoras) y, si se quiere,
  // entero en un visor con zoom. `esMovil` sigue al ancho de la pantalla.
  const [esMovil, setEsMovil] = useState(() => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const seguir = () => setEsMovil(mq.matches);
    mq.addEventListener('change', seguir);
    return () => mq.removeEventListener('change', seguir);
  }, []);
  const [rondaMovil, setRondaMovil] = useState({});
  const [cuadroCompleto, setCuadroCompleto] = useState(null);
  // Subida del cartel del torneo (ver subirCartel).
  const [subiendoCartel, setSubiendoCartel] = useState(false);
  useEffect(() => {
    if (!actionsMenuOpen) return;
    const close = () => setActionsMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [actionsMenuOpen]);
  // Modal/panel admin-only con el listado de TODOS los partidos del torneo
  // agrupados por día y ordenados por hora. Útil para imprimir el "parte del
  // día" o llamar a las parejas en orden.
  const [showMatchesList, setShowMatchesList] = useState(false);
  // Lista de jugadores por categoría (con teléfonos de la inscripción) y PDF.
  const [showJugadores, setShowJugadores] = useState(false);
  const [jugadoresRegs, setJugadoresRegs] = useState([]);
  const [matchesListDayFilter, setMatchesListDayFilter] = useState('all');
  const [matchesListPdfLoading, setMatchesListPdfLoading] = useState(false);
  // Modal pre-generación: deja al admin elegir/confirmar el formato
  // (eliminatoria, liguilla, liguilla+KO) por cada categoría antes de
  // generar el cuadro. Estado pickerFormats es la copia editable que se
  // aplicará a tConfig.formatByCategory al pulsar "Generar".
  const [showFormatPicker, setShowFormatPicker] = useState(false);
  const [pickerFormats, setPickerFormats] = useState({});
  // Selector de destinatarios para el correo de "cuadro publicado/actualizado".
  // Permite al admin elegir qué parejas reciben el aviso (por defecto todas
  // las confirmadas con correo válido). Útil para reenviar solo a las que
  // se quedaron fuera por rate-limit en envíos previos.
  const [recipientPickerOpen, setRecipientPickerOpen] = useState(false);
  const [recipientPickerData, setRecipientPickerData] = useState([]);
  const [recipientPickerSelected, setRecipientPickerSelected] = useState(() => new Set());
  const [recipientPickerKind, setRecipientPickerKind] = useState('published');
  const [recipientPickerSending, setRecipientPickerSending] = useState(false);
  // Mensaje del club que va destacado en el correo del cuadro (opcional).
  const [recipientPickerNota, setRecipientPickerNota] = useState('');
  // Si true, al generar el cuadro NO se auto-asignan horarios a la primera
  // ronda. El admin los pone a mano viendo la disponibilidad de los jugadores.
  const [pickerManualR0, setPickerManualR0] = useState(false);
  // Selección de qué categorías regenerar (de uno en uno o todas a la vez).
  // Por defecto se marcan las que NO tienen rounds aún. El admin puede
  // marcar/desmarcar para regenerar solo las que quiera y conservar las demás.
  const [pickerSelectedCats, setPickerSelectedCats] = useState({});
  // Estructura del cuadro cuando el nº de parejas no es potencia de 2:
  //   false (default) → Ronda Previa (cuadro principal más pequeño)
  //   true            → Octavos con byes (cuadro principal más grande)
  const [pickerUseByes, setPickerUseByes] = useState(false);

  // Genera el QR del enlace público cada vez que cambia publishedId.
  // Usa la lib qrcode local — no depende de servicios externos.
  useEffect(() => {
    if (!publishedId) { setQrDataUrl(''); return; }
    const url = `${origenPublico()}/torneos/${publishedId}`;
    QRCode.toDataURL(url, { width: 320, margin: 2, errorCorrectionLevel: 'M' })
      .then(setQrDataUrl)
      .catch((e) => { console.error('QR generation failed:', e); setQrDataUrl(''); });
  }, [publishedId]);

  useEffect(() => {
    localStorage.setItem(`padel_medina_tournament_${tournamentKey}`, JSON.stringify({ phase, tConfig, participants, rounds, consRounds, publishedId }));
  }, [phase, tConfig, participants, rounds, consRounds, publishedId, tournamentKey]);

  // Pone en pantalla el config que hay en la base de datos. La base de datos
  // manda: las claves que ya no están allí (p. ej. un aviso quitado desde otro
  // dispositivo) no se conservan de lo que hubiera guardado este navegador.
  const aplicarConfigBD = (cfg, name) => {
    const { rounds: dbRounds, consRounds: dbConsRounds, participants: dbParticipants, phase: dbPhase, ...dbTConfig } = cfg || {};
    if (name && !dbTConfig.name) dbTConfig.name = name;
    setTConfig({ ...CONFIG_POR_DEFECTO, ...dbTConfig, categories: dbTConfig.categories || CONFIG_POR_DEFECTO.categories });
    setRounds(dbRounds && typeof dbRounds === 'object' ? sinHorasProvisionales(dbRounds) : {});
    setConsRounds(dbConsRounds && typeof dbConsRounds === 'object' ? sinHorasProvisionales(dbConsRounds) : {});
    if (Array.isArray(dbParticipants)) setParticipants(dbParticipants);
    if (dbPhase) setPhase(dbPhase);
  };
  const aplicarFilaBD = (data) => {
    setDbStatus(data.status || 'draft');
    aplicarConfigBD(data.config || {}, data.name);
    sincronizadoRef.current = jsonEstable(data.config || {});
    revRef.current = revDe(data);
    intentadosRef.current.clear();
  };
  // select('*') y no una lista de columnas: así trae config_rev si existe y
  // no falla si la base de datos aún no la tiene.
  const leerFilaBD = async () => {
    const { data, error } = await conTiempo(supabase.from('tournaments').select('*').eq('id', tournamentKey).single());
    if (error) throw error;
    return data;
  };
  // Escrituras del torneo de ESTA pantalla, en fila (una detrás de otra), y
  // cuántas han terminado bien: una lectura que se cruza con una escritura
  // propia puede traer la foto de antes y no vale para comparar.
  const colaEscrituraRef = useRef(Promise.resolve());
  const escriturasHechasRef = useRef(0);
  // Huellas de lo que esta pantalla ha mandado a guardar desde la última vez
  // que supo qué hay en la base de datos (todas, no solo la última: con la red
  // cortándose puede llegar la primera y perderse la segunda). Si la
  // respuesta se perdió pero la base de datos tiene una de ellas, es nuestro
  // (no de otro dispositivo) y no debe dar la barra roja.
  const intentadosRef = useRef(new Set());
  // El último autoguardado falló: al volver a la pestaña se manda lo ÚLTIMO
  // de la pantalla (ultimaFotoRef), nunca una copia vieja.
  const guardadoFallidoRef = useRef(false);
  const ultimaFotoRef = useRef(null);
  const avisoGuardadoRef = useRef(0);
  const exportandoRef = useRef(false); // un PDF del cuadro en marcha
  // Ninguna petición del guardado puede quedarse colgada para siempre (la
  // fila de escrituras esperaría sin fin): se corta a los 20 s (o a lo que
  // se diga, para escrituras grandes).
  const conTiempo = (q, ms = 20000) => {
    try {
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return q.abortSignal(AbortSignal.timeout(ms));
    } catch { /* navegador sin AbortSignal.timeout: sin límite, como antes */ }
    return q;
  };
  const marcarConflicto = (mensaje = MENSAJE_CONFLICTO) => {
    // El aviso flotante sale una vez, aunque esta pantalla no tenga la barra
    // roja (o ya se haya cerrado el editor).
    if (!conflictoRemotoRef.current) toast(mensaje, 'error', 9000);
    conflictoRemotoRef.current = true;
    setConflictoRemoto(mensaje);
  };
  // recordar = false en los botones que solo cambian la pantalla si el
  // guardado sale bien (cerrar inscripciones, publicar, reiniciar): si fallan,
  // lo enviado no queda en esta pantalla y no se puede dar por propio (sería
  // pisar el mismo cambio hecho desde otro dispositivo).
  const escribirConfigAhora = async (config, extra = {}, recordar = true) => {
    // Bloqueada por un conflicto, o sin haber podido cargar el torneo: no se
    // guarda nada (sería guardar datos viejos encima de los buenos).
    if (conflictoRemotoRef.current || sincronizadoRef.current == null) {
      return { error: { message: MENSAJE_CONFLICTO }, conflicto: true };
    }
    const nuevo = jsonEstable(config);
    const conEstado = 'status' in extra;
    // Nada nuevo: no se escribe (una pantalla que no ha cambiado nada no
    // vuelve a escribir lo que ya hay).
    if (nuevo === sincronizadoRef.current && !conEstado) return { error: null };
    // Revisión sobre la que se guarda: la que tenga la base de datos ahora (si
    // se puede leer) o, sin conexión, la última que conoce esta pantalla. El
    // guardado manda base + 1 y solo se aplica si la base de datos sigue en
    // base: si otro dispositivo guardó entretanto, no pisa nada.
    let base = revRef.current;
    const leer = async () => {
      try {
        // select('*'): trae config_rev si existe y no falla si aún no existe.
        const { data, error: e } = await conTiempo(supabase.from('tournaments').select('*').eq('id', tournamentKey).single());
        return !e && data ? data : null;
      } catch {
        return null;
      }
    };
    // Compara lo que hay en la base de datos con lo que conoce esta pantalla:
    // 'hecho' si ya tiene justo esto, 'conflicto' si lo ha cambiado otro
    // dispositivo y 'sigue' si se puede guardar encima. Apunta su revisión.
    const revisar = (fila) => {
      const enBD = jsonEstable(fila.config || {});
      base = revDe(fila);
      if (enBD === nuevo) {
        // La base de datos ya tiene justo esto (p. ej. otra pantalla ha
        // guardado lo mismo): no es un conflicto.
        sincronizadoRef.current = nuevo;
        revRef.current = base;
        intentadosRef.current.clear();
        return conEstado ? 'sigue' : 'hecho';
      }
      if (intentadosRef.current.has(enBD)) {
        // Es lo que esta pantalla mandó antes (se perdió la respuesta).
        sincronizadoRef.current = enBD;
        revRef.current = base;
        intentadosRef.current.clear();
        return 'sigue';
      }
      return enBD !== sincronizadoRef.current ? 'conflicto' : 'sigue';
    };
    const enConflicto = () => {
      marcarConflicto();
      return { error: { message: MENSAJE_CONFLICTO }, conflicto: true };
    };
    const antes = await leer();
    if (antes) {
      const r = revisar(antes);
      if (r === 'hecho') return { error: null };
      if (r === 'conflicto') return enConflicto();
    }
    if (recordar) intentadosRef.current.add(nuevo);
    let error = null;
    // Dos vueltas como mucho: si el guardado no se aplica porque la revisión
    // ha cambiado y lo que hay es nuestro (un guardado anterior cuya respuesta
    // se perdió), se repite sobre la revisión nueva.
    for (let vuelta = 0; vuelta < 2; vuelta += 1) {
      let filas = null;
      error = null;
      try {
        const carga = base == null ? { config, ...extra } : { config, ...extra, config_rev: base + 1 };
        let q = supabase.from('tournaments').update(carga).eq('id', tournamentKey);
        if (base != null) q = q.eq('config_rev', base).select('config_rev');
        // El torneo entero pesa ~94 KB: con poca cobertura tarda en subir, así
        // que la escritura tiene más margen (40 s) que las lecturas (20 s).
        ({ data: filas, error } = await conTiempo(q, 40000));
      } catch (e) {
        error = { message: e?.message || String(e) };
      }
      // La base de datos lo ha rechazado por la revisión: el torneo ha
      // cambiado por otro lado.
      if (error && /PANEL_DESACTUALIZADO/.test(`${error.message || ''} ${error.details || ''}`)) return enConflicto();
      if (error || base == null) break;
      if (Array.isArray(filas) && filas.length > 0) {
        revRef.current = revDe(filas[0]) ?? base + 1;
        break;
      }
      // No se ha aplicado (0 filas): la base de datos ya no está en la
      // revisión base. Se mira qué hay.
      const tras = await leer();
      if (!tras) {
        error = { message: 'No se ha podido comprobar si se ha guardado (¿sin conexión?).' };
        break;
      }
      const r = revisar(tras);
      if (r === 'hecho') return { error: null };
      if (r === 'conflicto') return enConflicto();
      // revisar() vacía los intentos al reconocer uno propio: este también
      // es nuestro (si su respuesta se pierde, no debe parecer de otro).
      if (recordar) intentadosRef.current.add(nuevo);
      if (vuelta === 1) error = { message: 'No se ha podido guardar: el torneo ha cambiado mientras se guardaba.' };
    }
    if (error && !recordar) {
      // ¿Se guardó y solo se perdió la respuesta? Se mira una vez.
      const tras = await leer();
      if (tras && jsonEstable(tras.config || {}) === nuevo) {
        error = null;
        revRef.current = revDe(tras);
      }
    }
    if (!error) {
      sincronizadoRef.current = nuevo;
      escriturasHechasRef.current += 1;
      intentadosRef.current.clear();
    }
    return { error };
  };
  // Guarda el config entero SOLO si la base de datos sigue como esta pantalla
  // la dejó; si otro dispositivo lo ha cambiado, no escribe y avisa. Devuelve
  // { error } como supabase (con conflicto: true si no se ha guardado por eso).
  // Las escrituras de esta pantalla van en fila, nunca dos a la vez.
  const escribirConfig = (config, extra = {}, recordar = true) => {
    const p = colaEscrituraRef.current.then(() => escribirConfigAhora(config, extra, recordar));
    colaEscrituraRef.current = p.then(() => {}, () => {});
    return p;
  };

  // Fetch desde Supabase al montar. La DB es la fuente de verdad: si trae datos,
  // sobrescribe el estado local para que lo que se haya guardado desde otro
  // dispositivo se refleje al abrir el editor aquí.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // select('*'): trae config_rev si existe y no falla si aún no existe.
        const { data, error } = await supabase
          .from('tournaments')
          .select('*')
          .eq('id', tournamentKey)
          .single();
        if (cancelled) return;
        if (error || !data) {
          // La fila ya no existe (borrada desde otro dispositivo o id viejo
          // en localStorage): salimos del editor sin armar el autosave, si
          // no cada cambio haría un UPDATE sobre 0 filas sin ningún error.
          if (!error || error.code === 'PGRST116') {
            localStorage.removeItem(`padel_medina_tournament_${tournamentKey}`);
            toast('Este torneo ya no existe (se eliminó desde otro dispositivo).', 'error');
            onBack();
            return;
          }
          console.warn('No se pudo cargar el torneo desde DB:', error.message);
          // Sin cargar no se guarda: lo que hay en pantalla puede ser la copia
          // vieja de este navegador y pisaría lo bueno.
          marcarConflicto(MENSAJE_CARGA_FALLIDA);
          setDbLoaded(true);
          return;
        }
        setDbStatus(data.status || 'draft');
        const cfg = data.config || {};
        sincronizadoRef.current = jsonEstable(cfg);
        revRef.current = revDe(data);
        const hasDbData = !!(cfg.startDate || cfg.name || cfg.categories
          || (cfg.rounds && Object.keys(cfg.rounds).length)
          || (cfg.participants && cfg.participants.length));
        if (hasDbData) {
          aplicarConfigBD(cfg, data.name);
        } else if (data.name) {
          // Torneo recién creado (config vacía): el nombre de la lista
          // ("Nuevo Torneo" o el que puso el admin) pasa al editor para que
          // el autosave no lo pise con "Torneo".
          setTConfig(prev => (prev.name ? prev : { ...prev, name: data.name }));
        }
        setDbLoaded(true);
      } catch (e) {
        console.warn('Error cargando torneo:', e);
        marcarConflicto(MENSAJE_CARGA_FALLIDA);
        setDbLoaded(true);
      }
    })();
    return () => { cancelled = true; };
    // onBack solo se usa si la fila ya no existe; no debe relanzar la carga.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tournamentKey]);

  // Un americano con rondas al que una versión vieja del panel (la app 1.1.7,
  // o una pestaña abierta antes del americano), que no lo conoce, le cambió
  // el tipo de inscripción: sigue siendo americano (este panel no deja
  // cambiar el tipo de un americano con rondas). Se vuelve a poner y lo
  // guarda el autoguardado; mientras, los bloqueos y la web ya lo tratan como
  // americano (americanoVigente).
  useEffect(() => {
    if (!dbLoaded || conflictoRemoto) return;
    if (esAmericano(tConfig) || !americanoVigente(tConfig)) return;
    setTConfig(prev => (esAmericano(prev) || !americanoVigente(prev)
      ? prev
      : { ...prev, registrationMode: 'individual', maxUnavailableHours: null }));
    toast('Este torneo es un americano con rondas y una versión vieja del panel le había cambiado el tipo de inscripción: se ha vuelto a poner «Americano».', 'info', 9000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbLoaded, conflictoRemoto, tConfig.registrationMode, tConfig.mixingFormat, tConfig.americano]);

  // Autosave a Supabase (debounced 1.2s) — solo después de haber cargado de DB
  // para no pisar datos remotos con estado local inicial.
  // El último snapshot pendiente vive en un ref para poder volcarlo al
  // desmontar: si el admin pulsa "Volver" (o cambia de pestaña del panel)
  // antes de los 1,2 s el timer se cancelaba y ese último cambio se perdía.
  const pendingSaveRef = useRef(null); // { key, config, name } | null
  const flushTournamentSave = () => {
    const snap = pendingSaveRef.current;
    if (!snap) return Promise.resolve();
    pendingSaveRef.current = null;
    // Sin nombre no se manda: así no se pisa el de la lista con "Torneo".
    // escribirConfig no guarda si otro dispositivo ha cambiado el torneo.
    return escribirConfig(snap.config, snap.name ? { name: snap.name } : {})
      .then(({ error, conflicto }) => {
        if (!error) guardadoFallidoRef.current = false;
        if (error && !conflicto) {
          guardadoFallidoRef.current = true;
          console.warn('Autosave torneo falló:', error.message);
          // No se reintenta con esta copia (podría ser más vieja que otra ya
          // guardada): el siguiente cambio vuelve a mandar el torneo entero, y
          // al volver a esta pestaña se manda lo último de la pantalla. Se
          // avisa en cada fallo.
          avisoGuardadoRef.current = Date.now();
          toast('No se ha podido guardar el último cambio (¿sin conexión?). Se guardará con el siguiente cambio; si no tocas nada más, repítelo cuando vuelva la conexión.', 'warning', 9000);
        }
      });
  };

  // Antes de un PDF o de avisar por correo: guarda lo pendiente de esta
  // pantalla y mira si otro dispositivo ha cambiado el torneo. Devuelve
  // false si esta pantalla está bloqueada por un conflicto, { data } con lo
  // que hay en la base de datos si ha cambiado por otro lado, o null si está
  // al día (o sin conexión, y entonces manda lo de la pantalla).
  const comprobarAlDia = async () => {
    if (pendingSaveRef.current) await flushTournamentSave();
    await colaEscrituraRef.current;
    if (conflictoRemotoRef.current) return false;
    if (pendingSaveRef.current) return null;
    const escriturasAntes = escriturasHechasRef.current;
    try {
      const data = await leerFilaBD();
      // Si mientras se leía esta pantalla ha guardado o se ha tocado algo, la
      // foto puede ser de antes: no vale para comparar.
      if (escriturasHechasRef.current !== escriturasAntes || pendingSaveRef.current) return null;
      const enBD = data ? jsonEstable(data.config || {}) : null;
      if (enBD != null && sincronizadoRef.current != null && enBD !== sincronizadoRef.current) {
        // Lo que esta pantalla mandó antes y cuya respuesta se perdió es suyo.
        if (intentadosRef.current.has(enBD)) { sincronizadoRef.current = enBD; revRef.current = revDe(data); intentadosRef.current.clear(); return null; }
        return { data };
      }
      // Mismo torneo: se apunta su revisión (puede haber subido sin cambiar
      // nada, p. ej. otra pantalla guardando lo mismo).
      if (enBD != null && enBD === sincronizadoRef.current) revRef.current = revDe(data);
    } catch {
      // Sin conexión: se usa lo que hay en pantalla.
    }
    return null;
  };
  const cargarLoUltimo = async () => {
    await colaEscrituraRef.current;
    try {
      const data = await leerFilaBD();
      pendingSaveRef.current = null;
      aplicarFilaBD(data);
      conflictoRemotoRef.current = false;
      setConflictoRemoto(false);
      toast('Cargado lo último del torneo.', 'success');
    } catch {
      toast('No se pudo cargar el torneo. Revisa la conexión y vuelve a pulsar «Cargar lo último».', 'error', 8000);
    }
  };
  // Al volver a esta pestaña (o a la app): si otro dispositivo ha cambiado el
  // torneo, se avisa y esta pantalla deja de guardar hasta «Cargar lo último».
  // No se recarga sola: así nunca pisa lo que se esté tocando ni reescribe
  // nada por su cuenta. Al irse de la pestaña se guarda lo pendiente.
  const comprobandoRef = useRef(false);
  const comprobarAlVolverRef = useRef(null);
  comprobarAlVolverRef.current = async () => {
    // El último autoguardado falló: se vuelve a mandar lo ÚLTIMO de la pantalla.
    if (guardadoFallidoRef.current && !pendingSaveRef.current && ultimaFotoRef.current && !conflictoRemotoRef.current) {
      pendingSaveRef.current = ultimaFotoRef.current;
      flushTournamentSave();
      return;
    }
    if (comprobandoRef.current || pendingSaveRef.current || conflictoRemotoRef.current) return;
    comprobandoRef.current = true;
    try {
      const r = await comprobarAlDia();
      if (r && r.data) marcarConflicto(MENSAJE_CAMBIOS_FUERA);
    } finally {
      comprobandoRef.current = false;
    }
  };
  useEffect(() => {
    if (!dbLoaded) return;
    const alCambiarVisibilidad = () => {
      if (document.visibilityState === 'hidden') { flushTournamentSave(); return; }
      comprobarAlVolverRef.current?.();
    };
    const alEnfocar = () => { comprobarAlVolverRef.current?.(); };
    document.addEventListener('visibilitychange', alCambiarVisibilidad);
    window.addEventListener('focus', alEnfocar);
    return () => {
      document.removeEventListener('visibilitychange', alCambiarVisibilidad);
      window.removeEventListener('focus', alEnfocar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbLoaded]);
  // Barra roja fija arriba mientras esta pantalla no guarda (conflicto con
  // otro dispositivo o torneo sin cargar), con el botón para cargar lo último.
  const bannerConflicto = conflictoRemoto ? (
    <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 1500, margin: '0 0 1rem', padding: '0.85rem 1rem', borderRadius: '0.75rem', background: '#FEF2F2', border: '2px solid #F87171', color: '#7F1D1D', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', boxShadow: '0 6px 16px rgba(220,38,38,0.15)' }}>
      <span style={{ fontSize: '1.3rem' }} aria-hidden="true">⚠️</span>
      <span style={{ flex: 1, minWidth: '16rem', fontSize: '0.88rem', fontWeight: 600, lineHeight: 1.45 }}>{typeof conflictoRemoto === 'string' ? conflictoRemoto : MENSAJE_CONFLICTO}</span>
      <button type="button" onClick={cargarLoUltimo} style={{ padding: '0.55rem 1rem', borderRadius: '0.6rem', border: 'none', background: '#DC2626', color: 'white', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
        🔄 Cargar lo último
      </button>
    </div>
  ) : null;
  // Para los PDF y el correo: si hay que cargar lo último antes, se explica.
  const avisarNoHecho = (que, motivo) => toast(
    motivo === 'fuera'
      ? `No se ha ${que}: hay cambios en el torneo hechos desde otro dispositivo. Pulsa «Cargar lo último» (arriba) y vuelve a intentarlo.`
      : `No se ha ${que}: esta pantalla no está guardando. Pulsa «Cargar lo último» (arriba) y vuelve a intentarlo.`,
    'error', 9000,
  );
  useEffect(() => {
    if (!dbLoaded) return;
    pendingSaveRef.current = {
      key: tournamentKey,
      config: { ...tConfig, rounds, consRounds, participants, phase },
      name: tConfig.name || '',
    };
    ultimaFotoRef.current = pendingSaveRef.current;
    const timer = setTimeout(flushTournamentSave, 1200);
    return () => clearTimeout(timer);
  }, [dbLoaded, tournamentKey, tConfig, rounds, consRounds, participants, phase]);

  // Vuelca lo pendiente al desmontar el editor y al cerrar/recargar la
  // pestaña del navegador. NO se hace en el cleanup del efecto anterior:
  // ese corre en cada tecla y anularía el debounce.
  useEffect(() => {
    window.addEventListener('pagehide', flushTournamentSave);
    return () => {
      window.removeEventListener('pagehide', flushTournamentSave);
      flushTournamentSave();
    };
  }, []);
  // Si la página se va a recargar sola por una versión nueva de la web
  // (AvisoVersionNueva), antes se termina de guardar lo pendiente, también un
  // autoguardado que falló. Devuelve true solo si todo está guardado y no hay
  // nada a medias en pantalla (si no, no se recarga y se prueba más tarde).
  const flushTournamentSaveRef = useRef(flushTournamentSave);
  flushTournamentSaveRef.current = flushTournamentSave;
  const ocupadoRef = useRef(false);
  ocupadoRef.current = !!(editingTime || editingParticipant || editingRegAvail || savingRegAvail || editingScoreId
    || recipientPickerOpen || recipientPickerSending || subiendoCartel || matchesListPdfLoading
    || showFormatPicker || showSeedsPanel || showCourtsEditor || exportandoRef.current
    || mixTrabajando || mixPropuesta || showAmericano);
  useEffect(() => registrarTrabajoPendiente(async ({ manual = false } = {}) => {
    // Con la barra roja hay cambios que no se han podido guardar: que decida el admin.
    if (conflictoRemotoRef.current) return false;
    if (!manual && ocupadoRef.current) return false;
    if (guardadoFallidoRef.current && !pendingSaveRef.current && ultimaFotoRef.current) {
      pendingSaveRef.current = ultimaFotoRef.current;
    }
    // Hasta que no quede nada por guardar (lo que se toque mientras tanto también).
    for (let i = 0; i < 5; i += 1) {
      await flushTournamentSaveRef.current();
      await colaEscrituraRef.current;
      if (!pendingSaveRef.current) break;
    }
    return !pendingSaveRef.current && !guardadoFallidoRef.current && !conflictoRemotoRef.current
      && (manual || !ocupadoRef.current);
  }), []);

  const courtIdByNumRef = useRef({}); // nº de pista del torneo → UUID de la pista del club

  // Bloqueo automático de las pistas del torneo: cada partido con hora y
  // pista queda como bloqueo 'torneo' (con tournament_id) en blocked_slots,
  // así nadie puede reservar esa pista a esa hora desde la app. Se sincroniza
  // con el cuadro: si un partido cambia de hora o se borra, su bloqueo se
  // mueve o desaparece. Un torneo en borrador no bloquea nada. No se pone
  // bloqueo encima de otro bloqueo/entreno o de una reserva de esa pista
  // (ya está ocupada), pero sí en el resto del partido: si un bloqueo del
  // club acaba a mitad del partido, se bloquea desde ahí hasta el final.
  // Al borrar el torneo se borran solos (ON DELETE CASCADE).
  const syncingBlocksRef = useRef({ running: false, again: false });
  const syncTournamentBlocks = async () => {
    // Con la barra roja (esta pantalla no guarda), lo que hay en pantalla no
    // es el torneo guardado: no se tocan los bloqueos de pista con eso.
    if (conflictoRemotoRef.current) return;
    const st = syncingBlocksRef.current;
    if (st.running) { st.again = true; return; }
    st.running = true;
    try {
      const { startDate, endDate } = tConfig;
      if (!startDate || !endDate) return;
      const porNum = courtIdByNumRef.current;
      // Sin el mapa de pistas no sabemos qué bloquear: mejor no tocar nada
      // (si no, se borrarían todos los bloqueos del torneo).
      if (Object.keys(porNum).length === 0) return;
      const toMin = (t) => { const [h, m] = String(t).trim().split(':').map(Number); return h * 60 + (m || 0); };
      const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
      const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
      // dd/mm → yyyy-mm-dd con el año del torneo (vale aunque cruce de año)
      const anioDe = (mm) => {
        const [y1, m1] = startDate.split('-');
        const [y2] = endDate.split('-');
        return Number(mm) >= Number(m1) ? y1 : y2;
      };
      const partidos = []; // { court_id, date, ini, fin, tipo } de cada partido con hora y pista
      if (dbStatus !== 'draft') {
        const add = (roundsObj) => Object.entries(roundsObj || {}).forEach(([ct, catR]) => {
          (catR || []).forEach(round => (round || []).forEach(m => {
            const t = parsearTiempo(m?.time);
            if (!t || !porNum[t.pista]) return;
            const [dd, mm] = t.dia.split('/');
            const date = `${anioDe(mm)}-${mm}-${dd}`;
            if (date < startDate || date > endDate) return;
            const ini = toMin(t.hora);
            const fin = Math.min(ini + durDe(ct), 24 * 60 - 1);
            partidos.push({ court_id: porNum[t.pista], date, ini, fin, tipo: 'torneo' });
          }));
        });
        add(rounds);
        add(consRounds);
        // Americano (7/12/2026): cada partido de cada ronda, con tipo
        // 'americano' (los paneles viejos solo tocan los 'torneo': así no
        // los borran al no verlos en su cuadro). También si un panel viejo
        // le cambió el tipo de inscripción (americanoVigente): si no, aquí se
        // borrarían todos sus bloqueos.
        if (americanoVigente(tConfig)) {
          partidosDelAmericano(tConfig).forEach(p => {
            if (!porNum[p.pista] || p.fecha < startDate || p.fecha > endDate) return;
            partidos.push({ court_id: porNum[p.pista], date: p.fecha, ini: p.ini, fin: Math.min(p.fin, 24 * 60 - 1), tipo: 'americano' });
          });
        }
      }
      const [bl, bk] = await Promise.all([
        supabase.from('blocked_slots').select('id, court_id, date, time_slot, tipo, tournament_id')
          .gte('date', startDate).lte('date', endDate),
        supabase.from('bookings').select('court_id, date, time_slot')
          .gte('date', startDate).lte('date', endDate).eq('status', 'confirmed'),
      ]);
      if (bl.error) { console.warn('No se pudieron leer los bloqueos del torneo:', bl.error.message); return; }
      // Los de este torneo de otras fechas (si se movieron los días) también se limpian.
      const fuera = await supabase.from('blocked_slots').select('id')
        .in('tipo', ['torneo', 'americano']).eq('tournament_id', tournamentKey)
        .or(`date.lt.${startDate},date.gt.${endDate}`);
      const esPropio = (b) => (b.tipo === 'torneo' || b.tipo === 'americano') && b.tournament_id === tournamentKey;
      const propios = (bl.data || []).filter(esPropio);
      const ajenos = [...(bl.data || []).filter(b => !esPropio(b)), ...(bk.error ? [] : (bk.data || []))];
      // Tramo [inicio, fin) en minutos; null si la fila está mal formada (así
      // se ignora igual al restar y al mirar solapes).
      const tramoDe = (o) => {
        const [a, b] = String(o?.time_slot || '').split(' - ');
        if (!a || !b) return null;
        const ini = toMin(a);
        const fin = toMin(b);
        return Number.isFinite(ini) && Number.isFinite(fin) && fin > ini ? [ini, fin] : null;
      };
      const solapa = (f) => ajenos.some(o => {
        if (o.court_id !== f.court_id || o.date !== f.date) return false;
        const iv = tramoDe(o);
        return !!iv && iv[0] < f.fin && f.ini < iv[1];
      });
      // Cada partido se bloquea MENOS lo que ya tapa otra cosa de esa pista
      // (bloqueo del club, entreno, reserva u otro torneo). Antes, si lo
      // tapaba solo en parte (partido de 13:00 a 14:00 y bloqueo hasta las
      // 13:30), no se bloqueaba nada y de 13:30 a 14:00 se podía reservar.
      const deseados = new Map(); // clave court|date|time_slot → fila
      partidos.forEach(p => {
        const ocupados = ajenos
          .filter(o => o.court_id === p.court_id && o.date === p.date)
          .map(tramoDe)
          .filter(Boolean);
        restarTramos([p.ini, p.fin], ocupados).forEach(([ini, fin]) => {
          const time_slot = `${hhmm(ini)} - ${hhmm(fin)}`;
          deseados.set(`${p.court_id}|${p.date}|${time_slot}`, { court_id: p.court_id, date: p.date, time_slot, ini, fin, tipo: p.tipo });
        });
      });
      const borrar = [
        ...propios.filter(b => !deseados.has(`${b.court_id}|${b.date}|${b.time_slot}`) || solapa({ ...b, ini: toMin(b.time_slot.split(' - ')[0]), fin: toMin(b.time_slot.split(' - ')[1]) })).map(b => b.id),
        ...((fuera.data || []).map(b => b.id)),
      ];
      const yaEstan = new Set(propios.map(b => `${b.court_id}|${b.date}|${b.time_slot}`));
      const { data: ses } = await supabase.auth.getSession();
      const insertar = [...deseados.entries()]
        .filter(([k, f]) => !yaEstan.has(k) && !solapa(f))
        .map(([, f]) => ({ court_id: f.court_id, date: f.date, time_slot: f.time_slot, tipo: f.tipo || 'torneo', tournament_id: tournamentKey, created_by: ses?.session?.user?.id || null }));
      // Primero se pone lo nuevo y luego se quita lo viejo: así ningún rato
      // del partido se queda sin bloquear entre las dos escrituras (y si
      // falla la primera, sigue el bloqueo viejo). Nunca chocan: lo que se
      // inserta no está entre los bloqueos propios de esas fechas.
      if (insertar.length) {
        // ON CONFLICT DO NOTHING: si otra pestaña del admin acaba de crear la
        // misma fila (UNIQUE court_id+date+time_slot), no falla todo el lote.
        const { error } = await supabase.from('blocked_slots')
          .upsert(insertar, { onConflict: 'court_id,date,time_slot', ignoreDuplicates: true });
        if (error) console.warn('No se pudieron bloquear las pistas del torneo:', error.message);
      }
      if (borrar.length) {
        const { error } = await supabase.from('blocked_slots').delete().in('id', borrar);
        if (error) console.warn('No se pudieron quitar bloqueos del torneo:', error.message);
      }
    } catch (e) {
      console.warn('Error sincronizando los bloqueos del torneo:', e?.message || e);
    } finally {
      st.running = false;
      // La repetición usa la versión más reciente (con el cuadro actual).
      if (st.again) { st.again = false; syncBlocksFnRef.current(); }
    }
  };
  const syncBlocksFnRef = useRef(syncTournamentBlocks);
  syncBlocksFnRef.current = syncTournamentBlocks;
  useEffect(() => {
    if (!dbLoaded) return;
    const t = setTimeout(() => { syncBlocksFnRef.current(); }, 2500);
    return () => clearTimeout(t);
  }, [dbLoaded, dbStatus, rounds, consRounds, tConfig.startDate, tConfig.endDate, tConfig.matchDurationByCategory, tConfig.courtsCount, tConfig.courtNames, tConfig.americano, tConfig.mixingFormat, tConfig.registrationMode]);

  // Carga las reservas externas (gente que ha reservado pista normal) en
  // el rango de fechas del torneo. Las usa el scheduler para no pisar
  // huecos ya reservados por otros usuarios. También las usa el editor
  // de horario manual para mostrar esos slots como ocupados.
  const loadExternalBookings = async () => {
    if (!tConfig.startDate || !tConfig.endDate) return {};
    try {
      // Reservas (confirmadas y holds de pago recientes), bloqueos/entrenos
      // del admin y las pistas del club para traducir su UUID al nº de pista
      // del torneo. bookings.time_slot es un rango "HH:MM - HH:MM".
      const [bk, blNuevo, ct] = await Promise.all([
        supabase.from('bookings')
          .select('date, time_slot, court_id, status, created_at')
          .gte('date', tConfig.startDate)
          .lte('date', tConfig.endDate)
          .in('status', ['confirmed', 'pendiente_pago']),
        supabase.from('blocked_slots')
          .select('date, time_slot, court_id, tipo, tournament_id')
          .gte('date', tConfig.startDate)
          .lte('date', tConfig.endDate),
        // Mismo orden que el resto de la app (por nombre)
        supabase.from('courts').select('id, name').order('name'),
      ]);
      if (bk.error) throw bk.error;
      // Si la base de datos aún no tiene tipo/tournament_id (migración
      // 20261111100000 sin aplicar), se leen como antes y TODOS ocupan:
      // mejor eso que ignorar también los entrenos.
      const bl = blNuevo.error
        ? await supabase.from('blocked_slots').select('date, time_slot, court_id')
          .gte('date', tConfig.startDate).lte('date', tConfig.endDate)
        : blNuevo;
      // Si los bloqueos no se pueden leer seguimos solo con las reservas.
      // Los bloqueos del admin ('bloqueado') en los días del torneo son
      // pistas que el club guarda PARA el torneo, y los 'torneo' de este
      // torneo son sus propios partidos: ninguno cuenta como ocupado. Sí
      // cuentan los entrenos y los partidos de otro torneo.
      const blocked = (bl.error ? [] : (bl.data || []))
        .filter(b => b.tipo !== 'bloqueado' && !((b.tipo === 'torneo' || b.tipo === 'americano') && b.tournament_id === tournamentKey));
      // Si las pistas no se pueden leer no sabemos a qué pista va cada
      // reserva: en vez de tirarlas todas, bloquean todas las pistas del
      // torneo (mejor pasarse que pisar una reserva real) y avisamos.
      const courtsOk = !ct.error;
      if (!courtsOk) {
        console.warn('No se pudieron leer las pistas del club:', ct.error?.message || ct.error);
        toast('No se pudieron leer las pistas del club: las reservas externas bloquean todas las pistas del torneo.', 'error');
      }
      const total = tConfig.courtsCount || 1;
      // UUID de pista → nº de pista del torneo: por nombre igual al de la
      // config, si no por el número que lleve el nombre ("Pista 2"), si no
      // por orden alfabético.
      const courtNum = {};
      (ct.data || []).forEach((c, i) => {
        const name = String(c.name || '').trim().toLowerCase();
        let n = null;
        for (let k = 1; k <= total; k++) {
          if (getCourtName(k).toLowerCase() === name) { n = k; break; }
        }
        if (n == null) {
          const m = name.match(/(\d+)/);
          n = m ? parseInt(m[1], 10) : i + 1;
        }
        courtNum[c.id] = n;
      });
      if (courtsOk) {
        const porNum = {};
        Object.entries(courtNum).forEach(([id, n]) => { if (porNum[n] == null) porNum[n] = id; });
        const primeraVez = Object.keys(courtIdByNumRef.current).length === 0;
        courtIdByNumRef.current = porNum;
        // Si el mapa de pistas llega después del primer intento de
        // sincronizar (que no hace nada sin él), se sincroniza ahora: así los
        // partidos que ya tenían hora quedan bloqueados nada más abrir el torneo.
        if (primeraVez) setTimeout(() => syncBlocksFnRef.current(), 0);
      }
      const toMin = (t) => { const [h, m] = String(t).trim().split(':').map(Number); return h * 60 + (m || 0); };
      const HOLD_MS = 15 * 60 * 1000; // un hold de pago solo ocupa la pista 15 min
      const map = {};
      const filasPrecisas = []; // para la agenda del programador (minutos exactos)
      const allCourts = Array.from({ length: total }, (_, i) => i + 1);
      const addRange = (b) => {
        const court = courtNum[b.court_id];
        let courts;
        if (Number.isFinite(court)) {
          if (court < 1 || court > total) return;
          courts = [court];
        } else if (!courtsOk) {
          courts = allCourts;
        } else {
          return;
        }
        const [, m, d] = String(b.date || '').split('-');
        const [ini, fin] = String(b.time_slot || '').split(' - ');
        if (!d || !m || !ini) return;
        filasPrecisas.push({ date: b.date, time_slot: b.time_slot, pistas: courts });
        const startMin = toMin(ini);
        const endMin = fin ? toMin(fin) : startMin + 60;
        if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) return;
        // Una reserva de 90 min pisa DOS slots de hora del torneo
        for (let h = Math.floor(startMin / 60); h * 60 < endMin && h < 24; h++) {
          const slot = `${d}/${m} ${String(h).padStart(2, '0')}:00`;
          if (!map[slot]) map[slot] = new Set();
          courts.forEach(c => map[slot].add(c));
        }
      };
      (bk.data || [])
        .filter(b => b.status === 'confirmed' || (Date.now() - new Date(b.created_at).getTime()) < HOLD_MS)
        .forEach(addRange);
      blocked.forEach(addRange);
      setExternalBookings(map);
      setExternalIntervals(intervalosExternos(filasPrecisas));
      return map;
    } catch (e) {
      console.warn('No se pudieron cargar las reservas externas:', e?.message || e);
      return {};
    }
  };
  // Cargar al montar / cuando cambian las fechas o las pistas del torneo
  // Con un pequeño retardo: el nombre de pista se escribe tecla a tecla y
  // no queremos lanzar las 3 consultas en cada pulsación.
  useEffect(() => {
    if (!dbLoaded) return;
    const t = setTimeout(() => { loadExternalBookings(); }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbLoaded, tConfig.startDate, tConfig.endDate, tConfig.courtsCount, tConfig.courtNames]);

  // Si el ratón se suelta fuera de la ventana el onMouseUp del modal no llega
  // y la selección por arrastre se quedaba "pegada" al pasar por las celdas.
  useEffect(() => {
    const up = () => setGridDragging(false);
    window.addEventListener('mouseup', up);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('mouseup', up);
      window.removeEventListener('blur', up);
    };
  }, []);

  // Helper: get available courts count for a given slot hour
  // Devuelve el nombre legible de una pista. Si tConfig.courtNames[N] está
  // definido y no vacío, lo usa; si no, "Pista N" (comportamiento previo).
  const getCourtName = (n) => {
    const custom = tConfig.courtNames?.[n];
    if (custom && String(custom).trim().length > 0) return String(custom).trim();
    return `Pista ${n}`;
  };

  // Convierte un match.time almacenado ("dd/mm HH:00 - Pista 3") al texto
  // que se muestra al usuario, reemplazando "Pista N" por el nombre custom.
  const displayTime = (timeStr) => {
    if (!timeStr) return '';
    const m = timeStr.match(/^(.*) - Pista (\d+)$/);
    if (!m) return timeStr;
    return `${m[1]} - ${getCourtName(parseInt(m[2], 10))}`;
  };

  const getAvailableCourtsForHour = (hourStr, courtsCount, courtStartHours) => {
    if (!courtStartHours || Object.keys(courtStartHours).length === 0) return courtsCount;
    let count = 0;
    for (let c = 1; c <= courtsCount; c++) {
      const courtStart = courtStartHours[c] || tConfig.startHour;
      if (hourStr >= courtStart) count++;
    }
    return Math.max(count, 0);
  };

  // Supabase Realtime: auto-sync de inscripciones al panel cuando está abierto.
  // Solo añadimos a participants las parejas con confirmation_status='confirmed'.
  // Las nuevas inscripciones nacen como 'pending' (no entran), y entran cuando
  // el admin las confirma (UPDATE).
  // Pareja de `participants` a partir de una fila de tournament_registrations.
  const participantFromReg = (reg) => {
    const prefRules = reg.unavailable_times || [];
    return {
      id: reg.id,
      name: `${reg.player1_name} y ${reg.player2_name}`,
      category: reg.category,
      prefRules,
      prefNames: prefRules.map(p => p.label),
    };
  };
  // ¿Es la misma pareja? Por id, o por nombre (sin tildes/mayúsculas) en una
  // categoría compartida. Solo por nombre NO vale: la misma pareja puede
  // inscribirse aparte en dos categorías y la segunda nunca entraba.
  const sameCouple = (a, b) => a.id === b.id || (
    normalizeForCompare(a.name || '') === normalizeForCompare(b.name || '')
    && (sameCat(a.category, b.category) || catsOf(a).some(c => playsInCat(b, c)))
  );
  // Aviso cuando una pareja que sale/cambia ya estaba en un cuadro generado:
  // el cuadro no se reescribe solo, hay que regenerarlo.
  const warnIfDrawn = (category, msg) => {
    const cats = Object.keys(rounds || {}).filter(k => (rounds[k] || []).length > 0 && playsInCat({ category }, k));
    if (cats.length > 0) toast(`${msg} Ya había cuadro en ${cats.join(', ')}: vuelve a generarlo.`, 'error');
  };

  useEffect(() => {
    if (!publishedId || !showAvailability) return;
    const addIfConfirmed = (reg) => {
      if (!reg || reg.confirmation_status !== 'confirmed') return;
      const newP = participantFromReg(reg);
      setParticipants(prev => {
        if (prev.some(p => sameCouple(p, newP))) return prev;
        return [...prev, newP];
      });
    };
    // UPDATE: si deja de estar confirmada sale del elenco; si sigue
    // confirmada se refrescan categoría/nombre/disponibilidad (o entra).
    const upsertFromUpdate = (reg) => {
      if (!reg) return;
      if (reg.confirmation_status !== 'confirmed') {
        setParticipants(prev => prev.some(p => p.id === reg.id) ? prev.filter(p => p.id !== reg.id) : prev);
        return;
      }
      const newP = participantFromReg(reg);
      setParticipants(prev => {
        if (prev.some(p => p.id === reg.id)) {
          // El nombre no se toca: el admin puede haberlo retocado a mano.
          return prev.map(p => p.id === reg.id ? { ...p, category: newP.category, prefRules: newP.prefRules, prefNames: newP.prefNames } : p);
        }
        if (prev.some(p => sameCouple(p, newP))) return prev;
        return [...prev, newP];
      });
    };
    const channel = supabase
      .channel(`tournament-avail-${publishedId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'tournament_registrations',
        filter: `tournament_id=eq.${publishedId}`
      }, (payload) => addIfConfirmed(payload.new))
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'tournament_registrations',
        filter: `tournament_id=eq.${publishedId}`
      }, (payload) => upsertFromUpdate(payload.new))
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [publishedId, showAvailability]);

  const handleResetTournament = async () => {
    // Avisar de las inscripciones con pago registrado que se van a perder.
    const { count: paidCount } = await supabase
      .from('tournament_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentKey)
      .eq('payment_status', 'paid');
    // Y los jugadores sueltos del mixing (si la tabla aún no existe en la base
    // de datos, la consulta falla y cuentan 0).
    const { count: paidSueltos } = await supabase
      .from('tournament_individual_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentKey)
      .eq('payment_status', 'paid');
    const totalPagadas = (paidCount || 0) + (paidSueltos || 0);
    const paidWarning = totalPagadas > 0
      ? `\n\n⚠️ Hay ${totalPagadas} inscripción(es) con pago registrado que se borrarán.`
      : '';
    const ok = await confirmDialog(
      '¿Estás seguro de que quieres borrar este torneo y empezar uno nuevo? Se perderán todas las parejas, las inscripciones online y el cuadro generado, y el torneo dejará de estar publicado.' + paidWarning,
      { title: 'Reiniciar torneo', okText: 'Borrar y empezar', danger: true }
    );
    if (!ok) return;
    const freshConfig = { name: '', categories: 'Masculino, Femenino', startDate: '', endDate: '', registrationDeadline: '', registrationDeadlineTime: '23:59', startHour: '09:00', endHour: '22:00', firstDayStartHour: '16:00', courtsCount: 2, courtStartHours: {}, matchDurationByCategory: { 'Masculino': 60, 'Femenino': 60 }, formatByCategory: {}, dualCategoryMaxMatches: 1, restMinutesBetweenMatches: 30 };
    // La fila sigue existiendo en Supabase: hay que reiniciarla ahí también
    // (y pasarla a borrador). Antes solo se vaciaba el estado local, el
    // autosave escribía la config vacía y el torneo seguía público con
    // status 'open', aceptando inscripciones, y con las viejas colgando.
    // Antes de borrar inscripciones, que esta pantalla esté al día y guardando
    // (si no, se borraban y luego no se podía reiniciar el torneo).
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho('reiniciado el torneo'); return; }
    if (alDia && alDia.data) { marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho('reiniciado el torneo', 'fuera'); return; }
    // Primero los jugadores sueltos del mixing. Si la tabla aún no existe en la
    // base de datos (PGRST205 / 42P01), no hay nada que borrar.
    const { error: sueltosErr } = await supabase.from('tournament_individual_registrations').delete().eq('tournament_id', tournamentKey);
    if (sueltosErr && !['PGRST205', '42P01'].includes(sueltosErr.code)) { toast('Error al borrar los jugadores sueltos: ' + sueltosErr.message, 'error'); return; }
    const { error: regErr } = await supabase.from('tournament_registrations').delete().eq('tournament_id', tournamentKey);
    if (regErr) { toast('Error al borrar inscripciones: ' + regErr.message, 'error'); return; }
    const { error } = await escribirConfig({ ...freshConfig, rounds: {}, consRounds: {}, participants: [], phase: 'config' }, { name: 'Torneo', status: 'draft' }, false);
    if (error) { toast('Error al reiniciar el torneo: ' + error.message, 'error'); return; }
    localStorage.removeItem(`padel_medina_tournament_${tournamentKey}`);
    setDbStatus('draft');
    setPhase('config');
    setTConfig(freshConfig);
    setParticipants([]);
    setRounds({});
    setConsRounds({});
    setRegsList([]);
    setSueltos([]);
    setMixElegido(null);
    setMixPropuesta(null);
    setNewCouple('');
    setNewCoupleCategory('Masculino');
    // publishedId se mantiene: siempre es tournamentKey (la fila existe).
  };

  const handlePublish = async () => {
    try {
      const config = { ...tConfig, rounds, consRounds, participants, phase };
      const { error } = await escribirConfig(config, { name: tConfig.name || 'Torneo', status: 'open' });
      if (error) throw error;
      setPublishedId(tournamentKey);
      setDbStatus('open');
      toast('¡Torneo publicado! Ya aparece en la página pública y puedes enviar el enlace a los jugadores.', 'success');
    } catch (e) {
      console.error(e);
      toast('Error al publicar el torneo: ' + (e.message || e));
    }
  };

  // ── Cartel del torneo ─────────────────────────────────────────────────────
  // Se guarda en el bucket público "event-posters" (carpeta torneos/) en dos
  // tamaños: el cartel para la página de inscripción y una imagen de 1200×630
  // para la vista previa del enlace en WhatsApp y compañía. Las URLs viajan en
  // la config del torneo (posterUrl, posterOgUrl) con el autosave de siempre.
  const subirCartel = async (archivo) => {
    if (!archivo) return;
    setSubiendoCartel(true);
    try {
      const { cartel, vistaPrevia } = await prepararCartel(archivo);
      const subir = async (ruta, blob) => {
        const { error } = await supabase.storage.from('event-posters').upload(ruta, blob, { upsert: true, contentType: 'image/jpeg', cacheControl: '3600' });
        if (error) throw error;
        const { data } = supabase.storage.from('event-posters').getPublicUrl(ruta);
        // La ruta se reutiliza (upsert): sin el parámetro de versión, el
        // navegador y WhatsApp seguirían enseñando el cartel viejo.
        return `${data.publicUrl}?v=${Date.now()}`;
      };
      const posterUrl = await subir(`torneos/${tournamentKey}.jpg`, cartel);
      const posterOgUrl = await subir(`torneos/${tournamentKey}-og.jpg`, vistaPrevia);
      setTConfig(prev => ({ ...prev, posterUrl, posterOgUrl }));
      toast('Cartel guardado: saldrá en la página de inscripción y al compartir el enlace.', 'success');
    } catch (e) {
      console.error('No se pudo subir el cartel:', e);
      toast('No se pudo subir el cartel: ' + (e.message || e), 'error');
    } finally {
      setSubiendoCartel(false);
    }
  };

  const quitarCartel = async () => {
    const ok = await confirmDialog('¿Quitar el cartel del torneo?', { danger: true, okText: 'Quitar cartel' });
    if (!ok) return;
    setTConfig(prev => {
      const next = { ...prev };
      delete next.posterUrl;
      delete next.posterOgUrl;
      return next;
    });
    supabase.storage.from('event-posters')
      .remove([`torneos/${tournamentKey}.jpg`, `torneos/${tournamentKey}-og.jpg`])
      .then(({ error }) => { if (error) console.warn('No se pudo borrar el cartel del almacén:', error.message); });
  };

  // ── Inscripciones: cargar, marcar como pagado, exportar CSV ───────────────
  const loadRegistrations = async () => {
    if (!publishedId) return;
    setLoadingRegs(true);
    const { data, error } = await supabase
      .from('tournament_registrations')
      .select('*')
      .eq('tournament_id', publishedId)
      .order('created_at', { ascending: true });
    if (error) {
      toast('Error al cargar inscripciones: ' + error.message);
      setLoadingRegs(false);
      return;
    }
    setRegsList(data || []);
    setLoadingRegs(false);
  };

  // ── Mixing (7/12/2026): jugadores que se apuntan solos ─────────────────
  // En un torneo con config.registrationMode = 'individual' cada jugador se
  // apunta solo (tabla tournament_individual_registrations) y el club le
  // forma pareja aquí. Una pareja formada es una inscripción de pareja normal
  // (tournament_registrations, ya confirmada, con la unión de las horas «no
  // puede» de los dos) y los dos sueltos apuntan a ella con pareja_id. Desde
  // ahí sigue el camino de siempre (participants, cuadro, correos). Deshacerla
  // = borrar esa fila: la base de datos suelta a los dos (ON DELETE SET NULL).
  const esIndividual = esInscripcionIndividual(tConfig);
  const cargarSueltos = async ({ silencioso = false } = {}) => {
    if (!publishedId) return;
    setLoadingSueltos(true);
    const { data, error } = await supabase
      .from('tournament_individual_registrations')
      .select('*')
      .eq('tournament_id', publishedId)
      .order('created_at', { ascending: true });
    setLoadingSueltos(false);
    if (error) {
      if (!silencioso) toast('No se han podido cargar los jugadores sueltos: ' + error.message, 'error');
      return;
    }
    setSueltos(data || []);
  };
  // Al entrar en la fase de inscripción de un torneo individual: para el
  // contador del botón «Formar parejas» y el aviso al generar el cuadro.
  useEffect(() => {
    if (publishedId && esIndividual && phase === 'setup') cargarSueltos({ silencioso: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishedId, esIndividual, phase]);

  const openRegistrationsPanel = async () => {
    setShowRegistrations(true);
    // Los sueltos, para reconocer las parejas que ha formado el club.
    await Promise.all([loadRegistrations(), cargarSueltos({ silencioso: true })]);
  };

  const abrirMixing = async () => {
    setMixElegido(null);
    setMixPropuesta(null);
    setShowMixing(true);
    await Promise.all([cargarSueltos(), loadRegistrations()]);
  };

  // Antes de tocar parejas: esta pantalla tiene que estar guardando y al día
  // (la pareja entra o sale de «participants», que va con el autoguardado).
  const mixingAlDia = async (que) => {
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho(que); return false; }
    if (alDia && alDia.data) { marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho(que, 'fuera'); return false; }
    return true;
  };

  // ── Americano (7/12/2026) ──────────────────────────────────────────────
  // Inscripción individual y, en vez de formar parejas fijas, las parejas
  // cambian en cada ronda: «🎾 Americano» (AmericanoPanel) reparte las rondas
  // y apunta los resultados en tConfig.americano.
  const esAmericanoT = esAmericano(tConfig);
  // Con las inscripciones de pareja: en el americano no se usan y el panel
  // avisa si hay alguna (de antes de hacerlo americano).
  const cargarAmericano = () => Promise.all([cargarSueltos(), loadRegistrations()]);
  const abrirAmericano = async () => {
    setShowAmericano(true);
    await cargarAmericano();
  };
  // Publicar (o quitar de la web) el americano: la misma bandera que el
  // cuadro (bracketPublished), que también cierra las inscripciones. Se
  // guarda al momento, con lo último de la pantalla (sin correos: no hay
  // parejas a las que avisar).
  const publicarAmericano = async (publicar) => {
    if (!publishedId) return;
    const que = publicar ? 'publicado el americano' : 'quitado el americano de la web';
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho(que); return; }
    if (alDia && alDia.data) { marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho(que, 'fuera'); return; }
    let texto;
    if (publicar) {
      texto = 'Los jugadores verán en la web del torneo las rondas (quién juega con quién, a qué hora y en qué pista), los resultados y la clasificación.\n\nAl publicarlo se cierran las inscripciones.\n\nOjo: las apps de las tiendas hasta la 1.1.7 todavía no enseñan las rondas. Quien las use tiene que mirarlas en padelmedina.com desde el navegador (el enlace del correo ya abre la web).';
      const deadlineStr = tConfig.registrationDeadline;
      const deadlineTime = tConfig.registrationDeadlineTime || '23:59';
      if (deadlineStr && serverNowMs() < new Date(`${deadlineStr}T${deadlineTime}:00`).getTime()) {
        const fmtDay = new Date(deadlineStr + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
        texto = `⚠️ El plazo de inscripción todavía está abierto hasta el ${fmtDay} a las ${deadlineTime}.\n\n${texto}`;
      }
    } else {
      texto = 'Dejará de verse en la web, y el enlace del torneo vuelve a la inscripción (si el plazo sigue abierto, se puede apuntar gente otra vez).';
    }
    const ok = await confirmDialog(texto, publicar
      ? { title: 'Publicar el americano', okText: 'Publicar' }
      : { title: 'Quitar de la web', okText: 'Quitar', danger: true });
    if (!ok) return;
    const foto = ultimaFotoRef.current?.config || { ...tConfig, rounds, consRounds, participants, phase };
    const { error, conflicto } = await escribirConfig({ ...foto, bracketPublished: publicar }, publicar ? { status: 'open' } : {}, false);
    if (error) {
      // Con conflicto ya sale la barra roja y su aviso.
      if (!conflicto) toast(`No se ha ${que}: ${error.message || error}`, 'error', 9000);
      return;
    }
    setTConfig(prev => ({ ...prev, bracketPublished: publicar }));
    toast(publicar ? '📢 Americano publicado en la web.' : '🙈 El americano ya no se ve en la web.', 'success');
    if (publicar) await avisarAmericanoPorCorreo();
  };
  // Al publicarlo, el correo de «cuadro publicado» (el mismo de los cuadros)
  // a los que salen en las rondas y tienen correo: su correo de inscripción
  // les dice que se les avisará. Solo si el admin dice que sí. Los apuntados
  // que no están en ninguna ronda (categoría sin repartir, apuntados después
  // o dejados fuera) no lo reciben: no se encontrarían en la página.
  // El enlace es /americano/<id> (la misma página que /torneos/<id>/cuadro)
  // para que la app de Android de las tiendas no se lo quede (ver App.jsx).
  const avisarAmericanoPorCorreo = async () => {
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const correoDe = (s) => (s.player1_email || '').trim().toLowerCase();
    const foto = ultimaFotoRef.current?.config || tConfig;
    const enRondas = new Set();
    categoriasAmericano(foto).forEach((c) => {
      normalizarAmericano(foto.americano?.[c]).rondas.forEach((r) => {
        r.partidos.forEach((p) => [...p.a, ...p.b].forEach((id) => enRondas.add(id)));
        r.descansan.forEach((id) => enRondas.add(id));
      });
    });
    const emails = [...new Set(sueltos
      .filter(s => enRondas.has(s.id))
      .map(correoDe)
      .filter(e => emailRe.test(e)))];
    // Personas (por correo) que se quedan sin aviso: quien está en dos
    // categorías y sale en las rondas de una ya lo recibe por esa.
    const avisados = new Set(emails);
    const sinRonda = new Set(sueltos
      .filter(s => !enRondas.has(s.id))
      .map(correoDe)
      .filter(e => emailRe.test(e) && !avisados.has(e))).size;
    if (emails.length === 0) return;
    const nota = sinRonda === 0 ? ''
      : sinRonda === 1 ? ' (Hay 1 apuntado que no está en ninguna ronda: a ese no se le avisa.)'
      : ` (Hay ${sinRonda} apuntados que no están en ninguna ronda: a esos no se les avisa.)`;
    const ok = await confirmDialog(
      `¿Avisamos por correo a ${emails.length === 1 ? 'el jugador de las rondas' : `los ${emails.length} jugadores de las rondas`} de que ya pueden verlas en la web?${nota}`,
      { title: 'Avisar por correo', okText: 'Sí, avisar', cancelText: 'No' }
    );
    if (!ok) return;
    try {
      const { data: fnData, error: fnErr } = await supabase.functions.invoke('send-bracket-published', {
        body: { emails, tournamentName: tConfig.name || 'Torneo', tournamentUrl: `${origenPublico()}/americano/${publishedId}`, kind: 'published' },
      });
      if (fnErr || (fnData && fnData.error)) {
        toast(`Error al enviar correos: ${fnErr?.message || fnData?.error || 'desconocido'}`, 'error');
        return;
      }
      const sent = fnData?.sent ?? emails.length;
      const failed = fnData?.failed ?? 0;
      toast(`📧 Enviado a ${sent} jugador${sent === 1 ? '' : 'es'}${failed > 0 ? ` (${failed} fallido${failed === 1 ? '' : 's'})` : ''}`, 'success');
    } catch (e) {
      toast('Error al enviar correos: ' + (e.message || e), 'error');
    }
  };

  // Forma la pareja A + B (dos sueltos de la misma categoría y sin pareja).
  // Devuelve true si la ha creado.
  const formarPareja = async (x, y) => {
    if (!publishedId || !x || !y || x.id === y.id) return false;
    // Jugador 1, el que se apuntó antes: el nombre de la pareja sale igual
    // aquí, en Inscripciones y en el cuadro.
    const [a, b] = String(y.created_at || '') < String(x.created_at || '') ? [y, x] : [x, y];
    if (a.category !== b.category) { toast('Solo se pueden juntar jugadores de la misma categoría.', 'error'); return false; }
    if (a.pareja_id || b.pareja_id) { toast('Alguno de los dos ya tiene pareja.', 'error'); return false; }
    const fila = {
      tournament_id: publishedId,
      category: a.category,
      player1_name: a.player1_name,
      player1_email: a.player1_email,
      player1_phone: a.player1_phone,
      player1_shirt_size: a.player1_shirt_size,
      player2_name: b.player1_name,
      player2_email: b.player1_email,
      player2_phone: b.player1_phone,
      player2_shirt_size: b.player1_shirt_size,
      unavailable_times: unirNoDisponibles(a.unavailable_times, b.unavailable_times, hoursToRanges, activeDays),
      // La cuota la paga cada jugador en su inscripción suelta, no la pareja.
      payment_status: 'not_required',
      payment_method: null,
      amount_paid: null,
      // Nace confirmada: así no se manda el aviso de «nueva inscripción».
      confirmation_status: 'confirmed',
      confirmed_at: new Date().toISOString(),
    };
    const { data: creada, error } = await supabase.from('tournament_registrations').insert(fila).select().single();
    if (error || !creada) {
      toast(error?.code === '23505'
        ? `Ya hay una pareja «${a.player1_name} y ${b.player1_name}» inscrita en ${a.category}.`
        : 'No se ha podido formar la pareja: ' + (error?.message || 'sin respuesta'), 'error', 8000);
      return false;
    }
    // Se apunta en los dos sueltos, solo si siguen sin pareja: si otro
    // dispositivo ha emparejado a alguno mientras tanto, se deshace.
    const { data: enlazados, error: errEnlace } = await supabase
      .from('tournament_individual_registrations')
      .update({ pareja_id: creada.id })
      .in('id', [a.id, b.id])
      .is('pareja_id', null)
      .select('id');
    if (errEnlace || (enlazados || []).length !== 2) {
      await supabase.from('tournament_registrations').delete().eq('id', creada.id);
      toast(errEnlace
        ? 'No se ha podido formar la pareja: ' + errEnlace.message
        : 'Alguno de los dos ya tenía pareja (desde otro dispositivo). He vuelto a cargar la lista.', 'error', 8000);
      await cargarSueltos();
      return false;
    }
    setSueltos(prev => prev.map(s => ((s.id === a.id || s.id === b.id) ? { ...s, pareja_id: creada.id } : s)));
    setRegsList(prev => (prev.some(r => r.id === creada.id) ? prev : [...prev, creada]));
    const nuevaP = participantFromReg(creada);
    setParticipants(prev => (prev.some(p => sameCouple(p, nuevaP)) ? prev : [...prev, nuevaP]));
    warnIfDrawn(creada.category, `Pareja nueva: ${nuevaP.name}.`);
    return true;
  };

  const formarParejaElegida = async (a, b) => {
    if (mixTrabajando) return;
    if (!(await mixingAlDia('formado la pareja'))) return;
    setMixTrabajando(true);
    try {
      if (await formarPareja(a, b)) {
        setMixElegido(null);
        // Una propuesta abierta puede llevar a alguno de los dos: fuera.
        setMixPropuesta(null);
        toast(`🔀 Pareja formada: ${a.player1_name} y ${b.player1_name}.`, 'success');
      }
    } finally {
      setMixTrabajando(false);
    }
  };

  // Propuesta por horarios para los sueltos sin pareja de la categoría `cat`
  // (ver sugerirParejas en utils/mixing.js). No crea nada todavía.
  const proponerParejas = (cat) => {
    const libres = sueltos.filter(s => s.category === cat && !s.pareja_id);
    if (libres.length < 2) { toast('Hacen falta al menos 2 jugadores sin pareja en esta categoría.', 'error'); return; }
    const dur = parseInt(tConfig.matchDurationByCategory?.[cat], 10) || 60;
    const { parejas, sobra } = sugerirParejas(
      libres.map(s => ({ ...s, prefRules: s.unavailable_times || [] })),
      crearParrilla(tConfig),
      dur,
    );
    setMixElegido(null);
    setMixPropuesta({ cat, parejas, sobra });
  };

  const crearPropuesta = async () => {
    if (!mixPropuesta || mixTrabajando) return;
    if (!(await mixingAlDia('formado ninguna pareja'))) return;
    const { parejas } = mixPropuesta;
    setMixTrabajando(true);
    let hechas = 0;
    try {
      // Si falla una (otro dispositivo, pareja repetida), se sigue con las demás.
      for (const p of parejas) {
        if (await formarPareja(p.a, p.b)) hechas += 1;
      }
    } finally {
      setMixTrabajando(false);
      setMixPropuesta(null);
    }
    if (hechas === parejas.length) toast(`🔀 ${hechas} pareja${hechas === 1 ? '' : 's'} formada${hechas === 1 ? '' : 's'}.`, 'success');
    else toast(`Se han formado ${hechas} de ${parejas.length} parejas. Revisa los jugadores que siguen sin pareja.`, 'error', 9000);
  };

  const deshacerPareja = async (pairId) => {
    if (mixTrabajando) return;
    const miembros = sueltos.filter(s => s.pareja_id === pairId);
    const fila = regsList.find(r => r.id === pairId);
    const nombre = fila ? `${fila.player1_name} y ${fila.player2_name}` : miembros.map(s => s.player1_name).join(' y ');
    const cat = fila?.category || miembros[0]?.category || '';
    const ok = await confirmDialog(
      `¿Deshacer la pareja "${nombre}" (${cat})?\n\nLos dos vuelven a la lista de jugadores sin pareja. Si la pareja ya está en el cuadro, habrá que volver a generarlo.`,
      { title: 'Deshacer pareja', okText: 'Deshacer', danger: true }
    );
    if (!ok) return;
    if (!(await mixingAlDia('deshecho la pareja'))) return;
    setMixTrabajando(true);
    const { error } = await supabase.from('tournament_registrations').delete().eq('id', pairId);
    setMixTrabajando(false);
    if (error) { toast('No se ha podido deshacer la pareja: ' + error.message, 'error'); return; }
    setSueltos(prev => prev.map(s => (s.pareja_id === pairId ? { ...s, pareja_id: null } : s)));
    setRegsList(prev => prev.filter(r => r.id !== pairId));
    setParticipants(prev => prev.filter(p => p.id !== pairId));
    setMixPropuesta(null);
    toast('↩️ Pareja deshecha: los dos vuelven a estar sin pareja.', 'success');
    warnIfDrawn(cat, 'La pareja deshecha estaba en el cuadro.');
  };

  const borrarSuelto = async (s) => {
    if (s.pareja_id) { toast('Este jugador tiene pareja: primero deshaz la pareja.', 'error'); return; }
    const ok = await confirmDialog(
      `¿Borrar la inscripción de "${s.player1_name}" (${s.category})?\n\nEsta acción no se puede deshacer.`,
      { title: 'Borrar jugador', okText: 'Borrar', danger: true }
    );
    if (!ok) return;
    const { error } = await supabase.from('tournament_individual_registrations').delete().eq('id', s.id);
    if (error) { toast('Error al borrar el jugador: ' + error.message, 'error'); return; }
    setSueltos(prev => prev.filter(x => x.id !== s.id));
    setMixElegido(prev => (prev === s.id ? null : prev));
    setMixPropuesta(null);
    toast('🗑️ Jugador borrado.', 'success');
  };

  // Pago en el club de un jugador suelto: su cuota (por jugador, ×1).
  const cambiarPagoSuelto = async (s) => {
    const pagar = s.payment_status !== 'paid';
    if (!pagar) {
      const ok = await confirmDialog(
        `¿Marcar como PENDIENTE el pago de "${s.player1_name}" (${s.category})?\n\nSe borrarán el importe y la fecha de cobro guardados.`,
        { title: 'Marcar pago pendiente', okText: 'Marcar pendiente', danger: true }
      );
      if (!ok) return;
    }
    const fee = parseFloat(tConfig.registrationFeeAmount || 0);
    const updates = pagar
      ? { payment_status: 'paid', paid_at: new Date().toISOString(), payment_method: 'manual', amount_paid: fee > 0 ? fee : null }
      : { payment_status: 'pending', paid_at: null, amount_paid: null, payment_method: null };
    const { error } = await supabase.from('tournament_individual_registrations').update(updates).eq('id', s.id);
    if (error) { toast('Error al guardar el pago: ' + error.message, 'error'); return; }
    setSueltos(prev => prev.map(x => (x.id === s.id ? { ...x, ...updates } : x)));
  };

  // Confirma o rechaza una inscripción y dispara el correo a la pareja.
  // action: 'confirm' | 'reject'.
  const setRegistrationConfirmation = async (reg, action) => {
    if (!reg) return;
    const verb = action === 'confirm' ? 'CONFIRMAR' : 'RECHAZAR';
    const ok = await confirmDialog(
      `¿${verb} la pareja "${reg.player1_name} y ${reg.player2_name}" (${reg.category})?\n\nSe enviará un correo a la pareja.`,
      { title: action === 'confirm' ? 'Confirmar inscripción' : 'Rechazar inscripción', okText: action === 'confirm' ? 'Confirmar' : 'Rechazar', danger: action === 'reject' }
    );
    if (!ok) return;

    const newStatus = action === 'confirm' ? 'confirmed' : 'rejected';
    const updates = { confirmation_status: newStatus, confirmed_at: newStatus === 'confirmed' ? new Date().toISOString() : null };

    const { error: updErr } = await supabase
      .from('tournament_registrations')
      .update(updates)
      .eq('id', reg.id);
    if (updErr) { toast('Error al actualizar la inscripción: ' + updErr.message); return; }

    // Optimistic update local
    setRegsList(prev => prev.map(r => r.id === reg.id ? { ...r, ...updates } : r));
    // El elenco del cuadro (participants) tiene que reflejarlo: una pareja
    // rechazada sale, y una confirmada entra sin depender de "Sincronizar".
    if (newStatus === 'rejected') {
      setParticipants(prev => prev.filter(p => p.id !== reg.id));
      warnIfDrawn(reg.category, 'La pareja rechazada estaba en el cuadro.');
    } else {
      const newP = participantFromReg({ ...reg, ...updates });
      setParticipants(prev => prev.some(p => sameCouple(p, newP)) ? prev : [...prev, newP]);
    }

    // Disparamos el correo. Si falla solo avisamos: el cambio de estado ya está guardado.
    const emails = [reg.player1_email, reg.player2_email]
      .map(e => (e || '').trim())
      .filter(Boolean);
    if (emails.length === 0) {
      toast(`Pareja ${action === 'confirm' ? 'confirmada' : 'rechazada'} en BBDD, pero no había ningún correo guardado y no se ha podido avisar.`);
      return;
    }
    try {
      const { error: fnErr, data } = await supabase.functions.invoke('send-tournament-confirmation', {
        body: {
          action,
          emails,
          coupleName: `${reg.player1_name} y ${reg.player2_name}`,
          tournamentName: tConfig.name,
          category: reg.category,
        },
      });
      if (fnErr || (data && data.error)) {
        console.error('send-tournament-confirmation error', fnErr || data?.error);
        toast(`Estado guardado, pero el correo no se pudo enviar: ${fnErr?.message || data?.error || 'desconocido'}`);
      }
    } catch (e) {
      console.error('invoke error', e);
      toast(`Estado guardado, pero el correo no se pudo enviar: ${e?.message || e}`);
    }
  };

  // Etiqueta legible del método de pago para la columna y el CSV.
  const paymentMethodLabel = (m) => ({
    redsys: '💳 Tarjeta (TPV)',
    manual: '🏪 En el club',
    card: '💳 Tarjeta',
    club: '🏪 En el club',
  }[m] || '');

  const markRegistrationPaid = async (reg) => {
    const currentStatus = reg.payment_status;
    const newStatus = currentStatus === 'paid' ? 'pending' : 'paid';
    // Desmarcar un pago (paid → pending): pedir confirmación y proteger los
    // cobros por tarjeta. Un pago por TPV (payment_method 'redsys') NO se puede
    // desmarcar aquí: la fila la fijó la pasarela y borrarla a mano dejaría el
    // cobro real sin reflejo. Para devolverlo se usa el panel de Redsys.
    if (newStatus === 'pending') {
      if (reg.payment_method === 'redsys') {
        toast('Este pago se cobró por tarjeta (TPV) y no se puede marcar como pendiente desde aquí. Si hay que devolverlo, hazlo desde el panel de Redsys.', 'error');
        return;
      }
      const ok = await confirmDialog(
        `¿Marcar como PENDIENTE el pago de "${reg.player1_name} y ${reg.player2_name}" (${reg.category})?\n\nSe borrarán el importe y la fecha de cobro guardados.`,
        { title: 'Marcar pago pendiente', okText: 'Marcar pendiente', danger: true }
      );
      if (!ok) return;
    }
    const updates = { payment_status: newStatus };
    if (newStatus === 'paid') {
      updates.paid_at = new Date().toISOString();
      updates.payment_method = 'manual';
      const fee = parseFloat(tConfig.registrationFeeAmount || 0);
      // La cuota es por jugador; se guarda el importe por pareja, igual que
      // hace el TPV con Ds_Amount (TournamentRegistration cobra fee * 2).
      if (fee > 0) updates.amount_paid = fee * 2;
    } else {
      updates.paid_at = null;
      updates.amount_paid = null;
      updates.payment_method = null;
    }
    const { error } = await supabase
      .from('tournament_registrations')
      .update(updates)
      .eq('id', reg.id);
    if (error) { toast('Error: ' + error.message); return; }
    setRegsList(prev => prev.map(r => r.id === reg.id ? { ...r, ...updates } : r));
  };

  const csvEscape = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    if (s.includes('"') || s.includes(',') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const downloadRegistrationsCsv = () => {
    const manualOnly = participants.filter(p => !regsList.some(r => r.id === p.id));
    // En el americano, los jugadores (se apuntan solos: una fila cada uno).
    const delAmericano = esAmericanoT ? sueltos : [];
    if (regsList.length === 0 && manualOnly.length === 0 && delAmericano.length === 0) { toast('No hay inscripciones que exportar.', 'error'); return; }
    const headers = ['Origen','Categoría','Jugador 1','Email 1','Tel 1','Talla 1','Jugador 2','Email 2','Tel 2','Talla 2','Estado pago','Método pago','Importe','Pagado en','Fecha inscripción'];
    const onlineRows = regsList.map(r => [
      'Online',
      r.category,
      r.player1_name, r.player1_email, r.player1_phone, r.player1_shirt_size || r.shirt_size || '',
      r.player2_name, r.player2_email, r.player2_phone, r.player2_shirt_size || '',
      r.payment_status,
      paymentMethodLabel(r.payment_method),
      r.amount_paid != null ? Number(r.amount_paid).toFixed(2) : '',
      r.paid_at ? new Date(r.paid_at).toLocaleString('es-ES') : '',
      r.created_at ? new Date(r.created_at).toLocaleString('es-ES') : '',
    ]);
    const manualRows = manualOnly.map(p => [
      'Manual',
      p.category || '',
      p.name, '', '', p.player1_shirt_size || '',
      '', '', '', p.player2_shirt_size || '',
      '', '', '', '', '',
    ]);
    const americanoRows = delAmericano.map(s => [
      s.player1_email || s.player1_phone ? 'Online (americano)' : 'En el club (americano)',
      s.category || '',
      s.player1_name, s.player1_email || '', s.player1_phone || '', s.player1_shirt_size || '',
      '', '', '', '',
      s.payment_status || '',
      paymentMethodLabel(s.payment_method),
      s.amount_paid != null ? Number(s.amount_paid).toFixed(2) : '',
      s.paid_at ? new Date(s.paid_at).toLocaleString('es-ES') : '',
      s.created_at ? new Date(s.created_at).toLocaleString('es-ES') : '',
    ]);
    const csv = [headers, ...onlineRows, ...manualRows, ...americanoRows].map(row => row.map(csvEscape).join(',')).join('\n');
    // BOM para que Excel detecte UTF-8 con tildes
    descargarTexto('\uFEFF' + csv, `inscripciones_${(tConfig.name || 'torneo').replace(/[^a-z0-9]+/gi, '_')}.csv`, 'text/csv;charset=utf-8;');
  };

  const syncRegistrations = async () => {
    if (!publishedId) return;
    setSyncing(true);
    try {
      const { data, error } = await supabase.from('tournament_registrations')
        .select('*')
        .eq('tournament_id', publishedId);

      if (error) throw error;

      // Solo entran al cuadro las parejas confirmadas por el admin.
      // Las pendientes y rechazadas se quedan fuera hasta que se confirmen.
      const confirmed = (data || []).filter(r => r.confirmation_status === 'confirmed');
      const pendingCount = (data || []).filter(r => (r.confirmation_status || 'pending') === 'pending').length;

      // Dedupe por id o por nombre+categoría (sameCouple). El recuento del
      // aviso sale del estado actual; la escritura es funcional para no
      // pisar parejas añadidas mientras llegaba la consulta (realtime/manual).
      const toAdd = confirmed.map(participantFromReg);
      const newParticipants = toAdd.filter(n => !participants.some(p => sameCouple(p, n)));

      if (newParticipants.length > 0) {
        setParticipants(prev => {
          const fresh = toAdd.filter(n => !prev.some(p => sameCouple(p, n)));
          return fresh.length ? [...prev, ...fresh] : prev;
        });
        toast(
          `Se han añadido ${newParticipants.length} pareja(s) confirmada(s) desde la web.` +
          (pendingCount > 0 ? `\n\n⚠️ Hay ${pendingCount} pareja(s) pendiente(s) de validar — no entran al cuadro hasta que las confirmes.` : '')
        );
      } else {
        toast(
          'No hay inscripciones confirmadas nuevas.' +
          (pendingCount > 0 ? `\n\n⚠️ Hay ${pendingCount} pareja(s) pendiente(s) de validar.` : '')
        );
      }
    } catch (e) {
      console.error(e);
      toast('Error al sincronizar las inscripciones online.', 'error');
    }
    setSyncing(false);
  };

  const handleUpdateDeadline = async () => {
    if (!publishedId) return;
    try {
      const config = { ...tConfig, rounds, consRounds, participants, phase };
      const { error } = await escribirConfig(config);
      if (error) throw error;
      toast('Plazo de inscripción actualizado.');
    } catch (e) {
      console.error(e);
      toast('Error al actualizar el plazo.', 'error');
    }
  };

  // Cierre/reapertura manual de inscripciones por parte del admin.
  // Independiente de la fecha límite — si está cerrado, la web pública
  // bloquea el formulario aunque el plazo aún no haya pasado.
  const toggleRegistrationClosed = async () => {
    if (!publishedId) { toast('Publica primero el torneo.'); return; }
    const closing = !tConfig.registrationClosed;
    if (closing) {
      const ok = await confirmDialog(
        '¿Cerrar las inscripciones ahora? Los jugadores no podrán apuntarse hasta que vuelvas a abrirlas.',
        { title: 'Cerrar inscripción', okText: 'Cerrar inscripción', danger: true }
      );
      if (!ok) return;
    }
    try {
      const newConfig = { ...tConfig, registrationClosed: closing };
      const config = { ...newConfig, rounds, consRounds, participants, phase };
      const { error } = await escribirConfig(config, {}, false);
      if (error) throw error;
      setTConfig(newConfig);
      toast(closing ? '🔒 Inscripciones cerradas.' : '🔓 Inscripciones reabiertas.');
    } catch (e) {
      console.error(e);
      toast('Error al actualizar el estado de las inscripciones.', 'error');
    }
  };

  const handlePublishBracket = async () => {
    if (!publishedId) {
      toast('Primero debes publicar el torneo (Fase 2).');
      return;
    }
    // No se publica ni se avisa por correo desde una pantalla desactualizada
    // o que no está guardando: el correo hablaría de un cuadro que no es el
    // que ven los jugadores.
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho('enviado nada'); return; }
    if (alDia && alDia.data) { marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho('enviado nada', 'fuera'); return; }
    const wasPublished = !!tConfig.bracketPublished;
    // Aviso si el plazo de inscripción aún está abierto: publicar el cuadro
    // antes de tiempo bloquea inscripciones que aún podrían llegar.
    const deadlineStr = tConfig.registrationDeadline;
    const deadlineTime = tConfig.registrationDeadlineTime || '23:59';
    if (!wasPublished && deadlineStr) {
      const deadlineMs = new Date(`${deadlineStr}T${deadlineTime}:00`).getTime();
      // Hora del servidor (no del navegador del admin) para que un reloj
      // mal puesto no salte el aviso de "plazo aún abierto".
      if (serverNowMs() < deadlineMs) {
        const fmtDay = new Date(deadlineStr + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
        const fmt = `${fmtDay} a las ${deadlineTime}`;
        const ok = await confirmDialog(
          `⚠️ El plazo de inscripción todavía está abierto hasta el ${fmt}.\n\n` +
          'Si publicas el cuadro ahora, el enlace público pasará a mostrar el cuadro y se cerrará la posibilidad de inscribirse.\n\n' +
          '¿Estás seguro de que quieres publicar el cuadro?',
          { title: 'Publicar cuadro', okText: 'Publicar cuadro', danger: true }
        );
        if (!ok) return;
      }
    }
    try {
      // En la primera publicación, marcamos bracketPublished=true en DB.
      // Si ya estaba publicado (re-publicar = solo notificar), saltamos
      // este paso porque la flag y el config ya están actualizados.
      if (!wasPublished) {
        // Si en la web hay un aviso del club (p. ej. "problemas técnicos"),
        // se pregunta si se quita al volver a publicar el cuadro.
        let quitarAviso = false;
        if (typeof tConfig.avisoPublico === 'string' && tConfig.avisoPublico.trim()) {
          quitarAviso = await confirmDialog(
            `En la web del torneo se ve este aviso:\n\n«${tConfig.avisoPublico.trim()}»\n\n¿Lo quitamos al publicar el cuadro?`,
            { title: 'Aviso en la web', okText: 'Sí, quitarlo', cancelText: 'No, dejarlo' }
          );
        }
        const { avisoPublico: _avisoAnterior, ...sinAviso } = tConfig;
        const tConfigWithFlag = { ...(quitarAviso ? sinAviso : tConfig), bracketPublished: true };
        const config = { ...tConfigWithFlag, rounds, consRounds, participants, phase };
        const { error } = await escribirConfig(config, { status: 'open' }, false);
        if (error) throw error;
        setTConfig(tConfigWithFlag);
        toast('🏆 Cuadro publicado. Elige a qué parejas avisar por correo.', 'success');
      }

      // Abrir el selector de destinatarios. El admin elige qué parejas
      // reciben el correo (por defecto todas las confirmadas con correo
      // válido). Esto evita el problema del rate-limit de Resend cuando
      // antes se mandaba todo de golpe.
      await openRecipientPicker(wasPublished ? 'updated' : 'published');
    } catch (e) {
      console.error(e);
      toast('Error al publicar el cuadro: ' + (e.message || e), 'error');
    }
  };

  // Abre el modal con la lista de parejas confirmadas + correo válido.
  // El admin marca/desmarca y al pulsar "Enviar" llama a la edge function
  // solo con los seleccionados.
  const openRecipientPicker = async (kind) => {
    if (!publishedId) return;
    try {
      const { data: regs, error } = await supabase
        .from('tournament_registrations')
        .select('id, category, player1_name, player2_name, player1_email, player2_email')
        .eq('tournament_id', publishedId)
        .eq('confirmation_status', 'confirmed')
        .order('category', { ascending: true })
        .order('player1_name', { ascending: true });
      if (error) throw error;
      const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      const withEmails = (regs || []).filter(r =>
        emailRe.test((r.player1_email || '').trim()) ||
        emailRe.test((r.player2_email || '').trim())
      );
      if (withEmails.length === 0) {
        toast('No hay parejas confirmadas con correo válido a las que avisar.', 'warning');
        return;
      }
      setRecipientPickerKind(kind);
      setRecipientPickerData(withEmails);
      setRecipientPickerSelected(new Set(withEmails.map(r => r.id)));
      // Si el torneo tiene un mensaje preparado para el próximo correo del
      // cuadro (config.notaCorreoCuadro), sale ya escrito y se puede cambiar.
      setRecipientPickerNota(typeof tConfig.notaCorreoCuadro === 'string' ? tConfig.notaCorreoCuadro : '');
      setRecipientPickerOpen(true);
    } catch (e) {
      toast('Error al cargar parejas: ' + (e.message || e), 'error');
    }
  };

  const sendBracketEmailsToSelected = async () => {
    if (recipientPickerSending) return;
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const selectedRegs = recipientPickerData.filter(r => recipientPickerSelected.has(r.id));
    const emails = Array.from(new Set(
      selectedRegs.flatMap(r => [r.player1_email, r.player2_email])
        .map(e => (e || '').trim().toLowerCase())
        .filter(e => emailRe.test(e))
    ));
    if (emails.length === 0) {
      toast('Marca al menos una pareja con correo válido.', 'warning');
      return;
    }
    setRecipientPickerSending(true);
    try {
      const tournamentUrl = `${origenPublico()}/torneos/${publishedId}/cuadro`;
      const { data: fnData, error: fnErr } = await supabase.functions.invoke('send-bracket-published', {
        body: {
          emails,
          tournamentName: tConfig.name || 'Torneo',
          tournamentUrl,
          kind: recipientPickerKind,
          ...(recipientPickerNota.trim() ? { nota: recipientPickerNota.trim().slice(0, 600) } : {}),
        },
      });
      if (fnErr || (fnData && fnData.error)) {
        toast(`Error al enviar correos: ${fnErr?.message || fnData?.error || 'desconocido'}`, 'error');
      } else {
        const sent = fnData?.sent ?? emails.length;
        const failed = fnData?.failed ?? 0;
        toast(`📧 Enviado a ${sent} jugador${sent === 1 ? '' : 'es'}${failed > 0 ? ` (${failed} fallido${failed === 1 ? '' : 's'})` : ''}`, 'success');
        setRecipientPickerOpen(false);
        // El mensaje preparado era para ESTE correo: no se repite en el siguiente.
        if (tConfig.notaCorreoCuadro) {
          setTConfig(prev => {
            const { notaCorreoCuadro: _usada, ...resto } = prev;
            return resto;
          });
        }
      }
    } catch (e) {
      toast('Error al enviar correos: ' + (e.message || e), 'error');
    } finally {
      setRecipientPickerSending(false);
    }
  };

  const addParticipant = (e) => {
    e.preventDefault();
    if (!newCouple.trim()) return;

    const catList = tConfig.categories.split(',').map(c => c.trim()).filter(Boolean);
    const assignedCat = newCoupleCategory || catList[0] || 'General';
    // Una categoría que no es del torneo (estado viejo de otro dispositivo)
    // no se guarda: al generar el cuadro acababa en la primera sin avisar.
    if (catList.length && !catList.includes(assignedCat)) {
      toast(`Elige una categoría válida del torneo (${catList.join(', ')}).`, 'error');
      return;
    }
    const normalizedName = toTitleCase(newCouple);

    // Detección de duplicados en la misma categoría (case/accent insensitive).
    const dup = participants.some(p =>
      p.category === assignedCat &&
      normalizeForCompare(p.name) === normalizeForCompare(normalizedName)
    );
    if (dup) {
      toast(`Ya hay una pareja "${normalizedName}" en la categoría ${assignedCat}.`, 'error');
      return;
    }

    setParticipants([...participants, {
      id: Date.now().toString(),
      name: normalizedName,
      category: assignedCat,
      prefRules: [],
      prefNames: []
    }]);
    setNewCouple('');
  };

  const removeParticipant = (id) => {
    setParticipants(participants.filter(p => p.id !== id));
  };

  const advanceWinnerMut = (rArray, rIdx, mIdx, winner) => {
    rArray[rIdx][mIdx].winner = winner;
    if (rIdx < rArray.length - 1) {
      const currentMatch = rArray[rIdx][mIdx];
      // nextSlot: routing personalizado, usado en partidos de la ronda PREVIA
      // — el ganador va a un slot concreto del cuadro principal en lugar de
      // seguir la regla estándar (matchIdx/2). En partidos normales no existe
      // y caemos al cálculo clásico.
      let nextMatchIdx, isTop;
      if (Number.isFinite(currentMatch.nextSlot)) {
        const targetSlot = currentMatch.nextSlot;
        nextMatchIdx = Math.floor(targetSlot / 2);
        isTop = targetSlot % 2 === 0;
      } else {
        nextMatchIdx = Math.floor(mIdx / 2);
        isTop = mIdx % 2 === 0;
      }
      const nextMatch = rArray[rIdx + 1][nextMatchIdx];
      const prevPlayer = isTop ? nextMatch.p1 : nextMatch.p2;
      const changed = prevPlayer?.id !== winner.id;
      if (isTop) nextMatch.p1 = winner;
      else nextMatch.p2 = winner;
      // Si cambió el jugador que avanza y la hora NO es manual, borramos la
      // hora para que el auto-scheduler la recalcule con las disponibilidades
      // de la nueva pareja.
      if (changed && !nextMatch.timeManual) nextMatch.time = null;

      // Limpiar el ganador y rastro de rondas futuras cuando el admin corrige
      // un ganador anterior. También borramos tiempos no-manuales aguas abajo
      // donde los jugadores se quedan "sin definir" (hay que re-programar).
      // SOLO si de verdad cambió la pareja que avanza: re-guardar el mismo
      // resultado (corregir un marcador) no puede tumbar las rondas siguientes.
      // Y el marcador del partido invalidado también se borra: ya no es de
      // esa pareja.
      if (changed) {
        let fR = rIdx + 1;
        let fM = nextMatchIdx;
        while (fR < rArray.length) {
           rArray[fR][fM].winner = null;
           rArray[fR][fM].score = null;
           const nextF = Math.floor(fM / 2);
           if (fR < rArray.length - 1) {
               const isTopF = fM % 2 === 0;
               const downstream = rArray[fR + 1][nextF];
               const downstreamPrev = isTopF ? downstream.p1 : downstream.p2;
               if (downstreamPrev?.id !== winner.id) {
                 if (isTopF) downstream.p1 = null;
                 else downstream.p2 = null;
                 if (!downstream.timeManual) downstream.time = null;
               }
           }
           fM = nextF;
           fR++;
        }
      }

      // Auto-advance if opponent in next round is a bye
      if ((isTop && nextMatch.p2?.isBye) || (!isTop && nextMatch.p1?.isBye)) {
         advanceWinnerMut(rArray, rIdx + 1, nextMatchIdx, winner);
      }
    }
  };

  // Liguilla+KO: el perdedor de cada semifinal va al partido de 3º y 4º
  // puesto (el match `isThirdPlace` que generateLiguillaKO deja en la última
  // ronda). Semi 0 → p1, semi 1 → p2. Si cambia la pareja, el partido se
  // reinicia porque su resultado anterior ya no vale.
  const syncThirdPlaceMut = (rArray, match, winner) => {
    if (!winner || match.isThirdPlace) return;
    const lastRound = rArray[rArray.length - 1];
    const third = lastRound?.find(m => m.isThirdPlace);
    if (!third || match.round !== rArray.length - 2) return; // solo semifinales
    const cur = rArray[match.round][match.matchIndex];
    const loser = winner.id === cur.p1?.id ? cur.p2 : cur.p1;
    const side = match.matchIndex === 0 ? 'p1' : 'p2';
    const newVal = loser && !loser.isBye ? loser : null;
    if (third[side]?.id !== newVal?.id) {
      third[side] = newVal;
      third.winner = null;
      third.score = null;
      if (!third.timeManual) third.time = null;
    }
  };

  // Abre el modal pre-generación con los formatos actuales pre-seleccionados.
  // Permite al admin confirmar/cambiar el formato por categoría antes de
  // disparar la generación, sin tener que volver a la pantalla de Config.
  const openFormatPicker = () => {
    if (participants.length < 2) {
      toast('Añade al menos 2 parejas para crear un torneo.');
      return;
    }
    if (!tConfig.startDate || !tConfig.endDate) {
      toast("Configura las fechas de inicio y fin del torneo antes de generar el cuadro.\n\nVuelve a Configuración y rellena los campos 'Fecha de Inicio' y 'Fecha de Fin'.");
      return;
    }
    const cats = (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean);
    const initial = {};
    const initialSel = {};
    cats.forEach(c => {
      initial[c] = tConfig.formatByCategory?.[c] || 'eliminatoria';
      // Por defecto NO marcamos ninguna: el admin elige explícitamente
      // qué categoría/s regenerar. Sin esto, si abre el modal y pulsa
      // Generar sin pensarlo, podría regenerar varias categorías a la vez
      // (incluyendo las que ya tenía hechas o las que no quería tocar).
      initialSel[c] = false;
    });
    setPickerFormats(initial);
    setPickerSelectedCats(initialSel);
    setPickerManualR0(false); // por defecto auto-schedule completo
    setPickerUseByes(false); // por defecto: ronda previa
    setShowFormatPicker(true);
    // Mixing: los que se apuntaron solos y aún no tienen pareja no entran.
    const sinPareja = esIndividual ? sueltos.filter(s => !s.pareja_id).length : 0;
    if (sinPareja > 0) {
      toast(`Hay ${sinPareja} jugador${sinPareja === 1 ? '' : 'es'} sin pareja (se apuntaron solos): no entran en el cuadro hasta que les formes pareja en «🔀 Formar parejas».`, 'info', 9000);
    }
  };

  // Aplica los formatos elegidos a tConfig y dispara la generación. La
  // generación regenera rounds/consRounds (es lo que hace generateBracket
  // de toda la vida) — no toca el resto de la config (fechas, pistas,
  // cabezas de serie, parejas, ni los horarios manuales que estaban en
  // matches que sigan existiendo si la pareja sigue en el cuadro).
  const confirmFormatPicker = () => {
    const newFormats = { ...(tConfig.formatByCategory || {}), ...pickerFormats };
    setTConfig(prev => ({ ...prev, formatByCategory: newFormats }));
    setShowFormatPicker(false);
    const manualR0 = pickerManualR0;
    const useByes = pickerUseByes;
    // Lista de categorías a regenerar EN ESTA pasada. Si ninguna está
    // marcada, asumimos "todas" (compatibilidad con el botón directo).
    const onlyCats = Object.entries(pickerSelectedCats).filter(([, v]) => v).map(([c]) => c);
    if (onlyCats.length === 0) {
      toast('Marca al menos una categoría para generar.', 'error');
      return;
    }
    // Pequeño delay para que el setState se aplique antes de generar
    setTimeout(() => generateBracket(newFormats, { manualR0, onlyCats, useByes }), 50);
  };

  const generateBracket = (overrideFormats, opts = {}) => {
    if (participants.length < 2) {
      toast("Añade al menos 2 parejas para crear un torneo.");
      return;
    }
    if (!tConfig.startDate || !tConfig.endDate) {
      toast("Configura las fechas de inicio y fin del torneo antes de generar el cuadro.\n\nVuelve a Configuración y rellena los campos 'Fecha de Inicio' y 'Fecha de Fin'.");
      return;
    }
    // Validación de duplicados por categoría: misma pareja repetida rompe el cuadro.
    const dupsByCat = {};
    participants.forEach(part => {
      const key = `${part.category}::${normalizeForCompare(part.name)}`;
      dupsByCat[key] = (dupsByCat[key] || 0) + 1;
    });
    const dupes = Object.entries(dupsByCat).filter(([, n]) => n > 1).map(([k]) => k.split('::')[1]);
    if (dupes.length > 0) {
      toast(`Hay parejas duplicadas en la misma categoría: ${[...new Set(dupes)].join(', ')}. Elimina una de cada antes de generar el cuadro.`, 'error');
      return;
    }
    try {
    let p = [...participants];
    // Barajar aleatoriamente
    for (let i = p.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }

    // Calcular potencia de 2 más cercana (4, 8, 16, 32...) no se hace globalmente
    // Rellenar huecos vacíos tampoco
    
    // 1) Parrilla del torneo (SOLO sus días y horas) y agenda con los bloqueos
    //    y reservas del club con sus minutos exactos. El programador vive en
    //    src/utils/torneoHorarios.js: un partido ocupa su duración entera en
    //    la pista, una pareja nunca juega a una hora que marcó como no
    //    disponible ni sin su descanso, y lo que no cabe se marca "sin hueco"
    //    (antes se mandaba a la semana siguiente sin avisar). Con el torneo
    //    ya empezado, nada antes de ahora + MARGEN_AUTOMATICO_MIN.
    const parrilla = parrillaParaProgramar(tConfig);
    const activeDateList = parrilla.dias;
    const globalSlots = parrilla.slots.map(s => s.slot);
    if (globalSlots.length === 0) {
      toast('El horario del torneo no deja ningún hueco: revisa las fechas y las horas de inicio y fin.', 'error');
      return;
    }
    const agenda = crearAgenda(externalIntervals);
    agenda.vinculos = vinculosDeParejas(tConfig);
    const restMin = parseInt(tConfig.restMinutesBetweenMatches ?? 30, 10) || 0;
    const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
    // Día mínimo de cada ronda: el mismo reparto que usa el programador más
    // abajo (y al llegar un resultado). La afinidad horaria cuenta las horas
    // en común de dos parejas desde el día en que se jugaría su cruce.
    const diaMinimoRonda = (r, numRounds) => ((activeDateList.length <= 1 || numRounds <= 1)
      ? 0
      : Math.round((r * (activeDateList.length - 1)) / (numRounds - 1)));

    // finalSlots: horas del torneo en las que puede cada pareja. Va en la copia
    // de la pareja que se guarda dentro de cada partido (la lee el editor de
    // horario manual).
    const expandedParticipants = p.map(part => {
       if (part.isBye) return part;
       const blockedSlots = new Set((part.prefRules || []).flatMap(rule => rule.slots));
       const finalSlots = globalSlots.filter(gs => !blockedSlots.has(gs));
       return { ...part, finalSlots };
    });

    const catList = tConfig.categories.split(',').map(c => c.trim()).filter(Boolean);
    const newAllRounds = {};

    // Normaliza la categoría preservando el formato dual ("A y B"). Si la
    // categoría guardada no coincide con ninguna del torneo en absoluto,
    // fallback a la primera. Si es dual con al menos una válida, se mantiene.
    const splitCatStr = (raw) => (raw || '').split(/\s+y\s+|\s+\+\s+/).map(s => s.trim()).filter(Boolean);
    const normalizedParticipants = expandedParticipants.map(exp => {
      if (exp.isBye) return exp;
      if (catList.length === 1) return { ...exp, category: catList[0] };
      // Coincidencia exacta con una categoría del torneo, aunque su nombre
      // lleve " y " ("Masculino 4ª y 5ª"): antes se troceaba, no coincidía
      // ningún trozo y la pareja acababa en la primera categoría.
      if (catList.some(c => sameCat(c, exp.category))) return exp;
      const parts = splitCatStr(exp.category);
      const anyValid = parts.some(p => catList.some(c => c.toLowerCase() === p.toLowerCase()));
      if (!anyValid) return { ...exp, category: catList[0] };
      return exp; // mantener tal cual (puede ser "A y B")
    });

    // Categorías marcadas para regenerar pero sin parejas suficientes: se
    // conserva su cuadro anterior y se avisa (antes desaparecía sin más).
    const keptCats = [];
    let generatedAny = false;
    // Las eliminatorias se construyen aquí y se PROGRAMAN después, todas
    // juntas: primero las primeras rondas de todas las categorías (las que
    // dependen de la disponibilidad de las parejas) y luego el resto.
    const pendientes = [];
    // Partidos jugables que no han cabido dentro del torneo (se avisa al final).
    const sinHueco = [];
    // Partidos de liguilla pendientes de programar (junto con las primeras rondas).
    const liguillas = [];

    // Los cuadros que se CONSERVAN (categorías no marcadas para regenerar o
    // con menos de 2 parejas) entran en la agenda ANTES de programar nada:
    // sus partidos (y los de su consolación) ya tienen pista y hora y nadie
    // debe pisarlos, vayan donde vayan en la lista de categorías.
    const conservar = (cat) => {
      const marcar = (catRounds) => (catRounds || []).forEach(round => (round || []).forEach(m => ocuparPartido(agenda, parrilla, m, durDe(cat))));
      marcar(rounds?.[cat]);
      marcar(consRounds?.[cat]);
    };
    catList.forEach(cat => {
      const regenerar = !opts.onlyCats || opts.onlyCats.includes(cat);
      const parejas = normalizedParticipants.filter(exp => playsInCat(exp, cat)).length;
      if ((!regenerar || parejas < 2) && rounds?.[cat]?.length > 0) conservar(cat);
    });

    catList.forEach(cat => {
       // Modo "regenerar solo algunas categorías": si opts.onlyCats está
       // definido y esta cat no está en él, conservamos su cuadro actual
       // (si lo tiene). Así el admin puede generar de uno en uno sin
       // perder los cuadros ya hechos.
       if (opts.onlyCats && !opts.onlyCats.includes(cat)) {
         if (rounds && rounds[cat] && rounds[cat].length > 0) newAllRounds[cat] = rounds[cat];
         return;
       }

       // Una pareja con categoría "Masculino C y Masculino D" debe aparecer
       // en AMBAS catList (cuadro de C y cuadro de D). La agenda impide que
       // sus partidos se solapen o vayan sin descanso.
       let catParts = normalizedParticipants.filter(exp => playsInCat(exp, cat));
       if (catParts.length < 2) {
         if (rounds && rounds[cat] && rounds[cat].length > 0) {
           newAllRounds[cat] = rounds[cat];
           keptCats.push(cat);
         }
         return;
       }

       // overrideFormats viene del modal de "Generar Cuadro" — lo aplicamos
       // aquí porque el setState de tConfig todavía puede no haberse aplicado.
       const format = overrideFormats?.[cat] || tConfig.formatByCategory?.[cat] || 'eliminatoria';

       // ── Programador de la categoría ─────────────────────────────────────
       const allowedCourtsForCat = getAllowedCourts(cat, false);
       const durationMin = durDe(cat);
       // Busca hueco (no antes de desdeAbs) y lo apunta en la agenda. Si no
       // cabe, el partido queda sin hora y marcado sinHueco.
       const programar = (match, desdeAbs = 0) => {
         const hueco = elegirHueco(agenda, parrilla, {
           desdeAbs, dur: durationMin, descanso: restMin, pistas: allowedCourtsForCat,
           parejas: [match.p1, match.p2], courtStartHours: tConfig.courtStartHours,
         });
         if (hueco) {
           match.time = textoTiempo(hueco);
           delete match.sinHueco;
           ocupar(agenda, parrilla, { ...hueco, dur: durationMin, parejas: [match.p1, match.p2], etiqueta: match.id });
           return hueco.abs;
         }
         match.time = null;
         match.sinHueco = true;
         return null;
       };
       if (format === 'liguilla' || format === 'liguilla_ko') {
         // Round-robin: circle method. "Liguilla + eliminatorias finales"
         // empieza igual (la KO se genera luego con sus propias rondas).
         let pool = [...catParts];
         if (pool.length % 2 !== 0) pool.push({ id: `bye-rr-${cat}`, name: '---', isBye: true });
         const n = pool.length;
         const rrCatRounds = [];
         for (let r = 0; r < n - 1; r++) {
           const roundMatches = [];
           for (let i = 0; i < n / 2; i++) {
             const t1 = pool[i];
             const t2 = pool[n - 1 - i];
             if (t1.isBye || t2.isBye) continue;
             roundMatches.push({
               id: `rr-${cat}-r${r}-m${roundMatches.length}`,
               round: r, matchIndex: roundMatches.length,
               p1: t1, p2: t2, winner: null, score: null, isRR: true,
               time: null,
             });
           }
           if (roundMatches.length > 0) rrCatRounds.push(roundMatches);
           const last = pool.pop();
           pool.splice(1, 0, last);
         }
         // Se programan abajo, junto con las primeras rondas de las
         // eliminatorias (las parejas con menos horas primero); el descanso
         // entre dos partidos de una misma pareja lo garantiza la agenda.
         rrCatRounds.flat().forEach(match => liguillas.push({ cat, durationMin, programar, match }));
         newAllRounds[cat] = rrCatRounds;
         generatedAny = true;
         return;
       }

       // ── Cuadro eliminatoria — dos estrategias posibles ──────────────────
       // a) RONDA PREVIA (default): mayor potencia de 2 ≤ totalParejas como
       //    tamaño del cuadro principal. El sobrante juega una ronda PREVIA
       //    corta y los ganadores entran al cuadro principal.
       // b) OCTAVOS CON BYES (opts.useByes): siguiente potencia de 2 ≥ total
       //    como tamaño del cuadro principal, con byes para rellenar. Estructura
       //    clásica con todos los partidos en R1 (octavos) y algunas parejas
       //    pasan directas a cuartos por bye.
       let floorPow = 1;
       while (floorPow * 2 <= catParts.length) floorPow *= 2;
       let ceilPow = 1;
       while (ceilPow < catParts.length) ceilPow *= 2;
       const useByesMode = !!opts.useByes && catParts.length > 1;
       const mainBracketSize = useByesMode ? ceilPow : floorPow;
       const prelimMatchCount = useByesMode ? 0 : (catParts.length - floorPow);
       const directCount = mainBracketSize - prelimMatchCount; // plazas directas en main

       const seedPositions = (n) => {
         if (n === 1) return [1];
         const half = seedPositions(n / 2);
         const out = [];
         for (const s of half) { out.push(s); out.push(n + 1 - s); }
         return out;
       };
       // Cabezas de serie (hueco → nº de seed). Sobre la colocación estándar
       // (#1 arriba, #2 abajo) se intercambian el 2º y el 4º cuarto del
       // cuadro: así el #3 cae en el lado del #1 y el #4 en el OTRO lado,
       // con el #2 (lo pidió el club: "si pongo el cuarto, que salga en el
       // otro lado del cuadro"). Semifinales #1-#3 y #2-#4; los #5-#8 siguen
       // uno por cuarto y cada cruce de R1 suma lo mismo que antes.
       const positions = (() => {
         const base = seedPositions(mainBracketSize);
         const n = base.length;
         if (n < 4) return base;
         const q = n / 4;
         for (let i = 0; i < q; i++) [base[q + i], base[3 * q + i]] = [base[3 * q + i], base[q + i]];
         return base;
       })();

       // Seeds POR CATEGORÍA y saneados: sin números repetidos, dentro del
       // cuadro y nunca más que plazas directas (con previa los seeds no la
       // juegan; si sobran no queda hueco para los ganadores de la previa y
       // el cuadro salía roto). Antes dos parejas con el mismo número se
       // pisaban y una desaparecía del cuadro sin aviso. Los que no caben
       // entran al sorteo como no cabezas.
       const seedOf = (p) => getSeed(p, cat);
       const maxSeeds = directCount;
       const usedSeeds = new Set();
       const seededHere = [];
       const demotedSeeds = [];
       catParts
         .filter(p => Number.isFinite(seedOf(p)) && seedOf(p) > 0)
         .sort((a, b) => seedOf(a) - seedOf(b) || String(a.id).localeCompare(String(b.id)))
         .forEach(p => {
           const s = seedOf(p);
           const ok = s <= mainBracketSize && !usedSeeds.has(s) && seededHere.length < maxSeeds;
           if (ok) { usedSeeds.add(s); seededHere.push(p); }
           else demotedSeeds.push(`${p.name} (#${s})`);
         });
       if (demotedSeeds.length > 0) {
         toast(`${cat}: solo caben ${maxSeeds} cabeza${maxSeeds === 1 ? '' : 's'} de serie (sin repetir número). Entran sin cabeza: ${demotedSeeds.join(', ')}.`, 'error');
       }
       const unseededAll = catParts.filter(p => !seededHere.some(s => s.id === p.id));
       // Mezcla aleatoria del unseeded para evitar sesgo de orden de inscripción
       for (let i = unseededAll.length - 1; i > 0; i--) {
         const j = Math.floor(Math.random() * (i + 1));
         [unseededAll[i], unseededAll[j]] = [unseededAll[j], unseededAll[i]];
       }

       const slot = new Array(mainBracketSize).fill(null);
       // 1) Coloca los seeds en sus posiciones (#1 arriba, #2 abajo, #3 con
       //    el #1 y #4 en el otro lado; ver `positions`)
       seededHere.forEach(p => {
         const idx = positions.indexOf(seedOf(p));
         if (idx >= 0 && idx < mainBracketSize) slot[idx] = p;
       });

       let catRounds;

       if (prelimMatchCount === 0) {
         // El nº de parejas es ya potencia de 2 (o useByes=true → relleno con
         // byes). Rellenamos slots libres con unseeded en el orden mezclado;
         // si faltan, rellenamos con BYEs distribuidos para no juntar dos byes
         // en el mismo R1 (regla: máx 1 bye por partido de R1).
         const byesNeededHere = Math.max(0, mainBracketSize - catParts.length);
         if (byesNeededHere === 0) {
           let ui = 0;
           for (let i = 0; i < mainBracketSize; i++) {
             if (slot[i]) continue;
             // Red de seguridad: un hueco sin pareja nunca llega como undefined
             slot[i] = unseededAll[ui++] || { id: `bye-${cat}-${i}`, name: '---', isBye: true };
           }
         } else {
           // useByes mode con sobrantes: distribuye byes inteligentemente.
           // Reglas:
           //  1) Cada seed prefiere bye en SU partido de R1 (ventaja).
           //  2) Los byes restantes se reparten entre cuartos DIFERENTES
           //     (no dos byes en partidos R1 que alimentan el mismo cuarto)
           //     hasta que cada cuarto tenga 1, luego 2, etc. — round-robin.
           //  3) Sin esto, dos byes adyacentes feeding el mismo cuarto
           //     producen un cuarto donde ambas parejas pasan directas
           //     (ej. "Miguel y Juanan vs Fabián" antes de jugar nada).
           const byeSlots = new Set();
           const matchesWithBye = new Set();
           let byesAllocated = 0;
           // 1) Seeds primero
           const seedSlotsSorted = seededHere
             .map(p => positions.indexOf(seedOf(p)))
             .filter(i => i >= 0 && i < mainBracketSize)
             .sort((a, b) => seedOf(slot[a]) - seedOf(slot[b]));
           for (const sIdx of seedSlotsSorted) {
             if (byesAllocated >= byesNeededHere) break;
             const matchIdx = Math.floor(sIdx / 2);
             if (matchesWithBye.has(matchIdx)) continue;
             byeSlots.add(sIdx ^ 1);
             matchesWithBye.add(matchIdx);
             byesAllocated++;
           }
           // 2) Byes restantes round-robin por cuartos (mainBracketSize/4
           //    cuartos; cada cuarto = 2 R1 matches consecutivos).
           //    Buscamos siempre el cuarto con menos byes y le metemos uno.
           const numR1 = mainBracketSize / 2;
           const numCuartos = Math.max(1, Math.floor(mainBracketSize / 4));
           const cuartoByeCount = new Array(numCuartos).fill(0);
           // Cuenta los byes ya colocados (de los seeds) por cuarto
           matchesWithBye.forEach(m => {
             const c = Math.floor(m / 2);
             if (c < numCuartos) cuartoByeCount[c]++;
           });
           while (byesAllocated < byesNeededHere) {
             // Encuentra cuarto con menos byes que tenga al menos un R1 libre
             let pick = -1;
             let minCount = Infinity;
             for (let c = 0; c < numCuartos; c++) {
               if (cuartoByeCount[c] >= 2) continue; // cuarto ya saturado
               // Comprueba si hay R1 libre en este cuarto
               const m1 = c * 2, m2 = c * 2 + 1;
               const m1Free = !matchesWithBye.has(m1);
               const m2Free = !matchesWithBye.has(m2);
               if (!m1Free && !m2Free) continue;
               if (cuartoByeCount[c] < minCount) {
                 minCount = cuartoByeCount[c];
                 pick = c;
               }
             }
             if (pick < 0) break; // no más sitio
             // Dentro del cuarto elegido, escoge un R1 libre
             const m1 = pick * 2, m2 = pick * 2 + 1;
             const chosenM = !matchesWithBye.has(m1) ? m1 : m2;
             const s1 = chosenM * 2, s2 = chosenM * 2 + 1;
             const target = slot[s1] ? s2 : (slot[s2] ? s1 : s2);
             byeSlots.add(target);
             matchesWithBye.add(chosenM);
             cuartoByeCount[pick]++;
             byesAllocated++;
           }
           // Fallback si quedó algún bye por colocar
           for (let m = 0; m < numR1 && byesAllocated < byesNeededHere; m++) {
             if (matchesWithBye.has(m)) continue;
             const s1 = m * 2, s2 = m * 2 + 1;
             const target = slot[s1] ? s2 : (slot[s2] ? s1 : s2);
             byeSlots.add(target);
             matchesWithBye.add(m);
             byesAllocated++;
           }
           let ui = 0;
           for (let i = 0; i < mainBracketSize; i++) {
             if (slot[i]) continue;
             if (byeSlots.has(i)) {
               slot[i] = { id: `bye-${cat}-${i}`, name: '---', isBye: true };
             } else if (ui < unseededAll.length) {
               slot[i] = unseededAll[ui++];
             } else {
               slot[i] = { id: `bye-${cat}-${i}`, name: '---', isBye: true };
             }
           }
         }
         // Sorteo por afinidad horaria: las parejas sin cabeza de serie se
         // recolocan para que las que se pueden cruzar (1-2, y el bloque 1-2-3-4,
         // también en la consolación, y así hasta la final) tengan horas en
         // común el día en que se jugaría ese cruce.
         {
           const hojas = slot.map(x => (x && !x.isBye ? [x] : []));
           const movibles = [];
           slot.forEach((x, i) => { if (x && !x.isBye && !seededHere.some(s => s.id === x.id)) movibles.push([i, 0]); });
           const totalRondas = Math.log2(mainBracketSize);
           colocarPorAfinidad(hojas, movibles, parrilla, durationMin, {
             diaMinimo: { niveles: Array.from({ length: totalRondas }, (_, r) => diaMinimoRonda(r, totalRondas)) },
           });
           movibles.forEach(([i]) => { slot[i] = hojas[i][0]; });
         }
         catParts = slot;

         const numRounds = Math.log2(mainBracketSize);
         catRounds = [];
         for (let r = 0; r < numRounds; r++) {
           const numMatchesInRound = mainBracketSize / Math.pow(2, r + 1);
           const matches = [];
           for (let m = 0; m < numMatchesInRound; m++) {
             matches.push({
               id: `cat-${cat}-r${r}-m${m}`,
               round: r,
               matchIndex: m,
               p1: r === 0 ? catParts[m * 2] : null,
               p2: r === 0 ? catParts[m * 2 + 1] : null,
               winner: null, time: null, score: null,
             });
           }
           catRounds.push(matches);
         }
       } else {
         // 2) Hay sobrantes → ronda previa.
         //    Las (directCount - seeds) parejas mejor "rankeadas" del unseeded
         //    pasan directas; el resto juega previa.
         const directUnseededNeeded = Math.max(0, directCount - seededHere.length);
         const directUnseeded = unseededAll.slice(0, directUnseededNeeded);
         const prelimPairs = unseededAll.slice(directUnseededNeeded);

         // 3) Identifica los slots del cuadro principal donde irán los
         //    ganadores de previa: los slots con seed-rank más alto (los
         //    que normalmente serían los seeds peores: N, N-1, …). Así el
         //    #1 enfrenta a un ganador de previa en R1 — no a un directo.
         const slotsByRank = [];
         for (let s = 0; s < floorPow; s++) slotsByRank.push({ slot: s, rank: positions[s] });
         slotsByRank.sort((a, b) => b.rank - a.rank);
         const prelimSlotIdxs = [];
         for (const { slot: s } of slotsByRank) {
           if (slot[s]) continue; // ya hay un seed
           prelimSlotIdxs.push(s);
           if (prelimSlotIdxs.length === prelimMatchCount) break;
         }

         // Crea placeholders en esos slots
         prelimSlotIdxs.forEach((slotIdx, pi) => {
           slot[slotIdx] = {
             id: `prelim-winner-${cat}-${pi}`,
             name: `Ganador previa ${pi + 1}`,
             isPrelimPlaceholder: true,
             prelimMatchIdx: pi,
           };
         });

         // Rellena slots restantes con direct unseeded
         let dui = 0;
         for (let i = 0; i < floorPow; i++) {
           if (slot[i]) continue;
           // Red de seguridad: un hueco sin pareja nunca llega como undefined
           slot[i] = directUnseeded[dui++] || { id: `bye-${cat}-${i}`, name: '---', isBye: true };
         }
         // Sorteo por afinidad horaria (ver arriba). Una plaza de "Ganador
         // previa" cuenta con las dos parejas de esa previa; las parejas sin
         // cabeza de serie pueden cambiar entre plaza directa y previa.
         {
           const hojas = slot.map(x => x?.isPrelimPlaceholder
             ? [prelimPairs[x.prelimMatchIdx * 2], prelimPairs[x.prelimMatchIdx * 2 + 1]].filter(Boolean)
             : (x && !x.isBye ? [x] : []));
           const movibles = [];
           slot.forEach((x, i) => {
             if (x?.isPrelimPlaceholder) hojas[i].forEach((_, k) => movibles.push([i, k]));
             else if (x && !x.isBye && !seededHere.some(s => s.id === x.id)) movibles.push([i, 0]);
           });
           // La previa es la ronda 0 y el cuadro principal empieza en la 1.
           const totalRondas = 1 + Math.log2(floorPow);
           colocarPorAfinidad(hojas, movibles, parrilla, durationMin, {
             diaMinimo: {
               previa: diaMinimoRonda(0, totalRondas),
               niveles: Array.from({ length: totalRondas - 1 }, (_, r) => diaMinimoRonda(r + 1, totalRondas)),
             },
           });
           slot.forEach((x, i) => {
             if (x?.isPrelimPlaceholder) {
               hojas[i].forEach((p, k) => { prelimPairs[x.prelimMatchIdx * 2 + k] = p; });
             } else if (movibles.some(([h]) => h === i)) slot[i] = hojas[i][0];
           });
         }
         catParts = slot;

         // 4) Construye los partidos de la previa con nextSlot apuntando al
         //    slot del cuadro principal donde caerá el ganador.
         const prelimMatches = [];
         for (let pi = 0; pi < prelimMatchCount; pi++) {
           prelimMatches.push({
             id: `cat-${cat}-r0-prelim-${pi}`,
             round: 0,
             matchIndex: pi,
             p1: prelimPairs[pi * 2],
             p2: prelimPairs[pi * 2 + 1],
             winner: null, time: null, score: null,
             isPrelim: true,
             nextSlot: prelimSlotIdxs[pi],
           });
         }

         // 5) Cuadro principal a partir de round 1 (porque la previa es R0)
         const numRoundsMain = Math.log2(floorPow);
         const mainRounds = [];
         for (let r = 0; r < numRoundsMain; r++) {
           const numMatches = floorPow / Math.pow(2, r + 1);
           const matches = [];
           for (let m = 0; m < numMatches; m++) {
             matches.push({
               id: `cat-${cat}-r${r + 1}-m${m}`,
               round: r + 1,
               matchIndex: m,
               p1: r === 0 ? catParts[m * 2] : null,
               p2: r === 0 ? catParts[m * 2 + 1] : null,
               winner: null, time: null, score: null,
             });
           }
           mainRounds.push(matches);
         }

         catRounds = [prelimMatches, ...mainRounds];
       }

       // La programación se hace abajo, con todas las categorías a la vez.
       pendientes.push({ cat, catRounds, durationMin, programar });
       newAllRounds[cat] = catRounds;
       generatedAny = true;
    });

    // ── Programación de las eliminatorias (todas las categorías juntas) ──
    // Si opts.manualR0 está activo no se programa nada: el admin pone a mano
    // la hora de los primeros partidos y después pulsa "Recalcular horarios".
    if (!opts.manualR0) {
      // a) Primeras rondas de TODAS las categorías, empezando por los partidos
      //    con menos huecos posibles (los de parejas con menos horas en común).
      //    Antes se iba categoría a categoría y la última encontraba las
      //    pistas llenas aunque sus parejas fueran las más apuradas.
      const primeras = [];
      pendientes.forEach(pd => (pd.catRounds[0] || []).forEach(match => {
        if (!match.p1 || !match.p2 || match.p1.isBye || match.p2.isBye) return;
        primeras.push({ pd, match, ronda: getRoundName(0, pd.catRounds), orden: 0, demand: huecosComunes(parrilla, pd.durationMin, match.p1, match.p2) });
      }));
      liguillas.forEach(({ cat, durationMin, programar, match }) => {
        primeras.push({ pd: { cat, programar }, match, ronda: `Jornada ${match.round + 1}`, orden: match.round, demand: huecosComunes(parrilla, durationMin, match.p1, match.p2) });
      });
      // Menos huecos primero; a igualdad, por orden de jornada.
      primeras.sort((a, b) => a.demand - b.demand || a.orden - b.orden);
      primeras.forEach(({ pd, match, ronda }) => {
        pd.programar(match, 0);
        if (match.sinHueco) sinHueco.push({ cat: pd.cat, ronda, match });
      });
    }

    // b) Los BYE de la primera ronda se avanzan ANTES de programar el resto:
    //    así la siguiente ronda ya conoce a la pareja que pasó y respeta su
    //    disponibilidad y su descanso.
    pendientes.forEach(({ catRounds }) => {
      (catRounds[0] || []).forEach(match => {
        if (match.p1?.isBye && match.p2 && !match.p2.isBye) {
          advanceWinnerMut(catRounds, 0, match.matchIndex, match.p2);
        } else if (match.p2?.isBye && match.p1 && !match.p1.isBye) {
          advanceWinnerMut(catRounds, 0, match.matchIndex, match.p1);
        }
      });
    });

    // c) Rondas siguientes, ronda a ronda: cada partido DESPUÉS de los dos
    //    que le dan jugadores (partido + descanso), nunca antes de que acabe
    //    toda la ronda anterior de su categoría, y no antes del día que le
    //    toca (si el torneo dura varios días, la final cae el último).
    if (!opts.manualR0) {
      const numDaysTotal = activeDateList.length;
      const maxRounds = Math.max(0, ...pendientes.map(pd => pd.catRounds.length));
      for (let r = 1; r < maxRounds; r++) {
        pendientes.forEach(pd => {
          const { cat, catRounds, durationMin } = pd;
          if (!catRounds[r]) return;
          const gap = durationMin + restMin;
          const hasPrelim = !!catRounds[0]?.[0]?.isPrelim;
          const numRoundsTotal = catRounds.length;
          const minDay = (numDaysTotal <= 1 || numRoundsTotal <= 1) ? 0 : Math.round((r * (numDaysTotal - 1)) / (numRoundsTotal - 1));
          const absDe = (m) => parrilla.absDeTiempo(m?.time);
          const barrera = Math.max(0, ...catRounds[r - 1].map(absDe).filter(v => v != null).map(v => v + gap));
          catRounds[r]
            .map((match, mIdx) => ({ match, mIdx, demand: huecosComunes(parrilla, durationMin, match.p1, match.p2) }))
            .sort((a, b) => a.demand - b.demand)
            .forEach(({ match, mIdx }) => {
              const preds = (r === 1 && hasPrelim)
                ? catRounds[0].filter(x => x.isPrelim && [mIdx * 2, mIdx * 2 + 1].includes(x.nextSlot))
                : [catRounds[r - 1][mIdx * 2], catRounds[r - 1][mIdx * 2 + 1]];
              const predAbs = Math.max(0, ...preds.map(absDe).filter(v => v != null).map(v => v + gap));
              const desde = Math.max(predAbs, barrera, parrilla.absInicioDia(minDay));
              // Solo se programa cuando se conocen las DOS parejas. Los partidos
              // con "?" se quedan sin hora (huecos libres para hacer apaños) y
              // se programan solos al meter el resultado del que les da pareja
              // (autoScheduleNextMatch). Lo pidió el club el 12/11/2026.
              if (isRealPair(match.p1) && isRealPair(match.p2)) {
                pd.programar(match, desde);
              }
              if (match.sinHueco && isRealPair(match.p1) && isRealPair(match.p2)) {
                sinHueco.push({ cat, ronda: getRoundName(r, catRounds), match });
              }
            });
        });
      }
    }

    if (!generatedAny) {
      toast('No hay suficientes parejas en ninguna categoría para generar un cuadro. Asegúrate de tener al menos 2 parejas por categoría.', 'error');
      return;
    }
    if (keptCats.length > 0) {
      toast(`${keptCats.join(', ')}: menos de 2 parejas, no se ha generado y se conserva el cuadro anterior.`, 'error');
    }

    if (sinHueco.length > 0) {
      const lista = sinHueco.slice(0, 6).map(({ cat, ronda, match }) => `· ${cat} (${ronda}): ${match.p1?.name || '?'} vs ${match.p2?.name || '?'}`);
      const n = sinHueco.length;
      toast(`⚠️ ${n} partido${n === 1 ? '' : 's'} no cabe${n === 1 ? '' : 'n'} dentro del torneo (pistas llenas o parejas sin horas en común). Queda${n === 1 ? '' : 'n'} como "Sin hueco": ponle${n === 1 ? '' : 's'} hora a mano o cambia la disponibilidad.${avisoCorte(parrilla)}\n${lista.join('\n')}${n > 6 ? '\n…' : ''}`, 'error', 14000);
    }
    setRounds(newAllRounds);
    // Si estamos regenerando solo algunas categorías, conservamos las
    // consolaciones de las que NO se regeneran.
    if (opts.onlyCats && Array.isArray(opts.onlyCats)) {
      setConsRounds(prev => {
        const next = {};
        Object.entries(prev || {}).forEach(([cat, val]) => {
          if (!opts.onlyCats.includes(cat) || keptCats.includes(cat)) next[cat] = val;
        });
        return next;
      });
    } else {
      setConsRounds({});
    }
    setPhase('bracket');
    } catch (err) {
      console.error('generateBracket error:', err);
      toast('Error al generar el cuadro: ' + (err?.message || String(err)));
    }
  };

  const handleSwapPlayers = (cat, isCons, matchIdx, side) => {
    const key = `${isCons}-${cat}`;
    if (!selectedSwapSlot) {
      setSelectedSwapSlot({ key, cat, isCons, matchIdx, side });
      return;
    }
    // Cancel if clicking the same slot
    if (selectedSwapSlot.key === key && selectedSwapSlot.matchIdx === matchIdx && selectedSwapSlot.side === side) {
      setSelectedSwapSlot(null);
      return;
    }
    // Only swap within the same bracket
    if (selectedSwapSlot.key !== key) {
      setSelectedSwapSlot({ key, cat, isCons, matchIdx, side });
      return;
    }
    const targetRoundsGlob = isCons ? consRounds : rounds;
    const targetRounds = targetRoundsGlob[cat];
    const newRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    const match1 = newRounds[0][selectedSwapSlot.matchIdx];
    const match2 = newRounds[0][matchIdx];
    if (!match1 || !match2) { setSelectedSwapSlot(null); return; }
    // Hueco de R1 que alimenta un partido de R0 (misma regla que advanceWinnerMut)
    const r1SeatOf = (m) => {
      if (newRounds.length < 2) return null;
      const slot = Number.isFinite(m.nextSlot) ? m.nextSlot : m.matchIndex;
      const nm = newRounds[1][Math.floor(slot / 2)];
      return nm ? { nm, side: slot % 2 === 0 ? 'p1' : 'p2' } : null;
    };
    const isPlayed = (m) => !!m.score || (!!m.winner && !m.p1?.isBye && !m.p2?.isBye);
    const r1Locked = (m) => { const s = r1SeatOf(m); return !!(s && (s.nm.winner || s.nm.score)); };
    if (isPlayed(match1) || isPlayed(match2) || r1Locked(match1) || r1Locked(match2)) {
      toast('No se puede cambiar el orden de un partido que ya tiene resultado (o cuyo ganador ya jugó la siguiente ronda). Borra el resultado primero.', 'error');
      setSelectedSwapSlot(null);
      return;
    }
    const affected = match1 === match2 ? [match1] : [match1, match2];
    // Deshacer el pase automático por BYE antes de intercambiar: el hueco de
    // R1 lo ocupaba la pareja que ahora cambia de partido.
    affected.forEach(m => {
      if (!m.winner) return;
      const s = r1SeatOf(m);
      if (s && s.nm[s.side]?.id === m.winner.id) {
        s.nm[s.side] = null;
        if (!s.nm.timeManual) s.nm.time = null;
      }
      m.winner = null;
      m.score = null;
    });
    const player1 = match1[selectedSwapSlot.side];
    const player2 = match2[side];
    match1[selectedSwapSlot.side] = player2;
    match2[side] = player1;
    // La hora auto-asignada se eligió con la disponibilidad de la pareja
    // anterior: si la nueva pareja no puede a esa hora, la soltamos (las
    // manuales se respetan); si puede (o no ha indicado disponibilidad), se
    // conserva. Cambiar de lado dentro del mismo partido no cambia la pareja.
    if (match1 !== match2) {
      const canPlayAt = (p, slot) => !p || p.isBye || !Array.isArray(p.finalSlots) || p.finalSlots.length === 0 || p.finalSlots.includes(slot);
      affected.forEach(m => {
        if (m.timeManual || !m.time) return;
        const slot = m.time.split(' - Pista')[0].trim();
        if (!canPlayAt(m.p1, slot) || !canPlayAt(m.p2, slot)) m.time = null;
      });
    }
    // Volver a pasar por BYE a la pareja real que ahora lo tiene enfrente
    affected.forEach(m => {
      if (m.p1?.isBye && isRealPair(m.p2)) advanceWinnerMut(newRounds, 0, m.matchIndex, m.p2);
      else if (m.p2?.isBye && isRealPair(m.p1)) advanceWinnerMut(newRounds, 0, m.matchIndex, m.p1);
    });
    if (isCons) setConsRounds({ ...consRounds, [cat]: newRounds });
    else setRounds({ ...rounds, [cat]: newRounds });
    setSelectedSwapSlot(null);
  };

  const toggleSwapMode = (key) => {
    setSwapMode(prev => ({ ...prev, [key]: !prev[key] }));
    setSelectedSwapSlot(null);
  };

  const handleEditTime = (match, isCons = false, cat) => {
    setEditingTime({ match, isCons, cat });
    // Prellenar el día a partir de la hora actual si existe, si no el primer día
    const currentSlot = match.time ? match.time.split(' - Pista')[0].trim() : null;
    const currentDay = currentSlot ? currentSlot.split(' ')[0] : null;
    const activeDays = getActiveDates(tConfig.startDate, tConfig.endDate);
    setEditingTimeDay(currentDay || activeDays[0] || null);
  };

  // Cuadrante de ocupación:
  //   occupancy[slot (dd/mm HH:00)][court (1..N)] = { matchId, cat, isCons, label } | undefined
  const buildOccupancyMap = () => {
    const map = {};
    // Pre-poblamos con reservas externas: aparecen en el editor de horario
    // como ocupadas por "Reserva de pista" — el admin las ve y no puede
    // pisarlas con un partido del torneo.
    Object.entries(externalBookings).forEach(([slot, courts]) => {
      if (!map[slot]) map[slot] = {};
      courts.forEach(c => {
        map[slot][c] = {
          matchId: `booking-${slot}-${c}`,
          cat: null,
          isCons: false,
          label: '🔒 Reserva de pista',
        };
      });
    });
    const addRounds = (roundsObj, isCons) => {
      Object.entries(roundsObj).forEach(([ct, catR]) => {
        catR.forEach(round => round.forEach(m => {
          if (!m.time || m.time === 'A convenir') return;
          const [slotPart, courtPart] = m.time.split(' - Pista');
          const slot = slotPart.trim();
          const court = parseInt(courtPart);
          if (!map[slot]) map[slot] = {};
          map[slot][court] = {
            matchId: m.id,
            cat: ct,
            isCons,
            label: `${m.p1?.name || '?'} vs ${m.p2?.name || '?'}`,
          };
        }));
      });
    };
    addRounds(rounds, false);
    addRounds(consRounds, true);
    return map;
  };

  const commitEditingTime = (day, hour, court) => {
    if (!editingTime) return;
    const { match, isCons, cat } = editingTime;
    const newTime = `${day} ${hour} - Pista ${court}`;
    const targetRoundsGlob = isCons ? consRounds : rounds;
    const targetRounds = targetRoundsGlob[cat];
    const nextRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    nextRounds[match.round][match.matchIndex] = {
      ...nextRounds[match.round][match.matchIndex],
      time: newTime,
      timeManual: true, // marca puesta por admin → se muestra aunque el match no esté listo
      sinHueco: false,
    };
    if (isCons) setConsRounds({ ...consRounds, [cat]: nextRounds });
    else setRounds({ ...rounds, [cat]: nextRounds });
    setEditingTime(null);
  };

  const clearEditingTime = () => {
    if (!editingTime) return;
    const { match, isCons, cat } = editingTime;
    const targetRoundsGlob = isCons ? consRounds : rounds;
    const targetRounds = targetRoundsGlob[cat];
    const nextRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    nextRounds[match.round][match.matchIndex] = {
      ...nextRounds[match.round][match.matchIndex],
      time: null,
      timeManual: false,
      sinHueco: false,
    };
    if (isCons) setConsRounds({ ...consRounds, [cat]: nextRounds });
    else setRounds({ ...rounds, [cat]: nextRounds });
    setEditingTime(null);
  };

  // Recalcula los horarios de TODOS los partidos no-manuales aplicando afinidad
  // horaria + orden entre rondas + cupo de pistas. Útil para reparar brackets
  // que quedaron mal programados con la versión vieja del auto-scheduler.
  const recomputeAllAutoTimes = () => {
    // Mismo programador que al generar (src/utils/torneoHorarios.js): solo
    // dentro del torneo, con la duración entera de cada partido, la
    // disponibilidad de las parejas, su descanso y las reservas del club. En
    // pleno torneo, lo que ya ha empezado o empieza dentro del margen se queda
    // donde está, y lo que se recoloca va desde ahora + MARGEN_AUTOMATICO_MIN:
    // nunca a una hora que ya ha pasado (si no cabe, "Sin hueco").
    const parrilla = parrillaParaProgramar(tConfig);
    if (parrilla.slots.length === 0) { toast('Configura las fechas del torneo antes de recalcular.', 'error'); return; }
    const restMin = parseInt(tConfig.restMinutesBetweenMatches ?? 30, 10) || 0;
    const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;

    // Clonar todo y limpiar las horas automáticas. Se respetan las puestas a
    // mano y los partidos ya jugados (con o sin hora): esos no se mueven.
    const cloneCatRounds = (obj) => Object.fromEntries(
      Object.entries(obj).map(([c, rs]) => [c, rs.map(r => r.map(m => ({ ...m })))])
    );
    const nextMain = cloneCatRounds(rounds);
    const nextCons = cloneCatRounds(consRounds);
    const jugado = (m) => !!m.winner || !!m.score;
    // Tampoco se mueve la hora automática de un partido entre dos parejas que
    // empieza antes del corte (ya pasada, en juego o dentro del margen): con
    // el corte no podría volver a su hueco, se iría a después de ahora +
    // MARGEN_AUTOMATICO_MIN empujando a la ronda siguiente y a otros partidos,
    // y al meter su resultado quedaría guardado a la hora nueva. Así, si nada
    // ha cambiado, «Recalcular» no mueve nada. Un partido que de verdad no se
    // jugó se cambia con el lápiz.
    const empezado = (m) => isRealPair(m.p1) && isRealPair(m.p2)
      && (parrilla.absDeTiempo(m.time) ?? Infinity) < parrilla.corte;
    const fija = (m) => (!!m.time && (m.timeManual || empezado(m))) || jugado(m);
    const clearAuto = (obj) => Object.values(obj).forEach(cr =>
      cr.forEach(round => round.forEach(m => {
        if (!fija(m)) { m.time = null; delete m.sinHueco; }
      }))
    );
    clearAuto(nextMain);
    clearAuto(nextCons);

    // La agenda arranca con lo fijo (manual o jugado) y las reservas del club.
    const agenda = agendaDeCuadros(parrilla, externalIntervals,
      [{ obj: nextMain, cons: false }, { obj: nextCons, cons: true }], durDe);
    agenda.vinculos = vinculosDeParejas(tConfig);
    const numDays = parrilla.dias.length;
    const absDe = (m) => parrilla.absDeTiempo(m?.time);
    const programable = (m) => !m.time && !jugado(m) && isRealPair(m.p1) && isRealPair(m.p2);
    // El orden (primero quien menos horas en común tiene) se cuenta con la
    // parrilla entera, sin el corte: si no, cambiaría cada vez que pasa una
    // hora y «Recalcular» intercambiaría partidos de más adelante sin que
    // nada hubiera cambiado (el viernes a las 15:50, dos del sábado por la
    // mañana). Las horas se eligen igual, desde el corte.
    const parrillaOrden = crearParrilla(tConfig);

    const scheduleCatRounds = (catRoundsObj, isCons) => {
      Object.entries(catRoundsObj).forEach(([cat, catRounds]) => {
        const durationMin = durDe(cat);
        const gap = durationMin + restMin;
        const allowedCourts = getAllowedCourts(cat, isCons);
        const colocar = (m, desde) => {
          const hueco = elegirHueco(agenda, parrilla, {
            desdeAbs: desde, dur: durationMin, descanso: restMin, pistas: allowedCourts,
            parejas: [m.p1, m.p2], courtStartHours: tConfig.courtStartHours,
          });
          if (hueco) {
            m.time = textoTiempo(hueco);
            ocupar(agenda, parrilla, { ...hueco, dur: durationMin, parejas: [m.p1, m.p2], etiqueta: m.id });
          } else {
            m.sinHueco = true;
          }
        };

        // Liguilla: las jornadas no son rondas eliminatorias. Solo cuentan la
        // agenda (descanso, disponibilidad, pistas); menos huecos primero.
        if (catRounds[0]?.[0]?.isRR) {
          catRounds.flat()
            .filter(programable)
            .map(m => ({ m, demand: huecosComunes(parrillaOrden, durationMin, m.p1, m.p2) }))
            .sort((a, b) => a.demand - b.demand || a.m.round - b.m.round)
            .forEach(({ m }) => colocar(m, 0));
          return;
        }

        const hasPrelim = !!catRounds[0]?.[0]?.isPrelim;
        const numRounds = catRounds.length;
        // Ronda a ronda para que los predecesores ya tengan hora.
        for (let r = 0; r < catRounds.length; r++) {
          // Barrera de ronda: nada de la ronda r antes de que acabe la r-1.
          const barrera = r > 0
            ? Math.max(0, ...catRounds[r - 1].map(absDe).filter(v => v != null).map(v => v + gap))
            : 0;
          // Reparto por días (solo el cuadro principal): la final, el último día.
          const minDay = (!isCons && r > 0 && numDays > 1 && numRounds > 1)
            ? Math.round((r * (numDays - 1)) / (numRounds - 1))
            : 0;
          catRounds[r]
            .map((m, mIdx) => ({ m, mIdx, skip: !programable(m), demand: programable(m) ? huecosComunes(parrillaOrden, durationMin, m.p1, m.p2) : Infinity }))
            .sort((a, b) => a.demand - b.demand)
            .forEach(({ m, mIdx, skip }) => {
              if (skip) return;
              let desde = 0;
              if (r > 0) {
                const preds = (r === 1 && hasPrelim)
                  ? catRounds[0].filter(x => x.isPrelim && [mIdx * 2, mIdx * 2 + 1].includes(x.nextSlot))
                  : [catRounds[r - 1][mIdx * 2], catRounds[r - 1][mIdx * 2 + 1]];
                const predAbs = Math.max(0, ...preds.map(absDe).filter(v => v != null).map(v => v + gap));
                desde = Math.max(predAbs, barrera, parrilla.absInicioDia(minDay));
              }
              if (isCons && r === 0) {
                const principal = nextMain[cat] || [];
                if (principal[0]?.[0]?.isRR) {
                  // Eliminatorias finales de una liguilla: después de TODA la liguilla.
                  const fin = Math.max(0, ...principal.flat().map(absDe).filter(v => v != null).map(v => v + gap));
                  desde = Math.max(desde, fin);
                } else {
                  // Consolación R0: nunca antes del partido del principal del
                  // que sale cada perdedor (+ partido + descanso).
                  const origen = [m.p1, m.p2]
                    .map(x => x?.sourceMain && principal[x.sourceMain.round]?.[x.sourceMain.matchIndex])
                    .map(absDe).filter(v => v != null);
                  if (origen.length > 0) desde = Math.max(desde, Math.max(...origen) + gap);
                }
              }
              colocar(m, desde);
            });
        }
      });
    };

    scheduleCatRounds(nextMain, false);
    scheduleCatRounds(nextCons, true);

    setRounds(nextMain);
    setConsRounds(nextCons);
    const sinHueco = [nextMain, nextCons]
      .flatMap(obj => Object.values(obj).flat(2))
      .filter(m => m.sinHueco && !m.time && isRealPair(m.p1) && isRealPair(m.p2)).length;
    // Con el torneo ya empezado, qué se ha quedado quieto y desde cuándo va lo
    // demás ('' antes del torneo: el aviso de siempre).
    const primerHueco = parrilla.slots.find(s => s.abs >= parrilla.corte);
    const corteTxt = !parrilla.slots.some(s => s.abs < parrilla.corte) ? ''
      : ` Lo que ya ha empezado o empieza en menos de ${MARGEN_AUTOMATICO_MIN} min se queda donde estaba; lo demás ${primerHueco ? `va desde el ${primerHueco.slot}` : 'ya no tiene horas del torneo por delante'}.`;
    if (sinHueco > 0) {
      toast(`Horarios recalculados, pero ${sinHueco} partido${sinHueco === 1 ? '' : 's'} no cabe${sinHueco === 1 ? '' : 'n'} dentro del torneo: queda${sinHueco === 1 ? '' : 'n'} como "Sin hueco" para ponerle${sinHueco === 1 ? '' : 's'} hora a mano.${corteTxt}`, 'error', 10000);
    } else {
      toast(`✅ Horarios recalculados: disponibilidad de las parejas, duración de los partidos, descansos, orden entre rondas y reservas del club. Las horas puestas a mano y los partidos ya jugados no se han tocado.${corteTxt}`, 'success', corteTxt ? 9000 : undefined);
    }
  };

  // Normaliza un set escrito por el admin: quita el detalle del tie-break
  // ("7-6(7-5)", "[10-8]") y devuelve [a, b] o null si no es un set "a-b".
  // Tokens como "ret.", "W.O." o "ab." devuelven null y simplemente no cuentan.
  const parseSetToken = (raw) => {
    const s = String(raw).replace(/\(.*?\)/g, '').replace(/[[\]]/g, '');
    const m = s.match(/^(\d+)-(\d+)$/);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
  };

  // Helper: parse score string into per-player set values
  // e.g. "6-4 3-6 7-6(7-5)" with pIdx=0 → ['6','3','7']
  const parseScore = (scoreStr, pIdx) => {
    if (!scoreStr) return [];
    return scoreStr.trim().split(/\s+/).map(parseSetToken).filter(Boolean).map(set => String(set[pIdx]));
  };

  // Pareja "real": ni BYE, ni placeholder de consolación, ni "Ganador previa".
  // Solo entre dos parejas reales se puede registrar un resultado.
  const isRealPair = (p) => !!p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;

  // Determine winner automatically from score string
  const determineWinnerFromScore = (scoreStr, p1, p2) => {
    if (!scoreStr || !isRealPair(p1) || !isRealPair(p2)) return null;
    let p1Wins = 0, p2Wins = 0;
    scoreStr.trim().split(/\s+/).forEach(raw => {
      const set = parseSetToken(raw);
      if (!set) return;
      if (set[0] > set[1]) p1Wins++; else if (set[1] > set[0]) p2Wins++;
    });
    if (p1Wins > p2Wins) return p1;
    if (p2Wins > p1Wins) return p2;
    return null;
  };

  const handleScoreSubmit = (match, scoreStr, isCons, cat) => {
    const trimmed = scoreStr.trim();
    setEditingScoreId(null);
    setScoreInput('');
    if (!trimmed) return;
    // Nunca guardamos un marcador contra un placeholder o "Ganador previa":
    // acabaría avanzando como si fuera una pareja de verdad.
    if (!isRealPair(match.p1) || !isRealPair(match.p2)) {
      toast('Este partido aún no tiene las dos parejas definidas.', 'error');
      return;
    }
    const targetRounds = (isCons ? consRounds : rounds)[cat];
    const nextRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    const winner = determineWinnerFromScore(trimmed, match.p1, match.p2);
    if (!winner) {
      if (match.winner) {
        // El partido ya tiene ganador (y ha avanzado): un marcador que no lo
        // decide lo contradiría. No lo guardamos.
        toast('Ese resultado no determina ganador y el partido ya tiene uno. Corrige el marcador o fija el ganador a mano con 🏆.', 'error');
        return;
      }
      toast('Resultado guardado, pero no determina ganador (empate, W.O., retirada...). Fija el ganador a mano con 🏆.');
    }
    nextRounds[match.round][match.matchIndex].score = trimmed;
    if (winner) {
      if (match.isRR) {
        nextRounds[match.round][match.matchIndex].winner = winner;
        if (isCons) setConsRounds({ ...consRounds, [cat]: nextRounds });
        else setRounds({ ...rounds, [cat]: nextRounds });
        return;
      }
      advanceWinnerMut(nextRounds, match.round, match.matchIndex, winner);
      if (isCons) syncThirdPlaceMut(nextRounds, match, winner);
      autoScheduleNextMatch(nextRounds, match, cat, isCons);
    }
    if (isCons) setConsRounds({ ...consRounds, [cat]: nextRounds });
    else {
      setRounds({ ...rounds, [cat]: nextRounds });
      // Si el score cambió/decidió un winner del cuadro principal, sincronizar
      // la consolación: si ya había un loser viejo (admin corrige resultado),
      // se sustituye por el nuevo en lugar de añadir uno duplicado.
      if (winner && !match.isRR) {
        syncConsOnMainWinner(cat, match, match.winner, winner, nextRounds);
      }
    }
  };

  // Programa el partido de la siguiente ronda al que acaba de llegar un
  // ganador, cuando ya tiene a las dos parejas. Mismo criterio que
  // "Recalcular horarios": después de sus predecesores + duración + descanso,
  // nunca antes que el último partido de la ronda anterior, solo en pistas
  // permitidas para la categoría, abiertas a esa hora y libres (contando las
  // reservas normales del club). Las horas puestas a mano se respetan. Una
  // hora nueva nunca es antes de ahora + MARGEN_AUTOMATICO_MIN.
  const autoScheduleNextMatch = (nextRounds, match, cat, isCons) => {
    const nextRoundIdx = match.round + 1;
    if (nextRoundIdx >= nextRounds.length) return;
    const cur = nextRounds[match.round][match.matchIndex];
    // Ronda previa: el ganador cae en el slot `nextSlot`, no en matchIndex/2.
    const nextMatchIdx = Number.isFinite(cur?.nextSlot)
      ? Math.floor(cur.nextSlot / 2)
      : Math.floor(match.matchIndex / 2);
    const nextMatch = nextRounds[nextRoundIdx][nextMatchIdx];
    if (!nextMatch || !isRealPair(nextMatch.p1) || !isRealPair(nextMatch.p2)) return;
    // Ya jugado (con las mismas parejas: si hubiera cambiado una,
    // advanceWinnerMut le habría borrado el resultado): su hora no se toca.
    if (nextMatch.winner || nextMatch.score) return;

    const parrilla = parrillaParaProgramar(tConfig);
    const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
    const durationMin = durDe(cat);
    const restMin = parseInt(tConfig.restMinutesBetweenMatches ?? 30, 10) || 0;
    const gap = durationMin + restMin;
    const absDe = (m) => parrilla.absDeTiempo(m?.time);
    const prevRound = nextRounds[match.round];
    const hasPrelim = !!prevRound[0]?.isPrelim;
    const preds = hasPrelim
      ? prevRound.filter(p => p.isPrelim && [nextMatchIdx * 2, nextMatchIdx * 2 + 1].includes(p.nextSlot))
      : [prevRound[nextMatchIdx * 2], prevRound[nextMatchIdx * 2 + 1]];
    // Un partido previo con hora fuera de las fechas del torneo (cuadros
    // antiguos) no se puede ordenar: mejor que lo ponga el admin a mano.
    if (preds.some(p => p?.time && absDe(p) == null)) {
      if (!nextMatch.timeManual) { nextMatch.time = null; nextMatch.sinHueco = true; }
      toast(`${nextMatch.p1.name} vs ${nextMatch.p2.name} (${cat}): un partido previo tiene hora fuera de las fechas del torneo; ponle hora a mano.`, 'error', 9000);
      return;
    }
    // No antes de sus predecesores ni de toda la ronda anterior (+ partido +
    // descanso), ni antes del día que le toca a esa ronda.
    const numDays = parrilla.dias.length;
    const numRounds = nextRounds.length;
    const minDay = (!isCons && numDays > 1 && numRounds > 1)
      ? Math.round((nextRoundIdx * (numDays - 1)) / (numRounds - 1))
      : 0;
    const desde = Math.max(
      0,
      parrilla.absInicioDia(minDay),
      ...preds.map(absDe).filter(v => v != null).map(v => v + gap),
      ...prevRound.map(absDe).filter(v => v != null).map(v => v + gap),
    );

    // Agenda con todo lo programado. Las horas provisionales (partidos entre
    // parejas por decidir) de ESTE cuadro no cuentan: solo reservaban sitio y
    // no pueden dejar sin hueco a un partido real; si se pisan, se les quita
    // la hora (se recolocan cuando lleguen sus parejas). Las de otros cuadros
    // sí cuentan, porque desde aquí no se pueden tocar.
    const updatedMain = isCons ? rounds : { ...rounds, [cat]: nextRounds };
    const updatedCons = isCons ? { ...consRounds, [cat]: nextRounds } : consRounds;
    const enFirme = (m) => !!m?.time && (m.timeManual || (isRealPair(m.p1) && isRealPair(m.p2)));
    const propios = new Set(nextRounds.flat());
    const agenda = agendaDeCuadros(parrilla, externalIntervals,
      [{ obj: updatedMain, cons: false }, { obj: updatedCons, cons: true }], durDe, () => false,
      (m) => enFirme(m) || !propios.has(m));
    agenda.vinculos = vinculosDeParejas(tConfig);
    liberar(agenda, nextMatch.id);

    // Las horas puestas a mano se respetan. Una hora automática se conserva
    // solo si sigue valiendo para las dos parejas que acaban de entrar.
    if (nextMatch.time) {
      if (nextMatch.timeManual) return;
      const t = parsearTiempo(nextMatch.time);
      const curAbs = absDe(nextMatch);
      const ini = t ? aMinutos(t.hora) : 0;
      const valida = !!t && curAbs != null && curAbs >= desde
        && ini + durationMin <= parrilla.finDe(t.dia)
        && [nextMatch.p1, nextMatch.p2].every(pp => disponibleEn(horasBloqueadas(pp), t.dia, ini, ini + durationMin)
          && parejaLibre(agenda, pp.id, curAbs, curAbs + durationMin, restMin))
        && pistaLibre(agenda, t.dia, t.pista, ini, ini + durationMin);
      if (valida) return;
    }

    const hueco = elegirHueco(agenda, parrilla, {
      desdeAbs: desde, dur: durationMin, descanso: restMin, pistas: getAllowedCourts(cat, isCons),
      parejas: [nextMatch.p1, nextMatch.p2], courtStartHours: tConfig.courtStartHours,
    });
    if (hueco) {
      nextMatch.time = textoTiempo(hueco);
      delete nextMatch.sinHueco;
      // Un provisional de este mismo cuadro que se pisara con la hora elegida
      // se queda sin hora (se recolocará cuando se conozcan sus parejas).
      const ini = aMinutos(hueco.hora);
      nextRounds.forEach(round => round.forEach(m => {
        if (m === nextMatch || enFirme(m) || !m.time) return;
        const t = parsearTiempo(m.time);
        if (!t || t.dia !== hueco.dia || t.pista !== hueco.pista) return;
        const mi = aMinutos(t.hora);
        if (mi < ini + durationMin && ini < mi + durationMin) m.time = null;
      }));
    } else {
      nextMatch.time = null;
      nextMatch.sinHueco = true;
      toast(`No hay hueco dentro del torneo para ${nextMatch.p1.name} vs ${nextMatch.p2.name} (${cat}): ponle hora a mano o cambia su disponibilidad.${avisoCorte(parrilla)}`, 'error', 9000);
    }
  };

  // Pistas permitidas para una categoría/cuadro. Si el admin no ha marcado
  // ninguna en config, devuelve TODAS las pistas (comportamiento previo).
  // Las pistas configuradas que ya no existen (el admin bajó el nº de
  // pistas después) se ignoran.
  const getAllowedCourts = (cat, isCons) => {
    const total = tConfig.courtsCount || 1;
    const cfg = tConfig.courtsByCategory?.[cat]?.[isCons ? 'cons' : 'main'];
    const valid = Array.isArray(cfg) ? cfg.filter(c => c >= 1 && c <= total) : [];
    if (valid.length > 0) return valid;
    return Array.from({ length: total }, (_, i) => i + 1);
  };

  // Inyecta un perdedor del cuadro principal en el cuadro de consolación.
  // Reemplaza el primer placeholder disponible en R0 (cons-placeholder-*).
  // Si no hay consolación generada o no quedan placeholders, no hace nada.
  // Helpers PUROS (no leen de state, reciben catConsRounds como input).
  // Devuelven el nuevo array o null si no hubo cambios.

  // CONSOLACIÓN ESPEJO: el perdedor del match (mainRound, mainMatchIdx) del
  // cuadro principal va al placeholder cuyo `sourceMain` coincide — no al
  // primer hueco libre. Esto asegura que perdedores de matches adyacentes
  // del principal (M0 y M1, M2 y M3, etc.) se enfrenten entre sí en cons R0,
  // como en cualquier cuadro de doble eliminación estándar.
  // Si no se pasa sourceMain (compat) o no se encuentra el placeholder
  // vinculado, cae al comportamiento legacy: primer placeholder libre.
  const pushLoserToConsPure = (catConsRounds, loser, sourceMain = null) => {
    if (!catConsRounds || catConsRounds.length === 0 || !loser || loser.isBye) return null;
    const alreadyIn = catConsRounds.some(r => r.some(m => m.p1?.id === loser.id || m.p2?.id === loser.id));
    const next = catConsRounds.map(r => r.map(m => ({ ...m })));
    const r0 = next[0];
    // Auto-cura: consolaciones guardadas cuando el placeholder se
    // auto-avanzaba con el BYE dejaban el R0 con winner=placeholder y el
    // hueco de R1 ocupado por "Perdedor por definir" aunque ya hubiera
    // llegado la pareja real. Si hay real-vs-BYE cuyo winner no es la real,
    // la avanzamos ahora (en cuadros sanos es un no-op).
    let healed = false;
    for (const m of r0) {
      if (m.movedUp) continue;
      const real = m.p1?.isBye && isRealPair(m.p2) ? m.p2 : (m.p2?.isBye && isRealPair(m.p1) ? m.p1 : null);
      if (real && m.winner?.id !== real.id) { advanceWinnerMut(next, 0, m.matchIndex, real); healed = true; }
    }
    if (alreadyIn) return healed ? next : null;
    // Coloca al perdedor en el lado indicado. Si el rival es un BYE, pasa
    // directo a la siguiente ronda (winner + hueco de R1): antes solo se
    // sustituía el placeholder y el partido quedaba sin ganador ni forma de
    // avanzar (no hay botón de resultado contra un BYE).
    const place = (m, side) => {
      // Conservamos el vínculo con el partido del principal y soltamos la
      // hora auto-asignada: se calculó para "Perdedor por definir", no para
      // esta pareja (las manuales se respetan).
      const link = m[side]?.sourceMain || loser.sourceMain;
      m[side] = link ? { ...loser, sourceMain: link } : { ...loser };
      if (!m.timeManual) m.time = null;
      const other = side === 'p1' ? m.p2 : m.p1;
      if (other?.isBye) advanceWinnerMut(next, 0, m.matchIndex, m[side]);
      return next;
    };
    // PASS 1 (espejo): buscar placeholder vinculado al main match origen.
    if (sourceMain && Number.isFinite(sourceMain.round) && Number.isFinite(sourceMain.matchIndex)) {
      const linked = (p) => p?.sourceMain?.round === sourceMain.round && p?.sourceMain?.matchIndex === sourceMain.matchIndex;
      for (const m of r0) {
        if (m.p1?.isPlaceholder && linked(m.p1)) return place(m, 'p1');
        if (m.p2?.isPlaceholder && linked(m.p2)) return place(m, 'p2');
      }
      // PASS 1b: el placeholder vinculado se convirtió en BYE porque el
      // resultado anterior de ese match no daba perdedor elegible
      // (releaseConsPlaceholderAsBye). El admin corrigió el resultado y ahora
      // sí hay perdedor: deshacemos el bye, el rival vuelve a tener partido y
      // lo que había avanzado sin jugar se vacía.
      for (const m of r0) {
        for (const side of ['p1', 'p2']) {
          if (!m[side]?.isBye || !linked(m[side])) continue;
          m[side] = { ...loser, sourceMain: m[side].sourceMain };
          m.winner = null; m.score = null;
          if (!m.timeManual) m.time = null;
          clearConsDownstreamMut(next, 0, m.matchIndex);
          // Si el rival también es un BYE (partido liberado entero), la
          // pareja pasa directa ya, sin esperar a la siguiente auto-cura.
          const other = side === 'p1' ? m.p2 : m.p1;
          if (other?.isBye) advanceWinnerMut(next, 0, m.matchIndex, m[side]);
          return next;
        }
      }
    }
    // PASS 2 (fallback legacy): primer placeholder libre.
    for (const m of r0) {
      if (m.movedUp) continue;
      if (m.p1?.isPlaceholder) return place(m, 'p1');
      if (m.p2?.isPlaceholder) return place(m, 'p2');
    }
    for (const m of r0) {
      // Un partido movido entero a la ronda siguiente lleva dos marcadores
      // "isBye" (moved-*): no es un hueco libre, sus parejas ya están en R1.
      if (m.movedUp || String(m.p1?.id || '').startsWith('moved-') || String(m.p2?.id || '').startsWith('moved-')) continue;
      if (m.p1?.isBye && m.p2?.isBye) return place(m, 'p1');
    }
    // Sin hueco → null aunque hayamos auto-curado algo: el aviso de
    // "no hay hueco" en syncConsOnMainWinner tiene prioridad.
    return null;
  };

  // Vacía todo lo que un match de consolación había alimentado aguas abajo
  // (el hueco que ocupaba su ganador en la siguiente ronda, y así
  // sucesivamente). Se usa cuando ese match tiene que volver a jugarse.
  const clearConsDownstreamMut = (rArray, rIdx, mIdx) => {
    let fR = rIdx + 1;
    let fM = mIdx;
    while (fR < rArray.length) {
      const isTop = fM % 2 === 0;
      fM = Math.floor(fM / 2);
      const d = rArray[fR][fM];
      if (!d) break;
      if (isTop) d.p1 = null; else d.p2 = null;
      d.winner = null; d.score = null;
      if (!d.timeManual) d.time = null;
      fR++;
    }
  };

  // Un partido de consolación contra un BYE no se juega: suelta su hora y la
  // pista queda libre. Las puestas a mano se quedaban y, como ahí no sale el
  // lápiz, la casilla seguía ocupada sin forma de quitarla (26/12/2026). Se
  // guarda en `horaSoltada` por si el admin corrige el resultado y el partido
  // vuelve a jugarse (recuperarHorasMut).
  const soltarHoraMut = (m) => {
    if (m.time && m.timeManual) m.horaSoltada = m.time;
    m.time = null;
    m.timeManual = false;
  };

  // Partidos que se habían quedado sin rival y vuelven a tenerlo: recuperan la
  // hora que les puso el admin, salvo que ya la tenga otro partido.
  // `mainCat`: el principal de esta categoría con el resultado recién metido.
  const recuperarHorasMut = (catCons, cat, mainCat) => {
    const vuelven = catCons.flat().filter(m => m.horaSoltada && !m.p1?.isBye && !m.p2?.isBye);
    if (vuelven.length === 0) return;
    const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
    const agenda = agendaDeCuadros(crearParrilla(tConfig), externalIntervals,
      [{ obj: { ...rounds, [cat]: mainCat }, cons: false }, { obj: { ...consRounds, [cat]: catCons }, cons: true }], durDe);
    vuelven.forEach(m => {
      const hora = m.horaSoltada;
      delete m.horaSoltada;
      if (m.time) return; // ya le han puesto otra
      const t = parsearTiempo(hora);
      const ini = t ? aMinutos(t.hora) : 0;
      if (t && pistaLibre(agenda, t.dia, t.pista, ini, ini + durDe(cat))) {
        m.time = hora;
        m.timeManual = true;
      } else {
        toast(`Consolación ${cat}: vuelve a jugarse ${m.p1?.name || '?'} vs ${m.p2?.name || '?'}, pero su hora (${displayTime(hora)}) ya está ocupada. Ponle otra con el lápiz.`, 'error', 9000);
      }
    });
  };

  // El partido de cons R0 se queda sin nadie (BYE vs BYE): mete un BYE en su
  // asiento de R1 y, si el rival de R1 ya es real, pásalo directo. Si aún no
  // ha llegado, advanceWinnerMut lo pasará al verse contra un BYE.
  const byeOutConsR0Mut = (next, m, sourceMain) => {
    const r1 = next[1]?.[Math.floor(m.matchIndex / 2)];
    if (!r1) return;
    const seat = m.matchIndex % 2 === 0 ? 'p1' : 'p2';
    r1[seat] = { id: `cons-bye-released-r1-${Date.now()}-${m.matchIndex}`, name: '---', isBye: true, ...(sourceMain ? { sourceMain } : {}) };
    soltarHoraMut(r1);
    const rival = seat === 'p1' ? r1.p2 : r1.p1;
    if (isRealPair(rival)) advanceWinnerMut(next, 1, r1.matchIndex, rival);
  };

  // Sustituye al perdedor "viejo" por el "nuevo" SOLO en el partido de
  // consolación por el que entró (R0, o R1 si venía de un partido movido).
  // Ese partido tiene que volver a jugarse, así que se vacía su resultado y
  // todo lo que había alimentado aguas abajo (la victoria de su rival en la
  // ronda siguiente tampoco vale ya). Antes se sustituía en TODAS las rondas,
  // y el nuevo perdedor aparecía "avanzado" a rondas que no había jugado.
  // Si newLoser es null queda un placeholder vinculado a `sourceMain` para
  // que una corrección posterior pueda rellenarlo.
  // Devuelve null si oldLoser no estaba en cons.
  const swapLoserInConsPure = (catConsRounds, oldLoser, newLoser, sourceMain = null) => {
    if (!catConsRounds || catConsRounds.length === 0 || !oldLoser) return null;
    const next = catConsRounds.map(r => r.map(m => ({ ...m })));
    const link = sourceMain ? { sourceMain } : {};
    const replaceWith = (newLoser && !newLoser.isBye)
      ? { ...newLoser, ...link }
      : { id: `cons-placeholder-replaced-${Date.now()}`, name: 'Perdedor por definir', isPlaceholder: true, ...link };
    // Partido de entrada: primera ronda donde aparece oldLoser
    let eR = -1, entry = null;
    for (let r = 0; r < next.length && !entry; r++) {
      entry = next[r].find(m => m.p1?.id === oldLoser.id || m.p2?.id === oldLoser.id) || null;
      if (entry) eR = r;
    }
    if (!entry) return null;
    const side = entry.p1?.id === oldLoser.id ? 'p1' : 'p2';
    const other = side === 'p1' ? entry.p2 : entry.p1;
    entry[side] = { ...replaceWith };
    entry.winner = null; entry.score = null;
    if (!entry.timeManual) entry.time = null;
    clearConsDownstreamMut(next, eR, entry.matchIndex);
    // Si el rival era un BYE, la nueva pareja pasa directa igual que la vieja.
    if (other?.isBye && !replaceWith.isPlaceholder) {
      advanceWinnerMut(next, eR, entry.matchIndex, entry[side]);
    }
    return next;
  };

  // Sincroniza la consolación tras asignar/cambiar el winner de un match del
  // cuadro principal. Maneja:
  //   · Primera asignación → inyecta newLoser en consolación.
  //   · Cambio de winner   → swap oldLoser por newLoser en consolación.
  //   · Sin cambio         → no toca nada.
  // Aplica solo a matches R0 (siempre) o R1 cuyo perdedor tuvo BYE en R0.
  // Cuando un placeholder de cons no se va a llenar (porque el cuarto que
  // se reservó para él produjo un loser que ya jugó 2 partidos y no aplica),
  // convertimos SOLO ese placeholder (el vinculado a `sourceMain`) en BYE y
  // auto-advance al rival. Así la pareja que estaba esperando no se queda
  // sin partido. Los placeholders de otros cuartos siguen esperando a su
  // perdedor: liberar "el primero que haya" dejaba a ese perdedor sin sitio.
  // Si la consolación es antigua (placeholders sin `sourceMain`) y no se
  // pasa origen, solo se liberan placeholders sin vínculo.
  const releaseConsPlaceholderAsBye = (cat, sourceMain = null) => {
    setConsRounds(prev => {
      const catCons = prev[cat];
      if (!catCons || catCons.length === 0) return prev;
      const next = catCons.map(r => r.map(m => ({ ...m })));
      const isLinked = (p) => !!p?.isPlaceholder && (
        sourceMain
          ? (p.sourceMain?.round === sourceMain.round && p.sourceMain?.matchIndex === sourceMain.matchIndex)
          : !p.sourceMain
      );
      for (const m of next[0]) {
        const side = isLinked(m.p1) ? 'p1' : (isLinked(m.p2) ? 'p2' : null);
        if (!side) continue;
        const other = side === 'p1' ? m.p2 : m.p1;
        // Convertir placeholder a BYE. Guardamos el vínculo por si el admin
        // corrige el resultado y el perdedor sí tiene que entrar
        // (pushLoserToConsPure deshace el bye).
        m[side] = { id: `cons-bye-released-${Date.now()}-${m.matchIndex}`, name: '---', isBye: true, ...(sourceMain ? { sourceMain } : {}) };
        soltarHoraMut(m);
        // Rival real → pasa directo. Rival BYE (placeholder-vs-BYE, o el 2º
        // de un placeholder-vs-placeholder) → el partido queda vacío y el
        // BYE sube a R1. Si el rival es otro placeholder, se queda a la
        // espera: su propia liberación/colocación resolverá el partido.
        if (isRealPair(other)) advanceWinnerMut(next, 0, m.matchIndex, other);
        else if (other?.isBye) byeOutConsR0Mut(next, m, sourceMain);
        return { ...prev, [cat]: next };
      }
      return prev;
    });
  };

  // Resuelve TODOS los placeholders pendientes de una vez. Útil cuando el
  // admin sabe que ya no van a llegar más perdedores (porque los cuartos
  // del principal ya están todos resueltos o no se va a esperar más).
  // Convierte cada placeholder huérfano en BYE y avanza a su rival.
  const resolveAllConsPlaceholders = async (cat) => {
    const catCons = consRounds[cat];
    if (!catCons || catCons.length === 0) {
      toast('No hay cuadro de consolación que resolver.', 'error');
      return;
    }
    // Cualquier placeholder de R0 cuenta, tenga enfrente una pareja real,
    // un BYE u otro placeholder: todos son huecos que ya no se van a llenar.
    const pending = catCons[0].filter(m => m.p1?.isPlaceholder || m.p2?.isPlaceholder);
    if (pending.length === 0) {
      toast('No hay placeholders pendientes que resolver.', 'success');
      return;
    }
    const ok = await confirmDialog(
      `Hay ${pending.length} hueco${pending.length === 1 ? '' : 's'} de consolación que no se va${pending.length === 1 ? '' : 'n'} a llenar. ¿Pasamos a las parejas que esperaban directo a la siguiente ronda con BYE?`,
      { title: 'Resolver placeholders pendientes', okText: 'Sí, avanzar' }
    );
    if (!ok) return;
    setConsRounds(prev => {
      const cc = prev[cat];
      if (!cc || cc.length === 0) return prev;
      const next = cc.map(r => r.map(m => ({ ...m })));
      next[0].forEach(m => {
        for (const side of ['p1', 'p2']) {
          if (!m[side]?.isPlaceholder) continue;
          // Conservamos el vínculo con el principal para que una corrección
          // posterior pueda deshacer el bye (pushLoserToConsPure PASS 1b).
          const link = m[side].sourceMain;
          m[side] = { id: `cons-bye-released-${Date.now()}-${m.matchIndex}`, name: '---', isBye: true, ...(link ? { sourceMain: link } : {}) };
          soltarHoraMut(m);
          const other = side === 'p1' ? m.p2 : m.p1;
          if (isRealPair(other)) advanceWinnerMut(next, 0, m.matchIndex, other);
          else if (other?.isBye) byeOutConsR0Mut(next, m, link);
        }
      });
      return { ...prev, [cat]: next };
    });
    // Horas que se quedan libres: la de cada partido y, si no había ninguna
    // pareja esperando, la del siguiente (le llega un BYE).
    const libres = [...new Set(pending.flatMap(m => [m, [m.p1, m.p2].some(isRealPair) ? null : catCons[1]?.[Math.floor(m.matchIndex / 2)]])
      .map(m => m?.time).filter(Boolean))].map(displayTime);
    toast(`✓ ${pending.length} hueco${pending.length === 1 ? '' : 's'} resuelto${pending.length === 1 ? '' : 's'}: las parejas que esperaban pasan a la siguiente ronda.${libres.length ? ` Queda libre: ${libres.join(', ')}.` : ''}`, 'success', libres.length ? 9000 : undefined);
  };

  const syncConsOnMainWinner = (cat, match, oldWinner, newWinner, mainCat) => {
    if (!match.p1 || !match.p2 || match.p1.isBye || match.p2.isBye) return;
    if (!newWinner) return;

    const newLoser = newWinner.id === match.p1.id ? match.p2 : match.p1;
    if (!newLoser || newLoser.isBye) return;
    const oldLoser = oldWinner ? (oldWinner.id === match.p1.id ? match.p2 : match.p1) : null;
    if (oldLoser && oldLoser.id === newLoser.id) return;

    // hasPrelim = R0 son partidos isPrelim → la primera ronda real del cuadro
    // principal es R1 (cuartos en el caso típico). En ese caso TODOS los
    // perdedores de R1 van a consolación porque para ellos R1 es su primer
    // partido jugado del torneo.
    const r0 = (rounds[cat] || [])[0] || [];
    const hasPrelim = !!r0[0]?.isPrelim;

    // Elegible para consolación: perdedor de R0 (siempre) o de R1 si R1 fue
    // su primer partido (había previa, o tuvo BYE en R0).
    const eligible = (p) => {
      if (match.round === 0) return true;
      if (match.round !== 1) return false;
      if (hasPrelim) return true;
      const r0Match = r0.find(r0m => r0m.p1?.id === p.id || r0m.p2?.id === p.id);
      return !!(r0Match && (r0Match.p1?.isBye || r0Match.p2?.isBye));
    };
    const newEligible = eligible(newLoser);
    // sourceMain identifica la posición espejo donde debe ir el perdedor.
    // Para R1 con bye (sin previa), el placeholder está vinculado al R1
    // donde compitió por primera vez, no al R0 (que era bye).
    const sourceMain = { round: match.round, matchIndex: match.matchIndex };

    const catCons = consRounds[cat];
    if (!catCons || catCons.length === 0) return;

    // 1) El perdedor viejo estaba en cons → lo sustituye el nuevo (si es
    //    elegible) o vuelve a quedar un placeholder vinculado a este match.
    //    Hay que mirar a los DOS perdedores: antes solo se miraba al nuevo y,
    //    si no era elegible, el viejo se quedaba en consolación aunque
    //    hubiera pasado a ganar en el principal.
    let updated = null;
    if (oldLoser) {
      updated = swapLoserInConsPure(catCons, oldLoser, newEligible ? newLoser : null, sourceMain);
    }
    // 2) El viejo no estaba en cons (o no había) → inyectar al nuevo si es elegible.
    if (!updated && newEligible) {
      const alreadyIn = catCons.some(r => r.some(m => m.p1?.id === newLoser.id || m.p2?.id === newLoser.id));
      updated = pushLoserToConsPure(catCons, newLoser, sourceMain);
      if (!updated && !alreadyIn) {
        toast(`No hay hueco en consolación para ${newLoser.name}. Revisa el cuadro de consolación.`, 'error');
      }
    }
    if (updated) {
      recuperarHorasMut(updated, cat, mainCat);
      setConsRounds(prev => ({ ...prev, [cat]: updated }));
    }
    // 3) El nuevo perdedor no es elegible (ya jugó R0): el placeholder
    //    vinculado a este match (el original, o el que acaba de reponer el
    //    swap) no se va a llenar nunca → lo liberamos como BYE conservando
    //    sourceMain (PASS 1b de pushLoserToConsPure lo deshace si el admin
    //    vuelve a corregir) y el rival que esperaba avanza. Los updaters se
    //    encadenan en orden, así que este ve ya el estado del swap.
    if (!newEligible && match.round === 1 && !hasPrelim) {
      // Avisa de la hora que se queda libre: la del partido que esperaba a
      // este perdedor o, si enfrente había un BYE, la del siguiente.
      const base = updated || catCons;
      const m0 = base[0].find(m => [m.p1, m.p2].some(p => p?.isPlaceholder && p.sourceMain?.round === match.round && p.sourceMain.matchIndex === match.matchIndex));
      const m1 = m0?.p1?.isBye || m0?.p2?.isBye ? base[1]?.[Math.floor(m0.matchIndex / 2)] : null;
      [m0, m1].filter(m => m?.time).forEach(m => {
        const pasa = [m.p1, m.p2].find(isRealPair);
        toast(`Consolación ${cat}: ${pasa ? `${pasa.name} se quedan sin rival y pasan directos` : 'un partido se queda sin rival y no se juega'}. Queda libre ${displayTime(m.time)}.`, 'info', 9000);
      });
      releaseConsPlaceholderAsBye(cat, sourceMain);
    }
  };

  // Ganador fijado a mano por el admin (W.O., retirada, marcador que no
  // decide...). Si se pasa `scoreStr` se guarda también como marcador.
  const handleSetWinner = (match, participant, isCons = false, cat, scoreStr = '') => {
    setEditingScoreId(null);
    setScoreInput('');
    if (!isRealPair(participant)) return;
    if (!isRealPair(match.p1) || !isRealPair(match.p2)) {
      toast('Este partido aún no tiene las dos parejas definidas.', 'error');
      return;
    }
    const targetRoundsGlob = isCons ? consRounds : rounds;
    const targetRounds = targetRoundsGlob[cat];
    const nextRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    const trimmed = (scoreStr || '').trim();
    if (trimmed) nextRounds[match.round][match.matchIndex].score = trimmed;
    if (match.isRR) {
      nextRounds[match.round][match.matchIndex].winner = participant;
      if (isCons) setConsRounds({ ...consRounds, [cat]: nextRounds });
      else setRounds({ ...rounds, [cat]: nextRounds });
      return;
    }
    advanceWinnerMut(nextRounds, match.round, match.matchIndex, participant);
    if (isCons) syncThirdPlaceMut(nextRounds, match, participant);
    autoScheduleNextMatch(nextRounds, match, cat, isCons);

    if (isCons) {
      setConsRounds({ ...consRounds, [cat]: nextRounds });
    } else {
      setRounds({ ...rounds, [cat]: nextRounds });

      // ── Auto-inyectar perdedor en el cuadro de consolación ──────────────
      // Reglas:
      //   · Perdedor de R0  → siempre va a consolación.
      //   · Perdedor de R1  → solo si su oponente de R0 era BYE (él no jugó R0).
      // Si el admin corrige el resultado, el helper también swap el loser
      // viejo por el nuevo en la consolación, en lugar de añadir uno nuevo.
      syncConsOnMainWinner(cat, match, match.winner, participant, nextRounds);
    }
  };

  // Mueve el partido entero (ambas parejas) a la siguiente ronda de
  // consolación, sin jugarse en esta ronda. Útil cuando no hay rivales
  // suficientes en la siguiente ronda y el admin prefiere que las dos parejas
  // se enfrenten una ronda más adelante (p.ej. mover un cuartos a semis).
  const handleAdvanceMatchWhole = (match, cat) => {
    if (!match.p1 || !match.p2) return;
    if (match.p1.isBye || match.p2.isBye) return;
    if (match.p1.isPlaceholder || match.p2.isPlaceholder) return;
    if (match.p1.isPrelimPlaceholder || match.p2.isPrelimPlaceholder) return;
    if (!window.confirm(`¿Pasar el partido completo a la siguiente ronda?\n\n${match.p1.name}\nvs\n${match.p2.name}\n\nLas dos parejas se enfrentarán en la ronda siguiente sin jugar este partido.`)) return;

    // Se calcula sobre el estado actual (no dentro del updater) para poder
    // avisar al admin de por qué no se mueve.
    const targetRounds = consRounds[cat];
    if (!targetRounds || match.round + 1 >= targetRounds.length) {
      toast('No hay siguiente ronda a la que avanzar.', 'error');
      return;
    }
    const nextRounds = targetRounds.map(r => r.map(m => ({ ...m })));
    const cur = nextRounds[match.round][match.matchIndex];
    const nextIdx = Math.floor(match.matchIndex / 2);
    const next = nextRounds[match.round + 1][nextIdx];
    if (!next) {
      toast('No hay siguiente ronda a la que avanzar.', 'error');
      return;
    }

    // El hueco del partido hermano (matchIndex ^ 1) en la siguiente ronda.
    // Si ya lo ocupa una pareja real (ganador del hermano, avance por BYE o
    // un partido movido antes), mover este partido la pisaría.
    const isTop = match.matchIndex % 2 === 0;
    const siblingSlot = isTop ? next.p2 : next.p1;
    if (siblingSlot && !siblingSlot.isBye) {
      toast('No se puede mover: la siguiente ronda ya tiene una pareja del partido hermano.', 'error');
      return;
    }

    // Colocar ambas parejas en el partido siguiente.
    next.p1 = cur.p1;
    next.p2 = cur.p2;
    next.winner = null;
    next.score = null;
    if (!next.timeManual) next.time = null;

    // Marcar el partido actual como movido — se vacían parejas, ganador,
    // marcador y hora para que no acepte resultado y muestre un aviso.
    cur.p1 = { id: `moved-${cur.id}-p1`, name: '↗ Movido a siguiente ronda', isBye: true };
    cur.p2 = { id: `moved-${cur.id}-p2`, name: '↗ Movido a siguiente ronda', isBye: true };
    cur.winner = null;
    cur.score = null;
    cur.time = null;
    cur.timeManual = false;
    cur.movedUp = true;

    setConsRounds(prev => ({ ...prev, [cat]: nextRounds }));
    toast(`Partido movido a la siguiente ronda.${match.time ? ` Queda libre ${displayTime(match.time)}.` : ''}`);
  };


  // Genera el cuadro de eliminatorias finales tras una liguilla.
  // Toma los top N (configurable) de la clasificación de la categoría y los
  // empareja al estilo estándar (1º vs último, 2º vs penúltimo, etc.) en
  // consRounds[cat], reutilizando la estructura existente.
  const generateLiguillaKO = (cat) => {
    const catRounds = rounds[cat];
    if (!catRounds || catRounds.length === 0) return;

    // Clasificación con desempates (misma lógica que el panel y la web pública).
    const ordered = computeLiguillaStandings(catRounds);

    const totalPlayed = catRounds.reduce((acc, r) => acc + r.filter(m => m.winner).length, 0);
    const totalMatches = catRounds.reduce((acc, r) => acc + r.length, 0);
    if (totalPlayed < totalMatches) {
      toast(`La liguilla todavía tiene partidos sin resultado (${totalMatches - totalPlayed} pendientes). Resuélvelos antes de generar las eliminatorias.`);
      return;
    }

    const qualifyN = parseInt(tConfig.liguillaQualifyPerGroup || 2, 10);
    if (ordered.length < qualifyN) {
      toast(`No hay suficientes parejas clasificadas (${ordered.length}) para generar las eliminatorias con top ${qualifyN}.`, 'error');
      return;
    }

    // Top N → emparejamientos estándar: 1 vs N, 2 vs N-1, etc.
    const top = ordered.slice(0, qualifyN);
    const koRounds = [];
    let pow = 1;
    while (pow < qualifyN) pow *= 2;
    const numRounds = Math.log2(pow);

    // Slot 0 (top): seed1 vs lastSeed; slot 1: seed2 vs (last-1) etc.
    const r0Matches = [];
    for (let i = 0; i < pow / 2; i++) {
      const a = top[i] ? top[i].pair : null;
      const b = top[pow - 1 - i] ? top[pow - 1 - i].pair : null;
      r0Matches.push({
        id: `ko-${cat}-r0-m${i}`,
        round: 0,
        matchIndex: i,
        p1: a || { id: `ko-bye-${cat}-${i}-a`, name: '---', isBye: true },
        p2: b || { id: `ko-bye-${cat}-${i}-b`, name: '---', isBye: true },
        winner: null, time: null, score: null,
      });
    }
    koRounds.push(r0Matches);

    for (let r = 1; r < numRounds; r++) {
      const numMatchesInRound = pow / Math.pow(2, r + 1);
      const matches = [];
      for (let m = 0; m < numMatchesInRound; m++) {
        matches.push({
          id: `ko-${cat}-r${r}-m${m}`,
          round: r, matchIndex: m,
          p1: null, p2: null, winner: null, time: null, score: null,
        });
      }
      koRounds.push(matches);
    }

    // Si hay opción de 3º y 4º puesto, lo añadimos como un match aparte en
    // un campo extra del torneo: lo guardamos al final del array de la última
    // ronda como una entrada con id especial.
    if (tConfig.liguillaThirdPlace && qualifyN >= 4 && numRounds >= 2) {
      koRounds[numRounds - 1].push({
        id: `ko-${cat}-3rd`,
        round: numRounds - 1, matchIndex: 1,
        p1: null, p2: null, winner: null, time: null, score: null,
        isThirdPlace: true,
      });
    }

    setConsRounds(prev => ({ ...prev, [cat]: koRounds }));
    toast(`✅ Eliminatorias finales generadas (top ${qualifyN}). Aparecerán como cuadro adicional debajo de la liguilla.`, 'success');
  };

  const generateConsolation = (cat) => {
    const catRounds = rounds[cat];
    if (!catRounds || catRounds.length < 1) return;

    // Detección de ronda previa: si R0 son partidos isPrelim, la primera
    // ronda "real" del cuadro principal es R1 (los cuartos en este caso),
    // así que los perdedores de R1 también van a consolación porque para
    // ellos R1 ES su primera (y única) ronda jugada.
    const hasPrelim = !!catRounds[0]?.[0]?.isPrelim;

    // CONSOLACIÓN ESPEJO: cada SLOT de la consolación R0 está vinculado a un
    // MATCH origen del cuadro principal. El perdedor de ese match aterriza
    // SIEMPRE en su slot espejo, no donde haya hueco.
    //
    // `mainSources[i]` = info del match del principal que alimenta el slot i
    // de cons R0 (in-order, sin shuffle). Cada entry tiene:
    //   - sourceMain: { round, matchIndex }      ← para enlazar el placeholder
    //   - loser:      perdedor actual (si ya hay) o null si aún no se jugó
    //
    // Recorremos los R0 main matches EN ORDEN; cada match real que produce
    // perdedor genera UN slot espejo. Después, los R1 cons-eligibles (con
    // previa o con bye-en-R0) generan slots adicionales DESPUÉS, manteniendo
    // el orden del cuadro principal.
    const mainSources = [];

    // Helper: dice si una pareja vino a R1 vía BYE en R0 (solo jugó 1 partido).
    const cameFromBye = (player) => {
      if (!player || player.isBye || player.isPlaceholder) return false;
      const r0Match = catRounds[0].find(r0m => r0m.p1?.id === player.id || r0m.p2?.id === player.id);
      return r0Match && (r0Match.p1?.isBye || r0Match.p2?.isBye);
    };

    if (!hasPrelim) {
      // ESPEJO EXACTO: un hueco por cada partido de la primera ronda del
      // principal, en SU MISMA POSICIÓN (lo de arriba arriba y lo de abajo
      // abajo). Antes iban primero todos los perdedores de R0 y luego las
      // plazas de los del bye, y una pareja de abajo del cuadro salía arriba
      // en la consolación.
      //  · Partido normal → su perdedor.
      //  · Partido con BYE → la pareja del bye, si pierde su primer partido
      //    (el de R1). Si su hermano también era BYE, el R1 enfrenta a las dos
      //    del bye y solo hay un perdedor: va en el hueco de arriba y el de
      //    abajo queda BYE. Si la del bye ya ganó su R1, el hueco queda BYE.
      const r0m = catRounds[0];
      const esByeR0 = (m) => !!(m && (m.p1?.isBye || m.p2?.isBye));
      r0m.forEach((m, mIdx) => {
        if (!m || !m.p1 || !m.p2 || (m.p1.isBye && m.p2.isBye)) { mainSources.push({ bye: true }); return; }
        if (!esByeR0(m)) {
          const loser = m.winner ? (m.winner.id === m.p1.id ? m.p2 : m.p1) : null;
          mainSources.push({ sourceMain: { round: 0, matchIndex: mIdx }, loser });
          return;
        }
        const k = Math.floor(mIdx / 2);
        if (mIdx % 2 === 1 && esByeR0(r0m[mIdx - 1])) { mainSources.push({ bye: true }); return; }
        const r1 = (catRounds[1] || [])[k];
        let loser = null;
        if (r1?.winner && r1.p1 && r1.p2 && !r1.p1.isBye && !r1.p2.isBye) {
          const perdedor = r1.winner.id === r1.p1.id ? r1.p2 : r1.p1;
          if (!cameFromBye(perdedor)) { mainSources.push({ bye: true }); return; } // ganó la del bye
          loser = perdedor;
        }
        mainSources.push({ sourceMain: { round: 1, matchIndex: k }, loser });
      });
    } else catRounds[0].forEach((m, mIdx) => {
      if (!m.p1 || !m.p2) return;
      if (m.p1.isBye || m.p2.isBye) return; // bye en R0 → no produce perdedor real aquí
      let loser = null;
      if (m.winner) {
        loser = m.winner.id === m.p1.id ? m.p2 : m.p1;
      }
      mainSources.push({ sourceMain: { round: 0, matchIndex: mIdx }, loser });
    });

    if (hasPrelim) (catRounds[1] || []).forEach((m, mIdx) => {
      // OJO: no exigimos las dos parejas. Una pareja con BYE en R0 ya está
      // en su match de R1 (generateBracket la avanza al crear el cuadro)
      // mientras el otro lado sigue null hasta que se juegue su R0. Ese es
      // justo el caso cons-eligible: hay que reservar su slot espejo YA o,
      // cuando pierda en R1, no habrá placeholder para ella y se perdería.
      const known = [m.p1, m.p2].filter(Boolean);
      if (known.length === 0) return;            // nadie conocido aún
      if (m.p1?.isBye && m.p2?.isBye) return;    // bye vs bye → sin perdedor
      // Solo R1 cons-eligibles:
      //   · con previa → todos los R1 (la previa cuenta como su 1er partido)
      //   · sin previa → solo si AL MENOS UNO vino de bye en R0
      // CRÍTICO: si solo UNO vino de bye, el OTRO ya jugó 2 partidos (R0+R1)
      // y NO va a cons. Antes esto no se filtraba al asignar loser → si
      // perdía la pareja "no-bye", aparecía duplicada en cons (ya estaba
      // como loser de su R0). Ahora calculamos el loser SOLO si es cons-eligible.
      const p1FromBye = cameFromBye(m.p1);
      const p2FromBye = cameFromBye(m.p2);
      const eligible = hasPrelim ? true : (p1FromBye || p2FromBye);
      if (!eligible) return;

      let loser = null;
      if (m.winner && m.p1 && m.p2 && !m.p1.isBye && !m.p2.isBye) {
        const candidateLoser = m.winner.id === m.p1.id ? m.p2 : m.p1;
        if (candidateLoser?.isBye) {
          loser = null;
        } else if (hasPrelim) {
          // con previa todos elegibles
          loser = candidateLoser;
        } else {
          // sin previa, solo si el LOSER vino de bye (jugó 1 partido). Si
          // perdió la pareja que jugó R0 normal, ya jugó 2 → no cons.
          const loserCameFromBye = candidateLoser.id === m.p1.id ? p1FromBye : p2FromBye;
          loser = loserCameFromBye ? candidateLoser : null;
        }
      }
      // Match de R1 ya resuelto cuyo perdedor NO es cons-eligible (jugó
      // R0+R1) o cuyo "perdedor" es un BYE: nunca va a mandar a nadie a
      // consolación, así que no reservamos slot. Antes dejaba un placeholder
      // muerto y su rival se quedaba en "Esperando rival" para siempre.
      if (m.winner && !loser) return;
      mainSources.push({ sourceMain: { round: 1, matchIndex: mIdx }, loser });
    });

    // DEDUPE: red de seguridad — si por cualquier inconsistencia (bracket
    // regenerado, doble inscripción, etc.) el mismo loser apareciera en dos
    // entries, nos quedamos con la primera (la de R0 si la hubiera).
    {
      const seenIds = new Set();
      const dedup = [];
      for (const src of mainSources) {
        // En el espejo cada hueco tiene su sitio: un repetido pasa a BYE en
        // vez de desaparecer (si desapareciera, se correría todo lo de abajo).
        if (src.loser && seenIds.has(src.loser.id)) { if (!hasPrelim) dedup.push({ bye: true }); continue; }
        if (src.loser) seenIds.add(src.loser.id);
        dedup.push(src);
      }
      mainSources.length = 0;
      mainSources.push(...dedup);
    }

    // El tamaño y la composición del cuadro de consolación ahora vienen
    // íntegramente de `mainSources` (construido arriba): un slot por cada
    // R0 main match real + un slot por cada R1 cons-eligible. No necesitamos
    // contar `expectedLosers` aparte ni rellenar con placeholders extra.

    // CONSOLACIÓN ESPEJO (sin shuffle): construimos consPlayers RESPETANDO el
    // orden de `mainSources`. Cada entrada lleva `sourceMain` (referencia al
    // match origen del principal). Esto garantiza que el match cons R0 M0
    // empareje a los perdedores de main M0 y M1, M0/M1 vs M2/M3, etc. — el
    // "espejo" estándar de un cuadro de doble eliminación.
    //
    // Resultado: el orden de mainSources determina el bracket de cons R0.
    // Si una entry ya tiene loser conocido, se mete el loser real (con
    // sourceMain anotado por consistencia). Si no, se crea un placeholder
    // anclado a ese sourceMain — cuando llegue el loser real desde
    // pushLoserToConsPure, se ubicará en ESE slot concreto (no en el primero
    // libre).
    let consPlayers = mainSources.map((src, i) => {
      if (src.bye) return { id: `cons-bye-${cat}-espejo-${i}`, name: '---', isBye: true };
      if (src.loser && !src.loser.isBye) {
        return { ...src.loser, sourceMain: src.sourceMain };
      }
      return {
        id: `cons-placeholder-${cat}-r${src.sourceMain.round}-m${src.sourceMain.matchIndex}`,
        name: 'Perdedor por definir',
        isPlaceholder: true,
        sourceMain: src.sourceMain,
      };
    });

    // Fallback final: si por algún motivo no hay nada, abortar.
    if (consPlayers.filter(x => !x.isBye).length < 2) {
      toast(`No hay suficientes parejas para generar el cuadro de consolación de "${cat}".`);
      return;
    }

    let p = [...consPlayers];
    // ⚠️ Antes aquí había un shuffle (perdedores reales) o un interleave
    // de mitades (placeholders). Ambos rompían la estructura espejo, así
    // que los hemos eliminado. El orden viene tal cual de mainSources: sin
    // ronda previa, cada pareja juega contra la siguiente que pierda de su
    // lado del cuadro (Fernando Candón, que perdió en dieciseisavos, contra
    // quien pierda Carlos Dávila–Javier Prieto si tiene consolación).

    let pow = 2;
    while (pow < p.length) pow *= 2;
    const byesCount = pow - p.length;
    // Intercalar BYEs entre parejas reales para evitar BYE vs BYE
    // y que ninguna pareja llegue directamente a la final sin jugar
    const paddedP = [];
    let byeAdded = 0;
    for (let i = 0; i < p.length; i++) {
      paddedP.push(p[i]);
      if (byeAdded < byesCount) {
        paddedP.push({ id: `cons-bye-${cat}-${byeAdded}`, name: '---', isBye: true });
        byeAdded++;
      }
    }
    p = paddedP;

    const numRounds = Math.log2(pow);
    const newRounds = [];

    // Programador (src/utils/torneoHorarios.js): la agenda lleva TODO lo
    // programado en el resto de cuadros (principal y consolación de todas las
    // categorías, salvo la consolación de esta, que se regenera), más los
    // bloqueos y reservas del club. Pistas de CONSOLACIÓN (getAllowedCourts).
    // Nada antes de ahora + MARGEN_AUTOMATICO_MIN (en pleno torneo).
    const parrilla = parrillaParaProgramar(tConfig);
    const durDe = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
    const durationMin = durDe(cat);
    const restMin = parseInt(tConfig.restMinutesBetweenMatches ?? 30, 10) || 0;
    const gap = durationMin + restMin;
    const agenda = agendaDeCuadros(parrilla, externalIntervals,
      [{ obj: rounds, cons: false }, { obj: consRounds, cons: true }], durDe, (c, cons) => cons && c === cat);
    agenda.vinculos = vinculosDeParejas(tConfig);
    const allowedCourtsForCons = getAllowedCourts(cat, true);
    const absDe = (m) => parrilla.absDeTiempo(m?.time);
    const programar = (match, desdeAbs = 0) => {
      const hueco = elegirHueco(agenda, parrilla, {
        desdeAbs, dur: durationMin, descanso: restMin, pistas: allowedCourtsForCons,
        parejas: [match.p1, match.p2], courtStartHours: tConfig.courtStartHours,
      });
      if (hueco) {
        match.time = textoTiempo(hueco);
        delete match.sinHueco;
        ocupar(agenda, parrilla, { ...hueco, dur: durationMin, parejas: [match.p1, match.p2], etiqueta: match.id });
      } else {
        match.time = null;
        match.sinHueco = true;
      }
    };

    for (let r = 0; r < numRounds; r++) {
      const numMatchesInRound = pow / Math.pow(2, r + 1);
      const matches = [];
      for (let m = 0; m < numMatchesInRound; m++) {
        matches.push({
          id: `cons-cat-${cat}-r${r}-m${m}`,
          round: r,
          matchIndex: m,
          p1: r === 0 ? p[m * 2] : null,
          p2: r === 0 ? p[m * 2 + 1] : null,
          winner: null,
          time: null,
          score: null
        });
      }
      newRounds.push(matches);
    }

    // R0: solo real contra real, los de menos huecos primero, y nunca antes
    // del partido del principal del que sale cada perdedor (+ descanso).
    if (newRounds[0]) {
      newRounds[0]
        .filter(match => isRealPair(match.p1) && isRealPair(match.p2))
        .map(match => ({ match, demand: huecosComunes(parrilla, durationMin, match.p1, match.p2) }))
        .sort((a, b) => a.demand - b.demand)
        .forEach(({ match }) => {
          const origen = [match.p1, match.p2]
            .map(x => x?.sourceMain && catRounds[x.sourceMain.round]?.[x.sourceMain.matchIndex])
            .map(absDe).filter(v => v != null);
          programar(match, origen.length > 0 ? Math.max(...origen) + gap : 0);
        });
    }

    // Los BYE de R0 se avanzan ANTES de programar R1+ (advanceWinnerMut borra
    // la hora del partido siguiente al cambiar la pareja; hacerlo después
    // tumbaba los horarios recién calculados hasta la final).
    if (newRounds[0]) {
       // Solo avanzamos parejas REALES contra BYE. Un placeholder contra BYE
       // se queda quieto: cuando llegue el perdedor real, pushLoserToConsPure
       // lo avanza. Antes se avanzaba el placeholder y al llegar la pareja el
       // R0 se quedaba con winner=placeholder y R1 con "Perdedor por definir"
       // sin ninguna forma de arreglarlo.
       newRounds[0].forEach(match => {
          if (match.p1?.isBye && isRealPair(match.p2)) {
             advanceWinnerMut(newRounds, 0, match.matchIndex, match.p2);
          } else if (match.p2?.isBye && isRealPair(match.p1)) {
             advanceWinnerMut(newRounds, 0, match.matchIndex, match.p1);
          }
       });
    }

    // R1+: cada partido después de sus predecesores y de toda la ronda
    // anterior. No se pre-programa si algún predecesor aún no tiene hora y no
    // se sabe quién lo gana (placeholder, o partido real sin hora): su hora
    // llegará con los resultados o con "Recalcular horarios".
    {
      const predBlocks = (m) => {
        if (!m || m.time) return false;
        if (m.p1?.isPlaceholder || m.p2?.isPlaceholder) return true;
        return !(m.p1?.isBye || m.p2?.isBye);
      };
      for (let r = 1; r < newRounds.length; r++) {
        const barrera = Math.max(0, ...newRounds[r - 1].map(absDe).filter(v => v != null).map(v => v + gap));
        newRounds[r].forEach((match, mIdx) => {
          const predA = newRounds[r - 1][mIdx * 2];
          const predB = newRounds[r - 1][mIdx * 2 + 1];
          if (predBlocks(predA) || predBlocks(predB)) return;
          const predAbs = Math.max(0, ...[predA, predB].map(absDe).filter(v => v != null).map(v => v + gap));
          programar(match, Math.max(predAbs, barrera));
        });
      }
    }
    setConsRounds(prev => ({...prev, [cat]: newRounds}));
  };

  // ── PDF del cuadro, dibujado para imprimir (src/utils/cuadroPdf.js) ──
  // Cabecera de cada partido en el PDF, como en el cuadro de la app: día,
  // hora y pista ("SÁB 14/11 16:00 - PISTA 1"), o en qué está.
  const etiquetaPartidoPdf = (m) => {
    const real = (p) => p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
    const reales = (real(m?.p1) ? 1 : 0) + (real(m?.p2) ? 1 : 0);
    const t = parsearTiempo(m?.time);
    if (t && (m.timeManual || reales === 2)) {
      const [dd, mm] = t.dia.split('/').map(Number);
      const anio = Number(String(tConfig.startDate || '').slice(0, 4)) || new Date().getFullYear();
      const fecha = new Date(anio, (mm || 1) - 1, dd || 1, 12);
      const dia = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][fecha.getDay()];
      return `${dia} ${t.dia} ${t.hora} - ${getCourtName(t.pista)}`;
    }
    if (reales === 2) return m?.sinHueco ? 'Sin hueco en el torneo' : 'Horario por definir';
    if (reales === 1) return 'Esperando rival';
    return 'Esperando rondas previas';
  };
  // Nombre de cada lado, como en la app: la pareja, '---' si es un bye y
  // vacío si aún no se sabe (la fila sale en verde claro).
  const nombreParejaPdf = (p) => {
    if (p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder) return p.name || '';
    if (p?.isBye) return '---';
    if (p?.isPrelimPlaceholder) return p.name || 'Ganador de la previa';
    if (p?.isPlaceholder) return p.name || 'Perdedor por definir';
    return '';
  };
  const descargarCuadroPdf = async (cat, isCons) => {
    if (exportandoRef.current) return;
    exportandoRef.current = true;
    try {
      // Antes del PDF, lo último: si otro dispositivo ha cambiado el torneo,
      // el PDF sale con lo de la base de datos (y esta pantalla avisa).
      let alDia = null;
      try { alDia = await comprobarAlDia(); } catch { alDia = null; }
      if (alDia === false) { avisarNoHecho('descargado el PDF'); return; }
      let fuente = isCons ? consRounds : rounds;
      if (alDia && alDia.data) {
        marcarConflicto(MENSAJE_CAMBIOS_FUERA);
        const c = alDia.data.config || {};
        fuente = sinHorasProvisionales((isCons ? c.consRounds : c.rounds) || {});
      }
      const datos = fuente?.[cat] || [];
      if (!datos.length) { toast('Este cuadro está vacío.', 'warning'); return; }
      let logo = null;
      try {
        const res = await fetch('/logo.png');
        const blob = await res.blob();
        logo = await new Promise(resolve => { const fr = new FileReader(); fr.onloadend = () => resolve(fr.result); fr.readAsDataURL(blob); });
      } catch { logo = null; }
      const esKO = isCons && tConfig.formatByCategory?.[cat] === 'liguilla_ko';
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
      dibujarCuadroPdf(pdf, datos, {
        titulo: `${tConfig.name || 'Torneo'} - ${esKO ? 'Eliminatorias finales' : (isCons ? 'Consolación' : 'Principal')} · ${cat}`,
        consolacion: isCons && !esKO,
        textoCampeon: isCons && !esKO ? 'CAMPEÓN CONSOLACIÓN' : 'CAMPEÓN ABSOLUTO',
        logo,
        nombreRonda: (r) => getRoundName(r, datos),
        etiqueta: (m) => etiquetaPartidoPdf(m),
        nombrePareja: (p) => nombreParejaPdf(p),
      });
      const limpio = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      await descargarBlob(pdf.output('blob'), `Cuadro_${limpio(tConfig.name || 'Torneo')}_${isCons ? 'Consolacion' : 'Principal'}_${limpio(cat)}.pdf`);
    } catch (e) {
      console.error('Error generando el PDF del cuadro:', e);
      toast('Hubo un error al generar el PDF.', 'error');
    } finally {
      exportandoRef.current = false;
    }
  };

  const handleDownloadPDF = async (elementId, title) => {
    // Un segundo clic mientras se hace el PDF sacaba dos y dejaba el cuadro
    // con el estilo de exportación: se ignora.
    if (exportandoRef.current) return;
    exportandoRef.current = true;
    // El PDF es una foto del cuadro en pantalla: si otro dispositivo ha
    // cambiado el torneo, esta pantalla está desactualizada y saldría mal
    // (pasaba: horas viejas). Entonces no se hace y se pide cargar lo último.
    let alDia;
    try {
      alDia = await comprobarAlDia();
    } catch {
      alDia = null;
    }
    if (alDia === false) { exportandoRef.current = false; avisarNoHecho('descargado el PDF'); return; }
    if (alDia && alDia.data) { exportandoRef.current = false; marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho('descargado el PDF', 'fuera'); return; }
    if (!document.getElementById(elementId)) { exportandoRef.current = false; return; }
    setIsExporting(elementId);

    // Pequeño retardo para asegurar que la UI se actualizó (escondiendo botones).
    setTimeout(async () => {
      const element = document.getElementById(elementId);
      if (!element) { exportandoRef.current = false; setIsExporting(false); return; }
      // Inyectamos estilos solo durante la captura para reforzar contraste y
      // saturación de los colores. Cuando se imprime una imagen JPEG/PNG en
      // papel los colores claros se ven lavados; estos ajustes los hacen más
      // legibles sin cambiar la UI normal.
      const exportStyle = document.createElement('style');
      exportStyle.id = 'tm-pdf-export-styles';
      // Escapamos el id: viene del nombre de la categoría (solo se cambian
      // espacios) y con "/", "+", "(" el selector era inválido y el navegador
      // descartaba TODAS las reglas en silencio (PDF sin refuerzo de contraste).
      const idSel = `#${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(elementId) : elementId}`;
      exportStyle.textContent = `
        ${idSel} { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; -webkit-font-smoothing: antialiased !important; -moz-osx-font-smoothing: grayscale !important; text-rendering: geometricPrecision !important; }
        ${idSel} * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; -webkit-font-smoothing: antialiased !important; }
        /* Texto un punto más grueso y oscuro para que se lea mejor en papel */
        ${idSel} { color: #0F172A !important; }
        /* Refuerzo de bordes para que las cajas se distingan en papel */
        ${idSel} [style*="border"] { border-width: 2px !important; }
        /* Bordes y fondos de los matches: contraste más fuerte */
        ${idSel} [style*="#E2E8F0"] { border-color: #64748B !important; }
        /* Verde ganador: saturado */
        ${idSel} [style*="DCFCE7"] { background-color: #BBF7D0 !important; }
        ${idSel} [style*="#16A34A"] { color: #15803D !important; }
        /* Naranja consolación: saturado */
        ${idSel} [style*="FEF3C7"] { background-color: #FDE68A !important; }
        ${idSel} [style*="#D97706"] { color: #B45309 !important; }
        /* Texto secundario más oscuro para legibilidad */
        ${idSel} [style*="#64748B"] { color: #1E293B !important; }
        ${idSel} [style*="#94A3B8"] { color: #334155 !important; }
        ${idSel} [style*="#475569"] { color: #1E293B !important; }
        /* Nombres de pareja en negrita más fuerte */
        ${idSel} span[style*="font-weight: 600"] { font-weight: 700 !important; }
        ${idSel} span[style*="font-weight: 700"] { font-weight: 800 !important; }
        /* Fuentes ~25% más grandes solo en el PDF para que se lean en papel.
           Se bumpean los tamaños relativos más usados en el render del cuadro.
           No afecta a la UI normal porque solo se inyecta durante la captura. */
        ${idSel} [style*="font-size: 0.62rem"] { font-size: 0.85rem !important; }
        ${idSel} [style*="font-size: 0.65rem"] { font-size: 0.88rem !important; }
        ${idSel} [style*="font-size: 0.68rem"] { font-size: 0.9rem !important; }
        ${idSel} [style*="font-size: 0.7rem"]  { font-size: 0.92rem !important; }
        ${idSel} [style*="font-size: 0.72rem"] { font-size: 0.95rem !important; }
        ${idSel} [style*="font-size: 0.75rem"] { font-size: 0.98rem !important; }
        ${idSel} [style*="font-size: 0.78rem"] { font-size: 1rem !important; }
        ${idSel} [style*="font-size: 0.8rem"]  { font-size: 1.02rem !important; }
        ${idSel} [style*="font-size: 0.82rem"] { font-size: 1.05rem !important; }
        ${idSel} [style*="font-size: 0.85rem"] { font-size: 1.08rem !important; }
        ${idSel} [style*="font-size: 0.9rem"]  { font-size: 1.12rem !important; }
        ${idSel} [style*="font-size: 0.95rem"] { font-size: 1.18rem !important; }
        ${idSel} [style*="font-size: 1rem"]    { font-size: 1.22rem !important; }
        ${idSel} [style*="font-size: 1.05rem"] { font-size: 1.28rem !important; }
        ${idSel} [style*="font-size: 1.1rem"]  { font-size: 1.35rem !important; }
        ${idSel} [style*="font-size: 1.25rem"] { font-size: 1.55rem !important; }
      `;
      document.head.appendChild(exportStyle);

      // Pre-cargamos el logo. Si el fetch falla simplemente no se añade
      // (no rompe la exportación).
      let logoDataUrl = null;
      try {
        const logoRes = await fetch('/logo.png');
        const blob = await logoRes.blob();
        logoDataUrl = await new Promise(resolve => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.readAsDataURL(blob);
        });
      } catch (e) {
        console.warn('No se pudo cargar el logo para el PDF:', e);
      }

      // Guardamos el style inline que puso React para restaurarlo al final.
      // removeAttribute('style') lo borraba y React no lo vuelve a escribir
      // (el prop no cambia entre renders), así que la caja del cuadro se
      // quedaba sin padding, fondo ni margen hasta desmontar el componente.
      const prevCssText = element.style.cssText;
      try {
        // Forzar expansión para captura completa si hay scroll horizontal.
        // Reservo padding-top extra para el logo y el título.
        element.style.width = 'max-content';
        // Más ancho que antes (1600 vs 1200) para que los nombres de pareja
        // tengan espacio cuando se aplique el bump de tamaño de fuente y no
        // se trunquen con ellipsis.
        element.style.minWidth = '1600px';
        element.style.padding = '5rem 3rem 3rem 3rem';
        element.style.backgroundColor = '#FFFFFF';

        // scale=4 para texto nítido en papel, PERO en móviles/tablets (poca RAM)
        // o pantallas estrechas bajamos a 2: un canvas enorme reventaba la
        // captura. Además limitamos el total a ~16 millones de píxeles, el techo
        // de canvas de varios navegadores móviles, para no obtener un PDF vacío.
        const MAX_CANVAS_PX = 16000000;
        const baseW = element.scrollWidth || 1600;
        const baseH = element.scrollHeight || 1000;
        const isTouchOrNarrow = (navigator.maxTouchPoints > 0) || (window.innerWidth < 1024);
        const maxScaleByPx = Math.sqrt(MAX_CANVAS_PX / (baseW * baseH));
        const pdfScale = Math.max(1, Math.min(isTouchOrNarrow ? 2 : 4, maxScaleByPx));
        const canvas = await html2canvas(element, {
          scale: pdfScale,
          useCORS: true,
          logging: false,
          backgroundColor: '#FFFFFF',
          imageTimeout: 0,
          letterRendering: true,
        });
        // JPEG calidad 0.9 en vez de PNG: pesa mucho menos y evita el bloqueo al
        // generar el dataURL de un PNG gigante en móvil.
        const imgData = canvas.toDataURL('image/jpeg', 0.9);

        const pdf = new jsPDF({
            orientation: canvas.width > canvas.height ? 'landscape' : 'portrait',
            unit: 'mm',
            format: 'a4',
            compress: true,
        });

        const pdfWidth = pdf.internal.pageSize.getWidth();
        const pdfHeight = pdf.internal.pageSize.getHeight();
        const imgRatio = canvas.width / canvas.height;

        // Márgenes para imprimir: el papel entra en la impresora por el lado
        // corto y en los extremos de ese recorrido muchas impresoras no
        // imprimen los últimos 12-15 mm (en apaisado son la izquierda y la
        // derecha de la hoja; en vertical, arriba y abajo). En los cantos
        // del papel solo se pierden 3-5 mm.
        const apaisado = pdfWidth > pdfHeight;
        const mLado = apaisado ? 16 : 8; // izquierda y derecha
        const mAlto = apaisado ? 8 : 16; // arriba y abajo
        let finalWidth = pdfWidth - mLado * 2;
        let finalHeight = finalWidth / imgRatio;

        if (finalHeight > pdfHeight - mAlto * 2) {
           finalHeight = pdfHeight - mAlto * 2;
           finalWidth = finalHeight * imgRatio;
        }

        const x = (pdfWidth - finalWidth) / 2;
        const y = (pdfHeight - finalHeight) / 2;

        pdf.addImage(imgData, 'JPEG', x, y, finalWidth, finalHeight, undefined, 'FAST');

        // Logo en la esquina SUPERIOR DERECHA. Lee la proporción real de
        // la imagen (no asumir cuadrado) para no aplastarla. El logo de
        // padelmedina es horizontal (~1.83:1), así que con 45mm de ancho
        // queda en ~24.5mm de alto — bien visible sin invadir el cuadro.
        if (logoDataUrl) {
          try {
            const props = pdf.getImageProperties(logoDataUrl);
            const aspect = props.width / props.height; // ej. 1.83 para padelmedina
            const logoWidth = 45; // mm
            const logoHeight = logoWidth / aspect;
            pdf.addImage(
              logoDataUrl,
              'PNG',
              pdfWidth - logoWidth - mLado,
              mAlto,
              logoWidth,
              logoHeight,
              undefined,
              'FAST'
            );
          } catch (e) {
            console.warn('No se pudo añadir el logo al PDF:', e);
          }
        }

        const safeTitle = title.replace(/[^a-zA-Z0-9]/g, '_');
        await descargarBlob(pdf.output('blob'), `Cuadro_${tConfig.name.replace(/\s+/g, '_')}_${safeTitle}.pdf`);
      } catch (err) {
        console.error("Error generating PDF:", err);
        toast("Hubo un error al generar el PDF.", 'error');
      } finally {
        element.style.cssText = prevCssText;
        const injected = document.getElementById('tm-pdf-export-styles');
        if (injected) injected.remove();
        setIsExporting(false);
        exportandoRef.current = false;
      }
    }, 100);
  };

  // Genera un PDF nativo (no captura de pantalla) del listado de partidos.
  // Texto seleccionable, búsqueda en visor de PDF, tipografía nítida en
  // papel y paginación automática. Acepta filtro por día.
  // Todos los partidos con hora (cuadro y consolación), agrupados por día y
  // ordenados por hora y pista. Lo usan el listado "Partidos por día" y su PDF.
  const recogerPartidosPorDia = (roundsObj, consObj) => {
    const items = [];
    const collect = (rObj, isCons) => {
      Object.entries(rObj || {}).forEach(([cat, catRs]) => {
        (catRs || []).forEach((round, rIdx) => {
          (round || []).forEach(m => {
            if (!m.time || m.time === 'A convenir') return;
            if (m.p1?.isBye && m.p2?.isBye) return; // skip bye-vs-bye
            const parts = m.time.split(' - Pista');
            const slot = parts[0]?.trim();
            const court = parseInt(parts[1], 10);
            if (!slot) return;
            const [day, hour] = slot.split(' ');
            items.push({
              day, hour, court,
              cat, isCons,
              round: rIdx,
              // Mismo nombre de ronda que en el cuadro (Cuartos, Semis…);
              // antes pantalla y PDF ponían R{n} con un desfase de 1.
              roundName: getRoundName(rIdx, catRs),
              isPrelim: !!m.p1?.isPrelim || !!m.isPrelim || !!round[0]?.isPrelim,
              p1: m.p1?.name || (m.p1?.isBye ? 'BYE' : (m.p1?.isPrelimPlaceholder ? 'Ganador previa' : 'TBD')),
              p2: m.p2?.name || (m.p2?.isBye ? 'BYE' : (m.p2?.isPrelimPlaceholder ? 'Ganador previa' : 'TBD')),
              winner: m.winner?.name || null,
              score: m.score || null,
              matchId: m.id,
            });
          });
        });
      });
    };
    collect(roundsObj, false);
    collect(consObj, true);
    // Agrupar por día
    const byDay = {};
    items.forEach(it => {
      if (!byDay[it.day]) byDay[it.day] = [];
      byDay[it.day].push(it);
    });
    // Orden de días: por fecha real (DD/MM)
    const dayKeys = Object.keys(byDay).sort((a, b) => {
      const [da, ma] = a.split('/').map(Number);
      const [db, mb] = b.split('/').map(Number);
      return (ma * 31 + da) - (mb * 31 + db);
    });
    // Dentro de cada día: orden por hora, luego por pista
    dayKeys.forEach(d => {
      byDay[d].sort((a, b) => {
        if (a.hour !== b.hour) return a.hour < b.hour ? -1 : 1;
        return (a.court || 0) - (b.court || 0);
      });
    });
    return { items, byDay, dayKeys };
  };

  const handleDownloadMatchesPDF = async (items, byDay, dayKeys, filterDay) => {
    // Antes del PDF, lo último de la base de datos: si otro dispositivo ha
    // cambiado alguna hora, el PDF sale con lo de la base de datos y no con lo
    // de esta pantalla (antes salían horas viejas). Esta pantalla se queda
    // avisando de que tiene que cargar lo último.
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho('descargado el PDF'); return; }
    if (alDia && alDia.data) {
      marcarConflicto(MENSAJE_CAMBIOS_FUERA);
      ({ items, byDay, dayKeys } = recogerPartidosPorDia(
        sinHorasProvisionales(alDia.data.config?.rounds || {}),
        sinHorasProvisionales(alDia.data.config?.consRounds || {}),
      ));
    }
    // Si el día filtrado ya no tiene partidos (se recalcularon horarios,
    // cambiaron las fechas…) se comporta como "Todos los días".
    const targetDays = (filterDay === 'all' || !dayKeys.includes(filterDay)) ? dayKeys : dayKeys.filter(d => d === filterDay);
    if (targetDays.length === 0) {
      toast('No hay partidos para ese día.', 'warning');
      return;
    }
    setMatchesListPdfLoading(true);
    try {
      // Pre-carga del logo (no rompe si falla)
      let logoDataUrl = null;
      try {
        const logoRes = await fetch('/logo.png');
        const blob = await logoRes.blob();
        logoDataUrl = await new Promise(resolve => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.readAsDataURL(blob);
        });
      } catch (e) { /* sin logo */ }

      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const marginX = 10;
      const marginTop = 22;
      // Abajo, 22 mm: muchas impresoras no imprimen los últimos 12-15 mm del
      // final de la hoja (la del club cortaba 14 mm en el cuadro).
      const marginBottom = 22;
      const usableW = pageW - 2 * marginX;

      // Anchos en mm: total 190 (cabe en A4 con margen 10)
      const cols = [
        { key: 'hour',  label: 'Hora',              width: 14 },
        { key: 'court', label: 'Pista',             width: 22 },
        { key: 'cat',   label: 'Categoría · Ronda', width: 38 },
        { key: 'p1',    label: 'Pareja 1',          width: 46 },
        { key: 'p2',    label: 'Pareja 2',          width: 46 },
        { key: 'score', label: 'Resultado',         width: 24 },
      ];
      let y = marginTop;

      const drawPageHeader = () => {
        if (logoDataUrl) {
          try {
            const props = pdf.getImageProperties(logoDataUrl);
            const aspect = props.width / props.height;
            const lw = 32;
            const lh = lw / aspect;
            pdf.addImage(logoDataUrl, 'PNG', pageW - lw - marginX, 6, lw, lh, undefined, 'FAST');
          } catch (e) { /* sin logo */ }
        }
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(15);
        pdf.setTextColor(15, 23, 42);
        // El nombre del torneo nunca debajo del logo ni hasta el borde: si es
        // largo, más pequeño (hasta 10 puntos) y, si ni así, cortado.
        const anchoTitulo = pageW - 2 * marginX - (logoDataUrl ? 32 + 4 : 0);
        for (let pt = 15; pt > 10 && pdf.getTextWidth(tConfig.name || 'Torneo') > anchoTitulo; pt -= 0.5) pdf.setFontSize(pt - 0.5);
        pdf.text(pdf.splitTextToSize(tConfig.name || 'Torneo', anchoTitulo)[0], marginX, 12);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(100, 116, 139);
        const subtitle = filterDay === 'all'
          ? `Partidos · ${dayKeys.length} día${dayKeys.length === 1 ? '' : 's'} · ${items.length} partido${items.length === 1 ? '' : 's'}`
          : `Partidos del ${filterDay} · ${byDay[filterDay]?.length || 0} partido${(byDay[filterDay]?.length || 0) === 1 ? '' : 's'}`;
        pdf.text(subtitle, marginX, 17);
      };

      const drawTableHeader = () => {
        pdf.setFillColor(15, 23, 42);
        pdf.rect(marginX, y, usableW, 7, 'F');
        pdf.setTextColor(255, 255, 255);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(9);
        let x = marginX;
        cols.forEach(c => {
          pdf.text(c.label, x + 1.5, y + 4.7);
          x += c.width;
        });
        y += 7;
      };

      // Banda del día; en la hoja siguiente, «(cont.)» con el total del día.
      const drawDayBanner = (day, cont = false) => {
        pdf.setFillColor(30, 41, 59);
        pdf.rect(marginX, y, usableW, 8, 'F');
        pdf.setTextColor(255, 255, 255);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(11);
        const count = byDay[day]?.length || 0;
        pdf.text(`${day}${cont ? ' (cont.)' : ''}  -  ${count} partido${count === 1 ? '' : 's'}`, marginX + 2.5, y + 5.5);
        y += 8;
      };

      // Hoja nueva si no cabe; si sigue un día, repite su banda y la cabecera
      // de la tabla (si empieza un día, las pone quien llama).
      const ensureSpace = (need, day) => {
        if (y + need > pageH - marginBottom) {
          pdf.addPage();
          y = marginTop;
          drawPageHeader();
          if (day) {
            drawDayBanner(day, true);
            drawTableHeader();
          }
        }
      };

      // Nombres de cada pareja en hasta 3 líneas (con 2 se perdía el último
      // apellido de los nombres largos) y alto de la fila.
      const lineasDe = (it) => {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(9);
        return {
          p1Lines: pdf.splitTextToSize(it.p1 || '', cols[3].width - 3).slice(0, 3),
          p2Lines: pdf.splitTextToSize(it.p2 || '', cols[4].width - 3).slice(0, 3),
        };
      };
      const altoFilaDe = ({ p1Lines, p2Lines }) => Math.max(p1Lines.length, p2Lines.length, 2) * 4.2 + 2.5;

      drawPageHeader();

      targetDays.forEach((day) => {
        const rows = byDay[day] || [];
        // La banda del día y la cabecera de la tabla, con su primera fila.
        ensureSpace(8 + 7 + (rows.length ? altoFilaDe(lineasDe(rows[0])) : 0), null);
        drawDayBanner(day);
        drawTableHeader();

        rows.forEach((it, idx) => {
          const roundName = it.isPrelim ? 'Previa' : (it.roundName || `R${it.round + 1}`);
          const courtName = getCourtName(it.court);
          const { p1Lines, p2Lines } = lineasDe(it);
          const rowH = altoFilaDe({ p1Lines, p2Lines });

          ensureSpace(rowH, day);

          // Fondo: alterna gris claro / blanco; verde claro si hay ganador
          if (it.winner) {
            pdf.setFillColor(240, 253, 244);
          } else if (idx % 2 === 0) {
            pdf.setFillColor(248, 250, 252);
          } else {
            pdf.setFillColor(255, 255, 255);
          }
          pdf.rect(marginX, y, usableW, rowH, 'F');

          let x = marginX;
          // Hora
          pdf.setTextColor(15, 23, 42);
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(10);
          pdf.text(it.hour || '', x + 1.5, y + 5);
          x += cols[0].width;
          // Pista
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(9);
          pdf.text(courtName || '', x + 1.5, y + 5);
          x += cols[1].width;
          // Categoría · Ronda (2 líneas)
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(9);
          pdf.text(it.cat || '', x + 1.5, y + 4);
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(8);
          if (it.isCons) pdf.setTextColor(217, 119, 6);
          else pdf.setTextColor(100, 116, 139);
          pdf.text(`${it.isCons ? 'Consolación · ' : ''}${roundName}`, x + 1.5, y + 8);
          pdf.setTextColor(15, 23, 42);
          x += cols[2].width;
          // Pareja 1
          const p1Win = it.winner && it.winner === it.p1;
          pdf.setFont('helvetica', p1Win ? 'bold' : 'normal');
          pdf.setFontSize(9);
          if (p1Win) pdf.setTextColor(21, 128, 61);
          p1Lines.forEach((ln, i) => pdf.text(ln, x + 1.5, y + 4 + i * 4.2));
          pdf.setTextColor(15, 23, 42);
          x += cols[3].width;
          // Pareja 2
          const p2Win = it.winner && it.winner === it.p2;
          pdf.setFont('helvetica', p2Win ? 'bold' : 'normal');
          pdf.setFontSize(9);
          if (p2Win) pdf.setTextColor(21, 128, 61);
          p2Lines.forEach((ln, i) => pdf.text(ln, x + 1.5, y + 4 + i * 4.2));
          pdf.setTextColor(15, 23, 42);
          x += cols[4].width;
          // Resultado
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(9);
          if (it.score) pdf.setTextColor(21, 128, 61);
          else pdf.setTextColor(180, 188, 200);
          pdf.text(it.score || '-', x + 1.5, y + 5);
          pdf.setTextColor(15, 23, 42);

          // Borde inferior de la fila
          pdf.setDrawColor(226, 232, 240);
          pdf.setLineWidth(0.1);
          pdf.line(marginX, y + rowH, marginX + usableW, y + rowH);

          y += rowH;
        });
        y += 5; // separación entre días
      });

      // Numeración de páginas
      const pageCount = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= pageCount; i++) {
        pdf.setPage(i);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8);
        pdf.setTextColor(148, 163, 184);
        pdf.text(`Página ${i} de ${pageCount}`, pageW - marginX, pageH - 17, { align: 'right' });
        pdf.text('Padel Medina', marginX, pageH - 17);
      }

      const safeName = (tConfig.name || 'Torneo').replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
      const safeDay = filterDay === 'all' ? 'todos' : filterDay.replace(/\//g, '-');
      await descargarBlob(pdf.output('blob'), `Partidos_${safeName}_${safeDay}.pdf`);
    } catch (err) {
      console.error('Error generando PDF de partidos:', err);
      toast('Error al generar el PDF.', 'error');
    } finally {
      setMatchesListPdfLoading(false);
    }
  };

  // getRoundName: si pasas un array de rondas, detectamos automáticamente
  // si hay ronda previa (round 0 con isPrelim) y la nombramos como
  // "Ronda Previa". Si pasas un número, comportamiento clásico por
  // compatibilidad.
  const getRoundName = (roundIndex, allRoundsOrLength) => {
    const isArr = Array.isArray(allRoundsOrLength);
    const totalRounds = isArr ? allRoundsOrLength.length : allRoundsOrLength;
    const hasPrelim = isArr && allRoundsOrLength[0]?.[0]?.isPrelim === true;
    if (hasPrelim && roundIndex === 0) return 'Ronda Previa';
    const roundsLeft = totalRounds - roundIndex;
    if (roundsLeft === 1) return 'Final';
    if (roundsLeft === 2) return 'Semifinales';
    if (roundsLeft === 3) return 'Cuartos de Final';
    if (roundsLeft === 4) return 'Octavos de Final';
    if (roundsLeft === 5) return 'Dieciseisavos';
    if (roundsLeft === 6) return 'Treintaidosavos';
    if (roundsLeft === 7) return 'Sesentaicuatroavos';
    return `Ronda ${roundIndex + 1}`;
  };

  const activeDays = getActiveDates(tConfig.startDate, tConfig.endDate);

  const getHoursForDay = (day) => {
    const isFirst = day === activeDays[0];
    const startH = isFirst && tConfig.firstDayStartHour ? tConfig.firstDayStartHour : tConfig.startHour;
    const sIdx = HOURS.indexOf(startH);
    const eIdx = HOURS.indexOf(tConfig.endHour);
    if (sIdx < 0 || eIdx < 0) return HOURS;
    return HOURS.slice(sIdx, eIdx + 1);
  };

  const allGridHours = (() => {
    let minIdx = HOURS.length;
    let maxIdx = 0;
    activeDays.forEach(day => {
      const hrs = getHoursForDay(day);
      if (hrs.length > 0) {
        minIdx = Math.min(minIdx, HOURS.indexOf(hrs[0]));
        maxIdx = Math.max(maxIdx, HOURS.indexOf(hrs[hrs.length - 1]));
      }
    });
    return minIdx >= HOURS.length ? HOURS : HOURS.slice(minIdx, maxIdx + 1);
  })();

  // Parejas vinculadas a p (comparten jugador en otra categoría).
  const vinculadasDe = (p) => {
    if (!p) return [];
    const id = String(p.id);
    const grupo = (tConfig.jugadoresCompartidos || []).find(g => (g.parejas || []).map(String).includes(id));
    if (!grupo) return [];
    const ids = new Set(grupo.parejas.map(String));
    return participants.filter(x => String(x.id) !== id && ids.has(String(x.id)));
  };
  // Posibles jugadores en dos categorías aún sin vincular: el mismo nombre de
  // jugador (sin tildes ni mayúsculas) en parejas de categorías distintas.
  const sugerenciasVinculo = () => {
    const out = [];
    const vistos = new Set();
    for (let i = 0; i < participants.length; i++) {
      for (let j = i + 1; j < participants.length; j++) {
        const a = participants[i], b = participants[j];
        if (catsOf(a).some(c => playsInCat(b, c))) continue; // misma categoría
        if (vinculadasDe(a).some(v => String(v.id) === String(b.id))) continue;
        const ja = jugadoresDe(a).map(normalizeForCompare);
        const comun = jugadoresDe(b).find(n => ja.includes(normalizeForCompare(n)));
        if (!comun) continue;
        const k = `${a.id}|${b.id}`;
        if (vistos.has(k)) continue;
        vistos.add(k);
        out.push({ a, b, jugador: comun });
      }
    }
    return out;
  };

  const openEditGrid = (participant) => {
    const blocked = new Set();
    (participant.prefRules || []).forEach(rule => rule.slots.forEach(slot => blocked.add(slot)));
    setGridBlockedSlots(blocked);
    setEditingParticipant(participant);
    const [j1 = '', ...resto] = jugadoresDe(participant);
    setNombresEdit({ j1, j2: resto.join(' y ') });
  };

  // Cambiar el nombre de los jugadores de una pareja (p. ej. un sustituto):
  // en la lista, en todos los partidos de los cuadros y en su inscripción
  // online si la tiene. Se hace desde el panel para que el autoguardado no lo
  // pise. Lo pidió el club el 12/11/2026.
  const guardarNombresPareja = async () => {
    const ep = editingParticipant;
    if (!ep) return;
    const j1 = toTitleCase(nombresEdit.j1 || '').trim();
    const j2 = toTitleCase(nombresEdit.j2 || '').trim();
    if (!j1 || !j2) { toast('Pon el nombre de los dos jugadores.', 'error'); return; }
    const nuevo = `${j1} y ${j2}`;
    if (nuevo === ep.name) return;
    const id = String(ep.id);
    // Inscripción online (si la hay): primero, por si choca con otra igual.
    const esOnline = regsList.some(r => String(r.id) === id) || /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(id);
    if (esOnline) {
      const { error } = await supabase.from('tournament_registrations')
        .update({ player1_name: j1, player2_name: j2 }).eq('id', ep.id);
      if (error) {
        toast(error.code === '23505' ? `Ya hay otra inscripción de "${nuevo}" en esa categoría.` : 'No se pudo cambiar el nombre en la inscripción: ' + error.message, 'error');
        return;
      }
      setRegsList(prev => prev.map(r => String(r.id) === id ? { ...r, player1_name: j1, player2_name: j2 } : r));
    }
    const renombrar = (p) => (p && String(p.id) === id ? { ...p, name: nuevo } : p);
    const enCuadros = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([c, rs]) => [c, (rs || []).map(r => (r || []).map(m => (
      m ? { ...m, p1: renombrar(m.p1), p2: renombrar(m.p2), winner: renombrar(m.winner) } : m
    )))]));
    setParticipants(prev => prev.map(renombrar));
    setRounds(prev => enCuadros(prev));
    setConsRounds(prev => enCuadros(prev));
    setEditingParticipant(prev => (prev ? { ...prev, name: nuevo } : prev));
    toast(`✓ Pareja renombrada: ${nuevo}`, 'success');
  };

  const hoursToRanges = (hours) => {
    const ranges = [];
    let i = 0;
    while (i < hours.length) {
      let j = i;
      while (j + 1 < hours.length && aMinutos(hours[j + 1]) === aMinutos(hours[j]) + 60) j++;
      // La hora de las 23:00 acaba a las 24:00 (antes salía «…-23:00»).
      const endH = etiquetaHora(Math.floor(aMinutos(hours[j]) / 60) + 1);
      ranges.push(`${hours[i]}-${endH}`);
      i = j + 1;
    }
    return ranges;
  };

  const saveEditGrid = async () => {
    const byDay = {};
    activeDays.forEach(day => {
      const blocked = getHoursForDay(day).filter(h => gridBlockedSlots.has(`${day} ${h}`));
      if (blocked.length > 0) byDay[day] = blocked;
    });
    const prefRules = Object.entries(byDay).map(([day, hours]) => {
      const ranges = hoursToRanges(hours);
      return {
        id: `${day}-${Date.now()}`,
        day,
        label: `${day}: ${ranges.join(', ')}`,
        slots: hours.map(h => `${day} ${h}`),
      };
    });
    const editedId = editingParticipant.id;
    setParticipants(prev => prev.map(p =>
      p.id === editedId ? { ...p, prefRules, prefNames: prefRules.map(r => r.label) } : p
    ));
    setEditingParticipant(null);
    setGridBlockedSlots(new Set());
    // Si la pareja viene de una inscripción online (id = UUID de la fila),
    // guardamos también en la inscripción para que no queden dos
    // disponibilidades distintas (las manuales llevan id numérico).
    const isOnlineReg = !!publishedId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(editedId));
    if (isOnlineReg) {
      const { error } = await supabase
        .from('tournament_registrations')
        .update({ unavailable_times: prefRules })
        .eq('id', editedId)
        .eq('tournament_id', publishedId);
      if (error) toast('Horarios guardados en el cuadro, pero no en la inscripción: ' + error.message, 'error');
      else setRegsList(prev => prev.map(r => r.id === editedId ? { ...r, unavailable_times: prefRules } : r));
    }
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

  // Un toque en la cabecera del día (o en la hora) marca o desmarca toda la
  // columna (o fila). Es la forma rápida en el móvil, donde no se arrastra.
  const toggleDiaEntero = (day) => {
    const horas = getHoursForDay(day);
    if (horas.length === 0) return;
    setGridBlockedSlots(prev => {
      const next = new Set(prev);
      const faltan = horas.filter(h => !next.has(`${day} ${h}`));
      if (faltan.length > 0) faltan.forEach(h => next.add(`${day} ${h}`));
      else horas.forEach(h => next.delete(`${day} ${h}`));
      return next;
    });
  };
  const toggleHoraEntera = (hour) => {
    const dias = activeDays.filter(d => getHoursForDay(d).includes(hour));
    if (dias.length === 0) return;
    setGridBlockedSlots(prev => {
      const next = new Set(prev);
      const faltan = dias.filter(d => !next.has(`${d} ${hour}`));
      if (faltan.length > 0) faltan.forEach(d => next.add(`${d} ${hour}`));
      else dias.forEach(d => next.delete(`${d} ${hour}`));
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

  // ── Página inline de Cabezas de Serie ────────────────────────────────
  // Selector por categoría: el admin asigna las parejas que ocuparán los
  // byes de R1. Las plazas de seed = nº de byes de la categoría.
  if (showSeedsPanel) {
    // Categorías: las del torneo o, si no hay, las de las parejas
    const cfgCats = (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean);
    const partCats = Array.from(new Set(participants.map(p => p.category).filter(Boolean)));
    const allCats = cfgCats.length > 0 ? cfgCats : partCats;

    const setSeed = (participantId, cat, seedValue) => {
      // seedValue: número o null (sin seed). Solo toca la categoría `cat`:
      // una pareja con doble inscripción tiene seed independiente en cada una.
      setParticipants(prev => prev.map(p => (p.id === participantId ? withSeed(p, cat, seedValue) : p)));
    };

    const saveSeeds = async () => {
      // Persiste el estado completo del torneo (incluyendo participants con
      // sus seeds asignados) a Supabase. Si el torneo aún no está publicado
      // confiamos solo en el localStorage (que ya se guarda automáticamente
      // vía useEffect).
      if (!publishedId) {
        toast('Cabezas de serie guardados en este dispositivo.', 'success');
        return;
      }
      try {
        const config = { ...tConfig, rounds, consRounds, participants, phase };
        const { error } = await escribirConfig(config);
        if (error) throw error;
        toast('🏆 Cabezas de serie guardados.', 'success');
      } catch (e) {
        console.error('saveSeeds error', e);
        toast('Error al guardar cabezas de serie: ' + (e.message || e), 'error');
      }
    };

    return (
      <div style={{ maxWidth: '900px', margin: '0 auto', padding: '1rem' }}>
        {bannerConflicto}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button onClick={() => setShowSeedsPanel(false)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.95rem', padding: 0 }}>
            ← Volver al torneo
          </button>
          <button onClick={saveSeeds} style={{ padding: '0.55rem 1.1rem', borderRadius: '0.55rem', border: 'none', backgroundColor: '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer', boxShadow: '0 4px 12px rgba(22,163,74,0.18)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            💾 Guardar cabezas de serie
          </button>
        </div>

        <div style={{ background: 'white', borderRadius: '1.25rem', boxShadow: '0 8px 30px rgba(0,0,0,0.06)', overflow: 'hidden', border: '1px solid #E2E8F0', marginBottom: '1rem' }}>
          <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0' }}>
            <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.02em' }}>🏆 Cabezas de Serie · {tConfig.name}</h2>
            <p style={{ margin: '0.4rem 0 0', fontSize: '0.85rem', color: '#64748B', lineHeight: 1.5 }}>
              Asigna las parejas que entran como <strong>cabezas de serie</strong>. Se colocan así: <strong>#1 arriba</strong> y <strong>#2 abajo</strong> (solo se cruzarían en la final); el <strong>#3 en el lado del #1</strong> y el <strong>#4 en el otro lado del cuadro</strong>, con el #2. Si hay <strong>ronda previa</strong> (cuando el nº de parejas no es potencia de 2), los seeds enfrentan a los ganadores de la previa en R1.
            </p>
          </div>
        </div>

        {allCats.length === 0 && (
          <div style={{ background: 'white', borderRadius: '1rem', padding: '2rem', textAlign: 'center', color: '#94A3B8', border: '1px solid #E2E8F0' }}>
            Configura las categorías del torneo (o añade parejas) antes de asignar cabezas de serie.
          </div>
        )}

        {allCats.map(cat => {
          // Parejas de esa categoría (solo cuentan si están en participants)
          // Acepta tanto el separador nuevo " y " como el antiguo " + " para no
          // romper inscripciones legacy guardadas antes del cambio de formato.
          // Mismo criterio que generateBracket: con una sola categoría entran
          // todas las parejas; si no, coincidencia sin distinguir mayúsculas.
          const catParts = allCats.length === 1 ? participants : participants.filter(p => playsInCat(p, cat));
          const n = catParts.length;
          if (n < 2) {
            return (
              <div key={cat} style={{ background: 'white', borderRadius: '1rem', padding: '1.25rem 1.5rem', marginBottom: '0.75rem', border: '1px solid #E2E8F0' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#0F172A' }}>{cat}</h3>
                <p style={{ margin: '0.3rem 0 0', color: '#94A3B8', fontSize: '0.85rem' }}>
                  Solo {n} pareja{n === 1 ? '' : 's'} en esta categoría — añade más para que tenga sentido asignar cabezas.
                </p>
              </div>
            );
          }
          // floorPow = mayor potencia de 2 ≤ n. Si n > floorPow → previa.
          let floorPow = 1; while (floorPow * 2 <= n) floorPow *= 2;
          const prelimMatchCount = n - floorPow;
          const directCount = floorPow - prelimMatchCount;
          // Cabezas de serie permitidos: hasta 4 (estándar de torneos pequeños)
          // o tantos como ganadores de previa haya, lo que sea mayor — pero
          // nunca más que plazas directas: con previa los seeds no la juegan y
          // si sobran no queda sitio para los ganadores de la previa (n=7
          // ofrecía 3 seeds con 1 sola plaza directa y el cuadro salía roto).
          let seedSlots = Math.min(n - 1, Math.max(prelimMatchCount, Math.min(4, Math.floor(floorPow / 2))));
          if (prelimMatchCount > 0) seedSlots = Math.min(seedSlots, directCount);

          // Mapa actual seed → participantId, para saber qué hay y bloquear duplicados
          const seedMap = {};
          catParts.forEach(p => {
            const s = getSeed(p, cat);
            if (Number.isFinite(s) && s > 0 && s <= seedSlots && !seedMap[s]) seedMap[s] = p.id;
          });
          // Seeds que no se ven en los selectores (fuera de rango o número
          // repetido): se avisan en vez de esconderlos.
          const straySeeds = catParts.filter(p => {
            const s = getSeed(p, cat);
            return Number.isFinite(s) && (s <= 0 || s > seedSlots || seedMap[s] !== p.id);
          });

          return (
            <div key={cat} style={{ background: 'white', borderRadius: '1rem', padding: '1.25rem 1.5rem', marginBottom: '0.75rem', border: '1px solid #E2E8F0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>{cat}</h3>
                <span style={{ fontSize: '0.78rem', color: '#475569', fontWeight: 600 }}>
                  {n} parejas · cuadro principal de {floorPow}
                  {prelimMatchCount > 0
                    ? <> · <strong style={{ color: '#D97706' }}>{prelimMatchCount} partido{prelimMatchCount === 1 ? '' : 's'} de previa</strong></>
                    : <> · <strong style={{ color: '#16A34A' }}>sin previa</strong></>}
                </span>
              </div>

              {straySeeds.length > 0 && (
                <div style={{ marginBottom: '0.6rem', padding: '0.5rem 0.8rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '0.5rem', fontSize: '0.8rem', color: '#991B1B', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  {straySeeds.map(p => (
                    <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ flex: 1 }}>⚠️ {p.name} tiene el seed #{getSeed(p, cat)} (fuera de rango o repetido; máx. {seedSlots}). Al generar entrará sin cabeza de serie.</span>
                      <button onClick={() => setSeed(p.id, cat, null)} style={{ background: 'white', border: '1px solid #FECACA', color: '#991B1B', borderRadius: '0.4rem', cursor: 'pointer', padding: '0.25rem 0.5rem', fontSize: '0.75rem', fontWeight: 700, flexShrink: 0 }}>Quitar</button>
                    </div>
                  ))}
                </div>
              )}
              {seedSlots === 0 ? (
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#64748B', backgroundColor: '#F8FAFC', padding: '0.7rem 0.9rem', borderRadius: '0.5rem' }}>
                  Pocas parejas para asignar cabezas de serie. Añade más y vuelve.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {Array.from({ length: seedSlots }, (_, i) => i + 1).map(seedNum => {
                    const currentId = seedMap[seedNum] || '';
                    return (
                      <div key={seedNum} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', backgroundColor: '#F8FAFC', padding: '0.6rem 0.8rem', borderRadius: '0.5rem' }}>
                        <span style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: seedNum === 1 ? '#FBBF24' : seedNum === 2 ? '#94A3B8' : '#CBD5E1', color: 'white', fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.9rem', flexShrink: 0 }}>
                          {seedNum}
                        </span>
                        <span style={{ fontWeight: 700, color: '#0F172A', fontSize: '0.85rem', flexShrink: 0 }}>Cabeza de serie</span>
                        <select
                          value={currentId}
                          onChange={e => {
                            const newId = e.target.value;
                            // Si la pareja seleccionada ya tenía OTRO seed, lo limpia.
                            // Si el slot tenía OTRA pareja, le quita el seed a esa pareja.
                            // Solo se toca el seed de ESTA categoría: el que
                            // tenga la pareja en su otra categoría se respeta.
                            setParticipants(prev => prev.map(p => {
                              if (newId && p.id === newId) return withSeed(p, cat, seedNum);
                              // Quitar el seed a la pareja anterior de este slot (si la había)
                              if (currentId && p.id === currentId) return withSeed(p, cat, null);
                              return p;
                            }));
                          }}
                          style={{ flex: '1 1 180px', minWidth: 0, maxWidth: '100%', padding: '0.55rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', fontSize: '0.88rem', fontWeight: 600, color: '#0F172A', cursor: 'pointer' }}
                        >
                          <option value="">— Sin asignar —</option>
                          {catParts.map(p => {
                            const s = getSeed(p, cat);
                            const taken = Number.isFinite(s) && s !== seedNum;
                            return (
                              <option key={p.id} value={p.id} disabled={taken}>
                                {p.name}{taken ? ` (ya es #${s})` : ''}
                              </option>
                            );
                          })}
                        </select>
                        {currentId && (
                          <button onClick={() => setSeed(currentId, cat, null)} title="Quitar de cabezas de serie" style={{ background: 'none', border: '1px solid #CBD5E1', color: '#94A3B8', borderRadius: '0.4rem', cursor: 'pointer', padding: '0.3rem 0.55rem', fontSize: '0.75rem', fontWeight: 700, flexShrink: 0 }}>✕</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        <div style={{ background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '0.75rem', padding: '0.85rem 1rem', marginTop: '0.5rem' }}>
          <p style={{ margin: 0, fontSize: '0.82rem', color: '#92400E', lineHeight: 1.5 }}>
            💡 Al pulsar <strong>Generar Cuadro</strong>, los cabezas de serie ocupan sus posiciones estándar y, si hay <strong>ronda previa</strong>, enfrentan a los ganadores de la previa en R1 (sin byes salvajes).
          </p>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
          <button onClick={saveSeeds} style={{ padding: '0.7rem 1.5rem', borderRadius: '0.55rem', border: 'none', backgroundColor: '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.95rem', cursor: 'pointer', boxShadow: '0 4px 12px rgba(22,163,74,0.18)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            💾 Guardar cabezas de serie
          </button>
        </div>
      </div>
    );
  }

  // ── Página «🔀 Formar parejas» (mixing, 7/12/2026) ──────────────────────
  // Los jugadores que se apuntaron solos, por categoría: los que aún no tienen
  // pareja (se les forma a mano o con la propuesta por horarios) y las parejas
  // ya formadas (con «Deshacer»). Tarjetas en una columna, para el móvil.
  if (showMixing) {
    const catsTorneo = (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean);
    const cats = [...catsTorneo, ...[...new Set(sueltos.map(s => s.category).filter(Boolean))].filter(c => !catsTorneo.includes(c))];
    // La elegida o, si no, la primera con alguien sin pareja.
    const cat = cats.includes(mixCat) ? mixCat : (cats.find(c => sueltos.some(s => s.category === c && !s.pareja_id)) || cats[0] || '');
    const deLaCat = sueltos.filter(s => s.category === cat);
    const libres = deLaCat.filter(s => !s.pareja_id);
    const idsParejas = [...new Set(deLaCat.filter(s => s.pareja_id).map(s => s.pareja_id))];
    const parrilla = crearParrilla(tConfig);
    const dur = parseInt(tConfig.matchDurationByCategory?.[cat], 10) || 60;
    const maxNoPuede = maxHorasNoPuede(tConfig);
    const fee = tConfig.registrationFeeEnabled ? parseFloat(tConfig.registrationFeeAmount || 0) : 0;
    const conPrefs = (s) => ({ ...s, prefRules: s.unavailable_times || [] });
    // Horas de la parrilla en las que les cabe un partido entero a los dos.
    const comunes = (a, b) => matrizComunes([conPrefs(a), conPrefs(b)], parrilla, dur)[0][1];
    const horasNo = (s) => contarHorasNoPuede(s.unavailable_times);
    const juntosPasan = (a, b) => maxNoPuede != null
      && contarHorasNoPuede(unirNoDisponibles(a.unavailable_times, b.unavailable_times, hoursToRanges, activeDays)) > maxNoPuede;
    const elegido = libres.find(s => s.id === mixElegido) || null;
    const comunesCon = {};
    if (elegido) {
      const otros = libres.filter(s => s.id !== elegido.id);
      const M = matrizComunes([elegido, ...otros].map(conPrefs), parrilla, dur);
      otros.forEach((s, i) => { comunesCon[s.id] = M[0][i + 1]; });
    }
    const listaLibres = elegido
      ? [elegido, ...libres.filter(s => s.id !== elegido.id).sort((x, y) => comunesCon[y.id] - comunesCon[x.id])]
      : libres;
    const propuesta = mixPropuesta && mixPropuesta.cat === cat ? mixPropuesta : null;
    const totalSinPareja = sueltos.filter(s => !s.pareja_id).length;

    const chip = (bg, color, texto) => (
      <span style={{ display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: '999px', background: bg, color, fontSize: '0.7rem', fontWeight: 800 }}>{texto}</span>
    );
    const chipComunes = (c) => (c === 0
      ? chip('#FEE2E2', '#B91C1C', '⚠️ Ninguna hora en común')
      : chip(c < 6 ? '#FEF3C7' : '#DCFCE7', c < 6 ? '#92400E' : '#15803D', `${c} h en común`));
    const chipPago = (s) => {
      if (!(fee > 0)) return null;
      return s.payment_status === 'paid'
        ? chip('#DCFCE7', '#15803D', `✓ Pagado${s.amount_paid != null ? ` · ${Number(s.amount_paid).toFixed(2)}€` : ''}`)
        : chip('#FEF3C7', '#92400E', '⏳ Pago pendiente');
    };
    const btn = (bg, color, borde) => ({ padding: '0.4rem 0.75rem', borderRadius: '0.5rem', border: borde ? `1.5px solid ${borde}` : 'none', background: bg, color, fontWeight: 700, fontSize: '0.78rem', cursor: mixTrabajando ? 'wait' : 'pointer' });
    const btnPago = (s) => (s.payment_status === 'paid' ? btn('#FEF2F2', '#DC2626') : btn('white', '#15803D', '#BBF7D0'));
    const reglas = (s) => {
      const r = s.unavailable_times || [];
      if (r.length === 0) return <span style={{ fontSize: '0.74rem', color: '#16A34A', fontWeight: 700 }}>✓ Puede a cualquier hora</span>;
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem', alignItems: 'center' }}>
          <span style={{ fontSize: '0.72rem', color: '#92400E', fontWeight: 700 }}>No puede {horasNo(s)} h:</span>
          {/* Clave = posición: el "id" de la regla viene del jugador. */}
          {r.slice(0, 3).map((b, i) => (
            <span key={i} style={{ fontSize: '0.68rem', color: '#B45309', background: '#FFFBEB', border: '1px solid #FDE68A', padding: '0.05rem 0.35rem', borderRadius: '0.3rem' }}>{textoRegla(b)}</span>
          ))}
          {r.length > 3 && <span style={{ fontSize: '0.68rem', color: '#94A3B8' }}>+{r.length - 3} más</span>}
        </div>
      );
    };
    const tarjeta = { border: '1.5px solid #E2E8F0', borderRadius: '0.9rem', padding: '0.75rem 0.9rem', background: 'white', display: 'flex', flexDirection: 'column', gap: '0.45rem' };

    return (
      <div style={{ maxWidth: '900px', margin: '0 auto', padding: '1rem' }}>
        {bannerConflicto}
        <button onClick={() => { setShowMixing(false); setMixElegido(null); setMixPropuesta(null); }} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.95rem', padding: 0, marginBottom: '1rem' }}>
          ← Volver al torneo
        </button>
        <div style={{ background: 'white', borderRadius: '1.25rem', boxShadow: '0 8px 30px rgba(0,0,0,0.06)', border: '1px solid #E2E8F0', overflow: 'hidden' }}>
          <div style={{ padding: '1.1rem 1.25rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.02em' }}>🔀 Formar parejas · {tConfig.name}</h2>
              <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                {sueltos.length} jugador{sueltos.length === 1 ? '' : 'es'} apuntado{sueltos.length === 1 ? '' : 's'} solo{sueltos.length === 1 ? '' : 's'} · {totalSinPareja} sin pareja
                {fee > 0 && ` · 💳 ${fee}€ por jugador (en el club)`}
              </p>
              {!esIndividual && (
                <p style={{ margin: '0.4rem 0 0', fontSize: '0.78rem', color: '#92400E', fontWeight: 600 }}>
                  Este torneo ahora es «Por parejas»: ya no se apunta nadie solo, pero aquí siguen los que lo hicieron.
                </p>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              {cats.length > 1 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: '#475569', fontWeight: 700 }}>
                  Categoría:
                  <select data-mix-cat value={cat} onChange={e => { setMixCat(e.target.value); setMixElegido(null); }} style={{ padding: '0.45rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#0F172A', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', maxWidth: '100%' }}>
                    {cats.map(c => {
                      const n = sueltos.filter(s => s.category === c && !s.pareja_id).length;
                      return <option key={c} value={c}>{c}{n > 0 ? ` (${n} sin pareja)` : ''}</option>;
                    })}
                  </select>
                </label>
              )}
              <button onClick={() => { setMixPropuesta(null); setMixElegido(null); cargarSueltos(); loadRegistrations(); }} disabled={loadingSueltos || mixTrabajando} style={btn('white', '#475569', '#CBD5E1')}>
                {loadingSueltos ? 'Cargando…' : '🔄 Refrescar'}
              </button>
            </div>
          </div>

          <div style={{ padding: '1rem 1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* Propuesta por horarios (aún sin crear) */}
            {propuesta ? (
              <section data-mix-propuesta style={{ border: '2px solid #0891B2', borderRadius: '1rem', padding: '0.9rem', background: '#ECFEFF', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 900, color: '#155E75' }}>✨ Propuesta por horarios · {cat}</h3>
                <p style={{ margin: 0, fontSize: '0.78rem', color: '#155E75', lineHeight: 1.5 }}>
                  Junta a los jugadores para que cada pareja tenga las máximas horas en común. Arriba, las que menos tienen. Aún no se ha creado nada.
                </p>
                {propuesta.parejas.map(p => (
                  <div key={`${p.a.id}-${p.b.id}`} style={{ ...tarjeta, borderColor: p.comunes === 0 ? '#FCA5A5' : '#A5F3FC' }}>
                    <div style={{ fontWeight: 800, color: '#0F172A' }}>{p.a.player1_name} y {p.b.player1_name}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                      {chipComunes(p.comunes)}
                      {juntosPasan(p.a, p.b) && chip('#FEE2E2', '#B91C1C', `⛔ Juntos pasan del máximo (${maxNoPuede} h)`)}
                    </div>
                  </div>
                ))}
                {propuesta.sobra && (
                  <p style={{ margin: 0, fontSize: '0.8rem', color: '#92400E', fontWeight: 600 }}>
                    Son impares: se queda sin pareja <strong>{propuesta.sobra.player1_name}</strong> (el último en apuntarse).
                  </p>
                )}
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button data-mix-crear onClick={crearPropuesta} disabled={mixTrabajando} style={btn('#0891B2', 'white')}>
                    {mixTrabajando ? 'Formando…' : (propuesta.parejas.length === 1 ? '✅ Crear esta pareja' : `✅ Crear estas ${propuesta.parejas.length} parejas`)}
                  </button>
                  <button onClick={() => setMixPropuesta(null)} disabled={mixTrabajando} style={btn('white', '#475569', '#CBD5E1')}>
                    Descartar
                  </button>
                </div>
              </section>
            ) : libres.length >= 2 && (
              <button data-mix-proponer onClick={() => proponerParejas(cat)} disabled={mixTrabajando} style={{ ...btn('#0891B2', 'white'), alignSelf: 'flex-start', padding: '0.6rem 1rem', fontSize: '0.85rem' }}>
                ✨ Proponer parejas por horarios ({libres.length} sin pareja)
              </button>
            )}

            {/* Sin pareja */}
            <section>
              <h3 style={{ margin: '0 0 0.6rem', fontSize: '1rem', fontWeight: 900, color: '#0F172A' }}>
                Sin pareja · {cat || '—'} ({libres.length})
              </h3>
              {elegido && (
                <p style={{ margin: '0 0 0.6rem', fontSize: '0.8rem', color: '#1E40AF', background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '0.6rem', padding: '0.5rem 0.75rem' }}>
                  Elige con quién va <strong>{elegido.player1_name}</strong>: primero salen los que más horas tienen en común.
                </p>
              )}
              {libres.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#94A3B8' }}>
                  {loadingSueltos ? 'Cargando…' : 'No hay nadie sin pareja en esta categoría.'}
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {listaLibres.map(s => {
                    const esElegido = !!elegido && s.id === elegido.id;
                    const c = elegido && !esElegido ? comunesCon[s.id] : null;
                    return (
                      <div key={s.id} data-suelto={s.player1_name} style={{ ...tarjeta, borderColor: esElegido ? '#2563EB' : '#E2E8F0', background: esElegido ? '#EFF6FF' : 'white' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'baseline' }}>
                          <span style={{ fontWeight: 800, color: '#0F172A' }}>{s.player1_name}</span>
                          <span style={{ fontSize: '0.74rem', color: '#64748B', wordBreak: 'break-word' }}>{[s.player1_phone, s.player1_email].filter(Boolean).join(' · ')}</span>
                        </div>
                        {reglas(s)}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                          {maxNoPuede != null && horasNo(s) > maxNoPuede && chip('#FEE2E2', '#B91C1C', `⛔ Pasa del máximo (${maxNoPuede} h)`)}
                          {c != null && chipComunes(c)}
                          {c != null && juntosPasan(elegido, s) && chip('#FEE2E2', '#B91C1C', `⛔ Juntos pasan del máximo (${maxNoPuede} h)`)}
                          {s.player1_shirt_size && chip('#DBEAFE', '#1E40AF', `🎽 ${s.player1_shirt_size}`)}
                          {chipPago(s)}
                        </div>
                        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                          {!elegido && (
                            <button onClick={() => { setMixElegido(s.id); setMixPropuesta(null); }} disabled={mixTrabajando} style={btn('#2563EB', 'white')}>Buscarle pareja</button>
                          )}
                          {esElegido && (
                            <button onClick={() => setMixElegido(null)} style={btn('white', '#475569', '#CBD5E1')}>Cancelar</button>
                          )}
                          {elegido && !esElegido && (
                            <button data-mix-formar onClick={() => formarParejaElegida(elegido, s)} disabled={mixTrabajando} style={btn('#16A34A', 'white')}>
                              🔀 Formar pareja con {elegido.player1_name}
                            </button>
                          )}
                          {fee > 0 && (
                            <button onClick={() => cambiarPagoSuelto(s)} disabled={mixTrabajando} style={btnPago(s)}>
                              {s.payment_status === 'paid' ? 'Marcar pendiente' : 'Marcar pagado'}
                            </button>
                          )}
                          {!elegido && (
                            <button onClick={() => borrarSuelto(s)} disabled={mixTrabajando} title="Borrar la inscripción de este jugador" aria-label={`Borrar a ${s.player1_name}`} style={btn('white', '#B91C1C', '#FCA5A5')}>🗑️</button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Parejas formadas */}
            <section>
              <h3 style={{ margin: '0 0 0.6rem', fontSize: '1rem', fontWeight: 900, color: '#0F172A' }}>
                Parejas formadas · {cat || '—'} ({idsParejas.length})
              </h3>
              {idsParejas.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#94A3B8' }}>Aún no hay parejas formadas en esta categoría.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {idsParejas.map(pid => {
                    const miembros = deLaCat.filter(s => s.pareja_id === pid);
                    const [a, b] = miembros;
                    const c = a && b ? comunes(a, b) : null;
                    return (
                      <div key={pid} data-pareja-formada={miembros.map(s => s.player1_name).join(' y ')} style={tarjeta}>
                        <div style={{ fontWeight: 800, color: '#0F172A' }}>{miembros.map(s => s.player1_name).join(' y ')}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                          {c != null && chipComunes(c)}
                          {a && b && juntosPasan(a, b) && chip('#FEE2E2', '#B91C1C', `⛔ Juntos pasan del máximo (${maxNoPuede} h)`)}
                          {miembros.length !== 2 && chip('#FEF3C7', '#92400E', 'Le falta un jugador: deshazla y vuelve a formarla')}
                        </div>
                        {fee > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                            {miembros.map(s => (
                              <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '0.78rem', color: '#334155', fontWeight: 700 }}>{s.player1_name}:</span>
                                {chipPago(s)}
                                <button onClick={() => cambiarPagoSuelto(s)} disabled={mixTrabajando} style={{ ...btnPago(s), padding: '0.2rem 0.55rem', fontSize: '0.7rem' }}>
                                  {s.payment_status === 'paid' ? 'Marcar pendiente' : 'Marcar pagado'}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div>
                          <button data-mix-deshacer onClick={() => deshacerPareja(pid)} disabled={mixTrabajando} style={btn('white', '#B91C1C', '#FCA5A5')}>↩️ Deshacer</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    );
  }

  // ── Página «🎾 Americano» (7/12/2026) ──────────────────────────────────
  if (showAmericano) {
    return (
      <AmericanoPanel
        tConfig={tConfig}
        setTConfig={setTConfig}
        sueltos={sueltos}
        setSueltos={setSueltos}
        cargarSueltos={cargarAmericano}
        loadingSueltos={loadingSueltos}
        tournamentId={publishedId}
        dbStatus={dbStatus}
        bloqueado={!!conflictoRemoto}
        alDia={mixingAlDia}
        comprobarAlDia={comprobarAlDia}
        marcarConflictoFuera={() => marcarConflicto(MENSAJE_CAMBIOS_FUERA)}
        avisarNoHecho={avisarNoHecho}
        exportandoRef={exportandoRef}
        cambiarPagoSuelto={cambiarPagoSuelto}
        borrarSuelto={borrarSuelto}
        getCourtName={getCourtName}
        pistaUuid={(n) => courtIdByNumRef.current?.[n]}
        parejasInscritas={regsList}
        publicar={publicarAmericano}
        bannerConflicto={bannerConflicto}
        onVolver={() => setShowAmericano(false)}
      />
    );
  }

  // ── Página inline de Inscripciones ──────────────────────────────────────
  // Va ANTES de los if(phase===...) para que tenga prioridad sobre cualquier
  // fase. Cuando el admin pulsa "📋 Inscripciones" entramos en una vista
  // propia, con botón Volver. Se pinta como un return aparte (no es overlay).
  if (showRegistrations) {
    const thCell = { textAlign: 'left', padding: '0.55rem 0.75rem', fontSize: '0.7rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' };
    const tdCell = { padding: '0.6rem 0.75rem', verticalAlign: 'top', color: '#0F172A' };
    const SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

    // Descompone "Masculino D y Masculino C" (o legacy "... + ...") en
    // ['Masculino D', 'Masculino C']. Si la categoría es simple devuelve [c].
    const splitCats = (raw) => {
      if (!raw) return [];
      return raw.split(/\s+y\s+|\s+\+\s+/).map(s => s.trim()).filter(Boolean);
    };
    // Lista de categorías para el desplegable (de la config del torneo).
    const tournamentCategories = (tConfig.categories || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    // Filtro: una pareja aparece si juega en la categoría seleccionada
    // (soporta dobles categorías). 'Todas' no filtra nada.
    const matchesFilter = (cat) =>
      regsCatFilter === 'Todas' || sameCat(cat, regsCatFilter) || splitCats(cat).some(c =>
        c.toLowerCase() === regsCatFilter.toLowerCase()
      );

    const filteredRegs = regsList.filter(r => matchesFilter(r.category));
    // Parejas formadas por el club con jugadores sueltos (mixing): el pago es
    // de cada jugador y se lleva en «🔀 Formar parejas»; en vez de validar,
    // rechazar o borrar, se deshacen.
    const formadas = new Set(sueltos.filter(s => s.pareja_id).map(s => s.pareja_id));

    // Detección de duplicados: misma pareja (nombres normalizados, indistinto
    // el orden) inscrita >1 vez en la misma categoría. Se marca en la fila
    // con un badge "⚠️ Duplicada".
    const dupKey = (r) => {
      const names = [normalizeForCompare(r.player1_name || ''), normalizeForCompare(r.player2_name || '')].sort().join('|');
      return `${normalizeForCompare(r.category || '')}::${names}`;
    };
    const dupCounts = {};
    regsList.forEach(r => { const k = dupKey(r); dupCounts[k] = (dupCounts[k] || 0) + 1; });

    // Parejas añadidas manualmente: están en `participants` pero no provienen
    // de una inscripción online (no figuran en regsList por id).
    const manualParticipants = participants.filter(p => !regsList.some(r => r.id === p.id));
    const filteredManual = manualParticipants.filter(p => matchesFilter(p.category));

    // ── Cambiar la categoría de una inscripción ────────────────────────
    // Útil cuando un jugador se equivocó al inscribirse. Actualiza la BBDD
    // y refresca la lista. La disponibilidad va con la fila → "se mueve"
    // sola a la nueva categoría.
    const changeRegCategory = async (reg, newCat) => {
      if (!newCat || newCat === reg.category) return;
      const ok = await confirmDialog(
        `¿Mover la pareja "${reg.player1_name} y ${reg.player2_name}" de "${reg.category}" a "${newCat}"?\n\nSu disponibilidad horaria se mantiene tal cual.`,
        { title: 'Cambiar categoría', okText: 'Cambiar' }
      );
      if (!ok) return;
      try {
        const { error } = await supabase
          .from('tournament_registrations')
          .update({ category: newCat })
          .eq('id', reg.id);
        if (error) throw error;
        setRegsList(prev => prev.map(r => r.id === reg.id ? { ...r, category: newCat } : r));
        // La copia ya sincronizada en participants también cambia de
        // categoría; si no, seguía jugando en la antigua.
        setParticipants(prev => prev.map(p => p.id === reg.id ? { ...p, category: newCat } : p));
        toast(`✓ Pareja movida a ${newCat}.`, 'success');
        warnIfDrawn(reg.category, 'La pareja estaba en el cuadro de su categoría anterior.');
        warnIfDrawn(newCat, 'La nueva categoría ya tiene cuadro y la pareja no está en él.');
      } catch (e) {
        console.error('changeRegCategory error:', e);
        // 23505 = uq_tournament_registrations_pareja_categoria: esa misma
        // pareja ya tiene otra inscripción en la categoría de destino.
        if (e?.code === '23505') {
          toast(`No se puede mover: "${reg.player1_name} y ${reg.player2_name}" ya está inscrita en ${newCat}. Son dos inscripciones de la misma pareja: borra la que sobre (botón Borrar).`, 'error');
        } else {
          toast('Error al cambiar la categoría: ' + (e.message || e), 'error');
        }
      }
    };

    // ── Borrar una inscripción duplicada ────────────────────────────────
    // Elimina la fila (incluyendo sus tallas) para que no se cuente doble
    // en el recuento de camisetas ni se entrene a generar el cuadro.
    const deleteRegistration = async (reg) => {
      const ok = await confirmDialog(
        `¿Borrar definitivamente la inscripción de "${reg.player1_name} y ${reg.player2_name}" en "${reg.category}"?\n\nSe eliminan también sus tallas de camiseta y su disponibilidad. Esta acción no se puede deshacer.`,
        { title: 'Borrar inscripción', okText: 'Borrar', danger: true }
      );
      if (!ok) return;
      try {
        const { error } = await supabase
          .from('tournament_registrations')
          .delete()
          .eq('id', reg.id);
        if (error) throw error;
        setRegsList(prev => prev.filter(r => r.id !== reg.id));
        // Fuera también del elenco: si no, reaparecía como "añadida
        // manualmente", contaba tallas y entraba al cuadro.
        setParticipants(prev => prev.filter(p => p.id !== reg.id));
        // Si era una pareja formada por el club (mixing), la base de datos ya
        // ha soltado a sus dos jugadores: lo mismo aquí.
        setSueltos(prev => prev.map(s => (s.pareja_id === reg.id ? { ...s, pareja_id: null } : s)));
        toast('🗑️ Inscripción borrada.', 'success');
        warnIfDrawn(reg.category, 'La pareja borrada estaba en el cuadro.');
      } catch (e) {
        console.error('deleteRegistration error:', e);
        toast('Error al borrar la inscripción: ' + (e.message || e), 'error');
      }
    };

    // ── Edición de disponibilidad de una pareja online ──────────────────
    // Abre el grid editor con los huecos bloqueados que ya tenía la pareja.
    const openEditRegAvail = (reg) => {
      const blocked = new Set();
      (reg.unavailable_times || []).forEach(rule => (rule.slots || []).forEach(s => blocked.add(s)));
      setGridBlockedSlots(blocked);
      setEditingRegAvail(reg);
    };
    // Guarda los cambios en la BBDD y refresca regsList localmente.
    const saveRegAvail = async () => {
      if (!editingRegAvail) return;
      setSavingRegAvail(true);
      try {
        const byDay = {};
        activeDays.forEach(day => {
          const blocked = getHoursForDay(day).filter(h => gridBlockedSlots.has(`${day} ${h}`));
          if (blocked.length > 0) byDay[day] = blocked;
        });
        // Los bloqueos de días que el cuadrante no muestra (fechas del
        // torneo cambiadas o sin poner) se conservan: si no, Guardar los
        // borraba sin que el admin los viera.
        const kept = (editingRegAvail.unavailable_times || []).filter(b => b?.day && !activeDays.includes(b.day));
        const unavailableTimes = [...kept, ...Object.entries(byDay).map(([day, hours]) => ({
          id: `${day}-${Date.now()}`,
          day,
          label: `${day}: ${hoursToRanges(hours).join(', ')}`,
          slots: hours.map(h => `${day} ${h}`),
        }))];
        const { error } = await supabase
          .from('tournament_registrations')
          .update({ unavailable_times: unavailableTimes })
          .eq('id', editingRegAvail.id);
        if (error) throw error;
        setRegsList(prev => prev.map(r => r.id === editingRegAvail.id ? { ...r, unavailable_times: unavailableTimes } : r));
        // La pareja ya importada al cuadro usa la misma disponibilidad: el
        // scheduler solo lee participants[].prefRules.
        setParticipants(prev => prev.map(p => p.id === editingRegAvail.id
          ? { ...p, prefRules: unavailableTimes, prefNames: unavailableTimes.map(r => r.label) }
          : p));
        toast('✓ Disponibilidad actualizada.', 'success');
        setEditingRegAvail(null);
        setGridBlockedSlots(new Set());
      } catch (e) {
        console.error('saveRegAvail error:', e);
        toast('Error al guardar disponibilidad: ' + (e.message || e), 'error');
      } finally {
        setSavingRegAvail(false);
      }
    };
    // Recuento de tallas combinando online + manuales.
    // IMPORTANTE: deduplicamos por (categoría, nombres normalizados). Si una
    // pareja figura dos veces como duplicada, sus tallas SOLO cuentan una vez
    // — si no, el club encargaría/contaría el doble de camisetas.
    const shirtTally = (() => {
      const counts = Object.fromEntries(SHIRT_SIZES.map(s => [s, 0]));
      let unassigned = 0;
      let total = 0;
      const push = (s) => {
        total++;
        if (s && counts[s] !== undefined) counts[s]++;
        else unassigned++;
      };
      const seen = new Set();
      regsList.forEach(r => {
        const k = dupKey(r);
        if (seen.has(k)) return; // duplicado: ya contado
        seen.add(k);
        push(r.player1_shirt_size || r.shirt_size);
        push(r.player2_shirt_size);
      });
      manualParticipants.forEach(p => {
        push(p.player1_shirt_size);
        push(p.player2_shirt_size);
      });
      // En el americano los jugadores se apuntan solos (no hay parejas).
      if (esAmericanoT) sueltos.forEach(s => push(s.player1_shirt_size));
      return { counts, unassigned, total };
    })();
    const setManualShirtSize = (id, field, value) => {
      setParticipants(prev => prev.map(p => p.id === id ? { ...p, [field]: value || null } : p));
    };
    return (
      <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '1rem' }}>
        {bannerConflicto}
        <button onClick={() => setShowRegistrations(false)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.95rem', padding: 0, marginBottom: '1rem' }}>
          ← Volver al torneo
        </button>
        <div style={{ background: 'white', borderRadius: '1.25rem', boxShadow: '0 8px 30px rgba(0,0,0,0.06)', overflow: 'hidden', border: '1px solid #E2E8F0' }}>
          <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.02em' }}>📋 Inscripciones · {tConfig.name}</h2>
              <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: '#64748B' }}>
                {regsList.length} pareja{regsList.length === 1 ? '' : 's'} online
                {manualParticipants.length > 0 && ` · ${manualParticipants.length} manual${manualParticipants.length === 1 ? '' : 'es'}`}
                {esAmericanoT
                  ? sueltos.length > 0 && ` · 🎾 ${sueltos.length} jugador${sueltos.length === 1 ? '' : 'es'} del americano (en «🎾 Americano»)`
                  : sueltos.some(s => !s.pareja_id) && ` · 🔀 ${sueltos.filter(s => !s.pareja_id).length} jugador(es) sin pareja (en «Formar parejas»)`}
                {tConfig.gift === 'shirt' && ' · 🎁 Camiseta'}
                {tConfig.registrationFeeEnabled && tConfig.registrationFeeAmount > 0 && ` · 💳 ${tConfig.registrationFeeAmount}€/jugador`}
              </p>
              {tConfig.gift === 'shirt' && shirtTally.total > 0 && (
                <div style={{ marginTop: '0.6rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#0F172A' }}>🎽 Tallas:</span>
                  {SHIRT_SIZES.map(s => (
                    <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.55rem', borderRadius: '999px', background: shirtTally.counts[s] > 0 ? '#DBEAFE' : '#F1F5F9', color: shirtTally.counts[s] > 0 ? '#1E40AF' : '#94A3B8', fontWeight: 800, fontSize: '0.74rem', border: shirtTally.counts[s] > 0 ? '1px solid #BFDBFE' : '1px solid #E2E8F0' }}>
                      <span>{shirtTally.counts[s]}</span>
                      <span>{s}</span>
                    </span>
                  ))}
                  {shirtTally.unassigned > 0 && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.55rem', borderRadius: '999px', background: '#FEF3C7', color: '#92400E', fontWeight: 800, fontSize: '0.74rem', border: '1px solid #FDE68A' }}>
                      ❓ {shirtTally.unassigned} sin asignar
                    </span>
                  )}
                  <span style={{ fontSize: '0.74rem', color: '#64748B', fontWeight: 700 }}>
                    · Total jugadores: {shirtTally.total}
                  </span>
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              {tournamentCategories.length > 1 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: '#475569', fontWeight: 700 }}>
                  Categoría:
                  <select
                    value={regsCatFilter}
                    onChange={e => setRegsCatFilter(e.target.value)}
                    style={{ padding: '0.45rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#0F172A', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}
                  >
                    <option value="Todas">Todas</option>
                    {tournamentCategories.map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
              )}
              <button onClick={loadRegistrations} disabled={loadingRegs} style={{ padding: '0.55rem 0.9rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}>
                {loadingRegs ? 'Cargando…' : '🔄 Refrescar'}
              </button>
              <button onClick={downloadRegistrationsCsv} style={{ padding: '0.55rem 0.9rem', borderRadius: '0.5rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}>
                ⬇ Exportar CSV
              </button>
            </div>
          </div>
          <div style={{ padding: '1rem 1.5rem 1.5rem' }}>
            {regsCatFilter !== 'Todas' && (
              <p style={{ margin: '0 0 0.75rem', fontSize: '0.78rem', color: '#1E40AF', background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '0.5rem', padding: '0.5rem 0.75rem' }}>
                Filtrando por <strong>{regsCatFilter}</strong>: {filteredRegs.length} pareja{filteredRegs.length === 1 ? '' : 's'} online
                {filteredManual.length > 0 && ` · ${filteredManual.length} manual${filteredManual.length === 1 ? '' : 'es'}`}.
                Las parejas inscritas en doble categoría aparecen en cada una.
              </p>
            )}
            {filteredRegs.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#94A3B8', fontSize: '0.95rem' }}>
                {loadingRegs ? 'Cargando…' : (regsCatFilter === 'Todas' ? 'Aún no hay inscripciones online.' : `No hay inscripciones online en ${regsCatFilter}.`)}
              </div>
            ) : (
              <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '0.75rem' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#F8FAFC' }}>
                      <th style={thCell}>Pareja</th>
                      <th style={thCell}>Categoría</th>
                      <th style={thCell}>Contacto</th>
                      <th style={thCell}>Disponibilidad</th>
                      {tConfig.gift === 'shirt' && <th style={thCell}>Talla</th>}
                      {tConfig.registrationFeeEnabled && <th style={thCell}>Pago</th>}
                      {tConfig.registrationFeeEnabled && <th style={thCell}>Acción pago</th>}
                      <th style={thCell}>Validación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRegs.map(r => {
                      const isDup = (dupCounts[dupKey(r)] || 0) > 1;
                      const blocks = r.unavailable_times || [];
                      const totalBlockedHours = blocks.reduce((acc, b) => acc + (b.slots?.length || 0), 0);
                      // Máximo de horas «no puede» (7/12/2026): se marcan las que ya
                      // estaban inscritas antes de ponerlo y las que el admin les
                      // ha cambiado las horas (la base de datos solo frena a los
                      // jugadores). Cuenta horas distintas, como la base de datos.
                      const maxNoPuede = maxHorasNoPuede(tConfig);
                      const pasaDelMaximo = maxNoPuede != null && contarHorasNoPuede(blocks) > maxNoPuede;
                      return (
                      <tr key={`reg-${r.id}`} style={{ borderTop: '1px solid #F1F5F9', backgroundColor: isDup ? '#FEF2F2' : undefined }}>
                        <td style={tdCell}>
                          <div style={{ fontWeight: 700, color: '#0F172A' }}>{r.player1_name}</div>
                          <div style={{ fontWeight: 700, color: '#0F172A' }}>{r.player2_name}</div>
                          {isDup && (
                            <div style={{ marginTop: '0.3rem', display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                              <span style={{ display: 'inline-block', padding: '0.15rem 0.45rem', borderRadius: '999px', background: '#FEE2E2', color: '#B91C1C', fontSize: '0.68rem', fontWeight: 800 }} title={`Esta pareja figura ${dupCounts[dupKey(r)]} veces en ${r.category}`}>
                                ⚠️ Duplicada ×{dupCounts[dupKey(r)]}
                              </span>
                              <button onClick={() => deleteRegistration(r)} style={{ padding: '0.15rem 0.45rem', borderRadius: '0.3rem', border: '1px solid #FCA5A5', background: 'white', color: '#B91C1C', fontWeight: 700, fontSize: '0.65rem', cursor: 'pointer' }} title="Borrar esta inscripción duplicada (también sus tallas)">
                                🗑️ Borrar
                              </button>
                            </div>
                          )}
                          {formadas.has(r.id) && (
                            <div style={{ marginTop: '0.3rem' }}>
                              <span data-formada-club style={{ display: 'inline-block', padding: '0.15rem 0.45rem', borderRadius: '999px', background: '#CFFAFE', color: '#155E75', fontSize: '0.68rem', fontWeight: 800 }}>
                                🔀 Formada por el club
                              </span>
                            </div>
                          )}
                        </td>
                        <td style={tdCell}>
                          {tournamentCategories.length > 1 && !formadas.has(r.id) ? (
                            <select
                              value={r.category}
                              onChange={e => changeRegCategory(r, e.target.value)}
                              style={{ padding: '0.3rem 0.45rem', borderRadius: '0.4rem', border: '1.5px solid #CBD5E1', background: 'white', fontSize: '0.78rem', fontWeight: 700, color: '#0F172A', cursor: 'pointer' }}
                              title="Cambiar categoría de esta pareja"
                            >
                              {!tournamentCategories.includes(r.category) && (
                                <option value={r.category}>{r.category}</option>
                              )}
                              {tournamentCategories.map(c => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          ) : (
                            r.category
                          )}
                        </td>
                        <td style={tdCell}>
                          <div style={{ fontSize: '0.78rem', color: '#475569' }}>{r.player1_phone}</div>
                          <div style={{ fontSize: '0.78rem', color: '#475569' }}>{r.player2_phone}</div>
                          {(r.player1_email || r.player2_email) && (
                            <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginTop: '0.25rem' }}>
                              {[r.player1_email, r.player2_email].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </td>
                        <td style={tdCell}>
                          {blocks.length === 0 ? (
                            <span style={{ fontSize: '0.74rem', color: '#16A34A', fontWeight: 600 }}>✓ Sin bloqueos</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', alignItems: 'flex-start' }}>
                              <span style={{ fontSize: '0.72rem', color: '#92400E', fontWeight: 700 }}>{totalBlockedHours}h bloqueadas</span>
                              {pasaDelMaximo && (
                                <span data-pasa-maximo title={`Este torneo admite como máximo ${maxNoPuede} horas «no puede»`} style={{ fontSize: '0.68rem', fontWeight: 800, color: '#B91C1C', background: '#FEE2E2', padding: '0.1rem 0.45rem', borderRadius: '999px' }}>
                                  ⛔ Pasa del máximo ({maxNoPuede} h)
                                </span>
                              )}
                              {blocks.slice(0, 3).map(b => (
                                <span key={b.id || b.day} style={{ fontSize: '0.68rem', color: '#B45309', background: '#FFFBEB', border: '1px solid #FDE68A', padding: '0.1rem 0.35rem', borderRadius: '0.3rem' }}>
                                  {textoRegla(b)}
                                </span>
                              ))}
                              {blocks.length > 3 && (
                                <span style={{ fontSize: '0.68rem', color: '#94A3B8' }}>+{blocks.length - 3} más</span>
                              )}
                            </div>
                          )}
                          <button onClick={() => openEditRegAvail(r)} style={{ marginTop: '0.35rem', padding: '0.22rem 0.55rem', borderRadius: '0.35rem', border: '1px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.68rem', cursor: 'pointer' }}>
                            ✎ Editar
                          </button>
                        </td>
                        {tConfig.gift === 'shirt' && (
                          <td style={{ ...tdCell, fontWeight: 700, color: '#0369A1' }}>
                            <div>{r.player1_shirt_size || r.shirt_size || <span style={{ color: '#CBD5E1', fontWeight: 400 }}>—</span>}</div>
                            <div>{r.player2_shirt_size || <span style={{ color: '#CBD5E1', fontWeight: 400 }}>—</span>}</div>
                          </td>
                        )}
                        {tConfig.registrationFeeEnabled && formadas.has(r.id) && (
                          <td style={tdCell}>
                            {/* Mixing: paga cada jugador su cuota (en su inscripción suelta). */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', alignItems: 'flex-start' }}>
                              {sueltos.filter(s => s.pareja_id === r.id).map(s => (
                                <span key={s.id} style={{ display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: '999px', fontSize: '0.68rem', fontWeight: 800, background: s.payment_status === 'paid' ? '#DCFCE7' : '#FEF3C7', color: s.payment_status === 'paid' ? '#15803D' : '#92400E' }}>
                                  {s.payment_status === 'paid' ? '✓' : '⏳'} {s.player1_name}
                                </span>
                              ))}
                            </div>
                          </td>
                        )}
                        {tConfig.registrationFeeEnabled && formadas.has(r.id) && (
                          <td style={tdCell}>
                            <span style={{ fontSize: '0.7rem', color: '#155E75', fontWeight: 700 }}>Cada uno paga lo suyo: en «🔀 Formar parejas»</span>
                          </td>
                        )}
                        {tConfig.registrationFeeEnabled && !formadas.has(r.id) && (
                          <td style={tdCell}>
                            {(() => {
                              const colors = {
                                paid: { bg: '#DCFCE7', color: '#15803D', label: '✓ Pagado' },
                                pending: { bg: '#FEF3C7', color: '#92400E', label: '⏳ Pendiente' },
                                failed: { bg: '#FEE2E2', color: '#B91C1C', label: '✗ Fallido' },
                                not_required: { bg: '#F1F5F9', color: '#64748B', label: 'Sin pago' },
                              };
                              const c = colors[r.payment_status] || colors.pending;
                              const method = paymentMethodLabel(r.payment_method);
                              return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', alignItems: 'flex-start' }}>
                                  <span style={{ display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 800, background: c.bg, color: c.color }}>
                                    {c.label}
                                    {r.amount_paid != null && ` · ${Number(r.amount_paid).toFixed(2)}€`}
                                  </span>
                                  {method && (
                                    <span style={{ fontSize: '0.65rem', color: '#64748B', fontWeight: 600 }}>{method}</span>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                        )}
                        {tConfig.registrationFeeEnabled && !formadas.has(r.id) && (
                          <td style={tdCell}>
                            {/* También para 'not_required' (se inscribieron
                                antes de activar la cuota): si no, no había
                                forma de apuntar el cobro en el club. */}
                            {(
                              <button onClick={() => markRegistrationPaid(r)} style={{ padding: '0.3rem 0.7rem', borderRadius: '0.4rem', border: 'none', background: r.payment_status === 'paid' ? '#FEF2F2' : '#16A34A', color: r.payment_status === 'paid' ? '#DC2626' : 'white', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                                {r.payment_status === 'paid' ? 'Marcar pendiente' : 'Marcar pagado'}
                              </button>
                            )}
                          </td>
                        )}
                        <td style={tdCell}>
                          {formadas.has(r.id) ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', alignItems: 'flex-start' }}>
                              <span style={{ display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 800, background: '#DCFCE7', color: '#15803D' }}>
                                ✓ Confirmada
                              </span>
                              <button onClick={() => deshacerPareja(r.id)} disabled={mixTrabajando} title="Los dos jugadores vuelven a estar sin pareja" style={{ padding: '0.25rem 0.55rem', borderRadius: '0.4rem', border: '1px solid #FCA5A5', background: 'white', color: '#B91C1C', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer' }}>
                                ↩️ Deshacer pareja
                              </button>
                            </div>
                          ) : (() => {
                            const cs = r.confirmation_status || 'pending';
                            const palette = {
                              pending:   { bg: '#FEF3C7', color: '#92400E', label: '⏳ Pendiente' },
                              confirmed: { bg: '#DCFCE7', color: '#15803D', label: '✓ Confirmada' },
                              rejected:  { bg: '#FEE2E2', color: '#B91C1C', label: '✗ Rechazada' },
                            };
                            const c = palette[cs] || palette.pending;
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', alignItems: 'flex-start' }}>
                                <span style={{ display: 'inline-block', padding: '0.2rem 0.55rem', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 800, background: c.bg, color: c.color }}>
                                  {c.label}
                                </span>
                                {cs === 'pending' && (
                                  <div style={{ display: 'flex', gap: '0.3rem' }}>
                                    <button onClick={() => setRegistrationConfirmation(r, 'confirm')} style={{ padding: '0.3rem 0.6rem', borderRadius: '0.4rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                                      Confirmar
                                    </button>
                                    <button onClick={() => setRegistrationConfirmation(r, 'reject')} style={{ padding: '0.3rem 0.6rem', borderRadius: '0.4rem', border: 'none', background: '#DC2626', color: 'white', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                                      Rechazar
                                    </button>
                                  </div>
                                )}
                                {cs !== 'pending' && (
                                  <button onClick={() => setRegistrationConfirmation(r, cs === 'confirmed' ? 'reject' : 'confirm')} style={{ padding: '0.25rem 0.55rem', borderRadius: '0.4rem', border: '1px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer' }}>
                                    {cs === 'confirmed' ? 'Cambiar a rechazada' : 'Cambiar a confirmada'}
                                  </button>
                                )}
                                {/* Botón borrar siempre visible — útil tanto para
                                    duplicados como para inscripciones erróneas */}
                                <button
                                  onClick={() => deleteRegistration(r)}
                                  title="Borrar esta inscripción (también sus tallas y disponibilidad)"
                                  style={{ marginTop: '0.15rem', padding: '0.25rem 0.55rem', borderRadius: '0.4rem', border: '1px solid #FCA5A5', background: 'white', color: '#B91C1C', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer' }}
                                >
                                  🗑️ Borrar
                                </button>
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {filteredManual.length > 0 && (
              <div style={{ marginTop: filteredRegs.length === 0 ? '0' : '1.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem', flexWrap: 'wrap' }}>
                  <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#0F172A' }}>✋ Parejas añadidas manualmente</h3>
                  <span style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 600 }}>
                    {filteredManual.length} pareja{filteredManual.length === 1 ? '' : 's'}
                  </span>
                </div>
                {tConfig.gift === 'shirt' && (
                  <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#64748B' }}>
                    Asigna la talla de camiseta para cada jugador. Se sumará al recuento total.
                  </p>
                )}
                <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '0.75rem' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC' }}>
                        <th style={thCell}>Pareja</th>
                        <th style={thCell}>Categoría</th>
                        {tConfig.gift === 'shirt' && <th style={thCell}>Talla J1</th>}
                        {tConfig.gift === 'shirt' && <th style={thCell}>Talla J2</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredManual.map(p => (
                        <tr key={`man-${p.id}`} style={{ borderTop: '1px solid #F1F5F9' }}>
                          <td style={tdCell}>
                            <div style={{ fontWeight: 700, color: '#0F172A' }}>{p.name}</div>
                          </td>
                          <td style={tdCell}>{p.category}</td>
                          {tConfig.gift === 'shirt' && (
                            <td style={tdCell}>
                              <select
                                value={p.player1_shirt_size || ''}
                                onChange={e => setManualShirtSize(p.id, 'player1_shirt_size', e.target.value)}
                                style={{ padding: '0.35rem 0.5rem', borderRadius: '0.4rem', border: '1.5px solid #CBD5E1', fontSize: '0.78rem', fontWeight: 700, color: '#0369A1', background: 'white', cursor: 'pointer' }}
                              >
                                <option value="">—</option>
                                {SHIRT_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                              </select>
                            </td>
                          )}
                          {tConfig.gift === 'shirt' && (
                            <td style={tdCell}>
                              <select
                                value={p.player2_shirt_size || ''}
                                onChange={e => setManualShirtSize(p.id, 'player2_shirt_size', e.target.value)}
                                style={{ padding: '0.35rem 0.5rem', borderRadius: '0.4rem', border: '1.5px solid #CBD5E1', fontSize: '0.78rem', fontWeight: 700, color: '#0369A1', background: 'white', cursor: 'pointer' }}
                              >
                                <option value="">—</option>
                                {SHIRT_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                              </select>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── Modal de edición de disponibilidad de una inscripción ── */}
        {editingRegAvail && (
          <div
            onMouseUp={() => setGridDragging(false)}
            className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}
          >
            <div className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '680px', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)', marginTop: '1rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1.1rem 1.5rem', borderBottom: '1px solid #E2E8F0' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>✎ Disponibilidad de la pareja</h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                    {editingRegAvail.player1_name} y {editingRegAvail.player2_name} · {editingRegAvail.category}
                  </p>
                </div>
                <button onClick={() => { setEditingRegAvail(null); setGridBlockedSlots(new Set()); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.25rem', lineHeight: 1, padding: '0.25rem' }}>✕</button>
              </div>
              <div style={{ padding: '1.25rem 1.5rem' }}>
                <div style={{ backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '0.65rem', padding: '0.7rem 0.9rem', marginBottom: '0.9rem' }}>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#92400E', lineHeight: 1.5 }}>
                    Marca las horas en las que la pareja <strong>NO puede jugar</strong>. Puedes arrastrar para marcar varias, y tocar un día o una hora para marcarlos enteros. Los cambios se guardan en la inscripción.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '1rem', marginBottom: '0.6rem', fontSize: '0.74rem', fontWeight: 600, color: '#64748B' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <div style={{ width: '14px', height: '14px', borderRadius: '3px', backgroundColor: '#FED7AA', border: '1px solid #F97316' }} />
                    No puede jugar
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <div style={{ width: '14px', height: '14px', borderRadius: '3px', backgroundColor: '#DCFCE7', border: '1px solid #86EFAC' }} />
                    Disponible
                  </div>
                </div>
                <div style={{ overflowX: 'auto', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
                  <table className="tm-grid-horas" style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.72rem', userSelect: 'none' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC' }}>
                        <th style={{ padding: '0.45rem 0.6rem', color: '#94A3B8', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '52px' }}>Hora</th>
                        {activeDays.map(day => (
                          <th key={day} className="tm-dia-toggle" title="Marcar o desmarcar el día entero" onClick={() => toggleDiaEntero(day)} style={{ padding: '0.45rem 0.45rem', color: '#0F172A', fontWeight: 700, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '76px' }}>
                            {day}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {allGridHours.map((hour, hIdx) => (
                        <tr key={hour} style={{ backgroundColor: hIdx % 2 === 0 ? 'white' : '#FAFAFA' }}>
                          <td className="tm-hora-toggle" title="Marcar o desmarcar esta hora todos los días" onClick={() => toggleHoraEntera(hour)} style={{ padding: '0.18rem 0.6rem', color: '#64748B', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>{hour}</td>
                          {activeDays.map(day => {
                            const isValid = getHoursForDay(day).includes(hour);
                            const isBlocked = gridBlockedSlots.has(`${day} ${hour}`);
                            return (
                              <td key={day} style={{ padding: '0.18rem 0.3rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0' }}>
                                <div
                                  onMouseDown={isValid ? () => handleCellMouseDown(day, hour) : undefined}
                                  onMouseEnter={isValid ? () => handleCellMouseEnter(day, hour) : undefined}
                                  style={{
                                    height: '24px',
                                    borderRadius: '4px',
                                    cursor: isValid ? 'pointer' : 'default',
                                    backgroundColor: !isValid ? '#F1F5F9' : isBlocked ? '#FED7AA' : '#DCFCE7',
                                    border: `1px solid ${!isValid ? '#E2E8F0' : isBlocked ? '#F97316' : '#86EFAC'}`,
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
                  <p style={{ margin: '0.65rem 0 0', fontSize: '0.76rem', color: '#DC2626', fontWeight: 600 }}>
                    {gridBlockedSlots.size} hora{gridBlockedSlots.size !== 1 ? 's' : ''} bloqueada{gridBlockedSlots.size !== 1 ? 's' : ''}
                  </p>
                )}
                <div style={{ display: 'flex', gap: '0.6rem', marginTop: '1rem', justifyContent: 'flex-end' }}>
                  <button onClick={() => { setEditingRegAvail(null); setGridBlockedSlots(new Set()); }} disabled={savingRegAvail} style={{ padding: '0.6rem 1rem', borderRadius: '0.55rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer' }}>
                    Cancelar
                  </button>
                  <button onClick={saveRegAvail} disabled={savingRegAvail} style={{ padding: '0.6rem 1.1rem', borderRadius: '0.55rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.85rem', cursor: savingRegAvail ? 'not-allowed' : 'pointer', opacity: savingRegAvail ? 0.6 : 1 }}>
                    {savingRegAvail ? 'Guardando…' : '💾 Guardar disponibilidad'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (phase === 'config') {
    return (
      <div>
      {bannerConflicto}
      <style>{`
        .tm-header-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
        .tm-header-info { flex: 1; min-width: 0; }
        .tm-btn-group { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: flex-start; flex-shrink: 0; }
        .tm-section-header { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 1rem; }
        .tm-date-row { display: flex; gap: 1rem; flex-wrap: wrap; }
        .tm-date-row > div { flex: 1; min-width: 140px; }
        .tm-time-row { display: flex; gap: 1rem; flex-wrap: wrap; }
        .tm-time-row > div { flex: 1; min-width: 120px; }
        .tm-add-form { display: flex; gap: 0.75rem; flex-wrap: wrap; }
        .tm-add-form input { flex: 2; min-width: 160px; }
        .tm-add-form select { flex: 1; min-width: 110px; }
        .tm-deadline-row { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; }
        .tm-deadline-row input { flex: 1; min-width: 130px; }
        .tm-fmt-row {
          display: flex; align-items: center; gap: 0.75rem;
          padding: 0.6rem 0.75rem;
          background: white;
          border: 1px solid #E2E8F0;
          border-radius: 0.625rem;
        }
        .tm-fmt-label {
          flex-shrink: 0;
          min-width: 100px;
          font-size: 0.9rem;
          font-weight: 700;
          color: #1E293B;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .tm-fmt-select {
          flex: 1;
          min-width: 0;
          min-height: 44px;
          padding: 0.5rem 0.75rem;
          padding-right: 2rem;
          border-radius: 0.5rem;
          border: 1.5px solid #CBD5E1;
          background-color: white;
          color: #0F172A;
          font-weight: 600;
          cursor: pointer;
          -webkit-appearance: none;
          appearance: none;
          background-image: url("data:image/svg+xml;charset=UTF-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2364748B' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
          background-repeat: no-repeat;
          background-position: right 0.75rem center;
        }
        @media (max-width: 480px) {
          .tm-btn-group button { font-size: 0.75rem !important; padding: 0.5rem 0.65rem !important; }
          .tm-header-info h2 { font-size: 1.15rem !important; }
          .tm-fmt-row {
            flex-direction: column;
            align-items: stretch;
            gap: 0.4rem;
            padding: 0.75rem;
          }
          .tm-fmt-label { min-width: 0; }
        }
      `}</style>
        <div style={{ marginBottom: '1.5rem', maxWidth: '600px', margin: '0 auto 1.5rem' }}>
           <button onClick={() => onBack(tConfig.name)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem', padding: 0 }}>
              ← Volver al panel de Todos los Torneos
           </button>
        </div>
        <div style={{ maxWidth: '600px', margin: '0 auto', backgroundColor: 'white', padding: '1.5rem', borderRadius: '1.25rem', border: '1px solid #E2E8F0', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
            <p className="section-label" style={{ margin: 0 }}>Configuración del Torneo</p>
            {(participants.length > 0 || Object.keys(rounds || {}).length > 0) && (
               <button onClick={handleResetTournament} style={{ padding: '0.4rem 0.8rem', borderRadius: '0.5rem', backgroundColor: '#FEE2E2', color: '#EF4444', border: 'none', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer' }}>Borrar Torneo Viejo</button>
            )}
          </div>
          
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1.5rem' }}>
            <div>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Nombre del Torneo</label>
              <input type="text" placeholder="Ej: Torneo Verano 2026" value={tConfig.name} onChange={e => setTConfig({...tConfig, name: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem' }} />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Categorías (separadas por comas)</label>
              <input type="text" placeholder="Ej: Masculino, Femenino, Mixto" value={tConfig.categories} onChange={e => setTConfig({...tConfig, categories: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem' }} />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Cartel del torneo</label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.78rem', color: '#64748B', lineHeight: 1.5 }}>
                Sale en la página de inscripción y es la imagen que aparece al compartir el enlace por WhatsApp.
              </p>
              <div style={{ display: 'flex', gap: '0.9rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {tConfig.posterUrl ? (
                  <img src={tConfig.posterUrl} alt="Cartel del torneo" style={{ width: '96px', height: '128px', objectFit: 'cover', objectPosition: 'top', borderRadius: '0.6rem', border: '1px solid #E2E8F0', backgroundColor: '#F8FAFC' }} />
                ) : (
                  <div style={{ width: '96px', height: '128px', borderRadius: '0.6rem', border: '1.5px dashed #CBD5E1', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94A3B8', fontSize: '1.6rem' }}>🖼️</div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', padding: '0.6rem 1rem', borderRadius: '0.6rem', border: '1.5px solid #BFDBFE', backgroundColor: '#EFF6FF', color: '#1D4ED8', fontWeight: 700, fontSize: '0.82rem', cursor: subiendoCartel ? 'wait' : 'pointer', opacity: subiendoCartel ? 0.7 : 1 }}>
                    {subiendoCartel ? '⏳ Subiendo…' : (tConfig.posterUrl ? '🔁 Cambiar cartel' : '📤 Subir cartel')}
                    <input type="file" accept="image/*" disabled={subiendoCartel} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; subirCartel(f); }} style={{ display: 'none' }} />
                  </label>
                  {tConfig.posterUrl && !subiendoCartel && (
                    <button type="button" onClick={quitarCartel} style={{ padding: '0.5rem 0.9rem', borderRadius: '0.6rem', border: '1.5px solid #FECACA', backgroundColor: '#FEF2F2', color: '#B91C1C', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}>
                      🗑️ Quitar cartel
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="tm-date-row">
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Fecha de Inicio</label>
                <input type="date" value={tConfig.startDate || ''} onChange={e => setTConfig({...tConfig, startDate: e.target.value, endDate: tConfig.endDate && tConfig.endDate < e.target.value ? e.target.value : tConfig.endDate})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', cursor: 'pointer', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Fecha de Fin</label>
                <input type="date" value={tConfig.endDate || ''} min={tConfig.startDate || ''} onChange={e => setTConfig({...tConfig, endDate: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', cursor: 'pointer', boxSizing: 'border-box' }} />
              </div>
            </div>
            {(() => {
              // Americano con rondas en un día que ya no está entre las fechas:
              // sus pistas dejan de bloquearse (syncTournamentBlocks) y la web
              // sigue diciendo ese día.
              if (!tConfig.startDate || !tConfig.endDate) return null;
              const fuera = categoriasAmericano(tConfig)
                .map(c => ({ c, dia: normalizarAmericano(tConfig.americano?.[c]).ajustes.dia }))
                .filter(({ dia }) => dia && (dia < tConfig.startDate || dia > tConfig.endDate));
              if (!fuera.length) return null;
              const partes = fuera.map(({ c, dia }) => `${c} (${diaCorto(dia)})`);
              const lista = partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
              return (
                <p data-americano-fechas style={{ margin: 0, padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FEF2F2', border: '1px solid #FECACA', fontSize: '0.78rem', color: '#991B1B', fontWeight: 700, lineHeight: 1.45 }}>
                  ⚠️ {fuera.length === 1
                    ? `El americano de ${fuera[0].c} está puesto el ${diaCorto(fuera[0].dia)}, fuera de estas fechas: sus pistas no se bloquean y la web sigue diciendo ese día. Cámbialo en «🎾 Americano».`
                    : `Los americanos de ${lista} están puestos fuera de estas fechas: sus pistas no se bloquean y la web sigue diciendo esos días. Cámbialos en «🎾 Americano».`}
                </p>
              );
            })()}

            <div>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Plazo de Inscripción</label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input type="date" value={tConfig.registrationDeadline || ''} max={tConfig.startDate || ''} onChange={e => setTConfig({...tConfig, registrationDeadline: e.target.value})} style={{ flex: '2 1 180px', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', cursor: 'pointer', boxSizing: 'border-box' }} />
                <input type="time" value={tConfig.registrationDeadlineTime || '23:59'} onChange={e => setTConfig({...tConfig, registrationDeadlineTime: e.target.value})} style={{ flex: '1 1 110px', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', cursor: 'pointer', boxSizing: 'border-box' }} />
              </div>
              <p style={{ margin: '0.3rem 0 0', fontSize: '0.75rem', color: '#64748B' }}>Fecha y hora límite para inscripciones online. Por defecto cierra a las 23:59 del día elegido.</p>
            </div>

            <div className="tm-time-row">
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Horario Inicial (Diario)</label>
                <select value={tConfig.startHour} onChange={e => setTConfig({...tConfig, startHour: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', cursor: 'pointer' }}>
                  {HOURS.slice(0, HOURS.length - 1).map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Horario Final (Diario)</label>
                <select value={tConfig.endHour} onChange={e => setTConfig({...tConfig, endHour: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', cursor: 'pointer' }}>
                  {HOURS.slice(HOURS.indexOf(tConfig.startHour) + 1).map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
            </div>

            <div style={{ padding: '1rem', backgroundColor: '#F8FAFC', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#334155' }}>
                Hora de Inicio el 1º Día {tConfig.startDate ? `(${fmtDateDisplay(tConfig.startDate)})` : ''}
              </label>
              <select value={tConfig.firstDayStartHour || tConfig.startHour} onChange={e => setTConfig({...tConfig, firstDayStartHour: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', cursor: 'pointer' }}>
                {HOURS.slice(0, HOURS.indexOf(tConfig.endHour)).map(h => <option key={h} value={h}>{h}</option>)}
              </select>
              <p style={{ margin: '0.4rem 0 0', fontSize: '0.75rem', color: '#64748B' }}>
                * Frecuentemente los torneos empiezan por la tarde el primer día y por la mañana el resto.
              </p>
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Número de Pistas a utilizar</label>
              <select value={tConfig.courtsCount} onChange={e => setTConfig({...tConfig, courtsCount: parseInt(e.target.value)})} style={{ width: '100%', padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', cursor: 'pointer' }}>
                <option value={1}>1 Pista (Pista 1 Indoor)</option>
                <option value={2}>2 Pistas (Indoor 1 y 2)</option>
                <option value={3}>3 Pistas (Añadir 1 Municipal)</option>
                <option value={4}>4 Pistas (Todas)</option>
              </select>
            </div>

            {tConfig.courtsCount >= 2 && (
              <div style={{ padding: '1rem', backgroundColor: '#FFFAF0', borderRadius: '0.75rem', border: '1px solid #FED7AA' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.85rem', fontWeight: 800, color: '#9A3412' }}>
                  🕐 Hora de inicio por pista (opcional)
                </label>
                <p style={{ margin: '0 0 0.75rem', fontSize: '0.75rem', color: '#C2410C', lineHeight: 1.5 }}>
                  Si alguna pista no está disponible desde el inicio, indica a partir de qué hora se puede utilizar. Por defecto usan el horario general.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {Array.from({ length: tConfig.courtsCount }, (_, i) => i + 1).map(courtNum => (
                    <div key={courtNum} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ minWidth: '80px', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>Pista {courtNum}</span>
                      <select
                        value={tConfig.courtStartHours?.[courtNum] || tConfig.startHour}
                        onChange={e => setTConfig({
                          ...tConfig,
                          courtStartHours: {
                            ...tConfig.courtStartHours,
                            [courtNum]: e.target.value
                          }
                        })}
                        style={{ flex: 1, padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #FED7AA', fontSize: '0.875rem', cursor: 'pointer', backgroundColor: 'white' }}
                      >
                        {HOURS.slice(HOURS.indexOf(tConfig.startHour), HOURS.indexOf(tConfig.endHour) + 1).map(h => (
                          <option key={h} value={h}>Desde las {h}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ padding: '1rem', backgroundColor: '#F8FAFC', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
              <label style={{ display: 'block', marginBottom: '0.75rem', fontSize: '0.85rem', fontWeight: 800, color: '#334155' }}>
                ⏱ Duración de partido por categoría
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(cat => (
                  <div key={cat} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <span style={{ minWidth: '100px', fontSize: '0.85rem', fontWeight: 700, color: '#1E293B' }}>{cat}</span>
                    <select
                      value={tConfig.matchDurationByCategory?.[cat] ?? 60}
                      onChange={e => setTConfig({
                        ...tConfig,
                        matchDurationByCategory: {
                          ...tConfig.matchDurationByCategory,
                          [cat]: parseInt(e.target.value)
                        }
                      })}
                      style={{ flex: 1, minWidth: 0, padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #CBD5E1', fontSize: '0.875rem', cursor: 'pointer', backgroundColor: 'white' }}
                    >
                      <option value={30}>30 min</option>
                      <option value={45}>45 min</option>
                      <option value={60}>60 min (1h)</option>
                      <option value={75}>75 min</option>
                      <option value={90}>90 min (1h 30min)</option>
                      <option value={105}>105 min</option>
                      <option value={120}>120 min (2h)</option>
                    </select>
                  </div>
                ))}
              </div>
              <p style={{ margin: '0.6rem 0 0', fontSize: '0.75rem', color: '#64748B' }}>
                Tiempo estimado por partido incluyendo calentamiento, por cada categoría.
              </p>
            </div>

            <div style={{ padding: '1rem', backgroundColor: '#F8FAFC', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#334155' }}>
                💤 Descanso mínimo entre partidos de un mismo jugador
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#64748B', lineHeight: 1.45 }}>
                El auto-programador usará <strong>duración del partido + este descanso</strong> como hueco mínimo entre el inicio del partido anterior de una pareja y el siguiente.
              </p>
              <select
                value={tConfig.restMinutesBetweenMatches ?? 30}
                onChange={e => setTConfig({ ...tConfig, restMinutesBetweenMatches: parseInt(e.target.value) })}
                style={{ width: '100%', padding: '0.75rem', borderRadius: '0.625rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', cursor: 'pointer', boxSizing: 'border-box' }}
              >
                <option value={0}>Sin descanso obligatorio</option>
                <option value={15}>15 min</option>
                <option value={30}>30 min (recomendado)</option>
                <option value={45}>45 min</option>
                <option value={60}>60 min (1h)</option>
                <option value={90}>90 min</option>
                <option value={120}>120 min (2h)</option>
              </select>
            </div>

            {/* El americano no tiene cuadro: sin formato por categoría. */}
            {!esAmericanoT && (
            <div style={{ padding: '1rem', backgroundColor: '#F8FAFC', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
              <label style={{ display: 'block', marginBottom: '0.75rem', fontSize: '0.85rem', fontWeight: 800, color: '#334155' }}>
                Formato por categoría
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(cat => (
                  <div key={cat} className="tm-fmt-row">
                    <span className="tm-fmt-label">{cat}</span>
                    <select
                      value={tConfig.formatByCategory?.[cat] || 'eliminatoria'}
                      onChange={e => setTConfig({ ...tConfig, formatByCategory: { ...tConfig.formatByCategory, [cat]: e.target.value } })}
                      className="tm-fmt-select"
                    >
                      <option value="eliminatoria">Eliminatoria (cuadro)</option>
                      <option value="liguilla">Liguilla (todos contra todos)</option>
                      <option value="liguilla_ko">Liguilla + eliminatorias finales</option>
                    </select>
                  </div>
                ))}
              </div>

              {/* Sub-config para liguilla_ko */}
              {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).some(cat => tConfig.formatByCategory?.[cat] === 'liguilla_ko') && (
                <div style={{ marginTop: '0.85rem', padding: '0.75rem', borderRadius: '0.625rem', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A' }}>
                  <p style={{ margin: '0 0 0.5rem', fontSize: '0.75rem', fontWeight: 800, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Eliminatorias finales</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.78rem', color: '#1E293B', fontWeight: 600 }}>
                      Clasifican por categoría:
                      <select
                        value={tConfig.liguillaQualifyPerGroup ?? 2}
                        onChange={e => setTConfig({ ...tConfig, liguillaQualifyPerGroup: parseInt(e.target.value) })}
                        style={{ padding: '0.35rem 0.55rem', borderRadius: '0.4rem', border: '1.5px solid #FDE68A', fontSize: '0.78rem', backgroundColor: 'white', cursor: 'pointer' }}
                      >
                        <option value={2}>Top 2 (semifinales)</option>
                        <option value={4}>Top 4 (cuartos)</option>
                        <option value={8}>Top 8 (octavos)</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.78rem', color: '#1E293B', fontWeight: 600, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={!!tConfig.liguillaThirdPlace}
                        onChange={e => setTConfig({ ...tConfig, liguillaThirdPlace: e.target.checked })}
                        style={{ width: '16px', height: '16px', accentColor: '#D97706' }}
                      />
                      Incluir partido por el 3º y 4º puesto
                    </label>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* ── Pistas asignadas por categoría ── */}
            <div style={{ padding: '1rem', backgroundColor: '#F0F9FF', borderRadius: '0.75rem', border: '1px solid #BAE6FD' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#075985' }}>
                🏟️ Pistas asignadas por categoría
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#0369A1', lineHeight: 1.5 }}>
                Marca en qué pistas se podrá programar cada categoría (cuadro principal y consolación). Si no marcas ninguna, el auto-programador podrá usar cualquier pista del torneo.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(cat => {
                  const courtsAvailable = Array.from({ length: tConfig.courtsCount || 1 }, (_, i) => i + 1);
                  const mainAllowed = tConfig.courtsByCategory?.[cat]?.main || [];
                  const consAllowed = tConfig.courtsByCategory?.[cat]?.cons || [];
                  const toggleCourt = (kind, courtN) => {
                    const current = tConfig.courtsByCategory?.[cat]?.[kind] || [];
                    const next = current.includes(courtN) ? current.filter(c => c !== courtN) : [...current, courtN].sort((a, b) => a - b);
                    setTConfig({
                      ...tConfig,
                      courtsByCategory: {
                        ...tConfig.courtsByCategory,
                        [cat]: { ...(tConfig.courtsByCategory?.[cat] || {}), [kind]: next },
                      },
                    });
                  };
                  const renderRow = (kind, label, allowed) => (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span style={{ minWidth: '90px', fontSize: '0.78rem', color: '#0F172A', fontWeight: 700 }}>{label}</span>
                      {courtsAvailable.map(c => {
                        const checked = allowed.includes(c);
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => toggleCourt(kind, c)}
                            style={{ padding: '0.3rem 0.55rem', borderRadius: '0.4rem', border: `1.5px solid ${checked ? '#0EA5E9' : '#CBD5E1'}`, background: checked ? '#0EA5E9' : 'white', color: checked ? 'white' : '#475569', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer' }}
                            title={getCourtName(c)}
                          >
                            {getCourtName(c)}
                          </button>
                        );
                      })}
                      {allowed.length === 0 && (
                        <span style={{ fontSize: '0.7rem', color: '#94A3B8', fontStyle: 'italic' }}>(todas)</span>
                      )}
                    </div>
                  );
                  return (
                    <div key={cat} style={{ padding: '0.6rem 0.75rem', borderRadius: '0.5rem', background: 'white', border: '1px solid #BAE6FD', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <span style={{ fontWeight: 800, fontSize: '0.82rem', color: '#075985' }}>{cat}</span>
                      {renderRow('main', 'Principal', mainAllowed)}
                      {renderRow('cons', 'Consolación', consAllowed)}
                    </div>
                  );
                })}
              </div>
            </div>

            <div style={{ padding: '1rem', backgroundColor: '#FFF7ED', borderRadius: '0.75rem', border: '1px solid #FED7AA' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#9A3412' }}>
                Jugadores en dos categorías
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#C2410C', lineHeight: 1.5 }}>
                Nº máximo de partidos simultáneos para un jugador inscrito en dos categorías.
              </p>
              <select
                value={tConfig.dualCategoryMaxMatches ?? 1}
                onChange={e => setTConfig({ ...tConfig, dualCategoryMaxMatches: parseInt(e.target.value) })}
                style={{ width: '100%', padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #FED7AA', fontSize: '0.875rem', cursor: 'pointer', backgroundColor: 'white' }}
              >
                <option value={1}>1 — No puede coincidir con otro partido suyo</option>
                <option value={2}>2 — Puede jugar en ambas categorías a la vez</option>
              </select>
            </div>

            {/* ── Tipo de inscripción online (mixing, 7/12/2026) ── */}
            <div style={{ padding: '1rem', backgroundColor: '#EFF6FF', borderRadius: '0.75rem', border: '1px solid #BFDBFE' }}>
              <label htmlFor="tipo-inscripcion" style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#1E3A8A' }}>
                👥 Tipo de inscripción online
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#1D4ED8', lineHeight: 1.5 }}>
                <strong>Por parejas</strong>: cada pareja se apunta junta, como siempre. <strong>Individual (mixing)</strong>: cada jugador se apunta solo y tú formas las parejas en «🔀 Formar parejas». <strong>Americano</strong>: cada jugador se apunta solo y en cada ronda cambia de compañero y de rivales; gana quien más juegos sume.
              </p>
              <select
                id="tipo-inscripcion"
                data-tipo-inscripcion
                value={esAmericanoT ? 'americano' : (esIndividual ? 'individual' : 'parejas')}
                onChange={async e => {
                  const v = e.target.value;
                  // Con rondas del americano repartidas no se cambia el tipo
                  // (se quedarían sin verse); ni se pasa a americano con
                  // parejas o cuadro (el americano no los usa).
                  const conRondas = Object.values(tConfig.americano || {}).some(a => Array.isArray(a?.rondas) && a.rondas.length > 0);
                  if (esAmericanoT && v !== 'americano' && conRondas) {
                    toast('Este americano ya tiene rondas: para cambiar el tipo, primero borra las rondas en «🎾 Americano».', 'error', 8000);
                    return;
                  }
                  if (v === 'americano' && !esAmericanoT && (participants.length > 0 || Object.keys(rounds || {}).length > 0)) {
                    toast('Este torneo ya tiene parejas o cuadro. Para hacerlo americano, empieza con un torneo nuevo (o reinicia este).', 'error', 9000);
                    return;
                  }
                  // Los apuntados al americano no dijeron a qué horas no
                  // pueden: en el mixing o por parejas saldrían como que
                  // pueden a cualquier hora.
                  if (esAmericanoT && v !== 'americano' && sueltos.length > 0) {
                    const k = sueltos.length;
                    const ok = await confirmDialog(
                      `${k === 1 ? 'Hay 1 jugador apuntado' : `Hay ${k} jugadores apuntados`} al americano, sin decir a qué horas no ${k === 1 ? 'puede' : 'pueden'} jugar (en el americano no se pregunta). Si cambias el tipo, ${k === 1 ? 'saldrá' : 'saldrán'} como que ${k === 1 ? 'puede' : 'pueden'} a cualquier hora.\n\n¿Cambiar el tipo igualmente?`,
                      { title: 'Dejar de ser americano', okText: 'Cambiar el tipo' }
                    );
                    if (!ok) return;
                  }
                  // Las inscripciones de pareja (aún sin confirmar) no entran
                  // en el americano: cada jugador va por su cuenta.
                  if (v === 'americano' && !esAmericanoT && regsList.length > 0) {
                    const k = regsList.length;
                    const ok = await confirmDialog(
                      `${k === 1 ? 'Hay 1 inscripción de pareja' : `Hay ${k} inscripciones de pareja`}. En el americano no se usan: cada jugador se apunta solo y las parejas cambian cada ronda. Tendrás que añadir a esos jugadores en «🎾 Americano».\n\n¿Hacerlo americano igualmente?`,
                      { title: 'Pasar a americano', okText: 'Hacerlo americano' }
                    );
                    if (!ok) return;
                  }
                  setTConfig(prev => (v === 'americano'
                    // Sin horas «no puede» en el americano: tampoco máximo.
                    ? { ...prev, registrationMode: 'individual', mixingFormat: 'americano', maxUnavailableHours: null }
                    : { ...prev, registrationMode: v === 'individual' ? 'individual' : null, mixingFormat: null }));
                }}
                style={{ width: '100%', padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #BFDBFE', fontSize: '0.875rem', cursor: 'pointer', backgroundColor: 'white', color: '#0F172A' }}
              >
                <option value="parejas">Por parejas</option>
                <option value="individual">Individual (mixing): cada jugador se apunta solo y el club forma las parejas</option>
                <option value="americano">Americano: cada jugador se apunta solo y las parejas cambian cada ronda</option>
              </select>
              {esIndividual && !esAmericanoT && (
                <p style={{ margin: '0.6rem 0 0', fontSize: '0.75rem', color: '#1E3A8A', lineHeight: 1.5 }}>
                  Cada jugador deja su nombre, correo, teléfono y las horas en las que no puede. Si hay cuota, es por jugador y se paga en el club: la pasarela con tarjeta cobra por pareja.
                </p>
              )}
              {esAmericanoT && (
                <p data-aviso-americano style={{ margin: '0.6rem 0 0', fontSize: '0.75rem', color: '#1E3A8A', lineHeight: 1.5 }}>
                  Cada jugador deja su nombre, correo y teléfono (no se piden horas «no puede»). Después, en la inscripción, en «🎾 Americano» eliges el día, la hora, las pistas y las rondas, se reparten las rondas y se apuntan los resultados. Si hay cuota, es por jugador y se paga en el club.
                </p>
              )}
            </div>

            {/* ── Máximo de horas «no puede» (7/12/2026) ── (no en el americano) */}
            {!esAmericanoT && (
            <div style={{ padding: '1rem', backgroundColor: '#FEF2F2', borderRadius: '0.75rem', border: '1px solid #FECACA' }}>
              <label htmlFor="max-horas-no-puede" style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#991B1B' }}>
                ⛔ Máximo de horas «no puede»
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#B91C1C', lineHeight: 1.5 }}>
                Si una pareja (o un jugador, en la inscripción individual) marca más horas en las que no puede jugar, no podrá inscribirse online. Déjalo vacío para no poner límite.
              </p>
              <input
                id="max-horas-no-puede"
                type="number" min="1" max="9999" step="1" inputMode="numeric"
                placeholder="Sin límite"
                value={tConfig.maxUnavailableHours ?? ''}
                onChange={e => {
                  // Entero de 1 a 9999 (lo mismo que acepta la base de datos);
                  // vacío o fuera de rango = sin límite.
                  const v = parseInt(e.target.value, 10);
                  setTConfig({ ...tConfig, maxUnavailableHours: Number.isFinite(v) && v >= 1 && v <= 9999 ? v : null });
                }}
                style={{ width: '100%', padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #FECACA', fontSize: '0.875rem', backgroundColor: 'white', color: '#0F172A', boxSizing: 'border-box' }}
              />
            </div>
            )}

            {/* ── Regalo por inscripción ── */}
            <div style={{ padding: '1rem', backgroundColor: '#F0F9FF', borderRadius: '0.75rem', border: '1px solid #BAE6FD' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#075985' }}>
                🎁 Regalo por inscripción
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#0369A1', lineHeight: 1.5 }}>
                Si eliges <strong>Camiseta</strong>, los jugadores tendrán que indicar su talla (XS-XXL) al inscribirse.
              </p>
              <select
                value={tConfig.gift || 'none'}
                onChange={e => setTConfig({ ...tConfig, gift: e.target.value })}
                style={{ width: '100%', padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #BAE6FD', fontSize: '0.875rem', cursor: 'pointer', backgroundColor: 'white', color: '#0F172A' }}
              >
                <option value="none">Ninguno</option>
                <option value="shirt">Camiseta</option>
                <option value="material">Material deportivo</option>
              </select>
            </div>

            {/* ── Pago online de inscripción ── */}
            <div style={{ padding: '1rem', backgroundColor: '#F0FDF4', borderRadius: '0.75rem', border: '1px solid #BBF7D0' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 800, color: '#166534', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!tConfig.registrationFeeEnabled}
                  onChange={e => setTConfig({ ...tConfig, registrationFeeEnabled: e.target.checked })}
                  style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#16A34A' }}
                />
                💳 Cobrar inscripción online
              </label>
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#15803D', lineHeight: 1.5 }}>
                Mostrará a los jugadores el importe a pagar al inscribirse. La pasarela automática se conectará en una entrega aparte; mientras tanto el admin marca el pago como recibido a mano desde "Inscripciones".
              </p>
              {tConfig.registrationFeeEnabled && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
                    <input
                      type="number" min="0" step="0.5"
                      placeholder="Importe"
                      value={tConfig.registrationFeeAmount ?? ''}
                      onChange={e => setTConfig({ ...tConfig, registrationFeeAmount: e.target.value === '' ? null : parseFloat(e.target.value) })}
                      style={{ flex: 1, padding: '0.6rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #BBF7D0', fontSize: '0.875rem', backgroundColor: 'white', color: '#0F172A', boxSizing: 'border-box' }}
                    />
                    <select
                      value={tConfig.registrationFeeCurrency || 'EUR'}
                      onChange={e => setTConfig({ ...tConfig, registrationFeeCurrency: e.target.value })}
                      style={{ width: '90px', padding: '0.6rem 0.5rem', borderRadius: '0.625rem', border: '1.5px solid #BBF7D0', fontSize: '0.875rem', backgroundColor: 'white', cursor: 'pointer' }}
                    >
                      <option value="EUR">EUR €</option>
                    </select>
                  </div>
                  {/* Con cuota activa el pago siempre es obligatorio: la inscripción
                      queda pendiente hasta que se confirma (tarjeta o en el club).
                      El antiguo interruptor registrationFeeRequired no lo leía nadie. */}
                </div>
              )}
            </div>

          </div>

          <button onClick={() => setPhase('setup')}
            disabled={!tConfig.name.trim()} style={{ width: '100%', padding: '0.875rem', borderRadius: '0.75rem', border: 'none', backgroundColor: tConfig.name.trim() ? '#0F172A' : '#94A3B8', color: 'white', fontWeight: 700, fontSize: '1rem', cursor: tConfig.name.trim() ? 'pointer' : 'not-allowed', transition: 'background-color 0.2s' }}>
            Guardar Configuración y Continuar
          </button>
        </div>
      </div>
    );
  }

  // ── Lista de jugadores por categoría (botón "👥 Jugadores") ──────────────
  // Sale de la lista de parejas del torneo (participants); los teléfonos, de
  // su inscripción online si la tienen (las añadidas a mano no traen).
  const abrirJugadores = async () => {
    setShowJugadores(true);
    if (!publishedId) { setJugadoresRegs([]); return; }
    const { data, error } = await supabase.from('tournament_registrations')
      .select('id, player1_name, player2_name, player1_phone, player2_phone')
      .eq('tournament_id', publishedId);
    if (error) console.warn('No se pudieron leer los teléfonos:', error.message);
    setJugadoresRegs(data || []);
  };
  const listaJugadores = () => {
    const cats = (tConfig.categories || '').split(',').map(s => s.trim()).filter(Boolean);
    participants.forEach(p => catsOf(p).forEach(c => { if (!cats.some(x => sameCat(x, c))) cats.push(c); }));
    const regPorId = Object.fromEntries((jugadoresRegs || []).map(r => [String(r.id), r]));
    return cats.map(cat => ({
      cat,
      parejas: participants
        .filter(p => playsInCat(p, cat))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'))
        .map(p => {
          const reg = regPorId[String(p.id)];
          const [j1 = '', ...resto] = jugadoresDe(p);
          return {
            id: p.id,
            j1: reg?.player1_name || j1,
            j2: reg?.player2_name || resto.join(' y '),
            t1: (reg?.player1_phone || '').trim(),
            t2: (reg?.player2_phone || '').trim(),
          };
        }),
    })).filter(g => g.parejas.length > 0);
  };
  const descargarJugadoresPdf = async () => {
    // Antes del PDF: si otro dispositivo ha cambiado el torneo (p. ej. un
    // nombre), esta pantalla está desactualizada; se pide cargar lo último.
    const alDia = await comprobarAlDia();
    if (alDia === false) { avisarNoHecho('descargado el PDF'); return; }
    if (alDia && alDia.data) { marcarConflicto(MENSAJE_CAMBIOS_FUERA); avisarNoHecho('descargado el PDF', 'fuera'); return; }
    try {
      const grupos = listaJugadores();
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const mX = 12;
      const usable = pageW - 2 * mX;
      const totalParejas = grupos.reduce((n, g) => n + g.parejas.length, 0);
      let y = 0;
      const cabecera = () => {
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15); pdf.setTextColor(15, 23, 42);
        // Un nombre de torneo largo, más pequeño (hasta 10 puntos) y, si ni
        // así cabe, cortado: nunca hasta el borde de la hoja.
        for (let pt = 15; pt > 10 && pdf.getTextWidth(tConfig.name || 'Torneo') > usable; pt -= 0.5) pdf.setFontSize(pt - 0.5);
        pdf.text(pdf.splitTextToSize(tConfig.name || 'Torneo', usable)[0], mX, 13);
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.setTextColor(100, 116, 139);
        pdf.text(`Jugadores por categoría · ${totalParejas} pareja${totalParejas === 1 ? '' : 's'} · ${totalParejas * 2} jugadores`, mX, 18.5);
        y = 25;
      };
      // Nada en los últimos 16 mm: muchas impresoras no los imprimen. Devuelve
      // true si ha empezado hoja nueva.
      const salto = (alto) => {
        if (y + alto <= pageH - 16) return false;
        pdf.addPage();
        cabecera();
        return true;
      };
      // Banda de la categoría; en la hoja siguiente, «(cont.)».
      const bandaCategoria = (g, cont = false) => {
        pdf.setFillColor(15, 23, 42); pdf.rect(mX, y, usable, 8, 'F');
        pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11);
        pdf.text(`${g.cat}${cont ? ' (cont.)' : ''}  -  ${g.parejas.length} pareja${g.parejas.length === 1 ? '' : 's'}`, mX + 2.5, y + 5.5);
        y += 10;
      };
      cabecera();
      grupos.forEach(g => {
        // La banda (10 mm) nunca sola al pie: con su primera pareja (11 mm).
        salto(21);
        bandaCategoria(g);
        g.parejas.forEach((p, i) => {
          if (salto(11)) bandaCategoria(g, true);
          if (i % 2 === 0) { pdf.setFillColor(248, 250, 252); pdf.rect(mX, y - 1, usable, 10, 'F'); }
          pdf.setTextColor(100, 116, 139); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
          pdf.text(`${i + 1}.`, mX + 1.5, y + 3.5);
          pdf.setTextColor(15, 23, 42); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
          pdf.text(pdf.splitTextToSize(p.j1 || '-', 105)[0], mX + 10, y + 3.5);
          pdf.text(pdf.splitTextToSize(p.j2 || '-', 105)[0], mX + 10, y + 8);
          pdf.setTextColor(71, 85, 105); pdf.setFontSize(9);
          if (p.t1) pdf.text(p.t1, mX + 125, y + 3.5);
          if (p.t2) pdf.text(p.t2, mX + 125, y + 8);
          y += 11;
        });
        y += 3;
      });
      const nombre = (tConfig.name || 'Torneo').replace(/[^\wÀ-ſ-]+/g, '_');
      await descargarBlob(pdf.output('blob'), `Jugadores_${nombre}.pdf`);
    } catch (e) {
      console.error('PDF de jugadores:', e);
      toast('No se pudo generar el PDF de jugadores: ' + (e.message || e), 'error');
    }
  };
  const renderModalJugadores = () => {
    if (!showJugadores) return null;
    const grupos = listaJugadores();
    const total = grupos.reduce((n, g) => n + g.parejas.length, 0);
    return (
      <div onClick={() => setShowJugadores(false)} className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}>
        <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '760px', marginTop: '2rem', marginBottom: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
          <div style={{ padding: '1.1rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0F172A' }}>👥 Jugadores por categoría · {tConfig.name}</h3>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: '#64748B' }}>{total} pareja{total === 1 ? '' : 's'} · {total * 2} jugadores</p>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button onClick={descargarJugadoresPdf} disabled={total === 0} style={{ padding: '0.55rem 1rem', borderRadius: '0.5rem', border: 'none', backgroundColor: total === 0 ? '#CBD5E1' : '#DC2626', color: 'white', fontWeight: 800, cursor: total === 0 ? 'not-allowed' : 'pointer', fontSize: '0.85rem' }}>
                ⬇ Descargar PDF
              </button>
              <button onClick={() => setShowJugadores(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
            </div>
          </div>
          <div style={{ padding: '1rem 1.5rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {grupos.length === 0 && <p style={{ color: '#94A3B8', fontSize: '0.9rem', margin: 0 }}>Todavía no hay parejas en el torneo.</p>}
            {grupos.map(g => (
              <div key={g.cat} style={{ border: '1px solid #E2E8F0', borderRadius: '0.75rem', overflow: 'hidden' }}>
                <div style={{ background: '#0F172A', color: 'white', padding: '0.55rem 0.9rem', fontWeight: 800, fontSize: '0.9rem' }}>
                  {g.cat} <span style={{ fontWeight: 600, color: '#94A3B8', fontSize: '0.8rem' }}>· {g.parejas.length} pareja{g.parejas.length === 1 ? '' : 's'}</span>
                </div>
                {g.parejas.map((p, i) => (
                  <div key={p.id} style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '0.5rem 0.9rem', background: i % 2 === 0 ? '#F8FAFC' : 'white', fontSize: '0.85rem' }}>
                    <span style={{ color: '#94A3B8', fontWeight: 800, minWidth: '1.6rem' }}>{i + 1}.</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: '#0F172A', fontWeight: 600 }}>{p.j1 || '—'}</div>
                      <div style={{ color: '#0F172A', fontWeight: 600 }}>{p.j2 || '—'}</div>
                    </div>
                    <div style={{ color: '#475569', fontSize: '0.8rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div>{p.t1 || ''}</div>
                      <div>{p.t2 || ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  // Mapa de disponibilidad en tiempo real: se usa en la inscripción y en la
  // zona de cuadros (lo pidió el club el 12/11/2026).
  const renderMapaDisponibilidad = () => (
    <>
      <style>{`@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }`}</style>
            {/* ── Availability Heatmap ── */}
            <div style={{ marginBottom: '1.5rem' }}>
              <button
                onClick={() => setShowAvailability(!showAvailability)}
                style={{
                  width: '100%', padding: '0.875rem 1rem', borderRadius: '0.75rem',
                  border: '1.5px solid #C4B5FD', backgroundColor: showAvailability ? '#7C3AED' : '#F5F3FF',
                  color: showAvailability ? 'white' : '#6D28D9', fontWeight: 800, fontSize: '0.9rem',
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                  transition: 'all 0.2s', boxShadow: showAvailability ? '0 4px 12px rgba(124,58,237,0.3)' : 'none'
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>
                </svg>
                📊 {showAvailability ? 'Ocultar' : 'Ver'} Disponibilidad en Tiempo Real
                {publishedId && showAvailability && (
                  <span style={{ marginLeft: '0.5rem', width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#22C55E', display: 'inline-block', animation: 'pulse 2s infinite' }} />
                )}
              </button>
  
              {showAvailability && (
                <div style={{ marginTop: '1rem', backgroundColor: 'white', border: '1.5px solid #C4B5FD', borderRadius: '1rem', overflow: 'hidden', boxShadow: '0 4px 12px rgba(124,58,237,0.08)' }}>
                  {/* Header */}
                  <div style={{ padding: '1rem 1.25rem', background: 'linear-gradient(135deg, #7C3AED 0%, #6D28D9 100%)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div>
                      <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: 'white' }}>
                        Mapa de Disponibilidad
                      </h4>
                      <p style={{ margin: '0.15rem 0 0', fontSize: '0.72rem', color: 'rgba(255,255,255,0.75)', fontWeight: 600 }}>
                        {participants.length} parejas inscritas · Horas bloqueadas por slot
                        {publishedId && ' · En vivo'}
                      </p>
                    </div>
                    <select
                      value={availabilityCategory}
                      onChange={e => setAvailabilityCategory(e.target.value)}
                      style={{ padding: '0.4rem 0.75rem', borderRadius: '0.5rem', border: 'none', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer', backgroundColor: 'rgba(255,255,255,0.9)', color: '#6D28D9' }}
                    >
                      <option value="">Todas las categorías</option>
                      {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(c => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
  
                  {/* Legend */}
                  <div style={{ padding: '0.75rem 1.25rem', backgroundColor: '#FAFAF9', borderBottom: '1px solid #E2E8F0', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.72rem', fontWeight: 600, color: '#64748B' }}>
                    {[
                      { bg: '#DCFCE7', border: '#86EFAC', label: '0 bloqueadas' },
                      { bg: '#FEF9C3', border: '#FDE047', label: '≤25%' },
                      { bg: '#FED7AA', border: '#FB923C', label: '≤50%' },
                      { bg: '#FECACA', border: '#F87171', label: '>50%' },
                    ].map(item => (
                      <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                        <div style={{ width: '14px', height: '14px', borderRadius: '3px', backgroundColor: item.bg, border: `1px solid ${item.border}` }} />
                        {item.label}
                      </div>
                    ))}
                    <span style={{ color: '#475569', fontWeight: 700, marginLeft: '0.5rem' }}>Pistas (cuadraditos, una por pista):</span>
                    {[
                      { c: '#22C55E', label: 'libre' },
                      { c: '#EF4444', label: 'partido' },
                      { c: '#64748B', label: 'reserva / entreno' },
                      { c: '#CBD5E1', label: 'cerrada' },
                    ].map(item => (
                      <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                        <div style={{ width: '9px', height: '9px', borderRadius: '2px', backgroundColor: item.c }} />
                        {item.label}
                      </div>
                    ))}
                  </div>
  
                  {/* Grid */}
                  <div style={{ padding: '1rem', overflowX: 'auto' }}>
                    {(() => {
                      const filteredP = availabilityCategory
                        ? participants.filter(p => p.category === availabilityCategory)
                        : participants;
                      const totalP = filteredP.length;
  
                      // Pasada la medianoche (24:00) cuenta quien no puede a las 23:00, como en el programador.
                      const marcasDe = (slot) => {
                        const [d, h] = String(slot).split(' ');
                        return aMinutos(h) >= 24 * 60 ? [slot, `${d} 23:00`] : [slot];
                      };
                      const getBlockedCount = (slot) => {
                        const marcas = marcasDe(slot);
                        return filteredP.filter(p => p.prefRules?.some(r => marcas.some(s => r.slots?.includes(s)))).length;
                      };

                      const getBlockedNames = (slot) => {
                        const marcas = marcasDe(slot);
                        return filteredP.filter(p => p.prefRules?.some(r => marcas.some(s => r.slots?.includes(s)))).map(p => p.name);
                      };
  
                      // Estado de cada pista del torneo en esa hora (lo pidió el
                      // club: ver también las pistas). Partido del torneo (con su
                      // duración real), reserva/entreno del club, cerrada (hora
                      // de apertura de la pista) o libre. Los bloqueos del admin
                      // no ocupan: son pistas guardadas para el torneo.
                      const totalPistas = tConfig.courtsCount || 1;
                      const durCatMapa = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
                      const partidosPorDia = {};
                      [[rounds, false], [consRounds, true]].forEach(([obj, cons]) => Object.entries(obj || {}).forEach(([ct, rs]) => (rs || []).forEach(r => (r || []).forEach(m => {
                        const t = parsearTiempo(m?.time);
                        if (!t) return;
                        const ini = aMinutos(t.hora);
                        (partidosPorDia[t.dia] = partidosPorDia[t.dia] || []).push({ pista: t.pista, ini, fin: ini + durCatMapa(ct), texto: `${ct}${cons ? ' (consolación)' : ''}: ${m.p1?.name || '?'} vs ${m.p2?.name || '?'}` });
                      }))));
                      const estadoPistas = (day, hour) => {
                        const h = aMinutos(hour);
                        return Array.from({ length: totalPistas }, (_, i) => {
                          const c = i + 1;
                          const abre = tConfig.courtStartHours?.[c] || tConfig.courtStartHours?.[String(c)];
                          if (abre && hour < abre) return { c, estado: 'cerrada', texto: `abre a las ${abre}` };
                          const p = (partidosPorDia[day] || []).find(x => x.pista === c && x.ini < h + 60 && h < x.fin);
                          if (p) {
                            const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
                            const rango = `${hm(p.ini)}–${hm(p.fin)}`;
                            // Un partido de 90 min ocupa también la hora siguiente: ahí no se repite
                            // el partido, se avisa de que la pista sigue ocupada por él.
                            if (p.ini < h) return { c, estado: 'sigue', texto: `Ocupada hasta las ${hm(p.fin)} (sigue el partido de las ${hm(p.ini)}: ${p.texto})`, corto: `↳ Sigue el partido de las ${hm(p.ini)} (hasta ${hm(p.fin)})` };
                            return { c, estado: 'partido', texto: `${rango} · ${p.texto}`, corto: `${rango} · ${p.texto}` };
                          }
                          if (externalBookings[`${day} ${hour}`]?.has(c)) return { c, estado: 'club', texto: 'reserva o entreno del club' };
                          return { c, estado: 'libre', texto: 'libre' };
                        });
                      };
                      const colorPista = { libre: '#22C55E', partido: '#EF4444', sigue: '#FCA5A5', club: '#64748B', cerrada: '#CBD5E1' };

                      const getColor = (blocked) => {
                        if (blocked === 0) return { bg: '#DCFCE7', border: '#86EFAC', text: '#16A34A' };
                        const pct = totalP > 0 ? blocked / totalP : 0;
                        if (pct <= 0.25) return { bg: '#FEF9C3', border: '#FDE047', text: '#A16207' };
                        if (pct <= 0.50) return { bg: '#FED7AA', border: '#FB923C', text: '#C2410C' };
                        return { bg: '#FECACA', border: '#F87171', text: '#DC2626' };
                      };
  
                      if (activeDays.length === 0) {
                        return <p style={{ textAlign: 'center', color: '#94A3B8', fontSize: '0.85rem', padding: '2rem' }}>Configura las fechas del torneo para ver el mapa de disponibilidad.</p>;
                      }

                      // Selector de vista: resumen de todos los días o un día pista por pista.
                      const diaPistas = activeDays.includes(mapaDia) ? mapaDia : activeDays[0];
                      const botonVista = (v, txt) => (
                        <button type="button" onClick={() => setMapaVista(v)} style={{ padding: '0.4rem 0.8rem', borderRadius: '999px', border: `1.5px solid ${mapaVista === v ? '#6D28D9' : '#C4B5FD'}`, background: mapaVista === v ? '#6D28D9' : 'white', color: mapaVista === v ? 'white' : '#6D28D9', fontWeight: 800, fontSize: '0.78rem', cursor: 'pointer' }}>{txt}</button>
                      );
                      const selectorVista = (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                          {botonVista('resumen', '📅 Todos los días')}
                          {botonVista('pistas', '🎾 Pista por pista')}
                          {mapaVista === 'pistas' && (
                            <span style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginLeft: '0.5rem' }}>
                              {activeDays.map(d => (
                                <button key={d} type="button" onClick={() => setMapaDia(d)} style={{ padding: '0.35rem 0.7rem', borderRadius: '999px', border: `1.5px solid ${diaPistas === d ? '#1B3A6E' : '#CBD5E1'}`, background: diaPistas === d ? '#1B3A6E' : 'white', color: diaPistas === d ? 'white' : '#475569', fontWeight: 700, fontSize: '0.76rem', cursor: 'pointer' }}>{d}</button>
                              ))}
                            </span>
                          )}
                        </div>
                      );

                      if (mapaVista === 'pistas') {
                        const fondoPista = { libre: '#F0FDF4', partido: '#FEE2E2', sigue: '#FFF5F5', club: '#F1F5F9', cerrada: '#F8FAFC' };
                        const bordePista = { libre: '#BBF7D0', partido: '#FECACA', sigue: '#FECACA', club: '#CBD5E1', cerrada: '#E2E8F0' };
                        const textoPista = { libre: '#15803D', partido: '#B91C1C', sigue: '#DC2626', club: '#475569', cerrada: '#94A3B8' };
                        // Más las horas de un día alargado (endHourByDay), p. ej. las 24:00.
                        const horasDia = [...new Set([...getHoursForDay(diaPistas), ...horasDeInicio(tConfig, diaPistas, activeDays.indexOf(diaPistas))])];
                        return (
                          <>
                            {selectorVista}
                            <table className="tm-tabla-horas" style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.74rem' }}>
                              <thead>
                                <tr style={{ backgroundColor: '#F8FAFC' }}>
                                  <th style={{ padding: '0.5rem 0.6rem', color: '#64748B', fontWeight: 700, textAlign: 'right', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>Hora</th>
                                  <th style={{ padding: '0.5rem 0.6rem', color: '#64748B', fontWeight: 700, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>No pueden</th>
                                  {Array.from({ length: totalPistas }, (_, i) => i + 1).map(c => (
                                    <th key={c} style={{ padding: '0.5rem 0.6rem', color: '#0F172A', fontWeight: 800, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', minWidth: '130px' }}>{getCourtName(c)}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {horasDia.map(hour => {
                                  const slot = `${diaPistas} ${hour}`;
                                  const blocked = getBlockedCount(slot);
                                  const color = getColor(blocked);
                                  const nombres = blocked > 0 ? getBlockedNames(slot) : [];
                                  return (
                                    <tr key={hour}>
                                      <td style={{ padding: '0.4rem 0.6rem', textAlign: 'right', fontWeight: 700, color: '#475569', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>{hour}</td>
                                      <td title={nombres.length ? `No pueden:\n${nombres.join('\n')}` : 'Pueden todas'} style={{ padding: '0.3rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', textAlign: 'center' }}>
                                        <span style={{ display: 'inline-block', minWidth: '2rem', padding: '0.2rem 0.4rem', borderRadius: '0.35rem', background: color.bg, border: `1px solid ${color.border}`, color: color.text, fontWeight: 800, cursor: nombres.length ? 'help' : 'default' }}>{blocked}</span>
                                      </td>
                                      {estadoPistas(diaPistas, hour).map(p => (
                                        <td key={p.c} style={{ padding: '0.25rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0' }}>
                                          <div title={p.texto} style={{ minHeight: '30px', borderRadius: '0.4rem', background: fondoPista[p.estado], border: `1.5px ${p.estado === 'sigue' ? 'dashed' : 'solid'} ${bordePista[p.estado]}`, color: textoPista[p.estado], fontWeight: p.estado === 'sigue' ? 600 : 700, fontStyle: p.estado === 'sigue' ? 'italic' : 'normal', fontSize: '0.7rem', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '0.2rem 0.35rem', lineHeight: 1.25 }}>
                                            {p.estado === 'libre' ? 'Libre' : p.estado === 'club' ? '🔒 Reserva / entreno' : p.estado === 'cerrada' ? `Cerrada (${p.texto})` : p.corto}
                                          </div>
                                        </td>
                                      ))}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </>
                        );
                      }

                      return (
                        <>
                          {selectorVista}
                          <table className="tm-grid-horas" style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.72rem', userSelect: 'none' }}>
                            <thead>
                              <tr style={{ backgroundColor: '#F8FAFC' }}>
                                <th style={{ padding: '0.5rem 0.6rem', color: '#94A3B8', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '48px', position: 'sticky', left: 0, backgroundColor: '#F8FAFC', zIndex: 1 }}>Hora</th>
                                {activeDays.map(day => (
                                  <th key={day} style={{ padding: '0.5rem 0.4rem', color: '#0F172A', fontWeight: 700, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '72px' }}>
                                    {day}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {allGridHours.map((hour, hIdx) => {
                                const courtsAvail = getAvailableCourtsForHour(hour, tConfig.courtsCount, tConfig.courtStartHours);
                                return (
                                  <tr key={hour} style={{ backgroundColor: hIdx % 2 === 0 ? 'white' : '#FAFAFB' }}>
                                    <td style={{ padding: '0.15rem 0.6rem', color: '#64748B', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', position: 'sticky', left: 0, backgroundColor: hIdx % 2 === 0 ? 'white' : '#FAFAFB', zIndex: 1 }}>
                                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.3rem' }}>
                                        {hour}
                                        <span style={{ fontSize: '0.6rem', color: '#94A3B8', fontWeight: 500 }}>({courtsAvail}p)</span>
                                      </div>
                                    </td>
                                    {activeDays.map(day => {
                                      const isValid = getHoursForDay(day).includes(hour);
                                      const slot = `${day} ${hour}`;
                                      const blocked = isValid ? getBlockedCount(slot) : 0;
                                      const color = isValid ? getColor(blocked) : { bg: '#F1F5F9', border: '#E2E8F0', text: '#CBD5E1' };
                                      const isHovered = hoveredSlot === slot;
                                      const blockedNames = isHovered ? getBlockedNames(slot) : [];
                                      const pistas = isValid ? estadoPistas(day, hour) : [];
                                      const libres = pistas.filter(p => p.estado === 'libre').length;

                                      return (
                                        <td key={day} style={{ padding: '0.15rem 0.3rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', position: 'relative' }}>
                                          <div
                                            onMouseEnter={isValid ? () => setHoveredSlot(slot) : undefined}
                                            onMouseLeave={() => setHoveredSlot(null)}
                                            style={{
                                              height: '38px',
                                              borderRadius: '4px',
                                              backgroundColor: color.bg,
                                              border: `1px solid ${color.border}`,
                                              display: 'flex',
                                              flexDirection: 'column',
                                              alignItems: 'center',
                                              justifyContent: 'center',
                                              gap: '3px',
                                              cursor: isValid ? 'help' : 'default',
                                              transition: 'all 0.1s',
                                              transform: isHovered ? 'scale(1.05)' : 'scale(1)',
                                            }}
                                          >
                                            {isValid && totalP > 0 && (
                                              <span style={{ fontSize: '0.68rem', fontWeight: 800, color: color.text, lineHeight: 1 }}>
                                                {blocked}
                                              </span>
                                            )}
                                            {isValid && (
                                              <span title={`${libres} de ${totalPistas} pistas libres`} style={{ display: 'flex', gap: '2px' }}>
                                                {pistas.map(p => (
                                                  <span key={p.c} style={{ width: '7px', height: '7px', borderRadius: '2px', backgroundColor: colorPista[p.estado] }} />
                                                ))}
                                              </span>
                                            )}
                                          </div>
                                          {/* Tooltip: parejas que no pueden y estado de cada pista */}
                                          {isHovered && isValid && (
                                            <div style={{
                                              position: 'absolute', bottom: '100%', left: '50%', transform: 'translateX(-50%)',
                                              backgroundColor: '#1E293B', color: 'white', padding: '0.5rem 0.75rem',
                                              borderRadius: '0.5rem', fontSize: '0.7rem', fontWeight: 600,
                                              whiteSpace: 'nowrap', zIndex: 10, boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
                                              pointerEvents: 'none', marginBottom: '4px'
                                            }}>
                                              <div style={{ marginBottom: '0.25rem', color: '#86EFAC', fontWeight: 700 }}>
                                                {slot} · {libres} de {totalPistas} pista{totalPistas !== 1 ? 's' : ''} libre{libres !== 1 ? 's' : ''}
                                              </div>
                                              {pistas.map(p => (
                                                <div key={p.c} style={{ color: '#CBD5E1', fontSize: '0.65rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                                  <span style={{ width: '7px', height: '7px', borderRadius: '2px', backgroundColor: colorPista[p.estado], display: 'inline-block' }} />
                                                  {getCourtName(p.c)}: {p.texto}
                                                </div>
                                              ))}
                                              {blocked > 0 && (
                                                <>
                                                  <div style={{ margin: '0.4rem 0 0.25rem', color: '#F87171', fontWeight: 700 }}>
                                                    {blocked} pareja{blocked !== 1 ? 's' : ''} no disponible{blocked !== 1 ? 's' : ''}:
                                                  </div>
                                                  {blockedNames.map((name, i) => (
                                                    <div key={i} style={{ color: '#CBD5E1', fontSize: '0.65rem' }}>• {name}</div>
                                                  ))}
                                                </>
                                              )}
                                            </div>
                                          )}
                                        </td>
                                      );
                                    })}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
  
                          {/* Court availability summary */}
                          {tConfig.courtsCount >= 2 && Object.keys(tConfig.courtStartHours || {}).length > 0 && (
                            <div style={{ marginTop: '0.75rem', padding: '0.75rem 1rem', backgroundColor: '#FFFAF0', borderRadius: '0.625rem', border: '1px solid #FED7AA' }}>
                              <p style={{ margin: '0 0 0.4rem', fontSize: '0.75rem', fontWeight: 800, color: '#9A3412' }}>🕐 Pistas disponibles por hora:</p>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                                {(() => {
                                  // Group hours by court count
                                  const groups = {};
                                  allGridHours.forEach(h => {
                                    const courts = getAvailableCourtsForHour(h, tConfig.courtsCount, tConfig.courtStartHours);
                                    if (!groups[courts]) groups[courts] = [];
                                    groups[courts].push(h);
                                  });
                                  return Object.entries(groups).map(([count, hours]) => (
                                    <span key={count} style={{ fontSize: '0.72rem', fontWeight: 700, color: '#C2410C', backgroundColor: '#FFF7ED', padding: '0.2rem 0.6rem', borderRadius: '2rem', border: '1px solid #FED7AA' }}>
                                      {hours[0]}–{hours[hours.length - 1]}: {count} pista{count > 1 ? 's' : ''}
                                    </span>
                                  ));
                                })()}
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
    </>
  );

  if (phase === 'setup') {
    return (
      <div onMouseUp={() => setGridDragging(false)}>
      {bannerConflicto}
      <style>{`
        .tm-header-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
        .tm-header-info { flex: 1; min-width: 0; }
        .tm-btn-group { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: flex-start; flex-shrink: 0; }
        .tm-section-header { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 1rem; }
        .tm-add-form { display: flex; gap: 0.75rem; flex-wrap: wrap; }
        .tm-add-form input { flex: 2; min-width: 160px; }
        .tm-add-form select { flex: 1; min-width: 110px; }
        .tm-deadline-row { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; }
        .tm-deadline-row input { flex: 1; min-width: 130px; }
        @media (max-width: 480px) {
          .tm-btn-group button { font-size: 0.75rem !important; padding: 0.5rem 0.65rem !important; }
        }
      `}</style>

      {/* ── Editar pareja modal ── */}
      {editingParticipant && (() => {
        const nameParts = editingParticipant.name.split(' y ');
        const p1 = nameParts[0]?.trim() || 'Jugador 1';
        const p2 = nameParts.slice(1).join(' y ').trim() || 'Jugador 2';
        return (
          <div
            className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}
            onMouseUp={() => setGridDragging(false)}
          >
            <div className="tm-modal-box" style={{ backgroundColor: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '680px', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)', marginTop: '1rem', marginBottom: '1rem' }}>
              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0' }}>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0F172A' }}>Editar pareja</h3>
                <button onClick={() => { setEditingParticipant(null); setGridBlockedSlots(new Set()); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.25rem', lineHeight: 1, padding: '0.25rem' }}>✕</button>
              </div>

              <div style={{ padding: '1.25rem 1.5rem' }}>
                {/* Players */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
                  {[{ label: 'Jugador 1', name: p1, k: 'j1' }, { label: 'Jugador 2', name: p2, k: 'j2' }].map(({ label, name, k }) => (
                    <div key={label} style={{ border: '1.5px solid #E2E8F0', borderRadius: '0.875rem', padding: '1rem' }}>
                      <p style={{ margin: '0 0 0.35rem', fontSize: '0.7rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</p>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'linear-gradient(135deg,#16A34A,#059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: 800, fontSize: '1rem', flexShrink: 0 }}>
                          {(nombresEdit[k] || name).charAt(0).toUpperCase()}
                        </div>
                        <input
                          type="text"
                          value={nombresEdit[k]}
                          onChange={e => setNombresEdit(prev => ({ ...prev, [k]: e.target.value }))}
                          placeholder={name}
                          style={{ flex: 1, minWidth: 0, padding: '0.45rem 0.6rem', border: '1.5px solid #CBD5E1', borderRadius: '0.5rem', fontWeight: 700, color: '#0F172A', fontSize: '0.9rem' }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                {`${toTitleCase(nombresEdit.j1 || '').trim()} y ${toTitleCase(nombresEdit.j2 || '').trim()}` !== editingParticipant.name && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', marginTop: '-0.5rem', marginBottom: '1.25rem', padding: '0.6rem 0.8rem', background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: '0.6rem' }}>
                    <span style={{ fontSize: '0.8rem', color: '#166534', fontWeight: 600 }}>
                      Nuevo nombre: <strong>{toTitleCase(nombresEdit.j1 || '').trim() || '?'} y {toTitleCase(nombresEdit.j2 || '').trim() || '?'}</strong> (se cambia en la lista, en el cuadro y en su inscripción)
                    </span>
                    <button type="button" onClick={guardarNombresPareja} style={{ padding: '0.45rem 0.9rem', borderRadius: '0.5rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer' }}>
                      Guardar nombres
                    </button>
                  </div>
                )}

                {/* Jugador que juega también en otra categoría con OTRA pareja */}
                {(() => {
                  const ep = editingParticipant;
                  const vinculadas = vinculadasDe(ep);
                  const misJugadores = jugadoresDe(ep).map(normalizeForCompare);
                  const candidatas = participants
                    .filter(x => String(x.id) !== String(ep.id)
                      && !vinculadas.some(v => String(v.id) === String(x.id))
                      && !catsOf(x).some(c => playsInCat(ep, c)))
                    .map(x => ({ x, comun: jugadoresDe(x).find(j => misJugadores.includes(normalizeForCompare(j))) || null }))
                    .sort((a, b) => (b.comun ? 1 : 0) - (a.comun ? 1 : 0)
                      || String(a.x.category || '').localeCompare(String(b.x.category || ''))
                      || String(a.x.name || '').localeCompare(String(b.x.name || '')));
                  const vincular = (otraId) => {
                    const otra = participants.find(x => String(x.id) === String(otraId));
                    if (!otra) return;
                    const comun = jugadoresDe(otra).find(j => misJugadores.includes(normalizeForCompare(j))) || '';
                    setTConfig(prev => ({ ...prev, jugadoresCompartidos: vincularParejas(prev.jugadoresCompartidos, ep.id, otra.id, comun) }));
                    toast(`Vinculadas: ${ep.name} (${ep.category}) y ${otra.name} (${otra.category}). No jugarán a la vez.`, 'success');
                  };
                  const quitar = () => {
                    setTConfig(prev => ({ ...prev, jugadoresCompartidos: desvincularPareja(prev.jugadoresCompartidos, ep.id) }));
                  };
                  return (
                    <div style={{ border: '1.5px solid #C7D2FE', background: '#EEF2FF', borderRadius: '0.875rem', padding: '0.85rem 1rem', marginBottom: '1.25rem' }}>
                      <p style={{ margin: '0 0 0.3rem', fontSize: '0.85rem', fontWeight: 800, color: '#3730A3' }}>🔗 ¿Un jugador de esta pareja juega también en otra categoría?</p>
                      <p style={{ margin: '0 0 0.6rem', fontSize: '0.75rem', color: '#4338CA', lineHeight: 1.5 }}>
                        Elige la otra pareja de ese jugador. El programador no le pondrá dos partidos a la vez y respetará el descanso entre ellos.
                      </p>
                      {Number(tConfig.dualCategoryMaxMatches) === 2 && (
                        <p style={{ margin: '0 0 0.6rem', fontSize: '0.72rem', color: '#9A3412', fontWeight: 700, lineHeight: 1.5 }}>
                          ⚠ En la configuración del torneo está puesto que un jugador puede jugar en las dos categorías a la vez: mientras siga así, el vínculo no limita nada.
                        </p>
                      )}
                      {vinculadas.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.6rem' }}>
                          {vinculadas.map(v => (
                            <div key={v.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', background: 'white', border: '1px solid #C7D2FE', borderRadius: '0.5rem', padding: '0.45rem 0.65rem' }}>
                              <span style={{ fontSize: '0.8rem', color: '#1E1B4B', fontWeight: 700 }}>
                                Vinculada con <span style={{ color: '#3730A3' }}>{v.name}</span>
                                <span style={{ marginLeft: '0.4rem', fontSize: '0.7rem', background: '#E0E7FF', color: '#3730A3', padding: '0.05rem 0.35rem', borderRadius: '0.25rem' }}>{v.category}</span>
                              </span>
                            </div>
                          ))}
                          <button type="button" onClick={quitar} style={{ alignSelf: 'flex-start', padding: '0.3rem 0.65rem', borderRadius: '0.4rem', border: '1px solid #FCA5A5', background: 'white', color: '#B91C1C', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                            Quitar vínculo
                          </button>
                        </div>
                      )}
                      {candidatas.length > 0 && (
                        <select
                          value=""
                          onChange={e => { if (e.target.value) vincular(e.target.value); }}
                          style={{ width: '100%', padding: '0.55rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #A5B4FC', fontSize: '0.82rem', background: 'white', color: '#1E1B4B', cursor: 'pointer' }}
                        >
                          <option value="">{vinculadas.length > 0 ? 'Vincular otra pareja más…' : 'Elegir la otra pareja de ese jugador…'}</option>
                          {candidatas.map(({ x, comun }) => (
                            <option key={x.id} value={x.id}>
                              {comun ? `★ ${comun} — ` : ''}{x.name} · {x.category}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })()}

                {/* Warning */}
                <div style={{ backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '0.75rem', padding: '0.75rem 1rem', marginBottom: '1.25rem' }}>
                  <p style={{ margin: 0, fontSize: '0.8rem', color: '#92400E', lineHeight: 1.5 }}>
                    A continuación se muestran los horarios disponibles del torneo. Selecciona las celdas en las que la pareja <strong>NO PUEDE JUGAR</strong>. Puedes arrastrar para seleccionar varias horas, y tocar un día o una hora para marcarlos enteros.
                  </p>
                </div>

                {/* Legend */}
                <div style={{ display: 'flex', gap: '1rem', marginBottom: '0.75rem', fontSize: '0.75rem', fontWeight: 600, color: '#64748B' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <div style={{ width: '16px', height: '16px', borderRadius: '3px', backgroundColor: '#FED7AA', border: '1px solid #F97316' }} />
                    No puede jugar
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <div style={{ width: '16px', height: '16px', borderRadius: '3px', backgroundColor: '#DCFCE7', border: '1px solid #86EFAC' }} />
                    Disponible
                  </div>
                </div>

                {/* Calendar grid */}
                <div style={{ overflowX: 'auto', borderRadius: '0.75rem', border: '1px solid #E2E8F0' }}>
                  <table className="tm-grid-horas" style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.72rem', userSelect: 'none' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC' }}>
                        <th style={{ padding: '0.5rem 0.75rem', color: '#94A3B8', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '52px' }}>Hora</th>
                        {activeDays.map(day => (
                          <th key={day} className="tm-dia-toggle" title="Marcar o desmarcar el día entero" onClick={() => toggleDiaEntero(day)} style={{ padding: '0.5rem 0.5rem', color: '#0F172A', fontWeight: 700, textAlign: 'center', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap', minWidth: '80px' }}>
                            {day}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {allGridHours.map((hour, hIdx) => (
                        <tr key={hour} style={{ backgroundColor: hIdx % 2 === 0 ? 'white' : '#FAFAFA' }}>
                          <td className="tm-hora-toggle" title="Marcar o desmarcar esta hora todos los días" onClick={() => toggleHoraEntera(hour)} style={{ padding: '0.2rem 0.75rem', color: '#64748B', fontWeight: 600, textAlign: 'right', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>{hour}</td>
                          {activeDays.map(day => {
                            const isValid = getHoursForDay(day).includes(hour);
                            const isBlocked = gridBlockedSlots.has(`${day} ${hour}`);
                            return (
                              <td key={day} style={{ padding: '0.2rem 0.35rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0' }}>
                                <div
                                  onMouseDown={isValid ? () => handleCellMouseDown(day, hour) : undefined}
                                  onMouseEnter={isValid ? () => handleCellMouseEnter(day, hour) : undefined}
                                  style={{
                                    height: '26px',
                                    borderRadius: '4px',
                                    cursor: isValid ? 'pointer' : 'default',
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

                {/* Blocked summary */}
                {gridBlockedSlots.size > 0 && (
                  <p style={{ margin: '0.75rem 0 0', fontSize: '0.78rem', color: '#DC2626', fontWeight: 600 }}>
                    {gridBlockedSlots.size} hora{gridBlockedSlots.size !== 1 ? 's' : ''} bloqueada{gridBlockedSlots.size !== 1 ? 's' : ''}
                  </p>
                )}

                {/* Actions */}
                <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1.25rem', justifyContent: 'flex-end' }}>
                  <button
                    onClick={() => { setEditingParticipant(null); setGridBlockedSlots(new Set()); }}
                    style={{ padding: '0.7rem 1.25rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#475569', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer' }}
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={saveEditGrid}
                    style={{ padding: '0.7rem 1.5rem', borderRadius: '0.75rem', border: 'none', backgroundColor: '#16A34A', color: 'white', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer', boxShadow: '0 4px 12px rgba(22,163,74,0.3)' }}
                  >
                    Guardar cambios
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
        <div style={{ marginBottom: '1.5rem', maxWidth: '600px', margin: '0 auto 1.5rem' }}>
           <button onClick={() => onBack(tConfig.name)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem', padding: 0 }}>
              ← Volver al panel de Todos los Torneos
           </button>
        </div>
        <div style={{ maxWidth: '600px', margin: '0 auto' }}>
        <div className="tm-section-header">
          <p className="section-label" style={{ margin: 0 }}>{tConfig.name ? `Fase 2: Inscripción - ${tConfig.name}` : 'Inscripción de Torneo'}</p>

          <div className="tm-btn-group">
            {dbStatus === 'draft' ? (
              <button onClick={handlePublish} style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#3B82F6', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                Publicar Link
              </button>
            ) : (
              <button disabled style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#DCFCE7', color: '#16A34A', border: '1px solid #BBF7D0', fontWeight: 700, fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>
                Link Público Activo
              </button>
            )}
            
            {/* Pasa las parejas inscritas al cuadro: el americano no tiene parejas. */}
            {publishedId && !esAmericanoT && (
              <button onClick={syncRegistrations} disabled={syncing} style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#0F172A', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: syncing ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <svg style={{ animation: syncing ? 'spin 1s linear infinite' : 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                Sincronizar (Web)
              </button>
            )}
            {/* En el americano no hay parejas: los jugadores están en «🎾 Americano». */}
            {!esAmericanoT && (
            <button onClick={abrirJugadores} title="Lista de jugadores por categoría (se puede descargar en PDF)" style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#DC2626', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              👥 Jugadores (PDF)
            </button>
            )}
            {publishedId && (
              <button onClick={openRegistrationsPanel} style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#7C3AED', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                📋 Inscripciones
              </button>
            )}
            {publishedId && esAmericanoT && (
              <button data-abrir-americano onClick={abrirAmericano} title="Jugadores, rondas, resultados y clasificación del americano" style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#0891B2', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                🎾 Americano{sueltos.length > 0 ? ` (${sueltos.length} jugador${sueltos.length === 1 ? '' : 'es'})` : ''}
              </button>
            )}
            {publishedId && !esAmericanoT && (esIndividual || sueltos.length > 0) && (() => {
              const sinPareja = sueltos.filter(s => !s.pareja_id).length;
              return (
                <button data-abrir-mixing onClick={abrirMixing} title="Jugadores que se han apuntado solos: forma las parejas" style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: '#0891B2', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  🔀 Formar parejas{sinPareja > 0 ? ` (${sinPareja} sin pareja)` : ''}
                </button>
              );
            })()}
            {!esAmericanoT && (
            <button
              onClick={() => setShowSeedsPanel(true)}
              disabled={participants.length < 2}
              title={participants.length < 2 ? 'Añade al menos 2 parejas' : 'Selecciona los cabezas de serie por categoría'}
              style={{ padding: '0.5rem 1rem', borderRadius: '0.75rem', backgroundColor: participants.length < 2 ? '#CBD5E1' : '#F59E0B', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: participants.length < 2 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
            >
              🏆 Cabezas de Serie
            </button>
            )}
          </div>
        </div>

        {publishedId && (
          <div style={{ backgroundColor: '#F0F9FF', padding: '1rem', borderRadius: '1rem', border: '1.5px solid #BAE6FD', marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
              <div style={{ flex: 1, overflow: 'hidden' }}>
                <p style={{ margin: '0 0 0.25rem', fontSize: '0.75rem', fontWeight: 700, color: '#0369A1', textTransform: 'uppercase' }}>Enlace para jugadores:</p>
                <a href={`${origenPublico()}/torneos/${publishedId}`} target="_blank" rel="noreferrer" style={{ fontSize: '0.9rem', color: '#2563EB', fontWeight: 600, textDecoration: 'none', wordBreak: 'break-all' }}>
                  {new URL(origenPublico()).host}/torneos/{publishedId}
                </a>
              </div>
              <button onClick={() => { navigator.clipboard.writeText(`${origenPublico()}/torneos/${publishedId}`); toast('¡Enlace copiado al portapapeles!', 'success'); }} style={{ marginLeft: '0.75rem', padding: '0.5rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#334155', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Copiar
              </button>
            </div>

            {/* QR del enlace público — para imprimir o compartir en redes */}
            {qrDataUrl && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem', padding: '0.75rem', backgroundColor: 'white', borderRadius: '0.75rem', border: '1.5px solid #BAE6FD', marginBottom: '0.75rem' }}>
                <p style={{ margin: 0, fontSize: '0.72rem', fontWeight: 700, color: '#0369A1', textTransform: 'uppercase', letterSpacing: '0.04em' }}>📱 Código QR para inscribirse</p>
                <img src={qrDataUrl} alt="QR de inscripción al torneo" style={{ width: '180px', height: '180px', display: 'block' }} />
                <button
                  onClick={() => descargarDataUrl(qrDataUrl, `qr_inscripcion_${(tConfig.name || 'torneo').replace(/[^a-z0-9]+/gi, '_')}.png`)}
                  style={{ padding: '0.4rem 0.8rem', borderRadius: '0.5rem', border: '1.5px solid #BAE6FD', backgroundColor: '#EFF6FF', color: '#0369A1', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer' }}
                >
                  ⬇ Descargar QR
                </button>
                <p style={{ margin: 0, fontSize: '0.7rem', color: '#64748B', textAlign: 'center', maxWidth: '260px' }}>
                  Imprímelo o cuélgalo en el club. Los jugadores lo escanean y van directos al formulario de inscripción.
                </p>
              </div>
            )}
            <button
              onClick={async () => {
                try {
                  const fullConfig = { ...tConfig, rounds, consRounds, participants, phase };
                  const { error } = await escribirConfig(fullConfig, { name: tConfig.name || 'Torneo' });
                  if (error) throw error;
                  toast('✅ Enlace actualizado con la configuración actual (fechas, horarios, categorías, pistas, cuadros).', 'success');
                } catch (e) {
                  console.error(e);
                  toast('Error al actualizar el enlace.', 'error');
                }
              }}
              style={{
                width: '100%', padding: '0.65rem 1rem', borderRadius: '0.625rem',
                border: 'none', backgroundColor: '#0284C7', color: 'white',
                fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                boxShadow: '0 2px 8px rgba(2,132,199,0.25)', transition: 'background-color 0.15s'
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
              </svg>
              Actualizar Enlace (sincronizar config)
            </button>
            <p style={{ margin: '0.5rem 0 0', fontSize: '0.7rem', color: '#0369A1', textAlign: 'center' }}>
              Pulsa este botón después de cambiar fechas, horarios o pistas para que los jugadores vean la info actualizada.
            </p>
          </div>
        )}

        <div style={{ backgroundColor: '#FFFBEB', padding: '1rem', borderRadius: '1rem', border: '1px solid #FDE68A', marginBottom: '1.5rem' }}>
          <p style={{ margin: '0 0 0.6rem', fontSize: '0.78rem', fontWeight: 700, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Plazo de Inscripción Online</p>
          <div className="tm-deadline-row">
            <input type="date" value={tConfig.registrationDeadline || ''} max={tConfig.startDate || ''} onChange={e => setTConfig({...tConfig, registrationDeadline: e.target.value})} style={{ padding: '0.6rem 0.75rem', borderRadius: '0.5rem', border: '1.5px solid #FDE68A', fontSize: '0.9rem', cursor: 'pointer', backgroundColor: 'white', boxSizing: 'border-box' }} />
            <input type="time" value={tConfig.registrationDeadlineTime || '23:59'} onChange={e => setTConfig({...tConfig, registrationDeadlineTime: e.target.value})} style={{ padding: '0.6rem 0.75rem', borderRadius: '0.5rem', border: '1.5px solid #FDE68A', fontSize: '0.9rem', cursor: 'pointer', backgroundColor: 'white', boxSizing: 'border-box' }} />
            {publishedId ? (
              <button onClick={handleUpdateDeadline} style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', backgroundColor: '#D97706', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Guardar plazo
              </button>
            ) : (
              <span style={{ fontSize: '0.75rem', color: '#92400E', fontWeight: 600 }}>Se guardará al publicar</span>
            )}
            {publishedId && (
              <button
                onClick={toggleRegistrationClosed}
                style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', backgroundColor: tConfig.registrationClosed ? '#16A34A' : '#DC2626', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', whiteSpace: 'nowrap' }}
              >
                {tConfig.registrationClosed ? '🔓 Reabrir inscripción' : '🔒 Cerrar inscripción'}
              </button>
            )}
          </div>
          {tConfig.registrationClosed && (
            <p style={{ margin: '0.5rem 0 0', fontSize: '0.75rem', color: '#B91C1C', fontWeight: 700 }}>
              🔒 Las inscripciones están <strong>cerradas manualmente</strong>. Los jugadores no podrán apuntarse aunque el plazo aún no haya pasado.
            </p>
          )}
        </div>

        <div style={{ backgroundColor: 'white', padding: '1.5rem', borderRadius: '1.25rem', border: '1px solid #E2E8F0', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)' }}>
          {esAmericanoT ? (() => {
            // Americano: sin parejas ni cuadro. Los jugadores por categoría y
            // el botón a «🎾 Americano» (rondas, resultados, clasificación).
            const catsT = (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean);
            const catsAm = [...new Set([...catsT, ...sueltos.map(x => x.category).filter(Boolean)])];
            return (
              <div data-americano-inscripcion style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 900, color: '#0F172A' }}>🎾 Americano</h4>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#475569', lineHeight: 1.5 }}>
                  Cada jugador se apunta solo. En «🎾 Americano» eliges el día, la hora, las pistas y las rondas, y se reparten las rondas: en cada una cambian el compañero y los rivales. Allí también se apuntan los resultados y sale la clasificación.
                </p>
                {!publishedId || dbStatus === 'draft' ? (
                  <p style={{ margin: 0, fontSize: '0.8rem', color: '#92400E', fontWeight: 700 }}>Pulsa «Publicar Link» para que los jugadores se puedan apuntar.</p>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.85rem', color: '#0F172A', lineHeight: 1.6 }}>
                    {catsAm.map(c => {
                      const k = sueltos.filter(x => x.category === c).length;
                      return <li key={c}><strong>{c}</strong>: {k} jugador{k === 1 ? '' : 'es'} apuntado{k === 1 ? '' : 's'}</li>;
                    })}
                  </ul>
                )}
                {publishedId && (
                  <button data-abrir-americano onClick={abrirAmericano} style={{ width: '100%', minHeight: '48px', padding: '0.9rem', borderRadius: '0.75rem', border: 'none', backgroundColor: '#16A34A', color: 'white', fontWeight: 800, fontSize: '1.02rem', cursor: 'pointer' }}>
                    🎾 Abrir el americano (rondas y resultados)
                  </button>
                )}
                <button onClick={() => setPhase('config')} style={{ border: 'none', background: 'none', color: '#64748B', cursor: 'pointer', padding: '0.5rem 0 0', fontWeight: 600, fontSize: '0.85rem', margin: '0 auto', minHeight: '44px' }}>
                  ← Atrás a Configuración
                </button>
              </div>
            );
          })() : (<>
          <form onSubmit={addParticipant} style={{ marginBottom: '1.5rem' }}>
            <div className="tm-add-form">
              <input
                type="text"
                placeholder="Nombre de la pareja (Ej: Juan y Alberto)"
                value={newCouple}
                onChange={(e) => setNewCouple(e.target.value)}
                style={{ padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', boxSizing: 'border-box' }}
              />
              <select
                value={newCoupleCategory}
                onChange={(e) => setNewCoupleCategory(e.target.value)}
                style={{ padding: '0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', fontSize: '0.95rem', boxSizing: 'border-box' }}
              >
                <option value="">-- Elige Categoría --</option>
                {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <button type="submit" style={{ padding: '0.75rem 1.25rem', borderRadius: '0.75rem', border: 'none', backgroundColor: '#0F172A', color: 'white', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Añadir
              </button>
            </div>
          </form>
          <p style={{ margin: '-0.5rem 0 1rem', fontSize: '0.78rem', color: '#64748B', lineHeight: 1.5 }}>
            <svg style={{ verticalAlign: '-2px', marginRight: '0.3rem' }} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            Tras añadir una pareja, usa el botón <strong style={{ color: '#0F172A' }}>✎ Editar</strong> para configurar sus horas bloqueadas.
          </p>

          <div style={{ marginBottom: '1.5rem', maxHeight: '300px', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
              <h4 style={{ margin: 0, color: '#64748B', fontSize: '0.85rem' }}>
                Elenco "{newCoupleCategory || 'Todas'}": {participants.filter(p => !newCoupleCategory || p.category === newCoupleCategory).length} parejas
                <span style={{ color: '#94A3B8', fontWeight: 400, marginLeft: '0.5rem' }}>(total: {participants.length})</span>
              </h4>
              <button
                onClick={openFormatPicker}
                disabled={participants.length < 2}
                title={participants.length < 2 ? 'Añade al menos 2 parejas para generar el cuadro' : 'Elige el formato por categoría y genera el cuadro'}
                style={{ padding: '0.5rem 0.95rem', borderRadius: '0.5rem', border: 'none', backgroundColor: participants.length < 2 ? '#CBD5E1' : '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.78rem', cursor: participants.length < 2 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', whiteSpace: 'nowrap' }}
              >
                🎲 Generar Cuadro
              </button>
            </div>
            {sugerenciasVinculo().length > 0 && (
              <div style={{ border: '1.5px solid #C7D2FE', background: '#EEF2FF', borderRadius: '0.6rem', padding: '0.6rem 0.75rem', marginBottom: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#3730A3' }}>🔗 ¿Mismo jugador en dos categorías?</span>
                {sugerenciasVinculo().map(({ a, b, jugador }) => (
                  <div key={`${a.id}|${b.id}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.75rem', color: '#1E1B4B' }}>
                      <strong>{jugador}</strong>: {a.name} ({a.category}) · {b.name} ({b.category})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setTConfig(prev => ({ ...prev, jugadoresCompartidos: vincularParejas(prev.jugadoresCompartidos, a.id, b.id, jugador) }));
                        toast(`Vinculadas: ${a.name} y ${b.name}. ${jugador} no jugará dos partidos a la vez.`, 'success');
                      }}
                      style={{ padding: '0.3rem 0.65rem', borderRadius: '0.4rem', border: 'none', background: '#4F46E5', color: 'white', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer', whiteSpace: 'nowrap' }}
                    >
                      Es el mismo: vincular
                    </button>
                  </div>
                ))}
              </div>
            )}
            {participants.filter(p => !newCoupleCategory || p.category === newCoupleCategory).length === 0 ? (
              <p style={{ fontSize: '0.875rem', color: '#94A3B8', fontStyle: 'italic' }}>No hay parejas en esta categoría todavía.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {participants
                  .filter(p => !newCoupleCategory || p.category === newCoupleCategory)
                  .map((p, idx) => (
                  <li key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#F8FAFC', padding: '0.75rem', borderRadius: '0.5rem' }}>
                    <div>
                      <span style={{ fontWeight: 600, color: '#1E293B', fontSize: '0.9rem', display: 'block' }}>{idx + 1}. {p.name}</span>
                      <span style={{ display: 'inline-block', backgroundColor: '#E2E8F0', padding: '0.1rem 0.4rem', borderRadius: '0.25rem', fontSize: '0.7rem', fontWeight: 700, color: '#475569', marginTop: '0.2rem', marginBottom: '0.1rem' }}>
                         {p.category}
                      </span>
                      {vinculadasDe(p).map(v => (
                        <span key={v.id} title="Comparten jugador: no jugarán a la vez" style={{ display: 'inline-block', marginLeft: '0.35rem', backgroundColor: '#E0E7FF', padding: '0.1rem 0.4rem', borderRadius: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#3730A3' }}>
                          🔗 También en {v.category} ({v.name})
                        </span>
                      ))}
                      {p.prefRules?.length > 0 && (
                        <div style={{ marginTop: '0.3rem', display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
                          {p.prefRules.map(r => (
                            <span key={r.id} style={{ fontSize: '0.68rem', color: '#DC2626', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                              <span style={{ color: '#F97316', fontSize: '0.6rem' }}>●</span>
                              {textoRegla(r)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.45rem', backgroundColor: '#FEF3C7', border: '1.5px solid #FDE68A', borderRadius: '0.4rem' }} title="Cabeza de serie (1 = 1º cabeza, 2 = 2º…). Vacío = sin seed.">
                        <span style={{ fontSize: '0.62rem', fontWeight: 800, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Seed</span>
                        <input
                          type="number" min="1" max="64"
                          value={getSeed(p, catsOf(p)[0]) ?? ''}
                          onChange={e => {
                            const v = e.target.value;
                            const parsed = v === '' ? null : parseInt(v, 10);
                            const seedNum = parsed == null || !Number.isFinite(parsed) ? null : Math.min(64, Math.max(1, parsed));
                            const cats = catsOf(p);
                            setParticipants(prev => {
                              // Dos parejas de la misma categoría no pueden llevar el
                              // mismo número: en el cuadro una pisaba a la otra.
                              const dup = seedNum != null && prev.some(x => x.id !== p.id && cats.some(c => playsInCat(x, c) && getSeed(x, c) === seedNum));
                              if (dup) {
                                toast(`Ya hay una pareja con el seed #${seedNum} en esta categoría.`, 'error');
                                return prev;
                              }
                              return prev.map(x => {
                                if (x.id !== p.id) return x;
                                // Este campo aplica a todas las categorías de la pareja;
                                // para afinar por categoría está el panel de cabezas.
                                return cats.length > 0
                                  ? cats.reduce((acc, c) => withSeed(acc, c, seedNum), x)
                                  : { ...x, seed: seedNum };
                              });
                            });
                          }}
                          style={{ width: '40px', padding: '0.15rem 0.3rem', border: '1px solid #FDE68A', borderRadius: '0.3rem', fontSize: '0.78rem', fontWeight: 700, textAlign: 'center', backgroundColor: 'white', color: '#0F172A' }}
                        />
                      </div>
                      <button onClick={() => openEditGrid(p)} title="Editar horarios" style={{ background: 'none', border: '1.5px solid #CBD5E1', borderRadius: '0.4rem', color: '#475569', cursor: 'pointer', padding: '0.25rem 0.5rem', display: 'flex', alignItems: 'center' }}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                      </button>
                      <button onClick={() => removeParticipant(p.id)} title="Eliminar pareja" style={{ background: 'none', border: 'none', color: '#EF4444', cursor: 'pointer', padding: '0.2rem' }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {renderMapaDisponibilidad()}
          {renderModalJugadores()}

          <style>{`@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }`}</style>

          <button
            onClick={openFormatPicker}
            style={{ width: '100%', padding: '1rem', borderRadius: '0.75rem', border: 'none', backgroundColor: '#16A34A', color: 'white', fontWeight: 800, fontSize: '1.05rem', cursor: 'pointer', opacity: participants.length < 2 ? 0.5 : 1 }}
          >
            🎲 Sortear y Generar Cuadro
          </button>
          {/* Si YA hay un cuadro generado, atajo para entrar en él SIN
              re-generar (sin re-sortear). Útil para volver a ver/seguir
              jugando sin perder los emparejamientos ni los horarios. */}
          {Object.keys(rounds || {}).length > 0 && (
            <button
              onClick={() => setPhase('bracket')}
              style={{ width: '100%', padding: '0.85rem 1rem', marginTop: '0.6rem', borderRadius: '0.75rem', border: '1.5px solid #BFDBFE', backgroundColor: '#EFF6FF', color: '#1D4ED8', fontWeight: 800, fontSize: '0.95rem', cursor: 'pointer' }}
            >
              ➡️ Continuar al cuadro existente (sin re-sortear)
            </button>
          )}
          <button onClick={() => setPhase('config')} style={{ border: 'none', background: 'none', color: '#64748B', cursor: 'pointer', padding: '1rem 0 0 0', fontWeight: 600, fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem', margin: '0 auto' }}>
            ← Atrás a Configuración
          </button>
          </>)}
        </div>
      </div>

      {/* Modal de elección de formato — debe renderizarse aquí (fase setup)
          porque es donde están los botones que lo abren. */}
      {showFormatPicker && (
        <div onClick={() => setShowFormatPicker(false)} className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '560px', marginTop: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>🎲 Formato por categoría</h3>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                  Elige el formato de cada categoría antes de generar el cuadro. El resto de la configuración (fechas, pistas, parejas, cabezas de serie) se conserva.
                </p>
              </div>
              <button onClick={() => setShowFormatPicker(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
            </div>
            <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <p style={{ margin: '0 0 0.25rem', fontSize: '0.74rem', color: '#475569', fontWeight: 700 }}>
                Marca qué categorías quieres generar/regenerar. Las desmarcadas conservan su cuadro actual intacto.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem', marginBottom: '0.25rem' }}>
                <button
                  type="button"
                  onClick={() => {
                    const all = {};
                    (tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean).forEach(c => { all[c] = true; });
                    setPickerSelectedCats(all);
                  }}
                  style={{ padding: '0.3rem 0.6rem', borderRadius: '0.35rem', border: '1px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer' }}
                >
                  Marcar todas
                </button>
                <button
                  type="button"
                  onClick={() => setPickerSelectedCats({})}
                  style={{ padding: '0.3rem 0.6rem', borderRadius: '0.35rem', border: '1px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer' }}
                >
                  Desmarcar todas
                </button>
              </div>
              {(tConfig.categories || '').split(',').map(c => c.trim()).filter(Boolean).map(cat => {
                const partsInCat = participants.filter(p => p.category === cat).length;
                const checked = !!pickerSelectedCats[cat];
                const alreadyHas = !!(rounds && rounds[cat] && rounds[cat].length > 0);
                return (
                  <div key={cat} style={{ padding: '0.75rem 0.85rem', borderRadius: '0.6rem', background: checked ? '#F8FAFC' : '#FAFAFA', border: `1px solid ${checked ? '#E2E8F0' : '#F1F5F9'}`, display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', opacity: checked ? 1 : 0.55 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => setPickerSelectedCats(prev => ({ ...prev, [cat]: e.target.checked }))}
                      style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#16A34A', flexShrink: 0 }}
                      title={checked ? 'Generar/regenerar esta categoría ahora' : 'Conservar el cuadro actual de esta categoría'}
                    />
                    <div style={{ flex: 1, minWidth: '120px' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#0F172A' }}>{cat}</div>
                      <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginTop: '0.15rem' }}>
                        {partsInCat} pareja{partsInCat === 1 ? '' : 's'}
                        {alreadyHas && <span style={{ marginLeft: '0.4rem', color: '#16A34A', fontWeight: 700 }}>· cuadro generado</span>}
                      </div>
                    </div>
                    <select
                      value={pickerFormats[cat] || 'eliminatoria'}
                      onChange={e => setPickerFormats(prev => ({ ...prev, [cat]: e.target.value }))}
                      disabled={!checked}
                      style={{ flex: '0 1 240px', minWidth: '180px', padding: '0.55rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', fontSize: '0.85rem', fontWeight: 600, color: '#0F172A', background: checked ? 'white' : '#F1F5F9', cursor: checked ? 'pointer' : 'not-allowed' }}
                    >
                      <option value="eliminatoria">Eliminatoria (cuadro)</option>
                      <option value="liguilla">Liguilla (todos contra todos)</option>
                      <option value="liguilla_ko">Liguilla + eliminatorias finales</option>
                    </select>
                  </div>
                );
              })}

              {Object.values(pickerFormats).some(f => f === 'liguilla_ko') && (
                <div style={{ marginTop: '0.25rem', padding: '0.75rem 0.85rem', borderRadius: '0.6rem', background: '#FFFBEB', border: '1px solid #FDE68A' }}>
                  <p style={{ margin: '0 0 0.4rem', fontSize: '0.72rem', fontWeight: 800, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Liguilla + KO — clasifican</p>
                  <select
                    value={tConfig.liguillaQualifyPerGroup ?? 2}
                    onChange={e => setTConfig({ ...tConfig, liguillaQualifyPerGroup: parseInt(e.target.value) })}
                    style={{ width: '100%', padding: '0.5rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #FDE68A', fontSize: '0.82rem', backgroundColor: 'white', cursor: 'pointer' }}
                  >
                    <option value={2}>Top 2 (semifinales)</option>
                    <option value={4}>Top 4 (cuartos)</option>
                    <option value={8}>Top 8 (octavos)</option>
                  </select>
                </div>
              )}

              <div style={{ marginTop: '0.25rem', padding: '0.75rem 0.85rem', borderRadius: '0.6rem', background: '#FFF7ED', border: '1px solid #FED7AA' }}>
                <p style={{ margin: '0 0 0.4rem', fontSize: '0.72rem', fontWeight: 800, color: '#9A3412', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Estructura del cuadro</p>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', cursor: 'pointer', marginBottom: '0.4rem' }}>
                  <input
                    type="radio"
                    checked={!pickerUseByes}
                    onChange={() => setPickerUseByes(false)}
                    style={{ width: '16px', height: '16px', marginTop: '0.15rem', cursor: 'pointer', accentColor: '#F97316' }}
                  />
                  <span style={{ fontSize: '0.78rem', color: '#9A3412', lineHeight: 1.5 }}>
                    <strong>Ronda Previa</strong> — cuadro principal pequeño, sobrantes juegan una previa corta antes de cuartos. <span style={{ color: '#C2410C', fontSize: '0.7rem' }}>(Por defecto, menos byes)</span>
                  </span>
                </label>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    checked={pickerUseByes}
                    onChange={() => setPickerUseByes(true)}
                    style={{ width: '16px', height: '16px', marginTop: '0.15rem', cursor: 'pointer', accentColor: '#F97316' }}
                  />
                  <span style={{ fontSize: '0.78rem', color: '#9A3412', lineHeight: 1.5 }}>
                    <strong>Octavos con byes</strong> — cuadro principal grande (siguiente potencia de 2), parejas de más entran como byes. <span style={{ color: '#C2410C', fontSize: '0.7rem' }}>(Estructura clásica)</span>
                  </span>
                </label>
              </div>

              <div style={{ marginTop: '0.25rem', padding: '0.75rem 0.85rem', borderRadius: '0.6rem', background: '#F0F9FF', border: '1px solid #BAE6FD' }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={pickerManualR0}
                    onChange={e => setPickerManualR0(e.target.checked)}
                    style={{ width: '16px', height: '16px', marginTop: '0.15rem', cursor: 'pointer', accentColor: '#0EA5E9' }}
                  />
                  <span style={{ fontSize: '0.78rem', color: '#075985', lineHeight: 1.5 }}>
                    <strong>Pongo yo los horarios del primer partido a mano.</strong><br/>
                    <span style={{ color: '#0369A1', fontSize: '0.72rem' }}>
                      Útil para coordinar manualmente la primera ronda con la disponibilidad de los jugadores. La primera ronda se generará SIN horario — usa el icono ✎ de cada match para fijar la hora. Después pulsa "🔄 Recalcular horarios" para que el resto del cuadro se acomode a tu elección.
                    </span>
                  </span>
                </label>
              </div>

              {(rounds && Object.keys(rounds).length > 0) && (
                <div style={{ marginTop: '0.5rem', padding: '0.75rem 0.85rem', borderRadius: '0.6rem', background: '#FEF2F2', border: '1px solid #FECACA' }}>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#991B1B', lineHeight: 1.5 }}>
                    ⚠️ <strong>Ya hay un cuadro generado.</strong> Al pulsar "Generar" se regenerará desde cero — se perderán los resultados y los horarios manuales del cuadro actual. La configuración del torneo (fechas, pistas, cabezas de serie, parejas inscritas) se conserva.
                  </p>
                </div>
              )}
            </div>
            <div style={{ padding: '0.85rem 1.5rem', borderTop: '1px solid #E2E8F0', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button onClick={() => setShowFormatPicker(false)} style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer' }}>
                Cancelar
              </button>
              <button onClick={confirmFormatPicker} style={{ padding: '0.6rem 1.2rem', borderRadius: '0.5rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer' }}>
                🎲 Generar
              </button>
            </div>
          </div>
        </div>
      )}
     </div>
    );
  }

  // BRACKET PHASE
  if (Object.keys(rounds).length === 0) {
    return (
      <div>
        <div style={{ marginBottom: '1.5rem' }}>
          <button onClick={() => onBack(tConfig.name)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem', padding: 0 }}>
            ← Volver al panel de Todos los Torneos
          </button>
        </div>
        <div style={{ padding: '3rem', textAlign: 'center', backgroundColor: '#F8FAFC', borderRadius: '1rem', border: '1px dashed #CBD5E1', maxWidth: '600px', margin: '0 auto' }}>
          <p style={{ fontSize: '1.25rem', fontWeight: 700, color: '#475569', marginBottom: '0.5rem' }}>⚠️ El cuadro está vacío</p>
          <p style={{ color: '#94A3B8', fontSize: '0.9rem', marginBottom: '1.5rem' }}>Puede que las categorías del torneo no coincidan con las de las parejas inscritas. Vuelve a inscripción, comprueba que cada pareja tenga una categoría correcta y vuelve a sortear.</p>
          <button onClick={() => setPhase('setup')} style={{ padding: '0.75rem 1.5rem', borderRadius: '0.75rem', border: 'none', backgroundColor: '#0F172A', color: 'white', fontWeight: 700, cursor: 'pointer' }}>
            ← Volver a Inscripción y Re-sortear
          </button>
        </div>
      </div>
    );
  }


  return (
    <div>
      {bannerConflicto}
      {/* ── Modal editor de horario con cuadrante día × pista × hora ── */}
      {editingTime && (() => {
        const occ = buildOccupancyMap();
        const activeDays = getActiveDates(tConfig.startDate, tConfig.endDate);
        const day = editingTimeDay || activeDays[0];
        // Horas válidas para ese día según tConfig (firstDayStartHour para el
        // día 1; endHourByDay si ese día se alarga, hasta las "24:00" = las 12
        // de la noche).
        const dayHours = horasDeInicio(tConfig, day, activeDays.indexOf(day));
        // Todas las horas que puede tener un día (las de pasada la medianoche
        // incluidas) para marcar qué inicios pisa cada bloqueo.
        const horasDelEditor = Array.from({ length: 48 }, (_, h) => etiquetaHora(h));
        const courts = Array.from({ length: tConfig.courtsCount }, (_, i) => i + 1);
        const { match, isCons, cat } = editingTime;
        const currentSlot = match.time ? match.time.split(' - Pista')[0].trim() : null;
        const currentCourt = match.time ? parseInt(match.time.split(' - Pista')[1]) : null;
        // Construimos un set por cada pareja con los slots que marcó como
        // no disponibles. Así en la grid podemos mostrar QUIÉN bloquea cada
        // celda (🅰️ = pareja 1, 🅱️ = pareja 2, 🅰🅱 = las dos).
        // Partidos con hora de las parejas VINCULADAS a p (comparten jugador
        // en otra categoría): ese jugador no puede estar en dos pistas a la vez.
        const vincEditor = vinculosDeParejas(tConfig);
        const durCat = (c) => parseInt(tConfig.matchDurationByCategory?.[c], 10) || 60;
        const durEste = durCat(cat);
        const descansoEditor = parseInt(tConfig.restMinutesBetweenMatches ?? 30, 10) || 0;
        const partidosVinculados = (p) => {
          const ids = new Set(vincEditor[String(p?.id)] || []);
          if (ids.size === 0) return [];
          const out = [];
          [rounds, consRounds].forEach(obj => Object.entries(obj || {}).forEach(([ct, catR]) => (catR || []).forEach(r => (r || []).forEach(m => {
            if (!m || m.id === match.id) return;
            const t = parsearTiempo(m.time);
            if (!t) return;
            const otra = [m.p1, m.p2].find(x => x && ids.has(String(x.id)));
            if (!otra) return;
            out.push({ dia: t.dia, hora: t.hora, pista: t.pista, ini: aMinutos(t.hora), dur: durCat(ct), cat: ct, pareja: otra.name });
          }))));
          return out;
        };
        const blocksFor = (p) => {
          if (!p || p.isBye || p.isPlaceholder || p.isPrelimPlaceholder) return new Set();
          const out = new Set();
          // Una hora que la pareja no puede bloquea también los inicios cuyo
          // partido la pisaría (en partidos de 90 min, la hora anterior).
          (p.prefRules || []).forEach(rule => (rule.slots || []).forEach(s => {
            out.add(s);
            const [diaB, horaB] = String(s).split(' ');
            const hb = aMinutos(horaB);
            horasDelEditor.forEach(h => {
              const ini = aMinutos(h);
              // Quien no puede a las 23:00 tampoco a las 24:00 (como disponibleEn).
              if ((ini < hb + 60 && hb < ini + durEste) || (hb === 23 * 60 && ini >= 24 * 60)) out.add(`${diaB} ${h}`);
            });
          }));
          partidosVinculados(p).forEach(l => horasDelEditor.forEach(h => {
            const ini = aMinutos(h);
            if (ini < l.ini + l.dur + descansoEditor && l.ini < ini + durEste + descansoEditor) out.add(`${l.dia} ${h}`);
          }));
          return out;
        };
        // ── Adelantarse a lo que pueda pasar ───────────────────────────────
        // En un partido con "?" (o con los dos lados por decidir) se mira QUIÉN
        // puede llegar a cada lado: las parejas que pueden ganar el partido
        // anterior (o perderlo, en la consolación), y desde cuándo (su partido
        // anterior + duración + descanso). Así cada hora dice si vale gane
        // quien gane, o qué pareja no podría.
        const esPareja = (p) => !!p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
        const rondasDe = (cons) => ((cons ? consRounds : rounds) || {})[cat] || [];
        const parrillaEditor = crearParrilla(tConfig);
        const sinRepetir = (lista) => { const vistos = new Set(); return lista.filter(p => (vistos.has(String(p.id)) ? false : (vistos.add(String(p.id)), true))); };
        // Partido del que sale quien ocupa el lado `side` del partido (r, m).
        const partidoAnterior = (cons, r, m, side) => {
          const rs = rondasDe(cons);
          if (rs[r]?.[m]?.isRR) return null;
          const p = rs[r]?.[m]?.[side];
          if (p?.isPrelimPlaceholder) return { cons, r: 0, m: p.prelimMatchIdx, pierde: false };
          if (cons && p?.sourceMain) return { cons: false, r: p.sourceMain.round, m: p.sourceMain.matchIndex, pierde: true };
          if (r === 0) return null;
          const hueco = m * 2 + (side === 'p1' ? 0 : 1);
          if (!cons && r === 1 && rs[0]?.[0]?.isPrelim) {
            const pm = rs[0].find(x => x?.isPrelim && x.nextSlot === hueco);
            return pm ? { cons, r: 0, m: pm.matchIndex, pierde: false } : null;
          }
          return rs[r - 1]?.[hueco] ? { cons, r: r - 1, m: hueco, pierde: false } : null;
        };
        // Parejas que pueden acabar en el lado `side` del partido (r, m).
        const candidatosLado = (cons, r, m, side, prof = 0) => {
          const p = rondasDe(cons)[r]?.[m]?.[side];
          if (esPareja(p)) return [p];
          if (p?.isBye || prof > 10) return [];
          const ant = partidoAnterior(cons, r, m, side);
          if (!ant) return [];
          const pm = rondasDe(ant.cons)[ant.r]?.[ant.m];
          if (!pm) return [];
          let todas = sinRepetir([...candidatosLado(ant.cons, ant.r, ant.m, 'p1', prof + 1), ...candidatosLado(ant.cons, ant.r, ant.m, 'p2', prof + 1)]);
          if (ant.pierde && ant.r >= 1) {
            // A la consolación solo baja quien pierde su PRIMER partido: sin
            // ronda previa, de la segunda ronda solo las que pasaron por bye.
            const r0 = rondasDe(false)[0] || [];
            if (!r0[0]?.isPrelim) {
              const vieneDeBye = (x) => r0.some(mm => [mm?.p1, mm?.p2].some(y => y && String(y.id) === String(x.id)) && (mm.p1?.isBye || mm.p2?.isBye));
              todas = todas.filter(vieneDeBye);
            }
          }
          if (esPareja(pm.winner)) {
            return ant.pierde ? todas.filter(x => String(x.id) !== String(pm.winner.id)) : [pm.winner];
          }
          return todas;
        };
        // Minuto (del torneo) desde el que puede jugar quien llegue a ese lado.
        const huecosValidos = parrillaEditor.slots.filter(s => s.ini + durEste <= (s.fin ?? parrillaEditor.finDia)).map(s => s.abs);
        const alPrimerHueco = (x) => huecosValidos.find(a => a >= x) ?? x;
        // Con el nombre del hueco si lo hay (las "24:00" de un día alargado
        // salen así, como en la tabla, y no como las 00:00 del día siguiente).
        const textoAbs = (x) => { const s = parrillaEditor.slots.find(z => z.abs === x); if (s) return s.slot; const d = parrillaEditor.dias[Math.floor(x / 1440)]; const mn = x % 1440; return `${d} ${String(Math.floor(mn / 60)).padStart(2, '0')}:${String(mn % 60).padStart(2, '0')}`; };
        const ultimoConHora = (pid, cons, r) => {
          let mejor = null;
          const mirar = (rs, hasta) => rs.forEach((ronda, ri) => { if (ri >= hasta) return; (ronda || []).forEach(x => {
            if (!x?.time || x.isRR || x.p1?.isBye || x.p2?.isBye) return;
            if (String(x.p1?.id) !== pid && String(x.p2?.id) !== pid) return;
            const a = parrillaEditor.absDeTiempo(x.time);
            if (a != null && (!mejor || a > mejor.abs)) mejor = { abs: a, pm: x };
          }); });
          mirar(rondasDe(false), cons ? Infinity : r);
          if (cons) mirar(rondasDe(true), r);
          return mejor;
        };
        // Minuto más temprano en que puede EMPEZAR el partido (cons, r, m) y el partido que lo marca.
        const inicioMin = (cons, r, m, prof) => {
          const pm = rondasDe(cons)[r]?.[m];
          if (!pm || prof > 12) return null;
          if (pm.time) { const a = parrillaEditor.absDeTiempo(pm.time); return a == null ? null : { abs: a, pm }; }
          const v = ['p1', 'p2'].map(s => llegaDesde(cons, r, m, s, prof + 1)).filter(Boolean);
          if (!v.length) return null;
          const peor = v.reduce((a, b) => (b.abs > a.abs ? b : a));
          return { abs: alPrimerHueco(peor.abs), pm: peor.pm };
        };
        // Minuto desde el que puede jugar quien llegue al lado `side` de (cons, r, m).
        const llegaDesde = (cons, r, m, side, prof = 0) => {
          if (prof > 12) return null;
          const p = rondasDe(cons)[r]?.[m]?.[side];
          if (p?.isBye) return null;
          if (rondasDe(cons)[r]?.[m]?.isRR) return null;
          if (esPareja(p)) {
            const u = ultimoConHora(String(p.id), cons, r);
            return u ? { abs: u.abs + durEste + descansoEditor, pm: u.pm } : null;
          }
          const ant = partidoAnterior(cons, r, m, side);
          if (!ant) return null;
          const pm = rondasDe(ant.cons)[ant.r]?.[ant.m];
          if (!pm) return null;
          if (!ant.pierde && (pm.p1?.isBye || pm.p2?.isBye)) {
            if (pm.p1?.isBye && pm.p2?.isBye) return null;
            return llegaDesde(ant.cons, ant.r, ant.m, pm.p1?.isBye ? 'p2' : 'p1', prof + 1);
          }
          const ini = inicioMin(ant.cons, ant.r, ant.m, prof + 1);
          return ini ? { abs: ini.abs + durEste + descansoEditor, pm: ini.pm } : null;
        };
        const desdeLado = (side) => {
          const d = llegaDesde(isCons, match.round, match.matchIndex, side);
          if (!d) return null;
          return { abs: d.abs, texto: `como pronto ${textoAbs(alPrimerHueco(d.abs))} (después de ${d.pm.p1?.name || '?'} vs ${d.pm.p2?.name || '?'}${d.pm.time ? ', ' + d.pm.time.split(' - Pista')[0] : ''})` };
        };
        const lados = [
          { side: 'p1', badge: '🅰', lista: candidatosLado(isCons, match.round, match.matchIndex, 'p1'), desde: desdeLado('p1'), bye: !!match.p1?.isBye },
          { side: 'p2', badge: '🅱', lista: candidatosLado(isCons, match.round, match.matchIndex, 'p2'), desde: desdeLado('p2'), bye: !!match.p2?.isBye },
        ];
        const bloqueosDe = new Map();
        lados.forEach(l => l.lista.forEach(p => { if (!bloqueosDe.has(String(p.id))) bloqueosDe.set(String(p.id), blocksFor(p)); }));
        // ¿Puede la pareja p (que llega por el lado l) jugar a esa hora?
        const puedeJugar = (p, l, slot, absCelda) => !(bloqueosDe.get(String(p.id))?.has(slot))
          && !(l.desde && absCelda != null && absCelda < l.desde.abs);
        const hayDudas = lados.some(l => l.lista.length > 1 || (l.lista.length > 0 && !esPareja(match[l.side])));
        const nombreCorto = (n) => (String(n || '').length > 26 ? `${String(n).slice(0, 25)}…` : String(n || ''));

        return (
          <div
            onClick={() => setEditingTime(null)}
            className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}
          >
            <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '860px', marginTop: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
              <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>Elegir horario · {isCons ? 'Consolación' : 'Principal'} · {cat}</h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                    {match.p1?.name || '¿?'} <span style={{ color: '#CBD5E1' }}>vs</span> {match.p2?.name || '¿?'}
                  </p>
                </div>
                <button onClick={() => setEditingTime(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
              </div>
              <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {activeDays.map(d => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setEditingTimeDay(d)}
                      style={{ padding: '0.5rem 0.9rem', borderRadius: '999px', border: `1.5px solid ${day === d ? '#1B3A6E' : '#CBD5E1'}`, background: day === d ? '#1B3A6E' : 'white', color: day === d ? 'white' : '#475569', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer' }}
                    >
                      {d}
                    </button>
                  ))}
                </div>

                {/* Lados que aún no se saben ("?"): quién puede llegar y desde
                    cuándo. Las celdas dicen si la hora vale gane quien gane. */}
                {lados.filter(l => !l.bye && !esPareja(match[l.side])).map(l => (
                  <div key={`cand-${l.side}`} style={{ padding: '0.6rem 0.85rem', borderRadius: '0.6rem', background: '#F5F3FF', border: '1px solid #DDD6FE' }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 800, color: '#0F172A' }}>
                      {l.badge} <span style={{ marginLeft: '0.2rem' }}>Por decidir</span>
                      {l.lista.length > 0 && <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#6D28D9' }}> · puede llegar {l.lista.length === 1 ? 'esta pareja' : `cualquiera de estas ${l.lista.length} parejas`}</span>}
                    </div>
                    {l.desde && (
                      <div style={{ marginTop: '0.25rem', fontSize: '0.72rem', color: '#5B21B6', fontWeight: 600 }}>
                        ⏳ Puede jugar {l.desde.texto}
                      </div>
                    )}
                    {l.lista.length === 0 ? (
                      <div style={{ marginTop: '0.25rem', fontSize: '0.72rem', color: '#64748B' }}>Todavía no se sabe qué parejas pueden llegar.</div>
                    ) : (
                      <div style={{ marginTop: '0.35rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        {l.lista.map(p => (
                          <div key={p.id} style={{ fontSize: '0.74rem', color: '#334155', lineHeight: 1.45 }}>
                            <strong>{p.name}</strong>
                            {(p.prefRules || []).length === 0
                              ? <span style={{ color: '#15803D', fontWeight: 700 }}> · siempre disponible</span>
                              : <span style={{ color: '#9A3412', fontWeight: 600 }}> · NO puede: {(p.prefRules || []).map(textoRegla).join(' · ')}</span>}
                            {partidosVinculados(p).length > 0 && (
                              <span style={{ color: '#3730A3', fontWeight: 600 }}> · 🔗 también juega: {partidosVinculados(p).map(v => `${v.cat} ${v.dia} ${v.hora}`).join(', ')}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {/* Resumen de disponibilidad de cada pareja por separado.
                    🅰 = pareja 1, 🅱 = pareja 2 — los mismos iconos aparecen
                    en las celdas de la grid indicando QUIÉN bloquea cada hora. */}
                {[
                  { p: match.p1, badge: '🅰' },
                  { p: match.p2, badge: '🅱' },
                ].map(({ p, badge }, idx) => {
                  if (!p || p.isBye || p.isPlaceholder || p.isPrelimPlaceholder) return null;
                  const rules = p.prefRules || [];
                  return (
                    <div key={`avail-${idx}`} style={{ padding: '0.6rem 0.85rem', borderRadius: '0.6rem', background: rules.length === 0 ? '#F0FDF4' : '#FFF7ED', border: `1px solid ${rules.length === 0 ? '#BBF7D0' : '#FED7AA'}` }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: 800, color: '#0F172A' }}>
                          {badge} <span style={{ marginLeft: '0.2rem' }}>{p.name}</span>
                        </span>
                        {rules.length === 0 ? (
                          <span style={{ fontSize: '0.72rem', color: '#15803D', fontWeight: 700 }}>✓ Sin bloqueos — siempre disponible</span>
                        ) : (
                          <span style={{ fontSize: '0.72rem', color: '#9A3412', fontWeight: 700 }}>⚠ NO disponible en:</span>
                        )}
                      </div>
                      {rules.length > 0 && (
                        <div style={{ marginTop: '0.35rem', display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                          {rules.map(r => (
                            <span key={r.id || r.day} style={{ fontSize: '0.7rem', color: '#9A3412', background: 'white', border: '1px solid #FED7AA', padding: '0.15rem 0.45rem', borderRadius: '0.3rem' }}>
                              {textoRegla(r)}
                            </span>
                          ))}
                        </div>
                      )}
                      {partidosVinculados(p).length > 0 && (
                        <div style={{ marginTop: '0.35rem', fontSize: '0.7rem', color: '#3730A3', fontWeight: 700, lineHeight: 1.5 }}>
                          🔗 Su jugador también juega en otra categoría (bloquea esas horas y el descanso):{' '}
                          {partidosVinculados(p).map(l => `${l.cat} ${l.dia} ${l.hora} en ${getCourtName(l.pista)}`).join(' · ')}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div style={{ display: 'flex', gap: '1.25rem', fontSize: '0.72rem', color: '#64748B', fontWeight: 600, flexWrap: 'wrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#F0FDF4', border: '1.5px solid #BBF7D0' }} /> Libre
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#FEE2E2', border: '1.5px solid #FECACA' }} /> Ocupada
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#DBEAFE', border: '1.5px solid #93C5FD' }} /> Selección actual
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#FED7AA', border: '1.5px solid #F97316' }} /> 🅰 o 🅱 bloquea
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#FB923C', border: '1.5px solid #C2410C' }} /> 🅰🅱 ambas bloquean
                  </span>
                  {hayDudas && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#FEF9C3', border: '1.5px solid #FACC15' }} /> ⚠ vale según quién gane
                    </span>
                  )}
                </div>

                <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '0.75rem' }}>
                  <table className="tm-tabla-horas" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC' }}>
                        <th style={{ textAlign: 'right', padding: '0.5rem 0.75rem', fontWeight: 700, color: '#64748B', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0' }}>Hora</th>
                        {courts.map(c => (
                          <th key={c} style={{ textAlign: 'center', padding: '0.5rem 0.75rem', fontWeight: 700, color: '#0F172A', fontSize: '0.78rem', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0', minWidth: '140px' }}>
                            {getCourtName(c)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {dayHours.map(hour => (
                        <tr key={hour}>
                          <td style={{ textAlign: 'right', padding: '0.45rem 0.75rem', color: '#475569', fontWeight: 700, borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0', whiteSpace: 'nowrap' }}>{hour}</td>
                          {courts.map(c => {
                            const slot = `${day} ${hour}`;
                            const info = occ[slot]?.[c];
                            const isCurrent = currentSlot === slot && currentCourt === c;
                            const isThisMatch = info?.matchId === match.id;
                            const occupied = !!info && !isThisMatch;
                            // Para cada lado: qué parejas de las que pueden llegar NO
                            // podrían a esta hora (no disponibles, o su partido anterior
                            // aún no ha terminado más el descanso).
                            const absCelda = parrillaEditor.abs(day, hour);
                            const estado = lados.map(l => {
                              const noPueden = l.lista.filter(p => !puedeJugar(p, l, slot, absCelda));
                              const porHora = !!(l.desde && absCelda != null && absCelda < l.desde.abs);
                              return { ...l, noPueden, nadie: l.lista.length > 0 && noPueden.length === l.lista.length, porHora };
                            });
                            const ladosNadie = estado.filter(e => e.nadie);
                            const ladosParcial = estado.filter(e => !e.nadie && e.noPueden.length > 0);
                            const pairBlocked = ladosNadie.length > 0 && !occupied && !isCurrent;
                            // Color más fuerte si ninguno de los dos lados puede
                            const bothBlocked = ladosNadie.length > 1 && pairBlocked;
                            const parcial = !pairBlocked && ladosParcial.length > 0 && !occupied && !isCurrent;
                            const soloPorHora = pairBlocked && ladosNadie.every(e => e.porHora);
                            const bg = occupied ? '#FEE2E2'
                              : isCurrent ? '#DBEAFE'
                              : bothBlocked ? '#FB923C'
                              : pairBlocked ? '#FED7AA'
                              : parcial ? '#FEF9C3'
                              : '#F0FDF4';
                            const border = occupied ? '1.5px solid #FECACA'
                              : isCurrent ? '1.5px solid #93C5FD'
                              : bothBlocked ? '1.5px solid #C2410C'
                              : pairBlocked ? '1.5px solid #F97316'
                              : parcial ? '1.5px solid #FACC15'
                              : '1.5px solid #BBF7D0';
                            const textColor = occupied ? '#B91C1C'
                              : isCurrent ? '#1D4ED8'
                              : bothBlocked ? '#7C2D12'
                              : pairBlocked ? '#9A3412'
                              : parcial ? '#854D0E'
                              : '#15803D';
                            // Etiqueta visual: indica QUIÉN bloquea
                            //   🅰 = lado 1, 🅱 = lado 2, 🅰🅱 = los dos
                            const blockBadge = ladosNadie.map(e => e.badge).join('');
                            const noPuedenParcial = ladosParcial.flatMap(e => e.noPueden.map(p => ({ p, badge: e.badge })));
                            const label = occupied ? info.label
                              : isCurrent ? 'Actual'
                              : soloPorHora ? `⏳ ${blockBadge} aún no llega`
                              : pairBlocked ? `${blockBadge} No disp.`
                              : parcial ? (noPuedenParcial.length <= 2
                                ? `⚠ No: ${noPuedenParcial.map(x => nombreCorto(x.p.name)).join(' · ')}`
                                : `⚠ No podrían ${noPuedenParcial.length} parejas`)
                              : hayDudas ? 'Libre · gane quien gane'
                              : 'Libre';
                            const nombresLado = (e) => e.lista.map(p => p.name).join(' / ');
                            const tooltip = occupied ? `Ocupada: ${info.label}`
                              : isCurrent ? 'Asignada a este partido'
                              : pairBlocked ? ladosNadie.map(e => (e.porHora
                                ? `${e.badge} Aún no puede llegar: puede jugar ${e.desde?.texto || ''}`
                                : `${e.badge} ${nombresLado(e)}: no ${e.lista.length === 1 ? 'puede' : 'puede ninguna'} a esta hora`)).join('\n')
                              : parcial ? `Libre, pero NO podrían jugar a esta hora:\n${noPuedenParcial.map(x => `${x.badge} ${x.p.name}`).join('\n')}\nSí valdría si llega cualquier otra.`
                              : hayDudas ? 'Libre: vale gane quien gane — pulsa para asignar'
                              : 'Libre — pulsa para asignar';
                            return (
                              <td key={c} style={{ padding: '0.25rem', borderBottom: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0' }}>
                                <button
                                  type="button"
                                  disabled={occupied}
                                  onClick={() => !occupied && commitEditingTime(day, hour, c)}
                                  style={{ width: '100%', minHeight: '40px', padding: '0.25rem 0.4rem', borderRadius: '0.4rem', background: bg, border, color: textColor, fontWeight: 700, fontSize: '0.7rem', cursor: occupied ? 'not-allowed' : 'pointer', textAlign: 'center', lineHeight: 1.3 }}
                                  title={tooltip}
                                >
                                  {label}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <button type="button" onClick={clearEditingTime} style={{ padding: '0.55rem 1rem', borderRadius: '0.625rem', border: '1.5px solid #FECACA', background: '#FEF2F2', color: '#DC2626', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer' }}>
                    Borrar horario (volverá a auto-asignarse)
                  </button>
                  <button type="button" onClick={() => setEditingTime(null)} style={{ padding: '0.55rem 1rem', borderRadius: '0.625rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer' }}>
                    Cerrar sin cambios
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Editor de pistas durante el torneo ── */}
      {/* ── Modal admin: listado de partidos por día ─────────────────────── */}
      {showMatchesList && (() => {
        const { items, byDay, dayKeys } = recogerPartidosPorDia(rounds, consRounds);

        return (
          <div onClick={() => setShowMatchesList(false)} className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}>
            <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '900px', marginTop: '2rem', marginBottom: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
              <div style={{ padding: '1.1rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0F172A' }}>📅 Partidos por día · {tConfig.name}</h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                    {items.length} partido{items.length === 1 ? '' : 's'} programado{items.length === 1 ? '' : 's'} en {dayKeys.length} día{dayKeys.length === 1 ? '' : 's'}.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    value={dayKeys.includes(matchesListDayFilter) ? matchesListDayFilter : 'all'}
                    onChange={e => setMatchesListDayFilter(e.target.value)}
                    title="Filtrar por día (también afecta al PDF descargado)"
                    style={{ padding: '0.45rem 0.7rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#0F172A', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}
                  >
                    <option value="all">Todos los días</option>
                    {dayKeys.map(d => (
                      <option key={d} value={d}>📅 {d} ({byDay[d].length})</option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleDownloadMatchesPDF(items, byDay, dayKeys, matchesListDayFilter)}
                    disabled={matchesListPdfLoading || dayKeys.length === 0}
                    title="Descarga un PDF nativo (no captura) con los partidos del día seleccionado"
                    style={{ padding: '0.5rem 0.9rem', borderRadius: '0.5rem', border: '1.5px solid #BBF7D0', background: '#F0FDF4', color: '#15803D', fontWeight: 700, fontSize: '0.78rem', cursor: matchesListPdfLoading ? 'wait' : 'pointer', opacity: matchesListPdfLoading ? 0.6 : 1 }}
                  >
                    {matchesListPdfLoading ? '⏳ Generando…' : '📄 Descargar PDF'}
                  </button>
                  <button onClick={() => setShowMatchesList(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
                </div>
              </div>
              <div style={{ padding: '1rem 1.5rem 1.5rem', maxHeight: '70vh', overflowY: 'auto' }}>
                {dayKeys.length === 0 ? (
                  <p style={{ margin: 0, color: '#94A3B8', fontStyle: 'italic', textAlign: 'center', padding: '2rem' }}>
                    Aún no hay partidos con horario asignado. Genera el cuadro o usa "Recalcular horarios" para asignar tiempos.
                  </p>
                ) : (
                  (matchesListDayFilter === 'all' || !dayKeys.includes(matchesListDayFilter) ? dayKeys : dayKeys.filter(d => d === matchesListDayFilter)).map(d => (
                    <div key={d} style={{ marginBottom: '1.25rem' }}>
                      <h4 style={{ margin: '0 0 0.5rem', padding: '0.45rem 0.85rem', fontSize: '0.85rem', fontWeight: 800, color: 'white', background: 'linear-gradient(135deg,#1E293B,#334155)', borderRadius: '0.5rem', display: 'inline-block' }}>
                        📅 {d} · {byDay[d].length} partido{byDay[d].length === 1 ? '' : 's'}
                      </h4>
                      <div className="tm-solo-movil">
                        {byDay[d].map((it, i) => {
                          const isP1Win = it.winner && it.winner === it.p1;
                          const isP2Win = it.winner && it.winner === it.p2;
                          const roundName = it.isPrelim ? 'Previa' : (it.roundName || `R${it.round + 1}`);
                          return (
                            <div key={i} style={{ border: '1px solid #E2E8F0', borderRadius: '0.6rem', padding: '0.55rem 0.7rem', marginBottom: '0.45rem', backgroundColor: it.winner ? '#F0FDF4' : 'white' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.3rem' }}>
                                <span style={{ fontWeight: 800, color: '#0F172A', fontSize: '0.9rem', whiteSpace: 'nowrap' }}>{it.hour} · {getCourtName(it.court)}</span>
                                <span style={{ fontSize: '0.68rem', color: it.isCons ? '#D97706' : '#64748B', fontWeight: 700, textAlign: 'right' }}>{it.cat} · {it.isCons ? '🥈 ' : ''}{roundName}</span>
                              </div>
                              <div style={{ fontSize: '0.82rem', fontWeight: isP1Win ? 800 : 600, color: isP1Win ? '#15803D' : '#0F172A' }}>{it.p1} {isP1Win && '🏆'}</div>
                              <div style={{ fontSize: '0.82rem', fontWeight: isP2Win ? 800 : 600, color: isP2Win ? '#15803D' : '#0F172A' }}>{it.p2} {isP2Win && '🏆'}</div>
                              {it.score && <div style={{ marginTop: '0.25rem', fontSize: '0.76rem', color: '#15803D', fontWeight: 700 }}>{it.score}</div>}
                            </div>
                          );
                        })}
                      </div>
                      <div className="tm-solo-escritorio" style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '0.6rem' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                          <thead>
                            <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em', width: '70px' }}>Hora</th>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em', width: '90px' }}>Pista</th>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Categoría · Ronda</th>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Pareja 1</th>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Pareja 2</th>
                              <th style={{ padding: '0.45rem 0.6rem', textAlign: 'left', fontWeight: 700, color: '#475569', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Resultado</th>
                            </tr>
                          </thead>
                          <tbody>
                            {byDay[d].map((it, i) => {
                              const isP1Win = it.winner && it.winner === it.p1;
                              const isP2Win = it.winner && it.winner === it.p2;
                              const roundName = it.isPrelim ? 'Previa' : (it.roundName || `R${it.round + 1}`);
                              return (
                                <tr key={i} style={{ borderTop: '1px solid #F1F5F9', backgroundColor: it.winner ? '#F0FDF4' : 'white' }}>
                                  <td style={{ padding: '0.5rem 0.6rem', fontWeight: 800, color: '#0F172A' }}>{it.hour}</td>
                                  <td style={{ padding: '0.5rem 0.6rem', color: '#475569', fontWeight: 600 }}>{getCourtName(it.court)}</td>
                                  <td style={{ padding: '0.5rem 0.6rem' }}>
                                    <div style={{ fontWeight: 700, color: '#0F172A', fontSize: '0.78rem' }}>{it.cat}</div>
                                    <div style={{ fontSize: '0.7rem', color: it.isCons ? '#D97706' : '#64748B', fontWeight: 600 }}>{it.isCons ? '🥈 Consolación' : ''} {roundName}</div>
                                  </td>
                                  <td style={{ padding: '0.5rem 0.6rem', fontWeight: isP1Win ? 800 : 600, color: isP1Win ? '#15803D' : '#0F172A' }}>{it.p1} {isP1Win && '🏆'}</td>
                                  <td style={{ padding: '0.5rem 0.6rem', fontWeight: isP2Win ? 800 : 600, color: isP2Win ? '#15803D' : '#0F172A' }}>{it.p2} {isP2Win && '🏆'}</td>
                                  <td style={{ padding: '0.5rem 0.6rem', color: it.score ? '#15803D' : '#CBD5E1', fontWeight: 700, fontSize: '0.78rem' }}>{it.score || '—'}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Visor del cuadro entero (móvil): árbol con zoom, solo lectura ── */}
      {cuadroCompleto && (() => {
        const datos = cuadroCompleto.isCons ? (consRounds[cuadroCompleto.cat] || []) : (rounds[cuadroCompleto.cat] || []);
        return (
          <div onClick={() => setCuadroCompleto(null)} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.75)', zIndex: 1100, display: 'flex', alignItems: 'stretch', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: 'white', width: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div style={{ padding: '0.7rem 0.9rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: cuadroCompleto.isCons ? '#D97706' : '#0F172A', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {cuadroCompleto.isCons ? '🥈 Consolación' : '🥇 Principal'} · {cuadroCompleto.cat}
                  </h3>
                  <p style={{ margin: '0.1rem 0 0', fontSize: '0.72rem', color: '#64748B' }}>Pellizca o usa los botones para ampliar. Para editar, vuelve al cuadro por rondas.</p>
                </div>
                <button onClick={() => setCuadroCompleto(null)} style={{ background: '#F1F5F9', border: 'none', cursor: 'pointer', color: '#0F172A', fontSize: '0.9rem', lineHeight: 1, padding: '0.6rem 0.8rem', borderRadius: '0.6rem', fontWeight: 800, flexShrink: 0 }}>✕ Cerrar</button>
              </div>
              <div style={{ flex: 1, minHeight: 0, padding: '0.5rem', display: 'flex', flexDirection: 'column' }}>
                <CuadroArbol rondas={datos} esCons={cuadroCompleto.isCons} courtNames={tConfig.courtNames} rellenar />
              </div>
            </div>
          </div>
        );
      })()}

      {showCourtsEditor && (
        <div onClick={() => setShowCourtsEditor(false)} className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '560px', marginTop: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>🏟️ Pistas del torneo</h3>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                  Ajusta pistas, horarios y a qué categorías se asigna cada una. Pulsa "Aplicar y recalcular horarios" para llevar los cambios al cuadro actual. Los horarios manuales no se mueven.
                </p>
              </div>
              <button onClick={() => setShowCourtsEditor(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
            </div>
            <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#334155' }}>Número de pistas</label>
                <input
                  type="number" min="1" max="20"
                  value={tConfig.courtsCount}
                  onChange={e => {
                    const n = Math.max(1, parseInt(e.target.value || '1', 10));
                    // Limpiar courtStartHours fuera de rango
                    const next = {};
                    for (let c = 1; c <= n; c++) {
                      if (tConfig.courtStartHours?.[c]) next[c] = tConfig.courtStartHours[c];
                    }
                    setTConfig({ ...tConfig, courtsCount: n, courtStartHours: next });
                  }}
                  style={{ width: '120px', padding: '0.65rem 0.75rem', borderRadius: '0.625rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', fontWeight: 700, fontSize: '1rem' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', fontWeight: 700, color: '#334155' }}>Nombre y hora de apertura por pista</label>
                <p style={{ margin: '0 0 0.6rem', fontSize: '0.74rem', color: '#64748B', lineHeight: 1.4 }}>
                  Pon un nombre personalizado si quieres que aparezca en lugar de "Pista N" (ej. "Pista Municipal"). La hora controla a partir de cuándo está disponible esa pista (deja la del torneo si no abre más tarde).
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {Array.from({ length: tConfig.courtsCount }, (_, i) => i + 1).map(courtNum => (
                    <div key={courtNum} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.6rem', borderRadius: '0.5rem', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', flexWrap: 'wrap' }}>
                      <span style={{ minWidth: '60px', fontWeight: 700, fontSize: '0.78rem', color: '#94A3B8' }}>#{courtNum}</span>
                      <input
                        type="text"
                        placeholder={`Pista ${courtNum}`}
                        value={tConfig.courtNames?.[courtNum] || ''}
                        onChange={e => setTConfig({ ...tConfig, courtNames: { ...tConfig.courtNames, [courtNum]: e.target.value } })}
                        style={{ flex: '2 1 140px', minWidth: 0, padding: '0.45rem 0.6rem', borderRadius: '0.4rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', fontSize: '0.85rem', color: '#0F172A', fontWeight: 600 }}
                      />
                      <select
                        value={tConfig.courtStartHours?.[courtNum] || tConfig.startHour}
                        onChange={e => setTConfig({ ...tConfig, courtStartHours: { ...tConfig.courtStartHours, [courtNum]: e.target.value } })}
                        style={{ flex: '1 1 120px', minWidth: 0, padding: '0.45rem 0.6rem', borderRadius: '0.4rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', cursor: 'pointer', fontSize: '0.85rem' }}
                      >
                        {HOURS.slice(HOURS.indexOf(tConfig.startHour), HOURS.indexOf(tConfig.endHour) + 1).map(h => (
                          <option key={h} value={h}>Desde {h}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
              {/* ── Pistas asignadas por categoría (mismo control que en config) ── */}
              <div style={{ padding: '0.85rem', backgroundColor: '#F0F9FF', borderRadius: '0.65rem', border: '1px solid #BAE6FD' }}>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.82rem', fontWeight: 800, color: '#075985' }}>
                  🏟️ Pistas asignadas por categoría
                </label>
                <p style={{ margin: '0 0 0.55rem', fontSize: '0.72rem', color: '#0369A1', lineHeight: 1.5 }}>
                  Marca en qué pistas se podrá programar cada categoría (cuadro principal y consolación). Si no marcas ninguna, el auto-programador podrá usar cualquier pista del torneo. Pulsa "Aplicar y recalcular horarios" para aplicarlo al cuadro actual.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {tConfig.categories.split(',').map(c => c.trim()).filter(Boolean).map(cat => {
                    const courtsAvailable = Array.from({ length: tConfig.courtsCount || 1 }, (_, i) => i + 1);
                    const mainAllowed = tConfig.courtsByCategory?.[cat]?.main || [];
                    const consAllowed = tConfig.courtsByCategory?.[cat]?.cons || [];
                    const toggleCourt = (kind, courtN) => {
                      const current = tConfig.courtsByCategory?.[cat]?.[kind] || [];
                      const next = current.includes(courtN) ? current.filter(c => c !== courtN) : [...current, courtN].sort((a, b) => a - b);
                      setTConfig({
                        ...tConfig,
                        courtsByCategory: {
                          ...tConfig.courtsByCategory,
                          [cat]: { ...(tConfig.courtsByCategory?.[cat] || {}), [kind]: next },
                        },
                      });
                    };
                    const renderRow = (kind, label, allowed) => (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <span style={{ minWidth: '85px', fontSize: '0.74rem', color: '#0F172A', fontWeight: 700 }}>{label}</span>
                        {courtsAvailable.map(c => {
                          const checked = allowed.includes(c);
                          return (
                            <button
                              key={c}
                              type="button"
                              onClick={() => toggleCourt(kind, c)}
                              style={{ padding: '0.25rem 0.5rem', borderRadius: '0.35rem', border: `1.5px solid ${checked ? '#0EA5E9' : '#CBD5E1'}`, background: checked ? '#0EA5E9' : 'white', color: checked ? 'white' : '#475569', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}
                              title={getCourtName(c)}
                            >
                              {getCourtName(c)}
                            </button>
                          );
                        })}
                        {allowed.length === 0 && (
                          <span style={{ fontSize: '0.68rem', color: '#94A3B8', fontStyle: 'italic' }}>(todas)</span>
                        )}
                      </div>
                    );
                    return (
                      <div key={cat} style={{ padding: '0.55rem 0.7rem', borderRadius: '0.45rem', background: 'white', border: '1px solid #BAE6FD', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.78rem', color: '#075985' }}>{cat}</span>
                        {renderRow('main', 'Principal', mainAllowed)}
                        {renderRow('cons', 'Consolación', consAllowed)}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                <button onClick={() => setShowCourtsEditor(false)} style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer' }}>
                  Cerrar
                </button>
                <button
                  onClick={() => { setShowCourtsEditor(false); recomputeAllAutoTimes(); }}
                  style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: 'none', background: '#16A34A', color: 'white', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer' }}
                >
                  Aplicar y recalcular horarios
                </button>
              </div>
            </div>
          </div>
        </div>
      )}


      <style>{`
        .tm-header-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
        .tm-header-info { flex: 1; min-width: 220px; }
        .tm-btn-group { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: flex-start; }
        .tm-deadline-row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; margin-top: 0.5rem; }
        .tm-deadline-row input { min-width: 130px; }
        @media (max-width: 480px) {
          .tm-btn-group button { font-size: 0.72rem !important; padding: 0.45rem 0.6rem !important; }
          .tm-header-info h2 { font-size: 1.15rem !important; }
        }
      `}</style>
      <div style={{ marginBottom: '1rem' }}>
         <button onClick={() => onBack(tConfig.name)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem', padding: 0 }}>
            ← Volver al panel de Todos los Torneos
         </button>
      </div>
      <ServerClockBanner />
      <div className="tm-header-row">
        <div className="tm-header-info">
          <h2 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.02em' }}>Torneo: {tConfig.name}</h2>
          <p style={{ margin: '0.2rem 0', fontSize: '0.85rem', color: '#64748B', fontWeight: 600 }}>{fmtDateDisplay(tConfig.startDate)} — {fmtDateDisplay(tConfig.endDate)} · {tConfig.startHour} a {tConfig.endHour}</p>
          <p style={{ margin: '0.1rem 0', fontSize: '0.8rem', color: '#64748B', fontWeight: 600 }}>
            {tConfig.matchDurationByCategory
              ? Object.entries(tConfig.matchDurationByCategory).map(([cat, dur]) => `${cat}: ${dur} min`).join(' · ')
              : `${tConfig.matchDuration ?? 60} min`}
          </p>
          <p style={{ margin: 0, fontSize: '0.8rem', color: '#94A3B8' }}>Introduce el resultado de cada partido (ej. 6-4 6-3) y el ganador avanza solo.</p>
          <div className="tm-deadline-row">
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#92400E', whiteSpace: 'nowrap' }}>Plazo inscripción:</span>
            <input type="date" value={tConfig.registrationDeadline || ''} max={tConfig.startDate || ''} onChange={e => setTConfig({...tConfig, registrationDeadline: e.target.value})} style={{ padding: '0.3rem 0.5rem', borderRadius: '0.4rem', border: '1.5px solid #FDE68A', fontSize: '0.8rem', cursor: 'pointer', backgroundColor: '#FFFBEB', boxSizing: 'border-box' }} />
            <input type="time" value={tConfig.registrationDeadlineTime || '23:59'} onChange={e => setTConfig({...tConfig, registrationDeadlineTime: e.target.value})} style={{ padding: '0.3rem 0.5rem', borderRadius: '0.4rem', border: '1.5px solid #FDE68A', fontSize: '0.8rem', cursor: 'pointer', backgroundColor: '#FFFBEB', boxSizing: 'border-box' }} />
            {publishedId && (
              <button onClick={handleUpdateDeadline} style={{ padding: '0.3rem 0.75rem', borderRadius: '0.4rem', backgroundColor: '#D97706', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Guardar
              </button>
            )}
            {publishedId && (
              <button onClick={toggleRegistrationClosed} style={{ padding: '0.3rem 0.75rem', borderRadius: '0.4rem', backgroundColor: tConfig.registrationClosed ? '#16A34A' : '#DC2626', color: 'white', border: 'none', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {tConfig.registrationClosed ? '🔓 Reabrir' : '🔒 Cerrar inscripción'}
              </button>
            )}
          </div>
          {!isExporting && typeof tConfig.avisoPublico === 'string' && tConfig.avisoPublico.trim() && (
            <div style={{ marginTop: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', padding: '0.45rem 0.7rem', borderRadius: '0.5rem', background: '#FFFBEB', border: '1px solid #FCD34D', fontSize: '0.78rem', color: '#78350F' }}>
              <span style={{ fontWeight: 800 }}>📢 Aviso en la web:</span>
              <span style={{ flex: 1, minWidth: '12rem' }}>«{tConfig.avisoPublico.trim()}»</span>
              <button
                type="button"
                onClick={async () => {
                  const ok = await confirmDialog('¿Quitar el aviso de la web del torneo?', { title: 'Quitar aviso', okText: 'Quitar aviso', cancelText: 'No' });
                  if (!ok) return;
                  setTConfig(prev => {
                    const { avisoPublico: _quitado, ...resto } = prev;
                    return resto;
                  });
                  toast('Aviso quitado de la web.', 'success');
                }}
                style={{ padding: '0.25rem 0.6rem', borderRadius: '0.4rem', border: '1.5px solid #F59E0B', background: 'white', color: '#92400E', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer', whiteSpace: 'nowrap' }}
              >
                Quitar aviso
              </button>
            </div>
          )}
        </div>
        <div className="tm-btn-group">
          {!isExporting && (
            <>
              {/* Acciones PRIMARIAS — siempre visibles. Solo las 3 que se
                  usan en cada sesión: publicar/notificar, ver partidos del
                  día, recalcular horarios automáticos. */}
              <button
                onClick={handlePublishBracket}
                title={tConfig.bracketPublished ? 'Avisar a los jugadores de que el cuadro se ha actualizado' : 'Publicar el cuadro y avisar a los jugadores por correo'}
                style={{ padding: '0.6rem 1.1rem', borderRadius: '0.5rem', border: 'none', background: tConfig.bracketPublished ? 'linear-gradient(135deg,#2563EB,#1D4ED8)' : 'linear-gradient(135deg,#16A34A,#15803D)', color: 'white', fontWeight: 800, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap', boxShadow: tConfig.bracketPublished ? '0 4px 12px rgba(37,99,235,0.25)' : '0 4px 12px rgba(22,163,74,0.25)' }}
              >
                {tConfig.bracketPublished ? '🔔 Notificar actualización' : '🚀 Publicar cuadro'}
              </button>
              <button
                onClick={() => setShowMatchesList(true)}
                title="Listado de TODOS los partidos agrupados por día y ordenados por hora."
                style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #C4B5FD', backgroundColor: '#F5F3FF', color: '#6D28D9', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}
              >
                📅 Partidos por día
              </button>
              <button
                onClick={abrirJugadores}
                title="Lista de todos los jugadores por categoría, con sus teléfonos. Se puede descargar en PDF."
                style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #FECACA', backgroundColor: '#FEF2F2', color: '#B91C1C', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}
              >
                👥 Jugadores (PDF)
              </button>
              <button
                onClick={recomputeAllAutoTimes}
                title="Re-asigna horarios de todos los partidos respetando afinidad de jugadores, orden entre rondas y cupo de pistas. No toca los horarios que hayas puesto manualmente."
                style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #BFDBFE', backgroundColor: '#EFF6FF', color: '#1D4ED8', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}
              >
                🔄 Recalcular horarios
              </button>

              {/* Acciones SECUNDARIAS / destructivas — en un dropdown para no
                  saturar la cabecera. El stopPropagation evita que el listener
                  global de "click fuera" cierre el menú al pulsar el botón. */}
              <div className="tm-menu-mas" style={{ position: 'relative' }} onClick={e => e.stopPropagation()}>
                <button
                  onClick={() => setActionsMenuOpen(v => !v)}
                  style={{ padding: '0.6rem 1rem', borderRadius: '0.5rem', border: '1.5px solid #E2E8F0', backgroundColor: actionsMenuOpen ? '#F1F5F9' : 'white', color: '#475569', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                  title="Más acciones del torneo"
                >
                  ⚙️ Más <span style={{ fontSize: '0.65rem', color: '#94A3B8' }}>{actionsMenuOpen ? '▲' : '▼'}</span>
                </button>
                {actionsMenuOpen && (
                  <div
                    className="tm-menu-mas-lista"
                    style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, minWidth: '240px', background: 'white', border: '1px solid #E2E8F0', borderRadius: '0.75rem', boxShadow: '0 10px 30px rgba(15,23,42,0.12)', padding: '0.45rem', zIndex: 100, display: 'flex', flexDirection: 'column', gap: '0.2rem' }}
                  >
                    <button
                      onClick={() => { setActionsMenuOpen(false); setShowCourtsEditor(true); }}
                      style={{ padding: '0.55rem 0.75rem', borderRadius: '0.5rem', border: 'none', background: 'transparent', color: '#9A3412', fontWeight: 700, cursor: 'pointer', fontSize: '0.84rem', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#FFF7ED'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <span style={{ width: '1.4rem' }}>🏟️</span> Gestionar pistas
                    </button>
                    <button
                      onClick={() => { setActionsMenuOpen(false); setPhase('setup'); }}
                      style={{ padding: '0.55rem 0.75rem', borderRadius: '0.5rem', border: 'none', background: 'transparent', color: '#475569', fontWeight: 700, cursor: 'pointer', fontSize: '0.84rem', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#F8FAFC'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <span style={{ width: '1.4rem' }}>⬅️</span> Volver a inscripción
                    </button>

                    <div style={{ height: '1px', background: '#E2E8F0', margin: '0.3rem 0.25rem' }} />
                    <div style={{ padding: '0.2rem 0.75rem 0.1rem', fontSize: '0.65rem', fontWeight: 800, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Zona peligrosa</div>

                    <button
                      onClick={async () => {
                        setActionsMenuOpen(false);
                        const ok = await confirmDialog(
                          '¿Reiniciar resultados? Se borrarán todos los ganadores y marcadores, pero las parejas quedarán en el mismo sitio del cuadro. La consolación (o las eliminatorias finales) se vaciará: vuelve a generarla cuando haya nuevos perdedores.',
                          { title: 'Reiniciar resultados', okText: 'Reiniciar', danger: true }
                        );
                        if (ok) {
                          // Solo se vacían los huecos que un RESULTADO produjo.
                          // No vale "todo lo que no sea R0": en liguilla cada
                          // jornada es una ronda con parejas reales, con ronda
                          // previa las parejas directas viven en R1, y los
                          // avances por BYE hay que volver a aplicarlos.
                          const resetMain = (allRounds) =>
                            Object.fromEntries(Object.entries(allRounds).map(([cat, catRounds]) => {
                              // Asientos (ronda:partido:lado) que un RESULTADO
                              // rellenó: solo esos se vacían. Vaciar "por id de
                              // ganador" borraba también a las parejas directas
                              // que viven en R1 con ronda previa cuando ya
                              // habían ganado su partido.
                              const fed = new Set();
                              catRounds.forEach((rm, r) => {
                                if (r >= catRounds.length - 1) return;
                                rm.forEach(m => {
                                  if (!m.winner || m.isRR) return;
                                  const slot = Number.isFinite(m.nextSlot) ? m.nextSlot : m.matchIndex;
                                  fed.add(`${r + 1}:${Math.floor(slot / 2)}:${slot % 2 === 0 ? 'p1' : 'p2'}`);
                                });
                              });
                              const next = catRounds.map((rm, rIdx) => rm.map(m => ({
                                ...m, winner: null, score: null,
                                p1: fed.has(`${rIdx}:${m.matchIndex}:p1`) ? null : m.p1,
                                p2: fed.has(`${rIdx}:${m.matchIndex}:p2`) ? null : m.p2,
                              })));
                              // Ronda previa: vuelve el placeholder "Ganador previa N" al hueco del principal
                              (next[0] || []).forEach(m => {
                                if (m.isPrelim && Number.isFinite(m.nextSlot) && next[1]) {
                                  const tgt = next[1][Math.floor(m.nextSlot / 2)];
                                  const side = m.nextSlot % 2 === 0 ? 'p1' : 'p2';
                                  if (tgt && !tgt[side]) tgt[side] = { id: `prelim-winner-${cat}-${m.matchIndex}`, name: `Ganador previa ${m.matchIndex + 1}`, isPrelimPlaceholder: true, prelimMatchIdx: m.matchIndex };
                                }
                              });
                              // Byes: mismo auto-avance que al generar el cuadro (conservando
                              // horarios). En TODAS las rondas: con previa, R1 puede llevar
                              // byes de seguridad.
                              const savedTimes = next.map(rm => rm.map(m => m.time));
                              if (!next[0]?.[0]?.isRR) next.forEach((rm, r) => {
                                if (r >= next.length - 1) return;
                                rm.forEach(m => {
                                  if (m.p1?.isBye && m.p2 && !m.p2.isBye && !m.p2.isPrelimPlaceholder) advanceWinnerMut(next, r, m.matchIndex, m.p2);
                                  else if (m.p2?.isBye && m.p1 && !m.p1.isBye && !m.p1.isPrelimPlaceholder) advanceWinnerMut(next, r, m.matchIndex, m.p1);
                                });
                              });
                              next.forEach((rm, r) => rm.forEach((m, i) => { if (!m.time && savedTimes[r][i]) m.time = savedTimes[r][i]; }));
                              return [cat, next];
                            }));
                          setRounds(prev => resetMain(prev));
                          // La consolación / KO se deriva de los resultados que
                          // acabamos de borrar: se vacía para regenerarla.
                          setConsRounds({});
                          toast('Resultados reiniciados. La consolación se ha vaciado: vuelve a generarla cuando haya nuevos perdedores.', 'success');
                        }
                      }}
                      style={{ padding: '0.55rem 0.75rem', borderRadius: '0.5rem', border: 'none', background: 'transparent', color: '#DC2626', fontWeight: 700, cursor: 'pointer', fontSize: '0.84rem', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#FEF2F2'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <span style={{ width: '1.4rem' }}>↺</span> Reiniciar resultados
                    </button>
                    <button
                      onClick={async () => {
                        setActionsMenuOpen(false);
                        const ok = await confirmDialog(
                          '¿Volver a sortear el cuadro? Se perderán todos los resultados actuales y se generará un nuevo orden aleatorio con las mismas parejas.',
                          { title: 'Re-sortear cuadro', okText: 'Re-sortear', danger: true }
                        );
                        if (ok) generateBracket();
                      }}
                      style={{ padding: '0.55rem 0.75rem', borderRadius: '0.5rem', border: 'none', background: 'transparent', color: '#B45309', fontWeight: 700, cursor: 'pointer', fontSize: '0.84rem', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#FFFBEB'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <span style={{ width: '1.4rem' }}>🎲</span> Re-sortear cuadro
                    </button>
                    <button
                      onClick={async () => {
                        setActionsMenuOpen(false);
                        const ok = await confirmDialog(
                          '¿Deshacer el sorteo? Se borrarán TODOS los cuadros (principal y consolación) y el cuadro dejará de ser público. Las parejas inscritas y la configuración del torneo se conservan.',
                          { title: 'Deshacer sorteo', okText: 'Deshacer sorteo', danger: true }
                        );
                        if (!ok) return;
                        const newTConfig = { ...tConfig, bracketPublished: false };
                        setRounds({});
                        setConsRounds({});
                        setTConfig(newTConfig);
                        setPhase('setup');
                        if (publishedId) {
                          try {
                            const config = { ...newTConfig, rounds: {}, consRounds: {}, participants, phase: 'setup' };
                            const { error } = await escribirConfig(config);
                            if (error) throw error;
                            toast('Sorteo deshecho. Las parejas siguen inscritas y puedes volver a sortear cuando quieras.', 'success');
                          } catch (e) {
                            console.error(e);
                            toast('Error al guardar en la base de datos: ' + (e.message || e), 'error');
                          }
                        } else {
                          toast('Sorteo deshecho.', 'success');
                        }
                      }}
                      title="Vacía los cuadros principal y de consolación, deja de publicarlo, pero mantiene las parejas y la configuración intactas."
                      style={{ padding: '0.55rem 0.75rem', borderRadius: '0.5rem', border: 'none', background: 'transparent', color: '#B91C1C', fontWeight: 700, cursor: 'pointer', fontSize: '0.84rem', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#FEF2F2'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                    >
                      <span style={{ width: '1.4rem' }}>🗑️</span> Deshacer sorteo
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Mapa de disponibilidad también en la zona de cuadros */}
      {!isExporting && renderMapaDisponibilidad()}
      {renderModalJugadores()}

      {Object.keys(rounds).map(cat => {
         const catRounds = rounds[cat] || [];
         const catCons = consRounds[cat] || [];
         if (catRounds.length === 0) return null;
         const isLiguilla = tConfig.formatByCategory?.[cat] === 'liguilla' || catRounds[0]?.[0]?.isRR;

         if (isLiguilla) {
           // Clasificación con desempates (misma lógica que la web pública).
           const standings = computeLiguillaStandings(catRounds);
           const liguillaExportId = `export-liguilla-${cat.replace(/\s+/g, '_')}`;
           const liguillaTitle = `${tConfig.formatByCategory?.[cat] === 'liguilla_ko' ? 'Liguilla + KO' : 'Liguilla'} · ${cat}`;
           return (
             <div key={cat} id={liguillaExportId} style={{ marginBottom: '4rem', backgroundColor: isExporting === liguillaExportId ? '#FFFFFF' : 'transparent' }}>
               <div style={{ padding: '1rem 1.5rem', backgroundColor: '#1E293B', borderRadius: '1rem', marginBottom: '2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                 <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 800, color: 'white' }}>
                   {isExporting === liguillaExportId
                     ? `${tConfig.name} - ${liguillaTitle}`
                     : `Categoría: ${cat} — ${tConfig.formatByCategory?.[cat] === 'liguilla_ko' ? 'Liguilla + KO' : 'Liguilla'}`}
                 </h2>
                 <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                   {!isExporting && (
                     <button onClick={() => handleDownloadPDF(liguillaExportId, liguillaTitle)} style={{ background: 'none', border: 'none', color: '#93C5FD', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                       <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                       Exportar PDF
                     </button>
                   )}
                   {!isExporting && tConfig.formatByCategory?.[cat] === 'liguilla_ko' && (!consRounds[cat] || consRounds[cat].length === 0) && (
                     <button onClick={() => generateLiguillaKO(cat)} style={{ padding: '0.5rem 1rem', borderRadius: '0.5rem', border: 'none', backgroundColor: '#F59E0B', color: 'white', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem' }}>
                       🏆 Generar Eliminatorias Finales
                     </button>
                   )}
                 </div>
               </div>
               {/* Standings */}
               <div style={{ backgroundColor: 'white', borderRadius: '1rem', border: '1px solid #E2E8F0', overflow: 'hidden', marginBottom: '2rem' }}>
                 <div style={{ padding: '0.75rem 1.25rem', backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                   <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 800, color: '#0F172A' }}>Clasificación</h3>
                 </div>
                 <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                   <thead><tr style={{ backgroundColor: '#F8FAFC' }}>
                     {['#', 'Pareja', 'PJ', 'PG', 'PP', 'Pts'].map(h => (
                       <th key={h} style={{ padding: '0.6rem 0.75rem', textAlign: h === 'Pareja' ? 'left' : 'center', color: '#64748B', fontWeight: 700, fontSize: '0.75rem', borderBottom: '1px solid #E2E8F0' }}>{h}</th>
                     ))}
                   </tr></thead>
                   <tbody>
                     {standings.map((s, i) => (
                       <tr key={s.pair.id} style={{ borderBottom: '1px solid #F1F5F9', backgroundColor: i === 0 ? '#F0FDF4' : 'white' }}>
                         <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center', fontWeight: 800, color: i === 0 ? '#16A34A' : '#94A3B8' }}>{i + 1}</td>
                         <td style={{ padding: '0.6rem 0.75rem', fontWeight: 700, color: '#0F172A' }}>{s.pair.name}</td>
                         <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center', color: '#475569' }}>{s.pj}</td>
                         <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center', color: '#16A34A', fontWeight: 700 }}>{s.pg}</td>
                         <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center', color: '#DC2626', fontWeight: 700 }}>{s.pp}</td>
                         <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center', fontWeight: 900, color: i === 0 ? '#16A34A' : '#0F172A' }}>{s.pts}</td>
                       </tr>
                     ))}
                   </tbody>
                 </table>
               </div>
               {/* Rounds */}
               {catRounds.map((roundMatches, rIdx) => (
                 <div key={rIdx} style={{ marginBottom: '1.5rem' }}>
                   <h4 style={{ margin: '0 0 0.75rem', fontSize: '0.78rem', fontWeight: 800, color: '#16A34A', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Jornada {rIdx + 1}</h4>
                   <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                     {roundMatches.map(match => (
                       <div key={match.id} style={{ backgroundColor: 'white', border: '1.5px solid #E2E8F0', borderRadius: '0.75rem', overflow: 'hidden' }}>
                         <div style={{ backgroundColor: '#F8FAFC', padding: '0.35rem 0.75rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                           {(() => {
                             // 3 estados de header:
                             //  · "Horario X" / "Horario por definir": ambas parejas reales conocidas
                             //  · "Esperando rival": una real + la otra placeholder/null
                             //  · "Esperando rondas previas": ambas placeholder/null
                             const isReal = (p) => p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
                             const realCount = (isReal(match.p1) ? 1 : 0) + (isReal(match.p2) ? 1 : 0);
                             const label = match.timeManual && match.time
                               ? displayTime(match.time)
                               : realCount === 2
                                 ? (match.time ? displayTime(match.time) : (match.sinHueco ? '⚠️ Sin hueco en el torneo' : 'Horario por definir'))
                                 : realCount === 1
                                   ? 'Esperando rival'
                                   : 'Esperando rondas previas';
                             const dimmed = realCount < 2 && !match.timeManual;
                             return (
                               <span style={{ fontSize: '0.65rem', fontWeight: 700, color: dimmed ? '#CBD5E1' : '#64748B' }}>
                                 {label}
                               </span>
                             );
                           })()}
                           {!isExporting && <button onClick={() => handleEditTime(match, false, cat)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', padding: '0.1rem' }}><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button>}
                         </div>
                         <div style={{ display: 'flex', alignItems: 'center' }}>
                           {[{ player: match.p1, side: 'p1' }, { player: match.p2, side: 'p2' }].map(({ player, side }, sIdx) => {
                             const isWinner = match.winner?.id === player?.id;
                             return (
                               <div key={side} style={{ flex: 1, padding: '0.6rem 0.75rem', backgroundColor: isWinner ? '#DCFCE7' : 'transparent', borderRight: sIdx === 0 ? '1px solid #E2E8F0' : 'none', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                 <span style={{ fontSize: '0.85rem', fontWeight: isWinner ? 800 : 600, color: isWinner ? '#16A34A' : '#334155', flex: 1 }}>{player?.name}</span>
                                 {match.score && <div style={{ display: 'flex', gap: '0.15rem' }}>{parseScore(match.score, sIdx).map((s, i) => <span key={i} style={{ fontSize: '0.72rem', fontWeight: 800, background: isWinner ? '#16A34A' : '#E2E8F0', color: isWinner ? 'white' : '#475569', borderRadius: '3px', padding: '0.05rem 0.25rem' }}>{s}</span>)}</div>}
                                 {isWinner && <span style={{ fontSize: '0.85rem' }}>🏆</span>}
                               </div>
                             );
                           })}
                         </div>
                         {!isExporting && (
                           <div style={{ padding: '0.4rem 0.5rem', borderTop: '1px solid #F1F5F9' }}>
                             {editingScoreId === match.id ? (
                               <>
                                 <div style={{ display: 'flex', gap: '0.3rem' }}>
                                   <input autoFocus type="text" placeholder="Ej: 6-4 3-6 7-5" value={scoreInput} onChange={e => setScoreInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleScoreSubmit(match, scoreInput, false, cat); if (e.key === 'Escape') { setEditingScoreId(null); setScoreInput(''); } }} style={{ flex: 1, padding: '0.35rem 0.5rem', border: '1.5px solid #CBD5E1', borderRadius: '0.4rem', fontSize: '0.78rem' }} />
                                   <button onClick={() => handleScoreSubmit(match, scoreInput, false, cat)} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#16A34A', color: 'white', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700 }}>✓</button>
                                   <button onClick={() => { setEditingScoreId(null); setScoreInput(''); }} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#F1F5F9', color: '#64748B', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700 }}>✕</button>
                                 </div>
                                 <div style={{ display: 'flex', gap: '0.3rem', marginTop: '0.3rem' }}>
                                   {[match.p1, match.p2].map((p, i) => (
                                     <button key={i} onClick={() => handleSetWinner(match, p, false, cat, scoreInput)} title="Fijar ganador a mano (W.O., retirada...)" style={{ flex: 1, minWidth: 0, padding: '0.25rem 0.4rem', border: '1px solid #FDE68A', borderRadius: '0.4rem', backgroundColor: '#FFFBEB', color: '#92400E', cursor: 'pointer', fontSize: '0.66rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>🏆 {p?.name}</button>
                                   ))}
                                 </div>
                                 <p style={{ margin: '0.3rem 0 0', fontSize: '0.62rem', color: '#16A34A', fontWeight: 600, textAlign: 'center' }}>
                                   ✨ El ganador se detecta automáticamente; si no es posible (W.O., retirada), márcalo con 🏆
                                 </p>
                               </>
                             ) : (
                               <button onClick={() => { setEditingScoreId(match.id); setScoreInput(match.score || ''); }} style={{ width: '100%', background: match.score ? 'transparent' : '#F0FDF4', border: match.score ? 'none' : '1px solid #BBF7D0', borderRadius: '0.4rem', cursor: 'pointer', color: match.score ? '#64748B' : '#15803D', fontSize: '0.72rem', fontWeight: 700, textAlign: 'center', padding: '0.35rem 0.5rem' }}>
                                 {match.score ? `✎ ${match.score}` : '+ Introducir resultado (auto-detecta ganador)'}
                               </button>
                             )}
                           </div>
                         )}
                       </div>
                     ))}
                   </div>
                 </div>
               ))}

               {/* Eliminatorias Finales (cuando format === 'liguilla_ko') */}
               {tConfig.formatByCategory?.[cat] === 'liguilla_ko' && consRounds[cat]?.length > 0 && (
                 <div style={{ marginTop: '2rem', padding: '1.25rem', backgroundColor: '#FFFBEB', borderRadius: '1rem', border: '1.5px solid #FDE68A' }}>
                   <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                     <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#92400E' }}>🏆 Eliminatorias Finales</h3>
                     {!isExporting && (
                       <button onClick={() => setConsRounds(prev => ({ ...prev, [cat]: [] }))} style={{ background: 'none', border: 'none', color: '#DC2626', fontWeight: 700, cursor: 'pointer', fontSize: '0.78rem' }}>
                         Borrar y regenerar
                       </button>
                     )}
                   </div>
                   {consRounds[cat].map((roundMatches, kIdx) => {
                     const totalKoRounds = consRounds[cat].length;
                     const left = totalKoRounds - kIdx;
                     const roundLabel = left === 1 ? 'Final' : left === 2 ? 'Semifinales' : left === 3 ? 'Cuartos' : `Ronda ${kIdx + 1}`;
                     return (
                       <div key={kIdx} style={{ marginBottom: '1.25rem' }}>
                         <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.78rem', fontWeight: 800, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{roundLabel}</h4>
                         <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                           {roundMatches.map(match => (
                             <div key={match.id} style={{ backgroundColor: 'white', border: '1.5px solid #FDE68A', borderRadius: '0.625rem', overflow: 'hidden' }}>
                               {match.isThirdPlace && (
                                 <div style={{ padding: '0.2rem 0.6rem', backgroundColor: '#FEF3C7', fontSize: '0.65rem', fontWeight: 800, color: '#92400E', textTransform: 'uppercase' }}>3º y 4º puesto</div>
                               )}
                               <div style={{ display: 'flex', alignItems: 'center' }}>
                                 {[{ player: match.p1, side: 'p1' }, { player: match.p2, side: 'p2' }].map(({ player, side }, sIdx) => {
                                   const isWinner = match.winner?.id === player?.id;
                                   return (
                                     <div key={side} style={{ flex: 1, padding: '0.5rem 0.7rem', backgroundColor: isWinner ? '#DCFCE7' : 'transparent', borderRight: sIdx === 0 ? '1px solid #FDE68A' : 'none', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                       <span style={{ fontSize: '0.82rem', fontWeight: isWinner ? 800 : 600, color: isWinner ? '#16A34A' : (player ? '#334155' : '#CBD5E1'), flex: 1 }}>
                                         {player ? player.name : 'Por definir'}
                                       </span>
                                       {isWinner && <span>🏆</span>}
                                     </div>
                                   );
                                 })}
                               </div>
                               {!isExporting && match.p1 && match.p2 && (
                                 <div style={{ padding: '0.3rem 0.5rem', borderTop: '1px solid #FEF3C7' }}>
                                   {editingScoreId === match.id ? (
                                     <>
                                       <div style={{ display: 'flex', gap: '0.3rem' }}>
                                         <input autoFocus type="text" placeholder="Ej: 6-4 6-3" value={scoreInput} onChange={e => setScoreInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleScoreSubmit(match, scoreInput, true, cat); if (e.key === 'Escape') { setEditingScoreId(null); setScoreInput(''); } }} style={{ flex: 1, padding: '0.3rem 0.5rem', border: '1.5px solid #CBD5E1', borderRadius: '0.4rem', fontSize: '0.78rem' }} />
                                         <button onClick={() => handleScoreSubmit(match, scoreInput, true, cat)} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#16A34A', color: 'white', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700 }}>✓</button>
                                         <button onClick={() => { setEditingScoreId(null); setScoreInput(''); }} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#F1F5F9', color: '#64748B', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700 }}>✕</button>
                                       </div>
                                       <div style={{ display: 'flex', gap: '0.3rem', marginTop: '0.3rem' }}>
                                         {[match.p1, match.p2].map((p, i) => (
                                           <button key={i} onClick={() => handleSetWinner(match, p, true, cat, scoreInput)} title="Fijar ganador a mano (W.O., retirada...)" style={{ flex: 1, minWidth: 0, padding: '0.25rem 0.4rem', border: '1px solid #FDE68A', borderRadius: '0.4rem', backgroundColor: '#FFFBEB', color: '#92400E', cursor: 'pointer', fontSize: '0.66rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>🏆 {p?.name}</button>
                                         ))}
                                       </div>
                                     </>
                                   ) : (
                                     <button onClick={() => { setEditingScoreId(match.id); setScoreInput(match.score || ''); }} style={{ width: '100%', background: match.score ? 'transparent' : '#F0FDF4', border: match.score ? 'none' : '1px solid #BBF7D0', borderRadius: '0.4rem', cursor: 'pointer', color: match.score ? '#64748B' : '#15803D', fontSize: '0.72rem', fontWeight: 700, textAlign: 'center', padding: '0.3rem 0.5rem' }}>
                                       {match.score ? `✎ ${match.score}` : '+ Introducir resultado'}
                                     </button>
                                   )}
                                 </div>
                               )}
                             </div>
                           ))}
                         </div>
                       </div>
                     );
                   })}
                 </div>
               )}
             </div>
           );
         }

         return (
            <div key={cat} style={{ marginBottom: '4rem' }}>
               <div className="tm-cab-cat" style={{ padding: '1rem 1.5rem', backgroundColor: '#1E293B', color: 'white', borderRadius: '1rem', marginBottom: '2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 800, color: 'white' }}>Categoría: {cat}</h2>
                  {!isExporting && catCons.length === 0 && (
                    <button onClick={() => generateConsolation(cat)} style={{ padding: '0.5rem 1rem', borderRadius: '0.5rem', border: 'none', backgroundColor: '#F59E0B', color: 'white', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem' }}>
                      🏆 Generar Consolación ({cat})
                    </button>
                  )}
               </div>

              {[
                { title: `🥇 Principal · ${cat}`, data: catRounds, isCons: false, id: `export-main-${cat.replace(/\s+/g, '_')}` },
                { title: `🥈 Consolación · ${cat}`, data: catCons, isCons: true, id: `export-cons-${cat.replace(/\s+/g, '_')}` }
              ].map(bracket => {
                if (!bracket.data || bracket.data.length === 0) return null;
                const swapKey = `${bracket.isCons}-${cat}`;
                const isSwapping = !!swapMode[swapKey];
                return (
                  <div id={bracket.id} key={bracket.title} className="tm-caja-cuadro" style={{ padding: '1.5rem', backgroundColor: '#FAFAF9', borderRadius: '1rem', marginBottom: '3rem', borderTop: bracket.isCons ? '2px dashed #E2E8F0' : 'none', marginTop: bracket.isCons ? '2rem' : '0' }}>
                    <div className="tm-cab-cuadro" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                      <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: bracket.isCons ? '#D97706' : '#0F172A' }}>
                        {isExporting === bracket.id ? `${tConfig.name} - ${bracket.title}` : bracket.title}
                      </h3>
                      <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        {!isExporting && (
                          <>
                            <button
                              onClick={() => toggleSwapMode(swapKey)}
                              style={{ background: 'none', border: 'none', color: isSwapping ? '#D97706' : '#7C3AED', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
                            >
                              🔀 {isSwapping ? (selectedSwapSlot?.key === swapKey ? 'Selecciona 2ª pareja…' : 'Cancelar edición') : 'Editar orden'}
                            </button>
                            <button onClick={() => descargarCuadroPdf(cat, bracket.isCons)} style={{ background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                              Exportar PDF
                            </button>
                          </>
                        )}
                        {bracket.isCons && !isExporting && (
                           <>
                             <button
                               onClick={() => resolveAllConsPlaceholders(cat)}
                               title="Pasa a la siguiente ronda las parejas que están esperando un rival que no va a llegar"
                               style={{ background: 'none', border: 'none', color: '#0EA5E9', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
                             >
                               ⏭️ Pasar parejas en espera
                             </button>
                             <button onClick={() => setConsRounds(prev => ({...prev, [cat]: []}))} style={{ background: 'none', border: 'none', color: '#EF4444', fontWeight: 600, cursor: 'pointer', fontSize: '0.85rem' }}>Restaurar Consolación</button>
                           </>
                        )}
                      </div>
                    </div>
                    {isSwapping && (
                      <div style={{ backgroundColor: '#FEF3C7', border: '1px solid #FCD34D', borderRadius: '0.5rem', padding: '0.6rem 1rem', marginBottom: '1rem', fontSize: '0.82rem', color: '#92400E', fontWeight: 600 }}>
                        🔀 Modo edición: haz clic en dos parejas de la <strong>primera ronda</strong> para intercambiarlas de posición.
                      </div>
                    )}
            
            {/* Principal: izquierda → derecha (R0 → Final).
                Consolación: derecha → izquierda (Final → R0) para distinguir
                visualmente del principal. Conservamos originalIdx para que
                getRoundName y la lógica de swap (rIdx === 0) sigan
                funcionando con el índice real. */}
            {(() => {
              const indexedRounds = bracket.data.map((round, originalIdx) => ({ round, originalIdx }));
              const todasLasRondas = bracket.isCons ? [...indexedRounds].reverse() : indexedRounds;
              // Móvil: una sola ronda a la vez. Por defecto, la primera con
              // partidos listos para jugar; si no queda ninguno, la final.
              const esReal = (p) => !!p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
              const pendientesDe = (r) => (r || []).filter(m => m && !m.winner && esReal(m.p1) && esReal(m.p2)).length;
              const claveRonda = `${bracket.isCons}-${cat}`;
              const primeraPendiente = bracket.data.findIndex(r => pendientesDe(r) > 0);
              const rondaPorDefecto = primeraPendiente >= 0 ? primeraPendiente : bracket.data.length - 1;
              const rondaElegida = esMovil && !isExporting ? (rondaMovil[claveRonda] ?? rondaPorDefecto) : null;
              const renderedRounds = rondaElegida === null ? todasLasRondas : todasLasRondas.filter(r => r.originalIdx === rondaElegida);
              const verTrofeo = rondaElegida === null || rondaElegida === bracket.data.length - 1;
              // Altura mínima dinámica: cada match real de R0 necesita ~190px
              // (header + 2 parejas + botón resultado + botón pasar). Sin esto
              // la columna se queda corta y las cards se cortan a mitad —
              // sobre todo en cuartos con muchos botones.
              // Se pintan todos los partidos de la primera ronda (solo BYE
              // contra BYE deja un hueco, del mismo alto), así que cuentan todos.
              const r0RealCount = (bracket.data[0] || []).filter(Boolean).length;
              const dynMinHeight = Math.max(350, r0RealCount * 195);
              return (
            <>
            {rondaElegida !== null && (
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.8rem' }}>
                {todasLasRondas.map(({ round: r, originalIdx }) => {
                  const pend = pendientesDe(r);
                  const activa = originalIdx === rondaElegida;
                  const colorActivo = bracket.isCons ? '#D97706' : '#16A34A';
                  return (
                    <button
                      key={originalIdx}
                      type="button"
                      onClick={() => setRondaMovil(prev => ({ ...prev, [claveRonda]: originalIdx }))}
                      style={{ flexShrink: 0, padding: '0.45rem 0.8rem', borderRadius: '999px', border: `1.5px solid ${activa ? colorActivo : '#CBD5E1'}`, background: activa ? colorActivo : 'white', color: activa ? 'white' : '#475569', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                    >
                      {getRoundName(originalIdx, bracket.data)}
                      {pend > 0 && (
                        <span title="Partidos por jugar" style={{ fontSize: '0.68rem', fontWeight: 800, padding: '0 0.4rem', borderRadius: '999px', background: activa ? 'rgba(255,255,255,0.3)' : '#FEF3C7', color: activa ? 'white' : '#B45309' }}>{pend}</span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCuadroCompleto({ cat, isCons: bracket.isCons })}
                  style={{ flexShrink: 0, padding: '0.45rem 0.8rem', borderRadius: '999px', border: '1.5px solid #1B3A6E', background: '#1B3A6E', color: 'white', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', whiteSpace: 'nowrap' }}
                >
                  🔍 Cuadro entero
                </button>
              </div>
            )}
            <div style={rondaElegida !== null ? { display: 'flex', flexDirection: 'column', gap: '1rem', paddingBottom: '0.5rem' } : { display: 'flex', overflowX: 'auto', gap: '2.5rem', paddingBottom: '2rem', minHeight: `${dynMinHeight}px`, alignItems: 'stretch' }}>
              {/* En consolación, trofeo a la IZQUIERDA (al lado de la final
                  que ya está a la izquierda por el reverse). En principal
                  va a la derecha (al final del recorrido visual). */}
              {bracket.isCons && verTrofeo && (
                <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: '180px' }}>
                  <h4 style={{ textAlign: 'center', color: '#D97706', fontSize: '0.85rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '1rem' }}>
                    🏆 Campeón Consolación
                  </h4>
                  <div style={{ backgroundColor: '#FFFBEB', border: `2px solid #FDE68A`, borderRadius: '0.75rem', padding: '1.5rem', textAlign: 'center', boxShadow: '0 10px 15px -3px rgba(217, 119, 6, 0.2)' }}>
                    <span style={{ fontSize: '1.1rem', fontWeight: 900, color: '#D97706' }}>
                      {bracket.data[bracket.data.length - 1]?.[0]?.winner?.name || 'TBD'}
                    </span>
                  </div>
                </div>
              )}
              {renderedRounds.map(({ round: roundMatches, originalIdx: rIdx }) => (
                <div key={`round-${rIdx}`} style={rondaElegida !== null ? { display: 'flex', flexDirection: 'column', minWidth: 0, width: '100%' } : { display: 'flex', flexDirection: 'column', minWidth: '220px' }}>
                  <h4 style={{ textAlign: 'center', color: bracket.isCons ? '#D97706' : '#16A34A', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 0.5rem 0', padding: '0.35rem 0.75rem', backgroundColor: bracket.isCons ? '#FFFBEB' : '#F0FDF4', borderRadius: '0.5rem', border: `1px solid ${bracket.isCons ? '#FDE68A' : '#DCFCE7'}`, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {getRoundName(rIdx, bracket.data)}
                  </h4>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                  {roundMatches.map(match => {
                    const isBothBye = match.p1?.isBye && match.p2?.isBye;
                    // Se pintan TODOS los partidos, también «por definir
                    // contra BYE» (como «pareja contra BYE» en el principal),
                    // para que el cuadro sea uno normal y cada tarjeta quede a
                    // la altura de su partido siguiente. Antes se escondían,
                    // las de debajo subían y la consolación salía descolocada
                    // (Fernando arriba aunque su partido es el de abajo). Solo
                    // BYE contra BYE deja un hueco vacío.
                    if (isBothBye) return <div key={`slot-${match.id}`} style={{ flex: 1 }} aria-hidden="true" />;
                    // BRACKET ALIGNMENT: cada match se envuelve en un slot
                    // `flex: 1`. Como todas las columnas tienen la misma
                    // altura (alignItems: stretch en el padre), cada match
                    // de R(n+1) ocupa el doble de espacio vertical que los
                    // de R(n) y queda CENTRADO entre sus dos predecesores.
                    // Esto es lo que da la forma piramidal estándar del cuadro.
                    return (
                    <div key={`slot-${match.id}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0.5rem 0' }}>
                    <div key={match.id} style={{ backgroundColor: 'white', border: '1.5px solid #E2E8F0', borderRadius: '0.75rem', overflow: 'hidden', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)' }}>
                      {(!match.p1?.isBye && !match.p2?.isBye) && (
                        <div style={{ backgroundColor: '#F8FAFC', padding: '0.4rem 0.75rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          {(() => {
                            // Mismo criterio que en liguilla — 3 estados:
                            //  ambas reales → horario / "Horario por definir"
                            //  solo una real → "Esperando rival"
                            //  ninguna real → "Esperando rondas previas"
                            const isReal = (p) => p && !p.isBye && !p.isPlaceholder && !p.isPrelimPlaceholder;
                            const realCount = (isReal(match.p1) ? 1 : 0) + (isReal(match.p2) ? 1 : 0);
                            const label = match.timeManual && match.time
                              ? displayTime(match.time)
                              : realCount === 2
                                ? (match.time ? displayTime(match.time) : (match.sinHueco ? '⚠️ Sin hueco en el torneo' : 'Horario por definir'))
                                : realCount === 1
                                  ? 'Esperando rival'
                                  : 'Esperando rondas previas';
                            const dimmed = realCount < 2 && !match.timeManual;
                            return (
                              <span style={{ fontSize: '0.65rem', fontWeight: 700, color: dimmed ? '#CBD5E1' : '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                {label}
                              </span>
                            );
                          })()}
                          {!isExporting && (
                             <button onClick={() => handleEditTime(match, bracket.isCons, cat)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', padding: '0.2rem' }}>
                               <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                             </button>
                          )}
                        </div>
                      )}
                      
                      {(['p1', 'p2']).map((side, sIdx) => {
                        const player = match[side];
                        const isWinner = match.winner?.id === player?.id;
                        const isSelected = isSwapping && selectedSwapSlot?.key === swapKey && selectedSwapSlot?.matchIdx === match.matchIndex && selectedSwapSlot?.side === side && rIdx === 0;
                        // Un partido ya jugado no se reordena (se borraría su resultado)
                        const swappable = isSwapping && rIdx === 0 && !player?.isBye && !match.score && !(match.winner && !match.p1?.isBye && !match.p2?.isBye);
                        const baseBg = isWinner ? (bracket.isCons ? '#FEF3C7' : '#DCFCE7') : (sIdx === 1 ? '#F8FAFC' : 'transparent');
                        const bg = isSelected ? '#EDE9FE' : baseBg;
                        return (
                          <div
                            key={side}
                            onClick={swappable ? () => handleSwapPlayers(cat, bracket.isCons, match.matchIndex, side) : undefined}
                            style={{ padding: '0.6rem 0.75rem', backgroundColor: bg, borderBottom: sIdx === 0 ? '1.5px solid #F1F5F9' : 'none', cursor: swappable ? 'pointer' : 'default', transition: 'background-color 0.2s', display: 'flex', alignItems: 'center', gap: '0.4rem', outline: isSelected ? '2px solid #7C3AED' : 'none' }}
                          >
                            {swappable && <span style={{ fontSize: '0.7rem', color: isSelected ? '#7C3AED' : '#A78BFA', flexShrink: 0 }}>⇄</span>}
                            {(() => {
                              // Si el player es un placeholder, lo pintamos
                              // en gris claro + cursiva para que se distinga
                              // visualmente de una pareja real. Reduce la
                              // confusi\u00F3n cuando un real ("Nico Morales")
                              // aparece al lado de un "Perdedor por definir".
                              const isPlaceholder = player?.isPlaceholder || player?.isPrelimPlaceholder;
                              const winnerColor = bracket.isCons ? '#D97706' : '#16A34A';
                              const baseColor = isSelected ? '#7C3AED' : (isWinner ? winnerColor : '#334155');
                              const color = isPlaceholder ? '#94A3B8' : baseColor;
                              return (
                                <span style={{ fontSize: '0.82rem', fontWeight: isWinner ? 800 : (isPlaceholder ? 500 : 600), color, fontStyle: isPlaceholder ? 'italic' : 'normal', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {player ? player.name : '\u00A0'}
                                </span>
                              );
                            })()}
                            {match.score && (
                              <div style={{ display: 'flex', gap: '0.2rem', flexShrink: 0 }}>
                                {parseScore(match.score, sIdx).map((s, i) => (
                                  <span key={i} style={{ fontSize: '0.72rem', fontWeight: 800, background: isWinner ? (bracket.isCons ? '#F59E0B' : '#16A34A') : '#E2E8F0', color: isWinner ? 'white' : '#475569', borderRadius: '3px', padding: '0.05rem 0.3rem', minWidth: '1.2rem', textAlign: 'center' }}>{s}</span>
                                ))}
                              </div>
                            )}
                            {isWinner && <span style={{ fontSize: '0.9rem', flexShrink: 0 }}>🏆</span>}
                          </div>
                        );
                      })}

                      {(!match.p1?.isBye && !match.p2?.isBye) && !isExporting && (() => {
                        // El botón "Introducir resultado" solo tiene sentido cuando AMBAS
                        // parejas son reales y conocidas. Si alguna sigue siendo un placeholder
                        // o aún no se ha resuelto la ronda anterior, mostramos un aviso
                        // y deshabilitamos la edición.
                        const ready = isRealPair(match.p1) && isRealPair(match.p2);
                        if (!ready) {
                          return (
                            <div style={{ padding: '0.4rem 0.5rem', borderTop: '1px solid #F1F5F9' }}>
                              <div style={{ width: '100%', textAlign: 'center', color: '#94A3B8', fontSize: '0.7rem', fontWeight: 700, padding: '0.35rem 0.5rem', background: '#F8FAFC', borderRadius: '0.4rem' }}>
                                ⏳ Esperando ganador de la ronda anterior
                              </div>
                            </div>
                          );
                        }
                        return (
                          <div style={{ padding: '0.4rem 0.5rem', borderTop: '1px solid #F1F5F9' }}>
                            {editingScoreId === match.id ? (
                              <>
                                <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                                  <input
                                    autoFocus
                                    type="text"
                                    placeholder="Ej: 6-4 3-6 7-5"
                                    value={scoreInput}
                                    onChange={e => setScoreInput(e.target.value)}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') handleScoreSubmit(match, scoreInput, bracket.isCons, cat);
                                      if (e.key === 'Escape') { setEditingScoreId(null); setScoreInput(''); }
                                    }}
                                    style={{ flex: 1, padding: '0.35rem 0.5rem', border: '1.5px solid #CBD5E1', borderRadius: '0.4rem', fontSize: '0.78rem', fontFamily: 'inherit', minWidth: 0 }}
                                  />
                                  <button onClick={() => handleScoreSubmit(match, scoreInput, bracket.isCons, cat)} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#16A34A', color: 'white', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700, fontFamily: 'inherit' }}>✓</button>
                                  <button onClick={() => { setEditingScoreId(null); setScoreInput(''); }} style={{ padding: '0.3rem 0.5rem', border: 'none', borderRadius: '0.4rem', backgroundColor: '#F1F5F9', color: '#64748B', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700, fontFamily: 'inherit' }}>✕</button>
                                </div>
                                <div style={{ display: 'flex', gap: '0.3rem', marginTop: '0.3rem' }}>
                                  {[match.p1, match.p2].map((p, i) => (
                                    <button key={i} onClick={() => handleSetWinner(match, p, bracket.isCons, cat, scoreInput)} title="Fijar ganador a mano (W.O., retirada...)" style={{ flex: 1, minWidth: 0, padding: '0.25rem 0.4rem', border: '1px solid #FDE68A', borderRadius: '0.4rem', backgroundColor: '#FFFBEB', color: '#92400E', cursor: 'pointer', fontSize: '0.66rem', fontWeight: 700, fontFamily: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>🏆 {p?.name}</button>
                                  ))}
                                </div>
                                <p style={{ margin: '0.3rem 0 0', fontSize: '0.62rem', color: '#16A34A', fontWeight: 600, textAlign: 'center' }}>
                                  ✨ El ganador se detecta automáticamente; si no es posible (W.O., retirada), márcalo con 🏆
                                </p>
                              </>
                            ) : (
                              <>
                                <button onClick={() => { setEditingScoreId(match.id); setScoreInput(match.score || ''); }} style={{ width: '100%', background: match.score ? 'transparent' : '#F0FDF4', border: match.score ? 'none' : '1px solid #BBF7D0', borderRadius: '0.4rem', cursor: 'pointer', color: match.score ? '#64748B' : '#15803D', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'inherit', textAlign: 'center', padding: '0.35rem 0.5rem' }}>
                                  {match.score ? `✎ ${match.score}` : '+ Introducir resultado (auto-detecta ganador)'}
                                </button>
                                {bracket.isCons && !match.score && match.round + 1 < catCons.length && (() => {
                                  // Solo si el hueco del partido hermano en la siguiente ronda sigue libre
                                  const nxt = catCons[match.round + 1]?.[Math.floor(match.matchIndex / 2)];
                                  const sib = match.matchIndex % 2 === 0 ? nxt?.p2 : nxt?.p1;
                                  return !(sib && !sib.isBye);
                                })() && (
                                  <button
                                    onClick={() => handleAdvanceMatchWhole(match, cat)}
                                    title="Mueve el partido entero a la siguiente ronda sin jugarlo aquí"
                                    style={{ width: '100%', marginTop: '0.3rem', background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: '0.4rem', cursor: 'pointer', color: '#B45309', fontSize: '0.7rem', fontWeight: 700, fontFamily: 'inherit', textAlign: 'center', padding: '0.3rem 0.5rem' }}
                                  >
                                    ↗ Pasar partido completo a siguiente ronda
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                    </div>
                    );
                  })}
                  </div>
                </div>
              ))}

              {/* En principal, trofeo a la DERECHA (al final del recorrido). */}
              {!bracket.isCons && verTrofeo && (
                <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: '180px' }}>
                  <h4 style={{ textAlign: 'center', color: '#F59E0B', fontSize: '0.85rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '1rem' }}>
                    Campeón Absoluto
                  </h4>
                  <div style={{ backgroundColor: '#FEF3C7', border: `2px solid #F59E0B`, borderRadius: '0.75rem', padding: '1.5rem', textAlign: 'center', boxShadow: '0 10px 15px -3px rgba(245, 158, 11, 0.2)' }}>
                    <span style={{ fontSize: '1.1rem', fontWeight: 900, color: '#D97706' }}>
                      {bracket.data[bracket.data.length - 1]?.[0]?.winner?.name || 'TBD'}
                    </span>
                  </div>
                </div>
              )}
            </div>
            </>
              );
            })()}
          </div>
        );
      })}
            </div>
         );
      })}

      {/* ── Selector de destinatarios para el correo del cuadro ── */}
      {recipientPickerOpen && (() => {
        const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const validEmailsOf = (r) => [r.player1_email, r.player2_email]
          .map(e => (e || '').trim().toLowerCase())
          .filter(e => emailRe.test(e));
        const byCat = recipientPickerData.reduce((acc, r) => {
          const c = r.category || 'Sin categoría';
          (acc[c] = acc[c] || []).push(r);
          return acc;
        }, {});
        const allIds = recipientPickerData.map(r => r.id);
        const selectAll = () => setRecipientPickerSelected(new Set(allIds));
        const selectNone = () => setRecipientPickerSelected(new Set());
        const toggle = (id) => setRecipientPickerSelected(prev => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        });
        const toggleCategory = (cat) => {
          const ids = byCat[cat].map(r => r.id);
          const allOn = ids.every(id => recipientPickerSelected.has(id));
          setRecipientPickerSelected(prev => {
            const next = new Set(prev);
            if (allOn) ids.forEach(id => next.delete(id));
            else ids.forEach(id => next.add(id));
            return next;
          });
        };
        const selectedCount = recipientPickerSelected.size;
        const emailCount = recipientPickerData
          .filter(r => recipientPickerSelected.has(r.id))
          .reduce((acc, r) => acc + validEmailsOf(r).length, 0);
        const isUpdate = recipientPickerKind === 'updated';
        return (
          <div onClick={() => !recipientPickerSending && setRecipientPickerOpen(false)} className="tm-modal-overlay" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '1rem', overflowY: 'auto' }}>
            <div onClick={e => e.stopPropagation()} className="tm-modal-box" style={{ background: 'white', borderRadius: '1.25rem', width: '100%', maxWidth: '620px', marginTop: '2rem', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 4rem)' }}>
              <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>
                    {isUpdate ? '🔄 Notificar cuadro actualizado' : '📧 Avisar parejas del cuadro'}
                  </h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                    Marca las parejas que deben recibir el correo. Se mandan en tandas para no saltarse el límite de Resend.
                  </p>
                </div>
                <button onClick={() => !recipientPickerSending && setRecipientPickerOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: '1.4rem', lineHeight: 1, padding: '0.2rem' }}>✕</button>
              </div>
              <div style={{ padding: '0.75rem 1.5rem', borderBottom: '1px solid #E2E8F0', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', background: '#F8FAFC' }}>
                <button onClick={selectAll} style={{ padding: '0.35rem 0.8rem', borderRadius: '0.5rem', border: '1.5px solid #BBF7D0', background: '#F0FDF4', color: '#15803D', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer' }}>
                  ✓ Marcar todas
                </button>
                <button onClick={selectNone} style={{ padding: '0.35rem 0.8rem', borderRadius: '0.5rem', border: '1.5px solid #E2E8F0', background: 'white', color: '#64748B', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer' }}>
                  ✕ Desmarcar todas
                </button>
                <div style={{ flex: 1 }} />
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0F172A' }}>
                  {selectedCount} de {recipientPickerData.length} parejas · {emailCount} correos
                </span>
              </div>
              <div style={{ padding: '0.75rem 1.5rem', borderBottom: '1px solid #E2E8F0' }}>
                <label htmlFor="nota-correo-cuadro" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#0F172A', marginBottom: '0.35rem' }}>
                  ✏️ Mensaje para los jugadores <span style={{ fontWeight: 600, color: '#64748B' }}>(opcional, sale destacado en el correo)</span>
                </label>
                <textarea
                  id="nota-correo-cuadro"
                  value={recipientPickerNota}
                  onChange={e => setRecipientPickerNota(e.target.value.slice(0, 600))}
                  disabled={recipientPickerSending}
                  rows={2}
                  placeholder="Ej.: Por motivos de afinidad horaria de las parejas, hemos tenido que modificar el cuadro."
                  style={{ width: '100%', boxSizing: 'border-box', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', border: '1.5px solid #CBD5E1', fontSize: '0.85rem', fontFamily: 'inherit', resize: 'vertical' }}
                />
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '0.75rem 1.5rem' }}>
                {Object.entries(byCat).map(([cat, list]) => {
                  const ids = list.map(r => r.id);
                  const allOn = ids.every(id => recipientPickerSelected.has(id));
                  const someOn = !allOn && ids.some(id => recipientPickerSelected.has(id));
                  return (
                    <div key={cat} style={{ marginBottom: '1rem' }}>
                      <button
                        type="button"
                        onClick={() => toggleCategory(cat)}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', width: '100%', textAlign: 'left', padding: '0.5rem 0.6rem', borderRadius: '0.5rem', border: 'none', background: '#F1F5F9', cursor: 'pointer', marginBottom: '0.4rem' }}
                      >
                        <span style={{ fontSize: '0.95rem' }}>{allOn ? '☑️' : (someOn ? '◼️' : '⬜')}</span>
                        <span style={{ fontWeight: 800, color: '#0F172A', fontSize: '0.85rem' }}>{cat}</span>
                        <span style={{ fontSize: '0.72rem', color: '#64748B', fontWeight: 600 }}>· {list.length} parejas</span>
                      </button>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', paddingLeft: '0.4rem' }}>
                        {list.map(r => {
                          const checked = recipientPickerSelected.has(r.id);
                          const valid = validEmailsOf(r);
                          return (
                            <label key={r.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.45rem 0.6rem', borderRadius: '0.5rem', cursor: 'pointer', background: checked ? '#F0FDF4' : 'transparent', border: `1px solid ${checked ? '#BBF7D0' : '#E2E8F0'}` }}>
                              <input type="checkbox" checked={checked} onChange={() => toggle(r.id)} style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#16A34A' }} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#0F172A' }}>
                                  {r.player1_name} y {r.player2_name}
                                </div>
                                <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '0.15rem', wordBreak: 'break-all' }}>
                                  {valid.length > 0 ? valid.join(' · ') : <em style={{ color: '#DC2626' }}>sin correo válido</em>}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div style={{ padding: '1rem 1.5rem', borderTop: '1px solid #E2E8F0', display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', background: '#F8FAFC' }}>
                <button
                  type="button"
                  disabled={recipientPickerSending}
                  onClick={() => setRecipientPickerOpen(false)}
                  style={{ padding: '0.65rem 1.2rem', borderRadius: '0.65rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#475569', fontWeight: 700, fontSize: '0.85rem', cursor: recipientPickerSending ? 'not-allowed' : 'pointer', opacity: recipientPickerSending ? 0.6 : 1 }}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={recipientPickerSending || selectedCount === 0}
                  onClick={sendBracketEmailsToSelected}
                  style={{ padding: '0.65rem 1.4rem', borderRadius: '0.65rem', border: 'none', background: selectedCount === 0 ? '#CBD5E1' : (isUpdate ? '#2563EB' : '#16A34A'), color: 'white', fontWeight: 800, fontSize: '0.85rem', cursor: (recipientPickerSending || selectedCount === 0) ? 'not-allowed' : 'pointer', opacity: recipientPickerSending ? 0.7 : 1 }}
                >
                  {recipientPickerSending ? 'Enviando…' : `📧 Enviar a ${selectedCount} pareja${selectedCount === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

const TournamentManager = () => {
  const { user } = useAuth();
  const [tournaments, setTournaments] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState(null);

  const [activeId, setActiveId] = useState(() => localStorage.getItem('adminActiveTournamentId') || null);
  // Copia siempre actual para leerla tras un await sin closure viejo.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const setActiveIdPersist = (id) => {
    setActiveId(id);
    activeIdRef.current = id;
    if (id) localStorage.setItem('adminActiveTournamentId', id);
    else localStorage.removeItem('adminActiveTournamentId');
  };

  const fetchTournaments = async () => {
    setListError(null);
    const { data, error } = await supabase
      .from('tournaments')
      .select('id, name, status, config, created_at')
      .order('created_at', { ascending: false });
    if (error) {
      setListError(error.message || 'Error al cargar torneos');
      setLoadingList(false);
      return;
    }
    setTournaments((data || []).map(t => ({
      id: t.id,
      name: t.name || 'Sin nombre',
      date: t.created_at,
      status: t.status,
      config: t.config || {},
    })));
    // Un activeId guardado en localStorage que ya no está en la BBDD
    // (borrado desde otro dispositivo) abría un editor "fantasma" cuyas
    // ediciones no iban a ninguna parte.
    const ids = new Set((data || []).map(t => t.id));
    if (activeIdRef.current && !ids.has(activeIdRef.current)) setActiveIdPersist(null);
    setLoadingList(false);
  };

  useEffect(() => {
    fetchTournaments();
    // Migración puntual: si quedó lista vieja en localStorage y no hay torneos en DB,
    // la subimos a Supabase una vez para no perder nada.
    (async () => {
      try {
        const legacy = localStorage.getItem('padel_medina_tournaments_list');
        if (!legacy) return;
        const list = JSON.parse(legacy);
        if (!Array.isArray(list) || list.length === 0) return;
        const { data: existing, error: exErr } = await supabase.from('tournaments').select('id').limit(1);
        // Si la consulta falla no sabemos si ya hay torneos: no insertar
        // (se reintenta en la próxima carga) para no duplicar.
        if (exErr) return;
        if (existing && existing.length > 0) {
          // Ya hay torneos en DB: solo limpiamos el legacy, no migramos para evitar duplicados.
          localStorage.removeItem('padel_medina_tournaments_list');
          return;
        }
        const rows = list.map(t => {
          let cfg = {};
          try { cfg = JSON.parse(localStorage.getItem(`padel_medina_tournament_${t.id}`) || '{}'); } catch {}
          const config = { ...(cfg.tConfig || {}), rounds: cfg.rounds || {}, consRounds: cfg.consRounds || {}, participants: cfg.participants || [], phase: cfg.phase || 'config' };
          return { name: t.name || 'Sin nombre', config, status: 'draft', admin_id: user?.id || null };
        });
        const { error: insErr } = await supabase.from('tournaments').insert(rows);
        if (insErr) throw insErr;
        localStorage.removeItem('padel_medina_tournaments_list');
        fetchTournaments();
      } catch (e) {
        console.warn('Migración de torneos localStorage → DB falló:', e);
      }
    })();
  }, []);

  const createNewTournament = async () => {
    const { data, error } = await supabase
      .from('tournaments')
      .insert({ name: 'Nuevo Torneo', config: {}, status: 'draft', admin_id: user?.id || null })
      .select('id, name, status, config, created_at')
      .single();
    if (error) {
      toast('Error al crear torneo: ' + error.message);
      return;
    }
    setTournaments(prev => [{ id: data.id, name: data.name, date: data.created_at, status: data.status, config: data.config || {} }, ...prev]);
    setActiveIdPersist(data.id);
  };

  const deleteTournament = async (id) => {
    // Avisar de las inscripciones con pago registrado que se van a perder.
    const { count: paidCount } = await supabase
      .from('tournament_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', id)
      .eq('payment_status', 'paid');
    const paidWarning = paidCount > 0
      ? `\n\n⚠️ Hay ${paidCount} inscripción(es) con pago registrado que se borrarán.`
      : '';
    const ok = await confirmDialog(
      '¿Estás seguro de que quieres eliminar este torneo permanentemente?\n\nTambién se borrarán todas las inscripciones asociadas.' + paidWarning,
      { title: 'Eliminar torneo', okText: 'Eliminar permanentemente', danger: true }
    );
    if (!ok) return;

    // 1) Borrar inscripciones asociadas primero (por si el FK no tiene ON DELETE CASCADE).
    const { error: regErr } = await supabase
      .from('tournament_registrations')
      .delete()
      .eq('tournament_id', id);
    if (regErr) {
      console.warn('Error borrando inscripciones:', regErr);
      toast('Error al borrar inscripciones: ' + regErr.message);
      return;
    }

    // 2) Borrar el torneo.
    const { error, count } = await supabase
      .from('tournaments')
      .delete({ count: 'exact' })
      .eq('id', id);
    if (error) {
      toast('Error al eliminar: ' + error.message);
      return;
    }
    if (count === 0) {
      // RLS bloqueó el borrado silenciosamente (no eres admin o no está aplicada la migración).
      toast('No se pudo eliminar el torneo. Verifica que estás logeado como admin y que la migración RLS está aplicada en Supabase.', 'error');
      return;
    }

    setTournaments(prev => prev.filter(t => t.id !== id));
    localStorage.removeItem(`padel_medina_tournament_${id}`);
  };

  const updateTournamentName = async (id, newName) => {
    if (!newName) return;
    setTournaments(prev => prev.map(t => t.id === id ? { ...t, name: newName } : t));
    const { error } = await supabase.from('tournaments').update({ name: newName }).eq('id', id);
    if (error) console.warn('Error actualizando nombre:', error);
  };

  // Sube a Supabase cualquier torneo que haya quedado en el localStorage de
  // este navegador (por usar una versión antigua de la app). Evita duplicados
  // comparando por nombre + startDate contra lo que ya exista en DB.
  const syncLocalTournamentsToDb = async () => {
    const found = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('padel_medina_tournament_')) continue;
      if (key === 'padel_medina_tournaments_list') continue;
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const data = JSON.parse(raw);
        // El editor escribe esta clave para CUALQUIER torneo abierto (con su
        // UUID de Supabase), no solo para los legacy (id numérico de
        // Date.now()). Los que nacieron en la BBDD no son candidatos: si no,
        // se re-subían (o resucitaban) como torneos nuevos en borrador.
        const localId = key.slice('padel_medina_tournament_'.length);
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localId);
        if (isUuid || (typeof data.publishedId === 'string' && data.publishedId)) continue;
        const cfg = data.tConfig || {};
        const name = cfg.name || data.name || null;
        if (!name) continue;
        const config = { ...cfg, rounds: data.rounds || {}, consRounds: data.consRounds || {}, participants: data.participants || [], phase: data.phase || 'config' };
        found.push({ name, config, startDate: cfg.startDate || null, localKey: key, localId });
      } catch {}
    }
    if (found.length === 0) {
      toast('No hay torneos locales pendientes de subir en este dispositivo.', 'error');
      return;
    }

    // Coger lo que ya está en DB para detectar duplicados por (nombre + startDate)
    const { data: existing, error: exErr } = await supabase
      .from('tournaments')
      .select('id, name, config');
    if (exErr) {
      toast('Error al consultar torneos existentes: ' + exErr.message);
      return;
    }
    const isDup = (candidate) => (existing || []).some(t =>
      (t.name || '').trim().toLowerCase() === candidate.name.trim().toLowerCase()
      && (t.config?.startDate || null) === (candidate.startDate || null)
    );
    const existingIds = new Set((existing || []).map(t => t.id));

    const toUpload = found.filter(f => !existingIds.has(f.localId) && !isDup(f));
    if (toUpload.length === 0) {
      toast(`Los ${found.length} torneos locales ya están en la base de datos. No se subió nada nuevo.`);
      return;
    }

    const rows = toUpload.map(f => ({
      name: f.name,
      config: f.config,
      status: 'draft',
      admin_id: user?.id || null,
    }));

    const { error: insErr } = await supabase.from('tournaments').insert(rows);
    if (insErr) {
      toast('Error al subir torneos: ' + insErr.message + '\n\nSi ves un error de RLS, aplica la migración 20260422_tournaments_admin_write.sql en Supabase.');
      return;
    }

    // Ya viven en la BBDD: la copia local no se vuelve a ofrecer.
    toUpload.forEach(f => localStorage.removeItem(f.localKey));
    toast(`✅ ${toUpload.length} torneo${toUpload.length === 1 ? '' : 's'} subido${toUpload.length === 1 ? '' : 's'} a la base de datos. Se verá${toUpload.length === 1 ? '' : 'n'} ahora desde cualquier dispositivo.`);
    fetchTournaments();
  };

  if (activeId) {
     // El nombre se guarda antes de recargar la lista: si no, el SELECT
     // podía adelantarse al UPDATE y mostrar el nombre viejo.
     return (
       <>
         <style>{ESTILOS_MOVIL}</style>
         <TournamentEditor tournamentKey={activeId} onBack={async (newName) => {
           if (newName) await updateTournamentName(activeId, newName);
           setActiveIdPersist(null);
           fetchTournaments();
         }} />
       </>
     );
  }

  return (
    <div style={{ maxWidth: '800px', margin: '0 auto', padding: '1rem' }}>
       <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.75rem', fontWeight: 900, color: '#0F172A' }}>Mis Torneos</h1>
            <p style={{ margin: '0.2rem 0 0', color: '#64748B', fontSize: '0.9rem' }}>Gestiona tus competiciones activas y crea nuevas.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              onClick={syncLocalTournamentsToDb}
              title="Sube a la base de datos cualquier torneo que haya quedado solo en el navegador (versión antigua de la app)."
              style={{ padding: '0.6rem 1rem', borderRadius: '0.75rem', backgroundColor: 'white', color: '#475569', fontWeight: 700, cursor: 'pointer', border: '1.5px solid #CBD5E1', fontSize: '0.82rem' }}
            >
              🔄 Sincronizar desde este dispositivo
            </button>
            <button onClick={createNewTournament} style={{ padding: '0.75rem 1.25rem', borderRadius: '0.75rem', backgroundColor: '#16A34A', color: 'white', fontWeight: 700, cursor: 'pointer', border: 'none', boxShadow: '0 4px 6px -1px rgba(22,163,74,0.2)' }}>
               ➕ Crear Nuevo Torneo
            </button>
          </div>
       </div>
       <p style={{ margin: '0 0 1.25rem', fontSize: '0.78rem', color: '#94A3B8', lineHeight: 1.5 }}>
         ¿Ves distintos torneos en cada dispositivo aunque uses la misma cuenta? Entra desde el dispositivo donde creaste el torneo y pulsa <strong>Sincronizar desde este dispositivo</strong>: subirá a Supabase lo que haya quedado solo en ese navegador.
       </p>

       {listError && (
          <div style={{ padding: '1rem 1.25rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '0.75rem', color: '#B91C1C', fontSize: '0.85rem', marginBottom: '1rem' }}>
            Error: {listError}
          </div>
       )}

       {loadingList ? (
          <div style={{ padding: '3rem', textAlign: 'center' }}>
            <div style={{ width: '32px', height: '32px', border: '3px solid #E2E8F0', borderTopColor: '#0F172A', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto' }} />
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
       ) : tournaments.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', backgroundColor: '#F8FAFC', borderRadius: '1rem', border: '1px dashed #CBD5E1' }}>
             <p style={{ color: '#64748B', fontSize: '1.1rem', fontWeight: 600 }}>No hay torneos creados activos.</p>
             <p style={{ color: '#94A3B8', fontSize: '0.9rem' }}>Haz clic en el botón superior para empezar uno nuevo.</p>
          </div>
       ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
             {tournaments.map(t => {
                const startDate = t.config?.startDate;
                const endDate = t.config?.endDate;
                const isPublished = t.status && t.status !== 'draft';
                return (
                <div key={t.id} style={{ backgroundColor: 'white', padding: '1.25rem', borderRadius: '1rem', border: '1px solid #E2E8F0', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                   <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
                        <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#1E293B' }}>{t.name}</h3>
                        <span style={{ fontSize: '0.65rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', padding: '0.15rem 0.5rem', borderRadius: '999px', backgroundColor: isPublished ? '#DCFCE7' : '#F1F5F9', color: isPublished ? '#15803D' : '#64748B' }}>
                          {isPublished ? 'Publicado' : 'Borrador'}
                        </span>
                      </div>
                      {startDate && endDate && (
                        <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: '#475569', fontWeight: 600 }}>
                          {fmtDateDisplay(startDate)} — {fmtDateDisplay(endDate)}
                        </p>
                      )}
                      <span style={{ fontSize: '0.72rem', color: '#94A3B8' }}>Creado: {new Date(t.date).toLocaleDateString('es-ES')}</span>
                   </div>
                   <div style={{ display: 'flex', gap: '0.5rem', marginTop: 'auto' }}>
                      <button onClick={() => setActiveIdPersist(t.id)} style={{ flex: 1, padding: '0.65rem', borderRadius: '0.5rem', backgroundColor: '#0F172A', color: 'white', fontWeight: 700, border: 'none', cursor: 'pointer', fontSize: '0.85rem', minHeight: '40px' }}>
                         Abrir / Editar
                      </button>
                      <button aria-label="Eliminar torneo" onClick={() => deleteTournament(t.id)} style={{ padding: '0.65rem 0.75rem', borderRadius: '0.5rem', backgroundColor: '#FEE2E2', color: '#EF4444', fontWeight: 600, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '40px' }}>
                         <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                      </button>
                   </div>
                </div>
             );
             })}
          </div>
       )}
    </div>
  );
};

// Banner con la fecha y hora "oficial" del sistema (sincronizada con el
// servidor de Supabase). Se actualiza cada 30s. Si la sync con servidor
// falló, muestra la hora del navegador con un aviso.
const ServerClockBanner = () => {
  const now = useServerTime(30000);
  const synced = isServerTimeSynced();
  return (
    <div style={{
      display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
      padding: '0.4rem 0.85rem', marginBottom: '0.75rem',
      background: synced ? '#F0FDF4' : '#FFFBEB',
      border: synced ? '1px solid #BBF7D0' : '1px solid #FDE68A',
      borderRadius: '999px',
      fontSize: '0.78rem', fontWeight: 700,
      color: synced ? '#15803D' : '#92400E',
    }} title={synced ? 'Hora sincronizada con el servidor' : 'No se ha podido sincronizar con el servidor; mostrando hora del dispositivo'}>
      <span style={{ fontSize: '0.9rem' }}>🕒</span>
      <span>{formatNowShort(now)}</span>
      {!synced && <span style={{ fontSize: '0.68rem', opacity: 0.8 }}>(reloj local)</span>}
    </div>
  );
};

export default TournamentManager;
