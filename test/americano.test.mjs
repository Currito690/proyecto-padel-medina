// Pruebas del americano (src/utils/americano.js y americanoRondas.js).
// Se lanzan con la ruta explícita (en Node 24 «node --test test/» falla):
//   node --test test/americano.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizarAmericano, clasificacionAmericano, clasificacionDe, rondasConHora, partidosConHora,
  sugerirRondas, rondasParaDescansosIguales, descansanPorRonda, partidosPorRonda, choquesAmericano,
  ultimaRondaConResultado, ultimaRondaTocada, americanoVigente,
  finDelAmericano, categoriasAmericano, generarRondasAmericano, esAmericano,
  horaDeRonda, sumarMinutos, minutosDe, textoHora, diaCorto, numeroCorto, juegosValidos, partidoJugado,
} from '../src/utils/americano.js';

const ids = (n) => Array.from({ length: n }, (_, i) => `j${i + 1}`);

test('esAmericano: solo con inscripción individual y formato americano', () => {
  assert.equal(esAmericano({ registrationMode: 'individual', mixingFormat: 'americano' }), true);
  assert.equal(esAmericano({ registrationMode: 'individual' }), false);
  assert.equal(esAmericano({ mixingFormat: 'americano' }), false);
  assert.equal(esAmericano(null), false);
});

test('horas: sumar, hora de cada ronda y textos', () => {
  assert.equal(sumarMinutos('10:00', 20), '10:20');
  assert.equal(sumarMinutos('23:50', 20), '24:10');
  assert.equal(sumarMinutos('9:05', 0), '09:05');
  assert.equal(sumarMinutos('25:00', 5), null);
  assert.equal(sumarMinutos('xx', 5), null);
  assert.equal(horaDeRonda('10:00', 20, 3), '11:00');
  assert.equal(minutosDe('00:00'), 0);
  assert.equal(minutosDe('23:59'), 1439);
  assert.equal(minutosDe('24:00'), null);
  assert.equal(textoHora(1440), '24:00');
  assert.equal(diaCorto('2026-12-20'), '20/12');
  assert.equal(diaCorto('20/12'), '');
  assert.equal(numeroCorto(12), '12');
  assert.equal(numeroCorto(12.5), '12,5');
  assert.equal(juegosValidos(0), true);
  assert.equal(juegosValidos(99), true);
  assert.equal(juegosValidos(100), false);
  assert.equal(juegosValidos('6'), false);
  assert.equal(juegosValidos(6.5), false);
  assert.equal(partidoJugado({ juegosA: 6, juegosB: 0 }), true);
  assert.equal(partidoJugado({ juegosA: 6, juegosB: null }), false);
});

