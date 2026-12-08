import { Fragment, useState } from 'react';
import {
  normalizarAmericano, nombresAmericano, rondasConHora, clasificacionDe,
  partidoJugado, numeroCorto, diaCorto, minutosDe,
} from '../utils/americano';
import { useServerTime } from '../utils/serverTime';

// AMERICANO en la página pública del torneo (/torneos/:id/cuadro), 7/12/2026.
// Lo que ven los jugadores de UNA categoría, sacado de config.americano[cat]
// (ver src/utils/americano.js): la clasificación individual y las rondas con
// su hora, pista, parejas, resultado y quién descansa. En «¿Quién eres?» cada
// uno elige su nombre y ve arriba sus partidos, y se le resaltan en las rondas
// y en la clasificación; se recuerda en el móvil por torneo y categoría. Solo
// lectura: los resultados los apunta el club en el panel.
//
//   <AmericanoPublico config={tournament.config} cat="C" torneoId={id} />
//
// Pensado primero para el móvil (390 px): los nombres largos parten línea y
// nada tiene un ancho fijo que pueda salirse de la pantalla.

const AZUL = '#1B3A6E';

const tarjeta = {
  backgroundColor: 'white',
  border: '1px solid #E2E8F0',
  borderRadius: '1rem',
  boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
  overflow: 'hidden',
  minWidth: 0,
};

const cabecera = {
  padding: '0.875rem 1.25rem',
  backgroundColor: '#F8FAFC',
  borderBottom: '1px solid #E2E8F0',
};

const tituloSeccion = { margin: 0, fontSize: '0.95rem', fontWeight: 800, color: '#0F172A' };

// Nombres largos: parten línea donde haga falta en vez de salirse (break-word,
// para los Safari antiguos que no conocen «anywhere»).
const partir = { overflowWrap: 'anywhere', wordBreak: 'break-word' };

// El nombre de quien ha elegido «¿Quién eres?», en los partidos y en los que descansan.
const marcaYo = { backgroundColor: '#FDE68A', color: 'inherit', borderRadius: '0.25rem', padding: '0 0.15rem' };

const etiqueta = (fondo, color, borde) => ({
  display: 'inline-block',
  padding: '0.15rem 0.55rem',
  borderRadius: '2rem',
  border: `1px solid ${borde}`,
  backgroundColor: fondo,
  color,
  fontSize: '0.68rem',
  fontWeight: 800,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
});
const EN_JUEGO = etiqueta('#FFFBEB', '#B45309', '#FDE68A');
const JUGADA = etiqueta('#F0FDF4', '#15803D', '#DCFCE7');

const marcador = (jugado) => ({
  flexShrink: 0,
  minWidth: '3.5rem',
  padding: '0.3rem 0.55rem',
  borderRadius: '0.5rem',
  backgroundColor: jugado ? AZUL : '#F1F5F9',
  color: jugado ? 'white' : '#64748B',
  fontSize: '0.9rem',
  fontWeight: 800,
  textAlign: 'center',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
});

const MEDALLAS = { 1: '🥇', 2: '🥈', 3: '🥉' };

// Nombre de la pista n: el que le haya puesto el club (config.courtNames) o «Pista n».
function nombrePista(courtNames, n) {
  if (n == null) return '';
  const propio = courtNames && typeof courtNames === 'object' ? courtNames[n] : null;
  return propio != null && String(propio).trim() ? String(propio).trim() : `Pista ${n}`;
}

// rondasConHora da «24:20» si el americano pasa de medianoche: aquí se
// escribe como en el reloj (00:20).
function horaReloj(hhmm) {
  const m = /^(\d+):(\d{2})$/.exec(String(hhmm ?? ''));
  return m ? `${String(Number(m[1]) % 24).padStart(2, '0')}:${m[2]}` : '';
}

// Diferencia de juegos con signo: +3, −2 (con el signo menos de verdad), 0.
const conSigno = (d) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '0');

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// El partido de un jugador en una ronda visto desde su lado: compañero,
// rivales y juegos (los suyos primero). null si esa ronda no juega.
function partidoDe(ronda, id) {
  for (const p of ronda.partidos) {
    const enA = p.a.includes(id);
    if (!enA && !p.b.includes(id)) continue;
    return {
      p,
      companero: (enA ? p.a : p.b).find((x) => x !== id) ?? '',
      rivales: enA ? p.b : p.a,
      favor: enA ? p.juegosA : p.juegosB,
      contra: enA ? p.juegosB : p.juegosA,
    };
  }
  return null;
}

