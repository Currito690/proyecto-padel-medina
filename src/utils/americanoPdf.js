// PDF del AMERICANO (7/12/2026): la clasificación y las rondas de una
// categoría DIBUJADAS en A4 vertical, para imprimir y colgar en el club.
// Arriba, la clasificación (quién va ganando); debajo, cada ronda con su
// hora, sus partidos (pista, parejas y resultado) y quién descansa.
//
// Quien lo usa crea el PDF y se lo pasa, como con cuadroPdf.js:
//   const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
//   const hojas = dibujarAmericanoPdf(pdf, am, { titulo, categoria, logo, nombrePista });
// Dibuja desde la hoja en la que esté el PDF (en blanco), añade las que hagan
// falta y devuelve cuántas ha usado. Sin React ni Supabase: se prueba con Node.
//
// Márgenes para IMPRIMIR, como los otros PDF del torneo: 12 mm a los lados y
// nada en los últimos 16 mm de abajo, que la impresora del club no imprime:
// el contenido acaba 22 mm antes del final y el pie va a 17 mm.
//
// am: config.americano[categoría], ya normalizado (normalizarAmericano; aquí
//   se vuelve a normalizar por si acaso, y si ya lo estaba no cambia nada).
// opciones:
//   titulo: el nombre del torneo; categoria: la de este americano;
//   logo: dataURL PNG o null;
//   nombrePista(n): el nombre de la pista n del torneo (config.courtNames)
//     o «Pista n».

import {
  normalizarAmericano, rondasConHora, nombresAmericano, clasificacionDe,
  partidoJugado, ultimaRondaConResultado, numeroCorto, diaCorto,
} from './americano.js';

const MM_POR_PT = 0.3528;
const MARGEN_X = 12;
const LIBRE_ABAJO = 22; // el contenido acaba aquí (mm antes del final de la hoja)
const PIE_ABAJO = 17; // el pie
const PAD = 1.5; // hueco a cada lado dentro de una celda

// Colores de los otros PDF del torneo
const OSCURO = [15, 23, 42];
const PIZARRA = [30, 41, 59];
const CEBRA = [248, 250, 252];
const RAYA = [226, 232, 240];
const GRIS = [100, 116, 139];
const GRIS_FUERTE = [71, 85, 105];
const VERDE = [21, 128, 61];
const TENUE = [180, 188, 200];

const altoLinea = (pt) => pt * MM_POR_PT * 1.18;

