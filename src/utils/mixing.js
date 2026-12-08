// MIXING (7/12/2026): inscripción individual en los torneos.
//
// Con config.registrationMode === 'individual' cada jugador se apunta solo
// (tabla tournament_individual_registrations) y el club forma las parejas en
// el panel («🔀 Formar parejas»). Aquí está la cuenta de horas en común entre
// dos jugadores y la propuesta de parejas por horarios. No toca el programador
// de partidos: solo usa la parrilla y la disponibilidad de torneoHorarios.js.

// Con «.js» para que también se pueda importar desde Node (pruebas, simulador).
import { horasBloqueadas, disponibleEn } from './torneoHorarios.js';

// ¿El torneo es de inscripción individual (mixing)?
export const esInscripcionIndividual = (config) => config?.registrationMode === 'individual';

// ¿Es un AMERICANO? (7/12/2026) Inscripción individual y, en vez de parejas
// fijas, las parejas cambian en cada ronda (src/utils/americano.js). No pide
// las horas «no puede» ni tiene máximo de horas.
export const esAmericano = (config) => esInscripcionIndividual(config) && config?.mixingFormat === 'americano';

// Huecos de la parrilla en los que cabe un partido entero de `dur` minutos
// (desde el corte, como huecosComunes).
function huecosValidos(parrilla, dur) {
  const corte = parrilla.corte ?? -Infinity;
  return parrilla.slots.filter((s) => s.abs >= corte && s.ini + dur <= (s.fin ?? parrilla.finDia));
}

// Para cada jugador ({ prefRules }), en qué huecos puede jugar.
function mascaras(jugadores, huecos, dur) {
  return jugadores.map((j) => {
    const b = horasBloqueadas(j);
    return huecos.map((s) => disponibleEn(b, s.dia, s.ini, s.ini + dur));
  });
}

// Huecos en los que pueden jugar los dos: matriz n×n (la diagonal, los suyos).
export function matrizComunes(jugadores, parrilla, dur) {
  const huecos = huecosValidos(parrilla, dur);
  const m = mascaras(jugadores, huecos, dur);
  const n = jugadores.length;
  const C = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    C[i][i] = m[i].filter(Boolean).length;
    for (let j = i + 1; j < n; j++) {
      let c = 0;
      for (let k = 0; k < huecos.length; k++) if (m[i][k] && m[j][k]) c += 1;
      C[i][j] = c;
      C[j][i] = c;
    }
  }
  return C;
}

// Coste de una pareja según sus huecos en común: sin ninguno es casi
// imposible de programar; por debajo de SUFICIENTE cuesta cada vez más. El
// último término desempata a favor de más horas en común.
const SUFICIENTE = 12;
const costePareja = (c) => (c === 0 ? 1000 : Math.max(0, SUFICIENTE - c) ** 2) - c * 0.01;

// Propone parejas entre los jugadores sueltos de UNA categoría para que cada
// pareja tenga el máximo de horas en común (sobre todo, que ninguna se quede
// con muy pocas).
//   jugadores: [{ id, prefRules, ... }] en orden de inscripción (el primero,
//              el más antiguo). Con un número impar se queda fuera el ÚLTIMO
//              inscrito, y se devuelve en `sobra`.
//   parrilla:  crearParrilla(tConfig); dur: minutos del partido de la categoría.
// Devuelve { parejas: [{ a, b, comunes }], sobra }, con las parejas de menos a
// más horas en común (las que conviene revisar, primero).
export function sugerirParejas(jugadores, parrilla, dur, { azar = Math.random, intentos = 40, topeMs = 1500 } = {}) {
  let lista = [...jugadores];
  let sobra = null;
  if (lista.length % 2 === 1) {
    sobra = lista[lista.length - 1];
    lista = lista.slice(0, -1);
  }
  const n = lista.length;
  if (n < 2) return { parejas: [], sobra };

  const C = matrizComunes(lista, parrilla, dur);
  const coste = (par) => par.reduce((s, [a, b]) => s + costePareja(C[a][b]), 0);

  // Inicio voraz: primero quien menos huecos tiene, con quien más comparte.
  const inicial = () => {
    const orden = [...Array(n).keys()].sort((a, b) => (C[a][a] - C[b][b]) || (azar() - 0.5));
    const usado = new Array(n).fill(false);
    const par = [];
    for (const a of orden) {
      if (usado[a]) continue;
      usado[a] = true;
      let mejor = -1;
      let mejorC = -Infinity;
      for (const b of orden) {
        if (usado[b]) continue;
        const c = C[a][b] + azar() * 0.5;
        if (c > mejorC) { mejorC = c; mejor = b; }
      }
      usado[mejor] = true;
      par.push([a, mejor]);
    }
    return par;
  };

  // Mejora: intercambiar compañeros entre dos parejas mientras baje el coste.
  const mejorar = (par) => {
    let cambio = true;
    while (cambio) {
      cambio = false;
      for (let x = 0; x < par.length; x++) {
        for (let y = x + 1; y < par.length; y++) {
          const [a, b] = par[x];
          const [c, d] = par[y];
          const ahora = costePareja(C[a][b]) + costePareja(C[c][d]);
          const op1 = costePareja(C[a][c]) + costePareja(C[b][d]);
          const op2 = costePareja(C[a][d]) + costePareja(C[b][c]);
          if (op1 < ahora - 1e-9 && op1 <= op2) { par[x] = [a, c]; par[y] = [b, d]; cambio = true; }
          else if (op2 < ahora - 1e-9) { par[x] = [a, d]; par[y] = [b, c]; cambio = true; }
        }
      }
    }
    return par;
  };

  let mejor = null;
  let mejorCoste = Infinity;
  const t0 = Date.now();
  for (let i = 0; i < intentos && (i === 0 || Date.now() - t0 < topeMs); i++) {
    const par = mejorar(inicial());
    const c = coste(par);
    if (c < mejorCoste) { mejorCoste = c; mejor = par.map((p) => [...p]); }
  }

  return {
    parejas: mejor
      // Primero, el que se apuntó antes (como en el panel y en la fila de la pareja).
      .map(([a, b]) => (a < b ? [a, b] : [b, a]))
      .map(([a, b]) => ({ a: lista[a], b: lista[b], comunes: C[a][b] }))
      .sort((p, q) => p.comunes - q.comunes),
    sobra,
  };
}

// Une la disponibilidad de los dos jugadores en la de la pareja: las horas en
// las que NO puede alguno de los dos. Misma forma que unavailable_times
// ({ id, day, label, slots }). `dias` (los del torneo, 'dd/mm' en orden) da el
// orden de los días; uno que no esté en la lista va al final.
export function unirNoDisponibles(a, b, hoursToRanges, dias = []) {
  const porDia = new Map();
  [...(a || []), ...(b || [])].forEach((r) => {
    (Array.isArray(r?.slots) ? r.slots : []).forEach((s) => {
      const [dia, hora] = String(s).split(' ');
      if (!dia || !hora) return;
      if (!porDia.has(dia)) porDia.set(dia, new Set());
      porDia.get(dia).add(hora);
    });
  });
  const ahora = Date.now();
  const pos = (d) => { const i = dias.indexOf(d); return i < 0 ? 1e6 : i; };
  return [...porDia.entries()].sort((x, y) => pos(x[0]) - pos(y[0])).map(([day, horas]) => {
    const lista = [...horas].sort();
    return {
      id: `${day}-${ahora}`,
      day,
      label: `${day}: ${hoursToRanges(lista).join(', ')}`,
      slots: lista.map((h) => `${day} ${h}`),
    };
  });
}
