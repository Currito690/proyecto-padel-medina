// Simulador de torneos: monta el panel de torneos del admin (el mismo código
// que en producción) contra un Supabase de mentira en memoria (fakeSupabase.js)
// y un admin de mentira (fakeAuth.jsx). Ver vite.config.js para los alias.
//
//   npx vite --config sim-torneo/vite.config.js        → http://localhost:4175
//   node sim-torneo/generar-datos.mjs                   → regenera datos.js
//   http://localhost:4175/?vista=cuadro                 → página PÚBLICA del cuadro
//     (usa sim-torneo/cuadro.json, una config ya generada, como cuadro publicado)
//   http://localhost:4175/?americano=1                  → AMERICANO abierto en el panel,
//     con sueltos de prueba (&rondas=1, &jugadores=9,8,5, &pistas=N: ver abajo)
//   http://localhost:4175/?vista=cuadro&americano=1     → página PÚBLICA del americano
//   http://localhost:4175/?vista=inscripcion&americano=1 → inscripción a un americano
//   http://localhost:4175/?abrir=1 (sola o con lo demás) → panel directo en el editor del torneo
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '../src/index.css';
import TournamentManager from '../src/components/admin/TournamentManager';
import TournamentBracket from '../src/pages/TournamentBracket';
import { prepararCartel } from '../src/utils/cartel';
import TournamentRegistration from '../src/pages/TournamentRegistration';
import { sembrarAmericano } from './sembrarAmericano';

const params = new URLSearchParams(window.location.search);
const vista = params.get('vista');
// ?aviso=texto → prueba el aviso del club (config.avisoPublico) en las páginas públicas.
const aviso = params.get('aviso');

// ?individual=1 → torneo de inscripción individual (mixing): cada jugador se
// apunta solo. En el panel, además, el torneo queda abierto y con jugadores
// sueltos de prueba (9 en Masculino C, 2 en Femenino B). ?cuota=N → cuota de
// N € por jugador.
if (params.get('individual') === '1') {
  const t = window.__SIM_DATOS.tournaments[0];
  const cuota = Number(params.get('cuota'));
  t.config = {
    ...t.config,
    registrationMode: 'individual',
    ...(cuota > 0 ? { registrationFeeEnabled: true, registrationFeeAmount: cuota } : {}),
  };
  if (vista !== 'inscripcion' && vista !== 'cuadro') {
    t.status = 'open';
    const dias = ['06/11', '07/11', '08/11', '09/11', '10/11', '11/11', '12/11', '13/11', '14/11', '15/11'];
    const horas = (de, a) => Array.from({ length: a - de }, (_, i) => `${String(de + i).padStart(2, '0')}:00`);
    const regla = (dia, hs) => ({ id: `${dia}-sim`, day: dia, label: dia, slots: hs.map((h) => `${dia} ${h}`) });
    const cadaDia = (de, a, ds = dias) => ds.map((d) => regla(d, horas(de, a)));
    const jugadores = [
      ['Masculino C', 'Pablo Gil', []],
      ['Masculino C', 'Javier Mora', cadaDia(9, 15)],
      ['Masculino C', 'Luis Vega', cadaDia(16, 23, ['06/11', '09/11', '10/11', '11/11', '12/11', '13/11'])],
      ['Masculino C', 'Sergio Paz', cadaDia(9, 23, dias.slice(0, 5))],
      ['Masculino C', 'Rafa León', cadaDia(9, 23, dias.slice(5))],
      ['Masculino C', 'Dani Ortiz', cadaDia(20, 23)],
      ['Masculino C', 'Iván Soto', []],
      ['Masculino C', 'Marcos Rey', cadaDia(9, 18)],
      ['Masculino C', 'Hugo Cano', cadaDia(9, 23, ['06/11', '07/11'])],
      ['Femenino B', 'Ana Torres', []],
      ['Femenino B', 'Bea Lara', cadaDia(9, 23, ['06/11', '07/11', '08/11'])],
    ];
    window.__SIM_DATOS.tournament_individual_registrations = jugadores.map(([category, nombre, reglas], i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      tournament_id: t.id,
      category,
      player1_name: nombre,
      player1_email: `${nombre.split(' ')[0].toLowerCase()}@ejemplo.test`,
      player1_phone: `6000000${String(i + 10).padStart(2, '0')}`,
      player1_shirt_size: null,
      player2_name: null, player2_email: null, player2_phone: null, player2_shirt_size: null,
      unavailable_times: reglas,
      payment_status: cuota > 0 ? 'pending' : 'not_required',
      payment_method: cuota > 0 ? 'club' : null,
      amount_paid: null,
      paid_at: null,
      confirmation_status: 'pending',
      confirmed_at: null,
      pareja_id: null,
      created_at: new Date(Date.UTC(2026, 10, 1, 10, i)).toISOString(),
    }));
  }
}