test('normalizarAmericano: datos vacíos o rotos no rompen nada', () => {
  const v = normalizarAmericano(undefined);
  assert.deepEqual(v.rondas, []);
  assert.deepEqual(v.jugadores, []);
  assert.deepEqual(v.fuera, []);
  assert.equal(v.ajustes.inicio, '10:00');
  assert.equal(v.ajustes.minutos, 20);
  assert.deepEqual(v.ajustes.pistas, [1]);
  assert.equal(v.ajustes.compensar, true);
  const raro = normalizarAmericano({
    ajustes: { dia: 'mañana', inicio: '9:30', minutos: 3, pistas: [2, '1', 2, 0, 'x'], rondas: 999, compensar: false },
    fuera: ['a', null, 'a'],
    jugadores: [{ id: 'a', nombre: ' Ana ' }, { id: 'a', nombre: 'Otra' }, null, { nombre: 'sin id' }],
    rondas: [
      { partidos: [{ pista: 1, a: ['a', 'b'], b: ['c', 'd'], juegosA: 6, juegosB: '3' }, { a: ['x'] }, null], descansan: ['e'] },
      'basura',
      { descansan: [] },
    ],
  });
  assert.equal(raro.ajustes.dia, '');
  assert.equal(raro.ajustes.inicio, '09:30');
  assert.equal(raro.ajustes.minutos, 20);
  assert.deepEqual(raro.ajustes.pistas, [1, 2]);
  assert.equal(raro.ajustes.rondas, 6);
  assert.equal(raro.ajustes.compensar, false);
  assert.deepEqual(raro.fuera, ['a']);
  assert.equal(raro.rondas.length, 1);
  assert.equal(raro.rondas[0].partidos.length, 1);
  assert.equal(raro.rondas[0].partidos[0].juegosA, 6);
  assert.equal(raro.rondas[0].partidos[0].juegosB, null);
  // Los que salen en las rondas y no están en la lista, se añaden (sin nombre).
  assert.deepEqual(raro.jugadores.map((j) => j.id), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(raro.jugadores[0].nombre, 'Ana');
});

test('clasificación: juegos de la pareja, media para quien descansa y empates', () => {
  const jug = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, nombre: id.toUpperCase() }));
  const rondas = [
    { partidos: [{ a: ['a', 'b'], b: ['c', 'd'], juegosA: 6, juegosB: 2 }], descansan: ['e'] },
    { partidos: [{ a: ['a', 'e'], b: ['b', 'c'], juegosA: 3, juegosB: 6 }], descansan: ['d'] },
    // Sin resultado: no cuenta (ni la media del que descansa).
    { partidos: [{ a: ['b', 'e'], b: ['a', 'd'], juegosA: null, juegosB: null }], descansan: ['c'] },
  ];
  const c = clasificacionAmericano(jug, rondas);
  const por = Object.fromEntries(c.map((f) => [f.id, f]));
  // Ronda 1: media = (6+6+2+2)/4 = 4 → E suma 4. Ronda 2: media = (3+3+6+6)/4 = 4.5 → D suma 4,5.
  assert.equal(por.a.juegosFavor, 9);
  assert.equal(por.b.juegosFavor, 12);
  assert.equal(por.c.juegosFavor, 8);
  assert.equal(por.d.juegosFavor, 2);
  assert.equal(por.d.puntos, 6.5);
  assert.equal(por.e.puntos, 7);
  assert.equal(por.e.descansos, 1);
  assert.equal(por.c.descansos, 0);
  assert.deepEqual(c.map((f) => f.id), ['b', 'a', 'c', 'e', 'd']);
  assert.deepEqual(c.map((f) => f.posicion), [1, 2, 3, 4, 5]);
  // Sin compensar: E y D se quedan con sus juegos.
  const s = clasificacionAmericano(jug, rondas, { compensarDescansos: false });
  assert.equal(s.find((f) => f.id === 'e').puntos, 3);
  // Empate en puntos, diferencia y ganados: misma posición.
  const t = clasificacionAmericano(jug.slice(0, 4), [{ partidos: [{ a: ['a', 'b'], b: ['c', 'd'], juegosA: 4, juegosB: 4 }], descansan: [] }]);
  assert.deepEqual(t.map((f) => f.posicion), [1, 1, 1, 1]);
});

test('clasificacionDe usa los ajustes guardados (compensar)', () => {
  const am = {
    ajustes: { compensar: false },
    jugadores: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, nombre: id })),
    rondas: [{ partidos: [{ pista: 1, a: ['a', 'b'], b: ['c', 'd'], juegosA: 6, juegosB: 2 }], descansan: ['e'] }],
  };
  assert.equal(clasificacionDe(am).find((f) => f.id === 'e').puntos, 0);
  assert.equal(clasificacionDe({ ...am, ajustes: {} }).find((f) => f.id === 'e').puntos, 4);
});

