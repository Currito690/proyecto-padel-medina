// AMERICANO (7/12/2026): torneo de inscripción individual en el que las
// parejas CAMBIAN en cada ronda. Cada jugador se apunta solo (tabla
// tournament_individual_registrations, como el mixing); en cada ronda le toca
// otro compañero y otros rivales, cada juego que gana su pareja suma para él,
// y gana quien más juegos sume. Quien descansa una ronda suma la media de
// juegos de esa ronda (se puede quitar en los ajustes).
//
// Se guarda en tournaments.config (la página pública solo puede leer eso):
//   config.mixingFormat = 'americano'     (con registrationMode 'individual')
//   config.americano = {
//     [categoría]: {
//       ajustes: { dia:'AAAA-MM-DD', inicio:'HH:MM', minutos, pistas:[nº], rondas, compensar },
//       fuera:     [id de inscripción]   apuntados que NO juegan (no vinieron…)
//       jugadores: [{ id, nombre }]      los de las rondas, con su nombre (foto)
//       rondas: [{ partidos: [{ pista, a:[id,id], b:[id,id], juegosA, juegosB }],
//                  descansan: [id] }]
//       semilla:   entero                para repetir el mismo reparto
//     }
//   }
// Nunca correos ni teléfonos: solo id y nombre. La ronda i (0, 1, 2…) empieza
// a las inicio + i × minutos, el día `dia`, y cada partido va en su `pista`
// (nº de pista del torneo, como «Pista N» en el cuadro).
//
// Sin React ni Supabase, con los import «.js»: se usa en el panel, en la
// página pública, en el PDF, en el simulador y en las pruebas con Node.

import { esAmericano as esAmericanoDe } from './mixing.js';

export { esAmericano } from './mixing.js';
export { generarRondasAmericano } from './americanoRondas.js';

const redondear1 = (x) => Math.round(x * 10) / 10;
const esEntero = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

export const MIN_JUGADORES = 4;
export const MAX_JUGADORES = 64;
export const MAX_RONDAS = 40;

export const AJUSTES_POR_DEFECTO = Object.freeze({
  dia: '',
  inicio: '10:00',
  minutos: 20,
  pistas: [1],
  rondas: 6,
  compensar: true,
});

// Juegos de un lado: entero de 0 a 99. Cualquier otra cosa = sin apuntar.
export function juegosValidos(v) {
  return esEntero(v, 0, 99);
}

// ¿El partido tiene el resultado apuntado (los dos lados)?
export function partidoJugado(p) {
  return !!p && juegosValidos(p.juegosA) && juegosValidos(p.juegosB);
}

// 'HH:MM' → minutos del día. null si no es una hora válida (00:00 a 23:59).
export function minutosDe(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

// Minutos → 'HH:MM' (las 24:00 se escriben así: el final de la última ronda).
export function textoHora(min) {
  if (!Number.isFinite(min) || min < 0) return null;
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

// 'HH:MM' + minutos → 'HH:MM' (puede dar '24:00' o más: quien la use decide).
// null si la hora no es válida.
export function sumarMinutos(hhmm, minutos) {
  const base = minutosDe(hhmm);
  if (base == null || !Number.isFinite(minutos)) return null;
  return textoHora(base + minutos);
}

// Hora de inicio de la ronda i (0, 1, 2…): inicio + i × minutos por ronda.
export function horaDeRonda(inicio, minutosPorRonda, i) {
  return sumarMinutos(inicio, i * minutosPorRonda);
}

// 'AAAA-MM-DD' → 'dd/mm' (como los días del cuadro). '' si no es una fecha.
export function diaCorto(fecha) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha ?? ''));
  return m ? `${m[3]}/${m[2]}` : '';
}

