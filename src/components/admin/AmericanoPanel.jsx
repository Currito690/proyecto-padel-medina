// Página «🎾 Americano» del panel de torneos (7/12/2026).
//
// En un americano (config.mixingFormat 'americano', con inscripción
// individual) cada jugador se apunta solo y en cada ronda cambian el
// compañero y los rivales. Aquí, por categoría:
//   - los jugadores: los apuntados online y los que se añaden en el club, con
//     su pago y la opción «No juega» (no vino) sin borrar su inscripción;
//   - los ajustes (día, hora, minutos por ronda, pistas, nº de rondas);
//   - las rondas, que se reparten con generarRondasAmericano, y sus
//     resultados (juegos de cada pareja);
//   - la clasificación (cada juego que gana tu pareja suma para ti);
//   - publicarlo en la web y el PDF.
// Todo va en tConfig.americano[cat] (src/utils/americano.js) y se guarda con
// el autoguardado del torneo, como el cuadro. Con la barra roja (esta
// pantalla no guarda) no se deja tocar nada.
import React, { useEffect, useState } from 'react';
import { jsPDF } from 'jspdf';
import { supabase } from '../../services/supabase';
import { toast, confirmDialog } from '../../utils/notify';
import { toTitleCase, normalizeForCompare } from '../../utils/names';
import { descargarBlob } from '../../utils/descargas';
import { origenPublico } from '../../utils/origen';
import { serverNow } from '../../utils/serverTime';
import { dibujarAmericanoPdf } from '../../utils/americanoPdf';
import {
  normalizarAmericano, generarRondasAmericano, rondasConHora, clasificacionAmericano,
  partidoJugado, juegosValidos, ultimaRondaConResultado, ultimaRondaTocada, partidosPorRonda, descansanPorRonda,
  rondasParaDescansosIguales, sugerirRondas, finDelAmericano, minutosDe, textoHora, diaCorto,
  numeroCorto, choquesAmericano, partidosConHora, categoriasAmericano, MIN_JUGADORES, MAX_JUGADORES, MAX_RONDAS,
} from '../../utils/americano';

const MINUTOS_RONDA = [10, 12, 15, 18, 20, 25, 30, 35, 40, 45, 50, 60, 75, 90];

// Días del torneo ('AAAA-MM-DD'), de startDate a endDate (como mucho 60).
function diasDelTorneo(startDate, endDate) {
  const re = /^(\d{4})-(\d{2})-(\d{2})$/;
  const a = re.exec(String(startDate || ''));
  const b = re.exec(String(endDate || ''));
  if (!a || !b) return [];
  const out = [];
  let t = Date.UTC(+a[1], +a[2] - 1, +a[3]);
  const fin = Date.UTC(+b[1], +b[2] - 1, +b[3]);
  while (t <= fin && out.length < 60) {
    out.push(new Date(t).toISOString().slice(0, 10));
    t += 86400000;
  }
  return out;
}

const NOMBRE_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const etiquetaFecha = (f) => {
  const [y, m, d] = f.split('-').map(Number);
  return `${NOMBRE_DIA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${diaCorto(f)}`;
};

// 'A', 'A y B', 'A, B y C'.
const listaY = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

