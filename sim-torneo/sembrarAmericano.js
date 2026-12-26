// Siembra del AMERICANO para el simulador de torneos (main.jsx, ?americano=1).
//
// Función pura (sin window, React ni Supabase) para poder probarla con Node;
// por eso importa americano.js con «.js». Recibe el torneo de la semilla
// (datos.js) y devuelve, sin tocarlo:
//   · status y config del torneo convertido en un americano abierto
//     (inscripción individual, sin parejas ni cuadro: src/utils/americano.js);
//   · sueltos: los jugadores apuntados solos (tabla
//     tournament_individual_registrations), con la misma forma de fila que los
//     de ?individual=1 en main.jsx;
//   · avisos: lo que no se ha podido sembrar (main.jsx los saca por consola).
// Con `rondas`, la primera categoría sale además con sus rondas ya repartidas
// (generarRondasAmericano) y los resultados de las 3 primeras apuntados, con
// la forma de config.americano. Todo es determinista: los mismos parámetros
// dan siempre los mismos datos, así una prueba que falla se puede repetir.

import { generarRondasAmericano } from '../src/utils/americano.js';

// Sin ?jugadores: 9 en la primera categoría (con 2 pistas juegan 8 y
// descansa 1 en cada ronda) y 6 en la segunda.
export const JUGADORES_POR_DEFECTO = [9, 6];
export const PISTAS_POR_DEFECTO = 2;
const MAX_POR_CATEGORIA = 64; // el máximo del americano (MAX_JUGADORES)
const MAX_PISTAS = 20; // el campo «Pistas» del panel llega a 20
const MIN_PARA_RONDAS = 4; // con menos no sale ni un partido

// Rondas sembradas: el primer día del torneo, de 10:00 a 13:00 en las pistas
// 1 y 2 (las que haya, si el torneo tiene menos).
const AJUSTES = { inicio: '10:00', minutos: 20, pistas: [1, 2], rondas: 9, compensar: true };
export const SEMILLA = 1;
const CON_RESULTADO = 3; // rondas con el resultado ya apuntado
// Juegos de la pareja a y de la b, en este orden: hay un empate y un 6-0
// (el 0 es un resultado apuntado, no «sin apuntar»).
const RESULTADOS = [[6, 3], [2, 6], [4, 4], [5, 3], [6, 0], [3, 5]];

// Fecha de la primera inscripción y minutos hasta la siguiente: cada fila
// con su created_at distinto (el panel ordena por ahí).
const PRIMERA_INSCRIPCION = Date.UTC(2026, 9, 26, 17, 30);
const MINUTOS_ENTRE_INSCRIPCIONES = 37;