// Lo guardado en config.americano[cat], limpio y completo: listas siempre
// presentes, ajustes válidos y resultados solo si son números de 0 a 99. Lo
// usan el panel y la página pública (que no debe romperse con datos raros).
export function normalizarAmericano(am) {
  const a = am && typeof am === 'object' ? am : {};
  const aj = a.ajustes && typeof a.ajustes === 'object' ? a.ajustes : {};
  const pistas = Array.isArray(aj.pistas)
    ? [...new Set(aj.pistas.map(Number).filter((n) => esEntero(n, 1, 99)))].sort((x, y) => x - y)
    : [];
  const minutos = Number(aj.minutos);
  const rondasAj = Number(aj.rondas);
  const id = (x) => (x == null ? '' : String(x));
  const ajustes = {
    dia: /^\d{4}-\d{2}-\d{2}$/.test(String(aj.dia ?? '')) ? aj.dia : '',
    inicio: minutosDe(aj.inicio) != null ? String(aj.inicio).trim().padStart(5, '0') : AJUSTES_POR_DEFECTO.inicio,
    minutos: esEntero(minutos, 5, 300) ? minutos : AJUSTES_POR_DEFECTO.minutos,
    pistas: pistas.length ? pistas : [...AJUSTES_POR_DEFECTO.pistas],
    rondas: esEntero(rondasAj, 1, MAX_RONDAS) ? rondasAj : AJUSTES_POR_DEFECTO.rondas,
    compensar: aj.compensar !== false,
  };
  const rondas = (Array.isArray(a.rondas) ? a.rondas : [])
    .filter((r) => r && typeof r === 'object' && Array.isArray(r.partidos))
    .map((r) => ({
      partidos: r.partidos
        .filter((p) => p && Array.isArray(p.a) && Array.isArray(p.b) && p.a.length === 2 && p.b.length === 2)
        .map((p) => ({
          pista: esEntero(Number(p.pista), 1, 99) ? Number(p.pista) : null,
          a: p.a.map(id),
          b: p.b.map(id),
          juegosA: juegosValidos(p.juegosA) ? p.juegosA : null,
          juegosB: juegosValidos(p.juegosB) ? p.juegosB : null,
        })),
      descansan: (Array.isArray(r.descansan) ? r.descansan : []).map(id),
    }));
  const vistos = new Set();
  const jugadores = [];
  (Array.isArray(a.jugadores) ? a.jugadores : []).forEach((j) => {
    if (!j || j.id == null) return;
    const k = String(j.id);
    if (vistos.has(k)) return;
    vistos.add(k);
    jugadores.push({ id: k, nombre: String(j.nombre ?? '').trim() });
  });
  // Quien salga en una ronda y no esté en la lista (no debería pasar) sale
  // igual, para que la clasificación no pierda sus juegos.
  rondas.forEach((r) => {
    [...r.partidos.flatMap((p) => [...p.a, ...p.b]), ...r.descansan].forEach((k) => {
      if (!k || vistos.has(k)) return;
      vistos.add(k);
      jugadores.push({ id: k, nombre: '' });
    });
  });
  return {
    ajustes,
    fuera: [...new Set((Array.isArray(a.fuera) ? a.fuera : []).filter((x) => x != null).map(String))],
    jugadores,
    rondas,
    semilla: Number.isInteger(a.semilla) ? a.semilla : 1,
  };
}

// id → nombre de los jugadores del americano ('Jugador' si no tiene).
export function nombresAmericano(am) {
  const m = new Map();
  (am?.jugadores || []).forEach((j) => m.set(String(j.id), j.nombre || 'Jugador'));
  return m;
}

// Las rondas con su número y su hora: [{ n, hora, fin, partidos, descansan }].
export function rondasConHora(am) {
  const { inicio, minutos } = am?.ajustes || AJUSTES_POR_DEFECTO;
  return (am?.rondas || []).map((r, i) => ({
    ...r,
    n: i + 1,
    hora: horaDeRonda(inicio, minutos, i),
    fin: horaDeRonda(inicio, minutos, i + 1),
  }));
}

// Índice de la última ronda con algún resultado apuntado (-1 si ninguna).
// Esa ronda y las de antes ya no se cambian al rehacer las que faltan.
export function ultimaRondaConResultado(rondas) {
  let k = -1;
  (rondas || []).forEach((r, i) => { if ((r?.partidos || []).some(partidoJugado)) k = i; });
  return k;
}

// Índice de la última ronda con ALGÚN juego escrito, aunque sea de un solo
// lado (-1 si ninguna). Al rehacer se conservan hasta esa, para no perder lo
// que ya se ha empezado a apuntar (el «Tras la ronda N» del PDF sigue con
// ultimaRondaConResultado).
export function ultimaRondaTocada(rondas) {
  let k = -1;
  (rondas || []).forEach((r, i) => {
    if ((r?.partidos || []).some((p) => juegosValidos(p?.juegosA) || juegosValidos(p?.juegosB))) k = i;
  });
  return k;
}