// Fecha local 'AAAA-MM-DD' de una hora (la del servidor).
const fechaDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ¿Dos inscripciones son la misma persona? Mismo nombre (sin tildes ni
// mayúsculas), mismo teléfono (los 9 últimos números) o mismo correo.
const nombreClave = (s) => normalizeForCompare(s?.player1_name || '');
const telClave = (s) => String(s?.player1_phone || '').replace(/\D/g, '').slice(-9);
const correoClave = (s) => String(s?.player1_email || '').trim().toLowerCase();
const mismaPersona = (x, y) => (nombreClave(x) !== '' && nombreClave(x) === nombreClave(y))
  || (telClave(x).length === 9 && telClave(x) === telClave(y))
  || (correoClave(x) !== '' && correoClave(x) === correoClave(y));

// Rondas que «Rehacer» no cambia: hasta la última con algún juego escrito
// (aunque sea de un solo lado) y las que ya han empezado según el reloj del
// servidor (todas, si el día del americano ya pasó).
function rondasFijas(rondas, ajustes) {
  let k = ultimaRondaTocada(rondas) + 1;
  const ini0 = minutosDe(ajustes?.inicio);
  if (ajustes?.dia && ini0 != null) {
    const ahora = serverNow();
    const hoy = fechaDe(ahora);
    if (hoy > ajustes.dia) k = rondas.length;
    else if (hoy === ajustes.dia) {
      const min = ahora.getHours() * 60 + ahora.getMinutes();
      k = Math.max(k, rondas.filter((_, i) => ini0 + i * ajustes.minutos <= min).length);
    }
  }
  return Math.min(k, rondas.length);
}

// Lo que se pone en «⚠️ Pistas ocupadas» para un partido de otra categoría.
const QUE_OTRA = (c) => `un partido del americano de ${c}`;

// Franja 'HH:MM - HH:MM' → [inicio, fin) en minutos; null si está mal.
const tramoDe = (txt) => {
  const [a, b] = String(txt || '').split(' - ');
  const ini = minutosDe(a);
  const finTxt = String(b || '').trim();
  const fin = finTxt === '24:00' ? 1440 : minutosDe(finTxt);
  return ini != null && fin != null && fin > ini ? [ini, fin] : null;
};

// Cuadro de los juegos de un lado: se escribe y se guarda al salir (o con
// Enter). Vacío = sin apuntar. Solo se guarda si se ha tecleado algo: pasar
// por el cuadro sin escribir no cambia nada (ni borra lo que otro acaba de
// apuntar mientras el cursor estaba aquí).
function CampoJuegos({ valor, onGuardar, deshabilitado, etiqueta }) {
  const [txt, setTxt] = useState(valor == null ? '' : String(valor));
  const [escribiendo, setEscribiendo] = useState(false);
  // Si el valor cambia por fuera (se guarda, otro lo apunta, se recarga), se
  // enseña el nuevo, salvo si se está escribiendo en este cuadro.
  const [visto, setVisto] = useState(valor);
  if (valor !== visto) {
    setVisto(valor);
    if (!escribiendo) setTxt(valor == null ? '' : String(valor));
  }
  // Si el cuadro se bloquea mientras se escribe (la pantalla deja de guardar
  // por un cambio desde otro dispositivo), lo tecleado no se guarda: vuelve a
  // lo guardado, y al «Cargar lo último» enseña lo nuevo.
  if (deshabilitado && escribiendo) {
    setEscribiendo(false);
    setTxt(valor == null ? '' : String(valor));
  }
  const guardar = () => {
    if (!escribiendo) return;
    setEscribiendo(false);
    const t = txt.trim();
    if (t === '') {
      if (valor != null) onGuardar(null);
      return;
    }
    const n = Number(t);
    if (!juegosValidos(n)) {
      toast('Pon los juegos con un número de 0 a 99.', 'error');
      setTxt(valor == null ? '' : String(valor));
      return;
    }
    if (n !== valor) onGuardar(n);
  };
  return (
    <input
      data-americano-juegos
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      maxLength={2}
      value={txt}
      disabled={deshabilitado}
      aria-label={etiqueta}
      onFocus={(e) => e.target.select()}
      onChange={(e) => { setTxt(e.target.value.replace(/[^0-9]/g, '').slice(0, 2)); setEscribiendo(true); }}
      onBlur={guardar}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      style={{ width: '3.1rem', height: '44px', boxSizing: 'border-box', textAlign: 'center', fontSize: '1.1rem', fontWeight: 800, color: '#0F172A', border: '1.5px solid #CBD5E1', borderRadius: '0.6rem', background: deshabilitado ? '#F1F5F9' : 'white', flexShrink: 0 }}
    />
  );
}

export default function AmericanoPanel({
  tConfig, setTConfig, sueltos, setSueltos, cargarSueltos, loadingSueltos, tournamentId, dbStatus,
  bloqueado, alDia, comprobarAlDia, marcarConflictoFuera, avisarNoHecho, exportandoRef,
  cambiarPagoSuelto, borrarSuelto, getCourtName, pistaUuid, parejasInscritas = [], publicar, bannerConflicto, onVolver,
}) {
  const catsTorneo = String(tConfig.categories || '').split(',').map((c) => c.trim()).filter(Boolean);
  const amTodo = tConfig.americano && typeof tConfig.americano === 'object' ? tConfig.americano : {};
  const cats = [...new Set([
    ...catsTorneo,
    ...sueltos.map((s) => s.category).filter(Boolean),
    ...Object.keys(amTodo),
  ])];
  const [catElegida, setCatElegida] = useState('');
  const cat = cats.includes(catElegida) ? catElegida : (cats.find((c) => sueltos.some((s) => s.category === c)) || cats[0] || '');
  const guardado = amTodo[cat];
  const am = normalizarAmericano(guardado);
  const [trabajando, setTrabajando] = useState(false);
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [ocupados, setOcupados] = useState(null); // null = sin mirar (o sin poder)
  const [recargar, setRecargar] = useState(0);

  const fee = tConfig.registrationFeeEnabled ? parseFloat(tConfig.registrationFeeAmount || 0) : 0;
  const dias = diasDelTorneo(tConfig.startDate, tConfig.endDate);
  const numPistas = Math.max(1, parseInt(tConfig.courtsCount, 10) || 1);
  const inscritos = sueltos.filter((s) => s.category === cat);
  const fuera = new Set(am.fuera);
  const juegan = inscritos.filter((s) => !fuera.has(s.id));
  const nombreActual = new Map(sueltos.map((s) => [s.id, s.player1_name || '']));

  // Los partidos de las OTRAS categorías de este americano (día, hora, pista).
  const partidosOtras = partidosConHora({ americano: amTodo }).filter((p) => p.cat !== cat);

  // Ajustes que se ven: lo guardado o, si aún no hay nada guardado, lo que
  // se propone (primer día, todas las pistas que se pueden llenar, las
  // rondas para que todos descansen lo mismo y, si otra categoría ya juega
  // ese día en esas pistas, empezar cuando acabe).
  const sinAjustes = !(guardado?.ajustes && typeof guardado.ajustes === 'object');
  const pistasPorDefecto = Array.from({ length: Math.max(1, Math.min(numPistas, Math.floor(juegan.length / 4))) }, (_, i) => i + 1);
  const aj = {
    ...am.ajustes,
    dia: am.ajustes.dia && dias.includes(am.ajustes.dia) ? am.ajustes.dia : (am.ajustes.dia || dias[0] || ''),
    pistas: Array.isArray(guardado?.ajustes?.pistas) ? am.ajustes.pistas : pistasPorDefecto,
  };
  if (!Number.isInteger(guardado?.ajustes?.rondas)) aj.rondas = sugerirRondas(juegan.length, aj.pistas.length);
  if (sinAjustes) {
    const otrasEseDia = partidosOtras.filter((p) => p.fecha === aj.dia && aj.pistas.includes(p.pista));
    const finOtras = Math.max(-1, ...otrasEseDia.map((p) => p.fin));
    if (finOtras >= 0 && finOtras + aj.minutos <= 24 * 60) aj.inicio = textoHora(finOtras);
  }
  const pistasFuera = aj.pistas.filter((p) => p > numPistas);
  // El día guardado ya no está entre las fechas del torneo (se cambiaron).
  const diaFuera = !!aj.dia && dias.length > 0 && !dias.includes(aj.dia);
  const hayRondas = am.rondas.length > 0;
  const ultimaConResultado = ultimaRondaConResultado(am.rondas);
  const fijas = hayRondas ? rondasFijas(am.rondas, aj) : 0;
  const nombre = (id) => nombreActual.get(id) || am.jugadores.find((j) => j.id === id)?.nombre || 'Jugador';
  const enRondas = new Set(am.jugadores.map((j) => j.id));
  const nuevos = hayRondas ? juegan.filter((s) => !enRondas.has(s.id)) : [];
  // Los que salen en rondas que aún se pueden rehacer y ya no juegan
  // (borrados o «No juega»).
  const idsJuegan = new Set(juegan.map((s) => s.id));
  const yaNoJuegan = hayRondas
    ? [...new Set(am.rondas.slice(fijas)
      .flatMap((r) => [...r.partidos.flatMap((p) => [...p.a, ...p.b]), ...r.descansan]))]
      .filter((id) => !idsJuegan.has(id))
    : [];
  // Inscripciones de PAREJA en esta categoría (de antes de hacerlo
  // americano): el americano no las usa.
  const parejasCat = (parejasInscritas || []).filter((r) => r.category === cat && r.confirmation_status !== 'rejected');

  // Cambia el americano de ESTA categoría con lo último de la pantalla. Los
  // nombres se ponen al día con las inscripciones (si se corrigió alguno).
  // Si aún no había ajustes guardados y no se tocan (p. ej. «No juega» antes
  // de repartir), no se guardan: se siguen proponiendo según los que juegan.
  const guardarAm = (fn) => setTConfig((prev) => {
    const prevAm = prev.americano && typeof prev.americano === 'object' ? prev.americano : {};
    const crudo = prevAm[cat];
    const actual = normalizarAmericano(crudo);
    const nuevo = fn(actual);
    if (!nuevo) return prev;
    const jugadores = (nuevo.jugadores || []).map((j) => ({ ...j, nombre: nombreActual.get(j.id) || j.nombre }));
    const guardar = { ...nuevo, jugadores };
    const teniaAjustes = !!(crudo?.ajustes && typeof crudo.ajustes === 'object');
    if (!teniaAjustes && nuevo.ajustes === actual.ajustes) delete guardar.ajustes;
    return { ...prev, americano: { ...prevAm, [cat]: guardar } };
  });
  // Al tocar un ajuste se guardan todos los que se ven (también los
  // propuestos), para que no cambien solos al apuntarse alguien más. Con
  // rondas ya repartidas, la hora y los minutos no pueden llevarlas más allá
  // de las 24:00 (no se bloquearían y la web las pondría a las 00:00).
  const cambiarAjuste = (campo, valor) => {
    if (bloqueado) return;
    if (hayRondas && (campo === 'inicio' || campo === 'minutos')) {
      const fin = finDelAmericano({ ...aj, [campo]: valor }, Math.max(aj.rondas, am.rondas.length));
      if (fin == null || fin > 24 * 60) {
        toast(`Así las rondas acabarían después de las 24:00: ${campo === 'inicio' ? 'empieza antes' : 'pon rondas más cortas'}.`, 'error');
        return;
      }
    }
    guardarAm((a) => ({ ...a, ajustes: { ...aj, [campo]: valor } }));
  };

  // Lo que ya ocupa las pistas ese día (reservas, entrenos, otros torneos):
  // para avisar antes de que el americano se monte encima. Los bloqueos del
  // admin ('bloqueado') son pistas que el club guarda para el torneo y los
  // del propio torneo son sus partidos: no cuentan.
  useEffect(() => {
    let cancelado = false;
    let reintento = null;
    const mirar = async (vuelta = 0) => {
      if (!aj.dia || !tournamentId) { setOcupados(null); return; }
      const numDe = {};
      for (let n = 1; n <= numPistas; n += 1) {
        const id = pistaUuid(n);
        if (id) numDe[id] = n;
      }
      if (Object.keys(numDe).length === 0) {
        // El mapa de pistas aún no ha llegado: se prueba otra vez en un momento.
        if (vuelta < 3) reintento = setTimeout(() => mirar(vuelta + 1), 1200);
        else setOcupados(null);
        return;
      }
      const [bk, bl] = await Promise.all([
        supabase.from('bookings').select('court_id, time_slot, status, created_at')
          .eq('date', aj.dia).in('status', ['confirmed', 'pendiente_pago']),
        supabase.from('blocked_slots').select('court_id, time_slot, tipo, tournament_id').eq('date', aj.dia),
      ]);
      if (cancelado) return;
      if (bk.error || bl.error) { setOcupados(null); return; }
      const lista = [];
      const hace15 = Date.now() - 15 * 60000;
      (bk.data || []).forEach((b) => {
        if (b.status === 'pendiente_pago' && !(Date.parse(b.created_at) >= hace15)) return;
        const t = tramoDe(b.time_slot);
        if (t && numDe[b.court_id]) lista.push({ pista: numDe[b.court_id], ini: t[0], fin: t[1], que: 'una reserva' });
      });
      (bl.data || []).forEach((b) => {
        if (b.tipo === 'bloqueado') return;
        if ((b.tipo === 'torneo' || b.tipo === 'americano') && b.tournament_id === tournamentId) return;
        const t = tramoDe(b.time_slot);
        if (!t || !numDe[b.court_id]) return;
        const que = b.tipo === 'entreno' ? 'un entreno' : (b.tipo === 'torneo' || b.tipo === 'americano') ? 'otro torneo' : 'un bloqueo';
        lista.push({ pista: numDe[b.court_id], ini: t[0], fin: t[1], que });
      });
      setOcupados(lista);
    };
    mirar();
    return () => { cancelado = true; if (reintento) clearTimeout(reintento); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tournamentId, aj.dia, numPistas, recargar]);
  // Los partidos de las otras categorías ese día también ocupan sus pistas
  // (en la base de datos son bloqueos de este mismo torneo, que «ocupados»
  // no cuenta): dos categorías no pueden jugar a la vez en la misma pista.
  const deOtras = partidosOtras
    .filter((p) => p.fecha === aj.dia)
    .map((p) => ({ pista: p.pista, ini: p.ini, fin: p.fin, que: QUE_OTRA(p.cat), cat: p.cat }));
  const catDeQue = new Map(deOtras.map((o) => [o.que, o.cat]));
  const choques = choquesAmericano({ ...am, ajustes: aj }, [...(ocupados || []), ...deOtras]);
  const hayChoqueOtras = choques.some((c) => catDeQue.has(c.que));
  const hayChoqueFuera = choques.some((c) => !catDeQue.has(c.que));

  // Jugadores apuntados también en otra categoría que juega a la misma hora
  // (mismo nombre, teléfono o correo): no pueden estar en dos pistas a la vez.
  const iniEsta = minutosDe(aj.inicio);
  const finEsta = finDelAmericano(aj, Math.max(aj.rondas, am.rondas.length));
  const dobles = []; // [{ nombre, cat, desde, hasta }]
  if (aj.dia && iniEsta != null && finEsta != null) {
    categoriasAmericano({ americano: amTodo, categories: tConfig.categories }).filter((c) => c !== cat).forEach((c) => {
      const o = normalizarAmericano(amTodo[c]);
      const oIni = minutosDe(o.ajustes.inicio);
      const oFin = finDelAmericano(o.ajustes, o.rondas.length);
      if (o.ajustes.dia !== aj.dia || oIni == null || oFin == null || !(oIni < finEsta && iniEsta < oFin)) return;
      const suyos = o.jugadores.map((j) => sueltos.find((s) => s.id === j.id) || { player1_name: j.nombre });
      juegan.forEach((s) => {
        if (suyos.some((y) => mismaPersona(s, y))) {
          dobles.push({ nombre: s.player1_name || 'Jugador', cat: c, desde: Math.max(iniEsta, oIni), hasta: Math.min(finEsta, oFin) });
        }
      });
    });
  }

  const comprobarAntes = async (que) => {
    if (bloqueado) { avisarNoHecho(que); return false; }
    return alDia(que);
  };

  // Antes de repartir: si a esas horas juega otra categoría en las mismas
  // pistas, o hay jugadores en las dos, se pregunta (se puede repartir y
  // cambiar la hora después).
  const confirmarOtras = async () => {
    const plan = choquesAmericano({ ajustes: aj, rondas: [] }, deOtras);
    const cats = [...new Set(plan.map((c) => catDeQue.get(c.que)).filter(Boolean))];
    const pistas = [...new Set(plan.map((c) => c.pista))].sort((x, y) => x - y).map(getCourtName);
    const avisos = [];
    if (cats.length) {
      avisos.push(`A esas horas el americano de ${listaY(cats)} ya juega en ${listaY(pistas)}: dos partidos coincidirían en la misma pista.`);
    }
    if (dobles.length) {
      const nombres = [...new Set(dobles.map((d) => d.nombre))];
      avisos.push(`${listaY(nombres)} ${nombres.length === 1 ? 'juega' : 'juegan'} también en ${listaY([...new Set(dobles.map((d) => d.cat))])} a la misma hora.`);
    }
    if (!avisos.length) return true;
    return confirmDialog(
      `${avisos.join('\n\n')}\n\nCambia la hora o las pistas antes de repartir, o reparte igualmente y cámbialas después.`,
      { title: 'Coincide con otra categoría', okText: 'Repartir igualmente' },
    );
  };

  const validarAjustes = (n) => {
    if (n < MIN_JUGADORES) { toast(`Hacen falta al menos ${MIN_JUGADORES} jugadores (hay ${n}).`, 'error'); return false; }
    if (n > MAX_JUGADORES) { toast(`Como mucho ${MAX_JUGADORES} jugadores por categoría (hay ${n}).`, 'error'); return false; }
    if (!aj.dia) { toast('Elige el día del americano.', 'error'); return false; }
    if (diaFuera) { toast(`El ${etiquetaFecha(aj.dia)} ya no está entre las fechas del torneo: elige otro día.`, 'error'); return false; }
    if (!aj.pistas.length) { toast('Elige al menos una pista.', 'error'); return false; }
    if (pistasFuera.length) { toast(`El torneo ya no tiene la pista ${pistasFuera.join(', ')}: quítala de las pistas del americano.`, 'error'); return false; }
    const fin = finDelAmericano(aj);
    if (fin == null || fin > 24 * 60) { toast(`Las ${aj.rondas} rondas no caben antes de las 24:00: empieza antes, haz las rondas más cortas o pon menos.`, 'error'); return false; }
    return true;
  };

  const conPistas = (rondas) => rondas.map((r) => ({
    partidos: r.partidos.map((p, k) => ({ pista: aj.pistas[k], a: p.a, b: p.b, juegosA: null, juegosB: null })),
    descansan: r.descansan,
  }));

  const generar = async () => {
    if (trabajando) return;
    const n = juegan.length;
    if (!validarAjustes(n)) return;
    if (!(await confirmarOtras())) return;
    setTrabajando(true);
    try {
      if (!(await comprobarAntes('hecho el reparto de las rondas'))) return;
      const semilla = Math.floor(Math.random() * 2147483647);
      const rondas = generarRondasAmericano(juegan.map((s) => s.id), { pistas: aj.pistas.length, rondas: aj.rondas, historial: [], semilla });
      guardarAm((a) => ({
        ...a,
        ajustes: { ...aj },
        jugadores: juegan.map((s) => ({ id: s.id, nombre: s.player1_name || '' })),
        rondas: conPistas(rondas),
        semilla,
      }));
      const d = descansanPorRonda(n, aj.pistas.length);
      const pr = partidosPorRonda(n, aj.pistas.length);
      toast(`🎲 ${aj.rondas === 1 ? '1 ronda repartida' : `${aj.rondas} rondas repartidas`}: ${pr} partido${pr === 1 ? '' : 's'} por ronda${d > 0 ? ` y ${d} descansa${d === 1 ? '' : 'n'}` : ''}.`, 'success');
    } catch (e) {
      console.error(e);
      toast('No se han podido repartir las rondas: ' + (e?.message || e), 'error');
    } finally {
      setTrabajando(false);
    }
  };

  // Rehace las rondas que faltan, con los jugadores de ahora (altas y bajas)
  // y los ajustes de ahora. No cambian las rondas con algún juego escrito
  // (aunque sea de un solo lado), las de antes ni las que ya han empezado.
  const rehacer = async () => {
    if (trabajando) return;
    const n = juegan.length;
    if (!validarAjustes(n)) return;
    const k = rondasFijas(am.rondas, aj);
    const porJuegos = ultimaRondaTocada(am.rondas) + 1;
    const hechas = am.rondas.slice(0, k);
    const faltan = aj.rondas - k;
    if (faltan <= 0) {
      toast(`No queda ninguna ronda por rehacer: ${k === 1 ? 'la que hay ya tiene juegos apuntados o ya ha empezado' : `las ${k} que hay ya tienen juegos apuntados o ya han empezado`}. Para añadir más, sube el número de rondas.`, 'error', 8000);
      return;
    }
    const desde = k + 1;
    const porReloj = k > porJuegos;
    const fijasTxt = k === 0
      ? 'Todavía no hay ningún juego apuntado.'
      : k === 1
        ? `La ronda 1 no cambia: ${porReloj ? 'ya ha empezado o tiene' : 'ya tiene'} juegos apuntados.`
        : `Las rondas 1 a ${k} no cambian: ${porReloj ? 'ya han empezado o tienen' : 'ya tienen'} juegos apuntados.`;
    const ok = await confirmDialog(
      `¿Rehacer ${faltan === 1 ? `la ronda ${desde}` : `las rondas ${desde} a ${aj.rondas}`}?\n\n`
      + `Se reparten otra vez con los ${n} jugadores que juegan ahora, teniendo en cuenta con quién ha jugado ya cada uno. ${fijasTxt}`,
      { title: 'Rehacer rondas', okText: 'Rehacer' },
    );
    if (!ok) return;
    if (!(await confirmarOtras())) return;
    setTrabajando(true);
    try {
      if (!(await comprobarAntes('rehecho ninguna ronda'))) return;
      const semilla = Math.floor(Math.random() * 2147483647);
      const nuevas = generarRondasAmericano(juegan.map((s) => s.id), { pistas: aj.pistas.length, rondas: faltan, historial: hechas, semilla });
      guardarAm((a) => {
        const hechasAhora = a.rondas.slice(0, k);
        const idsHechas = new Set(hechasAhora.flatMap((r) => [...r.partidos.flatMap((p) => [...p.a, ...p.b]), ...r.descansan]));
        const vistos = new Set();
        const jugadores = [
          ...a.jugadores.filter((j) => idsHechas.has(j.id)),
          ...juegan.map((s) => ({ id: s.id, nombre: s.player1_name || '' })),
        ].filter((j) => (vistos.has(j.id) ? false : vistos.add(j.id)));
        return { ...a, ajustes: { ...aj }, jugadores, rondas: [...hechasAhora, ...conPistas(nuevas)], semilla };
      });
      toast(desde === aj.rondas ? `🔁 Ronda ${desde} rehecha.` : `🔁 Rondas ${desde} a ${aj.rondas} rehechas.`, 'success');
    } catch (e) {
      console.error(e);
      toast('No se han podido rehacer las rondas: ' + (e?.message || e), 'error');
    } finally {
      setTrabajando(false);
    }
  };

  const borrarRondas = async () => {
    if (trabajando || bloqueado) return;
    const conResultados = ultimaConResultado >= 0;
    const ok = await confirmDialog(
      conResultados
        ? `¿Borrar las ${am.rondas.length} rondas de ${cat}, CON SUS RESULTADOS?\n\nLa clasificación se queda a cero. No se puede deshacer.`
        : `¿Borrar las ${am.rondas.length} rondas de ${cat}?\n\nAún no tienen resultados. Luego puedes repartirlas otra vez.`,
      { title: 'Borrar rondas', okText: 'Borrar', danger: true },
    );
    if (!ok) return;
    guardarAm((a) => ({ ...a, rondas: [], jugadores: [] }));
    toast('🗑️ Rondas borradas.', 'success');
  };

  const ponerJuegos = (ri, pk, lado, valor) => {
    if (bloqueado) { avisarNoHecho('guardado el resultado'); return; }
    guardarAm((a) => {
      if (!a.rondas[ri]?.partidos[pk]) return null;
      const rondas = a.rondas.map((r, i) => (i !== ri ? r : {
        ...r,
        partidos: r.partidos.map((p, k) => (k !== pk ? p : { ...p, [lado === 'a' ? 'juegosA' : 'juegosB']: valor })),
      }));
      return { ...a, rondas };
    });
  };

  const cambiarJuega = (s) => {
    if (bloqueado) return;
    const sale = !fuera.has(s.id);
    guardarAm((a) => ({ ...a, fuera: sale ? [...new Set([...a.fuera, s.id])] : a.fuera.filter((x) => x !== s.id) }));
    if (hayRondas) {
      toast(sale
        ? `${s.player1_name} ya no juega. Pulsa «🔁 Rehacer las rondas que faltan» para sacarle de las rondas que aún no han empezado.`
        : `${s.player1_name} vuelve a jugar. Pulsa «🔁 Rehacer las rondas que faltan» para meterle en las rondas que aún no han empezado.`, 'info', 8000);
    }
  };

  // Jugador que llega al club sin haberse apuntado: se crea su inscripción
  // (como las del panel, ya confirmada: no manda correos). Solo el nombre.
  const anadirJugador = async (e) => {
    e?.preventDefault?.();
    if (trabajando) return;
    const nombreNuevo = toTitleCase(nuevoNombre.trim().replace(/\s+/g, ' '));
    if (!nombreNuevo) { toast('Escribe el nombre del jugador.', 'error'); return; }
    if (!cat) { toast('Elige la categoría.', 'error'); return; }
    if (!tournamentId) return;
    setTrabajando(true);
    try {
      const fila = {
        tournament_id: tournamentId,
        category: cat,
        player1_name: nombreNuevo,
        unavailable_times: null,
        payment_status: fee > 0 ? 'pending' : 'not_required',
        confirmation_status: 'confirmed',
        confirmed_at: new Date().toISOString(),
      };
      const { data, error } = await supabase.from('tournament_individual_registrations').insert(fila).select().single();
      if (error) {
        if (error.code === '23505') toast(`Ya hay un jugador llamado «${nombreNuevo}» en ${cat}.`, 'error');
        else toast('No se ha podido añadir al jugador: ' + error.message, 'error');
        return;
      }
      setSueltos((prev) => [...prev, data]);
      setNuevoNombre('');
      toast(`➕ ${nombreNuevo} añadido a ${cat}.${hayRondas ? ' Pulsa «🔁 Rehacer las rondas que faltan» para meterle en las rondas.' : ''}`, 'success', hayRondas ? 8000 : undefined);
    } finally {
      setTrabajando(false);
    }
  };

  const descargarPdf = async () => {
    if (exportandoRef.current) return;
    exportandoRef.current = true;
    try {
      let alDiaRes = null;
      try { alDiaRes = await comprobarAlDia(); } catch { alDiaRes = null; }
      if (alDiaRes === false) { avisarNoHecho('descargado el PDF'); return; }
      let cfg = tConfig;
      if (alDiaRes && alDiaRes.data) {
        marcarConflictoFuera();
        cfg = alDiaRes.data.config || {};
      }
      const datos = normalizarAmericano(cfg.americano?.[cat]);
      if (!datos.rondas.length) { toast('Esta categoría aún no tiene rondas.', 'warning'); return; }
      let logo = null;
      try {
        const res = await fetch('/logo.png');
        const blob = await res.blob();
        logo = await new Promise((resolve) => { const fr = new FileReader(); fr.onloadend = () => resolve(fr.result); fr.readAsDataURL(blob); });
      } catch { logo = null; }
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      const nombresPista = cfg.courtNames || {};
      dibujarAmericanoPdf(pdf, datos, {
        titulo: cfg.name || tConfig.name || 'Torneo',
        categoria: cat,
        logo,
        nombrePista: (n) => (nombresPista[n] && String(nombresPista[n]).trim()) || `Pista ${n}`,
      });
      const limpio = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      await descargarBlob(pdf.output('blob'), `Americano_${limpio(cfg.name || tConfig.name || 'Torneo')}_${limpio(cat)}.pdf`);
    } catch (e) {
      console.error('Error generando el PDF del americano:', e);
      toast('Hubo un error al generar el PDF.', 'error');
    } finally {
      exportandoRef.current = false;
    }
  };

  // ── Pintado ──────────────────────────────────────────────────────────
  const publicado = tConfig.bracketPublished === true;
  const hayAlgunaRonda = Object.keys(amTodo).some((c) => normalizarAmericano(amTodo[c]).rondas.length > 0);
  const n = juegan.length;
  const partidosR = partidosPorRonda(n, aj.pistas.length);
  const descansanR = descansanPorRonda(n, aj.pistas.length);
  const cadaCuantas = rondasParaDescansosIguales(n, aj.pistas.length);
  const opcionesIguales = [1, 2, 3].map((k) => k * cadaCuantas).filter((r) => r <= MAX_RONDAS);
  // Hasta la última ronda que hay o que habrá (si se suben las rondas).
  const finMin = finDelAmericano(aj, Math.max(aj.rondas, am.rondas.length));
  const noCabe = finMin == null || finMin > 24 * 60;
  // Tallas de los apuntados de esta categoría (si el regalo es la camiseta).
  const tallas = {};
  if (tConfig.gift === 'shirt') {
    inscritos.forEach((s) => {
      const t = String(s.player1_shirt_size || '').trim() || 'sin talla';
      tallas[t] = (tallas[t] || 0) + 1;
    });
  }
  const ORDEN_TALLAS = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const tallasOrden = Object.keys(tallas).sort((x, y) => {
    const ix = ORDEN_TALLAS.indexOf(x);
    const iy = ORDEN_TALLAS.indexOf(y);
    return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || x.localeCompare(y);
  });
  const rondasVista = rondasConHora({ ...am, ajustes: aj });
  const clasificacion = clasificacionAmericano(am.jugadores.map((j) => ({ id: j.id, nombre: nombre(j.id) })), am.rondas, { compensarDescansos: aj.compensar });
  const hayResultados = ultimaConResultado >= 0;
  const quieto = trabajando || bloqueado;

  const chip = (bg, color, texto) => (
    <span style={{ display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: '999px', background: bg, color, fontSize: '0.7rem', fontWeight: 800, whiteSpace: 'nowrap' }}>{texto}</span>
  );
  // Botón; apagado (más claro) si está deshabilitado.
  const btn = (bg, color, borde, apagado = quieto) => ({ minHeight: '44px', padding: '0.45rem 0.8rem', borderRadius: '0.6rem', border: borde ? `1.5px solid ${borde}` : 'none', background: bg, color, fontWeight: 800, fontSize: '0.8rem', cursor: apagado ? 'not-allowed' : 'pointer', opacity: apagado ? 0.55 : 1 });
  const sinPublicar = !publicado && (dbStatus === 'draft' || !hayAlgunaRonda);
  const tarjeta = { background: 'white', border: '1px solid #E2E8F0', borderRadius: '1rem', padding: '1rem', boxShadow: '0 4px 14px rgba(15,23,42,0.05)', minWidth: 0 };
  const titulo = { margin: '0 0 0.6rem', fontSize: '1.02rem', fontWeight: 900, color: '#0F172A' };
  const campo = { width: '100%', minHeight: '44px', padding: '0.5rem 0.65rem', borderRadius: '0.6rem', border: '1.5px solid #CBD5E1', background: 'white', color: '#0F172A', fontSize: '0.9rem', boxSizing: 'border-box' };
  const etiqueta = { display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.75rem', fontWeight: 800, color: '#475569', minWidth: 0 };
  const parejaTxt = (ids) => ids.map(nombre).join(' y ');

  return (
    <div data-americano-panel style={{ maxWidth: '900px', margin: '0 auto', padding: '1rem 0', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {bannerConflicto}
      <button onClick={onVolver} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', color: '#2563EB', fontWeight: 700, cursor: 'pointer', fontSize: '0.9rem', padding: '0.5rem 0', minHeight: '44px' }}>
        ← Volver al torneo
      </button>

      {/* Cabecera: nombre, categoría, publicar */}
      <div style={tarjeta}>
        <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 900, color: '#0F172A', letterSpacing: '-0.02em', overflowWrap: 'anywhere' }}>🎾 Americano · {tConfig.name}</h2>
        <p style={{ margin: '0.3rem 0 0', fontSize: '0.82rem', color: '#64748B', lineHeight: 1.5 }}>
          En cada ronda cambian el compañero y los rivales. Cada juego que gana la pareja suma para los dos, y gana quien más juegos sume.
          {fee > 0 && ` · 💳 ${fee}€ por jugador (en el club).`}
        </p>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end', flexWrap: 'wrap', marginTop: '0.75rem' }}>
          {cats.length > 1 && (
            <label style={{ ...etiqueta, flex: '1 1 14rem' }}>
              Categoría
              <select data-americano-cat value={cat} onChange={(e) => setCatElegida(e.target.value)} style={campo}>
                {cats.map((c) => {
                  const k = sueltos.filter((s) => s.category === c).length;
                  return <option key={c} value={c}>{c} ({k} apuntado{k === 1 ? '' : 's'})</option>;
                })}
              </select>
            </label>
          )}
          <button onClick={() => { cargarSueltos(); setRecargar((x) => x + 1); }} disabled={loadingSueltos} style={{ ...btn('white', '#475569', '#CBD5E1'), cursor: 'pointer', opacity: 1 }}>
            {loadingSueltos ? '⏳ Cargando…' : '🔄 Actualizar'}
          </button>
        </div>
        <div style={{ marginTop: '0.75rem', padding: '0.7rem 0.8rem', borderRadius: '0.75rem', background: publicado ? '#F0FDF4' : '#F8FAFC', border: `1px solid ${publicado ? '#BBF7D0' : '#E2E8F0'}`, display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 14rem', fontSize: '0.8rem', color: publicado ? '#166534' : '#475569', fontWeight: 700, lineHeight: 1.45 }}>
            {publicado
              ? '🌐 Publicado: los jugadores ven las rondas y la clasificación en la web del torneo. Las inscripciones están cerradas.'
              : dbStatus === 'draft'
                ? 'Para publicarlo en la web, primero publica el enlace del torneo («Publicar Link»).'
                : 'Aún no se ve en la web. Al publicarlo se cierran las inscripciones.'}
          </span>
          {publicado && tournamentId && (
            <a href={`${origenPublico()}/torneos/${tournamentId}/cuadro`} target="_blank" rel="noreferrer" style={{ ...btn('white', '#2563EB', '#BFDBFE'), display: 'inline-flex', alignItems: 'center', textDecoration: 'none', cursor: 'pointer', opacity: 1 }}>
              Ver en la web ↗
            </a>
          )}
          <button
            data-americano-publicar
            onClick={() => publicar(!publicado)}
            disabled={quieto || sinPublicar}
            title={!publicado && !hayAlgunaRonda ? 'Primero reparte las rondas' : undefined}
            style={publicado ? btn('white', '#B91C1C', '#FCA5A5') : btn('#16A34A', 'white', null, quieto || sinPublicar)}
          >
            {publicado ? '🙈 Quitar de la web' : '📢 Publicar en la web'}
          </button>
        </div>
      </div>

      {/* Jugadores */}
      <div style={tarjeta}>
        <h3 style={titulo}>👥 Jugadores de {cat || '—'} · {n} juegan{inscritos.length > n ? ` (${inscritos.length - n} no)` : ''}</h3>
        {n < MIN_JUGADORES && (
          <p style={{ margin: '0 0 0.6rem', fontSize: '0.8rem', color: '#B45309', fontWeight: 700 }}>Hacen falta al menos {MIN_JUGADORES} jugadores para repartir las rondas.</p>
        )}
        {nuevos.length > 0 && (
          <p style={{ margin: '0 0 0.6rem', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.78rem', color: '#92400E', fontWeight: 700, lineHeight: 1.45 }}>
            ⚠️ {nuevos.map((s) => s.player1_name).join(', ')} {nuevos.length === 1 ? 'no está' : 'no están'} en las rondas. Pulsa «🔁 Rehacer las rondas que faltan».
          </p>
        )}
        {yaNoJuegan.length > 0 && (
          <p style={{ margin: '0 0 0.6rem', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FEF2F2', border: '1px solid #FECACA', fontSize: '0.78rem', color: '#991B1B', fontWeight: 700, lineHeight: 1.45 }}>
            ⚠️ {yaNoJuegan.map(nombre).join(', ')} {yaNoJuegan.length === 1 ? 'sale' : 'salen'} en rondas sin jugar y ya no {yaNoJuegan.length === 1 ? 'juega' : 'juegan'}. Pulsa «🔁 Rehacer las rondas que faltan».
          </p>
        )}
        {parejasCat.length > 0 && (
          <p data-americano-parejas style={{ margin: '0 0 0.6rem', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.78rem', color: '#92400E', fontWeight: 700, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
            ⚠️ {parejasCat.length === 1 ? 'Hay 1 inscripción de pareja' : `Hay ${parejasCat.length} inscripciones de pareja`} en {cat} ({parejasCat.map((r) => [r.player1_name, r.player2_name].filter(Boolean).join(' y ')).join('; ')}): en el americano no {parejasCat.length === 1 ? 'entra' : 'entran'}. Añade a sus jugadores con «➕ Añadir» y después borra esa inscripción en «📋 Inscripciones».
          </p>
        )}
        {tallasOrden.length > 0 && (
          <p data-americano-tallas style={{ margin: '0 0 0.6rem', fontSize: '0.78rem', color: '#334155', fontWeight: 700 }}>
            🎽 Tallas: {tallasOrden.map((t) => `${tallas[t]} ${t}`).join(' · ')}
          </p>
        )}
        {inscritos.length === 0 ? (
          <p style={{ margin: '0 0 0.6rem', fontSize: '0.85rem', color: '#64748B' }}>Todavía no se ha apuntado nadie en {cat || 'esta categoría'}.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: '0 0 0.75rem', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {inscritos.map((s) => {
              const noJuega = fuera.has(s.id);
              return (
                <li key={s.id} data-americano-jugador style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', padding: '0.5rem 0.6rem', borderRadius: '0.65rem', border: '1px solid #E2E8F0', background: noJuega ? '#F8FAFC' : 'white' }}>
                  <span style={{ flex: '1 1 9rem', minWidth: 0 }}>
                    <span style={{ display: 'block', fontWeight: 800, color: noJuega ? '#94A3B8' : '#0F172A', textDecoration: noJuega ? 'line-through' : 'none', overflowWrap: 'anywhere' }}>{s.player1_name}</span>
                    {(s.player1_phone || s.player1_email || s.player1_shirt_size) && (
                      <span data-americano-contacto style={{ display: 'flex', flexWrap: 'wrap', gap: '0 0.75rem', marginTop: '0.1rem', fontSize: '0.74rem', fontWeight: 600, color: '#64748B' }}>
                        {s.player1_phone && (
                          <a href={`tel:${String(s.player1_phone).replace(/[^\d+]/g, '')}`} style={{ display: 'inline-block', padding: '0.2rem 0', color: '#2563EB', textDecoration: 'none', whiteSpace: 'nowrap' }}>📞 {s.player1_phone}</a>
                        )}
                        {s.player1_email && <span style={{ padding: '0.2rem 0', overflowWrap: 'anywhere' }}>✉️ {s.player1_email}</span>}
                        {s.player1_shirt_size && <span style={{ padding: '0.2rem 0', whiteSpace: 'nowrap' }}>🎽 {s.player1_shirt_size}</span>}
                      </span>
                    )}
                  </span>
                  {!s.player1_email && !s.player1_phone && chip('#EEF2FF', '#4338CA', 'Añadido en el club')}
                  {noJuega && chip('#F1F5F9', '#475569', 'No juega')}
                  {fee > 0 && (s.payment_status === 'paid'
                    ? chip('#DCFCE7', '#15803D', `✓ Pagado${s.amount_paid != null ? ` · ${Number(s.amount_paid).toFixed(2)}€` : ''}`)
                    : chip('#FEF3C7', '#92400E', '⏳ Pago pendiente'))}
                  <span style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {fee > 0 && (
                      <button onClick={() => cambiarPagoSuelto(s)} disabled={quieto} style={s.payment_status === 'paid' ? btn('#FEF2F2', '#DC2626') : btn('white', '#15803D', '#BBF7D0')}>
                        {s.payment_status === 'paid' ? 'Desmarcar pago' : '💶 Pagado'}
                      </button>
                    )}
                    <button data-americano-nojuega onClick={() => cambiarJuega(s)} disabled={quieto} style={btn('white', noJuega ? '#15803D' : '#475569', noJuega ? '#BBF7D0' : '#CBD5E1')}>
                      {noJuega ? '↩️ Juega' : '🚫 No juega'}
                    </button>
                    <button onClick={() => borrarSuelto(s)} disabled={quieto} title="Borrar su inscripción" aria-label={`Borrar a ${s.player1_name}`} style={btn('white', '#B91C1C', '#FCA5A5')}>🗑️</button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={anadirJugador} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input
            data-americano-nuevo
            type="text"
            value={nuevoNombre}
            onChange={(e) => setNuevoNombre(e.target.value)}
            placeholder="Nombre y apellido del que llega al club"
            maxLength={80}
            disabled={quieto || !cat}
            style={{ ...campo, flex: '1 1 12rem', width: 'auto' }}
          />
          <button type="submit" disabled={quieto || !cat} style={btn('#0F172A', 'white')}>➕ Añadir</button>
        </form>
        <p style={{ margin: '0.45rem 0 0', fontSize: '0.72rem', color: '#64748B', lineHeight: 1.45 }}>
          «No juega» le deja fuera de las rondas sin borrar su inscripción. 🗑️ borra la inscripción.
        </p>
      </div>

      {/* Ajustes y rondas */}
      <div style={tarjeta}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
          <h3 style={{ ...titulo, margin: 0 }}>🎲 Rondas</h3>
          {hayRondas && (
            <button data-americano-pdf onClick={descargarPdf} style={{ ...btn('#DC2626', 'white'), cursor: 'pointer', opacity: 1 }}>📄 PDF</button>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(9.5rem, 1fr))', gap: '0.6rem' }}>
          <label style={etiqueta}>
            Día
            <select value={aj.dia} onChange={(e) => cambiarAjuste('dia', e.target.value)} disabled={quieto} style={campo}>
              {!dias.includes(aj.dia) && <option value={aj.dia}>{aj.dia ? etiquetaFecha(aj.dia) : '— Elige —'}</option>}
              {dias.map((d) => <option key={d} value={d}>{etiquetaFecha(d)}</option>)}
            </select>
          </label>
          <label style={etiqueta}>
            Empieza a las
            <input type="time" step={300} value={aj.inicio} onChange={(e) => { if (minutosDe(e.target.value) != null) cambiarAjuste('inicio', e.target.value); }} disabled={quieto} style={campo} />
          </label>
          <label style={etiqueta}>
            Minutos por ronda
            <select value={aj.minutos} onChange={(e) => cambiarAjuste('minutos', parseInt(e.target.value, 10))} disabled={quieto} style={campo}>
              {[...new Set([...MINUTOS_RONDA, aj.minutos])].sort((x, y) => x - y).map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <label style={etiqueta}>
            Rondas
            <input
              type="number" min={1} max={MAX_RONDAS} step={1} inputMode="numeric"
              value={aj.rondas}
              onChange={(e) => { const v = parseInt(e.target.value, 10); if (Number.isInteger(v) && v >= 1 && v <= MAX_RONDAS) cambiarAjuste('rondas', v); }}
              disabled={quieto}
              style={campo}
            />
          </label>
        </div>
        {diaFuera && (
          <p data-americano-dia-fuera style={{ margin: '0.6rem 0 0', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FEF2F2', border: '1px solid #FECACA', fontSize: '0.78rem', color: '#991B1B', fontWeight: 700, lineHeight: 1.45 }}>
            ⚠️ El {etiquetaFecha(aj.dia)} ya no está entre las fechas del torneo: sus pistas no se bloquean y la web sigue diciendo ese día. Elige otro día.
          </p>
        )}
        <div style={{ marginTop: '0.6rem' }}>
          <p style={{ margin: '0 0 0.3rem', fontSize: '0.75rem', fontWeight: 800, color: '#475569' }}>Pistas</p>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {Array.from({ length: numPistas }, (_, i) => i + 1).map((p) => {
              const marcada = aj.pistas.includes(p);
              return (
                <label key={p} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minHeight: '44px', padding: '0 0.75rem', borderRadius: '0.6rem', border: `1.5px solid ${marcada ? '#2563EB' : '#CBD5E1'}`, background: marcada ? '#EFF6FF' : 'white', fontSize: '0.82rem', fontWeight: 800, color: marcada ? '#1D4ED8' : '#475569', cursor: quieto ? 'not-allowed' : 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={marcada}
                    disabled={quieto}
                    onChange={() => cambiarAjuste('pistas', marcada ? aj.pistas.filter((x) => x !== p) : [...aj.pistas, p].sort((x, y) => x - y))}
                  />
                  {getCourtName(p)}
                </label>
              );
            })}
            {pistasFuera.map((p) => (
              <button key={p} onClick={() => cambiarAjuste('pistas', aj.pistas.filter((x) => x !== p))} disabled={quieto} style={btn('#FEF2F2', '#B91C1C', '#FCA5A5')}>
                Quitar la pista {p} (ya no está en el torneo)
              </button>
            ))}
          </div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.6rem', fontSize: '0.8rem', fontWeight: 700, color: '#334155', minHeight: '44px', cursor: quieto ? 'not-allowed' : 'pointer' }}>
          <input type="checkbox" checked={aj.compensar} disabled={quieto} onChange={(e) => cambiarAjuste('compensar', e.target.checked)} />
          Quien descansa una ronda suma la media de juegos de esa ronda
        </label>
        <p data-americano-resumen style={{ margin: '0.5rem 0 0', fontSize: '0.78rem', color: '#475569', lineHeight: 1.5 }}>
          {n >= MIN_JUGADORES ? (
            <>
              Con {n} jugadores y {aj.pistas.length} pista{aj.pistas.length === 1 ? '' : 's'}: {partidosR} partido{partidosR === 1 ? '' : 's'} por ronda
              {descansanR > 0 ? `, descansa${descansanR === 1 ? '' : 'n'} ${descansanR} en cada ronda` : ' y no descansa nadie'}.
              {aj.pistas.length > partidosR && ` Sobra${aj.pistas.length - partidosR === 1 ? '' : 'n'} ${aj.pistas.length - partidosR} pista${aj.pistas.length - partidosR === 1 ? '' : 's'}.`}
              {descansanR > 0 && cadaCuantas > 1 && (aj.rondas % cadaCuantas === 0
                ? ' Todos descansan lo mismo.'
                : opcionesIguales.length > 0
                  ? ` Para que todos descansen lo mismo, pon ${listaY(opcionesIguales.map(String)).replace(/ y (\d+)$/, ' o $1')} rondas (con ${aj.rondas}, unos descansan una vez más que otros).`
                  : ` Con ${aj.rondas} rondas, unos descansan una vez más que otros (para que todos descansen lo mismo harían falta ${cadaCuantas}).`)}
              {' '}
            </>
          ) : null}
          {noCabe
            ? <strong style={{ color: '#B91C1C' }}>No cabe: acabaría después de las 24:00.</strong>
            : <>De {aj.inicio} a {textoHora(finMin)}{aj.dia ? `, el ${etiquetaFecha(aj.dia)}` : ''}.</>}
        </p>
        {hayRondas && (
          <p style={{ margin: '0.4rem 0 0', fontSize: '0.72rem', color: '#64748B', lineHeight: 1.45 }}>
            El día y las horas se pueden cambiar en cualquier momento (las rondas se mueven solas). Las pistas y el nº de rondas cuentan al rehacer las rondas que faltan.
          </p>
        )}
        {choques.length > 0 && (
          <div data-americano-choques style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', borderRadius: '0.65rem', background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.78rem', lineHeight: 1.5 }}>
            <strong>⚠️ Pistas ocupadas:</strong>
            <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
              {choques.slice(0, 8).map((c, i) => (
                <li key={i}>
                  {c.ronda ? `Ronda ${c.ronda} (${c.hora}), ` : ''}{getCourtName(c.pista)}: hay {c.que} de {textoHora(c.ini)} a {textoHora(c.fin)}.
                </li>
              ))}
              {choques.length > 8 && <li>… y {choques.length - 8} más.</li>}
            </ul>
            {hayChoqueOtras && <span style={{ display: 'block' }}>Dos categorías no pueden jugar a la vez en la misma pista: cambia la hora o las pistas de una de ellas.</span>}
            {hayChoqueFuera && <span style={{ display: 'block' }}>Lo que ya ocupaba la pista (reservas, entrenos…) no se bloquea para el americano: cambia la pista o la hora, o habla con quien la tiene.</span>}
          </div>
        )}
        {dobles.length > 0 && (
          <div data-americano-dobles style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', borderRadius: '0.65rem', background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.78rem', lineHeight: 1.5 }}>
            <strong>⚠️ Jugadores en dos categorías a la vez:</strong>
            <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
              {dobles.slice(0, 8).map((d, i) => (
                <li key={i} style={{ overflowWrap: 'anywhere' }}>{d.nombre} juega también el americano de {d.cat} ({textoHora(d.desde)} a {textoHora(d.hasta)}).</li>
              ))}
              {dobles.length > 8 && <li>… y {dobles.length - 8} más.</li>}
            </ul>
            <span>No puede estar en dos pistas a la vez: pon las categorías a horas distintas o deja a esa persona en una sola. (Se toma por la misma persona si coincide el nombre, el teléfono o el correo: si son dos que comparten móvil, no pasa nada.)</span>
          </div>
        )}
        {dbStatus === 'draft' && (
          <p data-americano-borrador style={{ margin: '0.6rem 0 0', padding: '0.55rem 0.7rem', borderRadius: '0.6rem', background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.78rem', color: '#92400E', fontWeight: 700, lineHeight: 1.45 }}>
            ⚠️ El torneo está en borrador: las pistas del americano no se bloquean (se pueden reservar) hasta que pulses «Publicar Link».
          </p>
        )}
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.8rem' }}>
          {!hayRondas ? (
            <button data-americano-generar onClick={generar} disabled={quieto || n < MIN_JUGADORES} style={{ ...btn('#16A34A', 'white', null, quieto || n < MIN_JUGADORES), flex: '1 1 100%', fontSize: '0.95rem' }}>
              {trabajando ? '⏳ Repartiendo…' : `🎲 Repartir ${aj.rondas} rondas`}
            </button>
          ) : (
            <>
              <button data-americano-rehacer onClick={rehacer} disabled={quieto} style={{ ...btn('#2563EB', 'white'), flex: '1 1 12rem' }}>
                🔁 Rehacer las rondas que faltan
              </button>
              <button data-americano-borrar onClick={borrarRondas} disabled={quieto} style={{ ...btn('white', '#B91C1C', '#FCA5A5'), flex: '0 1 auto' }}>
                🗑️ Borrar rondas
              </button>
            </>
          )}
        </div>

        {hayRondas && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '1rem' }}>
            {rondasVista.map((r, ri) => {
              const completa = r.partidos.length > 0 && r.partidos.every(partidoJugado);
              return (
                <div key={ri} data-americano-ronda={r.n} style={{ border: '1px solid #E2E8F0', borderRadius: '0.85rem', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', background: completa ? '#F0FDF4' : '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                    <strong style={{ fontSize: '0.9rem', color: '#0F172A' }}>Ronda {r.n} · {r.hora}</strong>
                    {completa && chip('#DCFCE7', '#15803D', '✓ Jugada')}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {r.partidos.map((p, pk) => {
                      const jugado = partidoJugado(p);
                      const ganaA = jugado && p.juegosA > p.juegosB;
                      const ganaB = jugado && p.juegosB > p.juegosA;
                      const clave = `${cat}-${am.semilla}-${ri}-${pk}`;
                      return (
                        <div key={pk} data-americano-partido style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', padding: '0.6rem 0.75rem', borderTop: pk ? '1px solid #F1F5F9' : 'none' }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#2563EB', textTransform: 'uppercase', letterSpacing: '0.03em' }}>{p.pista != null ? getCourtName(p.pista) : 'Sin pista'}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <span style={{ flex: 1, minWidth: 0, fontSize: '0.88rem', fontWeight: ganaA ? 900 : 600, color: '#0F172A', overflowWrap: 'anywhere' }}>{parejaTxt(p.a)}</span>
                            <CampoJuegos key={`${clave}-a`} valor={p.juegosA} deshabilitado={quieto} etiqueta={`Juegos de ${parejaTxt(p.a)}`} onGuardar={(v) => ponerJuegos(ri, pk, 'a', v)} />
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <span style={{ flex: 1, minWidth: 0, fontSize: '0.88rem', fontWeight: ganaB ? 900 : 600, color: '#0F172A', overflowWrap: 'anywhere' }}>{parejaTxt(p.b)}</span>
                            <CampoJuegos key={`${clave}-b`} valor={p.juegosB} deshabilitado={quieto} etiqueta={`Juegos de ${parejaTxt(p.b)}`} onGuardar={(v) => ponerJuegos(ri, pk, 'b', v)} />
                          </div>
                        </div>
                      );
                    })}
                    {r.descansan.length > 0 && (
                      <p data-americano-descansa style={{ margin: 0, padding: '0.5rem 0.75rem', borderTop: '1px solid #F1F5F9', background: '#FFFBEB', fontSize: '0.8rem', color: '#92400E', fontWeight: 700, overflowWrap: 'anywhere' }}>
                        ☕ {r.descansan.length === 1 ? 'Descansa' : 'Descansan'}: {r.descansan.map(nombre).join(', ')}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Clasificación */}
      {hayRondas && (
        <div style={tarjeta}>
          <h3 style={titulo}>🏆 Clasificación de {cat}</h3>
          {!hayResultados && <p style={{ margin: '0 0 0.5rem', fontSize: '0.8rem', color: '#64748B' }}>Aún no hay resultados.</p>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {clasificacion.map((f) => (
              <div key={f.id} data-americano-ranking style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.45rem 0.6rem', borderRadius: '0.6rem', background: f.posicion <= 3 && hayResultados ? '#FFFBEB' : '#F8FAFC' }}>
                <span style={{ width: '2.2rem', flexShrink: 0, fontWeight: 900, color: '#0F172A', fontSize: '0.9rem' }}>{f.posicion}º</span>
                <span style={{ flex: 1, minWidth: 0, fontWeight: 700, color: '#0F172A', fontSize: '0.88rem', overflowWrap: 'anywhere' }}>
                  {f.nombre || 'Jugador'}
                  <span style={{ display: 'block', fontSize: '0.7rem', color: '#64748B', fontWeight: 600 }}>
                    {f.jugados} PJ · {f.diferencia > 0 ? '+' : f.diferencia < 0 ? '−' : ''}{Math.abs(f.diferencia)} dif.
                    {f.compensacion > 0 && ` · +${numeroCorto(f.compensacion)} por descansos`}
                  </span>
                </span>
                <span style={{ flexShrink: 0, fontWeight: 900, fontSize: '1.05rem', color: '#1B3A6E' }}>{numeroCorto(f.puntos)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
