// Supabase de MENTIRA para el simulador de torneos (sim-torneo/). Guarda las
// tablas en memoria y responde a las mismas llamadas que hace el panel
// (from().select().eq()…, insert, update, delete). Así el panel de torneos
// corre en local con datos de prueba, sin tocar la base de datos del club.
//
// Datos iniciales: window.__SIM_DATOS = { tournaments: [...], tournament_registrations: [...],
// courts: [...], bookings: [...], blocked_slots: [...] }. Las escrituras se
// aplican en memoria y quedan en window.__sim.log para leerlas desde fuera.

import { maxHorasNoPuede, contarHorasNoPuede, disponibilidadValida } from '../src/utils/limiteHoras';

const clon = (v) => JSON.parse(JSON.stringify(v));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// Los datos se leen la primera vez que se usan (window.__SIM_DATOS lo pone
// datos.js, un script clásico que carga antes que los módulos).
let db = null;
const log = [];
// Revisión del config (columna config_rev y regla trg_tournaments_guarda_config,
// migraciones 20261114100000/100100). Con ?sinrev en la URL se simula una
// base de datos que aún no tiene la columna.
const SIN_REV = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('sinrev');
const asegurar = () => {
  if (!db) {
    db = clon(window.__SIM_DATOS || {});
    (db.tournaments || []).forEach((t) => {
      if (SIN_REV) delete t.config_rev;
      else if (!Number.isInteger(t.config_rev)) t.config_rev = 0;
    });
  }
  return db;
};
const tabla = (nombre) => { const d = asegurar(); return (d[nombre] = d[nombre] || []); };
// JSON con las claves ordenadas: dos config iguales dan el mismo texto (como jsonb).
const estable = (v) => (Array.isArray(v)
  ? `[${v.map(estable).join(',')}]`
  : v && typeof v === 'object'
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${estable(v[k])}`).join(',')}}`
    : JSON.stringify(v));
// Fallos a propósito para probar el panel: el próximo guardado del torneo se
// aplica pero su respuesta "se pierde" (devuelve error, como un corte de red).
const fallos = { perderRespuesta: 0 };
// La regla de la base de datos para las peticiones del panel (rol authenticated).
const reglaTorneo = (fila, carga) => {
  if (SIN_REV) {
    return 'config_rev' in carga
      ? { code: 'PGRST204', message: "Could not find the 'config_rev' column of 'tournaments' in the schema cache" }
      : null;
  }
  const cambiaConfig = 'config' in carga && estable(carga.config) !== estable(fila.config);
  const cambiaRev = 'config_rev' in carga && carga.config_rev !== fila.config_rev;
  if ((cambiaConfig || cambiaRev) && carga.config_rev !== fila.config_rev + 1) {
    return { code: 'P0001', message: 'PANEL_DESACTUALIZADO', details: 'El torneo ha cambiado desde que se abrió esta pantalla, o el panel es de una versión antigua.', hint: 'Recarga la página (o pulsa «Cargar lo último») y repite el cambio.' };
  }
  return null;
};