// Partidos por ronda con n jugadores y `pistas` pistas, y cuántos descansan.
export function partidosPorRonda(n, pistas) {
  return Math.max(0, Math.min(pistas, Math.floor(n / 4)));
}
export function descansanPorRonda(n, pistas) {
  return n - 4 * partidosPorRonda(n, pistas);
}

const mcd = (x, y) => (y === 0 ? x : mcd(y, x % y));

// Cada cuántas rondas descansan todos lo mismo (1 si no descansa nadie): con
// un múltiplo de esto, nadie descansa más que otro.
export function rondasParaDescansosIguales(n, pistas) {
  const d = descansanPorRonda(n, pistas);
  if (n < MIN_JUGADORES || d <= 0) return 1;
  return n / mcd(n, d);
}

// Rondas que se proponen al empezar: unas 6 (2 horas con rondas de 20 min),
// en un múltiplo de las que hacen falta para que todos descansen lo mismo. Sin
// descansos y con 8 o menos, las justas para que cada uno juegue una vez con
// cada otro (3 con 4 jugadores, 7 con 8).
export function sugerirRondas(n, pistas) {
  if (n < MIN_JUGADORES || pistas < 1) return AJUSTES_POR_DEFECTO.rondas;
  if (descansanPorRonda(n, pistas) === 0) return n <= 8 ? n - 1 : 6;
  const base = rondasParaDescansosIguales(n, pistas);
  if (base > 12) return 6;
  let mejor = base;
  for (let r = base; r <= 12; r += base) {
    if (Math.abs(r - 6) < Math.abs(mejor - 6)) mejor = r;
  }
  return Math.max(3, mejor);
}

// Partidos que caen encima de algo que ya ocupa su pista ese día (reserva,
// entreno, partido de otro torneo…). ocupados: [{ pista, ini, fin, que }] en
// minutos del día del americano. Sin rondas, se mira el plan: todas las pistas
// elegidas, de la hora de inicio al final de la última ronda. Devuelve
// [{ ronda (1, 2…; null en el plan), hora, pista, que, ini, fin }].
export function choquesAmericano(am, ocupados) {
  const a = normalizarAmericano(am);
  const ini0 = minutosDe(a.ajustes.inicio);
  if (ini0 == null) return [];
  const lista = Array.isArray(ocupados) ? ocupados : [];
  const out = [];
  const mirar = (ronda, pista, ini, fin) => lista.forEach((o) => {
    if (o && o.pista === pista && o.ini < fin && ini < o.fin) {
      out.push({ ronda, hora: textoHora(ini), pista, que: o.que, ini: o.ini, fin: o.fin });
    }
  });
  if (a.rondas.length === 0) {
    const fin = ini0 + a.ajustes.rondas * a.ajustes.minutos;
    a.ajustes.pistas.forEach((p) => mirar(null, p, ini0, fin));
    return out;
  }
  a.rondas.forEach((r, i) => {
    const ini = ini0 + i * a.ajustes.minutos;
    r.partidos.forEach((p) => { if (p.pista != null) mirar(i + 1, p.pista, ini, ini + a.ajustes.minutos); });
  });
  return out;
}

// Minuto en que acaba la última ronda (puede pasar de 1440 = las 24:00).
export function finDelAmericano(ajustes, rondas = ajustes?.rondas) {
  const ini = minutosDe(ajustes?.inicio);
  if (ini == null) return null;
  return ini + (Number(rondas) || 0) * (Number(ajustes?.minutos) || 0);
}

// Categorías con americano (con rondas), en el orden de config.categories y
// después las demás que haya en config.americano.
export function categoriasAmericano(config) {
  const am = config?.americano && typeof config.americano === 'object' ? config.americano : {};
  const orden = String(config?.categories || '').split(',').map((c) => c.trim()).filter(Boolean);
  const todas = [...orden, ...Object.keys(am).filter((c) => !orden.includes(c))];
  return todas.filter((c) => normalizarAmericano(am[c]).rondas.length > 0);
}

// ¿Se trata como americano (bloqueos de pistas y página pública)? Un
// americano o, si una versión vieja del panel (la app 1.1.7, o una pestaña
// abierta antes del americano), que no lo conoce, le cambió el tipo de
// inscripción, un torneo que sigue con mixingFormat 'americano' y rondas. El
// panel nuevo no deja cambiar el tipo de un americano con rondas.
export function americanoVigente(config) {
  return esAmericanoDe(config) || (config?.mixingFormat === 'americano' && categoriasAmericano(config).length > 0);
}