// Nombres que salen primero, con casos que conviene ver en pantalla: nombres
// MUY largos (más de 40 letras), compuestos, con «de la», tildes, ñ y guion.
const ELEGIDOS = {
  masculino: [
    'José Manuel Sánchez Barroso', // también se apunta en la 2.ª categoría
    'Antonio Jesús Fernández de Córdoba Villalobos', // 45 letras
    'Íñigo Muñoz Ibáñez',
    'Francisco Javier Ruiz Galván',
    'Rafael Domínguez Butrón',
    'Juan Carlos Pérez Marchante',
    'Miguel Ángel Romero Caro',
    'David Jiménez Aragón',
    'Álvaro Benítez Panés',
    'Manuel Jesús Gómez Gallardo',
    'Pablo Moreno Sevilla',
    'Sergio Castro Valencia',
    'Daniel Ortega Lobato',
    'Juan Bautista Gutiérrez de la Concha Montenegro', // 47 letras
    'Jesús María Vázquez Mena',
    'Alejandro Torres Pacheco',
  ],
  femenino: [
    'María del Carmen Rodríguez Caro',
    'María de los Ángeles Domínguez Sánchez-Barroso', // 46 letras
    'Lucía Fernández Galván',
    'Rocío Gómez Butrón',
    'Inmaculada Ruiz Marchante',
    'Ana Belén Moreno Aragón',
    'Macarena Jiménez Panés',
    'Laura Pérez Sevilla',
    'Cristina Benítez Lobato',
    'Elena Castro Mena',
    'Marta Ortega Pacheco',
    'Isabel Vázquez Gallardo',
  ],
};
// Para cuando se piden más: nombre + dos apellidos.
const NOMBRES = {
  masculino: ['José Manuel', 'Antonio', 'Francisco Javier', 'Manuel', 'David', 'Juan Carlos', 'Rafael', 'Miguel Ángel', 'Daniel', 'Pablo', 'Sergio', 'Alejandro', 'Jesús', 'Fernando', 'Íñigo', 'Álvaro', 'Rubén', 'Iván', 'Óscar', 'Raúl', 'Adrián', 'Diego', 'Jorge', 'Alberto', 'Ignacio', 'Enrique', 'Joaquín', 'Ramón', 'Gonzalo', 'Víctor'],
  femenino: ['María del Carmen', 'Ana Belén', 'Lucía', 'Rocío', 'Inmaculada', 'Macarena', 'Laura', 'Cristina', 'Elena', 'Marta', 'Isabel', 'Pilar', 'Raquel', 'Patricia', 'Beatriz', 'Nuria', 'Silvia', 'Mercedes', 'Alba', 'Irene', 'Andrea', 'Esther', 'Noelia', 'Ángela', 'Sonia', 'Mónica', 'Julia', 'Claudia', 'Alicia', 'Rosario'],
};
const APELLIDOS = ['Sánchez', 'Barroso', 'Ruiz', 'Galván', 'Muñoz', 'Ibáñez', 'Domínguez', 'Butrón', 'Pérez', 'Marchante', 'Romero', 'Caro', 'Jiménez', 'Aragón', 'Benítez', 'Panés', 'Gómez', 'Gallardo', 'Moreno', 'Sevilla', 'Castro', 'Valencia', 'Ortega', 'Lobato', 'Vázquez', 'Mena', 'Torres', 'Pacheco', 'Fernández', 'García', 'Rodríguez', 'López', 'Martín', 'Herrera', 'Delgado', 'Navarro', 'Ramos', 'Gil', 'Serrano', 'Molina', 'Morales', 'Núñez', 'Medina', 'Cabrera', 'Reyes', 'Vega', 'Fuentes', 'Carmona', 'Ríos', 'Bernal'];

const generoDe = (categoria) => (/^femenin/i.test(String(categoria).trim()) ? 'femenino' : 'masculino');

// Como norm_nombre_inscripcion: sin tildes, en minúsculas y con un solo
// espacio. Dos nombres iguales así no se pueden apuntar en la misma categoría.
const normalizar = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const correoDe = (nombre) => `${normalizar(nombre).replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '')}@ejemplo.test`;

// Nombres de un género, sin fin: primero los elegidos y después nombre + dos
// apellidos, salteados (7919 es primo con el total, así no se repite ninguno).
function* nombresDe(genero) {
  yield* ELEGIDOS[genero];
  const pila = NOMBRES[genero];
  const F = pila.length;
  const L = APELLIDOS.length;
  const total = F * L * L;
  for (let k = 0; k < total; k++) {
    const x = (k * 7919 + 101) % total;
    const ap1 = APELLIDOS[Math.floor(x / F) % L];
    const ap2 = APELLIDOS[Math.floor(x / (F * L))];
    if (ap1 !== ap2) yield `${pila[x % F]} ${ap1} ${ap2}`;
  }
}

// ?jugadores=9,8,5 → [9, 8, 5, 0, 0]: cuántos sueltos hay en cada categoría,
// en el orden de config.categories (las que no salen, ninguno). Sin el
// parámetro, JUGADORES_POR_DEFECTO. Lo que no sea un número (solo cifras)
// cuenta 0, y de 64 no pasa.
const esCantidad = (x) => /^\d+$/.test(x);
export function leerJugadores(texto, nCategorias) {
  const t = String(texto ?? '').trim();
  const lista = t === ''
    ? JUGADORES_POR_DEFECTO
    : t.split(',').map((x) => (esCantidad(x.trim()) ? Math.min(Number(x.trim()), MAX_POR_CATEGORIA) : 0));
  return Array.from({ length: nCategorias }, (_, i) => lista[i] ?? 0);
}