// Regla de la base de datos para las inscripciones que hacen los JUGADORES
// (página pública, ?vista=inscripcion): máximo de horas «no puede»
// (migración 20261207100000, trg_inscripciones_maximo_horas). Las del panel
// son del admin y están exentas. window.__sim.reglas.maxHorasBD = N hace que
// la base use N en vez del máximo del torneo (para probar el aviso PM422).
const ES_JUGADOR = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('vista') === 'inscripcion';
const reglas = { maxHorasBD: null };
const SUELTOS = 'tournament_individual_registrations';
const rls = (nombre) => ({ code: '42501', message: `new row violates row-level security policy for table "${nombre}"` });
const reglaInscripcion = (fila, nombreTabla) => {
  if (!ES_JUGADOR) return null;
  const t = tabla('tournaments').find((x) => x.id === fila.tournament_id);
  const suelto = nombreTabla === SUELTOS;
  // Como en la base de datos: el trigger BEFORE (máximo de horas y forma de la
  // disponibilidad) va antes que la política, pero se calla si el torneo ya no
  // admite inscripciones o si un suelto va a un torneo que no es individual:
  // ahí habla la política (42501).
  if (!t || t.status !== 'open' || t.config?.registrationClosed || t.config?.bracketPublished) return rls(nombreTabla);
  if (suelto && t.config?.registrationMode !== 'individual') return rls(nombreTabla);
  // La fecha de inscripción del suelto la pone la base de datos.
  if (suelto) fila.created_at = new Date().toISOString();
  const max = reglas.maxHorasBD ?? maxHorasNoPuede(t?.config);
  if ((suelto || max != null) && !disponibilidadValida(fila.unavailable_times)) {
    return {
      code: '22023',
      message: 'La disponibilidad enviada no es válida. Vuelve a cargar la página e inténtalo de nuevo.',
      details: null,
      hint: 'DISPONIBILIDAD_NO_VALIDA',
    };
  }
  const horas = contarHorasNoPuede(fila.unavailable_times);
  if (max != null && horas > max) {
    return {
      code: 'PM422',
      message: suelto
        ? `Has marcado ${horas} horas en las que no puedes jugar y en este torneo el máximo es ${max}. Con más horas no te puedes inscribir.`
        : `Habéis marcado ${horas} horas en las que no podéis jugar y en este torneo el máximo es ${max}. Con más horas no os podéis inscribir.`,
      details: `Horas «no puede» marcadas: ${horas}. Máximo del torneo: ${max}.`,
      hint: 'DEMASIADAS_HORAS',
    };
  }
  if (suelto && (fila.payment_method === 'card' || fila.pareja_id
    || fila.confirmation_status !== 'pending' || fila.amount_paid != null)) return rls(nombreTabla);
  return null;
};

// Nombre normalizado como norm_nombre_inscripcion (20260824110000).
const normNombre = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  .replace(/[áàäâãå]/g, 'a').replace(/[éèëê]/g, 'e').replace(/[íìïî]/g, 'i').replace(/[óòöôõ]/g, 'o')
  .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n').replace(/ç/g, 'c').replace(/[ýÿ]/g, 'y');
// Índices únicos: la misma pareja (orden indistinto) o el mismo suelto, en la
// misma categoría del mismo torneo (los sueltos anonimizados no cuentan).
const claveUnica = (nombreTabla, r) => {
  if (nombreTabla === 'tournament_registrations') {
    const [a, b] = [normNombre(r.player1_name), normNombre(r.player2_name)].sort();
    return `${r.tournament_id}|${r.category}|${a}|${b}`;
  }
  if (nombreTabla === SUELTOS && r.player1_name !== 'Jugador eliminado') return `${r.tournament_id}|${r.category}|${normNombre(r.player1_name)}`;
  return null;
};
const duplicada = (nombreTabla, filas, n) => {
  const k = claveUnica(nombreTabla, n);
  if (!k) return null;
  if (!filas.some((r) => r.id !== n.id && claveUnica(nombreTabla, r) === k)) return null;
  return { code: '23505', message: `duplicate key value violates unique constraint "${nombreTabla === SUELTOS ? 'uq_tir_jugador_categoria' : 'uq_tournament_registrations_pareja_categoria'}"` };
};
// Valores por defecto de la tabla de sueltos.
const PORDEFECTO = {
  [SUELTOS]: { player1_email: null, player1_phone: null, player1_shirt_size: null, player2_name: null, player2_email: null, player2_phone: null, player2_shirt_size: null, unavailable_times: null, payment_status: 'not_required', payment_method: null, amount_paid: null, paid_at: null, confirmation_status: 'pending', confirmed_at: null, pareja_id: null },
};

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

