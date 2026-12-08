// Reparto de las rondas del AMERICANO (7/12/2026): quién juega con quién,
// contra quién y quién descansa en cada ronda (ver src/utils/americano.js).
// Elegido con el banco de pruebas de la sesión del 7/12 (validez, descansos
// justos, sin repetir compañero si se puede, rivales repartidos y rápido).
// Sin dependencias: se puede probar con Node.

// Generador de rondas del americano (pádel, las parejas rotan cada ronda).
// Método: descansos repartidos por turnos, rondas montadas con un voraz aleatorio (o con un diseño
// "whist" cuando lo hay) y después recocido simulado sobre todo el calendario, con varios arranques.
// Determinista: el azar sale de mulberry32(semilla) y la búsqueda se corta por número de pasos.

function mulberry32(a) {
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pesos del coste (los mismos que usa el banco de pruebas):
// repetir compañero >> pasarse del tope de veces contra el mismo rival >> reparto de rivales; descanso seguido.
const W_COMP = 100, W_RIV = 10, W_SEG = 2;

// Rondas base de torneos "whist" cíclicos: cada pareja juega junta una vez y se enfrenta dos veces.
// N múltiplo de 4: grupo Z_(N-1) más un punto fijo (el N-1). N = 4k+1: grupo Z_N (Z3×Z3 si N = 9) y descansa el 0.
// Cada ronda es la base desplazada; un partido son 4 seguidos [a0, a1, b0, b1].
const WHIST = {
  4: [0, 3, 1, 2], 5: [1, 4, 2, 3], 8: [0, 2, 6, 7, 1, 5, 3, 4], 9: [1, 2, 3, 6, 4, 8, 5, 7],
  12: [0, 10, 4, 11, 1, 8, 6, 9, 2, 7, 3, 5], 13: [1, 11, 5, 12, 2, 10, 3, 7, 4, 6, 8, 9],
  16: [0, 4, 10, 11, 1, 9, 12, 14, 2, 5, 3, 8, 6, 15, 7, 13],
  17: [1, 5, 7, 15, 2, 12, 3, 6, 4, 16, 11, 13, 8, 14, 9, 10],
  20: [0, 10, 5, 18, 1, 3, 13, 19, 2, 6, 4, 15, 7, 8, 11, 14, 9, 16, 12, 17],
  21: [1, 16, 3, 4, 2, 14, 7, 12, 5, 8, 9, 20, 6, 13, 17, 19, 10, 18, 11, 15],
  24: [0, 17, 13, 18, 1, 20, 9, 23, 2, 11, 4, 5, 3, 6, 7, 15, 8, 21, 14, 16, 10, 22, 12, 19],
  25: [1, 19, 18, 22, 2, 11, 8, 9, 3, 15, 13, 24, 4, 7, 12, 17, 5, 20, 6, 14, 10, 16, 21, 23],
  28: [0, 2, 1, 5, 3, 21, 13, 19, 4, 12, 24, 25, 6, 22, 10, 17, 7, 20, 16, 26, 8, 27, 15, 18, 9, 14, 11, 23],
  29: [1, 28, 9, 16, 2, 13, 6, 22, 3, 18, 10, 15, 4, 12, 17, 23, 5, 8, 7, 19, 11, 20, 14, 24, 21, 25, 26, 27],
  32: [0, 22, 1, 12, 2, 17, 5, 18, 3, 6, 8, 10, 4, 9, 15, 27, 7, 13, 16, 24, 11, 21, 25, 29, 14, 28, 23, 30, 19, 20, 26, 31],
};
// Ronda g del whist de n jugadores: primero los que juegan (en orden de partido) y luego el que descansa.
function whist(n) {
  const base = WHIST[n], fijo = n % 4 === 0, G = fijo ? n - 1 : n;
  const sumar = n === 9 ? (x, g) => ((((x / 3) | 0) + ((g / 3) | 0)) % 3) * 3 + ((x % 3 + g % 3) % 3)
    : (x, g) => (fijo && x === n - 1 ? x : (x + g) % G);
  return { G, ronda: g => { const a = base.map(x => sumar(x, g)); if (!fijo) a.push(sumar(0, g)); return a; } };
}
// Diseño de partida: un whist si se llenan todas las pistas, o dos mitades que se turnan (cada una
// con su whist) si descansa justo la mitad. Devuelve cuántas rondas cubre y ronda(r) -> puntos.
function disenoInicial(N, K, R) {
  if (WHIST[N] && K === N % 4) { const w = whist(N); return { rondas: w.G, ronda: w.ronda }; }
  const H = N / 2;
  if (2 * K !== N || !WHIST[H] || H % 4 !== 0 || Math.ceil(R / 2) > H - 1) return null;
  const w = whist(H); // en las rondas pares juega la primera mitad y en las impares la segunda
  const otra = r => Array.from({ length: H }, (_, x) => x + (1 - (r & 1)) * H); // la mitad que descansa
  return { rondas: R, ronda: r => [...w.ronda(r >> 1).map(x => x + (r & 1) * H), ...otra(r)] };
}

export function generarRondasAmericano(jugadores, { pistas, rondas, historial = [], semilla = 1 } = {}) {
  const ids = [...new Set(Array.isArray(jugadores) ? jugadores : [])];
  const N = ids.length, C = Math.floor(pistas), R = Math.floor(rondas);
  if (!(N >= 4 && C >= 1 && R >= 1)) throw new Error('Hacen falta al menos 4 jugadores, 1 pista y 1 ronda');
  const M = Math.min(C, N >> 2), J = 4 * M, K = N - J, NN = N * N;
  const rnd = mulberry32(Math.floor(Number(semilla)) | 0);
  const num = new Map(ids.map((id, i) => [id, i]));

  // --- Historial: compañeros, rivales, descansos y partidos de los jugadores actuales ---
  const hist = Array.isArray(historial) ? historial : [];
  const comp0 = new Int16Array(NN), riv0 = new Int16Array(NN);
  const descH = new Int32Array(N), jugH = new Int32Array(N);
  let ultimo = new Uint8Array(N); // descansó en la última ronda del historial
  for (const h of hist) {
    const ahora = new Uint8Array(N);
    for (const x of Array.isArray(h?.descansan) ? h.descansan : []) { const i = num.get(x); if (i !== undefined && !ahora[i]) { ahora[i] = 1; descH[i]++; } }
    for (const p of Array.isArray(h?.partidos) ? h.partidos : []) {
      const a = (Array.isArray(p?.a) ? p.a : []).map(x => num.get(x));
      const b = (Array.isArray(p?.b) ? p.b : []).map(x => num.get(x));
      for (const i of [...a, ...b]) if (i !== undefined) jugH[i]++;
      for (const e of [a, b]) if (e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]) { comp0[e[0] * N + e[1]]++; comp0[e[1] * N + e[0]]++; }
      for (const x of a) for (const y of b) if (x !== undefined && y !== undefined && x !== y) { riv0[x * N + y]++; riv0[y * N + x]++; }
    }
    ultimo = ahora;
  }

  // --- Estado: perm[r*N+s] = jugador en el hueco s de la ronda r; pos es la inversa ---
  // Huecos 0..J-1 juegan: partido s>>2, pareja s>>1 (compañero s^1, rivales s^2 y s^3). J..N-1 descansan.
  const perm = new Int16Array(R * N), pos = new Int16Array(R * N);
  const comp = new Int16Array(NN), riv = new Int16Array(NN), desc = new Int32Array(N);
  let TOPE = R + 2; // mayor nº de veces que se puede repetir algo (+ margen)
  for (let k = 0; k < NN; k++) TOPE = Math.max(TOPE, comp0[k] + R + 2, riv0[k] + R + 2);
  const nivel = new Int32Array(TOPE); // nº de pares con c rivalidades (para saber el máximo)
  const fP = new Float64Array(TOPE), fO = new Float64Array(TOPE);
  const numPares = (N * (N - 1)) / 2;
  let maxRiv = 0, tope = 1, sobra = 0, epsAct = 0; // sobra: Σ de lo que pasa del tope; el empujón vale epsAct * sobra
  // Listas que se refrescan de vez en cuando: pares que se enfrentan más que el tope y descansos seguidos (r*N+p).
  const conf = new Int32Array(numPares + 1), segs = new Int32Array(R * N + 1);
  let nConf = 0, nSeg = 0;
  function refrescar() {
    nConf = 0; nSeg = 0;
    for (let i = 0; i < N; i++) for (let k = i + 1; k < N; k++) if (riv[i * N + k] > tope) conf[nConf++] = i * N + k;
    for (let r = 0; r < R; r++) for (let s = J; s < N; s++) if (descansa(r - 1, perm[r * N + s])) segs[nSeg++] = r * N + perm[r * N + s];
  }

  // Cambia en d (+1/-1) las relaciones del jugador p puesto en el hueco s; devuelve la variación de coste.
  function rel(base, s, p, d) {
    if (s >= J) return 0;
    let delta = 0, q = perm[base + (s ^ 1)];
    if (q >= 0) { const k = p * N + q, c = comp[k]; comp[k] = comp[q * N + p] = c + d; delta += fP[c + d] - fP[c]; }
    for (let o = 2; o <= 3; o++) {
      q = perm[base + (s ^ o)];
      if (q >= 0) {
        const k = p * N + q, c = riv[k], n = c + d;
        riv[k] = riv[q * N + p] = n; nivel[c]--; nivel[n]++;
        if (n > maxRiv) maxRiv = n;
        if (d > 0 ? c >= tope : c > tope) sobra += d;
        delta += fO[n] - fO[c];
      }
    }
    return delta;
  }
  // ¿Descansa p en la ronda r? (r = -1 es la última del historial)
  const descansa = (r, p) => (r < 0 ? ultimo[p] : r >= R ? 0 : pos[r * N + p] >= J ? 1 : 0);
  // Intercambia los huecos s y t de la ronda r (aplicándolo); devuelve la variación de coste.
  function cambiar(r, s, t) {
    const base = r * N, x = perm[base + s], y = perm[base + t], m0 = maxRiv;
    let d = rel(base, s, x, -1); perm[base + s] = -1;
    d += rel(base, t, y, -1); perm[base + t] = -1;
    d += rel(base, s, y, 1); perm[base + s] = y;
    d += rel(base, t, x, 1); perm[base + t] = x;
    pos[base + x] = t; pos[base + y] = s;
    while (maxRiv > 0 && nivel[maxRiv] === 0) maxRiv--;
    if (maxRiv !== m0) d += W_RIV * (Math.max(0, maxRiv - tope) - Math.max(0, m0 - tope));
    if ((s < J) !== (t < J)) { // uno pasa a descansar y el otro a jugar
      const va = s < J ? x : y, vu = s < J ? y : x;
      desc[va]++; desc[vu]--;
      d += W_SEG * (descansa(r - 1, va) + descansa(r + 1, va) - descansa(r - 1, vu) - descansa(r + 1, vu));
    }
    return d;
  }

  // Evaluación sin tocar nada (lo más frecuente en el recocido).
  let dm = 0, im = 0, sube = false; // datos para saber cómo queda el máximo de rivalidades
  const vP = (k, d) => fP[comp[k] + d] - fP[comp[k]];
  function vR(k, d) {
    const c = riv[k];
    if (d < 0) { if (c === maxRiv) dm++; } else if (c === maxRiv) sube = true; else if (c === maxRiv - 1) im++;
    return fO[c + d] - fO[c];
  }
  function cierreMax() {
    const m = maxRiv, nuevo = sube ? m + 1 : nivel[m] - dm + im === 0 ? m - 1 : m;
    dm = 0; im = 0; sube = false;
    return nuevo === m ? 0 : W_RIV * (Math.max(0, nuevo - tope) - Math.max(0, m - tope));
  }
  // Intercambiar los jugadores de los huecos s y t (partidos distintos).
  function deltaCambio(base, s, t) {
    const x = perm[base + s] * N, y = perm[base + t] * N;
    const a = perm[base + (s ^ 1)], b = perm[base + (s ^ 2)], c = perm[base + (s ^ 3)];
    const a2 = perm[base + (t ^ 1)], b2 = perm[base + (t ^ 2)], c2 = perm[base + (t ^ 3)];
    return vP(x + a, -1) + vP(y + a, 1) + vP(y + a2, -1) + vP(x + a2, 1)
      + vR(x + b, -1) + vR(x + c, -1) + vR(y + b2, -1) + vR(y + c2, -1)
      + vR(y + b, 1) + vR(y + c, 1) + vR(x + b2, 1) + vR(x + c2, 1) + cierreMax();
  }
  // Intercambiar la pareja de los huecos s,s+1 con la de t,t+1 (partidos distintos): sólo cambian rivales.
  function deltaParejas(base, s, t) {
    const x1 = perm[base + s] * N, x2 = perm[base + s + 1] * N, y1 = perm[base + t] * N, y2 = perm[base + t + 1] * N;
    const o1 = perm[base + (s ^ 2)], o2 = perm[base + (s ^ 3)], p1 = perm[base + (t ^ 2)], p2 = perm[base + (t ^ 3)];
    return vR(x1 + o1, -1) + vR(x1 + o2, -1) + vR(x2 + o1, -1) + vR(x2 + o2, -1)
      + vR(y1 + p1, -1) + vR(y1 + p2, -1) + vR(y2 + p1, -1) + vR(y2 + p2, -1)
      + vR(x1 + p1, 1) + vR(x1 + p2, 1) + vR(x2 + p1, 1) + vR(x2 + p2, 1)
      + vR(y1 + o1, 1) + vR(y1 + o2, 1) + vR(y2 + o1, 1) + vR(y2 + o2, 1) + cierreMax();
  }

  // Recuenta el histograma de rivalidades.
  function recontar() {
    nivel.fill(0); maxRiv = 0;
    for (let i = 0; i < N; i++) for (let k = i + 1; k < N; k++) { const c = riv[i * N + k]; nivel[c]++; if (c > maxRiv) maxRiv = c; }
  }
  // Coste total desde cero (recarga todos los contadores).
  function evaluar() {
    comp.set(comp0); riv.set(riv0); desc.set(descH);
    let seg = 0;
    for (let r = 0; r < R; r++) {
      const base = r * N;
      for (let s = 0; s < N; s++) pos[base + perm[base + s]] = s;
      for (let s = 0; s < J; s += 4) {
        const a0 = perm[base + s], a1 = perm[base + s + 1], b0 = perm[base + s + 2], b1 = perm[base + s + 3];
        comp[a0 * N + a1]++; comp[a1 * N + a0]++; comp[b0 * N + b1]++; comp[b1 * N + b0]++;
        riv[a0 * N + b0]++; riv[b0 * N + a0]++; riv[a0 * N + b1]++; riv[b1 * N + a0]++;
        riv[a1 * N + b0]++; riv[b0 * N + a1]++; riv[a1 * N + b1]++; riv[b1 * N + a1]++;
      }
    }
    for (let r = 0; r < R; r++) for (let s = J; s < N; s++) { const p = perm[r * N + s]; desc[p]++; if (descansa(r - 1, p)) seg++; }
    recontar();
    let total = W_SEG * seg;
    sobra = 0;
    for (let i = 0; i < N; i++) for (let k = i + 1; k < N; k++) {
      const c = riv[i * N + k]; total += fP[comp[i * N + k]] + fO[c]; sobra += Math.max(0, c - tope);
    }
    return total + W_RIV * Math.max(0, maxRiv - tope);
  }

  // Tablas de coste; eps > 0 empuja además a quitar cada par de rivales que pasa del tope.
  function tablas(eps) {
    epsAct = eps;
    for (let c = 0; c < TOPE; c++) { fP[c] = W_COMP * Math.max(0, c - 1); fO[c] = (c * c) / numPares + eps * Math.max(0, c - tope); }
  }

  // --- Construcción: descansos justos y cada ronda mejorada contra lo ya jugado (o el diseño de partida) ---
  function construir(diseno, eps) {
    desc.set(descH);
    let previo = ultimo;
    const orden = Array.from({ length: N }, (_, i) => i), clave = new Float64Array(N);
    const etiqueta = orden.slice(); // los puntos del diseño se reparten al azar entre los jugadores
    for (let i = N - 1; i > 0; i--) { const k = (rnd() * (i + 1)) | 0; [etiqueta[i], etiqueta[k]] = [etiqueta[k], etiqueta[i]]; }
    const nD = diseno ? Math.min(R, diseno.rondas) : 0;
    // Con historial: los puntos que menos descansan en el diseño, para quien más ha descansado ya.
    let dr = null;
    if (nD && hist.length) {
      dr = new Int32Array(N);
      for (let r = 0; r < nD; r++) { const p = diseno.ronda(r); for (let s = J; s < N; s++) dr[p[s]]++; }
      const puntos = orden.slice(), quien = orden.slice(), azar = Float64Array.from(orden, () => rnd() * 0.5);
      for (let i = 0; i < N; i++) clave[i] = -descH[i] + rnd() * 0.5;
      puntos.sort((x, y) => dr[x] + azar[x] - dr[y] - azar[y]);
      quien.sort((x, y) => clave[x] - clave[y]);
      for (let i = 0; i < N; i++) etiqueta[puntos[i]] = quien[i];
    }
    for (let r = 0; r < R; r++) {
      const base = r * N, ahora = new Uint8Array(N);
      if (r < nD) {
        const puntos = diseno.ronda(r);
        for (let s = 0; s < N; s++) perm[base + s] = etiqueta[puntos[s]];
        for (let s = J; s < N; s++) { ahora[perm[base + s]] = 1; desc[perm[base + s]]++; }
      } else {
        // Descansa primero el que menos ha descansado; a igualdad, el que no descansó la ronda anterior.
        for (let i = 0; i < N; i++) clave[i] = desc[i] * 4 + previo[i] * 2 + rnd();
        orden.sort((x, y) => clave[x] - clave[y]);
        const juegan = orden.slice(K);
        for (let k = 0; k < K; k++) { ahora[orden[k]] = 1; desc[orden[k]]++; perm[base + J + k] = orden[k]; }
        for (let i = juegan.length - 1; i > 0; i--) { const k = (rnd() * (i + 1)) | 0; [juegan[i], juegan[k]] = [juegan[k], juegan[i]]; }
        for (let s = 0; s < J; s++) perm[base + s] = juegan[s];
      }
      for (let s = 0; s < N; s++) pos[base + perm[base + s]] = s;
      previo = ahora;
    }
    // Tope de veces contra un mismo rival (como el banco: depende de quién juega más partidos).
    let gMax = 0;
    for (let i = 0; i < N; i++) gMax = Math.max(gMax, jugH[i] + R - (desc[i] - descH[i]));
    tope = Math.max(1, Math.ceil((2 * gMax) / (N - 1)));
    tablas(eps);
    if (dr) {
      // Se busca a quién toca cada punto del diseño: intercambios de etiquetas que bajan el coste
      // (sin cambiar el reparto de descansos ni de partidos).
      evaluar();
      for (let pasada = 0; pasada < 8; pasada++) {
        let mejora = false;
        for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) {
          const x = etiqueta[a], y = etiqueta[b];
          if (dr[a] !== dr[b] && (descH[x] !== descH[y] || jugH[x] !== jugH[y])) continue;
          let d = 0;
          for (let r = 0; r < nD; r++) d += cambiar(r, pos[r * N + x], pos[r * N + y]);
          if (d < -1e-9) { etiqueta[a] = y; etiqueta[b] = x; mejora = true; }
          else for (let r = 0; r < nD; r++) cambiar(r, pos[r * N + x], pos[r * N + y]);
        }
        if (!mejora) break;
      }
    }

    // Ronda a ronda: se coloca y se mejora con intercambios (sólo cuenta lo anterior).
    comp.set(comp0); riv.set(riv0); recontar();
    for (let r = 0; r < R; r++) {
      const base = r * N, guard = perm.slice(base, base + J);
      for (let s = 0; s < J; s++) perm[base + s] = -1;
      for (let s = 0; s < J; s++) { rel(base, s, guard[s], 1); perm[base + s] = guard[s]; }
      for (let pasada = 0; r >= nD && pasada < 4; pasada++) {
        let mejora = false;
        for (let s = 0; s < J; s++) for (let t = s + 1; t < J; t++) {
          if ((s >> 1) === (t >> 1)) continue;
          if (cambiar(r, s, t) < -1e-9) mejora = true; else cambiar(r, s, t);
        }
        if (!mejora) break;
      }
    }
  }

  // --- Recocido simulado sobre todo el calendario; para antes si llega a la cota ---
  function recocer(iter, T0, T1, cota) {
    // Se busca con el coste empujado (coste) pero se guarda lo mejor según el coste de verdad.
    let coste = evaluar(), mejor = coste - epsAct * sobra;
    const mejorPerm = perm.slice();
    let T = T0; // enfriamiento geométrico de T0 a T1 en iter pasos
    const f = Math.pow(T1 / T0, 1 / Math.max(1, iter)), pDesc = K > 0 ? 0.25 : 0, pPareja = M > 1 ? 0.25 : 0, pConf = 0.5;
    refrescar();
    for (let it = 0; it < iter && mejor > cota + 1e-7; it++, T *= f) {
      if ((it & 255) === 255) refrescar();
      // tipos: 0 cambio aplicado, 2 doble cambio de descanso, 3 parejas (sin tocar), 4 cambio (sin tocar)
      let r, s, t, tipo, d, r2 = 0, s2 = 0, t2 = 0;
      if (nConf > 0 && rnd() < pConf) {
        // Movimiento dirigido: mover a uno de dos rivales que se enfrentan más de la cuenta.
        const clave = conf[(rnd() * nConf) | 0], x = (clave / N) | 0, y = clave - x * N;
        if (riv[clave] <= tope) continue;
        r = -1;
        const ini = (rnd() * R) | 0;
        for (let k = 0; k < R && r < 0; k++) {
          const q = (ini + k) % R, a = pos[q * N + x], b = pos[q * N + y];
          if (a < J && b < J && (a >> 2) === (b >> 2) && (a >> 1) !== (b >> 1)) r = q;
        }
        if (r < 0) continue;
        s = pos[r * N + (rnd() < 0.5 ? x : y)];
        if (M > 1 && rnd() < 0.5) {
          let k2 = (rnd() * (M - 1)) | 0; if (k2 >= s >> 2) k2++;
          s &= ~1; t = 4 * k2 + (rnd() < 0.5 ? 0 : 2); tipo = 3;
        } else {
          t = (rnd() * (J - 2)) | 0; if (t >= (s & ~1)) t += 2;
          tipo = (s >> 2) !== (t >> 2) ? 4 : 0;
        }
      } else {
        r = (rnd() * R) | 0;
        const u = rnd();
        if (u < pDesc) {
          let y;
          if (nSeg > 0 && rnd() < 0.75) {
            // Dirigido: y descansa dos rondas seguidas; que juegue en una de las dos.
            const e = segs[(rnd() * nSeg) | 0];
            y = e % N; r = (e - y) / N;
            if (r > 0 && rnd() < 0.5) r--;
            t = pos[r * N + y];
            if (t < J) continue; // la lista estaba vieja
          } else { t = J + ((rnd() * K) | 0); y = perm[r * N + t]; }
          s = (rnd() * J) | 0;
          const x = perm[r * N + s];
          if (desc[y] === desc[x] + 1 && rnd() < 0.5) tipo = 0; // se cambian el descanso sin romper el reparto
          else {
            // Cambio doble: y juega en r y descansa en r2; x al revés (cada uno sigue con sus descansos).
            r2 = -1;
            const ini = (rnd() * R) | 0;
            for (let k = 0; k < R && r2 < 0; k++) {
              const q = (ini + k) % R;
              if (q !== r && pos[q * N + y] < J && pos[q * N + x] >= J) r2 = q;
            }
            if (r2 < 0) continue;
            s2 = pos[r2 * N + y]; t2 = pos[r2 * N + x]; tipo = 2;
          }
        } else if (u < pDesc + pPareja) {
          // Intercambio de parejas enteras entre dos partidos (no cambia compañeros).
          const k1 = (rnd() * M) | 0; let k2 = (rnd() * (M - 1)) | 0; if (k2 >= k1) k2++;
          s = 4 * k1 + 2; t = 4 * k2 + (rnd() < 0.5 ? 0 : 2); tipo = 3;
        } else {
          s = (rnd() * J) | 0; t = (rnd() * (J - 2)) | 0;
          if (t >= (s & ~1)) t += 2;
          tipo = (s >> 2) !== (t >> 2) ? 4 : 0;
        }
      }
      if (tipo === 4) d = deltaCambio(r * N, s, t);
      else if (tipo === 3) d = deltaParejas(r * N, s, t);
      else if (tipo === 0) d = cambiar(r, s, t);
      else d = cambiar(r, s, t) + cambiar(r2, s2, t2);
      if (d <= 0 || d < -T * Math.log(rnd() + 1e-300)) {
        if (tipo === 4) cambiar(r, s, t);
        else if (tipo === 3) { cambiar(r, s, t); cambiar(r, s + 1, t + 1); }
        coste += d;
        const verdad = coste - epsAct * sobra;
        if (verdad < mejor - 1e-9) { mejor = verdad; mejorPerm.set(perm); }
      } else if (tipo === 0) cambiar(r, s, t); // deshacer
      else if (tipo === 2) { cambiar(r2, s2, t2); cambiar(r, s, t); }
    }
    perm.set(mejorPerm);
    tablas(0);
    return evaluar(); // coste de verdad (sin el empujón eps)
  }

  // Cota inferior del coste (sólo sin historial): compañeros repetidos, reparto ideal de rivales, descansos seguidos.
  let cota = -1;
  if (!hist.length) {
    const base = Math.floor((R * K) / N), extra = (R * K) % N; // descansos por jugador: base o base+1
    const porJug = extra * Math.max(0, R - base - N) + (N - extra) * Math.max(0, R - base - (N - 1));
    const repes = Math.ceil(Math.max(2 * M * R - numPares, porJug / 2));
    const T = 4 * M * R, lo = Math.floor(T / numPares), alto = T - lo * numPares;
    cota = W_COMP * repes + ((numPares - alto) * lo * lo + alto * (lo + 1) * (lo + 1)) / numPares + W_SEG * (R - 1) * Math.max(0, 2 * K - N);
  }

  // --- Varios arranques [diseño de partida, empujón eps, temperatura inicial]; gana el de menor coste de verdad ---
  const plan = [], diseno = disenoInicial(N, K, R);
  if (diseno) plan.push([diseno, 0.5, 0.25]);
  plan.push([null, 0.5, 0.25], [null, 0.5, 1]);
  // Muchos descansos: también sin empujón (a veces compensa un choque más y un descanso seguido menos).
  if (2 * K >= N - 2) plan.push([null, 0, 0.25]);
  const iter = Math.floor((3 * Math.min(400000, 3000 * R * M + 20000)) / plan.length);
  let mejorCoste = Infinity, mejor = null;
  for (const [d, eps, T0] of plan) {
    construir(d, eps);
    const c = recocer(iter, T0, 0.002, cota);
    if (c < mejorCoste - 1e-9) { mejorCoste = c; mejor = perm.slice(); }
    if (mejorCoste <= cota + 1e-7) break;
  }
  if (!mejor) mejor = perm.slice(); // por si el coste sale NaN con un historial raro

  // --- Salida con los ids originales ---
  const out = [];
  for (let r = 0; r < R; r++) {
    const base = r * N, partidos = [];
    for (let s = 0; s < J; s += 4) partidos.push({ a: [ids[mejor[base + s]], ids[mejor[base + s + 1]]], b: [ids[mejor[base + s + 2]], ids[mejor[base + s + 3]]] });
    const descansan = Array.from(mejor.slice(base + J, base + N)).sort((x, y) => x - y).map(i => ids[i]);
    out.push({ partidos, descansan });
  }
  return out;
}