// Lo que conviene avisar de un ?jugadores mal escrito (si no, saldría un
// torneo con menos jugadores sin saber por qué).
function avisosJugadores(texto, nCategorias) {
  const t = String(texto ?? '').trim();
  if (t === '') return [];
  const partes = t.split(',').map((x) => x.trim());
  const avisos = [];
  const raras = partes.filter((x) => x !== '' && !esCantidad(x));
  if (raras.length) avisos.push(`?jugadores: ${raras.map((x) => `«${x}»`).join(', ')} no es un número de jugadores; cuenta como 0.`);
  if (partes.some((x) => esCantidad(x) && Number(x) > MAX_POR_CATEGORIA)) avisos.push(`?jugadores: como mucho ${MAX_POR_CATEGORIA} por categoría.`);
  if (partes.slice(nCategorias).some((x) => x !== '' && x !== '0')) avisos.push(`?jugadores trae más números que categorías tiene el torneo (${nCategorias}): los de más no cuentan.`);
  return avisos;
}

// ?pistas=N → pistas del torneo (courtsCount), de 1 a 20; si no, 2.
export function leerPistas(texto) {
  const n = Number(String(texto ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= MAX_PISTAS ? n : PISTAS_POR_DEFECTO;
}

// Sueltos de prueba: `cuantos[i]` en la categoría `categorias[i]`. Se apuntan
// turnándose las categorías (como llegan de verdad), cada uno con su
// created_at, y con id '00000000-0000-4000-9000-…' (los de ?individual=1
// llevan …-8000-…). La misma persona (mismo nombre, correo y teléfono) está
// en las dos primeras categorías del mismo género que tengan jugadores.
export function sueltosAmericano(torneoId, categorias, cuantos) {
  const generadores = {};
  const usados = new Set();
  let personas = 0;
  const nuevaPersona = (genero) => {
    generadores[genero] = generadores[genero] || nombresDe(genero);
    for (;;) {
      const { value: nombre, done } = generadores[genero].next();
      if (done) throw new Error(`Ya no quedan nombres (${genero}) para los sueltos de prueba.`);
      const clave = normalizar(nombre);
      if (usados.has(clave)) continue;
      usados.add(clave);
      personas += 1;
      return { nombre, correo: correoDe(nombre), telefono: `6001${String(personas).padStart(5, '0')}` };
    }
  };
  const porCategoria = categorias.map((cat, c) => Array.from({ length: cuantos[c] || 0 }, () => nuevaPersona(generoDe(cat))));

  const c1 = porCategoria.findIndex((lista) => lista.length > 0);
  const c2 = c1 < 0 ? -1 : porCategoria.findIndex((lista, c) => c > c1 && lista.length > 0
    && generoDe(categorias[c]) === generoDe(categorias[c1]));
  if (c2 >= 0) porCategoria[c2][Math.min(2, porCategoria[c2].length - 1)] = porCategoria[c1][0];

  const orden = [];
  const vueltas = Math.max(0, ...porCategoria.map((lista) => lista.length));
  for (let i = 0; i < vueltas; i++) {
    categorias.forEach((category, c) => { if (i < porCategoria[c].length) orden.push([category, porCategoria[c][i]]); });
  }
  return orden.map(([category, p], g) => ({
    id: `00000000-0000-4000-9000-${String(g + 1).padStart(12, '0')}`,
    tournament_id: torneoId,
    category,
    player1_name: p.nombre,
    player1_email: p.correo,
    player1_phone: p.telefono,
    player1_shirt_size: null,
    player2_name: null, player2_email: null, player2_phone: null, player2_shirt_size: null,
    // El americano no pide las horas «no puede».
    unavailable_times: null,
    // Pago pendiente en el club: lo que deja la web cuando hay cuota.
    payment_status: 'pending',
    payment_method: 'club',
    amount_paid: null,
    paid_at: null,
    confirmation_status: 'pending',
    confirmed_at: null,
    pareja_id: null,
    created_at: new Date(PRIMERA_INSCRIPCION + g * MINUTOS_ENTRE_INSCRIPCIONES * 60000).toISOString(),
  }));
}

// config.americano[categoría] con las rondas repartidas entre `sueltos` (los
// de una categoría, por orden de inscripción) y los resultados de las
// CON_RESULTADO primeras. Solo id y nombre: nunca correos ni teléfonos.
export function americanoDeCategoria(sueltos, { dia, pistas = AJUSTES.pistas, rondas = AJUSTES.rondas, semilla = SEMILLA } = {}) {
  const jugadores = sueltos.map((s) => ({ id: s.id, nombre: s.player1_name }));
  const repartidas = generarRondasAmericano(jugadores.map((j) => j.id), { pistas: pistas.length, rondas, semilla });
  return {
    ajustes: { dia, inicio: AJUSTES.inicio, minutos: AJUSTES.minutos, pistas: [...pistas], rondas, compensar: AJUSTES.compensar },
    fuera: [],
    jugadores,
    rondas: repartidas.map((r, i) => ({
      partidos: r.partidos.map((p, k) => {
        const [juegosA, juegosB] = i < CON_RESULTADO ? RESULTADOS[(i * pistas.length + k) % RESULTADOS.length] : [null, null];
        return { pista: pistas[k], a: [...p.a], b: [...p.b], juegosA, juegosB };
      }),
      descansan: [...r.descansan],
    })),
    semilla,
  };
}

// El torneo de la semilla convertido en un americano abierto.
//   pistas, jugadores: el texto de ?pistas y ?jugadores (o null).
//   rondas:    la primera categoría, con las rondas ya repartidas.
//   publicado: bracketPublished (la página pública solo enseña lo publicado).
export function sembrarAmericano(torneo, { pistas = null, jugadores = null, rondas = false, publicado = false } = {}) {
  const base = torneo?.config || {};
  const avisos = [];
  const categorias = String(base.categories || '').split(',').map((c) => c.trim()).filter(Boolean);
  if (!categorias.length) avisos.push('El torneo no tiene categorías: no hay jugadores sueltos ni rondas.');
  avisos.push(...avisosJugadores(jugadores, categorias.length));
  const courtsCount = leerPistas(pistas);
  if (String(pistas ?? '').trim() !== '' && courtsCount !== Number(String(pistas).trim())) {
    avisos.push(`?pistas: «${String(pistas).trim()}» no vale (de 1 a ${MAX_PISTAS}); el torneo va con ${courtsCount}.`);
  }
  const sueltos = sueltosAmericano(torneo?.id, categorias, leerJugadores(jugadores, categorias.length));

  const config = {
    ...base,
    registrationMode: 'individual',
    mixingFormat: 'americano',
    participants: [],
    rounds: {},
    consRounds: {},
    phase: 'setup',
    courtsCount,
    bracketPublished: !!publicado,
  };
  // Sin rondas, el americano empieza de cero (aunque la semilla trajera uno).
  delete config.americano;
  if (rondas && categorias.length) {
    const cat = categorias[0];
    const deCat = sueltos.filter((s) => s.category === cat);
    if (deCat.length >= MIN_PARA_RONDAS) {
      const enPistas = AJUSTES.pistas.filter((n) => n <= courtsCount);
      config.americano = { [cat]: americanoDeCategoria(deCat, { dia: base.startDate, pistas: enPistas }) };
    } else {
      avisos.push(`Sin rondas: «${cat}» tiene ${deCat.length} jugadores y hacen falta al menos ${MIN_PARA_RONDAS}.`);
    }
  }
  return { status: 'open', config, sueltos, avisos };
}