class Consulta {
  constructor(nombre) {
    this.nombre = nombre;
    this.op = 'select';
    this.filtros = [];
    this.ordenes = [];
    this.limite = null;
    this.unico = null;
    this.carga = null;
    this.devolver = false;
  }
  select(_cols, opts) {
    if (this.op !== 'select') this.devolver = true;
    else if (opts?.count) { this.contar = true; this.cabecera = !!opts.head; }
    return this;
  }
  insert(filas) { this.op = 'insert'; this.carga = Array.isArray(filas) ? filas : [filas]; return this; }
  upsert(filas, opciones) { this.op = 'upsert'; this.carga = Array.isArray(filas) ? filas : [filas]; this.opciones = opciones || {}; return this; }
  update(obj) { this.op = 'update'; this.carga = obj; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c, v) { this.filtros.push((r) => r[c] === v); return this; }
  neq(c, v) { this.filtros.push((r) => r[c] !== v); return this; }
  gt(c, v) { this.filtros.push((r) => r[c] > v); return this; }
  gte(c, v) { this.filtros.push((r) => r[c] >= v); return this; }
  lt(c, v) { this.filtros.push((r) => r[c] < v); return this; }
  lte(c, v) { this.filtros.push((r) => r[c] <= v); return this; }
  in(c, lista) { this.filtros.push((r) => (lista || []).includes(r[c])); return this; }
  is(c, v) { this.filtros.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  match(obj) { Object.entries(obj || {}).forEach(([c, v]) => this.eq(c, v)); return this; }
  // Filtro "o" de PostgREST, p. ej. 'date.lt.2026-11-13,date.gt.2026-11-15'
  // (solo comparaciones simples, que es lo que usa el panel).
  or(expr) {
    const ops = { eq: (a, b) => a === b, neq: (a, b) => a !== b, lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b };
    const partes = String(expr || '').split(',').map((p) => {
      const [c, op, ...resto] = p.split('.');
      return { c, f: ops[op], v: resto.join('.') };
    }).filter((p) => p.f);
    this.filtros.push((r) => partes.some(({ c, f, v }) => f(String(r[c] ?? ''), v)));
    return this;
  }
  order(c, { ascending = true } = {}) { this.ordenes.push([c, ascending ? 1 : -1]); return this; }
  limit(n) { this.limite = n; return this; }
  range(a, b) { this.limite = b - a + 1; return this; }
  single() { this.unico = 'single'; return this; }
  maybeSingle() { this.unico = 'maybe'; return this; }
  abortSignal() { return this; }

  _filas() { return tabla(this.nombre).filter((r) => this.filtros.every((f) => f(r))); }

  _resultado(filas) {
    let data = clon(filas);
    if (this.unico) {
      if (data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      if (data.length === 0) {
        return this.unico === 'maybe' ? { data: null, error: null } : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      }
      data = data[0];
    }
    return { data, error: null, count: null, status: 200 };
  }

  ejecutar() {
    const t = tabla(this.nombre);
    if (this.op === 'select') {
      let filas = this._filas();
      // select('id', { count: 'exact', head: true }): solo el número.
      if (this.contar) return { data: this.cabecera ? null : clon(filas), error: null, count: filas.length, status: 200 };
      for (const [c, dir] of [...this.ordenes].reverse()) filas = [...filas].sort((a, b) => dir * cmp(a[c], b[c]));
      if (this.limite != null) filas = filas.slice(0, this.limite);
      return this._resultado(filas);
    }
    if (this.op === 'insert' || this.op === 'upsert') {
      let nuevas = this.carga.map((f) => ({ id: uuid(), created_at: new Date().toISOString(), ...(PORDEFECTO[this.nombre] || {}), ...clon(f) }));
      // blocked_slots tiene UNIQUE (court_id, date, time_slot). Con upsert(…,
      // { ignoreDuplicates: true }) la base de datos hace ON CONFLICT DO
      // NOTHING: se salta, sin error, las filas que ya están (o que ya van
      // antes en el mismo lote) con esa clave.
      if (this.op === 'upsert' && this.nombre === 'blocked_slots' && this.opciones?.ignoreDuplicates) {
        const clave = (r) => `${r.court_id}|${r.date}|${r.time_slot}`;
        const hay = new Set(t.map(clave));
        const saltadas = [];
        nuevas = nuevas.filter((n) => {
          if (hay.has(clave(n))) { saltadas.push(clave(n)); return false; }
          hay.add(clave(n));
          return true;
        });
        if (saltadas.length) log.push({ op: 'upsert-ya-estaban', tabla: this.nombre, n: saltadas.length, claves: saltadas });
      }
      if (this.nombre === 'tournament_registrations' || this.nombre === SUELTOS) {
        for (const n of nuevas) {
          const error = reglaInscripcion(n, this.nombre) || duplicada(this.nombre, t, n);
          if (error) {
            log.push({ op: 'insert-rechazado', tabla: this.nombre, error: error.code });
            return { data: null, error };
          }
        }
      }
      nuevas.forEach((n) => {
        const i = this.op === 'upsert' ? t.findIndex((r) => r.id === n.id) : -1;
        if (i >= 0) t[i] = { ...t[i], ...n }; else t.push(n);
      });
      log.push({ op: this.op, tabla: this.nombre, filas: clon(nuevas) });
      return this.devolver ? this._resultado(nuevas) : { data: null, error: null };
    }
    if (this.op === 'update') {
      const filas = this._filas();
      if (this.nombre === 'tournaments') {
        for (const r of filas) {
          const error = reglaTorneo(r, this.carga || {});
          if (error) {
            log.push({ op: 'update-rechazado', tabla: this.nombre, error: error.message });
            return { data: null, error };
          }
        }
      }
      filas.forEach((r) => Object.assign(r, clon(this.carga)));
      log.push({ op: 'update', tabla: this.nombre, n: filas.length, cambios: Object.keys(this.carga || {}) });
      if (this.nombre === 'tournaments' && filas.length && fallos.perderRespuesta > 0) {
        fallos.perderRespuesta -= 1;
        log.push({ op: 'respuesta-perdida', tabla: this.nombre });
        return { data: null, error: { message: 'TypeError: Failed to fetch (respuesta perdida a propósito)' } };
      }
      return this.devolver ? this._resultado(filas) : { data: null, error: null };
    }
    if (this.op === 'delete') {
      const filas = this._filas();
      const ids = new Set(filas.map((r) => r.id));
      asegurar()[this.nombre] = t.filter((r) => !ids.has(r.id));
      // pareja_id de los sueltos: ON DELETE SET NULL (20261207100100).
      if (this.nombre === 'tournament_registrations') {
        tabla(SUELTOS).forEach((s) => { if (ids.has(s.pareja_id)) s.pareja_id = null; });
      }
      log.push({ op: 'delete', tabla: this.nombre, n: filas.length });
      return this.devolver ? this._resultado(filas) : { data: null, error: null };
    }
    return { data: null, error: { message: `operación no soportada: ${this.op}` } };
  }

  then(ok, ko) { return Promise.resolve().then(() => this.ejecutar()).then(ok, ko); }
  catch(ko) { return this.then((x) => x, ko); }
  finally(fn) { return this.then((x) => { fn(); return x; }, (e) => { fn(); throw e; }); }
}

const canal = { on() { return canal; }, subscribe() { return canal; }, unsubscribe() { return Promise.resolve('ok'); } };

export const supabase = {
  from: (nombre) => new Consulta(nombre),
  rpc: async () => ({ data: null, error: null }),
  channel: () => canal,
  removeChannel: async () => 'ok',
  functions: { invoke: async () => ({ data: { ok: true }, error: null }) },
  // Almacén de archivos de mentira: no guarda nada y devuelve una imagen de prueba.
  storage: {
    from: () => ({
      upload: async () => ({ data: { path: 'x' }, error: null }),
      remove: async () => ({ data: [], error: null }),
      getPublicUrl: () => ({ data: { publicUrl: `${window.location.origin}/cartel-prueba.jpg` } }),
    }),
  },
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  },
};

window.__sim = {
  get db() { return asegurar(); },
  log,
  reglas,
  torneo: (id) => clon(tabla('tournaments').find((t) => !id || t.id === id) || null),
  sueltos: () => clon(tabla(SUELTOS)),
  inscripciones: () => clon(tabla('tournament_registrations')),
  torneos: () => clon(tabla('tournaments')),
  // Bloqueos de pista: todos, o solo los de un tipo ('torneo', 'americano'…).
  bloqueos: (tipo) => clon(tabla('blocked_slots').filter((b) => !tipo || b.tipo === tipo)),
  // El americano guardado en el torneo (config.americano), o null.
  americano: () => clon(tabla('tournaments')[0]?.config?.americano || null),
  fallos,
  // Otro dispositivo con el panel nuevo guarda un cambio (sube la revisión).
  escribirDesdeOtro: (id, cambiar) => {
    const t = tabla('tournaments').find((x) => !id || x.id === id);
    const config = clon(t.config);
    cambiar(config);
    t.config = config;
    if (!SIN_REV) t.config_rev += 1;
    log.push({ op: 'update-otro', tabla: 'tournaments' });
    return clon(t);
  },
  // Un panel antiguo (sin revisión) intenta guardar el torneo: devuelve lo que
  // respondería la base de datos.
  escribirComoPanelViejo: async (id, cambiar) => {
    const t = tabla('tournaments').find((x) => !id || x.id === id);
    const config = clon(t.config);
    cambiar(config);
    return supabase.from('tournaments').update({ config }).eq('id', t.id);
  },
};