// «¿Quién eres?» se recuerda en el móvil, por torneo y categoría. Sin
// almacenamiento (navegación privada) vale mientras la página siga abierta.
const claveYo = (torneoId, cat) => (torneoId != null && cat ? `pm_americano_yo_${torneoId}_${cat}` : null);

function leerYo(clave) {
  if (!clave) return '';
  try { return localStorage.getItem(clave) || ''; } catch { return ''; }
}

function guardarYo(clave, id) {
  if (!clave) return;
  try {
    if (id) localStorage.setItem(clave, id);
    else localStorage.removeItem(clave);
  } catch { /* sin almacenamiento */ }
}

// Nombres seguidos («A y B», o «X, Y» con separador), con el de quien ha
// elegido «¿Quién eres?» marcado.
function Nombres({ ids, nombre, yo, separador = ' y ' }) {
  return ids.map((id, i) => (
    <Fragment key={i}>
      {i > 0 && separador}
      {yo && id === yo ? <mark style={marcaYo}>{nombre(id)}</mark> : nombre(id)}
    </Fragment>
  ));
}

// Arriba, lo de quien ha elegido su nombre: posición, juegos y su partido de
// cada ronda (o que descansa).
function TarjetaYo({ yo, fila, total, hayResultados, rondas, iEnJuego, nombre, courtNames }) {
  return (
    <section data-americano-yo={yo} style={{ ...tarjeta, border: `1.5px solid ${AZUL}` }}>
      <div style={{ padding: '1rem 1.25rem', backgroundColor: '#EBF0FA', borderBottom: '1px solid #D6E0F0' }}>
        <div style={{ fontSize: '0.7rem', fontWeight: 800, color: AZUL, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          Tus partidos
        </div>
        <h3 style={{ margin: '0.15rem 0 0', fontSize: '1.15rem', fontWeight: 900, color: '#0F172A', ...partir }}>
          {nombre(yo)}
        </h3>
        {/* Sin resultados todos van empatados a 0: la posición aún no dice nada. */}
        {hayResultados && fila && (
          <p style={{ margin: '0.3rem 0 0', fontSize: '0.92rem', fontWeight: 700, color: '#334155' }}>
            {MEDALLAS[fila.posicion] && <span aria-hidden="true">{`${MEDALLAS[fila.posicion]} `}</span>}
            {`${fila.posicion}º de ${total} · ${numeroCorto(fila.puntos)} juegos`}
            {fila.compensacion > 0 && (
              <span style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#64748B' }}>
                {`+${numeroCorto(fila.compensacion)} por descansos`}
              </span>
            )}
          </p>
        )}
      </div>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rondas.map((r, i) => {
          const suyo = partidoDe(r, yo);
          const jugado = !!suyo && partidoJugado(suyo.p);
          const linea = [`Ronda ${r.n}`, horaReloj(r.hora), suyo ? nombrePista(courtNames, suyo.p.pista) : '']
            .filter(Boolean).join(' · ');
          const gana = jugado && suyo.favor > suyo.contra;
          const pierde = jugado && suyo.favor < suyo.contra;
          return (
            <li
              key={r.n}
              data-americano-yo-ronda={r.n}
              style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.7rem 1.25rem', borderTop: i > 0 ? '1px solid #F1F5F9' : 'none', backgroundColor: i === iEnJuego ? '#FFFBEB' : 'white' }}
            >
              <div style={{ flex: 1, minWidth: 0, ...partir }}>
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem', fontSize: '0.75rem', fontWeight: 800, color: AZUL }}>
                  <span style={{ minWidth: 0 }}>{linea}</span>
                  {i === iEnJuego && <span style={EN_JUEGO}>En juego</span>}
                </div>
                {suyo ? (
                  <div style={{ marginTop: '0.2rem', fontSize: '0.9rem', lineHeight: 1.35, color: '#0F172A' }}>
                    Con <strong>{nombre(suyo.companero)}</strong> contra <Nombres ids={suyo.rivales} nombre={nombre} />
                  </div>
                ) : (
                  <div style={{ marginTop: '0.2rem', fontSize: '0.9rem', fontStyle: 'italic', color: '#64748B' }}>
                    {r.descansan.includes(yo) ? 'Descansas' : 'No juegas en esta ronda'}
                  </div>
                )}
              </div>
              {jugado && (
                <div style={{ flexShrink: 0, textAlign: 'center' }}>
                  <div style={marcador(true)}>{`${suyo.favor} - ${suyo.contra}`}</div>
                  <div style={{ marginTop: '0.2rem', fontSize: '0.68rem', fontWeight: 800, color: gana ? '#15803D' : pierde ? '#B91C1C' : '#64748B' }}>
                    {gana ? 'Ganado' : pierde ? 'Perdido' : 'Empate'}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const th = { padding: '0.55rem 0.4rem', color: '#64748B', fontWeight: 700, fontSize: '0.72rem', textAlign: 'center', whiteSpace: 'nowrap', borderBottom: '1px solid #E2E8F0' };
const td = { padding: '0.65rem 0.4rem', textAlign: 'center', verticalAlign: 'middle' };

// Clasificación individual (ya ordenada por clasificacionDe). Tabla de ancho
// fijo: el nombre se queda con lo que sobra y parte línea si no cabe.
function Clasificacion({ filas, yo, nombre }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: '0.875rem' }}>
      <colgroup>
        <col style={{ width: '3.4rem' }} />
        <col />
        <col style={{ width: '2.4rem' }} />
        <col style={{ width: '2.9rem' }} />
        <col style={{ width: '3.9rem' }} />
      </colgroup>
      <thead>
        <tr style={{ backgroundColor: '#F8FAFC' }}>
          <th scope="col" style={th}>#</th>
          <th scope="col" style={{ ...th, textAlign: 'left' }}>Jugador</th>
          <th scope="col" style={th} title="Partidos jugados">PJ</th>
          <th scope="col" style={th} title="Diferencia de juegos">Dif.</th>
          <th scope="col" style={th}>Juegos</th>
        </tr>
      </thead>
      <tbody>
        {filas.map((f) => {
          const mia = !!yo && f.id === yo;
          return (
            <tr
              key={f.id}
              data-americano-ranking={f.posicion}
              data-americano-mio={mia ? 'true' : undefined}
              style={{ borderTop: '1px solid #F1F5F9', backgroundColor: mia ? '#EBF0FA' : 'white' }}
            >
              <td style={{ ...td, whiteSpace: 'nowrap', fontWeight: 800, color: f.posicion <= 3 ? '#0F172A' : '#64748B', boxShadow: mia ? `inset 3px 0 0 ${AZUL}` : 'none' }}>
                {MEDALLAS[f.posicion] && <span aria-hidden="true">{`${MEDALLAS[f.posicion]} `}</span>}
                {`${f.posicion}º`}
              </td>
              <td style={{ ...td, textAlign: 'left', lineHeight: 1.35, ...partir }}>
                <span style={{ fontWeight: mia ? 800 : 700, color: mia ? AZUL : '#0F172A' }}>{nombre(f.id)}</span>
                {mia && (
                  <>
                    {' '}
                    <span style={{ padding: '0.05rem 0.4rem', borderRadius: '2rem', backgroundColor: AZUL, color: 'white', fontSize: '0.65rem', fontWeight: 800, whiteSpace: 'nowrap', verticalAlign: 'middle' }}>Tú</span>
                  </>
                )}
                {f.compensacion > 0 && (
                  <span style={{ display: 'block', fontSize: '0.72rem', fontWeight: 500, color: '#64748B' }}>
                    {`+${numeroCorto(f.compensacion)} por descansos`}
                  </span>
                )}
              </td>
              <td style={{ ...td, color: '#475569' }}>{f.jugados}</td>
              <td style={{ ...td, color: '#475569', whiteSpace: 'nowrap' }}>{conSigno(f.diferencia)}</td>
              <td style={{ ...td, fontWeight: 900, color: '#0F172A', whiteSpace: 'nowrap' }}>{numeroCorto(f.puntos)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// Una ronda: sus partidos (pista, parejas y resultado, con la ganadora en
// negrita) y quién descansa.
function TarjetaRonda({ ronda, estado, yo, nombre, courtNames }) {
  const titulo = [`Ronda ${ronda.n}`, horaReloj(ronda.hora)].filter(Boolean).join(' · ');
  const descansan = ronda.descansan.filter(Boolean); // un hueco vacío (dato roto) no es nadie
  return (
    <article
      data-americano-ronda={ronda.n}
      style={{ ...tarjeta, border: estado === 'enJuego' ? '1.5px solid #FBBF24' : tarjeta.border }}
    >
      <div style={{ ...cabecera, padding: '0.7rem 1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h4 style={tituloSeccion}>{titulo}</h4>
        {estado === 'enJuego' && <span style={EN_JUEGO}>En juego</span>}
        {estado === 'jugada' && <span style={JUGADA}>Jugada</span>}
      </div>
      {ronda.partidos.length === 0 && (
        <p style={{ margin: 0, padding: '0.75rem 1rem', fontSize: '0.85rem', color: '#64748B' }}>Sin partidos en esta ronda.</p>
      )}
      {ronda.partidos.map((p, i) => {
        const jugado = partidoJugado(p);
        const ganaA = jugado && p.juegosA > p.juegosB;
        const ganaB = jugado && p.juegosB > p.juegosA;
        const mio = !!yo && (p.a.includes(yo) || p.b.includes(yo));
        return (
          <div
            key={i}
            data-americano-partido={`${ronda.n}-${i + 1}`}
            data-americano-mio={mio ? 'true' : undefined}
            style={{ padding: '0.7rem 1rem', borderTop: i > 0 ? '1px solid #F1F5F9' : 'none', backgroundColor: mio ? '#EBF0FA' : 'white', boxShadow: mio ? `inset 3px 0 0 ${AZUL}` : 'none' }}
          >
            {p.pista != null && (
              <div style={{ marginBottom: '0.3rem', fontSize: '0.68rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em', ...partir }}>
                {nombrePista(courtNames, p.pista)}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: '0.9rem', lineHeight: 1.35, color: '#0F172A', ...partir }}>
                <div style={{ fontWeight: ganaA ? 800 : 500 }}>
                  <Nombres ids={p.a} nombre={nombre} yo={yo} />
                </div>
                <div style={{ fontWeight: ganaB ? 800 : 500 }}>
                  <span style={{ fontWeight: 500, color: '#64748B' }}>contra </span>
                  <Nombres ids={p.b} nombre={nombre} yo={yo} />
                </div>
              </div>
              <span style={marcador(jugado)}>{jugado ? `${p.juegosA} - ${p.juegosB}` : '—'}</span>
            </div>
          </div>
        );
      })}
      {descansan.length > 0 && (
        <div
          data-americano-descansa={ronda.n}
          style={{ padding: '0.6rem 1rem', borderTop: '1px solid #F1F5F9', backgroundColor: '#F8FAFC', fontSize: '0.85rem', lineHeight: 1.4, color: '#475569', ...partir }}
        >
          <span style={{ fontWeight: 800 }}>{descansan.length === 1 ? 'Descansa:' : 'Descansan:'}</span>{' '}
          <Nombres ids={descansan} nombre={nombre} yo={yo} separador=", " />
        </div>
      )}
    </article>
  );
}

export default function AmericanoPublico({ config, cat, torneoId }) {
  const crudo = config?.americano && typeof config.americano === 'object' ? config.americano[cat] : null;
  const am = normalizarAmericano(crudo);
  const nombres = nombresAmericano(am);
  const nombre = (id) => nombres.get(id) || 'Jugador';
  const rondas = rondasConHora(am);
  const clasificacion = clasificacionDe(am);
  const courtNames = config?.courtNames;

  // «¿Quién eres?»: lo último elegido aquí o, si no (o si es de otra
  // categoría), lo guardado en el móvil. Si ese jugador ya no está en la
  // lista, se vuelve a «Todos».
  const clave = claveYo(torneoId, cat);
  const [elegido, setElegido] = useState(null);
  const guardado = elegido && elegido.clave === clave ? elegido.id : leerYo(clave);
  const yo = guardado && nombres.has(guardado) ? guardado : '';
  const elegir = (e) => {
    const id = e.target.value;
    setElegido({ clave, id });
    guardarYo(clave, id);
  };

  const hayResultados = rondas.some((r) => r.partidos.some(partidoJugado));
  // «En juego» va por el reloj (hora oficial del servidor): la ronda cuya
  // hora ya ha empezado y aún no ha acabado, el día del americano. Así no sale
  // días antes ni se queda atrás si los resultados se apuntan tarde. Si esa
  // ronda ya tiene todos los resultados, sale «Jugada».
  const ahora = useServerTime(30000);
  const rondaCompleta = (r) => r.partidos.length > 0 && r.partidos.every(partidoJugado);
  const hoy = `${ahora.getFullYear()}-${String(ahora.getMonth() + 1).padStart(2, '0')}-${String(ahora.getDate()).padStart(2, '0')}`;
  const ini = minutosDe(am.ajustes.inicio);
  const minAhora = ahora.getHours() * 60 + ahora.getMinutes();
  const iReloj = hoy === am.ajustes.dia && ini != null
    ? rondas.findIndex((r, i) => minAhora >= ini + i * am.ajustes.minutos && minAhora < ini + (i + 1) * am.ajustes.minutos)
    : -1;
  const iEnJuego = iReloj >= 0 && !rondaCompleta(rondas[iReloj]) ? iReloj : -1;
  const estadoDe = (r, i) => {
    if (i === iEnJuego) return 'enJuego';
    return rondaCompleta(r) ? 'jugada' : '';
  };

  const jugadores = am.jugadores
    .map((j) => ({ id: j.id, nombre: nombre(j.id) }))
    .sort((x, y) => x.nombre.localeCompare(y.nombre, 'es', { sensitivity: 'base' }));
  const resumen = [
    diaCorto(am.ajustes.dia),
    plural(jugadores.length, 'jugador', 'jugadores'),
    plural(rondas.length, 'ronda', 'rondas'),
    `desde las ${am.ajustes.inicio}`,
  ].filter(Boolean).join(' · ');
  const filaYo = yo ? clasificacion.find((f) => f.id === yo) : null;

  return (
    <div data-americano-publico={cat || ''} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0 }}>
      <header style={{ ...tarjeta, padding: '1rem 1.25rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 900, color: '#0F172A', ...partir }}>
          <span aria-hidden="true">🎾 </span>
          {cat ? `Americano · ${cat}` : 'Americano'}
        </h2>
        {rondas.length > 0 && (
          <>
            <p style={{ margin: '0.3rem 0 0', fontSize: '0.88rem', fontWeight: 600, color: '#475569' }}>{resumen}</p>
            {jugadores.length > 0 && (
              <label style={{ display: 'block', marginTop: '1rem' }}>
                <span style={{ display: 'block', marginBottom: '0.35rem', fontSize: '0.85rem', fontWeight: 800, color: AZUL }}>
                  ¿Quién eres?
                </span>
                <select
                  value={yo}
                  onChange={elegir}
                  style={{ display: 'block', width: '100%', maxWidth: '26rem', minHeight: '44px', padding: '0.55rem 0.75rem', borderRadius: '0.75rem', border: '1.5px solid #CBD5E1', backgroundColor: 'white', color: '#0F172A', fontWeight: 600, cursor: 'pointer' }}
                >
                  <option value="">Todos</option>
                  {jugadores.map((j) => (
                    <option key={j.id} value={j.id}>{j.nombre}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </header>

      {rondas.length === 0 ? (
        <p style={{ ...tarjeta, margin: 0, padding: '1.25rem', textAlign: 'center', color: '#64748B' }}>
          Todavía no hay rondas.
        </p>
      ) : (
        <>
          {yo && (
            <TarjetaYo
              yo={yo}
              fila={filaYo}
              total={clasificacion.length}
              hayResultados={hayResultados}
              rondas={rondas}
              iEnJuego={iEnJuego}
              nombre={nombre}
              courtNames={courtNames}
            />
          )}

          <section style={tarjeta}>
            <div style={cabecera}>
              <h3 style={tituloSeccion}><span aria-hidden="true">🏆 </span>Clasificación</h3>
            </div>
            {hayResultados ? (
              <Clasificacion filas={clasificacion} yo={yo} nombre={nombre} />
            ) : (
              <p style={{ margin: 0, padding: '1rem 1.25rem', fontSize: '0.9rem', color: '#64748B' }}>Aún no hay resultados.</p>
            )}
          </section>

          <section>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.875rem' }}>
              <h3 style={{ ...tituloSeccion, fontSize: '1.05rem' }}>Rondas</h3>
              <div style={{ flex: 1, height: '1px', backgroundColor: '#E2E8F0' }} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 20rem), 1fr))', gap: '0.875rem' }}>
              {rondas.map((r, i) => (
                <TarjetaRonda key={r.n} ronda={r} estado={estadoDe(r, i)} yo={yo} nombre={nombre} courtNames={courtNames} />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