// Los partidos con día, hora y pista, para bloquear las pistas:
// [{ cat, fecha:'AAAA-MM-DD', ini, fin (minutos del día, fin ≤ 1440), pista }].
export function partidosConHora(config) {
  const am = config?.americano && typeof config.americano === 'object' ? config.americano : {};
  const out = [];
  Object.keys(am).forEach((cat) => {
    const a = normalizarAmericano(am[cat]);
    const ini0 = minutosDe(a.ajustes.inicio);
    if (!a.ajustes.dia || ini0 == null) return;
    a.rondas.forEach((r, i) => {
      const ini = ini0 + i * a.ajustes.minutos;
      const fin = Math.min(ini + a.ajustes.minutos, 24 * 60);
      if (ini >= 24 * 60) return;
      r.partidos.forEach((p) => {
        if (p.pista != null) out.push({ cat, fecha: a.ajustes.dia, ini, fin, pista: p.pista });
      });
    });
  });
  return out;
}

// Clasificación individual: cada juego que gana tu pareja suma para ti.
//   jugadores: [{ id, nombre }]  (también los que ya no están, para que no desaparezcan)
//   rondas:    [{ partidos: [{ a:[x,y], b:[z,w], juegosA, juegosB }], descansan:[ids] }]
//   compensarDescansos (por defecto sí): quien descansa en una ronda suma la media de
//   juegos que ha sumado cada jugador en esa ronda (de los partidos ya apuntados). Así
//   descansar no hace perder puestos.
// Solo cuentan las rondas con algún partido apuntado; un partido sin apuntar no cuenta.
// Orden: puntos, diferencia de juegos, partidos ganados y nombre. Con los tres primeros
// iguales comparten posición.
export function clasificacionAmericano(jugadores, rondas, { compensarDescansos = true } = {}) {
  const filas = new Map();
  for (const j of jugadores || []) {
    if (!j || j.id == null || filas.has(j.id)) continue;
    filas.set(j.id, {
      id: j.id, nombre: String(j.nombre ?? ''),
      jugados: 0, ganados: 0, empatados: 0, perdidos: 0,
      juegosFavor: 0, juegosContra: 0, descansos: 0, compensacion: 0,
    });
  }
  const sumar = (ids, favor, contra) => (ids || []).forEach((id) => {
    const f = filas.get(id);
    if (!f) return;
    f.jugados++;
    f.juegosFavor += favor;
    f.juegosContra += contra;
    if (favor > contra) f.ganados++;
    else if (favor === contra) f.empatados++;
    else f.perdidos++;
  });
  for (const r of rondas || []) {
    const jugados = (r?.partidos || []).filter(partidoJugado);
    if (!jugados.length) continue;
    let total = 0;
    for (const p of jugados) {
      sumar(p.a, p.juegosA, p.juegosB);
      sumar(p.b, p.juegosB, p.juegosA);
      total += 2 * p.juegosA + 2 * p.juegosB; // lo que suman los 4 jugadores
    }
    const media = total / (4 * jugados.length);
    for (const id of r.descansan || []) {
      const f = filas.get(id);
      if (!f) continue;
      f.descansos++;
      if (compensarDescansos) f.compensacion += media;
    }
  }
  const lista = [...filas.values()].map((f) => ({
    ...f,
    compensacion: redondear1(f.compensacion),
    puntos: redondear1(f.juegosFavor + f.compensacion),
    diferencia: f.juegosFavor - f.juegosContra,
  }));
  lista.sort((x, y) =>
    y.puntos - x.puntos
    || y.diferencia - x.diferencia
    || y.ganados - x.ganados
    || x.nombre.localeCompare(y.nombre, 'es', { sensitivity: 'base' }));
  let pos = 0;
  lista.forEach((f, i) => {
    const prev = lista[i - 1];
    if (!prev || prev.puntos !== f.puntos || prev.diferencia !== f.diferencia || prev.ganados !== f.ganados) pos = i + 1;
    f.posicion = pos;
  });
  return lista;
}

// La clasificación de un americano guardado (normalizado o no).
export function clasificacionDe(am) {
  const a = normalizarAmericano(am);
  return clasificacionAmericano(a.jugadores, a.rondas, { compensarDescansos: a.ajustes.compensar });
}

// Número con coma decimal y sin «,0» (12 → '12', 12.5 → '12,5').
export function numeroCorto(x) {
  if (!Number.isFinite(x)) return '';
  return (Math.round(x * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });
}