test('rondas con hora, partidos para bloquear y fin', () => {
  const am = {
    ajustes: { dia: '2026-12-20', inicio: '23:00', minutos: 30, pistas: [1, 2], rondas: 3 },
    rondas: [
      { partidos: [{ pista: 1, a: ['a', 'b'], b: ['c', 'd'] }, { pista: 2, a: ['e', 'f'], b: ['g', 'h'] }], descansan: [] },
      { partidos: [{ pista: 2, a: ['a', 'c'], b: ['b', 'd'] }], descansan: ['e', 'f', 'g', 'h'] },
      { partidos: [{ pista: 1, a: ['a', 'd'], b: ['b', 'c'] }], descansan: [] },
    ],
  };
  const r = rondasConHora(normalizarAmericano(am));
  assert.deepEqual(r.map((x) => [x.n, x.hora, x.fin]), [[1, '23:00', '23:30'], [2, '23:30', '24:00'], [3, '24:00', '24:30']]);
  const p = partidosConHora({ americano: { C: am, D: { rondas: [] } } });
  // La tercera ronda empieza a las 24:00: no se bloquea (sería otro día).
  assert.deepEqual(p, [
    { cat: 'C', fecha: '2026-12-20', ini: 1380, fin: 1410, pista: 1 },
    { cat: 'C', fecha: '2026-12-20', ini: 1380, fin: 1410, pista: 2 },
    { cat: 'C', fecha: '2026-12-20', ini: 1410, fin: 1440, pista: 2 },
  ]);
  assert.equal(finDelAmericano({ inicio: '23:00', minutos: 30, rondas: 3 }), 1470);
  assert.equal(finDelAmericano({ inicio: 'x', minutos: 30, rondas: 3 }), null);
  // Sin día no hay nada que bloquear.
  assert.deepEqual(partidosConHora({ americano: { C: { ...am, ajustes: { ...am.ajustes, dia: '' } } } }), []);
});

test('categorías con rondas, en el orden del torneo', () => {
  const conRondas = { rondas: [{ partidos: [{ pista: 1, a: ['a', 'b'], b: ['c', 'd'] }], descansan: [] }] };
  const cfg = { categories: 'D, C, B', americano: { C: conRondas, Z: conRondas, D: conRondas, B: { rondas: [] } } };
  assert.deepEqual(categoriasAmericano(cfg), ['D', 'C', 'Z']);
  assert.deepEqual(categoriasAmericano({}), []);
});

test('rondas sugeridas y descansos iguales', () => {
  assert.equal(partidosPorRonda(9, 2), 2);
  assert.equal(descansanPorRonda(9, 2), 1);
  assert.equal(partidosPorRonda(9, 5), 2);
  assert.equal(rondasParaDescansosIguales(9, 2), 9);
  assert.equal(rondasParaDescansosIguales(10, 2), 5);
  assert.equal(rondasParaDescansosIguales(12, 2), 3);
  assert.equal(rondasParaDescansosIguales(12, 3), 1);
  assert.equal(sugerirRondas(8, 2), 7);
  assert.equal(sugerirRondas(4, 1), 3);
  assert.equal(sugerirRondas(12, 3), 6);
  assert.equal(sugerirRondas(10, 2), 5);
  assert.equal(sugerirRondas(12, 2), 6);
  assert.equal(sugerirRondas(9, 2), 9);
  assert.equal(sugerirRondas(13, 3), 6);
  assert.equal(sugerirRondas(6, 1), 6);
});

test('choques con lo que ya ocupa las pistas', () => {
  const ocupados = [
    { pista: 2, ini: 630, fin: 690, que: 'una reserva' }, // 10:30-11:30
    { pista: 1, ini: 540, fin: 600, que: 'un entreno' }, // 09:00-10:00 (no choca)
  ];
  const plan = { ajustes: { inicio: '10:00', minutos: 20, pistas: [1, 2], rondas: 3 }, rondas: [] };
  assert.deepEqual(choquesAmericano(plan, ocupados), [{ ronda: null, hora: '10:00', pista: 2, que: 'una reserva', ini: 630, fin: 690 }]);
  const conRondas = {
    ...plan,
    rondas: [
      { partidos: [{ pista: 1, a: ['a', 'b'], b: ['c', 'd'] }, { pista: 2, a: ['e', 'f'], b: ['g', 'h'] }], descansan: [] },
      { partidos: [{ pista: 1, a: ['a', 'c'], b: ['b', 'd'] }, { pista: 2, a: ['e', 'g'], b: ['f', 'h'] }], descansan: [] },
      { partidos: [{ pista: 1, a: ['a', 'd'], b: ['b', 'c'] }, { pista: 2, a: ['e', 'h'], b: ['f', 'g'] }], descansan: [] },
    ],
  };
  // 10:00-10:20 no; 10:20-10:40 sí; 10:40-11:00 sí.
  assert.deepEqual(choquesAmericano(conRondas, ocupados).map((c) => [c.ronda, c.hora, c.pista]), [[2, '10:20', 2], [3, '10:40', 2]]);
  assert.deepEqual(choquesAmericano(conRondas, null), []);
});