// ?americano=1 → torneo AMERICANO (src/utils/americano.js): cada jugador se
// apunta solo y las parejas cambian en cada ronda. El torneo queda abierto,
// sin parejas ni cuadro, y en el panel con sueltos de prueba
// (sembrarAmericano.js): ?jugadores=9,8,5 dice cuántos en cada categoría, en
// el orden de config.categories (sin él, 9 en la primera y 6 en la segunda),
// y ?pistas=N, las pistas del torneo (2 si no). &rondas=1 → la primera
// categoría ya tiene las rondas repartidas, con los resultados de las 3
// primeras. En ?vista=cuadro va siempre con rondas y publicado.
const americano = params.get('americano') === '1';
if (americano) {
  const t = window.__SIM_DATOS.tournaments[0];
  const sembrado = sembrarAmericano(t, {
    pistas: params.get('pistas'),
    jugadores: params.get('jugadores'),
    rondas: vista === 'cuadro' || params.get('rondas') === '1',
    publicado: vista === 'cuadro',
  });
  t.status = sembrado.status;
  t.config = sembrado.config;
  // Los sueltos, solo en el panel: las páginas públicas no los pueden leer
  // (la tabla no tiene SELECT para los jugadores), como en ?individual=1.
  if (vista !== 'inscripcion' && vista !== 'cuadro') {
    window.__SIM_DATOS.tournament_individual_registrations = sembrado.sueltos;
  }
  sembrado.avisos.forEach((a) => console.warn(`[simulador] ${a}`));
}
window.__sim.prepararCartel = prepararCartel; // para probar el cartel desde fuera
const raiz = createRoot(document.getElementById('root'));

// Página pública del cuadro (la del americano también va en esa ruta).
const pintarCuadro = (t) => raiz.render(
  <MemoryRouter initialEntries={[`/torneos/${t.id}/cuadro`]}>
    <Routes>
      <Route path="/torneos/:id/cuadro" element={<TournamentBracket />} />
      <Route path="/torneos/:id" element={<div style={{ padding: 24 }}>(inscripción)</div>} />
      <Route path="/" element={<div style={{ padding: 24 }}>(inicio)</div>} />
    </Routes>
  </MemoryRouter>
);

if (vista === 'cuadro' && americano) {
  // Sin cuadro.json: esa config machacaría la del americano, que ya va
  // publicada (sembrarAmericano).
  const t = window.__SIM_DATOS.tournaments[0];
  if (aviso) t.config = { ...t.config, avisoPublico: aviso };
  pintarCuadro(t);
} else if (vista === 'cuadro') {
  fetch('/cuadro.json').then((r) => r.json()).then((config) => {
    const t = window.__SIM_DATOS.tournaments[0];
    t.config = { ...config, bracketPublished: true, ...(aviso ? { avisoPublico: aviso } : {}) };
    t.status = 'open';
    pintarCuadro(t);
  });
} else if (vista === 'inscripcion') {
  // Página PÚBLICA de inscripción con el torneo abierto y un cartel de prueba.
  const t = window.__SIM_DATOS.tournaments[0];
  t.status = 'open';
  // Abierta de verdad: datos.js viene de una simulación con la inscripción ya cerrada.
  // ?maxNoPuede=N → prueba el máximo de horas «no puede» (config.maxUnavailableHours).
  const maxNoPuede = params.get('maxNoPuede');
  // El plazo de datos.js ya pasó (torneo de noviembre): lo llevamos lejos para
  // que la inscripción siga abierta; ?cerrada=1 la cierra a mano.
  t.config = { ...t.config, posterUrl: '/cartel-prueba.jpg', registrationClosed: params.get('cerrada') === '1', registrationDeadline: '2099-12-31', bracketPublished: false, ...(aviso ? { avisoPublico: aviso } : {}), ...(maxNoPuede ? { maxUnavailableHours: Number(maxNoPuede) } : {}) };
  raiz.render(
    <MemoryRouter initialEntries={[`/torneos/${t.id}`]}>
      <Routes>
        <Route path="/torneos/:id" element={<TournamentRegistration />} />
        <Route path="/" element={<div style={{ padding: 24 }}>(inicio)</div>} />
      </Routes>
    </MemoryRouter>
  );
} else {
  // ?abrir=1 → entra directo al editor del torneo: el panel abre el último
  // torneo que se abrió, que guarda en localStorage (y ahí se queda).
  if (params.get('abrir') === '1') localStorage.setItem('adminActiveTournamentId', window.__SIM_DATOS.tournaments[0].id);
  raiz.render(
    <div className="dashboard-container" style={{ maxWidth: '1200px', margin: '0 auto', padding: '1rem' }}>
      <TournamentManager />
    </div>
  );
}