// ── Texto que la letra del PDF sabe escribir ──
// Las letras estándar del PDF (Helvetica, codificación WinAnsi) solo tienen
// Latin-1 y unos pocos signos más. Con UN solo carácter que no esté (un emoji,
// la «Ș» rumana, el signo «−»), jsPDF escribe la cadena ENTERA en otra
// codificación y sale basura en lugar del nombre. Por eso todo texto pasa por
// aquí antes de medirlo y de escribirlo: lo que la letra tiene se queda; a lo
// demás se le quita la tilde (NFKD: también convierte las letras «de adorno»,
// como 𝐉𝐮𝐚𝐧, en Juan), y lo que ni así se pueda escribir, fuera.
const SIGNOS = new Set(['–', '—', '…', '€', '’', '“', '”', '•']);
// Letras y signos que no se descomponen pero tienen un equivalente claro (sin
// esto, «Łukasz» saldría «ukasz» y «Ana−María», «AnaMaría»).
const EQUIVALENTES = {
  'Ł': 'L', 'ł': 'l', 'Đ': 'D', 'đ': 'd', 'Ħ': 'H', 'ħ': 'h', 'ı': 'i',
  'Œ': 'OE', 'œ': 'oe', 'ẞ': 'SS',
  '‐': '-', '‑': '-', '‒': '-', '−': '-',
  '‘': '’', 'ʼ': '’', '′': '’', '‚': ',', '„': '“', '″': '”',
};
// Latin-1 imprimible (sin los caracteres de control 0x80-0x9F ni el guion
// invisible 0xAD, que en el PDF saldría como un guion) y los signos de arriba.
// El espacio duro (0xA0) se cambia por uno normal.
const seEscribe = (c) => {
  const k = c.codePointAt(0);
  return (k >= 0x20 && k <= 0x7e) || (k >= 0xa1 && k <= 0xff && k !== 0xad) || SIGNOS.has(c);
};
export function sanear(s) {
  let out = '';
  for (const c of String(s ?? '').normalize('NFC')) {
    if (seEscribe(c)) out += c;
    else if (/\s/.test(c)) out += ' ';
    else if (EQUIVALENTES[c]) out += EQUIVALENTES[c];
    else for (const d of c.normalize('NFKD')) if (seEscribe(d)) out += d;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

export function dibujarAmericanoPdf(pdf, am, { titulo, categoria, logo = null, nombrePista = (n) => `Pista ${n}` } = {}) {
  const a = normalizarAmericano(am);
  const rondas = rondasConHora(a);
  const clasificacion = clasificacionDe(a);
  const nombres = nombresAmericano(a);
  const nombreDe = (id) => sanear(nombres.get(String(id))) || 'Jugador';
  const pistaDe = (n) => {
    if (n == null) return '-';
    let t = '';
    try { t = sanear(typeof nombrePista === 'function' ? nombrePista(n) : ''); } catch { t = ''; }
    return t || `Pista ${n}`;
  };
  const hayResultados = rondas.some((r) => r.partidos.some(partidoJugado));
  // La columna «Desc.» (lo que suma descansar) solo si se compensa y alguien
  // descansa: si no, sería una columna de ceros.
  const conDesc = a.ajustes.compensar && rondas.some((r) => r.descansan.length > 0);

  let pageW = pdf.internal.pageSize.getWidth();
  let pageH = pdf.internal.pageSize.getHeight();
  const usable = pageW - 2 * MARGEN_X;
  const limite = () => pageH - LIBRE_ABAJO;
  let y = 0;

  // ── Medir y ajustar textos (siempre ya saneados) ──
  // Ancho con la letra puesta, SIN el ajuste entre letras (kerning): jsPDF lo
  // descuenta al medir pero no al escribir, y lo escrito saldría un poco más
  // largo que lo medido (y se podría meter en la columna de al lado).
  const anchoDe = (t) => (pdf.getStringUnitWidth(t, { doKerning: false }) * pdf.getFontSize()) / pdf.internal.scaleFactor;
  // Una línea recortada con «…» al final para que quepa: quita palabras y, si
  // solo queda una, letras (con la letra ya puesta).
  const conPuntos = (linea, ancho) => {
    let s = String(linea || '').trimEnd();
    while (s && anchoDe(`${s}…`) > ancho) {
      const sinUltima = s.replace(/\s*\S*$/, '');
      s = sinUltima && sinUltima !== s ? sinUltima : s.slice(0, -1);
    }
    return `${s}…`;
  };
  // En una línea: a su tamaño o más pequeño (hasta `minimo`) y, si ni así
  // cabe, cortada con «…». Deja puesto el tamaño.
  const enUnaLinea = (texto, ancho, pt, minimo) => {
    for (let p = pt; p >= minimo; p -= 0.5) {
      pdf.setFontSize(p);
      if (anchoDe(texto) <= ancho) return texto;
    }
    pdf.setFontSize(minimo);
    return conPuntos(texto, ancho);
  };
  // Un texto en líneas que quepan en `ancho` (con la letra ya puesta): por
  // palabras y, si una palabra sola no cabe, por letras. Nunca se sale.
  const partir = (texto, ancho) => {
    const lineas = [];
    let linea = '';
    for (const palabra of String(texto).split(' ').filter(Boolean)) {
      const junto = linea ? `${linea} ${palabra}` : palabra;
      if (anchoDe(junto) <= ancho) { linea = junto; continue; }
      if (linea) lineas.push(linea);
      let resto = palabra;
      while (resto.length > 1 && anchoDe(resto) > ancho) {
        let k = 0;
        let w = 0;
        while (k < resto.length && w + anchoDe(resto[k]) <= ancho) { w += anchoDe(resto[k]); k += 1; }
        k = Math.max(1, k);
        lineas.push(resto.slice(0, k));
        resto = resto.slice(k);
      }
      linea = resto;
    }
    if (linea || !lineas.length) lineas.push(linea);
    return lineas;
  };
  // Como mucho `max` líneas; la última, cortada con «…». Solo pasa con
  // nombres disparatados (más de 150 letras): así una fila nunca crece sin fin.
  const limitar = (lineas, max, ancho) => (lineas.length <= max
    ? lineas
    : [...lineas.slice(0, max - 1), conPuntos(lineas[max - 1], ancho)]);
  // Un texto en su celda: en una línea a su tamaño o un poco más pequeño
  // (hasta `minimo`); si ni así cabe, en varias líneas a `minimo`. Devuelve
  // { lineas, pt, negrita }: la fila crece con las líneas.
  const ajustarTexto = (texto, ancho, { pt, minimo, max = 3, negrita = false }) => {
    pdf.setFont('helvetica', negrita ? 'bold' : 'normal');
    for (let p = pt; p >= minimo; p -= 0.5) {
      pdf.setFontSize(p);
      if (anchoDe(texto) <= ancho) return { lineas: [texto], pt: p, negrita };
    }
    pdf.setFontSize(minimo);
    return { lineas: limitar(partir(texto, ancho), max, ancho), pt: minimo, negrita };
  };
  // Una pareja, «A y B»: en una línea si cabe (encogiendo un poco); si no, en
  // dos, «A y» arriba y «B» abajo, para no partir ningún nombre por la mitad;
  // y si ni así, cada nombre en las líneas que necesite.
  const ajustarPareja = (n1, n2, ancho, negrita) => {
    pdf.setFont('helvetica', negrita ? 'bold' : 'normal');
    const junto = `${n1} y ${n2}`;
    for (let p = 10; p >= 9; p -= 0.5) {
      pdf.setFontSize(p);
      if (anchoDe(junto) <= ancho) return { lineas: [junto], pt: p, negrita };
    }
    const arriba = `${n1} y`;
    for (let p = 10; p >= 8; p -= 0.5) {
      pdf.setFontSize(p);
      if (anchoDe(arriba) <= ancho && anchoDe(n2) <= ancho) return { lineas: [arriba, n2], pt: p, negrita };
    }
    pdf.setFontSize(8);
    const l1 = limitar(partir(arriba, ancho), 3, ancho);
    const l2 = limitar(partir(n2, ancho), 3, ancho);
    // Con algún nombre en varias líneas, un poco de aire entre los dos
    // jugadores para que se vea dónde acaba uno y empieza el otro.
    return { lineas: [...l1, ...l2], pt: 8, negrita, corte: l1.length, hueco: 0.9 };
  };
  // Alto de las líneas de una celda (con el aire entre jugadores, si lo hay).
  const altoBloque = (t) => t.lineas.length * altoLinea(t.pt) + (t.hueco || 0);
  // Las líneas de una celda, centradas en el alto de su fila. sanear() otra
  // vez como última red: si algún texto llegara sin sanear, que no estropee
  // la hoja.
  const escribir = (t, x, yFila, altoFila, color, align = 'left') => {
    pdf.setFont('helvetica', t.negrita ? 'bold' : 'normal');
    pdf.setFontSize(t.pt);
    pdf.setTextColor(...color);
    const lh = altoLinea(t.pt);
    const arriba = yFila + (altoFila - altoBloque(t)) / 2;
    t.lineas.forEach((l, j) => {
      const aire = t.corte && j >= t.corte ? t.hueco : 0;
      pdf.text(sanear(l), x, arriba + lh * (j + 0.78) + aire, { align });
    });
  };

  // ── Logo (arriba a la izquierda) y cabecera de cada hoja ──
  // 24 mm de ancho; si el logo es alto, como mucho 15 mm de alto. El título y
  // el subtítulo van a su derecha y el contenido empieza debajo de los dos.
  let logoW = 0;
  let logoH = 0;
  let logoTipo = 'PNG';
  if (logo) {
    try {
      const props = pdf.getImageProperties(logo);
      const prop = props.width / props.height;
      if (Number.isFinite(prop) && prop > 0) {
        logoW = 24;
        logoH = 24 / prop;
        if (logoH > 15) { logoH = 15; logoW = 15 * prop; }
        logoTipo = props.fileType || 'PNG';
      }
    } catch { logoW = 0; logoH = 0; /* sin logo */ }
  }
  const xTitulo = MARGEN_X + (logoW ? logoW + 4 : 0);
  const yContenido = Math.max(25, logoH ? 7 + logoH + 3 : 0);
  const textoTitulo = sanear(titulo) || 'Torneo';
  const nJug = a.jugadores.length;
  const nRondas = rondas.length;
  const inicio = a.ajustes.inicio;
  const subtitulo = [
    'Americano',
    sanear(categoria),
    diaCorto(a.ajustes.dia),
    `${nJug} jugador${nJug === 1 ? '' : 'es'}`,
    `${nRondas} ronda${nRondas === 1 ? '' : 's'}`,
    inicio ? `desde ${inicio.startsWith('01:') ? 'la' : 'las'} ${inicio}` : '',
  ].filter(Boolean).join(' · ');
  const cabecera = () => {
    if (logoW) {
      try {
        pdf.addImage(logo, logoTipo, MARGEN_X, 7, logoW, logoH, undefined, 'FAST');
      } catch { /* sin logo */ }
    }
    const anchoT = pageW - MARGEN_X - xTitulo;
    // El nombre del torneo, más pequeño si es largo (hasta 10 puntos) y, si ni
    // así cabe, cortado: nunca hasta el borde de la hoja.
    pdf.setFont('helvetica', 'bold');
    pdf.setTextColor(...OSCURO);
    pdf.text(enUnaLinea(textoTitulo, anchoT, 15, 10), xTitulo, 13);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(...GRIS);
    pdf.text(enUnaLinea(subtitulo, anchoT, 9, 7.5), xTitulo, 18.5);
    y = yContenido;
  };

  // ── Hojas ──
  // Siempre A4 vertical (si no, jsPDF repite el formato de la hoja anterior,
  // que podría ser otro) y, después, el tamaño leído otra vez.
  const paginas = [pdf.getCurrentPageInfo().pageNumber];
  const nuevaHoja = () => {
    pdf.addPage('a4', 'portrait');
    pageW = pdf.internal.pageSize.getWidth();
    pageH = pdf.internal.pageSize.getHeight();
    paginas.push(pdf.getCurrentPageInfo().pageNumber);
    cabecera();
  };
  // ¿Cabe `alto` en lo que queda de hoja? Si no, hoja nueva (y devuelve true).
  // En una hoja recién empezada se dibuja igual, para no sacar hojas en blanco
  // con algo más alto que una hoja (no pasa: los nombres tienen tope de líneas).
  const sitio = (alto) => {
    if (y + alto <= limite() || y <= yContenido + 0.01) return false;
    nuevaHoja();
    return true;
  };
  // Una línea gris suelta («Todavía no hay rondas.»)
  const aviso = (texto) => {
    sitio(8);
    escribir({ lineas: [texto], pt: 9.5, negrita: false }, MARGEN_X + PAD, y, 8, GRIS);
    y += 8;
  };

  cabecera();

  // ── 1. Clasificación ──
  const colsC = [
    { k: 'pos', titulo: 'Pos', ancho: 14 },
    { k: 'jugador', titulo: 'Jugador', ancho: 0 },
    { k: 'juegos', titulo: 'Juegos', ancho: 20 },
    ...(conDesc ? [{ k: 'desc', titulo: 'Desc.', ancho: 18 }] : []),
    { k: 'pj', titulo: 'PJ', ancho: 14 },
    { k: 'dif', titulo: 'Dif.', ancho: 16 },
  ];
  const colJugador = colsC[1];
  colJugador.ancho = usable - colsC.reduce((s, c) => s + c.ancho, 0);
  colsC.reduce((x, c) => { c.x = x; return x + c.ancho; }, MARGEN_X);
  const col = Object.fromEntries(colsC.map((c) => [c.k, c]));
  // A la derecha de la banda, de cuándo es: una hoja impresa a media mañana
  // se queda vieja enseguida.
  const estadoClasif = hayResultados ? `Tras la ronda ${ultimaRondaConResultado(rondas) + 1}` : 'Sin resultados todavía';
  const ALTO_BANDA_C = 8;
  const ALTO_CABECERA_C = 6;
  const bandaClasif = (cont) => {
    pdf.setFillColor(...OSCURO);
    pdf.rect(MARGEN_X, y, usable, ALTO_BANDA_C, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.text(`Clasificación${cont ? ' (cont.)' : ''}`, MARGEN_X + 2.5, y + 5.5);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(203, 213, 225);
    pdf.text(estadoClasif, MARGEN_X + usable - 2.5, y + 5.4, { align: 'right' });
    y += ALTO_BANDA_C;
  };
  const cabeceraTabla = () => {
    pdf.setFillColor(...PIZARRA);
    pdf.rect(MARGEN_X, y, usable, ALTO_CABECERA_C, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    colsC.forEach((c) => {
      if (c.k === 'jugador') pdf.text(c.titulo, c.x + PAD, y + 4.1);
      else pdf.text(c.titulo, c.x + c.ancho / 2, y + 4.1, { align: 'center' });
    });
    y += ALTO_CABECERA_C;
  };
  const medirFilaC = (f) => {
    const nombre = ajustarTexto(nombreDe(f.id), colJugador.ancho - 2 * PAD, { pt: 9.5, minimo: 8, max: 2 });
    return { nombre, alto: Math.max(6.6, altoBloque(nombre) + 2.6) };
  };
  const filaC = (f, i, m) => {
    if (i % 2 === 0) {
      pdf.setFillColor(...CEBRA);
      pdf.rect(MARGEN_X, y, usable, m.alto, 'F');
    }
    const celda = (k, texto, negrita = false, color = OSCURO) => {
      escribir({ lineas: [texto], pt: 9.5, negrita }, col[k].x + col[k].ancho / 2, y, m.alto, color, 'center');
    };
    // Sin ningún resultado todos irían «1º» (empatados a 0): mejor un guion.
    celda('pos', hayResultados ? `${f.posicion}º` : '-', true, GRIS);
    escribir(m.nombre, colJugador.x + PAD, y, m.alto, OSCURO);
    celda('juegos', numeroCorto(f.puntos), true);
    if (conDesc) celda('desc', numeroCorto(f.compensacion), false, GRIS);
    celda('pj', String(f.jugados));
    celda('dif', f.diferencia > 0 ? `+${f.diferencia}` : String(f.diferencia));
    pdf.setDrawColor(...RAYA);
    pdf.setLineWidth(0.1);
    pdf.line(MARGEN_X, y + m.alto, MARGEN_X + usable, y + m.alto);
    y += m.alto;
  };
  // Debajo de la tabla, qué es cada columna (para los jugadores que la lean
  // colgada en el club). Va siempre con la última fila: nunca sola.
  const PT_LEYENDA = 7.5;
  const leyenda = conDesc
    ? 'Juegos: cada juego que gana tu pareja suma para ti; si descansas, sumas la media de juegos de esa ronda (Desc.). PJ: partidos jugados. Dif.: juegos a favor menos en contra.'
    : 'Juegos: cada juego que gana tu pareja suma para ti. PJ: partidos jugados. Dif.: juegos a favor menos en contra.';
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(PT_LEYENDA);
  const lineasLeyenda = partir(leyenda, usable - 2 * PAD);
  const altoLeyenda = 1.6 + lineasLeyenda.length * altoLinea(PT_LEYENDA);

  const filasC = clasificacion.map(medirFilaC);
  filasC.forEach((m, i) => {
    const extra = i === filasC.length - 1 ? altoLeyenda : 0;
    // La banda y la cabecera de la tabla nunca solas al pie: con su primera
    // fila. Si la tabla sigue en otra hoja, se repiten con «(cont.)».
    if (i === 0) {
      sitio(ALTO_BANDA_C + ALTO_CABECERA_C + m.alto + extra);
      bandaClasif(false);
      cabeceraTabla();
    } else if (sitio(m.alto + extra)) {
      bandaClasif(true);
      cabeceraTabla();
    }
    filaC(clasificacion[i], i, m);
  });
  if (filasC.length) {
    escribir({ lineas: lineasLeyenda, pt: PT_LEYENDA, negrita: false }, MARGEN_X + PAD, y + 1.6, altoLeyenda - 1.6, GRIS);
    y += altoLeyenda;
  } else {
    sitio(ALTO_BANDA_C + ALTO_CABECERA_C + 8);
    bandaClasif(false);
    cabeceraTabla();
    aviso('Todavía no hay jugadores.');
  }
  y += 6;

  // ── 2. Las rondas ──
  // Cada fila: pista | «A y B» | resultado | «C y D». La pareja de la
  // izquierda, pegada al resultado (como un marcador), y la que gana, en verde.
  const anchoPista = 26;
  const anchoRes = 20;
  const anchoLado = (usable - anchoPista - anchoRes) / 2;
  const xA = MARGEN_X + anchoPista;
  const xRes = xA + anchoLado;
  const xB = xRes + anchoRes;
  const ALTO_BANDA_R = 7.5;
  const PT_DESC = 9;
  const bandaRonda = (r, cont) => {
    pdf.setFillColor(...PIZARRA);
    pdf.rect(MARGEN_X, y, usable, ALTO_BANDA_R, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10.5);
    pdf.text(`Ronda ${r.n}${r.hora ? ` · ${r.hora}` : ''}${cont ? ' (cont.)' : ''}`, MARGEN_X + 2.5, y + 5.1);
    y += ALTO_BANDA_R;
  };
  const medirPartido = (p) => {
    const jugado = partidoJugado(p);
    const ganaA = jugado && p.juegosA > p.juegosB;
    const ganaB = jugado && p.juegosB > p.juegosA;
    const pista = ajustarTexto(pistaDe(p.pista), anchoPista - 2 * PAD, { pt: 9, minimo: 7.5, max: 3, negrita: true });
    const ladoA = ajustarPareja(nombreDe(p.a[0]), nombreDe(p.a[1]), anchoLado - 2 * PAD, ganaA);
    const ladoB = ajustarPareja(nombreDe(p.b[0]), nombreDe(p.b[1]), anchoLado - 2 * PAD, ganaB);
    const altoTexto = Math.max(...[pista, ladoA, ladoB].map(altoBloque));
    return { pista, ladoA, ladoB, jugado, ganaA, ganaB, alto: Math.max(7.4, altoTexto + 2.8) };
  };
  const filaPartido = (p, i, m) => {
    if (i % 2 === 0) {
      pdf.setFillColor(...CEBRA);
      pdf.rect(MARGEN_X, y, usable, m.alto, 'F');
    }
    escribir(m.pista, MARGEN_X + PAD, y, m.alto, GRIS_FUERTE);
    escribir(m.ladoA, xRes - PAD, y, m.alto, m.ganaA ? VERDE : OSCURO, 'right');
    escribir({ lineas: [m.jugado ? `${p.juegosA} - ${p.juegosB}` : '-'], pt: 10.5, negrita: true },
      xRes + anchoRes / 2, y, m.alto, m.jugado ? OSCURO : TENUE, 'center');
    escribir(m.ladoB, xB + PAD, y, m.alto, m.ganaB ? VERDE : OSCURO);
    pdf.setDrawColor(...RAYA);
    pdf.setLineWidth(0.1);
    pdf.line(MARGEN_X, y + m.alto, MARGEN_X + usable, y + m.alto);
    y += m.alto;
  };
  // «Descansa: X» / «Descansan: X, Y», con los nombres en las líneas que hagan
  // falta (con 32 jugadores y 4 pistas descansan 16) y sangría bajo el
  // primero. Cada línea es una fila más: si no cabe, sigue en la hoja
  // siguiente con la banda «(cont.)» y otra vez la etiqueta.
  const medirDescanso = (r) => {
    if (!r.descansan.length) return null;
    const etiqueta = r.descansan.length === 1 ? 'Descansa:' : 'Descansan:';
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(PT_DESC);
    const sangria = anchoDe(etiqueta) + 1.5;
    pdf.setFont('helvetica', 'normal');
    const lineas = partir(r.descansan.map(nombreDe).join(', '), usable - 2 * PAD - sangria);
    return { etiqueta, sangria, lineas };
  };
  const altoDescanso = (j) => (j === 0 ? 1.4 : 0) + altoLinea(PT_DESC) + 0.9;
  const lineaDescanso = (d, j, conEtiqueta) => {
    const base = y + (j === 0 ? 1.4 : 0) + 0.45 + altoLinea(PT_DESC) * 0.78;
    pdf.setFontSize(PT_DESC);
    pdf.setTextColor(...GRIS_FUERTE);
    if (j === 0 || conEtiqueta) {
      pdf.setFont('helvetica', 'bold');
      pdf.text(d.etiqueta, MARGEN_X + PAD, base);
    }
    pdf.setFont('helvetica', 'normal');
    pdf.text(sanear(d.lineas[j]), MARGEN_X + PAD + d.sangria, base);
    y += altoDescanso(j);
  };

  // Una ronda corta (hasta 90 mm: la de casi cualquier americano) no se
  // parte: si no cabe en lo que queda, empieza en la hoja siguiente, y quien
  // busque su ronda en la hoja colgada la encuentra entera. Las más altas
  // (muchos que descansan, nombres larguísimos) sí se parten.
  const RONDA_ENTERA = 90;
  rondas.forEach((r) => {
    const partidos = r.partidos.map(medirPartido);
    const desc = medirDescanso(r);
    const filas = [
      ...partidos.map((m, i) => ({ partido: true, i, alto: m.alto })),
      ...(desc ? desc.lineas.map((_, j) => ({ partido: false, j, alto: altoDescanso(j) })) : []),
    ];
    const altoRonda = ALTO_BANDA_R + filas.reduce((s, f) => s + f.alto, 0);
    let etiquetaOtraVez = false;
    filas.forEach((f, k) => {
      // El último partido va con la primera línea de los que descansan: que
      // esa línea no pase sola a la hoja siguiente.
      const siguiente = f.partido && filas[k + 1] && !filas[k + 1].partido ? filas[k + 1].alto : 0;
      if (k === 0) {
        // La banda nunca sola al pie: pide sitio para ella y su primera fila
        // (o para la ronda entera, si es corta).
        sitio(altoRonda <= RONDA_ENTERA ? altoRonda : ALTO_BANDA_R + f.alto + siguiente);
        bandaRonda(r, false);
      } else if (sitio(f.alto + siguiente)) {
        bandaRonda(r, true);
        etiquetaOtraVez = true;
      }
      if (f.partido) filaPartido(r.partidos[f.i], f.i, partidos[f.i]);
      else {
        lineaDescanso(desc, f.j, etiquetaOtraVez);
        etiquetaOtraVez = false;
      }
    });
    y += 4;
  });
  if (!rondas.length) aviso('Todavía no hay rondas.');

  // ── Pie de cada hoja (al final, cuando ya se sabe cuántas son) ──
  paginas.forEach((num, i) => {
    pdf.setPage(num);
    const w = pdf.internal.pageSize.getWidth();
    const h = pdf.internal.pageSize.getHeight();
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(148, 163, 184);
    pdf.text(`Página ${i + 1} de ${paginas.length} · padelmedina.com`, w / 2, h - PIE_ABAJO, { align: 'center' });
  });
  pdf.setPage(paginas[paginas.length - 1]);
  return paginas.length;
}