test('última ronda con resultado', () => {
  const r = (x) => ({ partidos: [{ a: ['a', 'b'], b: ['c', 'd'], juegosA: x, juegosB: x == null ? null : 1 }], descansan: [] });
  assert.equal(ultimaRondaConResultado([]), -1);
  assert.equal(ultimaRondaConResultado([r(null), r(null)]), -1);
  assert.equal(ultimaRondaConResultado([r(3), r(null), r(2), r(null)]), 2);
});

test('última ronda tocada: basta un juego de un solo lado', () => {
  const r = (a, b) => ({ partidos: [{ a: ['a', 'b'], b: ['c', 'd'], juegosA: a, juegosB: b }], descansan: [] });
  assert.equal(ultimaRondaTocada([]), -1);
  assert.equal(ultimaRondaTocada(null), -1);
  assert.equal(ultimaRondaTocada([r(null, null), r(null, null)]), -1);
  // Con un solo lado apuntado la ronda no tiene resultado, pero al rehacer se conserva.
  const medias = [r(3, 1), r(null, 2), r(null, null)];
  assert.equal(ultimaRondaConResultado(medias), 0);
  assert.equal(ultimaRondaTocada(medias), 1);
  assert.equal(ultimaRondaTocada([r(0, null)]), 0); // el 0 cuenta
  assert.equal(ultimaRondaTocada([r('6', null), r(100, null)]), -1); // texto o más de 99, no
  assert.equal(ultimaRondaTocada([{ partidos: null }, null, r(null, 4)]), 2); // datos rotos no rompen
});

test('americanoVigente: también si un panel viejo le cambió la inscripción', () => {
  const am = { C: { jugadores: ids(4).map((id) => ({ id, nombre: id })), rondas: [{ partidos: [{ a: ['j1', 'j2'], b: ['j3', 'j4'] }], descansan: [] }] } };
  // Un americano, aunque aún no tenga rondas.
  assert.equal(americanoVigente({ registrationMode: 'individual', mixingFormat: 'americano' }), true);
  // Un panel viejo (app 1.1.7) le puso «por parejas»: con rondas, sigue siendo americano.
  assert.equal(americanoVigente({ registrationMode: 'pairs', mixingFormat: 'americano', categories: 'C', americano: am }), true);
  assert.equal(americanoVigente({ mixingFormat: 'americano', americano: am }), true);
  // Sin rondas, o sin el formato americano, no.
  assert.equal(americanoVigente({ registrationMode: 'pairs', mixingFormat: 'americano', americano: {} }), false);
  assert.equal(americanoVigente({ registrationMode: 'pairs', mixingFormat: 'americano', americano: { C: { rondas: [] } } }), false);
  assert.equal(americanoVigente({ registrationMode: 'pairs', americano: am }), false);
  assert.equal(americanoVigente({ registrationMode: 'individual', americano: am }), false); // mixing con horas
  assert.equal(americanoVigente(null), false);
  assert.equal(americanoVigente({ mixingFormat: 'americano', americano: 'roto' }), false);
});

// ── Generador ──
function comprobarRondas(rondas, jugadores, pistas, R) {
  const M = Math.min(pistas, Math.floor(jugadores.length / 4));
  assert.equal(rondas.length, R);
  const set = new Set(jugadores);
  rondas.forEach((r) => {
    assert.equal(r.partidos.length, M);
    const vistos = new Set();
    r.partidos.forEach((p) => {
      assert.equal(p.a.length, 2);
      assert.equal(p.b.length, 2);
      [...p.a, ...p.b].forEach((x) => { assert.ok(set.has(x), `desconocido ${x}`); assert.ok(!vistos.has(x), `${x} dos veces`); vistos.add(x); });
    });
    r.descansan.forEach((x) => { assert.ok(set.has(x)); assert.ok(!vistos.has(x)); vistos.add(x); });
    assert.equal(vistos.size, jugadores.length);
  });
}

test('generador: rondas válidas y descansos justos', () => {
  for (const [n, pistas, R] of [[4, 1, 3], [5, 1, 5], [6, 1, 6], [8, 2, 7], [9, 2, 9], [10, 2, 5], [12, 3, 11], [13, 3, 6], [16, 4, 8], [20, 3, 10], [33, 6, 8], [48, 8, 6], [64, 10, 6]]) {
    const js = ids(n);
    const rondas = generarRondasAmericano(js, { pistas, rondas: R, semilla: 12345 });
    comprobarRondas(rondas, js, pistas, R);
    const desc = new Map(js.map((x) => [x, 0]));
    rondas.forEach((r) => r.descansan.forEach((x) => desc.set(x, desc.get(x) + 1)));
    const v = [...desc.values()];
    assert.ok(Math.max(...v) - Math.min(...v) <= 1, `descansos injustos con ${n} jugadores`);
  }
});

test('generador: sin repetir compañero cuando se puede (8 jugadores, 7 rondas)', () => {
  const js = ids(8);
  const rondas = generarRondasAmericano(js, { pistas: 2, rondas: 7, semilla: 3 });
  const vistos = new Set();
  rondas.forEach((r) => r.partidos.forEach((p) => [p.a, p.b].forEach(([x, y]) => {
    const k = [x, y].sort().join('|');
    assert.ok(!vistos.has(k), `repite pareja ${k}`);
    vistos.add(k);
  })));
  assert.equal(vistos.size, 28); // todas las parejas posibles, una vez
});

test('generador: misma semilla, mismo reparto; y es rápido', () => {
  const js = ids(24);
  const a = generarRondasAmericano(js, { pistas: 4, rondas: 10, semilla: 99 });
  const b = generarRondasAmericano(js, { pistas: 4, rondas: 10, semilla: 99 });
  assert.deepEqual(a, b);
  const t0 = Date.now();
  generarRondasAmericano(ids(64), { pistas: 12, rondas: 20, semilla: 1 });
  assert.ok(Date.now() - t0 < 5000, 'tarda demasiado con 64 jugadores');
});

test('generador: rehacer con historial, bajas y altas', () => {
  const js = ids(10);
  const hechas = generarRondasAmericano(js, { pistas: 2, rondas: 3, semilla: 5 });
  // Se va j10 y llegan j11 y j12.
  const ahora = [...js.filter((x) => x !== 'j10'), 'j11', 'j12'];
  const nuevas = generarRondasAmericano(ahora, { pistas: 2, rondas: 4, historial: hechas, semilla: 6 });
  comprobarRondas(nuevas, ahora, 2, 4);
  assert.ok(nuevas.every((r) => !r.partidos.some((p) => [...p.a, ...p.b].includes('j10'))));
  // Nadie repite compañero de las rondas ya jugadas si no hace falta.
  const antes = new Set(hechas.flatMap((r) => r.partidos.flatMap((p) => [p.a, p.b].map((x) => [...x].sort().join('|')))));
  const repes = nuevas.flatMap((r) => r.partidos.flatMap((p) => [p.a, p.b].map((x) => [...x].sort().join('|')))).filter((k) => antes.has(k));
  assert.equal(repes.length, 0);
});

test('generador: rechaza lo imposible', () => {
  assert.throws(() => generarRondasAmericano(ids(3), { pistas: 1, rondas: 1, semilla: 1 }));
  assert.throws(() => generarRondasAmericano(ids(8), { pistas: 0, rondas: 1, semilla: 1 }));
  assert.throws(() => generarRondasAmericano(ids(8), { pistas: 2, rondas: 0, semilla: 1 }));
});
